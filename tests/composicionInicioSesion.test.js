// TSK-045 (paso 6). Recorrido route → controller → services → repository → models.
// Reales: Sequelize, Argon2id y JWT. Dobles: router, respuesta, conexión MySQL, relojes y temporizador.
// No demuestra Express, MySQL, TLS, desconexiones reales, RNF-014, RNF-080 ni antienumeración.

// Aserciones en modo estricto incluidas en Node.
import assert from 'node:assert/strict';
// Genera la clave sintética en memoria.
import { randomBytes } from 'node:crypto';
// Permite cargar Sequelize, que es CommonJS.
import { createRequire } from 'node:module';
// Permite observar intentos de escuchar o conectar.
import net from 'node:net';
// Probador incluido en Node.
import test from 'node:test';
// Revisa el contenido completo de avisos y errores.
import { inspect } from 'node:util';

// Función que une las capas y registra la ruta.
import { componerInicioSesion } from '../src/config/composicionInicioSesion.js';
// Verificador de los tokens emitidos.
import { crearCredencialJwt } from '../src/utils/credencialJwt.js';
// Genera el hash real de la contraseña sintética.
import { generarHash } from '../src/utils/hashContrasena.js';
// Datos sintéticos de entrada.
import { CONTRASENA_SINTETICA, CORREO_SINTETICO, crearEntrada } from './dobles/autenticacionDobles.js';
// Router, respuesta, política y valores sintéticos de las pruebas.
import { contarRechazosSinManejar, crearPoliticaSintetica, crearRespuestaDoble, crearRouterDoble, crearThenablesVigilados, ESTADOS_SINTETICOS, FABRICAS_ASINCRONAS, MARCADOR_SENSIBLE, RUTA_SINTETICA } from './dobles/httpDoble.js';
// Reloj controlado por la prueba, sin esperas ni temporizadores reales.
import { crearRelojDoble } from './dobles/relojDoble.js';

// Carga la librería real de persistencia.
const { Sequelize, DataTypes } = createRequire(import.meta.url)('sequelize');

// Construye una fila ficticia con los alias que Sequelize produce en la unión.
function fila(password_hash, cambios = {}) {
  // Entrega una cuenta activa y aplica las variaciones.
  return {
    // Mayor BIGINT con signo, como texto.
    id_usuario: '9223372036854775807',
    // Único estado de cuenta que permite el acceso.
    estado: 'activo',
    // Hash que la prueba coloca en la fila simulada.
    password_hash,
    // Nombre del rol unido.
    'rol.nombre': 'Usuario',
    // Sobrescribe las columnas que la prueba quiera alterar.
    ...cambios
  };
}

