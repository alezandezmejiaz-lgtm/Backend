// TSK-045 (M2a). Pruebas del acceso controlado con dobles y reloj simulado; no demuestran integración ni RNF.

// Aserciones en modo estricto incluidas en Node.
import assert from 'node:assert/strict';
// Lectura de archivos usada solo para revisar el código fuente nuevo.
import { readFile } from 'node:fs/promises';
// Probador incluido en Node.
import test from 'node:test';
// Servicio sometido a prueba.
import { crearAccesoControladoService } from '../src/services/accesoControladoService.js';
// Limitador real en memoria, alimentado con el reloj simulado.
import { crearLimitadorIntentos } from '../src/utils/limitadorIntentos.js';
// Cancelaciones propias y contador de reacciones registradas.
import { contarObservadores, crearCancelacion } from '../src/utils/guardaSolicitud.js';
// Dobles de cuenta, comparación y emisión ya usados en M1.
import { crearCuenta, crearDobles, crearEntrada } from './dobles/autenticacionDobles.js';
// Reloj controlado por la prueba.
import { crearRelojDoble } from './dobles/relojDoble.js';

// Contexto sintético de una solicitud.
const CONTEXTO = { origen: 'origen-sintetico' };
// Plazo de respuesta usado en las pruebas.
const PLAZO = 100;

// Espera a que se procesen las continuaciones pendientes antes de comprobar efectos.
const vaciar = () => new Promise((resolver) => setImmediate(resolver));

// Crea una operación que no termina hasta que la prueba lo decida.
function crearPendiente() {
  // Guardará la función que completa la operación.
  let completar;
  // Guardará la función que la hace fallar.
  let fallar;
  // Crea la promesa y captura sus dos desenlaces.
  const promesa = new Promise((resolver, rechazar) => { completar = resolver; fallar = rechazar; });
  // Cuenta cuántas veces se invocó la operación.
  const estado = { invocaciones: 0 };
  // Operación que registra la llamada y devuelve la promesa controlada.
  const operacion = () => { estado.invocaciones += 1; return promesa; };
  // Entrega controles y contador a la prueba.
  return { operacion, completar, fallar, estado };
}

// Monta un escenario completo con límites sintéticos.
function montar({ opciones, limites, dependencias } = {}) {
  // Prepara dobles de acceso y su historial.
  const dobles = crearDobles(opciones);
  // Prepara el tiempo simulado.
  const reloj = crearRelojDoble();
  // Guarda los códigos internos recibidos.
  const avisos = [];
  // Estado modificable de los controles observables.
  const controles = { activos: true };
  // Crea el limitador con un solo fallo por cuenta para poder observar si algo contó.
  const limitador = crearLimitadorIntentos({
    // Única fuente de hora: el servicio la obtiene a través del limitador.
    ahora: reloj.ahora,
    // Ventana amplia que no vence durante la prueba.
    ventanaFallosMs: 100000,
    // Presupuesto por origen holgado.
    maximoFallosPorOrigen: 50,
    // Un solo fallo por cuenta y origen.
    maximoFallosPorCuentaYOrigen: 1,
    // Ventana de volumen amplia.
    ventanaVolumenMs: 100000,
    // Volumen holgado.
    maximoVolumenPorOrigen: 100,
    // Espacio de claves suficiente.
    maximoClaves: 100,
    // Cupos suficientes por defecto.
    maximoTrabajos: 10,
    // Longitud máxima sintética de origen y clave de cuenta.
    maximoUnidadesClave: 64,
    // Sustituye los límites propios del escenario.
    ...limites
  });
  // Reúne la configuración del servicio.
  const configuracion = {
    // Dependencias de acceso simuladas.
    ...dobles.dependencias,
    // Receptor que acumula códigos.
    registrarAviso: (...argumentos) => { avisos.push(argumentos); },
    // Limitador del escenario.
    limitador,
    // Clave de cuenta sintética en minúsculas; su equivalencia con MySQL no está comprobada.
    claveCorreo: (correo) => correo.toLowerCase(),
    // Consulta el estado modificable.
    controlesDisponibles: () => controles.activos,
    // Temporizador simulado.
    programar: reloj.programar,
    // Plazo de respuesta.
    plazoMs: PLAZO,
    // Sustituciones propias del escenario.
    ...dependencias
  };
  // Construye el servicio.
  const servicio = crearAccesoControladoService(configuracion);
  // Realiza un intento con entrada y contexto sintéticos.
  const intentar = (contexto = CONTEXTO, entrada = crearEntrada()) => servicio.autenticar(entrada, contexto);
  // Entrega todos los observables.
  return { intentar, reloj, limitador, avisos, controles, llamadas: dobles.llamadas, configuracion };
}

// Verifica el cierre de un acceso correcto.
test('un acceso correcto libera presupuesto, cupo y temporizador', async () => {
  // Prepara el escenario.
  const escenario = montar();
  // Realiza el acceso.
  const salida = await escenario.intentar();
  // Se acepta.
  assert.equal(salida.resultado, 'aceptado');
  // No queda ningún trabajo activo.
  assert.equal(escenario.limitador.trabajosActivos(), 0);
  // El temporizador se anuló.
  assert.equal(escenario.reloj.pendientes(), 0);
  // Un segundo acceso no está limitado, porque el éxito no contó.
  assert.equal((await escenario.intentar()).resultado, 'aceptado');
});

