// TSK-045 (M2a). Pruebas del limitador con reloj simulado; los umbrales son sintéticos y no están aprobados.

// Aserciones en modo estricto incluidas en Node.
import assert from 'node:assert/strict';
// Probador incluido en Node.
import test from 'node:test';
// Limitador sometido a prueba.
import { crearLimitadorIntentos } from '../src/utils/limitadorIntentos.js';
// Reloj controlado por la prueba.
import { crearRelojDoble } from './dobles/relojDoble.js';

// Valores pequeños usados solo para provocar cada límite.
const LIMITES = { ventanaFallosMs: 1000, maximoFallosPorOrigen: 4, maximoFallosPorCuentaYOrigen: 2, ventanaVolumenMs: 1000, maximoVolumenPorOrigen: 3, maximoClaves: 10, maximoTrabajos: 10, maximoUnidadesClave: 64 };

// Construye un limitador con su reloj y permite cambiar límites concretos.
function crear(cambios = {}) {
  // Prepara el reloj simulado.
  const reloj = crearRelojDoble();
  // Combina los límites base con los cambios del escenario.
  const limitador = crearLimitadorIntentos({ ahora: reloj.ahora, ...LIMITES, ...cambios });
  // Entrega ambos a la prueba.
  return { reloj, limitador };
}

// Reserva, contabiliza un fallo y libera el cupo, como un intento rechazado completo.
function fallar(limitador, origen, cuenta) {
  // Pide la admisión.
  const admision = limitador.reservar(origen, cuenta);
  // Solo una reserva admitida puede cerrarse.
  if (admision.estado === 'admitido') {
    // Cuenta el fallo.
    admision.reserva.contarFallo();
    // Devuelve el cupo.
    admision.reserva.liberarCupo();
  }
  // Informa el estado de la admisión.
  return admision.estado;
}

// Verifica que no haya valores por defecto.
test('B-08: el limitador exige reloj y todos sus límites', () => {
  // Recorre cada límite obligatorio.
  for (const nombre of Object.keys(LIMITES)) {
    // Sin ese límite no puede construirse.
    assert.throws(() => crear({ [nombre]: undefined }), TypeError, nombre);
    // Tampoco admite cero.
    assert.throws(() => crear({ [nombre]: 0 }), TypeError, nombre);
  }
  // Sin reloj tampoco puede construirse.
  assert.throws(() => crearLimitadorIntentos({ ...LIMITES }), TypeError);
});

// Verifica el conteo de volumen y su ventana.
test('limita el volumen por origen y lo restablece al terminar la ventana', () => {
  // Prepara el limitador.
  const { reloj, limitador } = crear();
  // Realiza cuatro solicitudes del mismo origen.
  const respuestas = [1, 2, 3, 4].map(() => limitador.registrarVolumen('origen-a'));
  // Las tres primeras se admiten y la cuarta se limita.
  assert.deepEqual(respuestas, ['admitido', 'admitido', 'admitido', 'limitado']);
  // Otro origen tiene su propio conteo.
  assert.equal(limitador.registrarVolumen('origen-b'), 'admitido');
  // Termina la ventana.
  reloj.avanzar(1000);
  // El origen vuelve a admitirse.
  assert.equal(limitador.registrarVolumen('origen-a'), 'admitido');
});

// Verifica la saturación de la tabla de volumen.
test('B-07: la tabla de volumen llena no expulsa orígenes vigentes', () => {
  // Permite solo dos claves.
  const { reloj, limitador } = crear({ maximoClaves: 2 });
  // Ocupa la primera.
  limitador.registrarVolumen('origen-a');
  // Ocupa la segunda.
  limitador.registrarVolumen('origen-b');
  // Un tercer origen se deniega.
  assert.equal(limitador.registrarVolumen('origen-c'), 'saturado');
  // Los existentes siguen funcionando.
  assert.equal(limitador.registrarVolumen('origen-a'), 'admitido');
  // Vencen las ventanas.
  reloj.avanzar(1000);
  // Entonces se recupera espacio.
  assert.equal(limitador.registrarVolumen('origen-c'), 'admitido');
});

// Verifica que lo que está en curso consuma presupuesto.
test('B-03: los intentos en curso cuentan para el límite', () => {
  // Prepara un límite de dos por cuenta y origen.
  const { limitador } = crear();
  // Primera reserva sin cerrar.
  assert.equal(limitador.reservar('origen-a', 'cuenta-1').estado, 'admitido');
  // Segunda reserva sin cerrar.
  assert.equal(limitador.reservar('origen-a', 'cuenta-1').estado, 'admitido');
  // La tercera se limita aunque aún no exista ningún fallo registrado.
  assert.equal(limitador.reservar('origen-a', 'cuenta-1').estado, 'limitado');
});

