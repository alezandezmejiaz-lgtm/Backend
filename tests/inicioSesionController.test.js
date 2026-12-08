// TSK-045 (paso 6). Controlador con petición y respuesta dobles; no usa Express, red ni base de datos.
// Las cancelaciones se activan a mano: ninguna prueba demuestra que se detecte una desconexión real.

// Aserciones en modo estricto incluidas en Node.
import assert from 'node:assert/strict';
// Probador incluido en Node.
import test from 'node:test';
// Revisa el contenido completo de un error, incluidas propiedades ocultas.
import { inspect } from 'node:util';

// Controlador bajo prueba, neutralización de promesas nativas y lista de resultados.
import { crearInicioSesionController, neutralizarPromesaNativa, RESULTADOS_DE_ACCESO } from '../src/controllers/inicioSesionController.js';
// Servicio controlado real, para la ventana posterior a su cierre.
import { crearAccesoControladoService } from '../src/services/accesoControladoService.js';
// Cancelación propia del servicio controlado.
import { crearCancelacion } from '../src/utils/guardaSolicitud.js';
// Limitador real en memoria.
import { crearLimitadorIntentos } from '../src/utils/limitadorIntentos.js';
// Dobles de las operaciones de acceso y entrada sintética.
import { crearDobles, crearEntrada } from './dobles/autenticacionDobles.js';
// Dobles HTTP, política sintética y variantes asíncronas adversariales.
import { contarRechazosSinManejar, CREDENCIAL_CON_FORMA, crearPoliticaSintetica, crearRespuestaDoble, crearThenablesVigilados, ESTADOS_SINTETICOS, FABRICAS_ASINCRONAS, MARCADOR_SENSIBLE } from './dobles/httpDoble.js';
// Reloj controlado por la prueba, sin esperas ni temporizadores reales.
import { crearRelojDoble } from './dobles/relojDoble.js';

// Salida aceptada que además trae campos que nunca deben llegar a la respuesta.
const SALIDA_CON_EXTRAS = {
  // Marca la salida como aceptada para que el controlador intente publicarla.
  resultado: 'aceptado',
  // Texto con forma de credencial.
  credencial: CREDENCIAL_CON_FORMA,
  // Usuario con columnas sensibles añadidas.
  usuario: {
    // Mayor BIGINT con signo.
    id_usuario: '9223372036854775807',
    // Rol Usuario, uno de los dos que el controlador admite publicar.
    rol: 'Usuario',
    // Hash inventado que no debe aparecer en ninguna respuesta.
    password_hash: 'hash-ficticio',
    // Correo inventado que tampoco debe aparecer en la respuesta.
    correo: 'x@example.test'
  },
  // Dato sensible fuera del usuario.
  password_hash: 'hash-ficticio'
};

// Cuerpo de éxito que debe producir la plantilla sintética.
const CUERPO_ESPERADO = {
  // Credencial en su nombre ficticio.
  credencialSintetica: CREDENCIAL_CON_FORMA,
  // Agrupa solo identificador y rol, sin otros datos del usuario.
  usuarioSintetico: {
    // Identificador como texto, con todas sus cifras BIGINT.
    idSintetico: '9223372036854775807',
    // Rol copiado desde la salida del servicio.
    rolSintetico: 'Usuario'
  }
};

// Reúne las dependencias válidas mínimas para probar la construcción.
function dependenciasBase() {
  // Devuelve un juego nuevo en cada llamada.
  return {
    // Servicio vacío que basta para validar la construcción.
    accesoService: { autenticar() {} },
    // Lector vacío que solo cumple el requisito de ser una función.
    leerSolicitud() {},
    // Guarda vacía: no devuelve true y por tanto nunca autoriza.
    puedeEntregar() {},
    // Política sintética con las cinco reglas obligatorias.
    politicaRespuesta: crearPoliticaSintetica()
  };
}

// Monta el controlador con un servicio doble.
function montar({
  // Salida que devolverá el servicio.
  salida = SALIDA_CON_EXTRAS,
  // Error que lanzará el servicio, si se indica.
  error = null,
  // Reglas de status y plantilla que usará el escenario.
  politica = crearPoliticaSintetica(),
  // Lectura de la solicitud.
  leerSolicitud = (req) => ({ entrada: req.entrada, contexto: req.contexto }),
  // Guarda de entrega, favorable salvo que la prueba indique otra.
  puedeEntregar = () => true,
  // Receptor de avisos alternativo.
  registrarAviso,
  // Método de la respuesta que debe fallar.
  falla = null
} = {}) { // Permite el escenario de éxito sin opciones.
  // Registra las llamadas al servicio.
  const llamadas = [];
  // Registra los códigos internos.
  const avisos = [];
  // Doble del servicio de acceso, que no consulta cuentas ni calcula hashes.
  const accesoService = {
    // Sustituye la decisión de acceso.
    async autenticar(...argumentos) {
      // Anota los argumentos recibidos.
      llamadas.push(argumentos);
      // Falla cuando el escenario lo pide.
      if (error) {
        // Propaga el error configurado.
        throw error;
      }
      // Entrega la salida configurada.
      return salida;
    }
  };
  // Crea el controlador con las dependencias del escenario.
  const atender = crearInicioSesionController({
    // Doble del servicio de acceso, que no consulta cuentas ni calcula hashes.
    accesoService,
    // Entrega al controlador las reglas elegidas por la prueba.
    politicaRespuesta: politica,
    // Entrega el adaptador de lectura elegido por la prueba.
    leerSolicitud,
    // Entrega la guarda cuya respuesta decide la prueba.
    puedeEntregar,
    // Receptor indicado o uno que acumula los códigos.
    registrarAviso: registrarAviso ?? ((...argumentos) => avisos.push(argumentos))
  });
  // Prepara la respuesta doble.
  const { res, escrito } = crearRespuestaDoble({ falla });
  // Acumula los errores delegados.
  const errores = [];
  // Petición sintética con entrada y contexto.
  const req = {
    // Objeto reconocible para comprobar que llega intacto al servicio.
    entrada: { marca: 'entrada' },
    // Contexto con origen ficticio.
    contexto: { origen: 'origen-sintetico' }
  };
  // Ejecuta una petición completa.
  const ejecutar = () => atender(req, res, (fallo) => errores.push(fallo));
  // Entrega lo necesario para comprobar.
  return { ejecutar, llamadas, avisos, escrito, errores, req, res };
}