// Verifica que los fallos tras una contraseña correcta cuenten como un rechazo.
test('B-01: emisión fallida, ID inválido, contraseña errónea y cuenta inexistente responden y cuentan igual', async () => {
  // Describe los cuatro escenarios.
  const escenarios = [
    // Falla el emisor.
    { falla: 'emitir' },
    // El identificador es imposible.
    { cuenta: crearCuenta({ id_usuario: '0' }) },
    // La contraseña es errónea.
    { coincide: false },
    // La cuenta no existe.
    { cuenta: null }
  ];
  // Ejecuta cada uno en un servicio independiente.
  for (const opciones of escenarios) {
    // Prepara el escenario.
    const escenario = montar({ opciones });
    // El primer intento es un rechazo sin datos adicionales.
    assert.deepEqual(await escenario.intentar(), { resultado: 'rechazado' });
    // El segundo queda limitado, prueba de que el primero contó.
    assert.deepEqual(await escenario.intentar(), { resultado: 'limitado' });
  }
});

// Verifica el orden entre volumen, validación y presupuesto.
test('una entrada mal formada consume volumen pero no presupuesto de fallos', async () => {
  // Permite dos solicitudes de volumen.
  const escenario = montar({ limites: { maximoVolumenPorOrigen: 2 } });
  // La primera solicitud es inválida.
  assert.deepEqual(await escenario.intentar(CONTEXTO, {}), { resultado: 'entrada_invalida' });
  // La segunda, correcta, se admite porque no se consumió presupuesto.
  assert.equal((await escenario.intentar()).resultado, 'aceptado');
  // La tercera supera el volumen.
  assert.deepEqual(await escenario.intentar(), { resultado: 'limitado' });
  // Solo hubo una búsqueda.
  assert.equal(escenario.llamadas.buscar.length, 1);
});

// Verifica la ráfaga concurrente.
test('B-03: una ráfaga paralela no supera las comparaciones permitidas', async () => {
  // Mantiene la comparación sin terminar.
  const comparacion = crearPendiente();
  // Permite dos intentos por cuenta y origen.
  const escenario = montar({ limites: { maximoFallosPorCuentaYOrigen: 2 }, dependencias: { verificarContrasena: comparacion.operacion } });
  // Lanza cinco intentos sin esperar entre ellos.
  const respuestas = [1, 2, 3, 4, 5].map(() => escenario.intentar());
  // Deja avanzar las búsquedas.
  await vaciar();
  // Solo dos llegan a comparar.
  assert.equal(comparacion.estado.invocaciones, 2);
  // Completa las comparaciones como erróneas.
  comparacion.completar(false);
  // Recoge los resultados.
  const resultados = (await Promise.all(respuestas)).map((salida) => salida.resultado);
  // Dos se rechazan y tres quedan limitados.
  assert.deepEqual(resultados, ['rechazado', 'rechazado', 'limitado', 'limitado', 'limitado']);
});

// Verifica un plazo durante la búsqueda.
test('B-05 y B-06: plazo durante la búsqueda no compara, no cuenta y retiene el cupo hasta que termina', async () => {
  // Mantiene la búsqueda pendiente.
  const busqueda = crearPendiente();
  // Sustituye la búsqueda.
  const escenario = montar({ dependencias: { buscarCuentaPorCorreo: busqueda.operacion } });
  // Inicia el intento.
  const respuesta = escenario.intentar();
  // Vence el plazo.
  escenario.reloj.avanzar(PLAZO);
  // Se responde indisponibilidad.
  assert.deepEqual(await respuesta, { resultado: 'no_disponible' });
  // El cupo sigue ocupado porque la búsqueda no terminó.
  assert.equal(escenario.limitador.trabajosActivos(), 1);
  // La búsqueda termina tarde.
  busqueda.completar(crearCuenta());
  // Procesa sus continuaciones.
  await vaciar();
  // Ahora se libera el cupo.
  assert.equal(escenario.limitador.trabajosActivos(), 0);
  // Nunca se comparó.
  assert.equal(escenario.llamadas.verificar.length, 0);
  // Nunca se emitió.
  assert.equal(escenario.llamadas.emitir.length, 0);
  // Solo existe el aviso del plazo, sin culpar al comparador.
  assert.deepEqual(escenario.avisos, [['solicitud_plazo']]);
  // No se contó un fallo: se admite una nueva reserva de la misma cuenta.
  assert.equal(escenario.limitador.reservar(CONTEXTO.origen, crearEntrada().correo).estado, 'admitido');
});

// Verifica un plazo durante la comparación.
test('plazo durante la comparación cuenta, no emite aunque acierte y retiene el cupo', async () => {
  // Mantiene la comparación pendiente.
  const comparacion = crearPendiente();
  // Sustituye el comparador.
  const escenario = montar({ dependencias: { verificarContrasena: comparacion.operacion } });
  // Inicia el intento.
  const respuesta = escenario.intentar();
  // Deja terminar la búsqueda.
  await vaciar();
  // Vence el plazo.
  escenario.reloj.avanzar(PLAZO);
  // Se responde indisponibilidad.
  assert.deepEqual(await respuesta, { resultado: 'no_disponible' });
  // El cupo permanece ocupado.
  assert.equal(escenario.limitador.trabajosActivos(), 1);
  // El intento ya cuenta como fallo.
  assert.deepEqual(await escenario.intentar(), { resultado: 'limitado' });
  // La comparación acierta demasiado tarde.
  comparacion.completar(true);
  // Procesa las continuaciones.
  await vaciar();
  // No se emite credencial.
  assert.equal(escenario.llamadas.emitir.length, 0);
  // Se libera el cupo.
  assert.equal(escenario.limitador.trabajosActivos(), 0);
});

