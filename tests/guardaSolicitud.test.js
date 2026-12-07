// TSK-045 (M2a). Pruebas de la guarda de solicitud con reloj simulado.

// Aserciones en modo estricto incluidas en Node.
import assert from 'node:assert/strict';
// Probador incluido en Node.
import test from 'node:test';
// Guarda y operaciones de cancelación sometidas a prueba.
import { contarObservadores, crearCancelacion, crearGuardaSolicitud, estaCancelada, observarCancelacion } from '../src/utils/guardaSolicitud.js';
// Reloj controlado por la prueba.
import { crearRelojDoble } from './dobles/relojDoble.js';

// Construye una guarda con valores sintéticos y permite sustituir parámetros.
function crear(cambios = {}) {
  // Prepara un reloj independiente.
  const reloj = crearRelojDoble();
  // Crea la guarda con un plazo de 100 ms y controles disponibles.
  const guarda = crearGuardaSolicitud({ ahora: reloj.ahora, plazoMs: 100, controlesDisponibles: () => true, ...cambios });
  // Entrega ambos para manipular el tiempo.
  return { reloj, guarda };
}

// Verifica que no existan valores implícitos.
test('B-08: la guarda exige todos sus parámetros', () => {
  // Recorre ausencias y valores inválidos.
  for (const cambios of [{ ahora: undefined }, { controlesDisponibles: undefined }, { plazoMs: undefined }, { plazoMs: 0 }, { plazoMs: 1.5 }]) {
    // Cada configuración incompleta debe lanzar un error de tipo.
    assert.throws(() => crear(cambios), TypeError);
  }
  // Tampoco admite construirse sin argumentos.
  assert.throws(() => crearGuardaSolicitud(), TypeError);
});

// Verifica el orden de las fases.
test('solo permite emitir después de comparar', () => {
  // Parte de una solicitud recién admitida.
  const { guarda } = crear();
  // No puede emitirse sin haber comparado.
  assert.equal(guarda.iniciarEmision(), false);
  // Puede iniciar la comparación.
  assert.equal(guarda.iniciarComparacion(), true);
  // Puede repetirla como respaldo.
  assert.equal(guarda.iniciarComparacion(), true);
  // Después puede emitir.
  assert.equal(guarda.iniciarEmision(), true);
  // No puede emitir una segunda vez.
  assert.equal(guarda.iniciarEmision(), false);
  // La fase queda registrada.
  assert.equal(guarda.fase(), 'emitiendo');
});

// Verifica el borde del plazo sin depender de temporizadores.
test('B-05: el plazo bloquea en el instante exacto aunque ningún temporizador se haya ejecutado', () => {
  // Prepara reloj y guarda.
  const { reloj, guarda } = crear();
  // Un milisegundo antes todavía no hay bloqueo.
  reloj.adelantarSinEjecutar(99);
  // Confirma que puede continuar.
  assert.equal(guarda.motivoDeBloqueo(), null);
  // Alcanza exactamente el límite.
  reloj.adelantarSinEjecutar(1);
  // Debe considerarse vencida.
  assert.equal(guarda.motivoDeBloqueo(), 'plazo');
  // No puede iniciar la comparación.
  assert.equal(guarda.iniciarComparacion(), false);
});

// Verifica cancelación y controles.
test('bloquea por cancelación o por controles no confirmados', () => {
  // Crea una cancelación propia.
  const cancelacion = crearCancelacion();
  // La asocia a la guarda.
  const { guarda } = crear({ cancelacion });
  // La activa.
  cancelacion.cancelar();
  // El motivo debe ser la cancelación.
  assert.equal(guarda.motivoDeBloqueo(), 'cancelada');
  // Prueba una respuesta falsa, otra no booleana y una excepción.
  for (const controlesDisponibles of [() => false, () => 'si', () => { throw new Error('fallo-sintetico'); }]) {
    // Todas deben bloquear.
    assert.equal(crear({ controlesDisponibles }).guarda.motivoDeBloqueo(), 'controles');
  }
});

// Verifica que una hora inicial no utilizable bloquee de forma permanente.
test('H3: una hora inicial inválida bloquea aunque el reloj se recupere después', () => {
  // Reúne lecturas no utilizables, incluida una sin margen para sumar el plazo.
  for (const primera of [NaN, Infinity, -Infinity, -1, '0', undefined, Number.MAX_SAFE_INTEGER - 50]) {
    // La primera lectura es inválida y las siguientes son correctas.
    const lecturas = [primera];
    // Construye la guarda sobre ese reloj.
    const { guarda } = crear({ ahora: () => (lecturas.length ? lecturas.shift() : 0) });
    // Se informa como control ausente.
    assert.equal(guarda.motivoDeBloqueo(), 'controles', String(primera));
    // No puede iniciar ninguna operación.
    assert.equal(guarda.iniciarComparacion(), false);
  }
});

