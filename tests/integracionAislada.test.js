// TSK-045 (M2b). M1 y M2a con Argon2id y JWT reales, cuenta simulada y claves en memoria; sin base ni red.

// Aserciones en modo estricto incluidas en Node.
import assert from 'node:assert/strict';
// Genera la clave sintética en memoria.
import { randomBytes } from 'node:crypto';
// Probador incluido en Node.
import test from 'node:test';
// Servicio controlado de M2a, que compone la decisión de M1.
import { crearAccesoControladoService } from '../src/services/accesoControladoService.js';
// Adaptador JWT real.
import { crearCredencialJwt } from '../src/utils/credencialJwt.js';
// Cancelación propia de M2a.
import { crearCancelacion } from '../src/utils/guardaSolicitud.js';
// Adaptador Argon2id real.
import { crearHashReferencia, generarHash, verificarContrasena } from '../src/utils/hashContrasena.js';
// Limitador de M2a.
import { crearLimitadorIntentos } from '../src/utils/limitadorIntentos.js';
// Cuenta y entrada sintéticas de M1.
import { CONTRASENA_SINTETICA, crearCuenta, crearEntrada } from './dobles/autenticacionDobles.js';
// Reloj monotónico simulado.
import { crearRelojDoble } from './dobles/relojDoble.js';

// Origen sintético de las solicitudes.
const CONTEXTO = { origen: 'origen-sintetico' };
// Plazo de respuesta simulado.
const PLAZO = 100;

// Espera a que se procesen las continuaciones pendientes.
const vaciar = () => new Promise((resolver) => setImmediate(resolver));

// Monta el acceso completo con criptografía real y búsqueda simulada.
async function montar({ cuenta, verificar = verificarContrasena, emitir } = {}) {
  // Reloj monotónico controlado para plazos y límites.
  const reloj = crearRelojDoble();
  // Adaptador JWT con clave aleatoria y reloj de época fijo, independiente del anterior.
  const jwt = crearCredencialJwt({ clave: randomBytes(32), emisor: 'emisor-sintetico', audiencia: 'audiencia-sintetica', duracionesSegundos: { Usuario: 3600, Administrador: 1800 }, ahoraSegundos: () => 1_800_000_000 });
  // Cuenta indicada o, si no se indica, una activa con hash real de la contraseña sintética.
  const encontrada = cuenta === undefined ? crearCuenta({ password_hash: await generarHash(CONTRASENA_SINTETICA) }) : cuenta;
  // Limitador amplio para no interferir.
  const limitador = crearLimitadorIntentos({ ahora: reloj.ahora, ventanaFallosMs: 100000, maximoFallosPorOrigen: 50, maximoFallosPorCuentaYOrigen: 20, ventanaVolumenMs: 100000, maximoVolumenPorOrigen: 100, maximoClaves: 100, maximoTrabajos: 10, maximoUnidadesClave: 64 });
  // Códigos internos recibidos.
  const avisos = [];
  // Cuenta las firmas iniciadas y terminadas; nunca guarda los tokens producidos.
  const emisiones = { iniciadas: 0, terminadas: 0 };
  // Emisor real que actualiza los contadores y devuelve el token directamente al servicio, sin conservarlo.
  const emitirReal = async (identidad) => { emisiones.iniciadas += 1; const token = await jwt.emitir(identidad); emisiones.terminadas += 1; return token; };
  // Compone el servicio con los adaptadores reales.
  const servicio = crearAccesoControladoService({
    // Búsqueda simulada sin base de datos.
    buscarCuentaPorCorreo: async () => encontrada,
    // Comparación Argon2id.
    verificarContrasena: verificar,
    // Emisión JWT o la sustitución del escenario.
    emitirCredencial: emitir ? emitir(emitirReal) : emitirReal,
    // Referencia Argon2id con el mismo coste.
    hashReferencia: await crearHashReferencia(),
    // Receptor de códigos.
    registrarAviso: (...argumentos) => avisos.push(argumentos),
    // Límites en memoria.
    limitador,
    // Clave sintética por correo.
    claveCorreo: (correo) => correo,
    // Controles simulados disponibles.
    controlesDisponibles: () => true,
    // Temporizador simulado.
    programar: reloj.programar,
    // Plazo de respuesta.
    plazoMs: PLAZO
  });
  // Entrega el servicio y los observables.
  return { servicio, jwt, reloj, limitador, avisos, emisiones };
}