// Comprueba que lo escrito sea exactamente la denegación indicada.
function assertDenegacion(escrito, resultado) {
  // Compara status y cuerpos.
  assert.deepStrictEqual([escrito.estado, escrito.cuerpos], [ESTADOS_SINTETICOS[resultado], [{ marca: resultado }]]);
}

// Verifica que la composición exija todas las dependencias.
test('controlador: no se construye sin servicio, lector, guarda o política completa', () => {
  // Construir sin dependencias debe fallar en vez de usar valores por defecto.
  assert.throws(() => crearInicioSesionController(), TypeError);
  // Dependencias defectuosas, una cada vez.
  const casos = [
    // Servicio que no ofrece la operación autenticar.
    { accesoService: {} },
    // Omite el adaptador que obtiene entrada y contexto.
    { leerSolicitud: undefined },
    // Sin guarda de entrega.
    { puedeEntregar: undefined },
    // Receptor de avisos que es un texto y no una función.
    { registrarAviso: 'x' },
    // Omite las reglas de respuesta completas.
    { politicaRespuesta: undefined }
  ];
  // Prueba por separado cada dependencia defectuosa.
  for (const cambios of casos) {
    // La construcción debe fallar antes de poder atender peticiones.
    assert.throws(() => crearInicioSesionController({ ...dependenciasBase(), ...cambios }), TypeError);
  }
  // Falta una regla cada vez.
  for (const resultado of RESULTADOS_DE_ACCESO) {
    // Elimina la regla del resultado.
    const politicaRespuesta = crearPoliticaSintetica({ [resultado]: undefined });
    // La construcción debe fallar antes de poder atender peticiones.
    assert.throws(() => crearInicioSesionController({ ...dependenciasBase(), politicaRespuesta }), { message: 'Política de respuesta incompleta.' });
  }
});

// Verifica la restricción candidata de status.
test('controlador: restricción CANDIDATA de status, éxito en 2xx y denegaciones fuera de 2xx', () => {
  // Pares de resultado y status que contradicen la restricción candidata.
  const casos = [
    // Denegación presentada como éxito.
    ['rechazado', 200],
    // Éxito con status de error.
    ['aceptado', 400],
    // Status escrito como texto, que no debe convertirse a número.
    ['limitado', '493']
  ];
  // Ejecuta las comprobaciones con cada caso de la lista.
  for (const [resultado, estado] of casos) {
    // Sustituye solo el status de la regla.
    const regla = { ...crearPoliticaSintetica()[resultado], estado };
    // La construcción debe fallar antes de poder atender peticiones.
    assert.throws(() => crearInicioSesionController({ ...dependenciasBase(), politicaRespuesta: crearPoliticaSintetica({ [resultado]: regla }) }), TypeError);
  }
});

// Verifica el filtrado de las plantillas ante contenido adversarial.
test('controlador: las plantillas rechazan funciones, datos no permitidos y estructuras no planas', () => {
  // Plantillas de éxito que no deben admitirse.
  const exitos = [
    // Referencia a un dato sensible.
    { campo: 'password_hash' },
    // Valor fijo en el éxito que no referencia ningún dato permitido.
    { tipo: 'Bearer' },
    // Función que intentaría ejecutar código al construir el cuerpo.
    { campo: () => 'rol' },
    // Número que no es el nombre de un dato permitido.
    { campo: 1 },
    // Lista, una estructura que las plantillas no admiten.
    { campo: ['rol'] },
    // Referencia no permitida anidada.
    { grupo: { campo: 'correo' } },
    // Método toJSON que intentaría sustituir el cuerpo al serializar.
    { toJSON: () => ({}) },
    // Instancia que no es un objeto literal.
    new Date(0),
    // Regla sin cuerpo, que no puede completarse por defecto.
    undefined
  ];
  // Plantillas de denegación que no deben admitirse.
  const denegaciones = [
    // Función dentro de una constante, que debe rechazarse.
    { marca: () => 'x' },
    // Lista, una estructura que las plantillas no admiten.
    { marca: [] },
    // Valor que JSON omitiría en silencio.
    { marca: undefined },
    // Número no representable en JSON.
    { marca: Number.NaN },
    // Texto en lugar de objeto.
    'texto'
  ];
  // Reúne cada caso con su regla.
  const casos = [
    // Asocia cada plantilla defectuosa con la regla de aceptación.
    ...exitos.map((cuerpo) => ['aceptado', cuerpo]),
    // Asocia cada constante defectuosa con la regla de rechazo.
    ...denegaciones.map((cuerpo) => ['rechazado', cuerpo])
  ];
  // Ejecuta las comprobaciones con cada caso de la lista.
  for (const [resultado, cuerpo] of casos) {
    // Compone la regla defectuosa.
    const regla = { estado: ESTADOS_SINTETICOS[resultado], cuerpo };
    // La construcción debe fallar antes de poder atender peticiones.
    assert.throws(() => crearInicioSesionController({ ...dependenciasBase(), politicaRespuesta: crearPoliticaSintetica({ [resultado]: regla }) }), { message: 'Política de respuesta incompleta.' });
  }
});