// Verifica un plazo durante la emisión.
test('plazo durante la emisión responde rechazado, descarta la credencial tardía y retiene el cupo', async () => {
  // Mantiene la emisión pendiente.
  const emision = crearPendiente();
  // Sustituye el emisor.
  const escenario = montar({ dependencias: { emitirCredencial: emision.operacion } });
  // Inicia el intento.
  const respuesta = escenario.intentar();
  // Deja llegar hasta la emisión.
  await vaciar();
  // Vence el plazo.
  escenario.reloj.avanzar(PLAZO);
  // Se ve como un rechazo, sin credencial.
  assert.deepEqual(await respuesta, { resultado: 'rechazado' });
  // La emisión pendiente retiene el cupo.
  assert.equal(escenario.limitador.trabajosActivos(), 1);
  // La credencial llega tarde.
  emision.completar('credencial-sintetica-tardia');
  // Procesa las continuaciones.
  await vaciar();
  // El cupo se devuelve.
  assert.equal(escenario.limitador.trabajosActivos(), 0);
  // La respuesta ya entregada no cambia.
  assert.deepEqual(await respuesta, { resultado: 'rechazado' });
  // El intento contó como fallo.
  assert.deepEqual(await escenario.intentar(), { resultado: 'limitado' });
});

// Verifica el temporizador atrasado.
test('con el temporizador atrasado, contraseña correcta y errónea dan el mismo resultado sin emitir', async () => {
  // Recorre ambas respuestas del comparador.
  for (const acierta of [true, false]) {
    // Mantiene la comparación pendiente.
    const comparacion = crearPendiente();
    // Prepara el escenario.
    const escenario = montar({ dependencias: { verificarContrasena: comparacion.operacion } });
    // Inicia el intento.
    const respuesta = escenario.intentar();
    // Deja terminar la búsqueda.
    await vaciar();
    // El reloj supera el plazo sin ejecutar el temporizador.
    escenario.reloj.adelantarSinEjecutar(PLAZO);
    // Termina la comparación.
    comparacion.completar(acierta);
    // Ambas respuestas son idénticas.
    assert.deepEqual(await respuesta, { resultado: 'no_disponible' });
    // No se emite en ningún caso.
    assert.equal(escenario.llamadas.emitir.length, 0);
  }
});

// Verifica la cancelación antes de comparar.
test('cancelar durante la búsqueda cuenta como fallo, no compara y retiene el cupo', async () => {
  // Mantiene la búsqueda pendiente.
  const busqueda = crearPendiente();
  // Prepara la cancelación propia.
  const cancelacion = crearCancelacion();
  // Sustituye la búsqueda.
  const escenario = montar({ dependencias: { buscarCuentaPorCorreo: busqueda.operacion } });
  // Inicia el intento cancelable.
  const respuesta = escenario.intentar({ ...CONTEXTO, cancelacion });
  // Cancela mientras se busca.
  cancelacion.cancelar();
  // No se entrega resultado útil.
  assert.deepEqual(await respuesta, { resultado: 'no_disponible' });
  // El cupo sigue ocupado.
  assert.equal(escenario.limitador.trabajosActivos(), 1);
  // La cancelación consumió el presupuesto.
  assert.deepEqual(await escenario.intentar(), { resultado: 'limitado' });
  // La búsqueda termina tarde.
  busqueda.completar(crearCuenta());
  // Procesa las continuaciones.
  await vaciar();
  // No se comparó.
  assert.equal(escenario.llamadas.verificar.length, 0);
  // Se libera el cupo.
  assert.equal(escenario.limitador.trabajosActivos(), 0);
});

// Verifica la cancelación durante la comparación y la cancelación previa.
test('cancelar durante la comparación no emite; cancelar antes de admitir no cuenta', async () => {
  // Mantiene la comparación pendiente.
  const comparacion = crearPendiente();
  // Prepara la cancelación.
  const cancelacion = crearCancelacion();
  // Sustituye el comparador.
  const escenario = montar({ dependencias: { verificarContrasena: comparacion.operacion } });
  // Inicia el intento.
  const respuesta = escenario.intentar({ ...CONTEXTO, cancelacion });
  // Deja terminar la búsqueda.
  await vaciar();
  // Cancela durante la comparación.
  cancelacion.cancelar();
  // Responde sin credencial.
  assert.deepEqual(await respuesta, { resultado: 'no_disponible' });
  // Retiene el cupo.
  assert.equal(escenario.limitador.trabajosActivos(), 1);
  // La comparación acierta después.
  comparacion.completar(true);
  // Procesa las continuaciones.
  await vaciar();
  // No se emite.
  assert.equal(escenario.llamadas.emitir.length, 0);
  // Prepara un escenario nuevo para una cancelación ya activada.
  const previo = montar();
  // Crea esa cancelación.
  const activada = crearCancelacion();
  // La activa antes del intento.
  activada.cancelar();
  // El intento se descarta sin trabajo.
  assert.deepEqual(await previo.intentar({ ...CONTEXTO, cancelacion: activada }), { resultado: 'no_disponible' });
  // No hubo búsqueda.
  assert.equal(previo.llamadas.buscar.length, 0);
  // Tampoco contó: el siguiente acceso funciona.
  assert.equal((await previo.intentar()).resultado, 'aceptado');
});