// Observa el inicio y el final de una operación criptográfica real.
function observar() {
  // Se resuelve cuando la operación comienza.
  let avisarInicio;
  // Promesa de inicio.
  const iniciada = new Promise((resolver) => { avisarInicio = resolver; });
  // Guardará solo la señal de finalización, nunca el resultado de la operación.
  const estado = {};
  // Envuelve una operación sin alterar lo que recibe quien la invoca.
  const envolver = (operacion) => (...argumentos) => {
    // Inicia la operación real.
    const trabajo = operacion(...argumentos);
    // Deriva una promesa que descarta el valor o el error y solo indica cómo terminó.
    estado.final = trabajo.then(() => 'completada', () => 'fallida');
    // Notifica que ya está en curso.
    avisarInicio();
    // Entrega la promesa original al servicio.
    return trabajo;
  };
  // Espera el inicio y falla, en vez de quedar colgada, si la respuesta llega sin que la operación comience.
  const esperarInicio = (respuesta) => Promise.race([iniciada, respuesta.then(() => { throw new Error('La operación observada no llegó a iniciarse.'); })]);
  // Entrega el observador.
  return { esperarInicio, estado, envolver };
}

// Verifica el camino de éxito.
test('M2b: contraseña correcta entrega un token verificable según el rol', async () => {
  // Recorre ambos roles.
  for (const [rol, duracion] of [['Usuario', 3600], ['Administrador', 1800]]) {
    // Cuenta con identificador máximo y hash real.
    const cuenta = crearCuenta({ rol, id_usuario: '9223372036854775807', password_hash: await generarHash(CONTRASENA_SINTETICA) });
    // Monta el acceso.
    const escenario = await montar({ cuenta });
    // Solicita el acceso.
    const salida = await escenario.servicio.autenticar(crearEntrada(), CONTEXTO);
    // Se acepta.
    assert.equal(salida.resultado, 'aceptado');
    // El token se verifica con la misma configuración.
    const datos = await escenario.jwt.verificar(salida.credencial);
    // Identidad y duración correctas.
    assert.deepEqual([datos.id_usuario, datos.exp - datos.iat], ['9223372036854775807', duracion]);
    // No hubo incidencias.
    assert.deepEqual(escenario.avisos, []);
  }
});

// Verifica los rechazos con criptografía real.
test('M2b: contraseña errónea, cuenta inexistente, inactiva o bloqueada se rechazan sin token', async () => {
  // Hash real compartido por las cuentas simuladas.
  const password_hash = await generarHash(CONTRASENA_SINTETICA);
  // Describe cada caso con su cuenta y entrada.
  const casos = [
    // Contraseña errónea.
    [crearCuenta({ password_hash }), { ...crearEntrada(), contrasena: 'otra-frase-sintetica' }],
    // Cuenta inexistente.
    [null, crearEntrada()],
    // Cuenta inactiva.
    [crearCuenta({ password_hash, estado: 'inactivo' }), crearEntrada()],
    // Cuenta bloqueada.
    [crearCuenta({ password_hash, estado: 'bloqueado' }), crearEntrada()]
  ];
  // Ejecuta cada caso.
  for (const [cuenta, entrada] of casos) {
    // Monta el acceso.
    const escenario = await montar({ cuenta });
    // Mismo resultado en todos.
    assert.deepEqual(await escenario.servicio.autenticar(entrada, CONTEXTO), { resultado: 'rechazado' });
    // No se inició ninguna firma.
    assert.equal(escenario.emisiones.iniciadas, 0);
  }
});