// Verifica que cada cierre ocurra una vez.
test('B-04: la contabilidad y el cupo se cierran una sola vez e independientemente', () => {
  // Prepara el limitador.
  const { limitador } = crear();
  // Obtiene una reserva.
  const { reserva } = limitador.reservar('origen-a', 'cuenta-1');
  // El primer cierre contable tiene efecto.
  assert.equal(reserva.contarFallo(), true);
  // No puede contarse de nuevo.
  assert.equal(reserva.contarFallo(), false);
  // Tampoco puede liberarse después de contado.
  assert.equal(reserva.liberar(), false);
  // El cupo sigue ocupado tras el cierre contable.
  assert.equal(limitador.trabajosActivos(), 1);
  // El primer retorno del cupo tiene efecto.
  assert.equal(reserva.liberarCupo(), true);
  // El segundo no.
  assert.equal(reserva.liberarCupo(), false);
  // El contador de trabajos no queda negativo.
  assert.equal(limitador.trabajosActivos(), 0);
});

// Verifica éxitos, fallos acumulados y presupuesto por origen.
test('un éxito no cuenta ni borra fallos, y el origen limita entre cuentas', () => {
  // Prepara el limitador.
  const { limitador } = crear();
  // Registra un fallo de la cuenta.
  fallar(limitador, 'origen-a', 'cuenta-1');
  // Obtiene otra reserva que terminará en éxito.
  const { reserva } = limitador.reservar('origen-a', 'cuenta-1');
  // El éxito libera sin contar.
  reserva.liberar();
  // Devuelve su cupo.
  reserva.liberarCupo();
  // Aún queda un intento antes del límite.
  assert.equal(fallar(limitador, 'origen-a', 'cuenta-1'), 'admitido');
  // El fallo anterior al éxito se conservó, así que ahora se limita.
  assert.equal(fallar(limitador, 'origen-a', 'cuenta-1'), 'limitado');
  // Otra cuenta consume el presupuesto restante del origen.
  fallar(limitador, 'origen-a', 'cuenta-2');
  // Completa los cuatro fallos del origen.
  fallar(limitador, 'origen-a', 'cuenta-3');
  // Una cuenta nueva desde ese origen queda limitada.
  assert.equal(fallar(limitador, 'origen-a', 'cuenta-4'), 'limitado');
  // La misma cuenta desde otro origen no está afectada: no hay límite global por cuenta.
  assert.equal(fallar(limitador, 'origen-b', 'cuenta-1'), 'admitido');
});

// Verifica cupos y la regla de todo o nada.
test('B-06: sin cupo responde saturado y no consume presupuesto', () => {
  // Permite un único trabajo.
  const { limitador } = crear({ maximoTrabajos: 1 });
  // Ocupa el único cupo.
  const primera = limitador.reservar('origen-a', 'cuenta-1').reserva;
  // Intenta repetidas veces sin cupo.
  for (let intento = 0; intento < 5; intento += 1) {
    // Cada intento se deniega por capacidad.
    assert.equal(limitador.reservar('origen-b', 'cuenta-2').estado, 'saturado');
  }
  // Cierra la contabilidad sin devolver todavía el cupo.
  primera.liberar();
  // La capacidad continúa agotada.
  assert.equal(limitador.reservar('origen-b', 'cuenta-2').estado, 'saturado');
  // Devuelve el cupo.
  primera.liberarCupo();
  // Los intentos denegados no consumieron presupuesto.
  assert.equal(limitador.reservar('origen-b', 'cuenta-2').estado, 'admitido');
});

// Verifica la saturación de la tabla de fallos.
test('B-07: la tabla de fallos llena conserva las claves vigentes y deniega las nuevas', () => {
  // Dos claves bastan para una sola combinación de origen y cuenta.
  const { reloj, limitador } = crear({ maximoClaves: 2 });
  // Ocupa ambas claves con un fallo.
  fallar(limitador, 'origen-a', 'cuenta-1');
  // Un origen nuevo no cabe.
  assert.equal(fallar(limitador, 'origen-b', 'cuenta-2'), 'saturado');
  // La combinación existente conserva su conteo y admite el segundo fallo.
  assert.equal(fallar(limitador, 'origen-a', 'cuenta-1'), 'admitido');
  // Después queda limitada, lo que demuestra que no fue expulsada.
  assert.equal(fallar(limitador, 'origen-a', 'cuenta-1'), 'limitado');
  // Vence la ventana.
  reloj.avanzar(1000);
  // Las entradas vencidas permiten admitir claves nuevas.
  assert.equal(fallar(limitador, 'origen-b', 'cuenta-2'), 'admitido');
});