// Verifica la pérdida de controles observables.
test('sin controles no admite; si se pierden o reaparecen durante la solicitud no entrega credencial', async () => {
  // Prepara un escenario sin controles.
  const cerrado = montar();
  // Los desactiva.
  cerrado.controles.activos = false;
  // Deniega de entrada.
  assert.deepEqual(await cerrado.intentar(), { resultado: 'no_disponible' });
  // No consulta ninguna cuenta.
  assert.equal(cerrado.llamadas.buscar.length, 0);
  // Mantiene la emisión pendiente en un segundo escenario.
  const emision = crearPendiente();
  // Prepara ese escenario.
  const escenario = montar({ dependencias: { emitirCredencial: emision.operacion } });
  // Inicia el intento.
  const respuesta = escenario.intentar();
  // Deja llegar a la emisión.
  await vaciar();
  // Se pierden los controles.
  escenario.controles.activos = false;
  // La emisión termina con una credencial.
  emision.completar('credencial-sintetica');
  // No se entrega.
  assert.deepEqual(await respuesta, { resultado: 'no_disponible' });
  // Cuenta las consultas para simular controles que fallan solo en la tercera, la previa a comparar.
  let consultas = 0;
  // Construye el escenario intermitente; las dos primeras consultas son la de entrada y la previa a buscar.
  const intermitente = montar({ dependencias: { controlesDisponibles: () => { consultas += 1; return consultas !== 3; } } });
  // Aunque los controles reaparezcan, la operación bloqueada no produce acceso.
  assert.deepEqual(await intermitente.intentar(), { resultado: 'no_disponible' });
  // No se llegó a emitir.
  assert.equal(intermitente.llamadas.emitir.length, 0);
  // Tampoco se ejecutó la comparación de respaldo tras el bloqueo.
  assert.equal(intermitente.llamadas.verificar.length, 0);
});

// Verifica una operación que nunca termina.
test('una operación que no termina mantiene ocupada la capacidad y deniega a los demás', async () => {
  // Crea una búsqueda que la prueba no completa.
  const busqueda = crearPendiente();
  // Permite un solo trabajo.
  const escenario = montar({ limites: { maximoTrabajos: 1 }, dependencias: { buscarCuentaPorCorreo: busqueda.operacion } });
  // Inicia el intento.
  const respuesta = escenario.intentar();
  // Vence su plazo.
  escenario.reloj.avanzar(PLAZO);
  // Obtiene respuesta pese a la operación colgada.
  await respuesta;
  // Pasa mucho tiempo.
  escenario.reloj.avanzar(1000000);
  // La capacidad sigue ocupada.
  assert.equal(escenario.limitador.trabajosActivos(), 1);
  // Otro origen no puede iniciar trabajo.
  assert.deepEqual(await escenario.intentar({ origen: 'otro-origen' }), { resultado: 'no_disponible' });
  // No se lanzó una segunda búsqueda.
  assert.equal(busqueda.estado.invocaciones, 1);
});

// Verifica fallos del temporizador y de las comprobaciones previas.
test('sin temporizador o sin clave de cuenta no inicia ninguna operación', async () => {
  // Describe dependencias de control defectuosas.
  const defectos = [
    // El temporizador lanza.
    { programar: () => { throw new Error('fallo-sintetico'); } },
    // El temporizador no devuelve anulador.
    { programar: () => undefined },
    // La clave de cuenta lanza.
    { claveCorreo: () => { throw new Error('fallo-sintetico'); } },
    // La clave de cuenta está vacía.
    { claveCorreo: () => '' }
  ];
  // Ejecuta cada defecto.
  for (const dependencias of defectos) {
    // Prepara el escenario.
    const escenario = montar({ dependencias });
    // Se deniega.
    assert.deepEqual(await escenario.intentar(), { resultado: 'no_disponible' });
    // No se buscó la cuenta.
    assert.equal(escenario.llamadas.buscar.length, 0);
    // No queda capacidad ocupada.
    assert.equal(escenario.limitador.trabajosActivos(), 0);
  }
  // Sin origen tampoco se inicia.
  assert.deepEqual(await montar().intentar({}), { resultado: 'no_disponible' });
});

// Verifica que los avisos no filtren datos y que su receptor no decida nada.
test('B-09: los avisos son códigos fijos y un receptor defectuoso no cambia la decisión', async () => {
  // Provoca una emisión fallida.
  const escenario = montar({ opciones: { falla: 'emitir' } });
  // Ejecuta el intento.
  await escenario.intentar();
  // Se recibe un único argumento con el código, sin correo, contraseña, hash ni detalle del error.
  assert.deepEqual(escenario.avisos, [['emision_fallida']]);
  // Prueba receptores que lanzan o devuelven una promesa rechazada.
  for (const registrarAviso of [() => { throw new Error('fallo-sintetico'); }, () => Promise.reject(new Error('fallo-sintetico'))]) {
    // Prepara el escenario con ese receptor.
    const defectuoso = montar({ opciones: { falla: 'emitir' }, dependencias: { registrarAviso } });
    // La decisión sigue siendo el rechazo.
    assert.deepEqual(await defectuoso.intentar(), { resultado: 'rechazado' });
  }
});

// Verifica la regla contable ante caídas de las dependencias.
test('una caída antes de comparar no cuenta y una caída al comparar sí cuenta', async () => {
  // Falla la búsqueda, que ocurre antes de comparar.
  const antes = montar({ opciones: { falla: 'buscar' } });
  // Primer intento indisponible.
  assert.deepEqual(await antes.intentar(), { resultado: 'no_disponible' });
  // El segundo no está limitado, porque no se contó.
  assert.deepEqual(await antes.intentar(), { resultado: 'no_disponible' });
  // Falla siempre el comparador.
  const despues = montar({ opciones: { falla: 'verificar' } });
  // Primer intento indisponible.
  assert.deepEqual(await despues.intentar(), { resultado: 'no_disponible' });
  // El segundo queda limitado, porque la comparación ya se había iniciado.
  assert.deepEqual(await despues.intentar(), { resultado: 'limitado' });
});

// Comprueba que quede exactamente un fallo contado cuando el máximo es dos.
function asegurarUnSoloFallo(limitador) {
  // Con un fallo previo todavía cabe una reserva.
  assert.equal(limitador.reservar(CONTEXTO.origen, crearEntrada().correo).estado, 'admitido');
  // Con esa reserva en curso se alcanza el máximo.
  assert.equal(limitador.reservar(CONTEXTO.origen, crearEntrada().correo).estado, 'limitado');
}

