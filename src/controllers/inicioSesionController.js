// TSK-045 (paso 6), capa controllers. Traduce los resultados del acceso controlado a una respuesta HTTP.
// No fija nombres de campos, formato de la solicitud, status concretos ni origen confiable: se inyectan porque no están aprobados.
// ALCANCE DEL FILTRADO: solo gobierna el cuerpo que ESTE controlador escribe; no es una sanitización universal.
// FRONTERA DE CONFIANZA: pasos previos, leerSolicitud, puedeEntregar, accesoService, res y next son código no verificado aquí.
// Esas piezas pueden escribir respuestas, cabeceras o cookies por su cuenta, y next(error) deja status y cuerpo a otro manejador.
// Usa la forma res.set, res.status y res.json de Express. TSK-053: Express 5.3.0, aprobado solo como dependencia de
// desarrollo, se comprobó en memoria, sin servidor ni red; no está verificado con HTTP real.
// FRONTERA ASÍNCRONA: leerSolicitud solo se acepta si devuelve un objeto literal con las propiedades de datos entrada y contexto;
// puedeEntregar solo autoriza con true. Denegar no depende de poder manejar un rechazo: eso solo se hace con promesas nativas sin
// alterar. No se invoca el then de otros objetos: un rechazo que ya guarden, o el de una subclase, promesa con constructor propio o
// de otro contexto, queda sin manejar. El CONTENIDO de entrada y contexto no se inspecciona aquí: este controlador y los servicios
// lo leen, y sus getters pueden ejecutarse. Tampoco puede acotarse el código que las funciones inyectadas, o los getters de la
// política, ejecuten por sí mismos; ni la asimilación que el motor haga al crear una promesa con un thenable.

// Permite reconocer una promesa nativa sin leer ni ejecutar nada del valor.
import { types } from 'node:util';

// Reutiliza el envío seguro de códigos internos, para que un receptor defectuoso no altere la respuesta.
import { crearAvisoSeguro } from '../services/autenticacionService.js';
// Consulta la marca privada de una cancelación propia, sin ejecutar código ajeno.
import { estaCancelada } from '../utils/guardaSolicitud.js';
// Reutiliza la validación del identificador BIGINT expresado como texto.
import { esIdentificadorValido } from '../utils/identificador.js';

// Enumera los cinco resultados que puede entregar el servicio de acceso controlado.
export const RESULTADOS_DE_ACCESO = Object.freeze(['aceptado', 'rechazado', 'entrada_invalida', 'limitado', 'no_disponible']);

// Únicos datos de la solicitud que una plantilla de éxito puede referenciar.
export const DATOS_PERMITIDOS = Object.freeze(['credencial', 'id_usuario', 'rol']);

// Cabecera y valor que impiden almacenar en caché una respuesta con datos personales (RNF-081).
export const CABECERA_SIN_ALMACENAMIENTO = Object.freeze(['Cache-Control', 'no-store']);

// Los dos únicos roles aprobados que pueden salir en una respuesta.
const ROLES_PUBLICABLES = Object.freeze(['Usuario', 'Administrador']);

// Tres segmentos Base64URL de un JWT compacto; comprueba solo la forma, no la firma ni el contenido.
const FORMA_JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

// Reconoce objetos literales; excluye nulos, arreglos e instancias con comportamiento propio.
const esObjetoPlano = (valor) => valor !== null && typeof valor === 'object' && Object.getPrototypeOf(valor) === Object.prototype;

// Una plantilla de éxito solo admite como valor el nombre de un dato permitido.
const esReferenciaPermitida = (valor) => DATOS_PERMITIDOS.includes(valor);

// Una plantilla de denegación solo admite constantes JSON simples.
const esConstante = (valor) => valor === null || typeof valor === 'string' || typeof valor === 'boolean' || Number.isFinite(valor);

// Manejador que descarta valores y motivos sin leerlos ni registrarlos.
const ignorar = () => {};

// Conserva el then intrínseco al cargar el módulo, para no usar uno asignado a una promesa concreta.
const thenIntrinseco = Promise.prototype.then;