// Verifica que un reloj que falla después de reservar no deje intentos huérfanos.
test('H2: un reloj que falla al cerrar no deja la reserva huérfana ni la contabiliza dos veces', () => {
  // Recorre un cierre contando fallo y otro liberando.
  for (const contar of [true, false]) {
    // Indica si el reloj debe fallar.
    let roto = false;
    // Construye el limitador con un reloj fijo que puede averiarse.
    const { limitador } = crear({ ahora: () => { if (roto) throw new Error('fallo-sintetico'); return 0; } });
    // Reserva mientras el reloj funciona.
    const { reserva } = limitador.reservar('origen-a', 'cuenta-1');
    // Avería el reloj antes del cierre.
    roto = true;
    // El cierre se completa sin lanzar.
    assert.equal(contar ? reserva.contarFallo() : reserva.liberar(), true);
    // No admite un segundo cierre.
    assert.equal(reserva.contarFallo(), false);
    // Devuelve el cupo.
    assert.equal(reserva.liberarCupo(), true);
    // Recupera el reloj.
    roto = false;
    // El primer intento posterior siempre cabe, porque no queda nada en curso.
    assert.equal(fallar(limitador, 'origen-a', 'cuenta-1'), 'admitido');
    // El segundo solo cabe si el cierre anterior no contó fallo.
    assert.equal(fallar(limitador, 'origen-a', 'cuenta-1'), contar ? 'limitado' : 'admitido');
  }
});

// Verifica que dos preparaciones del mismo cierre solo se apliquen una vez.
test('H2: dos cierres preparados de la misma reserva solo contabilizan uno', () => {
  // Prepara el limitador.
  const { limitador } = crear();
  // Obtiene una reserva.
  const { reserva } = limitador.reservar('origen-a', 'cuenta-1');
  // Prepara dos aplicaciones antes de ejecutar ninguna.
  const [primera, segunda] = [reserva.prepararCierre(), reserva.prepararCierre()];
  // La primera se aplica.
  assert.equal(primera.aplicar(true), true);
  // La segunda no tiene efecto.
  assert.equal(segunda.aplicar(true), false);
  // Queda exactamente un fallo: cabe uno más.
  assert.equal(fallar(limitador, 'origen-a', 'cuenta-1'), 'admitido');
});

// Verifica las lecturas de reloj que no deben aceptarse.
test('H3: una hora inválida deniega sin modificar el estado', () => {
  // Reúne valores no finitos, negativos, de otro tipo y demasiado altos para sumar una ventana.
  const invalidas = [NaN, Infinity, -Infinity, -1, '5', undefined, null, Number.MAX_SAFE_INTEGER];
  // Prueba cada lectura inválida.
  for (const lectura of invalidas) {
    // Construye un limitador cuyo reloj devuelve ese valor.
    const { limitador } = crear({ ahora: () => lectura });
    // El volumen se deniega.
    assert.equal(limitador.registrarVolumen('origen-a'), 'saturado', String(lectura));
    // La reserva se deniega.
    assert.equal(limitador.reservar('origen-a', 'cuenta-1').estado, 'saturado', String(lectura));
    // No se ocupó ningún cupo.
    assert.equal(limitador.trabajosActivos(), 0);
  }
});

// Verifica retrocesos y recuperación.
test('H3: un retroceso deniega hasta alcanzar de nuevo la última hora válida', () => {
  // Hora simulada modificable, en milisegundos enteros.
  let instante = 1000;
  // Construye el limitador sobre esa hora.
  const { limitador } = crear({ ahora: () => instante });
  // Una lectura válida se admite.
  assert.equal(limitador.registrarVolumen('origen-a'), 'admitido');
  // El reloj retrocede.
  instante = 999;
  // Se deniega el volumen.
  assert.equal(limitador.registrarVolumen('origen-a'), 'saturado');
  // Se deniega la reserva.
  assert.equal(limitador.reservar('origen-a', 'cuenta-1').estado, 'saturado');
  // El reloj recupera la última hora válida.
  instante = 1000;
  // Vuelve a admitirse.
  assert.equal(limitador.reservar('origen-a', 'cuenta-1').estado, 'admitido');
});