// Verifica que inspeccionar una política hostil produzca siempre el mismo error sin datos.
test('controlador: getters, Proxy y ciclos en la política producen un error fijo sin causa ni datos', () => {
  // Función que lanza el marcador, usada como getter o trampa.
  const lanzar = () => {
    // Simula un error con información sensible.
    throw new Error(MARCADOR_SENSIBLE);
  };
  // Crea un objeto literal cuya propiedad indicada lanza al leerse.
  const conGetter = (nombre) => Object.defineProperty({}, nombre, { get: lanzar, enumerable: true });
  // Crea un Proxy sobre un objeto literal con la trampa indicada.
  const conTrampa = (trampa, base = { marca: 'x' }) => new Proxy(base, { [trampa]: lanzar });
  // Crea un Proxy ya revocado, que falla ante cualquier inspección.
  const revocado = () => {
    // Construye el Proxy revocable.
    const { proxy, revoke } = Proxy.revocable({}, {});
    // Lo invalida antes de entregarlo.
    revoke();
    // Entrega el Proxy inservible.
    return proxy;
  };
  // Objeto que se contiene a sí mismo.
  const cicloDirecto = {};
  // Cierra el ciclo directo.
  cicloDirecto.propio = cicloDirecto;
  // Primer eslabón de un ciclo indirecto.
  const cicloIndirecto = { grupo: {} };
  // El nieto vuelve a apuntar a la raíz.
  cicloIndirecto.grupo.vuelta = cicloIndirecto;
  // Plantillas hostiles que se prueban en el éxito y en una denegación.
  const plantillas = [
    // Getter en el primer nivel.
    conGetter('campo'),
    // Getter anidado.
    { grupo: conGetter('campo') },
    // Proxy que falla al consultar su prototipo.
    conTrampa('getPrototypeOf'),
    // Proxy que falla al enumerar sus claves.
    conTrampa('ownKeys'),
    // Proxy que falla al describir una propiedad.
    conTrampa('getOwnPropertyDescriptor'),
    // Proxy que falla al leer un valor.
    conTrampa('get'),
    // Proxy revocado.
    revocado(),
    // Ciclo directo.
    cicloDirecto,
    // Ciclo indirecto.
    cicloIndirecto
  ];
  // Políticas hostiles en los niveles superiores a la plantilla.
  const politicas = [
    // Getter de una regla.
    Object.defineProperty(crearPoliticaSintetica(), 'rechazado', { get: lanzar }),
    // Getter del status.
    crearPoliticaSintetica({ rechazado: conGetter('estado') }),
    // Getter del cuerpo con un status válido.
    crearPoliticaSintetica({ rechazado: Object.defineProperty({ estado: 491 }, 'cuerpo', { get: lanzar }) }),
    // Proxy de la política completa.
    conTrampa('get', crearPoliticaSintetica()),
    // Proxy de una regla.
    crearPoliticaSintetica({ aceptado: conTrampa('get') }),
    // Política revocada.
    revocado(),
    // Cada plantilla hostil colocada en el éxito.
    ...plantillas.map((cuerpo) => crearPoliticaSintetica({ aceptado: { estado: 299, cuerpo } })),
    // Cada plantilla hostil colocada en una denegación.
    ...plantillas.map((cuerpo) => crearPoliticaSintetica({ rechazado: { estado: 491, cuerpo } }))
  ];
  // Comprueba cada política hostil.
  for (const politicaRespuesta of politicas) {
    // Intenta construir y captura el error entregado.
    assert.throws(() => crearInicioSesionController({ ...dependenciasBase(), politicaRespuesta }), (error) => {
      // El tipo y el mensaje son siempre los mismos.
      assert.deepStrictEqual([error.name, error.message], ['TypeError', 'Política de respuesta incompleta.']);
      // No conserva el error original como causa.
      assert.equal(Object.hasOwn(error, 'cause'), false);
      // Ni siquiera la inspección completa contiene el marcador.
      assert.equal(inspect(error, { showHidden: true, depth: 5 }).includes(MARCADOR_SENSIBLE), false);
      // Confirma que el error es el esperado.
      return true;
    });
  }
});

