// TSK-045 (M1 y M2a), capa services. Decisión interna de inicio de sesión: parte de RF-007, RF-008 y RF-012.
// No abre red, no accede a datos, no calcula hashes ni firma tokens: recibe esas operaciones como dependencias.

// Importa la validación estructural para detener entradas incorrectas antes de consultar cuentas.
import { validarCredenciales } from '../validators/credencialesValidator.js';
// Importa la comprobación BIGINT para no emitir credenciales a partir de identificadores inconsistentes.
import { esIdentificadorValido } from '../utils/identificador.js';

// Los dos únicos roles aprobados; cualquier otro nombre deniega el acceso.
const ROLES_RECONOCIDOS = new Set(['Usuario', 'Administrador']);
// Único valor del ENUM usuarios.estado que permite autenticarse; inactivo y bloqueado quedan fuera.
const ESTADO_HABILITADO = 'activo';

// Envuelve el receptor de avisos internos para que informar nunca altere la decisión de acceso.
export function crearAvisoSeguro(registrarAviso) {
  // Devuelve una función que entrega únicamente un código fijo, sin datos de la solicitud ni errores.
  return (codigo) => {
    // Aísla los fallos síncronos del receptor.
    try {
      // Entrega el código sin esperar a que el receptor termine.
      const pendiente = registrarAviso(codigo);
      // Si devolvió una promesa, neutraliza su rechazo para que no quede sin manejar.
      pendiente?.then?.(undefined, () => {});
    } catch { // Un receptor defectuoso se ignora: el aviso es informativo y no un control de acceso.
    }
  };
}