// Verifica un hash guardado con parámetros no admitidos.
test('M2b: un hash guardado no admitido se rechaza tras la comparación de referencia', async () => {
  // Hash real alterado para declarar otro coste.
  const password_hash = (await generarHash(CONTRASENA_SINTETICA)).replace('m=19456', 'm=4096');
  // Registra los hashes comparados.
  const comparados = [];
  // Comparador real que anota cada hash.
  const verificar = (contrasena, hash) => { comparados.push(hash); return verificarContrasena(contrasena, hash); };
  // Monta el acceso.
  const escenario = await montar({ cuenta: crearCuenta({ password_hash }), verificar });
  // Es un rechazo común.
  assert.deepEqual(await escenario.servicio.autenticar(crearEntrada(), CONTEXTO), { resultado: 'rechazado' });
  // Primero se intentó el hash de la cuenta y después el de referencia.
  assert.deepEqual([comparados.length, comparados[0] === password_hash, comparados[1] === password_hash], [2, true, false]);
  // Queda un código sin datos.
  assert.deepEqual(escenario.avisos, [['comparacion_fallida_aislada']]);
  // No se inició ninguna firma.
  assert.equal(escenario.emisiones.iniciadas, 0);
});

// Verifica plazo y cancelación con Argon2id ya iniciado.
test('M2b: plazo o cancelación durante Argon2id no emite y retiene el cupo hasta que termina', async () => {
  // Recorre las dos formas de interrupción.
  for (const interrupcion of ['plazo', 'cancelacion']) {
    // Observa la comparación real.
    const observado = observar();
    // Monta con el comparador observado.
    const escenario = await montar({ verificar: observado.envolver(verificarContrasena) });
    // Prepara la cancelación.
    const cancelacion = crearCancelacion();
    // Inicia el acceso.
    const respuesta = escenario.servicio.autenticar(crearEntrada(), { ...CONTEXTO, cancelacion });
    // Espera a que Argon2id haya comenzado.
    await observado.esperarInicio(respuesta);
    // Interrumpe antes de que pueda terminar.
    if (interrupcion === 'plazo') escenario.reloj.avanzar(PLAZO); else cancelacion.cancelar();
    // Se responde sin credencial.
    assert.deepEqual(await respuesta, { resultado: 'no_disponible' });
    // El cálculo sigue ocupando el cupo.
    assert.equal(escenario.limitador.trabajosActivos(), 1);
    // El cálculo termina por su cuenta; la prueba solo recibe la señal de finalización.
    assert.equal(await observado.estado.final, 'completada');
    // Procesa las continuaciones.
    await vaciar();
    // El cupo se libera.
    assert.equal(escenario.limitador.trabajosActivos(), 0);
    // El resultado tardío no inició ninguna firma.
    assert.equal(escenario.emisiones.iniciadas, 0);
  }
});

// Interrupciones durante la emisión: forma, resultado esperado y único código interno esperado.
const INTERRUPCIONES = [['plazo', 'rechazado', 'solicitud_plazo'], ['cancelacion', 'no_disponible', 'solicitud_cancelada']];

// Verifica la no entrega con un marcador reconocible y no sensible en lugar de un token.
test('M2b: un marcador no sensible emitido tarde no llega a la salida, a los avisos ni a la consola', async (contexto) => {
  // Texto ficticio que representa el resultado tardío; no es un token ni un secreto.
  const MARCADOR = 'MARCADOR-TARDIO-NO-SENSIBLE';
  // Observa los métodos de consola durante todo el recorrido.
  const observadores = ['log', 'info', 'warn', 'error', 'debug', 'trace'].map((metodo) => contexto.mock.method(console, metodo, () => {}));
  // Recorre plazo y cancelación.
  for (const [interrupcion, resultado, aviso] of INTERRUPCIONES) {
    // Guardará la función que completa la emisión cuando la prueba lo decida.
    let terminarEmision;
    // Observa el inicio de la emisión controlada.
    const observado = observar();
    // Emisor doble que no termina hasta que la prueba entregue el marcador.
    const emitir = () => observado.envolver(() => new Promise((resolver) => { terminarEmision = resolver; }));
    // Monta el acceso con comparación Argon2id real y ese emisor.
    const escenario = await montar({ emitir });
    // Prepara la cancelación.
    const cancelacion = crearCancelacion();
    // Inicia el acceso.
    const respuesta = escenario.servicio.autenticar(crearEntrada(), { ...CONTEXTO, cancelacion });
    // Espera a que la emisión haya comenzado.
    await observado.esperarInicio(respuesta);
    // Interrumpe con la emisión pendiente.
    if (interrupcion === 'plazo') escenario.reloj.avanzar(PLAZO); else cancelacion.cancelar();
    // La salida es exactamente el resultado sin credencial.
    assert.deepEqual(await respuesta, { resultado });
    // Entrega ahora el marcador, ya tarde.
    terminarEmision(MARCADOR);
    // Procesa las continuaciones.
    await vaciar();
    // La respuesta resuelta no cambia ni incorpora el marcador.
    assert.deepEqual(await respuesta, { resultado });
    // El receptor recibió exactamente un código fijo y ningún otro argumento.
    assert.deepEqual(escenario.avisos, [[aviso]]);
    // El cupo quedó libre.
    assert.equal(escenario.limitador.trabajosActivos(), 0);
  }
  // Ningún método de consola fue invocado. Esto no demuestra ausencia fuera de estos canales observados.
  assert.equal(observadores.reduce((total, observador) => total + observador.mock.callCount(), 0), 0);
});