// Verifica fallos del reloj durante la solicitud.
test('H3: un retroceso, un valor inválido o un error del reloj durante la solicitud la bloquean', () => {
  // Define tres averías posteriores a una hora inicial de 500.
  const averias = [() => 499, () => -Infinity, () => { throw new Error('fallo-sintetico'); }];
  // Prueba cada avería.
  for (const averia of averias) {
    // Función que representa el estado actual del reloj.
    let leer = () => 500;
    // Construye la guarda.
    const { guarda } = crear({ ahora: () => leer() });
    // Introduce la avería.
    leer = averia;
    // Bloquea.
    assert.equal(guarda.motivoDeBloqueo(), 'controles');
    // El reloj vuelve a ser correcto.
    leer = () => 501;
    // La solicitud permanece bloqueada.
    assert.equal(guarda.motivoDeBloqueo(), 'controles');
  }
});

// Verifica que la cancelación se lea después del código inyectado.
test('H1: una cancelación provocada por el reloj o por los controles se observa en la misma revisión', () => {
  // Prueba ambas fuentes de efectos secundarios.
  for (const fuente of ['ahora', 'controlesDisponibles']) {
    // Prepara una cancelación propia.
    const cancelacion = crearCancelacion();
    // Activa el efecto solo después de construir.
    let activo = false;
    // Función que cancela y devuelve una respuesta válida.
    const efecto = () => { if (activo) cancelacion.cancelar(); return fuente === 'ahora' ? 0 : true; };
    // Construye la guarda con esa función.
    const { guarda } = crear({ cancelacion, [fuente]: efecto });
    // Habilita el efecto.
    activo = true;
    // La revisión ya informa la cancelación.
    assert.equal(guarda.motivoDeBloqueo(), 'cancelada', fuente);
  }
});

// Verifica el rechazo de objetos ajenos y el comportamiento de la cancelación propia.
test('R1: la guarda rechaza señales ajenas y la cancelación propia avisa una sola vez', () => {
  // Cuenta cualquier lectura del objeto ajeno.
  let lecturas = 0;
  // Objeto ajeno cuyo getter tendría efectos.
  const ajeno = { get aborted() { lecturas += 1; return false; } };
  // No puede usarse como cancelación.
  assert.throws(() => crear({ cancelacion: ajeno }), TypeError);
  // Tampoco una señal estándar.
  assert.throws(() => crear({ cancelacion: new AbortController().signal }), TypeError);
  // El getter nunca se ejecutó.
  assert.equal(lecturas, 0);
  // Un objeto ajeno se informa como no cancelado sin leerlo.
  assert.equal(estaCancelada(ajeno), false);
  // Crea una cancelación propia.
  const cancelacion = crearCancelacion();
  // Cuenta las reacciones ejecutadas.
  let avisos = 0;
  // Registra una reacción defectuosa antes que las demás.
  observarCancelacion(cancelacion, () => { throw new Error('fallo-sintetico'); });
  // Registra una que cuenta.
  observarCancelacion(cancelacion, () => { avisos += 1; });
  // Registra otra y la retira antes de cancelar.
  observarCancelacion(cancelacion, () => { avisos += 100; })();
  // Cancela dos veces.
  cancelacion.cancelar();
  // La segunda llamada no tiene efecto.
  cancelacion.cancelar();
  // Solo se ejecutó una vez la reacción vigente, pese al fallo de la anterior.
  assert.equal(avisos, 1);
  // No quedan reacciones registradas.
  assert.equal(contarObservadores(cancelacion), 0);
});

// Verifica el borde superior de la precisión entera y las fracciones.
test('R3: cerca del máximo seguro el plazo es exacto y las fracciones se rechazan', () => {
  // Hora inicial que deja margen para el plazo de 100 y 100 milisegundos más.
  const inicio = Number.MAX_SAFE_INTEGER - 200;
  // Hora modificable.
  let instante = inicio;
  // Construye la guarda.
  const { guarda } = crear({ ahora: () => instante });
  // Un milisegundo antes del vencimiento todavía no bloquea.
  instante = inicio + 99;
  // El plazo no se ha acortado.
  assert.equal(guarda.motivoDeBloqueo(), null);
  // En el instante exacto vence.
  instante = inicio + 100;
  // Se informa el plazo.
  assert.equal(guarda.motivoDeBloqueo(), 'plazo');
  // El último inicio admisible es el máximo menos el plazo.
  assert.equal(crear({ ahora: () => Number.MAX_SAFE_INTEGER - 100 }).guarda.motivoDeBloqueo(), null);
  // Un milisegundo más ya no permite sumar el plazo con exactitud.
  assert.equal(crear({ ahora: () => Number.MAX_SAFE_INTEGER - 99 }).guarda.motivoDeBloqueo(), 'controles');
  // Las fracciones, pequeñas o en magnitudes donde sumar redondearía, se rechazan.
  for (const fraccion of [0.5, 1000.25, 2 ** 51 + 0.5]) {
    // La guarda nace bloqueada.
    assert.equal(crear({ ahora: () => fraccion }).guarda.motivoDeBloqueo(), 'controles', String(fraccion));
  }
});

// Verifica el cierre único.
test('B-04: la guarda se cierra una sola vez y no avanza después', () => {
  // Prepara una guarda abierta.
  const { guarda } = crear();
  // El primer cierre tiene efecto.
  assert.equal(guarda.cerrar(), true);
  // El segundo no.
  assert.equal(guarda.cerrar(), false);
  // Deja de estar abierta.
  assert.equal(guarda.estaAbierta(), false);
  // No permite iniciar operaciones.
  assert.equal(guarda.iniciarComparacion(), false);
});