// Verifica que reutilizar un objeto sin formar un ciclo siga permitido.
test('controlador: un objeto repetido que no forma ciclo se admite en la plantilla', () => {
  // Constante compartida por dos propiedades.
  const compartido = { marca: 'x' };
  // Regla que la usa dos veces.
  const rechazado = { estado: 491, cuerpo: { uno: compartido, dos: compartido } };
  // La construcción no debe fallar.
  assert.doesNotThrow(() => crearInicioSesionController({ ...dependenciasBase(), politicaRespuesta: crearPoliticaSintetica({ rechazado }) }));
});

// Verifica de forma aislada las cadenas de promesas nativas que terminan rechazadas.
test('neutralización: una promesa nativa anidada y rechazada queda manejada', async () => {
  // Formas de anidar un rechazo dentro de promesas nativas.
  const fabricas = [
    // Promesa que adopta otra rechazada.
    () => new Promise((resolver) => resolver(Promise.reject(new Error(MARCADOR_SENSIBLE)))),
    // Continuación que devuelve una rechazada.
    () => Promise.resolve().then(() => Promise.reject(new Error(MARCADOR_SENSIBLE))),
    // Función asíncrona que devuelve una rechazada.
    async () => Promise.reject(new Error(MARCADOR_SENSIBLE)),
    // Dos niveles de adopción.
    () => new Promise((resolver) => resolver(new Promise((interior) => interior(Promise.reject(new Error(MARCADOR_SENSIBLE))))))
  ];
  // Comprueba cada forma por separado.
  for (const fabricar of fabricas) {
    // Observa los rechazos mientras se neutraliza.
    const sinManejar = await contarRechazosSinManejar(async () => {
      // La promesa se reconoce como nativa y neutralizable.
      assert.equal(neutralizarPromesaNativa(fabricar()), true);
    });
    // Ningún rechazo quedó pendiente.
    assert.equal(sinManejar, 0);
  }
});

// Verifica que sustituir el then de una promesa nativa no provoque su ejecución.
test('neutralización: usa el then intrínseco y no el then propio de la promesa', async () => {
  // Cuenta las invocaciones del then sustituido.
  let invocaciones = 0;
  // Observa los rechazos del proceso.
  const sinManejar = await contarRechazosSinManejar(async () => {
    // Crea una promesa nativa rechazada.
    const promesa = Promise.reject(new Error(MARCADOR_SENSIBLE));
    // Le asigna un then propio que no debe ejecutarse.
    promesa.then = () => {
      // Registraría una ejecución indebida.
      invocaciones += 1;
    };
    // Se neutraliza correctamente.
    assert.equal(neutralizarPromesaNativa(promesa), true);
  });
  // Ni ejecución ajena ni rechazo pendiente.
  assert.deepStrictEqual([invocaciones, sinManejar], [0, 0]);
});

// Documenta las promesas que la neutralización deja intactas a propósito.
test('FRONTERA ASÍNCRONA: subclases, constructor propio y thenables no se neutralizan ni se ejecutan', () => {
  // Cuenta el código ajeno que llegara a ejecutarse.
  let ejecuciones = 0;
  // Subclase cuyo constructor es código ajeno.
  class PromesaDerivada extends Promise {
    // Anota cada construcción.
    constructor(ejecutor) {
      // Inicializa la promesa base.
      super(ejecutor);
      // Registra la ejecución.
      ejecuciones += 1;
    }
  }
  // Crea una instancia rechazada de la subclase.
  const derivada = PromesaDerivada.reject(new Error(MARCADOR_SENSIBLE));
  // Promesa nativa rechazada a la que se añadirá un constructor propio.
  const alterada = Promise.reject(new Error(MARCADOR_SENSIBLE));
  // Define un getter que anota si alguien lo lee.
  Object.defineProperty(alterada, 'constructor', {
    // Permite retirar el getter antes de manejar el rechazo.
    configurable: true,
    // Código ajeno que no debe ejecutarse.
    get: () => {
      // Registra la lectura.
      ejecuciones += 1;
      // Devuelve el constructor normal.
      return Promise;
    }
  });
  // Toma la cuenta previa, que incluye la construcción hecha por la propia prueba.
  const previas = ejecuciones;
  // Ninguna de las dos se neutraliza.
  assert.deepStrictEqual([neutralizarPromesaNativa(derivada), neutralizarPromesaNativa(alterada)], [false, false]);
  // La neutralización no ejecutó código ajeno.
  assert.equal(ejecuciones, previas);
  // Retira el getter propio.
  delete alterada.constructor;
  // La prueba maneja la subclase, porque el código bajo prueba no lo hace.
  derivada.catch(() => {});
  // La prueba maneja también la promesa alterada.
  alterada.catch(() => {});
});