// Construye la configuración completa sin servidor ni base de datos.
function preparar({
  // Filas que devolverá la conexión sustituida.
  filas = [],
  // Error de la conexión sustituida.
  error = null
} = {}) { // Permite el escenario sin cuenta.
  // Instancia real sin credenciales ni registro de consultas.
  const sequelize = new Sequelize({ dialect: 'mysql', logging: false });
  // Sentencias que se intentaron ejecutar.
  const sentencias = [];
  // Objeto que ocupa el lugar de una conexión MySQL.
  const conexion = {
    // Responde sin consultar nada.
    query({ sql }, retorno) {
      // Guarda el SQL generado para examinarlo sin ejecutarlo.
      sentencias.push(sql);
      // Devuelve el resultado de forma asíncrona.
      queueMicrotask(() => retorno(error, filas));
      // Ofrece el método que Sequelize invoca sobre lo devuelto.
      return { setMaxListeners() {} };
    },
    // Recibe la lectura preparada, con el texto SQL y los parámetros separados.
    execute(sql, parametros, retorno) {
      // Guarda el SQL con marcadores; los parámetros no se ejecutan ni se interpretan.
      sentencias.push(sql);
      // Devuelve el resultado de forma asíncrona.
      queueMicrotask(() => retorno(error, filas));
      // Ofrece el método que Sequelize invoca sobre lo devuelto.
      return { setMaxListeners() {} };
    }
  };
  // Sustituye la obtención de conexiones.
  sequelize.connectionManager.getConnection = async () => conexion;
  // No hay conexión que devolver.
  sequelize.connectionManager.releaseConnection = () => {};
  // Reloj y temporizador que solo avanzan cuando la prueba lo pide.
  const reloj = crearRelojDoble();
  // Estado de los controles observables, modificable por la prueba.
  const controles = { disponibles: true };
  // Parámetros del token creados solo para esta ejecución.
  const jwt = {
    // Clave efímera en memoria.
    clave: randomBytes(32),
    // Nombre inventado de quien firma.
    emisor: 'emisor-sintetico',
    // Nombre inventado de quien consume el token.
    audiencia: 'audiencia-sintetica',
    // Duraciones de prueba, sin relación con valores propuestos.
    duracionesSegundos: { Usuario: 60, Administrador: 30 },
    // Reloj de época fijo.
    ahoraSegundos: () => 1_800_000_000
  };
  // Router en memoria que anota los registros sin abrir ningún puerto.
  const doble = crearRouterDoble();
  // Códigos fijos de incidencia, sin datos de la solicitud ni de la cuenta.
  const avisos = [];
  // Límites pequeños de prueba, sin relación con valores propuestos.
  const limites = {
    // Fuente de tiempo del limitador, controlada por la prueba.
    ahora: reloj.ahora,
    // Duración durante la cual se acumulan los fallos.
    ventanaFallosMs: 100000,
    // Fallos más intentos en curso admitidos por origen.
    maximoFallosPorOrigen: 3,
    // Fallos por cuenta y origen.
    maximoFallosPorCuentaYOrigen: 2,
    // Duración durante la cual se cuentan todas las solicitudes.
    ventanaVolumenMs: 100000,
    // Solicitudes de cualquier tipo admitidas por origen.
    maximoVolumenPorOrigen: 50,
    // Entradas máximas de cada tabla del limitador.
    maximoClaves: 100,
    // Operaciones de acceso que pueden estar pendientes a la vez.
    maximoTrabajos: 5,
    // Máximo de unidades por origen o clave de cuenta retenida.
    maximoUnidadesClave: 64
  };
  // Controles y temporizador simulados.
  const acceso = {
    // Clave de prueba; no resuelve la agrupación según la colación real.
    claveCorreo: (correo) => correo,
    // Lee el estado modificable.
    controlesDisponibles: () => controles.disponibles,
    // El plazo solo vence si la prueba avanza el reloj.
    programar: reloj.programar,
    // Plazo máximo de respuesta simulado, en milisegundos.
    plazoMs: 1000
  };
  // Sección HTTP formada por dobles y decisiones inventadas.
  const http = {
    // Router doble que no abre puertos.
    router: doble.router,
    // Método necesario para el registro.
    metodo: 'post',
    // Dirección ficticia que no representa una ruta aprobada.
    ruta: RUTA_SINTETICA,
    // Lista explícita y vacía de pasos anteriores al controlador.
    previos: [],
    // Usa reglas inventadas que no representan un contrato.
    politicaRespuesta: crearPoliticaSintetica(),
    // La petición doble ya trae la entrada y se usa un origen ficticio.
    leerSolicitud: (req) => ({ entrada: req.entrada, contexto: { origen: 'origen-sintetico' } }),
    // Guarda de prueba; no observa conexiones reales.
    puedeEntregar: () => true
  };
  // Reúne las secciones que recibe la composición.
  const configuracion = {
    // Persistencia real con conexión sustituida.
    persistencia: { sequelize, DataTypes },
    // Configuración JWT con clave generada en memoria.
    jwt,
    // Reloj y umbrales del limitador.
    limites,
    // Clave por correo, controles, temporizador y plazo.
    acceso,
    // Router y decisiones HTTP del escenario.
    http,
    // Acumula los códigos internos para comprobarlos.
    registrarAviso: (codigo) => avisos.push(codigo)
  };

  // Atiende una petición doble y devuelve lo escrito.
  async function solicitar(entrada = crearEntrada()) {
    // Respuesta doble independiente para cada solicitud.
    const { res, escrito } = crearRespuestaDoble();
    // Recorre la cadena registrada.
    const errores = await doble.ejecutar({ entrada }, res);
    // No se esperan errores delegados.
    assert.deepStrictEqual(errores, []);
    // Devuelve cabeceras, status y cuerpos observados.
    return escrito;
  }

  // Entrega configuración y observables.
  return { configuracion, controles, doble, sentencias, avisos, jwt, solicitar };
}