// Maneja el rechazo de una promesa nativa sin alterar, sin esperarla; devuelve false para cualquier otro valor.
export function neutralizarPromesaNativa(valor) {
  // Los objetos con then y los Proxy no son promesas nativas y no se ejecutan.
  if (!types.isPromise(valor)) return false;
  // Una subclase o un constructor propio harían que then ejecutara código ajeno, así que se dejan intactos.
  if (Object.getPrototypeOf(valor) !== Promise.prototype || Object.hasOwn(valor, 'constructor')) return false;
  // Registra manejadores vacíos para el éxito y el rechazo; el motor ya sigue las promesas nativas anidadas.
  Reflect.apply(thenIntrinseco, valor, [ignorar, ignorar]);
  // Informa que esta promesa quedó manejada.
  return true;
}

// Extrae entrada y contexto solo de un envoltorio de datos plano; devuelve null sin ejecutar getters ni trampas del envoltorio.
// TSK-053: se exporta para que la composición aplique esta misma validación antes de imponer el origen.
export function extraerLectura(lectura) {
  // Identifica promesas y Proxy por su naturaleza interna, aunque se hayan alterado sus propiedades o su prototipo.
  if (types.isPromise(lectura) || types.isProxy(lectura)) return null;
  // Exige un objeto literal; tras descartar Proxy, consultar el prototipo no ejecuta código ajeno.
  if (!esObjetoPlano(lectura)) return null;
  // Obtiene las descripciones de las propiedades propias sin leer sus valores mediante getters.
  const descriptores = Object.getOwnPropertyDescriptors(lectura);
  // Exige exactamente dos propiedades, lo que excluye then y cualquier añadido.
  if (Reflect.ownKeys(descriptores).length !== 2) return null;
  // Toma las descripciones de los dos campos esperados.
  const { entrada, contexto } = descriptores;
  // Ambos deben existir.
  if (entrada === undefined || contexto === undefined) return null;
  // Ambos deben ser propiedades de datos y no accesores.
  if (!Object.hasOwn(entrada, 'value') || !Object.hasOwn(contexto, 'value')) return null;
  // Entrega los valores tomados de las descripciones.
  return { entrada: entrada.value, contexto: contexto.value };
}

// Copia una plantilla rechazando ciclos y cualquier valor que no cumpla la regla indicada.
function copiarPlantilla(plantilla, esValorAdmitido, ancestros = new Set()) {
  // La raíz y cada nivel deben ser objetos literales que no contengan a uno de sus ascendientes.
  if (!esObjetoPlano(plantilla) || ancestros.has(plantilla)) {
    // Mensaje fijo que no incluye lo recibido.
    throw new TypeError('Política de respuesta incompleta.');
  }
  // Recuerda este nivel mientras se recorren sus descendientes.
  ancestros.add(plantilla);
  // Convierte cada propiedad enumerable propia en una entrada copiada.
  const entradas = Object.entries(plantilla).map(([clave, valor]) => {
    // Los objetos anidados se copian con la misma regla y la misma cadena de ascendientes.
    if (esObjetoPlano(valor)) return [clave, copiarPlantilla(valor, esValorAdmitido, ancestros)];
    // Rechaza funciones, arreglos y cualquier otro valor no admitido.
    if (!esValorAdmitido(valor)) {
      // Detiene la composición con el mismo mensaje fijo.
      throw new TypeError('Política de respuesta incompleta.');
    }
    // Conserva el par ya comprobado.
    return [clave, valor];
  });
  // Permite reutilizar este objeto en otra rama que no forme un ciclo.
  ancestros.delete(plantilla);
  // Construye un objeto nuevo, definiendo cada clave como propiedad propia.
  return Object.fromEntries(entradas);
}

// Sustituye cada referencia de la plantilla de éxito por su dato ya validado.
function rellenarPlantilla(plantilla, datos) {
  // Recorre las propiedades de la copia privada.
  const entradas = Object.entries(plantilla).map(([clave, valor]) => {
    // Un objeto se rellena de forma recursiva y un texto se resuelve como nombre de dato.
    return [clave, typeof valor === 'object' ? rellenarPlantilla(valor, datos) : datos[valor]];
  });
  // Entrega un cuerpo nuevo en cada respuesta.
  return Object.fromEntries(entradas);
}