// Verifica que el lector solo se acepte como objeto literal de datos, sin ejecutar nada del valor rechazado.
test('controlador: una lectura que no es dato plano deniega sin llamar al servicio ni ejecutar getters', async () => {
  // Cuenta el código ajeno que llegara a ejecutarse.
  const uso = { ejecuciones: 0 };
  // Función ajena que anota su ejecución y no devuelve nada.
  const ajeno = () => {
    // Registra la ejecución indebida.
    uso.ejecuciones += 1;
  };
  // Campos que harían parecer válida una lectura.
  const campos = () => ({ entrada: {}, contexto: { origen: 'origen-sintetico' } });
  // Crea una promesa nativa resuelta con constructor propio, then no invocable y los dos campos.
  const alterada = () => {
    // Parte de una promesa resuelta, sin ningún rechazo que manejar.
    const promesa = Object.assign(Promise.resolve(), campos(), { then: undefined });
    // Añade un constructor propio, que impide neutralizarla.
    Object.defineProperty(promesa, 'constructor', { get: ajeno });
    // Entrega la promesa alterada.
    return promesa;
  };
  // Crea una promesa que solo muestra los dos campos y aparenta ser un objeto literal.
  const disfrazada = () => Object.setPrototypeOf(Object.assign(Promise.resolve(), campos()), Object.prototype);
  // Lecturas que deben rechazarse.
  const lecturas = [
    // Promesa alterada del defecto detectado.
    alterada,
    // Promesa con prototipo de objeto literal.
    disfrazada,
    // Proxy con trampas vigiladas sobre un objeto válido.
    () => new Proxy(campos(), {
      // Vigila la lectura de propiedades.
      get(destino, clave) {
        // Anota que se ejecutó la trampa.
        ajeno();
        // Entrega el valor real.
        return destino[clave];
      },
      // Vigila la consulta del prototipo.
      getPrototypeOf(destino) {
        // Anota que se ejecutó la trampa.
        ajeno();
        // Entrega el prototipo real.
        return Reflect.getPrototypeOf(destino);
      },
      // Vigila la enumeración de claves.
      ownKeys(destino) {
        // Anota que se ejecutó la trampa.
        ajeno();
        // Entrega las claves reales.
        return Reflect.ownKeys(destino);
      }
    }),
    // Getter en entrada.
    () => Object.defineProperty({ contexto: {} }, 'entrada', { get: ajeno, enumerable: true }),
    // Getter en contexto.
    () => Object.defineProperty({ entrada: {} }, 'contexto', { get: ajeno, enumerable: true }),
    // Getter then añadido a los dos campos.
    () => Object.defineProperty(campos(), 'then', { get: ajeno }),
    // Propiedad adicional.
    () => ({ ...campos(), extra: 1 }),
    // Falta el contexto.
    () => ({ entrada: {} }),
    // Campos heredados del prototipo.
    () => Object.create(campos()),
    // Instancia de una clase.
    () => Object.assign(new (class Lectura {})(), campos()),
    // Arreglo con los campos añadidos.
    () => Object.assign([], campos()),
    // Ausencia de valor.
    () => null
  ];
  // Comprueba cada lectura.
  for (const leerSolicitud of lecturas) {
    // Monta el escenario con ese lector.
    const escenario = montar({ leerSolicitud });
    // Ejecuta observando los rechazos.
    const sinManejar = await contarRechazosSinManejar(escenario.ejecutar);
    // No hay rechazos pendientes en estos casos.
    assert.equal(sinManejar, 0);
    // El servicio no se llamó.
    assert.equal(escenario.llamadas.length, 0);
    // Se responde indisponibilidad.
    assertDenegacion(escenario.escrito, 'no_disponible');
  }
  // No se ejecutó ningún getter ni trampa.
  assert.equal(uso.ejecuciones, 0);
});

// Verifica que los thenables ajenos denieguen sin que se invoque su then.
test('controlador: no invoca then ajeno, aunque anide un rechazo o forme un ciclo', async () => {
  // Thenables con contador de invocaciones.
  const { thenables, uso } = crearThenablesVigilados();
  // Recorre el anidado y el cíclico.
  for (const thenable of thenables) {
    // Cada uno se usa como respuesta de la guarda y del lector.
    for (const opciones of [{ puedeEntregar: () => thenable }, { leerSolicitud: () => thenable }]) {
      // Monta el escenario.
      const escenario = montar(opciones);
      // Ejecuta observando los rechazos.
      const sinManejar = await contarRechazosSinManejar(escenario.ejecutar);
      // Ningún rechazo pendiente, porque la promesa interior nunca llegó a crearse.
      assert.equal(sinManejar, 0);
      // Deniega sin credencial.
      assertDenegacion(escenario.escrito, 'no_disponible');
    }
  }
  // El then ajeno no se invocó ninguna vez.
  assert.equal(uso.invocaciones, 0);
});

// Verifica que las variantes probadas de guarda y lector se denieguen sin dejar rechazos pendientes.
test('controlador: las variantes asíncronas probadas de guarda y lector deniegan sin rechazos pendientes', async () => {
  // Recorre cada variante asíncrona.
  for (const fabricar of FABRICAS_ASINCRONAS) {
    // La variante se usa como respuesta de la guarda y como respuesta del lector.
    for (const opciones of [{ puedeEntregar: fabricar }, { leerSolicitud: fabricar }]) {
      // Monta el escenario.
      const escenario = montar(opciones);
      // Ejecuta observando los rechazos del proceso.
      const sinManejar = await contarRechazosSinManejar(escenario.ejecutar);
      // Ningún rechazo quedó pendiente.
      assert.equal(sinManejar, 0);
      // Se responde indisponibilidad sin credencial.
      assertDenegacion(escenario.escrito, 'no_disponible');
      // Los códigos internos no arrastran el marcador.
      assert.equal(inspect(escenario.avisos, { depth: 5 }).includes(MARCADOR_SENSIBLE), false);
      // Con un lector asíncrono no se llama al servicio.
      if (opciones.leerSolicitud) assert.equal(escenario.llamadas.length, 0);
    }
  }
});