// Compone y devuelve el escenario listo.
async function montar(opciones) {
  // Construye la configuración y los dobles del escenario.
  const escenario = preparar(opciones);
  // Une las capas y registra la ruta en el router doble.
  await componerInicioSesion(escenario.configuracion);
  // Devuelve lo necesario para solicitar y observar.
  return escenario;
}

// Verifica el éxito completo y la ausencia de escucha o conexión.
test('composición: éxito con token verificable, sin hash ni datos extra, sin escuchar ni conectar', async (contexto) => {
  // Observa e impide la escucha de red.
  const escuchar = contexto.mock.method(net.Server.prototype, 'listen', () => {
    // Haría visible cualquier intento.
    throw new Error('escucha-no-permitida');
  });
  // Observa e impide conexiones TCP.
  const conectar = contexto.mock.method(net.Socket.prototype, 'connect', () => {
    // Haría visible cualquier intento.
    throw new Error('red-no-permitida');
  });
  // Calcula con Argon2id el hash de la contraseña sintética.
  const password_hash = await generarHash(CONTRASENA_SINTETICA);
  // Monta con una cuenta activa.
  const escenario = await montar({ filas: [fila(password_hash)] });
  // Construir las capas no debe ejecutar ninguna sentencia.
  assert.equal(escenario.sentencias.length, 0);
  // Envía la entrada sintética a través de la cadena registrada.
  const escrito = await escenario.solicitar();
  // Status sintético de éxito y sin almacenamiento.
  assert.deepStrictEqual([escrito.estado, escrito.cabeceras], [ESTADOS_SINTETICOS.aceptado, { 'Cache-Control': 'no-store' }]);
  // Toma el cuerpo enviado en la respuesta.
  const [cuerpo] = escrito.cuerpos;
  // Solo las dos claves de la plantilla.
  assert.deepStrictEqual(Object.keys(cuerpo), ['credencialSintetica', 'usuarioSintetico']);
  // Identidad mínima y BIGINT íntegro.
  assert.deepStrictEqual(cuerpo.usuarioSintetico, { idSintetico: '9223372036854775807', rolSintetico: 'Usuario' });
  // El token real pasa el filtro de forma y se verifica con la misma clave.
  const datos = await crearCredencialJwt(escenario.jwt).verificar(cuerpo.credencialSintetica);
  // El token identifica a la cuenta de la fila simulada.
  assert.equal(datos.id_usuario, '9223372036854775807');
  // Texto completo del cuerpo.
  const texto = JSON.stringify(cuerpo);
  // Ni hash ni correo en la respuesta.
  assert.deepStrictEqual([texto.includes(password_hash), texto.includes(CORREO_SINTETICO)], [false, false]);
  // El acceso debe generar una única consulta.
  assert.equal(escenario.sentencias.length, 1);
  // La consulta generada debe ser un SELECT.
  assert.equal(escenario.sentencias[0].startsWith('SELECT '), true);
  // Sin escucha ni conexión por estas vías.
  assert.deepStrictEqual([escuchar.mock.callCount(), conectar.mock.callCount()], [0, 0]);
});

// Verifica la uniformidad de los rechazos comunes.
test('composición: contraseña errónea, cuenta inexistente, inactiva o bloqueada responden igual', async () => {
  // Hash Argon2id que reutilizan las filas de todos los casos.
  const password_hash = await generarHash(CONTRASENA_SINTETICA);
  // Casos con filas y entrada.
  const casos = [
    // La cuenta existe pero la contraseña no coincide.
    [[fila(password_hash)], { ...crearEntrada(), contrasena: 'otra-frase-sintetica' }],
    // Ninguna fila corresponde al correo.
    [[], crearEntrada()],
    // Cuenta desactivada con contraseña correcta.
    [[fila(password_hash, { estado: 'inactivo' })], crearEntrada()],
    // Cuenta bloqueada con contraseña correcta.
    [[fila(password_hash, { estado: 'bloqueado' })], crearEntrada()]
  ];
  // Respuesta completa esperada en todos.
  const esperada = {
    // Exige que la respuesta quede marcada como no almacenable.
    cabeceras: { 'Cache-Control': 'no-store' },
    // Mismo status sintético de rechazo.
    estado: ESTADOS_SINTETICOS.rechazado,
    // Un único cuerpo igual en todos los casos.
    cuerpos: [{ marca: 'rechazado' }]
  };
  // Ejecuta las comprobaciones con cada caso de la lista.
  for (const [filas, entrada] of casos) {
    // Crea un escenario independiente con las opciones del caso.
    const escenario = await montar({ filas });
    // Cabeceras, status y cuerpo deben coincidir exactamente.
    assert.deepStrictEqual(await escenario.solicitar(entrada), esperada);
  }
});