// Recorre y valida la política; getters y Proxy pueden lanzar durante cualquiera de estas lecturas.
function inspeccionarPolitica(politica) {
  // Asocia cada resultado con su status y su plantilla.
  const reglas = new Map();
  // Exige una regla para cada resultado posible, sin completar ninguna con valores por defecto.
  for (const resultado of RESULTADOS_DE_ACCESO) {
    // Lee una sola vez el status y la plantilla; una regla ausente deja ambos indefinidos.
    const { estado, cuerpo } = politica?.[resultado] ?? {};
    // Distingue el único resultado de éxito de las cuatro denegaciones.
    const esExito = resultado === 'aceptado';
    // Restricción CANDIDATA, no aprobada como contrato: éxito en 2xx y denegaciones en 4xx o 5xx.
    const estadoValido = Number.isInteger(estado) && estado >= (esExito ? 200 : 400) && estado <= (esExito ? 299 : 599);
    // Detiene la composición ante un status ausente o contradictorio.
    if (!estadoValido) {
      // Mensaje fijo que no incluye la política recibida.
      throw new TypeError('Política de respuesta incompleta.');
    }
    // Copia la plantilla con la regla propia del éxito o de las denegaciones.
    const plantilla = copiarPlantilla(cuerpo, esExito ? esReferenciaPermitida : esConstante);
    // Conserva la regla en un objeto inmutable.
    reglas.set(resultado, Object.freeze({ estado, plantilla }));
  }
  // Entrega la copia privada de las reglas.
  return reglas;
}

// Copia la política para que no cambie después de construir y unifica las excepciones lanzadas al inspeccionarla.
function copiarPolitica(politica) {
  // Encapsula toda la inspección de la configuración recibida.
  try {
    // Devuelve la copia validada.
    return inspeccionarPolitica(politica);
  } catch { // No captura lo lanzado, que podría contener datos sensibles.
    // Sustituye la excepción capturada por un error fijo, sin causa ni valores.
    throw new TypeError('Política de respuesta incompleta.');
  }
}