// Verifica el vencimiento producido por el propio cierre.
test('H1: un plazo que vence dentro del cierre no entrega credencial, iguala el rechazo y cuenta una vez', async () => {
  // Compara contraseña correcta y errónea en las mismas condiciones.
  for (const coincide of [true, false]) {
    // Referencia que se completa al montar el escenario.
    let escenario;
    // Temporizador cuyo anulador hace avanzar el reloj hasta superar el plazo.
    const programar = (accion, demora) => {
      // Programa en el reloj simulado.
      const anular = escenario.reloj.programar(accion, demora);
      // Al anular, adelanta el tiempo y después anula.
      return () => { escenario.reloj.adelantarSinEjecutar(PLAZO); anular(); };
    };
    // Monta con presupuesto de dos para distinguir un conteo de dos.
    escenario = montar({ opciones: { coincide }, limites: { maximoFallosPorCuentaYOrigen: 2 }, dependencias: { programar } });
    // Ambos casos responden rechazado, sin credencial.
    assert.deepEqual(await escenario.intentar(), { resultado: 'rechazado' });
    // La contabilidad se cerró una sola vez como fallo.
    asegurarUnSoloFallo(escenario.limitador);
  }
});

// Verifica cancelaciones y pérdidas de controles producidas por las funciones de cierre.
test('H1: cancelar o perder controles dentro del cierre no entrega credencial y cuenta una vez', async () => {
  // Describe cada función inyectada que provoca el efecto durante el cierre.
  const escenarios = {
    // El anulador del temporizador cancela, lo que además invoca a la reacción de forma reentrante.
    anulador: (cancelacion) => ({ contexto: { ...CONTEXTO, cancelacion }, dependencias: { programar: () => () => cancelacion.cancelar() } }),
    // El reloj compartido cancela justo en la lectura que prepara la contabilidad.
    contabilidad: (cancelacion) => {
      // Se activa cuando el anulador ya se ejecutó, de modo que la siguiente lectura es la contable.
      let enCierre = false;
      // Entrega el escenario con ambas piezas coordinadas.
      return {
        // Contexto cancelable.
        contexto: { ...CONTEXTO, cancelacion },
        // El anulador marca el inicio del cierre.
        dependencias: { programar: () => () => { enCierre = true; } },
        // Reloj fijo con efecto secundario durante el cierre.
        limites: { ahora: () => { if (enCierre) cancelacion.cancelar(); return 0; } }
      };
    },
    // El anulador hace desaparecer los controles.
    controles: () => {
      // Estado de controles propio de este escenario.
      let activos = true;
      // El anulador los desactiva.
      return { contexto: CONTEXTO, dependencias: { controlesDisponibles: () => activos, programar: () => () => { activos = false; } } };
    }
  };
  // Recorre cada efecto.
  for (const [nombre, preparar] of Object.entries(escenarios)) {
    // Compara contraseña correcta y errónea.
    for (const coincide of [true, false]) {
      // Prepara el efecto con una cancelación nueva.
      const { contexto, dependencias, limites } = preparar(crearCancelacion());
      // Monta el escenario con presupuesto de dos.
      const escenario = montar({ opciones: { coincide }, dependencias, limites: { maximoFallosPorCuentaYOrigen: 2, ...limites } });
      // Nunca hay credencial y la salida es igual en ambos casos.
      assert.deepEqual(await escenario.intentar(contexto), { resultado: 'no_disponible' }, `${nombre} ${coincide}`);
      // No queda capacidad ocupada; se mide antes de la comprobación siguiente, que abre su propia reserva.
      assert.equal(escenario.limitador.trabajosActivos(), 0);
      // Se contó exactamente una vez.
      asegurarUnSoloFallo(escenario.limitador);
    }
  }
});

// Verifica que un cierre defectuoso no entregue la credencial.
test('H1: si el anulador falla no se entrega la credencial y se avisa', async () => {
  // Monta un temporizador cuyo anulador lanza.
  const escenario = montar({ dependencias: { programar: () => () => { throw new Error('fallo-sintetico'); } } });
  // La aceptación se sustituye por indisponibilidad.
  assert.deepEqual(await escenario.intentar(), { resultado: 'no_disponible' });
  // Se registra el cierre incompleto.
  assert.deepEqual(escenario.avisos, [['cierre_incompleto']]);
  // El cupo se devolvió.
  assert.equal(escenario.limitador.trabajosActivos(), 0);
});

// Verifica un temporizador que ejecuta su acción antes de retornar.
test('H5: un temporizador síncrono no inicia trabajo, no registra reacciones y queda anulado', async () => {
  // Cuenta las anulaciones.
  let anulaciones = 0;
  // Ejecuta la acción antes de devolver el anulador.
  const programar = (accion) => { accion(); return () => { anulaciones += 1; }; };
  // Prepara una cancelación para observar sus reacciones.
  const cancelacion = crearCancelacion();
  // Monta el escenario.
  const escenario = montar({ dependencias: { programar } });
  // Responde sin credencial.
  assert.deepEqual(await escenario.intentar({ ...CONTEXTO, cancelacion }), { resultado: 'no_disponible' });
  // No se inició la búsqueda.
  assert.equal(escenario.llamadas.buscar.length, 0);
  // No quedó ninguna reacción registrada.
  assert.equal(contarObservadores(cancelacion), 0);
  // El temporizador obtenido tarde se anuló.
  assert.equal(anulaciones, 1);
  // No queda cupo ocupado.
  assert.equal(escenario.limitador.trabajosActivos(), 0);
  // Solo hubo el aviso del plazo.
  assert.deepEqual(escenario.avisos, [['solicitud_plazo']]);
  // No contó, porque nada se había comparado.
  assert.equal(escenario.limitador.reservar(CONTEXTO.origen, crearEntrada().correo).estado, 'admitido');
});