// Verifica entrada inválida y límite a través de las capas.
test('composición: entrada con campos extra no consulta y el presupuesto agotado deja de consultar', async () => {
  // Escenario cuya consulta simulada no devuelve filas.
  const escenario = await montar();
  // Intenta añadir un rol.
  const invalida = await escenario.solicitar({ ...crearEntrada(), rol: 'Administrador' });
  // Se informa entrada inválida.
  assert.equal(invalida.estado, ESTADOS_SINTETICOS.entrada_invalida);
  // La entrada inválida no debe llegar al repositorio.
  assert.equal(escenario.sentencias.length, 0);
  // Dos rechazos agotan el presupuesto sintético por cuenta.
  for (let intento = 0; intento < 2; intento += 1) {
    // Cada intento admitido se rechaza.
    assert.equal((await escenario.solicitar()).estado, ESTADOS_SINTETICOS.rechazado);
  }
  // El siguiente queda limitado.
  assert.equal((await escenario.solicitar()).estado, ESTADOS_SINTETICOS.limitado);
  // Solo hubo dos consultas.
  assert.equal(escenario.sentencias.length, 2);
});

// Verifica el cierre ante pérdida de controles o fallo de la conexión.
test('composición: sin controles no consulta; un fallo de lectura no entrega token ni detalles', async () => {
  // Compone las capas con los controles inicialmente disponibles.
  const cerrado = await montar();
  // Retira los controles antes de la solicitud.
  cerrado.controles.disponibles = false;
  // Sin controles se responde indisponibilidad.
  assert.equal((await cerrado.solicitar()).estado, ESTADOS_SINTETICOS.no_disponible);
  // Sin controles no debe leerse ninguna cuenta.
  assert.equal(cerrado.sentencias.length, 0);
  // Error ficticio del controlador de base de datos.
  const fallo = Object.assign(new Error('MARCADOR-CONTROLADOR'), { code: 'ER_FICTICIO' });
  // Monta con una conexión que falla.
  const caido = await montar({ error: fallo });
  // Ejecuta una solicitud y captura lo escrito.
  const escrito = await caido.solicitar();
  // Respuesta de indisponibilidad exacta.
  assert.deepStrictEqual([escrito.estado, escrito.cuerpos], [ESTADOS_SINTETICOS.no_disponible, [{ marca: 'no_disponible' }]]);
  // Los avisos solo contienen códigos fijos.
  assert.deepStrictEqual(caido.avisos, ['busqueda_no_disponible']);
});

// Verifica que la composición vuelva a exigir los controles antes de enviar.
test('composición: perder los controles justo antes del envío retiene el token', async () => {
  // Calcula con Argon2id el hash de la contraseña sintética.
  const password_hash = await generarHash(CONTRASENA_SINTETICA);
  // Prepara con una cuenta válida.
  const escenario = preparar({ filas: [fila(password_hash)] });
  // Guarda HTTP que simula la pérdida después del cierre del servicio.
  escenario.configuracion.http.puedeEntregar = () => {
    // Simula la pérdida de los controles después de decidir el acceso.
    escenario.controles.disponibles = false;
    // La guarda propia sigue siendo favorable.
    return true;
  };
  // Une las capas con la guarda modificada.
  await componerInicioSesion(escenario.configuracion);
  // Ejecuta una solicitud y captura lo escrito.
  const escrito = await escenario.solicitar();
  // La consulta sí ocurrió: el acceso se había procesado.
  assert.equal(escenario.sentencias.length, 1);
  // No se envió el token.
  assert.deepStrictEqual([escrito.estado, escrito.cuerpos], [ESTADOS_SINTETICOS.no_disponible, [{ marca: 'no_disponible' }]]);
});