// Crea el manejador HTTP del inicio de sesión a partir de dependencias inyectadas.
export function crearInicioSesionController({
  // Servicio de acceso controlado, con límites, plazo y cancelación ya aplicados.
  accesoService,
  // Status y plantilla de cuerpo para cada resultado; su contenido es una decisión de contrato.
  politicaRespuesta,
  // Función síncrona que devuelve solo { entrada, contexto }, como propiedades de datos de un objeto literal.
  leerSolicitud,
  // Guarda síncrona que se consulta justo antes de escribir; solo el booleano true permite entregar.
  puedeEntregar,
  // Receptor opcional de códigos internos, sin datos de la solicitud.
  registrarAviso = () => {}
} = {}) { // El objeto vacío por defecto lleva al error controlado.
  // Reúne las funciones que deben poder invocarse.
  const funciones = [accesoService?.autenticar, leerSolicitud, puedeEntregar, registrarAviso];
  // Detecta una dependencia ausente al componer y no durante una petición.
  if (!funciones.every((funcion) => typeof funcion === 'function')) {
    // Mensaje fijo sin valores recibidos.
    throw new TypeError('Dependencias del controlador incompletas.');
  }
  // Valida y copia la política antes de poder atender peticiones.
  const reglas = copiarPolitica(politicaRespuesta);
  // Prepara el envío seguro de avisos.
  const avisar = crearAvisoSeguro(registrarAviso);

  // Convierte la salida del servicio en un resultado y, solo en el éxito, en los datos publicables.
  function interpretar(salida) {
    // Lee una sola vez los únicos campos de la salida que pueden utilizarse.
    const { resultado, credencial, usuario } = salida;
    // Un resultado desconocido no puede traducirse con seguridad.
    if (!reglas.has(resultado)) {
      // Registra solo la categoría del problema.
      avisar('resultado_no_reconocido');
      // Convierte el resultado desconocido en indisponibilidad, sin datos de la salida.
      return { resultado: 'no_disponible' };
    }
    // Las denegaciones no transportan ningún dato hacia la respuesta.
    if (resultado !== 'aceptado') return { resultado };
    // Copia del usuario únicamente el identificador y el rol.
    const { id_usuario, rol } = usuario ?? {};
    // Exige que la credencial sea un texto con forma de JWT.
    const credencialValida = typeof credencial === 'string' && FORMA_JWT.test(credencial);
    // Exige un identificador BIGINT textual y un rol aprobado.
    const identidadValida = esIdentificadorValido(id_usuario) && ROLES_PUBLICABLES.includes(rol);
    // Un dato que no cumple su forma no se publica.
    if (!credencialValida || !identidadValida) {
      // Registra la incoherencia sin sus valores.
      avisar('aceptacion_no_publicable');
      // La contraseña pudo ser correcta: se responde como rechazo para no confirmarlo.
      return { resultado: 'rechazado' };
    }
    // Entrega datos nuevos e inmutables, sin hash, correo, estado ni campos adicionales.
    return { resultado, datos: Object.freeze({ credencial, id_usuario, rol }) };
  }

  // Obtiene el resultado que se va a responder; nunca rechaza y deniega ante cualquier anomalía.
  async function decidir(req, res) {
    // Protege la lectura de la petición y la llamada al servicio.
    try {
      // Pide la lectura al adaptador inyectado, sin interpretar aquí la petición.
      const lectura = leerSolicitud(req, res);
      // Maneja el posible rechazo solo si es una promesa nativa sin alterar; no decide si la lectura se admite.
      neutralizarPromesaNativa(lectura);
      // Decide por separado si la lectura es un envoltorio de datos plano.
      const datosLeidos = extraerLectura(lectura);
      // Deniega antes de llamar al servicio cualquier otra forma, incluidas las promesas alteradas.
      if (datosLeidos === null) throw new TypeError('Lectura no admitida.');
      // Obtiene la entrada y el contexto ya extraídos.
      const { entrada, contexto } = datosLeidos;
      // Conserva la cancelación para volver a revisarla antes de escribir.
      const cancelacion = contexto?.cancelacion;
      // Delega toda la decisión, incluidos validación, límites, estado de cuenta y rol.
      const salida = await accesoService.autenticar(entrada, contexto);
      // Interpreta la salida y la acompaña de la cancelación.
      return { ...interpretar(salida), cancelacion };
    } catch { // No captura el objeto del error, que podría contener datos de la petición.
      // Registra únicamente la categoría.
      avisar('solicitud_no_procesada');
      // Responde indisponibilidad sin informar qué falló ni entregar datos.
      return { resultado: 'no_disponible' };
    }
  }

  // Revisa en un tramo síncrono si la respuesta calculada todavía puede entregarse.
  function sigueVigente(req, res, cancelacion) {
    // Supone que no puede entregarse hasta confirmarlo.
    let permitido = false;
    // Protege la guarda inyectada.
    try {
      // Consulta la guarda con la petición y la respuesta.
      const permiso = puedeEntregar(req, res);
      // Si devolvió una promesa nativa sin alterar, maneja su posible rechazo sin esperarla.
      neutralizarPromesaNativa(permiso);
      // Solo el booleano true autoriza; no se consulta ni se invoca ningún then.
      permitido = permiso === true;
    } catch { // Un fallo de la guarda equivale a no autorizar.
      // Deja la entrega sin autorizar tras el fallo de la guarda.
      permitido = false;
    }
    // Lee la cancelación al final, para incluir la que la propia guarda haya activado.
    return permitido && !estaCancelada(cancelacion);
  }

  // Construye status y cuerpo nuevos a partir de la copia privada de la política.
  function prepararRespuesta(resultado, datos) {
    // Recupera la regla validada del resultado.
    const { estado, plantilla } = reglas.get(resultado);
    // Rellena el éxito con sus datos o duplica la constante de una denegación.
    const cuerpo = datos === undefined ? structuredClone(plantilla) : rellenarPlantilla(plantilla, datos);
    // Entrega la respuesta lista para escribirse.
    return { estado, cuerpo };
  }

  // Entrega el fallo a la cadena de errores sin adjuntar causa, datos ni credencial.
  function delegarFallo(next) {
    // Protege la continuación para que el manejador nunca termine en una promesa rechazada.
    try {
      // Invoca la continuación con un error fijo; su status, cuerpo y cabeceras ya no dependen de este código.
      next(new Error('Inicio de sesión no disponible.'));
    } catch { // Una continuación ausente o defectuosa no deja ninguna otra salida segura.
      // Deja constancia interna del problema.
      avisar('fallo_no_delegado');
    }
  }

  // TSK-053. Parámetro res. Devuelve 'abierta', 'iniciada' o 'cerrada' según lo que todavía puede hacerse con ella.
  // Una propiedad ausente no se considera cierre: solo un true explícito lo indica.
  // DEPENDENCIA DE CONFIANZA: res y puedeEntregar deben describir la conexión. Si res no informa su estado y la guarda
  // inyectada responde true, aquí se escribe. componerAplicacion añade la comprobación estricta que exige cada false.
  function estadoDeEscritura(res) {
    // Protege la lectura de las propiedades de la respuesta.
    try {
      // Destruida, terminada o sin socket utilizable: escribir no llegaría al cliente.
      if (res.destroyed === true || res.writableEnded === true || res.socket?.destroyed === true) return 'cerrada';
      // Con cabeceras enviadas y sin terminar no puede sustituirse la respuesta.
      return res.headersSent === true ? 'iniciada' : 'abierta';
    // No conserva el error de lectura.
    } catch {
      // Si no puede saberse, no escribe y trata de cerrar para no dejar al cliente esperando.
      return 'iniciada';
    }
  }

  // TSK-053. Parámetro res. Intenta cerrar una respuesta que no puede completarse; no devuelve valor ni lanza.
  function cortar(res) {
    // Protege el cierre, porque destroy puede faltar o fallar.
    try {
      // Cierra la conexión para que no quede colgada.
      res.destroy();
    // No conserva el error.
    } catch {
      // Deja constancia interna de que no pudo cerrarse.
      avisar('envio_fallido');
    }
  }

  // Devuelve el manejador con la firma de petición, respuesta y continuación.
  return async function atenderInicioSesion(req, res, next) {
    // Marca la respuesta como no almacenable antes de iniciar cualquier trabajo.
    try {
      // Sobrescribe la cabecera que un paso previo hubiera puesto.
      res.set(...CABECERA_SIN_ALMACENAMIENTO);
    } catch { // Si no puede protegerse la respuesta, no se procesa ninguna credencial.
      // Registra la categoría del fallo.
      avisar('envio_fallido');
      // Delega sin haber llamado al servicio.
      delegarFallo(next);
      // Sale del manejador para no procesar ni escribir nada más.
      return;
    }
    // Obtiene el resultado, los datos publicables y la cancelación.
    const { resultado, datos, cancelacion } = await decidir(req, res);
    // Protege la revisión final y la escritura.
    try {
      // Consulta la guarda y la cancelación sin ningún await entre estas comprobaciones y la escritura.
      const permitida = sigueVigente(req, res, cancelacion);
      // Consulta en el mismo tramo síncrono si la respuesta admite escritura.
      const escritura = estadoDeEscritura(res);
      // TSK-053: los accesores de res leídos arriba pudieron cancelar; vuelve a mirar la marca privada, que no ejecuta código ajeno.
      // LÍMITE: res.status y res.json son código de confianza y ya no se revisa nada después de llamarlos.
      const vigente = permitida && !estaCancelada(cancelacion);
      // Solo escribe en una respuesta abierta, también cuando la guarda deniega pero la conexión sigue válida.
      if (escritura === 'abierta') {
        // Una respuesta no vigente se sustituye por indisponibilidad, sin datos y sea cual sea el resultado.
        const { estado, cuerpo } = vigente ? prepararRespuesta(resultado, datos) : prepararRespuesta('no_disponible');
        // Escribe el status de la política y el cuerpo filtrado.
        res.status(estado).json(cuerpo);
      // Una respuesta a medio enviar se corta; una cerrada se deja intacta.
      } else if (escritura === 'iniciada') {
        // Intenta el cierre protegido sin escribir.
        cortar(res);
      }
      // Avisa después de actuar, para no ejecutar el receptor entre la revisión y el envío.
      if (!vigente || escritura !== 'abierta') avisar('entrega_no_permitida');
    } catch { // No conserva el error de escritura.
      // Registra la categoría del fallo.
      avisar('envio_fallido');
      // Delega con un error fijo.
      delegarFallo(next);
    }
  };
}