// Verifica la minimización de datos en el éxito.
test('controlador: el éxito solo publica credencial, identificador y rol, con no-store', async () => {
  // Crea el escenario con una salida aceptada que trae datos sobrantes.
  const escenario = montar();
  // Ejecuta el manejador y espera a que termine de responder.
  await escenario.ejecutar();
  // Cuerpo exacto, sin columnas sensibles.
  assert.deepStrictEqual(escenario.escrito.cuerpos, [CUERPO_ESPERADO]);
  // El controlador solo escribe la cabecera de no almacenamiento.
  assert.deepStrictEqual(escenario.escrito.cabeceras, { 'Cache-Control': 'no-store' });
  // Status de la política.
  assert.equal(escenario.escrito.estado, ESTADOS_SINTETICOS.aceptado);
  // La entrada y el contexto llegaron al servicio sin alterarse.
  assert.deepStrictEqual(escenario.llamadas, [[escenario.req.entrada, escenario.req.contexto]]);
});

// Verifica la traducción de cada denegación.
test('controlador: cada denegación escribe su constante, sin datos del servicio', async () => {
  // Recorre las cuatro denegaciones.
  for (const resultado of RESULTADOS_DE_ACCESO.slice(1)) {
    // La salida incluye datos que no deben propagarse.
    const escenario = montar({ salida: { ...SALIDA_CON_EXTRAS, resultado } });
    // Ejecuta el manejador y espera a que termine de responder.
    await escenario.ejecutar();
    // Status y cuerpo constantes.
    assertDenegacion(escenario.escrito, resultado);
    // Exige que la respuesta quede marcada como no almacenable.
    assert.equal(escenario.escrito.cabeceras['Cache-Control'], 'no-store');
  }
});

// Verifica que ni la política original ni el receptor del cuerpo alteren respuestas posteriores.
test('controlador: modificar la política o un cuerpo ya enviado no altera la siguiente respuesta', async () => {
  // Política que se modificará.
  const politica = crearPoliticaSintetica();
  // Crea el controlador con las dependencias del escenario.
  const escenario = montar({ salida: { resultado: 'rechazado' }, politica });
  // Altera el status original.
  politica.rechazado.estado = 200;
  // Añade un dato a la constante original.
  politica.rechazado.cuerpo.extra = 'dato-ajeno';
  // Atiende la primera petición.
  await escenario.ejecutar();
  // Altera el objeto que ya se entregó a la respuesta.
  escenario.escrito.cuerpos[0].extra = 'dato-ajeno';
  // Atiende la segunda petición.
  await escenario.ejecutar();
  // La segunda respuesta conserva status y constante originales.
  assert.deepStrictEqual([escenario.escrito.estado, escenario.escrito.cuerpos[1]], [ESTADOS_SINTETICOS.rechazado, { marca: 'rechazado' }]);
});

// Verifica la denegación ante anomalías del servicio o de la lectura.
test('controlador: lectura, servicio o salida anómalos deniegan sin propagar detalles', async () => {
  // Marcador que no debe salir.
  const fallo = new Error('detalle-interno-sintetico');
  // Casos con su código interno esperado.
  const casos = [
    // El doble del servicio falla con un error que contiene un marcador.
    [{ error: fallo }, 'solicitud_no_procesada'],
    // El servicio devuelve null en lugar de un resultado.
    [{ salida: null }, 'solicitud_no_procesada'],
    // Resultado desconocido, aunque traiga credencial.
    [{ salida: { ...SALIDA_CON_EXTRAS, resultado: 'otro' } }, 'resultado_no_reconocido'],
    // Nombre heredado de Object, que no es una regla.
    [{ salida: { resultado: 'toString' } }, 'resultado_no_reconocido'],
    // El adaptador de lectura falla antes de llamar al servicio.
    [{ leerSolicitud: () => { throw fallo; } }, 'solicitud_no_procesada']
  ];
  // Ejecuta las comprobaciones con cada caso de la lista.
  for (const [opciones, codigo] of casos) {
    // Crea un escenario independiente con las opciones del caso.
    const escenario = montar(opciones);
    // Ejecuta el manejador y espera a que termine de responder.
    await escenario.ejecutar();
    // Todas las anomalías deben producir la misma indisponibilidad.
    assertDenegacion(escenario.escrito, 'no_disponible');
    // Un único código sin datos.
    assert.deepStrictEqual(escenario.avisos, [[codigo]]);
    // Si falló el lector, el servicio no se llamó.
    if (opciones.leerSolicitud) assert.equal(escenario.llamadas.length, 0);
  }
});