// Verifica que los controles tampoco ejecuten un then ajeno después del cierre de M2a.
test('composición: controles que devuelven un thenable anidado o cíclico retienen el token sin invocarlo', async () => {
  // Hash real de la contraseña sintética.
  const password_hash = await generarHash(CONTRASENA_SINTETICA);
  // Thenables con contador de invocaciones.
  const { thenables, uso } = crearThenablesVigilados();
  // Recorre el anidado y el cíclico.
  for (const thenable of thenables) {
    // Prepara una cuenta que sería aceptada.
    const escenario = preparar({ filas: [fila(password_hash)] });
    // La guarda HTTP corre después del cierre del servicio.
    escenario.configuracion.http.puedeEntregar = () => {
      // Desde este instante los controles devuelven el thenable.
      escenario.controles.disponibles = thenable;
      // La guarda HTTP propia autoriza.
      return true;
    };
    // Une las capas.
    await componerInicioSesion(escenario.configuracion);
    // Guardará lo escrito.
    let escrito;
    // Ejecuta observando los rechazos.
    const sinManejar = await contarRechazosSinManejar(async () => {
      // Conserva la respuesta observada.
      escrito = await escenario.solicitar();
    });
    // Sin rechazos pendientes.
    assert.equal(sinManejar, 0);
    // No se entregó el token.
    assert.equal(escrito.estado, ESTADOS_SINTETICOS.no_disponible);
  }
  // El then ajeno no se invocó.
  assert.equal(uso.invocaciones, 0);
});

// Reproduce las variantes asíncronas probadas cuando M2a ya cerró la decisión.
test('composición: las variantes asíncronas probadas tras el cierre de M2a retienen el token', async () => {
  // Hash real de la contraseña sintética.
  const password_hash = await generarHash(CONTRASENA_SINTETICA);
  // Recorre cada variante asíncrona.
  for (const fabricar of FABRICAS_ASINCRONAS) {
    // Prepara una cuenta que sería aceptada.
    const escenario = preparar({ filas: [fila(password_hash)] });
    // La guarda HTTP corre después del cierre del servicio.
    escenario.configuracion.http.puedeEntregar = () => {
      // Desde este instante los controles responden de forma asíncrona.
      escenario.controles.disponibles = fabricar();
      // La guarda HTTP propia autoriza, de modo que decide la respuesta de los controles.
      return true;
    };
    // Une las capas.
    await componerInicioSesion(escenario.configuracion);
    // Guardará lo escrito por la solicitud.
    let escrito;
    // Ejecuta la solicitud observando los rechazos del proceso.
    const sinManejar = await contarRechazosSinManejar(async () => {
      // Conserva la respuesta observada.
      escrito = await escenario.solicitar();
    });
    // Ningún rechazo quedó pendiente.
    assert.equal(sinManejar, 0);
    // La cuenta sí se consultó antes de la guarda.
    assert.equal(escenario.sentencias.length, 1);
    // No se entregó el token.
    assert.deepStrictEqual([escrito.estado, escrito.cuerpos], [ESTADOS_SINTETICOS.no_disponible, [{ marca: 'no_disponible' }]]);
    // Los avisos no arrastran el marcador.
    assert.equal(inspect(escenario.avisos, { depth: 5 }).includes(MARCADOR_SENSIBLE), false);
  }
});