// Verifica el borde superior de la precisión y las fracciones.
test('R3: la ventana se suma con exactitud en el borde y las fracciones se deniegan', () => {
  // Último instante que permite sumar la ventana de 1000 milisegundos.
  const ultimo = Number.MAX_SAFE_INTEGER - 1000;
  // En ese borde se admite.
  assert.equal(crear({ ahora: () => ultimo }).limitador.reservar('origen-a', 'cuenta-1').estado, 'admitido');
  // Un milisegundo más se deniega.
  assert.equal(crear({ ahora: () => ultimo + 1 }).limitador.reservar('origen-a', 'cuenta-1').estado, 'saturado');
  // Las lecturas fraccionarias se deniegan.
  for (const fraccion of [0.5, 1000.25, 2 ** 51 + 0.5]) {
    // No se admite volumen.
    assert.equal(crear({ ahora: () => fraccion }).limitador.registrarVolumen('origen-a'), 'saturado', String(fraccion));
  }
});

// Verifica que el cierre informe la validez de la hora y comparta la lectura validada.
test('R4: el cierre preparado informa una hora no válida y la lectura compartida está validada', () => {
  // Hora modificable.
  let instante = 5;
  // Construye el limitador.
  const { limitador } = crear({ ahora: () => instante });
  // Obtiene una reserva.
  const { reserva } = limitador.reservar('origen-a', 'cuenta-1');
  // La lectura compartida entrega la hora válida.
  assert.equal(limitador.leerReloj(), 5);
  // La fuente retrocede.
  instante = 4;
  // La lectura compartida lo rechaza.
  assert.equal(limitador.leerReloj(), null);
  // El cierre preparado lo declara.
  const preparado = reserva.prepararCierre();
  // Indica hora no válida.
  assert.equal(preparado.horaValida, false);
  // Aun así puede cerrar sin dejar el intento huérfano.
  assert.equal(preparado.aplicar(true), true);
});

// Verifica la reentrada en el propio cierre contable.
test('R1: un cierre contable reentrante desde el reloj contabiliza una sola vez', () => {
  // Reserva compartida con el reloj.
  let reserva;
  // Indica que la siguiente lectura debe reentrar.
  let reentrar = false;
  // Reloj que intenta cerrar la misma reserva durante la lectura.
  const { limitador } = crear({ ahora: () => { if (reentrar) { reentrar = false; reserva.contarFallo(); } return 0; } });
  // Obtiene la reserva.
  ({ reserva } = limitador.reservar('origen-a', 'cuenta-1'));
  // Habilita la reentrada.
  reentrar = true;
  // El cierre exterior encuentra la contabilidad ya cerrada.
  assert.equal(reserva.contarFallo(), false);
  // Se contó exactamente un fallo: cabe uno más.
  assert.equal(fallar(limitador, 'origen-a', 'cuenta-1'), 'admitido');
  // Y después se limita.
  assert.equal(fallar(limitador, 'origen-a', 'cuenta-1'), 'limitado');
});

// Verifica que los textos largos no lleguen a almacenarse.
test('H4: origen o cuenta demasiado largos se deniegan sin ocupar la tabla', () => {
  // Limita cada tabla a dos claves, las justas para una reserva, para detectar si algo rechazado se guardó.
  const { limitador } = crear({ maximoClaves: 2 });
  // Texto una unidad por encima del máximo y otro de un millón.
  for (const largo of ['x'.repeat(65), 'x'.repeat(1000000)]) {
    // Se deniega por volumen.
    assert.equal(limitador.registrarVolumen(largo), 'saturado');
    // Se deniega como origen de una reserva.
    assert.equal(limitador.reservar(largo, 'cuenta-1').estado, 'saturado');
    // Se deniega como clave de cuenta.
    assert.equal(limitador.reservar('origen-a', largo).estado, 'saturado');
  }
  // La longitud exacta máxima se admite y hay espacio, porque lo rechazado no se almacenó.
  assert.equal(limitador.reservar('x'.repeat(64), 'y'.repeat(64)).estado, 'admitido');
});

// Verifica un cierre posterior a la ventana y la pérdida por reinicio.
test('un cierre tardío no deja negativos y un reinicio olvida los contadores', () => {
  // Prepara el limitador.
  const { reloj, limitador } = crear();
  // Abre una reserva que se cerrará tarde.
  const { reserva } = limitador.reservar('origen-a', 'cuenta-1');
  // Supera la ventana con el intento todavía en curso.
  reloj.avanzar(5000);
  // El cierre tardío cuenta en la ventana nueva.
  reserva.contarFallo();
  // Devuelve el cupo.
  reserva.liberarCupo();
  // Queda exactamente un intento disponible.
  assert.equal(fallar(limitador, 'origen-a', 'cuenta-1'), 'admitido');
  // El siguiente ya está limitado.
  assert.equal(fallar(limitador, 'origen-a', 'cuenta-1'), 'limitado');
  // Una instancia nueva representa un reinicio y no recuerda nada: es una limitación conocida.
  assert.equal(fallar(crear().limitador, 'origen-a', 'cuenta-1'), 'admitido');
});