// Crea el servicio a partir de las operaciones externas, que en esta etapa son dobles de prueba.
export function crearAutenticacionService({
  // Operación asíncrona que recibe el correo y devuelve id_usuario, rol, estado y password_hash, o null.
  buscarCuentaPorCorreo,
  // Operación asíncrona que compara contraseña y hash; solo el booleano true confirma la coincidencia.
  verificarContrasena,
  // Operación asíncrona que genera la credencial a partir de un identificador y un rol ya comprobados.
  emitirCredencial,
  // Hash sin cuenta asociada, comparado cuando no hay uno propio o cuando falla la comparación.
  hashReferencia,
  // Receptor opcional de códigos internos de incidencia; si se omite, los códigos se descartan.
  registrarAviso = () => {},
  // TSK-114: operación opcional que convierte el hash de la cuenta en una huella; si se omite, la credencial se emite sin huella.
  calcularHuella
} = {}) { // Usa un objeto vacío si no se pasan dependencias, para fallar con el error controlado de abajo.
  // Agrupa las funciones inyectadas para comprobar que todas sean invocables.
  const operaciones = [buscarCuentaPorCorreo, verificarContrasena, emitirCredencial, registrarAviso];
  // Detecta una operación ausente al construir el servicio, no durante un intento de acceso.
  // TSK-114: la huella es opcional, pero si se entrega debe ser una función invocable.
  const faltaOperacion = operaciones.some((operacion) => typeof operacion !== 'function') || (calcularHuella !== undefined && typeof calcularHuella !== 'function');
  // Rechaza la composición si falta una operación o un hash de referencia con contenido.
  if (faltaOperacion || typeof hashReferencia !== 'string' || hashReferencia === '') {
    // Lanza un mensaje fijo que no incluye ningún valor recibido.
    throw new TypeError('Dependencias de autenticación incompletas.');
  }
  // Prepara el envío seguro de avisos.
  const avisar = crearAvisoSeguro(registrarAviso);

  // Decide un intento de acceso y resuelve con uno de cuatro resultados, sin propagar excepciones.
  async function autenticar(entrada) {
    // Comprueba la forma de la entrada y obtiene una copia segura de las credenciales.
    const credenciales = validarCredenciales(entrada);
    // Una entrada mal formada termina aquí, sin buscar cuentas ni comparar contraseñas.
    if (credenciales === null) return { resultado: 'entrada_invalida' };

    // Declara la cuenta fuera del bloque protegido para usarla después.
    let cuenta;
    // La búsqueda ocurre antes de conocer la cuenta, por eso su fallo puede informarse como indisponibilidad.
    try {
      // Espera la búsqueda, entregando el correo sin modificarlo.
      cuenta = await buscarCuentaPorCorreo(credenciales.correo);
    } catch { // Captura la caída de la búsqueda sin conservar el error original.
      // Registra internamente solo la categoría del fallo.
      avisar('busqueda_no_disponible');
      // Comunica indisponibilidad sin detalle.
      return { resultado: 'no_disponible' };
    }

    // Reúne los datos de la cuenta; permanece vacío si no existe o no puede leerse.
    let datos = {};
    // Desde aquí, un fallo propio de una cuenta concreta no debe distinguirse de un rechazo.
    try {
      // Lee una sola vez cada dato necesario.
      const { id_usuario, rol, estado, password_hash } = cuenta ?? {};
      // Conserva una copia estable de lo leído.
      datos = { id_usuario, rol, estado, password_hash };
    } catch { // Una cuenta cuyos campos fallan al leerse se trata como si no tuviera datos.
      // Deja constancia interna sin datos de la cuenta.
      avisar('cuenta_ilegible');
    }
    // Obtiene los valores que intervienen en la decisión.
    const { id_usuario, rol, estado, password_hash } = datos;
    // Determina si hay un hash propio utilizable; sin él la cuenta nunca puede aceptarse.
    const tieneHash = typeof password_hash === 'string' && password_hash !== '';
    // Elige el hash propio o, si falta (incluida la cuenta inexistente), el de referencia.
    const hashComparado = tieneHash ? password_hash : hashReferencia;

    // Almacena la respuesta de la comparación.
    let coincide;
    // Protege la comparación, que puede fallar para un hash concreto o por completo.
    try {
      // Espera la comparación de la contraseña con el hash elegido.
      coincide = await verificarContrasena(credenciales.contrasena, hashComparado);
    } catch { // No conserva el error y distingue un fallo aislado de uno general con una comparación de respaldo.
      // Protege la comparación de respaldo.
      try {
        // Compara con el hash de referencia; su respuesta se ignora y nunca autoriza.
        await verificarContrasena(credenciales.contrasena, hashReferencia);
      } catch { // Dos fallos seguidos indican que el comparador no está disponible.
        // Registra la categoría del fallo general.
        avisar('comparacion_no_disponible');
        // Responde igual para cuentas existentes e inexistentes.
        return { resultado: 'no_disponible' };
      }
      // El respaldo funcionó: se anota un fallo aislado.
      avisar('comparacion_fallida_aislada');
      // El fallo aislado se presenta como un rechazo común.
      return { resultado: 'rechazado' };
    }

    // Combina las condiciones obligatorias: hash propio y coincidencia estrictamente true.
    const identidadComprobada = tieneHash && coincide === true;
    // Añade las condiciones de cuenta: estado activo y rol perteneciente a los aprobados.
    const autorizado = identidadComprobada && estado === ESTADO_HABILITADO && ROLES_RECONOCIDOS.has(rol);
    // Toda denegación devuelve lo mismo, sin indicar la causa ni emitir credencial.
    if (!autorizado) return { resultado: 'rechazado' };
    // Un identificador imposible revela datos inconsistentes: se detiene antes de emitir.
    if (!esIdentificadorValido(id_usuario)) {
      // La causa queda solo como código interno.
      avisar('identificador_inconsistente');
      // Hacia fuera es igual que una contraseña errónea, para no confirmarla.
      return { resultado: 'rechazado' };
    }

    // Almacena la credencial devuelta por el emisor.
    let credencial;
    // Protege la emisión, que solo se alcanza con una contraseña correcta.
    try {
      // Pide la credencial entregando los datos mínimos; con «calcularHuella» añade solo la huella derivada del hash, nunca el hash (TSK-114).
      credencial = await emitirCredencial({ id_usuario, rol, ...(calcularHuella === undefined ? {} : { huella: calcularHuella(password_hash) }) });
    } catch { // No conserva el error y evita que el fallo revele que la contraseña era correcta.
      // Registra internamente la categoría.
      avisar('emision_fallida');
      // Responde como cualquier rechazo.
      return { resultado: 'rechazado' };
    }
    // No declara éxito si el emisor devuelve algo distinto de un texto con contenido.
    if (typeof credencial !== 'string' || credencial === '') {
      // Distingue internamente una respuesta inválida de una excepción.
      avisar('emision_invalida');
      // Mantiene el mismo resultado externo.
      return { resultado: 'rechazado' };
    }

    // Construye una salida nueva con los campos permitidos; excluye hash, correo y estado.
    return { resultado: 'aceptado', usuario: { id_usuario, rol }, credencial };
  }

  // Expone únicamente la operación de autenticación y congela el objeto para impedir su sustitución.
  return Object.freeze({ autenticar });
}