// Verifica las mismas variantes cuando los controles son asíncronos desde el principio.
test('composición: las variantes asíncronas probadas antes de admitir no consultan la cuenta', async () => {
  // Recorre cada variante asíncrona.
  for (const fabricar of FABRICAS_ASINCRONAS) {
    // Compone las capas.
    const escenario = await montar();
    // Sustituye la disponibilidad por una respuesta asíncrona.
    escenario.controles.disponibles = fabricar();
    // Guardará lo escrito por la solicitud.
    let escrito;
    // Ejecuta la solicitud observando los rechazos del proceso.
    const sinManejar = await contarRechazosSinManejar(async () => {
      // Conserva la respuesta observada.
      escrito = await escenario.solicitar();
    });
    // Ningún rechazo quedó pendiente.
    assert.equal(sinManejar, 0);
    // No se leyó ninguna cuenta.
    assert.equal(escenario.sentencias.length, 0);
    // Respuesta de indisponibilidad.
    assert.equal(escrito.estado, ESTADOS_SINTETICOS.no_disponible);
    // Los avisos no arrastran el marcador.
    assert.equal(inspect(escenario.avisos, { depth: 5 }).includes(MARCADOR_SENSIBLE), false);
  }
});

// Verifica que una política hostil no publique la ruta ni filtre el error original.
test('composición: una política que lanza al inspeccionarse da error fijo y no registra la ruta', async () => {
  // Prepara una configuración completa.
  const escenario = preparar();
  // Sustituye la política por un Proxy que falla con el marcador.
  escenario.configuracion.http.politicaRespuesta = new Proxy({}, {
    // Trampa que se activa al leer cualquier regla.
    get: () => {
      // Simula un error con información sensible.
      throw new Error(MARCADOR_SENSIBLE);
    }
  });
  // La composición se rechaza con el mensaje fijo.
  await assert.rejects(componerInicioSesion(escenario.configuracion), { name: 'TypeError', message: 'Política de respuesta incompleta.' });
  // No se registró ninguna ruta.
  assert.equal(escenario.doble.registros.length, 0);
});

// Documenta el riesgo conocido; esta prueba pasa mientras el riesgo SIGA ABIERTO.
test('RIESGO ABIERTO de enumeración: una fila inconsistente responde distinto que una cuenta inexistente', async () => {
  // Calcula con Argon2id el hash de la contraseña sintética.
  const password_hash = await generarHash(CONTRASENA_SINTETICA);
  // Cuenta cuya unión con roles no encontró nada.
  const inconsistente = await montar({ filas: [fila(password_hash, { 'rol.nombre': null })] });
  // Ninguna fila corresponde al correo.
  const inexistente = await montar();
  // La inconsistente se informa como indisponibilidad.
  assert.equal((await inconsistente.solicitar()).estado, ESTADOS_SINTETICOS.no_disponible);
  // La inexistente se informa como rechazo, por lo que ambas son distinguibles.
  assert.equal((await inexistente.solicitar()).estado, ESTADOS_SINTETICOS.rechazado);
});

// Verifica que una composición incompleta no publique la ruta.
test('composición: si falta cualquier sección o decisión no se registra la ruta', async () => {
  // Alteraciones que dejan incompleta la configuración.
  const alteraciones = [
    // Omite la instancia y los tipos de Sequelize.
    (c) => { delete c.persistencia; },
    // Omite la clave de firma.
    (c) => { delete c.jwt.clave; },
    // Sin duración por rol.
    (c) => { delete c.jwt.duracionesSegundos; },
    // Omite el reloj y los umbrales.
    (c) => { delete c.limites; },
    // Omite toda la sección de control de acceso.
    (c) => { delete c.acceso; },
    // Omite router y decisiones HTTP.
    (c) => { delete c.http; },
    // Omite las reglas de respuesta completas.
    (c) => { delete c.http.politicaRespuesta; },
    // Sin guarda de entrega.
    (c) => { delete c.http.puedeEntregar; },
    // Omite la dirección, que no tiene valor por defecto.
    (c) => { delete c.http.ruta; },
    // Omite la lista de pasos previos.
    (c) => { delete c.http.previos; }
  ];
  // Prueba cada omisión sobre una configuración nueva.
  for (const alterar of alteraciones) {
    // Prepara una configuración completa.
    const escenario = preparar();
    // Aplica la omisión antes de componer.
    alterar(escenario.configuracion);
    // La composición se rechaza.
    await assert.rejects(componerInicioSesion(escenario.configuracion), TypeError);
    // No quedó ninguna ruta registrada.
    assert.equal(escenario.doble.registros.length, 0);
  }
  // Sin argumentos también se rechaza.
  await assert.rejects(componerInicioSesion(), TypeError);
});