// Verifica que no se publiquen datos que no cumplan su forma.
test('controlador: credencial, identificador o rol sin la forma esperada se responden como rechazo', async () => {
  // Variantes de la credencial.
  const credenciales = [
    // Credencial sin contenido.
    '',
    // Hash ficticio con forma de Argon2.
    '$argon2id$v=19$m=1,t=1,p=1$sal$resumen',
    // Dato personal ficticio colocado donde debería ir la credencial.
    'x@example.test',
    // Texto con un segmento menos que un JWT compacto.
    'uno.dos',
    // Objeto que al serializar imitaría un texto con forma de JWT.
    { toJSON: () => 'a.b.c' }
  ];
  // Identidades incompletas o con datos fuera de su forma.
  const usuarios = [
    // La salida aceptada no incluye identidad.
    undefined,
    // Número que podría haber perdido precisión antes de llegar.
    { id_usuario: 101, rol: 'Usuario' },
    // Identificador que contiene un correo.
    { id_usuario: 'x@example.test', rol: 'Usuario' },
    // Texto ajeno a los dos roles, que no debe publicarse.
    { id_usuario: '101', rol: 'hash-ficticio' },
    // Identidad que solo trae el identificador.
    { id_usuario: '101' }
  ];
  // Reúne todas las salidas defectuosas.
  const salidas = [
    // Genera una salida defectuosa por cada credencial inválida.
    ...credenciales.map((credencial) => ({ ...SALIDA_CON_EXTRAS, credencial })),
    // Genera una salida defectuosa por cada identidad inválida.
    ...usuarios.map((usuario) => ({ ...SALIDA_CON_EXTRAS, usuario }))
  ];
  // Comprueba por separado cada salida defectuosa.
  for (const salida of salidas) {
    // Crea el escenario cuyo servicio devuelve esa salida.
    const escenario = montar({ salida });
    // Ejecuta el manejador y espera a que termine de responder.
    await escenario.ejecutar();
    // Se responde exactamente como un rechazo.
    assertDenegacion(escenario.escrito, 'rechazado');
    // Queda un código interno.
    assert.deepStrictEqual(escenario.avisos, [['aceptacion_no_publicable']]);
  }
});

// Verifica la guarda de entrega con respuestas no favorables.
test('controlador: una guarda que no devuelve true sustituye éxito y rechazo por la misma indisponibilidad', async () => {
  // Guardas que no autorizan.
  const guardas = [
    // La guarda responde false.
    () => false,
    // Valor verdadero que no es el booleano true.
    () => 1,
    // La guarda falla con una excepción síncrona.
    () => { throw new Error('detalle-interno-sintetico'); },
    // Asíncrona favorable, que no se admite.
    async () => true,
    // La guarda devuelve una promesa rechazada, que no debe quedar sin manejar.
    async () => { throw new Error('detalle-interno-sintetico'); }
  ];
  // Comprueba cada forma de no autorizar la entrega.
  for (const puedeEntregar of guardas) {
    // Prueba un éxito y un rechazo.
    for (const resultado of ['aceptado', 'rechazado']) {
      // Crea un escenario independiente con las opciones del caso.
      const escenario = montar({ salida: { ...SALIDA_CON_EXTRAS, resultado }, puedeEntregar });
      // Ejecuta el manejador y espera a que termine de responder.
      await escenario.ejecutar();
      // Misma indisponibilidad sin credencial.
      assertDenegacion(escenario.escrito, 'no_disponible');
      // El receptor debe recibir exactamente un código, sin datos adicionales.
      assert.deepStrictEqual(escenario.avisos, [['entrega_no_permitida']]);
    }
  }
});

// Verifica el orden entre la guarda, la cancelación y la escritura.
test('controlador: la guarda corre justo antes de escribir y se respeta la cancelación que ella active', async () => {
  // Cancelación del servicio controlado que la prueba activa a mano.
  const cancelacion = crearCancelacion();
  // Acumula el estado de la respuesta al consultar la guarda.
  const observado = [];
  // Guarda que cancela y aun así devuelve true.
  const puedeEntregar = (req, res) => {
    // Anota que aún no se había escrito el status y que recibe la misma petición y respuesta.
    observado.push([req === escenario.req, res === escenario.res, escenario.escrito.estado]);
    // Activa la cancelación durante la propia guarda.
    cancelacion.cancelar();
    // Devuelve true para demostrar que la cancelación prevalece.
    return true;
  };
  // Monta con un contexto que lleva la cancelación.
  const escenario = montar({ puedeEntregar, leerSolicitud: () => ({ entrada: {}, contexto: { origen: 'origen-sintetico', cancelacion } }) });
  // Ejecuta el manejador y espera a que termine de responder.
  await escenario.ejecutar();
  // La guarda corrió antes de escribir.
  assert.deepStrictEqual(observado, [[true, true, null]]);
  // No se entregó la credencial.
  assertDenegacion(escenario.escrito, 'no_disponible');
});