// Verifica cancelaciones que ocurren durante la propia preparación.
test('H5: una cancelación durante la preparación no inicia trabajo ni deja reacciones', async () => {
  // Prepara la cancelación que activará el propio temporizador.
  const cancelacion = crearCancelacion();
  // Monta un temporizador que cancela al programarse.
  const escenario = montar({ dependencias: { programar: () => { cancelacion.cancelar(); return () => {}; } } });
  // No entrega resultado útil.
  assert.deepEqual(await escenario.intentar({ ...CONTEXTO, cancelacion }), { resultado: 'no_disponible' });
  // No inicia la búsqueda.
  assert.equal(escenario.llamadas.buscar.length, 0);
  // No deja reacciones registradas.
  assert.equal(contarObservadores(cancelacion), 0);
  // Devuelve el cupo.
  assert.equal(escenario.limitador.trabajosActivos(), 0);
  // La cancelación posterior a la reserva cuenta una vez.
  assert.deepEqual(await escenario.intentar(), { resultado: 'limitado' });
});

// Verifica que objetos ajenos no se acepten ni lleguen a ejecutar su código.
test('R1: señales ajenas, con getters o Proxy, se rechazan sin ejecutar su código ni reservar', async () => {
  // Cuenta cualquier ejecución de código de los objetos ajenos.
  let ejecuciones = 0;
  // Objeto con aspecto de señal cuyo getter tiene efectos y lanza.
  const conGetter = { get aborted() { ejecuciones += 1; throw new Error('fallo-sintetico'); }, addEventListener() { ejecuciones += 1; } };
  // Proxy de una cancelación propia que cuenta cada acceso.
  const proxy = new Proxy(crearCancelacion(), { get() { ejecuciones += 1; }, getPrototypeOf() { ejecuciones += 1; return null; } });
  // Reúne formas de entregar una señal no admitida, incluida una AbortSignal estándar.
  const contextos = [
    // Objeto ajeno en la propiedad antigua.
    { ...CONTEXTO, senal: conGetter },
    // Objeto ajeno como cancelación.
    { ...CONTEXTO, cancelacion: conGetter },
    // Proxy de una cancelación propia.
    { ...CONTEXTO, cancelacion: proxy },
    // Señal estándar en la propiedad antigua.
    { ...CONTEXTO, senal: new AbortController().signal },
    // Señal estándar como cancelación.
    { ...CONTEXTO, cancelacion: new AbortController().signal }
  ];
  // Evalúa cada contexto.
  for (const contexto of contextos) {
    // Monta un escenario limpio.
    const escenario = montar();
    // La promesa se resuelve con denegación.
    assert.deepEqual(await escenario.intentar(contexto), { resultado: 'no_disponible' });
    // No se buscó ninguna cuenta.
    assert.equal(escenario.llamadas.buscar.length, 0);
    // No se ocupó capacidad.
    assert.equal(escenario.limitador.trabajosActivos(), 0);
    // Solo se avisó del error de integración.
    assert.deepEqual(escenario.avisos, [['cancelacion_no_admitida']]);
    // No quedó nada reservado ni contado.
    assert.equal((await escenario.intentar()).resultado, 'aceptado');
  }
  // Ningún getter ni trampa llegó a ejecutarse.
  assert.equal(ejecuciones, 0);
});

// Verifica el límite de confianza del limitador.
test('R1: solo se admite un limitador propio y ni él ni su cierre pueden modificarse', () => {
  // Obtiene una configuración válida.
  const { configuracion, limitador } = montar();
  // Copia con una reserva sustituida, Proxy y objeto heredero.
  const ajenos = [{ ...limitador, reservar: () => ({ estado: 'admitido' }) }, new Proxy(limitador, {}), Object.create(limitador)];
  // Cada uno intenta usarse en la construcción.
  for (const ajeno of ajenos) {
    // La construcción falla.
    assert.throws(() => crearAccesoControladoService({ ...configuracion, limitador: ajeno }), TypeError);
  }
  // El limitador propio no permite sustituir sus operaciones.
  assert.throws(() => { limitador.reservar = () => {}; }, TypeError);
  // Obtiene una reserva real.
  const { reserva } = limitador.reservar(CONTEXTO.origen, 'cuenta-sintetica');
  // Tampoco permite sustituir la preparación del cierre.
  assert.throws(() => { reserva.prepararCierre = () => {}; }, TypeError);
  // El cierre preparado también es inmutable.
  assert.equal(Object.isFrozen(reserva.prepararCierre()), true);
});

// Verifica que un fallo posterior a la reserva se limpie y resuelva.
test('R2: un fallo durante la preparación resuelve la promesa y limpia reserva, cupo y temporizador', async () => {
  // Cuenta las consultas a los controles.
  let consultas = 0;
  // Los controles lanzan en la segunda consulta, la revisión previa a buscar.
  const controlesDisponibles = () => { consultas += 1; if (consultas === 2) throw new Error('fallo-sintetico'); return true; };
  // Prepara una cancelación para comprobar sus reacciones.
  const cancelacion = crearCancelacion();
  // Monta el escenario.
  const escenario = montar({ dependencias: { controlesDisponibles } });
  // La promesa se resuelve con denegación.
  assert.deepEqual(await escenario.intentar({ ...CONTEXTO, cancelacion }), { resultado: 'no_disponible' });
  // No se buscó la cuenta.
  assert.equal(escenario.llamadas.buscar.length, 0);
  // No queda cupo, temporizador ni reacción.
  assert.deepEqual([escenario.limitador.trabajosActivos(), escenario.reloj.pendientes(), contarObservadores(cancelacion)], [0, 0, 0]);
  // La reserva se cerró sin contar.
  assert.equal((await escenario.intentar()).resultado, 'aceptado');
  // Un contexto cuyo getter lanza también resuelve sin reservar.
  assert.deepEqual(await escenario.intentar({ get origen() { throw new Error('fallo-sintetico'); } }), { resultado: 'no_disponible' });
  // Queda clasificado como fallo de control previo.
  assert.deepEqual(escenario.avisos.at(-1), ['control_previo_fallido']);
});