// Verifica plazo y cancelación con la firma real ya iniciada, sin conservar el token producido.
test('M2b: una firma real que termina tarde no se entrega y la prueba no conserva su valor', async () => {
  // Recorre las dos interrupciones.
  for (const [interrupcion, resultado, aviso] of INTERRUPCIONES) {
    // Observa la emisión real.
    const observado = observar();
    // Monta con el emisor observado.
    const escenario = await montar({ emitir: (real) => observado.envolver(real) });
    // Prepara la cancelación.
    const cancelacion = crearCancelacion();
    // Inicia el acceso.
    const respuesta = escenario.servicio.autenticar(crearEntrada(), { ...CONTEXTO, cancelacion });
    // Espera a que la firma haya comenzado.
    await observado.esperarInicio(respuesta);
    // Interrumpe antes de que termine.
    if (interrupcion === 'plazo') escenario.reloj.avanzar(PLAZO); else cancelacion.cancelar();
    // La salida es exactamente el resultado sin credencial.
    assert.deepEqual(await respuesta, { resultado });
    // La firma iniciada no puede interrumpirse y termina; solo se recibe la señal, no el token.
    assert.equal(await observado.estado.final, 'completada');
    // Procesa las continuaciones.
    await vaciar();
    // Hubo una firma iniciada y terminada.
    assert.deepEqual(escenario.emisiones, { iniciadas: 1, terminadas: 1 });
    // El receptor recibió únicamente el código de la interrupción.
    assert.deepEqual(escenario.avisos, [[aviso]]);
    // El cupo quedó libre.
    assert.equal(escenario.limitador.trabajosActivos(), 0);
  }
});

// Verifica que los errores propios de los adaptadores no incorporen valores recibidos.
test('M2b: los errores de los adaptadores usan mensajes fijos', async () => {
  // Generación con contraseña no codificable.
  await assert.rejects(generarHash('marcador\ud800'), { name: 'TypeError', message: 'Contraseña no codificable.' });
  // Comparación con un hash no admitido.
  await assert.rejects(verificarContrasena(CONTRASENA_SINTETICA, 'marcador-hash-no-admitido'), { name: 'TypeError', message: 'Hash almacenado no admitido.' });
  // Construcción con una clave demasiado corta.
  assert.throws(() => crearCredencialJwt({ clave: randomBytes(8) }), { name: 'TypeError', message: 'Configuración de credenciales incompleta.' });
  // Obtiene un adaptador válido.
  const { jwt } = await montar();
  // Emisión con identidad no válida.
  await assert.rejects(jwt.emitir({ id_usuario: '0', rol: 'Usuario' }), { name: 'TypeError', message: 'Identidad no válida para emitir.' });
});

// Verifica que estos recorridos de acceso no invoquen la consola.
test('M2b: el recorrido completo no escribe en la consola', async (contexto) => {
  // Observa los métodos de consola.
  const observadores = ['log', 'info', 'warn', 'error', 'debug', 'trace'].map((metodo) => contexto.mock.method(console, metodo, () => {}));
  // Monta el acceso.
  const escenario = await montar();
  // Un acceso correcto.
  await escenario.servicio.autenticar(crearEntrada(), CONTEXTO);
  // Un acceso erróneo.
  await escenario.servicio.autenticar({ ...crearEntrada(), contrasena: 'otra-frase-sintetica' }, CONTEXTO);
  // Ningún método fue invocado.
  assert.equal(observadores.reduce((total, observador) => total + observador.mock.callCount(), 0), 0);
});