// Reproduce la ventana entre el cierre del servicio real y el envío.
test('controlador: cancelar tras el cierre de M2a impide enviar el token; LÍMITE: no cuenta como fallo', async () => {
  // Reloj controlado por la prueba, sin esperas ni temporizadores reales.
  const reloj = crearRelojDoble();
  // Operaciones de acceso simuladas con una credencial de forma válida.
  const { dependencias } = crearDobles({ credencial: CREDENCIAL_CON_FORMA });
  // Limitador que admite un solo fallo o intento en curso.
  const limitador = crearLimitadorIntentos({
    // Fuente de tiempo del limitador, controlada por la prueba.
    ahora: reloj.ahora,
    // Duración durante la cual se acumulan los fallos.
    ventanaFallosMs: 100000,
    // Un solo fallo o intento en curso por origen.
    maximoFallosPorOrigen: 1,
    // Máximo por cuenta y origen.
    maximoFallosPorCuentaYOrigen: 1,
    // Duración durante la cual se cuentan todas las solicitudes.
    ventanaVolumenMs: 100000,
    // Margen de solicitudes para que el volumen no interfiera.
    maximoVolumenPorOrigen: 10,
    // Capacidad de la tabla para que no se sature.
    maximoClaves: 10,
    // Un trabajo a la vez.
    maximoTrabajos: 1,
    // Máximo de unidades por origen o clave de cuenta retenida.
    maximoUnidadesClave: 64
  });
  // Compone la implementación real de M2a y M1 con dependencias simuladas.
  const real = crearAccesoControladoService({
    // Dobles de búsqueda, comparación y emisión.
    ...dependencias,
    // Presupuesto estrecho que permite observar la contabilidad.
    limitador,
    // Usa el correo ficticio como clave de presupuesto.
    claveCorreo: (correo) => correo,
    // Simula que los controles observables siguen activos.
    controlesDisponibles: () => true,
    // El plazo solo vence si la prueba avanza el reloj.
    programar: reloj.programar,
    // Plazo máximo de respuesta simulado, en milisegundos.
    plazoMs: 100
  });
  // Cancelación del servicio controlado que la prueba activa a mano.
  const cancelacion = crearCancelacion();
  // Resultados que entregó el servicio real.
  const cerrados = [];
  // Envoltorio que cancela cuando el servicio ya resolvió.
  const accesoService = {
    // Delega y cancela después del cierre.
    async autenticar(entrada, contexto) {
      // Espera el desenlace definitivo del servicio.
      const salida = await real.autenticar(entrada, contexto);
      // Anota el resultado ya cerrado.
      cerrados.push(salida.resultado);
      // Cancela dentro de la ventana previa al envío.
      cancelacion.cancelar();
      // Entrega la salida original.
      return salida;
    }
  };
  // Crea el controlador que debe retener el token cancelado.
  const atender = crearInicioSesionController({
    // Entrega el servicio real con la cancelación posterior a su cierre.
    accesoService,
    // Usa reglas inventadas que no representan un contrato.
    politicaRespuesta: crearPoliticaSintetica(),
    // Contexto con la cancelación.
    leerSolicitud: () => ({ entrada: crearEntrada(), contexto: { origen: 'origen-sintetico', cancelacion } }),
    // Guarda favorable: la denegación proviene de la cancelación.
    puedeEntregar: () => true
  });
  // Objeto que anota lo que se escribiría como respuesta.
  const { res, escrito } = crearRespuestaDoble();
  // Ejecuta el manejador y espera a que termine de responder.
  await atender({}, res, () => {});
  // El servicio había aceptado.
  assert.deepStrictEqual(cerrados, ['aceptado']);
  // El token no se envió.
  assertDenegacion(escrito, 'no_disponible');
  // LÍMITE ABIERTO: M2a ya había liberado el presupuesto, así que el siguiente intento no queda limitado.
  assert.equal((await real.autenticar(crearEntrada(), { origen: 'origen-sintetico' })).resultado, 'aceptado');
});

// Verifica los fallos del objeto de respuesta.
test('controlador: si la respuesta falla delega un error fijo; sin cabecera no llama al servicio', async () => {
  // Recorre cada método que puede fallar.
  for (const falla of ['set', 'status', 'json']) {
    // Monta con ese fallo.
    const escenario = montar({ falla });
    // La atención no rechaza.
    await escenario.ejecutar();
    // La continuación recibe un solo error con mensaje constante.
    assert.deepStrictEqual(escenario.errores.map((error) => error.message), ['Inicio de sesión no disponible.']);
    // Sin detalles ni credencial en el error.
    assert.equal(/detalle-interno|firma-sintetica/.test(inspect(escenario.errores[0], { showHidden: true, depth: 5 })), false);
    // No debe haberse enviado ningún contenido.
    assert.equal(escenario.escrito.cuerpos.length, 0);
    // Sin cabecera no se procesan credenciales.
    assert.equal(escenario.llamadas.length, falla === 'set' ? 0 : 1);
    // El receptor debe recibir exactamente un código, sin datos adicionales.
    assert.deepStrictEqual(escenario.avisos, [['envio_fallido']]);
  }
});

// Verifica el aislamiento del receptor, de la continuación y de la consola.
test('controlador: receptor o continuación defectuosos no rechazan la atención ni se usa la consola', async (contexto) => {
  // Sustituye los métodos de consola para contar cualquier escritura.
  const consola = ['log', 'info', 'warn', 'error', 'debug', 'trace'].map((metodo) => contexto.mock.method(console, metodo, () => {}));
  // Receptor que siempre falla.
  const registrarAviso = () => {
    // Simula un receptor defectuoso.
    throw new Error('receptor');
  };
  // Monta una salida anómala con ese receptor.
  const escenario = montar({ salida: null, registrarAviso });
  // Ejecuta el manejador y espera a que termine de responder.
  await escenario.ejecutar();
  // La denegación no cambia.
  assertDenegacion(escenario.escrito, 'no_disponible');
  // Construye un manejador para probar una continuación ausente.
  const atender = crearInicioSesionController(dependenciasBase());
  // No rechaza aunque no exista continuación.
  await atender({}, crearRespuestaDoble({ falla: 'set' }).res, undefined);
  // No hubo escritura en consola.
  assert.equal(consola.reduce((total, metodo) => total + metodo.mock.callCount(), 0), 0);
});