// Verifica que no pueda configurarse un reloj distinto y que la fuente compartida detecte retrocesos entre solicitudes.
test('R4: el servicio rechaza un reloj propio y deniega si la fuente compartida retrocede', async () => {
  // Hora controlada por la prueba.
  let instante = 1000;
  // Monta con esa fuente única.
  const escenario = montar({ limites: { ahora: () => instante } });
  // Un reloj adicional impide construir.
  assert.throws(() => crearAccesoControladoService({ ...escenario.configuracion, ahora: () => 0 }), TypeError);
  // La primera solicitud es correcta.
  assert.equal((await escenario.intentar()).resultado, 'aceptado');
  // La hora retrocede entre solicitudes.
  instante = 999;
  // La siguiente se deniega.
  assert.deepEqual(await escenario.intentar(), { resultado: 'no_disponible' });
  // No llegó a buscar de nuevo.
  assert.equal(escenario.llamadas.buscar.length, 1);
});

// Construye las averías de cierre: cada llamada devuelve opciones nuevas, sin estado compartido entre escenarios.
function averiasDeCierre() {
  // Crea un reloj que falla una sola vez, justo en la lectura contable que sigue al anulador.
  const relojContable = (averia) => () => {
    // Se activa al ejecutar el anulador.
    let fallarUnaVez = false;
    // Fuente que falla una vez y después vuelve a la normalidad.
    const ahora = () => { if (!fallarUnaVez) return 0; fallarUnaVez = false; return averia(); };
    // Devuelve el límite y el temporizador coordinados.
    return { limites: { ahora }, dependencias: { programar: () => () => { fallarUnaVez = true; } } };
  };
  // Reúne las tres formas de cierre no íntegro.
  return {
    // La lectura contable lanza.
    errorDeReloj: relojContable(() => { throw new Error('fallo-sintetico'); }),
    // La lectura contable retrocede.
    retrocesoDeReloj: relojContable(() => -1),
    // El anulador del temporizador lanza.
    anuladorDefectuoso: () => ({ limites: {}, dependencias: { programar: () => () => { throw new Error('fallo-sintetico'); } } })
  };
}

// Compara contraseña correcta y errónea ante un cierre no íntegro, incluido lo que ocurre después.
test('R4 y R5: un cierre no íntegro responde y contabiliza igual con credenciales correctas o erróneas', async () => {
  // Recorre cada avería.
  for (const [nombre, preparar] of Object.entries(averiasDeCierre())) {
    // Acumula lo observable de cada tipo de credencial.
    const observaciones = [];
    // Ejecuta primero con contraseña correcta y después errónea.
    for (const coincide of [true, false]) {
      // Prepara la avería con estado nuevo.
      const { limites, dependencias } = preparar();
      // Monta con un solo fallo permitido por cuenta y origen.
      const escenario = montar({ opciones: { coincide }, limites, dependencias });
      // Primer intento, durante el que falla el cierre.
      const primera = await escenario.intentar();
      // Captura el cupo y los avisos antes del segundo intento.
      const inmediato = [escenario.limitador.trabajosActivos(), [...escenario.avisos]];
      // Segundo intento, ya sin la avería de reloj.
      const posterior = await escenario.intentar();
      // Guarda todo lo comparable, incluido si se volvió a buscar la cuenta.
      observaciones.push([primera, ...inmediato, posterior, escenario.llamadas.buscar.length]);
    }
    // Las dos secuencias de observaciones son idénticas.
    assert.deepEqual(observaciones[0], observaciones[1], nombre);
    // Además tienen el valor esperado: sin credencial, cupo libre, aviso y segundo intento limitado.
    assert.deepEqual(observaciones[0], [{ resultado: 'no_disponible' }, 0, [['cierre_incompleto']], { resultado: 'limitado' }, 1], nombre);
  }
});

// Verifica que el cierre no íntegro cuente exactamente un fallo, no dos.
test('R5: un cierre no íntegro cuenta un único fallo en ambos casos', async () => {
  // Recorre cada avería.
  for (const [nombre, preparar] of Object.entries(averiasDeCierre())) {
    // Compara ambos tipos de credencial.
    for (const coincide of [true, false]) {
      // Prepara la avería.
      const { limites, dependencias } = preparar();
      // Permite dos fallos para distinguir un conteo de dos.
      const escenario = montar({ opciones: { coincide }, limites: { ...limites, maximoFallosPorCuentaYOrigen: 2 }, dependencias });
      // Comprueba la denegación.
      assert.deepEqual(await escenario.intentar(), { resultado: 'no_disponible' }, nombre);
      // Queda exactamente un fallo contado.
      asegurarUnSoloFallo(escenario.limitador);
    }
  }
});

// Verifica que contar el fallo no devuelva el cupo mientras la comparación sigue en curso.
test('R5: un cierre no íntegro con la comparación pendiente cuenta, pero retiene el cupo hasta que termina', async () => {
  // Acumula las observaciones por tipo de credencial.
  const observaciones = [];
  // La respuesta del comparador llegará después del cierre.
  for (const coincide of [true, false]) {
    // Mantiene la comparación pendiente.
    const comparacion = crearPendiente();
    // Guardará la acción del temporizador para ejecutarla a voluntad.
    let vencer;
    // Temporizador cuyo anulador lanza durante el cierre.
    const programar = (accion) => { vencer = accion; return () => { throw new Error('fallo-sintetico'); }; };
    // Monta el escenario.
    const escenario = montar({ dependencias: { programar, verificarContrasena: comparacion.operacion } });
    // Inicia el intento.
    const respuesta = escenario.intentar();
    // Deja terminar la búsqueda.
    await vaciar();
    // Supera el plazo.
    escenario.reloj.adelantarSinEjecutar(PLAZO);
    // Ejecuta el vencimiento, cuyo cierre falla.
    vencer();
    // Recoge la respuesta.
    const primera = await respuesta;
    // El cupo sigue ocupado.
    const cupoAntes = escenario.limitador.trabajosActivos();
    // El intento posterior ya ve el presupuesto consumido.
    const posterior = await escenario.intentar();
    // La comparación termina tarde.
    comparacion.completar(coincide);
    // Procesa sus continuaciones.
    await vaciar();
    // Guarda lo observado, incluido el cupo final y las emisiones.
    observaciones.push([primera, cupoAntes, posterior, escenario.limitador.trabajosActivos(), escenario.llamadas.emitir.length]);
  }
  // Ambos casos se observan igual.
  assert.deepEqual(observaciones[0], observaciones[1]);
  // El cupo estuvo ocupado hasta terminar la comparación y no se emitió.
  assert.deepEqual(observaciones[0], [{ resultado: 'no_disponible' }, 1, { resultado: 'limitado' }, 0, 0]);
});

// Verifica un reloj compartido que deja de ser válido con la comparación en curso.
test('H2 y H3: un reloj inválido durante la comparación no emite y cierra la reserva', async () => {
  // Estado del reloj compartido.
  let hora = () => 0;
  // Fuente única, usada por el limitador y a través de él por el servicio.
  const ahora = () => hora();
  // Averías: valor no finito, error y retroceso.
  for (const averia of [() => -Infinity, () => { throw new Error('fallo-sintetico'); }, () => -1]) {
    // Restablece el reloj.
    hora = () => 0;
    // Mantiene la comparación pendiente.
    const comparacion = crearPendiente();
    // Monta con el reloj compartido.
    const escenario = montar({ limites: { ahora }, dependencias: { verificarContrasena: comparacion.operacion } });
    // Inicia el intento.
    const respuesta = escenario.intentar();
    // Deja terminar la búsqueda.
    await vaciar();
    // Avería el reloj.
    hora = averia;
    // La comparación acierta.
    comparacion.completar(true);
    // No hay credencial.
    assert.deepEqual(await respuesta, { resultado: 'no_disponible' });
    // No se emitió.
    assert.equal(escenario.llamadas.emitir.length, 0);
    // El cupo se devolvió.
    assert.equal(escenario.limitador.trabajosActivos(), 0);
    // Recupera el reloj.
    hora = () => 0;
    // El intento quedó contado, no huérfano ni olvidado.
    assert.deepEqual(await escenario.intentar(), { resultado: 'limitado' });
  }
});

// Verifica textos largos en el servicio completo.
test('H4: origen o clave de cuenta demasiado largos no inician ninguna operación', async () => {
  // Monta un escenario con origen largo y otro con clave de cuenta larga.
  for (const [dependencias, contexto] of [[{}, { origen: 'x'.repeat(1000000) }], [{ claveCorreo: () => 'y'.repeat(65) }, CONTEXTO]]) {
    // Prepara el escenario.
    const escenario = montar({ dependencias });
    // Se deniega.
    assert.deepEqual(await escenario.intentar(contexto), { resultado: 'no_disponible' });
    // No se buscó la cuenta.
    assert.equal(escenario.llamadas.buscar.length, 0);
    // No queda cupo ocupado.
    assert.equal(escenario.limitador.trabajosActivos(), 0);
  }
});

// Verifica que no existan valores implícitos.
test('B-08: el servicio controlado exige todas sus dependencias', () => {
  // Obtiene una configuración completa.
  const { configuracion } = montar();
  // Recorre cada dependencia obligatoria.
  for (const nombre of ['buscarCuentaPorCorreo', 'verificarContrasena', 'emitirCredencial', 'hashReferencia', 'limitador', 'claveCorreo', 'controlesDisponibles', 'programar', 'plazoMs']) {
    // Sin ella la construcción falla.
    assert.throws(() => crearAccesoControladoService({ ...configuracion, [nombre]: undefined }), TypeError, nombre);
  }
});

// Revisa los módulos nuevos de M2a.
test('el código de M2a solo importa módulos propios y no usa red, consola, entorno ni temporizadores reales', async () => {
  // Enumera los módulos nuevos.
  const modulos = ['../src/services/accesoControladoService.js', '../src/utils/limitadorIntentos.js', '../src/utils/guardaSolicitud.js'];
  // Revisa cada uno.
  for (const modulo of modulos) {
    // Lee el código fuente.
    const fuente = await readFile(new URL(modulo, import.meta.url), 'utf8');
    // Descarta las líneas que son solo comentario.
    const codigo = fuente.split('\n').filter((linea) => !linea.trim().startsWith('//')).join('\n');
    // Prohíbe consola, objeto del proceso, fetch, temporizadores globales e importaciones dinámicas.
    assert.doesNotMatch(codigo, /\bconsole\b|\bprocess\b|\bfetch\b|\bsetTimeout\b|\bsetInterval\b|\brequire\s*\(|\bimport\s*\(/, modulo);
    // Extrae los destinos de las importaciones.
    const destinos = [...codigo.matchAll(/(?:from|^import)\s+['"]([^'"]+)['"]/gm)].map((coincidencia) => coincidencia[1]);
    // Todos deben ser rutas relativas propias.
    assert.ok(destinos.every((destino) => destino.startsWith('.')), modulo);
  }
});
