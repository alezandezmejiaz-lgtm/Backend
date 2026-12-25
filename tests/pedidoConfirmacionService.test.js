// TSK-088 (E8). Pruebas del servicio de confirmación de pedidos con dobles de repositorio, transacción, reloj, edad y push. Sin base de datos.
// Cubre contrato 4.1.3 Rev. 4 §1.8, §2.5, §3.3, §3.4, §4.3 y §4.7. Datos ficticios; el reloj marca el viernes 15:00 locales (horario oficial abierto).

// Aserciones estrictas de Node, que comparan sin conversiones implícitas.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Servicio bajo prueba.
import { crearConfirmacionPedidoService } from '../src/services/pedidoConfirmacionService.js';
// Error esperado del servicio.
import { ErrorPedido } from '../src/services/pedidoService.js';
// Validador estructural de E8.
import { validarConfirmacion } from '../src/validators/pedidoConfirmacionValidator.js';
// Dobles del registro de pedidos reutilizados: reloj, configuración y errores de repositorio.
import { INICIO, configuracionAbierta, crearReloj, errorMysql, errorRepo } from './dobles/pedidoDobles.js';
// Dobles propios de la confirmación.
import { crearAlmacenConfirmacion, lineasBase, pagoBase, pedidoBase } from './dobles/confirmacionDobles.js';

// Verificador de edad que confirma la mayoría de edad, con un nombre de método ficticio.
const edadVerificada = async () => ({ resultado: 'verificada', metodo: 'doble_prueba' });
// Identificador del administrador de la sesión de prueba.
const ADMIN = '1';

// Monta el servicio real conectado a dobles y devuelve lo observable.
function montar({ almacen = crearAlmacenConfirmacion(), reloj = crearReloj(), verificarEdad = edadVerificada, sinVerificador = false, sinPush = false, pushFalla = null, maximoIntentos, alEsperar = () => {} } = {}) {
  // Bitácora de avisos push recibidos.
  const pushes = [];
  // Esperas pedidas entre reintentos, en milisegundos.
  const esperas = [];
  // Servicio con todas las dependencias inyectadas.
  const servicio = crearConfirmacionPedidoService({
    // Repositorio doble.
    repositorio: almacen.repositorio,
    // Transacción doble que confirma o descarta.
    enTransaccion: almacen.enTransaccion,
    // Reloj doble.
    ahoraSegundos: reloj.leer,
    // Verificador de edad: ausente para comprobar el bloqueo.
    verificarEdad: sinVerificador ? undefined : verificarEdad,
    // Puerto de push que anota el evento en la misma bitácora que la transacción.
    notificarPush: sinPush ? undefined : async (datos) => { almacen.eventos.push('push'); pushes.push(datos); if (pushFalla !== null) throw pushFalla; },
    // Máximo de intentos de la prueba; undefined usa el provisional.
    maximoIntentos,
    // Espera inmediata que anota el tiempo pedido.
    esperar: async (milisegundos) => { esperas.push(milisegundos); alEsperar(); },
    // Aleatorio fijo para que la espera sea determinista.
    aleatorio: () => 0
  });
  // Entrega el servicio y lo observable.
  return { servicio, almacen, reloj, pushes, esperas };
}

// Ejecuta una solicitud y devuelve el error esperado para inspeccionarlo.
async function rechazo(promesa) {
  // Espera el rechazo y conserva el error.
  try {
    // Si no rechaza, la prueba falla.
    await promesa;
  } catch (error) {
    // Entrega el error recibido.
    return error;
  }
  // Señala que no hubo rechazo.
  return assert.fail('Se esperaba un rechazo.');
}

// Comprueba estado, código y que sea un ErrorPedido.
function esperarError(error, estado, codigo) {
  // Debe ser el error esperado del servicio.
  assert.ok(error instanceof ErrorPedido, `Error inesperado: ${error?.name}`);
  // Estado HTTP.
  assert.equal(error.estado, estado);
  // Código fijo.
  assert.equal(error.codigo, codigo);
}

// Comprueba que la confirmación no dejó ningún efecto: pedido pendiente, stock original y ninguna fila nueva.
function sinEfectos(almacen, stockOriginal = [['1', 10], ['2', 3]]) {
  // Estado confirmado actual.
  const bd = almacen.estado();
  // El pedido sigue en su estado original.
  assert.equal(bd.pedido.estado, 'pendiente');
  // El stock no cambió.
  assert.deepEqual([...bd.inventarios.entries()], stockOriginal);
  // Ninguna tabla de escritura tiene filas.
  assert.deepEqual([bd.movimientos.length, bd.historial.length, bd.auditorias.length, bd.notificaciones.length], [0, 0, 0, 0]);
}

// Caso de prueba: confirmación feliz con descuento único, movimientos, historial, auditoría y notificación en la misma transacción.
test('confirmación feliz: descuenta una vez, registra movimientos, historial, auditoría y notificación en una sola transacción', async () => {
  // Monta el servicio con reloj que avanza un segundo por lectura.
  const { servicio, almacen, pushes } = montar({ reloj: crearReloj(INICIO, 1) });
  // Confirma el pedido 5 como administrador 1.
  const resultado = await servicio.confirmar('5', undefined, ADMIN);
  // Es una confirmación nueva.
  assert.equal(resultado.idempotente, false);
  // El pedido responde confirmado con importes y líneas del pedido.
  assert.deepEqual([resultado.pedido.id_pedido, resultado.pedido.estado, resultado.pedido.total, resultado.pedido.detalles.length], ['5', 'confirmado', '26.00', 2]);
  // El pago no se confirma aquí: sigue siendo efectivo pendiente.
  assert.deepEqual(resultado.pedido.pago, { metodo: 'efectivo', estado: 'pendiente', monto: '26.00' });
  // Estado confirmado de la base doble.
  const bd = almacen.estado();
  // El pedido quedó confirmado.
  assert.equal(bd.pedido.estado, 'confirmado');
  // El pago persistido no cambió.
  assert.deepEqual(bd.pago, pagoBase());
  // El stock se descontó exactamente una vez por producto: 10-2 y 3-1.
  assert.deepEqual([...bd.inventarios.entries()], [['1', 8], ['2', 2]]);
  // Un movimiento de venta negativo por producto, referido al pedido y al administrador.
  assert.deepEqual(bd.movimientos.map((m) => [m.id_producto, m.id_usuario, m.tipo, m.cantidad_cambio, m.motivo, m.referencia_tipo, m.referencia_id]), [['1', ADMIN, 'venta', -2, 'confirmacion_pedido', 'pedido', '5'], ['2', ADMIN, 'venta', -1, 'confirmacion_pedido', 'pedido', '5']]);
  // El historial registra pendiente → confirmado con el administrador como actor.
  assert.deepEqual(bd.historial.map((h) => [h.id_pedido, h.id_usuario, h.estado_anterior, h.estado_nuevo]), [['5', ADMIN, 'pendiente', 'confirmado']]);
  // La auditoría registra la confirmación solo con estados e identificadores.
  assert.deepEqual([bd.auditorias[0].accion, bd.auditorias[0].entidad, bd.auditorias[0].id_registro, bd.auditorias[0].detalle], ['confirmar_pedido', 'pedidos', '5', { estado_anterior: 'pendiente', estado_nuevo: 'confirmado', productos: [{ id_producto: '1', cantidad: 2 }, { id_producto: '2', cantidad: 1 }] }]);
  // La notificación es del titular, sin datos personales.
  assert.deepEqual(bd.notificaciones.map((n) => [n.id_usuario, n.titulo, n.mensaje, n.tipo, n.leida]), [['7', 'Pedido confirmado', 'Pedido confirmado PED-CODIGO-FICTICIO', 'pedido_confirmado', false]]);
  // La fecha de la operación es T0, la lectura única del reloj.
  assert.equal(bd.historial[0].fecha_cambio.getTime(), INICIO * 1000);
  // Todas las operaciones de un intento usaron la misma transacción.
  assert.equal(new Set(almacen.escrituras.map((e) => e.transaccion)).size, 1);
  // La configuración del negocio se leyó con esa misma transacción y no con otra conexión.
  assert.equal(almacen.llamadas.leerConfiguracionNegocio[0][0], almacen.llamadas.bloquearPedido[0][1]);
  // La lectura de la configuración quedó registrada entre las operaciones de la transacción.
  assert.equal(almacen.escrituras.some((e) => e.operacion === 'leerConfiguracionNegocio'), true);
  // Cede un turno para que se complete el aviso push.
  await new Promise((resolver) => setImmediate(resolver));
  // El push llegó con el tipo, el código y el titular.
  assert.deepEqual(pushes, [{ tipo: 'pedido_confirmado', codigo: 'PED-CODIGO-FICTICIO', destinatarios: ['7'] }]);
});

// Caso de prueba: repetición idempotente sin segundo descuento ni nuevas filas.
test('repetición idempotente: 200 sin segundo descuento, movimiento, historial, auditoría, notificación ni push', async () => {
  // Monta el servicio.
  const { servicio, almacen, pushes } = montar();
  // Primera confirmación.
  const primera = await servicio.confirmar('5', {}, ADMIN);
  // Repetición por otro administrador.
  const segunda = await servicio.confirmar('5', {}, '2');
  // Responde idempotente con el mismo pedido ya confirmado.
  assert.deepEqual([primera.idempotente, segunda.idempotente, segunda.pedido.id_pedido, segunda.pedido.estado], [false, true, '5', 'confirmado']);
  // Estado confirmado de la base doble.
  const bd = almacen.estado();
  // El stock se descontó solo una vez.
  assert.deepEqual([...bd.inventarios.entries()], [['1', 8], ['2', 2]]);
  // Solo existen las filas de la primera confirmación.
  assert.deepEqual([bd.movimientos.length, bd.historial.length, bd.auditorias.length, bd.notificaciones.length], [2, 1, 1, 1]);
  // La repetición no descontó stock ni bloqueó inventarios: solo hubo dos bloqueos, los de la primera confirmación.
  assert.equal(almacen.ordenBloqueos.length, 2);
  // Hubo dos transacciones y ambas confirmaron.
  assert.deepEqual(almacen.eventos.filter((e) => e !== 'push'), ['begin', 'commit', 'begin', 'commit']);
  // Cede un turno para el aviso de la primera confirmación.
  await new Promise((resolver) => setImmediate(resolver));
  // La repetición no envió otro push.
  assert.equal(pushes.length, 1);
});

// Caso de prueba: pedido inexistente responde 404 sin escrituras.
test('pedido inexistente: 404 no_encontrado y sin efectos', async () => {
  // Pedido distinto del almacenado.
  const { servicio, almacen } = montar();
  // Confirma un pedido que no existe.
  esperarError(await rechazo(servicio.confirmar('999', undefined, ADMIN)), 404, 'no_encontrado');
  // No hay efectos.
  sinEfectos(almacen);
  // La transacción se abrió y se descartó.
  assert.deepEqual(almacen.eventos, ['begin', 'rollback']);
});

// Caso de prueba: estados no confirmables responden 409 transicion_no_permitida.
test('estado distinto de pendiente y confirmado: 409 transicion_no_permitida sin efectos', async () => {
  // Estados terminales o intermedios.
  for (const estado of ['cancelado', 'entregado', 'en_preparacion', 'preparado']) {
    // Monta el servicio con el pedido en ese estado.
    const { servicio, almacen } = montar({ almacen: crearAlmacenConfirmacion({ pedido: { ...pedidoBase(), estado } }) });
    // Se rechaza con el error de contrato.
    esperarError(await rechazo(servicio.confirmar('5', undefined, ADMIN)), 409, 'transicion_no_permitida');
    // No se tocó el stock ni se escribió nada.
    assert.deepEqual([...almacen.estado().inventarios.entries()], [['1', 10], ['2', 3]]);
    // Sin filas nuevas.
    assert.deepEqual([almacen.estado().movimientos.length, almacen.estado().historial.length], [0, 0]);
  }
});

// Caso de prueba: stock insuficiente rechaza sin escribir y sin stock negativo.
test('stock insuficiente: 409 stock_insuficiente sin descontar nada ni dejar stock negativo', async () => {
  // El producto 2 no tiene existencias suficientes, aunque el 1 sí.
  const { servicio, almacen } = montar({ almacen: crearAlmacenConfirmacion({ inventarios: new Map([['1', 10], ['2', 0]]) }) });
  // Se rechaza con el error de contrato.
  esperarError(await rechazo(servicio.confirmar('5', undefined, ADMIN)), 409, 'stock_insuficiente');
  // No se llamó a ninguna escritura de stock: la comprobación previa evita escribir.
  assert.equal(almacen.llamadas.descontarStock, undefined);
  // Nada quedó confirmado y el stock del producto 1 sigue intacto.
  sinEfectos(almacen, [['1', 10], ['2', 0]]);
  // Ningún stock es negativo.
  assert.equal([...almacen.estado().inventarios.values()].every((valor) => valor >= 0), true);
  // La transacción se descartó.
  assert.deepEqual(almacen.eventos, ['begin', 'rollback']);
  // Un solo producto con existencias exactamente iguales a lo pedido sí se confirma y queda en cero.
  const exacto = montar({ almacen: crearAlmacenConfirmacion({ inventarios: new Map([['1', 2], ['2', 1]]) }) });
  // Confirma.
  assert.equal((await exacto.servicio.confirmar('5', undefined, ADMIN)).idempotente, false);
  // El stock queda en cero y nunca negativo.
  assert.deepEqual([...exacto.almacen.estado().inventarios.entries()], [['1', 0], ['2', 0]]);
});

// Caso de prueba: el UPDATE condicionado que no afecta una fila revierte todo, incluido el primer descuento.
test('UPDATE condicionado sin una fila afectada: 409 stock_insuficiente y rollback total del descuento previo', async () => {
  // El segundo descuento afecta cero filas aunque la lectura previa indicó existencias.
  const { servicio, almacen } = montar({ almacen: crearAlmacenConfirmacion({ resultados: { descontarStock: [1, 0] } }) });
  // Se rechaza con el error de contrato.
  esperarError(await rechazo(servicio.confirmar('5', undefined, ADMIN)), 409, 'stock_insuficiente');
  // Hubo dos intentos de descuento.
  assert.equal(almacen.llamadas.descontarStock.length, 2);
  // La transacción se descartó y no quedó nada.
  assert.deepEqual(almacen.eventos, ['begin', 'rollback']);
  // Nada quedó confirmado.
  sinEfectos(almacen);
  // Un resultado de dos filas afectadas tampoco se acepta: debe ser exactamente una.
  const dos = montar({ almacen: crearAlmacenConfirmacion({ resultados: { descontarStock: [2] } }) });
  // Se rechaza.
  esperarError(await rechazo(dos.servicio.confirmar('5', undefined, ADMIN)), 409, 'stock_insuficiente');
});

// Caso de prueba: estado cambiado por otro actor.
test('UPDATE del pedido sin una fila afectada: 409 estado_cambiado y rollback total', async () => {
  // El UPDATE condicionado del pedido no afecta ninguna fila.
  const { servicio, almacen } = montar({ almacen: crearAlmacenConfirmacion({ resultados: { actualizarEstadoPedido: [0] } }) });
  // Se rechaza con el error de contrato.
  esperarError(await rechazo(servicio.confirmar('5', undefined, ADMIN)), 409, 'estado_cambiado');
  // Se revirtió el descuento ya hecho.
  sinEfectos(almacen);
});

// Caso de prueba: varias líneas se agrupan por producto y se bloquean en orden ascendente numérico.
test('varias líneas: se agrupan por producto y se bloquean y descuentan en orden ascendente numérico', async () => {
  // Productos 10, 2 y 9, más una línea repetida del 2.
  const lineas = [{ id_producto: '10', cantidad: 1, precio_unitario: '1.00', subtotal: '1.00' }, { id_producto: '2', cantidad: 2, precio_unitario: '1.00', subtotal: '2.00' }, { id_producto: '9', cantidad: 1, precio_unitario: '1.00', subtotal: '1.00' }, { id_producto: '2', cantidad: 3, precio_unitario: '1.00', subtotal: '3.00' }];
  // Almacén con existencias para los tres productos.
  const almacen = crearAlmacenConfirmacion({ lineas, inventarios: new Map([['10', 5], ['2', 9], ['9', 4]]), productosActivos: new Set(['10', '2', '9']) });
  // Monta el servicio.
  const { servicio } = montar({ almacen });
  // Confirma.
  await servicio.confirmar('5', undefined, ADMIN);
  // El orden de bloqueo es numérico y no alfabético.
  assert.deepEqual(almacen.ordenBloqueos, ['2', '9', '10']);
  // El orden de descuento es el mismo.
  assert.deepEqual(almacen.ordenDescuentos, ['2', '9', '10']);
  // Un movimiento por producto con la cantidad sumada de las líneas repetidas.
  assert.deepEqual(almacen.estado().movimientos.map((m) => [m.id_producto, m.cantidad_cambio]), [['2', -5], ['9', -1], ['10', -1]]);
  // El stock quedó descontado por la suma.
  assert.deepEqual([...almacen.estado().inventarios.entries()], [['10', 4], ['2', 4], ['9', 3]]);
  // Cada bloqueo recibió la transacción abierta como segundo argumento.
  assert.equal(almacen.llamadas.bloquearInventario.every(([, t]) => typeof t === 'object' && t !== null), true);
});

// Caso de prueba: rollback ante fallo de cualquier operación de escritura.
test('rollback: el fallo de cualquier lectura o escritura revierte descuento, movimientos, historial, auditoría y notificación', async () => {
  // Operaciones que se ejecutan dentro de la transacción.
  const operaciones = ['bloquearPedido', 'leerPagoPedido', 'leerDetallesPedido', 'leerProductoActivo', 'bloquearInventario', 'descontarStock', 'actualizarEstadoPedido', 'crearMovimientos', 'crearHistorial', 'crearAuditoria', 'crearNotificaciones'];
  // Recorre cada operación.
  for (const operacion of operaciones) {
    // Programa un fallo en la primera llamada.
    const { servicio, almacen, pushes } = montar({ almacen: crearAlmacenConfirmacion({ fallos: { [operacion]: [errorRepo('escritura_fallida')] } }) });
    // La confirmación responde 503 sin detalles.
    esperarError(await rechazo(servicio.confirmar('5', undefined, ADMIN)), 503, 'no_disponible');
    // Nada quedó confirmado.
    sinEfectos(almacen);
    // La transacción se descartó.
    assert.deepEqual(almacen.eventos, ['begin', 'rollback']);
    // Cede un turno para comprobar que no hubo push.
    await new Promise((resolver) => setImmediate(resolver));
    // Sin avisos.
    assert.equal(pushes.length, 0);
  }
  // El segundo descuento falla tras haberse aplicado el primero: se revierte también el primero.
  const segundo = montar({ almacen: crearAlmacenConfirmacion({ fallos: { descontarStock: [null, errorRepo('escritura_fallida')] } }) });
  // Responde 503.
  esperarError(await rechazo(segundo.servicio.confirmar('5', undefined, ADMIN)), 503, 'no_disponible');
  // El stock del producto 1 volvió a su valor original.
  sinEfectos(segundo.almacen);
  // Un error inesperado que no es del repositorio también revierte y no filtra su mensaje.
  const crudo = montar({ almacen: crearAlmacenConfirmacion({ fallos: { crearMovimientos: [new Error('INSERT secreto')] } }) });
  // Captura el error.
  const error = await rechazo(crudo.servicio.confirmar('5', undefined, ADMIN));
  // Código fijo.
  esperarError(error, 503, 'no_disponible');
  // El mensaje del fallo no se propaga.
  assert.equal(String(error.message).includes('secreto'), false);
  // Nada quedó confirmado.
  sinEfectos(crudo.almacen);
});

// Caso de prueba: un fallo al cerrar la transacción revierte todo.
test('un fallo al cerrar la transacción (COMMIT) revierte todo y responde 503', async () => {
  // El cierre falla con un error ajeno a bloqueos.
  const { servicio, almacen, pushes } = montar({ almacen: crearAlmacenConfirmacion({ fallosCierre: [new Error('commit-roto')] }) });
  // Responde 503.
  esperarError(await rechazo(servicio.confirmar('5', undefined, ADMIN)), 503, 'no_disponible');
  // Nada quedó confirmado.
  sinEfectos(almacen);
  // Cede un turno.
  await new Promise((resolver) => setImmediate(resolver));
  // Sin push.
  assert.equal(pushes.length, 0);
});

// Caso de prueba: reintentos ante 1213 y 1205 con T0 reutilizado.
test('interbloqueo 1213 y espera 1205: se reintenta la transacción completa con el mismo T0 y retroceso', async () => {
  // Fallan los dos primeros intentos, el segundo con una espera y el tercero funciona.
  const almacen = crearAlmacenConfirmacion({ fallos: { crearHistorial: [errorRepo('interbloqueo'), errorRepo('espera_bloqueo'), null] } });
  // Reloj que cambia en cada lectura: si T0 se releyera, las fechas serían distintas.
  const { servicio, esperas, reloj } = montar({ almacen, reloj: crearReloj(INICIO, 1) });
  // Confirma.
  const resultado = await servicio.confirmar('5', undefined, ADMIN);
  // Termina con una confirmación correcta.
  assert.equal(resultado.idempotente, false);
  // Hubo tres intentos: dos descartados y uno confirmado.
  assert.deepEqual(almacen.eventos.filter((e) => e !== 'push'), ['begin', 'rollback', 'begin', 'rollback', 'begin', 'commit']);
  // Las esperas son 50 ms por intento más la variación (cero en la prueba).
  assert.deepEqual(esperas, [50, 100]);
  // El reloj solo se leyó una vez: el T0 único.
  assert.equal(reloj.lecturas, 1);
  // El stock se descontó una sola vez a pesar de los reintentos.
  assert.deepEqual([...almacen.estado().inventarios.entries()], [['1', 8], ['2', 2]]);
  // Solo el intento confirmado dejó filas.
  assert.deepEqual([almacen.estado().movimientos.length, almacen.estado().historial.length, almacen.estado().auditorias.length], [2, 1, 1]);
});

// Caso de prueba: errores crudos de MySQL al cerrar también se reintentan.
test('errores crudos de MySQL 1213 y 1205 al cerrar también se reintentan', async () => {
  // El cierre falla con un interbloqueo y luego con una espera agotada.
  const almacen = crearAlmacenConfirmacion({ fallosCierre: [errorMysql(1213), errorMysql(1205), null] });
  // Monta el servicio.
  const { servicio, esperas } = montar({ almacen });
  // Confirma.
  assert.equal((await servicio.confirmar('5', undefined, ADMIN)).idempotente, false);
  // Hubo dos esperas.
  assert.equal(esperas.length, 2);
  // El stock se descontó una sola vez.
  assert.deepEqual([...almacen.estado().inventarios.entries()], [['1', 8], ['2', 2]]);
});

// Caso de prueba: reintentos agotados.
test('agotados los reintentos: 503 conflicto_concurrencia con espera sugerida y sin efectos parciales', async () => {
  // Fallan los tres intentos permitidos.
  const almacen = crearAlmacenConfirmacion({ fallos: { crearMovimientos: [errorRepo('interbloqueo'), errorRepo('interbloqueo'), errorRepo('espera_bloqueo')] } });
  // Monta el servicio con el máximo provisional de 3.
  const { servicio, esperas } = montar({ almacen });
  // Confirma.
  const error = await rechazo(servicio.confirmar('5', undefined, ADMIN));
  // Responde 503 con el código del contrato.
  esperarError(error, 503, 'conflicto_concurrencia');
  // Sugiere esperar un segundo.
  assert.equal(error.retryAfter, 1);
  // Hubo exactamente tres intentos y dos esperas.
  assert.deepEqual([almacen.eventos.filter((e) => e === 'begin').length, esperas.length], [3, 2]);
  // No quedó nada.
  sinEfectos(almacen);
  // Con máximo 1 no se reintenta ni se espera.
  const unico = montar({ almacen: crearAlmacenConfirmacion({ fallos: { crearMovimientos: [errorRepo('interbloqueo')] } }), maximoIntentos: 1 });
  // Responde 503 de concurrencia.
  esperarError(await rechazo(unico.servicio.confirmar('5', undefined, ADMIN)), 503, 'conflicto_concurrencia');
  // Un intento y ninguna espera.
  assert.deepEqual([unico.almacen.eventos.filter((e) => e === 'begin').length, unico.esperas.length], [1, 0]);
});

// Caso de prueba: el push solo ocurre tras el COMMIT y su fallo no tiene efecto.
test('el push se invoca solo después del COMMIT y su fallo no revierte ni cambia la respuesta', async () => {
  // Monta el servicio con un push que rechaza.
  const { servicio, almacen } = montar({ pushFalla: new Error('proveedor-caido') });
  // Confirma.
  const resultado = await servicio.confirmar('5', undefined, ADMIN);
  // Cede un turno para el aviso.
  await new Promise((resolver) => setImmediate(resolver));
  // La respuesta es una confirmación nueva a pesar del fallo.
  assert.equal(resultado.idempotente, false);
  // El pedido sigue confirmado.
  assert.equal(almacen.estado().pedido.estado, 'confirmado');
  // El push ocurrió después del commit y no dentro de la transacción.
  assert.deepEqual(almacen.eventos, ['begin', 'commit', 'push']);
  // Sin puerto de push también funciona y la bandeja persistida existe.
  const sin = montar({ sinPush: true });
  // Confirma.
  assert.equal((await sin.servicio.confirmar('5', undefined, ADMIN)).idempotente, false);
  // La notificación persistida existe aunque no haya push.
  assert.equal(sin.almacen.estado().notificaciones.length, 1);
});

// Caso de prueba: horario con cierre por defecto.
test('horario: configuración ausente o inválida responde 409 horario_no_configurado y fuera de horario 409 fuera_de_horario', async () => {
  // Configuraciones defectuosas.
  const casos = [null, configuracionAbierta({ horarios_json: '{no-json' }), configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 7, abre: '14:00', cierra: '24:00' }] } }), configuracionAbierta({ modalidades_json: { retiro: 'si', domicilio: false } })];
  // Recorre cada caso.
  for (const configuracion of casos) {
    // Monta el servicio con esa configuración.
    const { servicio, almacen } = montar({ almacen: crearAlmacenConfirmacion({ configuracion }) });
    // La confirmación se rechaza y nunca se asume abierto.
    esperarError(await rechazo(servicio.confirmar('5', undefined, ADMIN)), 409, 'horario_no_configurado');
    // No hubo efectos.
    sinEfectos(almacen);
  }
  // Domingo a las 15:00 locales (20:00 UTC): con el horario oficial (lunes a sábado, 00:00-24:00, domingo cerrado) está cerrado y se rechaza.
  const domingoAbierto = montar({ reloj: crearReloj(Date.UTC(2027, 0, 17, 20, 0, 0) / 1000) });
  // Se rechaza por estar fuera de horario.
  esperarError(await rechazo(domingoAbierto.servicio.confirmar('5', undefined, ADMIN)), 409, 'fuera_de_horario');
  const sabadoAbierto = montar({ reloj: crearReloj(Date.UTC(2027, 0, 16, 20, 0, 0) / 1000) });
  assert.equal((await sabadoAbierto.servicio.confirmar('5', undefined, ADMIN)).idempotente, false);
  // Configuración que estrecha el horario al lunes de 08:00 a 20:00: el domingo queda cerrado.
  const soloLunes = configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 1, abre: '14:00', cierra: '20:00' }] } });
  // Domingo a las 15:00 locales con esa configuración.
  const domingo = montar({ almacen: crearAlmacenConfirmacion({ configuracion: soloLunes }), reloj: crearReloj(Date.UTC(2027, 0, 17, 20, 0, 0) / 1000) });
  // Se rechaza.
  esperarError(await rechazo(domingo.servicio.confirmar('5', undefined, ADMIN)), 409, 'fuera_de_horario');
  // Configuración que estrecha el viernes a partir de las 14:00.
  const desdeLas14 = configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 5, abre: '14:00', cierra: '24:00' }] } });
  // Viernes a las 13:59:59 locales (18:59:59 UTC): aún cerrado por la configuración estrecha.
  const temprano = montar({ almacen: crearAlmacenConfirmacion({ configuracion: desdeLas14 }), reloj: crearReloj(Date.UTC(2027, 0, 15, 18, 59, 59) / 1000) });
  // Se rechaza.
  esperarError(await rechazo(temprano.servicio.confirmar('5', undefined, ADMIN)), 409, 'fuera_de_horario');
  // Una lectura fallida de la configuración responde 503 y nunca se interpreta como negocio abierto.
  const rota = montar({ almacen: crearAlmacenConfirmacion({ configuracion: () => { throw new Error('SELECT secreto'); } }) });
  // Responde 503.
  esperarError(await rechazo(rota.servicio.confirmar('5', undefined, ADMIN)), 503, 'no_disponible');
});

// Caso de prueba: T0 se fija tras el bloqueo del pedido.
test('T0 se fija tras bloquear el pedido: una espera de bloqueo que cruza el cierre del horario se rechaza', async () => {
  // Reloj que la prueba adelanta manualmente.
  const reloj = crearReloj();
  // Viernes abierto de 14:00 a 15:10 locales; al empezar son las 15:00.
  const configuracion = configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 5, abre: '14:00', cierra: '15:10' }] } });
  // Mientras se espera el bloqueo del pedido pasan once minutos.
  const almacen = crearAlmacenConfirmacion({ configuracion, ganchos: { bloquearPedido: () => { reloj.ahora = INICIO + 660; } } });
  // Monta el servicio.
  const { servicio } = montar({ almacen, reloj });
  // La evaluación posterior al bloqueo usa T0 = 15:11 y rechaza.
  esperarError(await rechazo(servicio.confirmar('5', undefined, ADMIN)), 409, 'fuera_de_horario');
  // Nada quedó confirmado.
  sinEfectos(almacen);
});

// Caso de prueba: productos, inventario, pago y edad.
test('guardas: producto inactivo, inventario inexistente, pago no compatible y edad no verificada rechazan sin efectos', async () => {
  // Producto inactivo.
  const inactivo = montar({ almacen: crearAlmacenConfirmacion({ productosActivos: new Set(['1']) }) });
  // Se rechaza.
  esperarError(await rechazo(inactivo.servicio.confirmar('5', undefined, ADMIN)), 409, 'producto_no_disponible');
  // Sin efectos.
  sinEfectos(inactivo.almacen);
  // Inventario inexistente para el producto 2.
  const sinInventario = montar({ almacen: crearAlmacenConfirmacion({ inventarios: new Map([['1', 10]]) }) });
  // Se rechaza.
  esperarError(await rechazo(sinInventario.servicio.confirmar('5', undefined, ADMIN)), 409, 'producto_no_disponible');
  // Sin efectos.
  sinEfectos(sinInventario.almacen, [['1', 10]]);
  // Pagos no compatibles: efectivo en verificación o confirmado, banca móvil sin confirmar o rechazada.
  for (const pago of [{ metodo: 'efectivo', estado: 'en_verificacion', monto: '26.00' }, { metodo: 'efectivo', estado: 'confirmado', monto: '26.00' }, { metodo: 'banca_movil', estado: 'pendiente', monto: '26.00' }, { metodo: 'banca_movil', estado: 'en_verificacion', monto: '26.00' }, { metodo: 'banca_movil', estado: 'rechazado', monto: '26.00' }]) {
    // Monta el servicio con ese pago.
    const caso = montar({ almacen: crearAlmacenConfirmacion({ pago }) });
    // Se rechaza.
    esperarError(await rechazo(caso.servicio.confirmar('5', undefined, ADMIN)), 409, 'pago_no_compatible');
    // Sin efectos.
    sinEfectos(caso.almacen);
  }
  // Banca móvil con el pago confirmado sí permite confirmar.
  const banca = montar({ almacen: crearAlmacenConfirmacion({ pago: { metodo: 'banca_movil', estado: 'confirmado', monto: '26.00' } }) });
  // Confirma.
  assert.equal((await banca.servicio.confirmar('5', undefined, ADMIN)).idempotente, false);
  // El pago no se modifica.
  assert.equal(banca.almacen.estado().pago.estado, 'confirmado');
  // Respuestas del verificador que no permiten continuar.
  const bloqueos = [async () => ({ resultado: 'no_verificada' }), async () => ({ resultado: 'no_disponible' }), async () => { throw new Error('caido'); }, async () => null, async () => true];
  // Recorre cada bloqueo.
  for (const verificarEdad of bloqueos) {
    // Monta el servicio con ese verificador.
    const caso = montar({ verificarEdad });
    // Se rechaza con 422.
    esperarError(await rechazo(caso.servicio.confirmar('5', undefined, ADMIN)), 422, 'edad_no_verificada');
    // Sin efectos.
    sinEfectos(caso.almacen);
  }
});

// Caso de prueba: sin verificador de edad la confirmación real queda bloqueada.
test('sin verificador de edad en la composición toda confirmación queda bloqueada con 422 edad_no_verificada', async () => {
  // Monta el servicio sin verificador.
  const { servicio, almacen } = montar({ sinVerificador: true });
  // Cualquier solicitud válida se rechaza.
  esperarError(await rechazo(servicio.confirmar('5', undefined, ADMIN)), 422, 'edad_no_verificada');
  // No se descontó nada ni se escribió.
  sinEfectos(almacen);
});

// Caso de prueba: la edad se pregunta por el titular del pedido, no por el administrador.
test('el puerto de edad recibe al titular del pedido y el momento de confirmación', async () => {
  // Registra las consultas al verificador.
  const consultas = [];
  // Monta el servicio con un verificador que anota.
  const { servicio } = montar({ verificarEdad: async (datos) => { consultas.push(datos); return { resultado: 'verificada', metodo: 'doble_prueba' }; } });
  // Confirma.
  await servicio.confirmar('5', undefined, ADMIN);
  // La consulta lleva al titular 7 y no al administrador.
  assert.deepEqual(consultas, [{ idUsuario: '7', momento: 'confirmacion' }]);
});

// Caso de prueba: campos desconocidos e identificadores inválidos.
test('campos desconocidos o identificadores inválidos responden 400 sin consultar la base; actor inválido 401', async () => {
  // Monta el servicio.
  const { servicio, almacen } = montar();
  // Cuerpos y rutas inválidos.
  const invalidos = [['5', { id_usuario: '9' }], ['5', { estado: 'confirmado' }], ['5', { motivo: 'x' }], ['5', { confirmar: true }], ['5', []], ['5', 'texto'], ['5', null], ['abc', undefined], ['0', undefined], ['05', undefined], ['-1', undefined], ['1'.repeat(20), undefined], [5, undefined], ['', undefined]];
  // Cada uno responde 400.
  for (const [id, cuerpo] of invalidos) esperarError(await rechazo(servicio.confirmar(id, cuerpo, ADMIN)), 400, 'entrada_invalida');
  // Nunca se consultó la base ni se abrió una transacción.
  assert.deepEqual([almacen.llamadas.bloquearPedido, almacen.eventos], [undefined, []]);
  // Un identificador de administrador inválido es un fallo de integración.
  esperarError(await rechazo(servicio.confirmar('5', undefined, '01')), 401, 'sesion_no_valida');
  // El validador acepta la ausencia de cuerpo y el objeto vacío.
  assert.deepEqual([validarConfirmacion('5', undefined), validarConfirmacion('5', {}), validarConfirmacion('5', Object.create(null))], [{ idPedido: '5' }, { idPedido: '5' }, { idPedido: '5' }]);
  // Un Proxy hostil se rechaza sin lanzar.
  assert.equal(validarConfirmacion('5', new Proxy({}, { ownKeys() { throw new Error('hostil'); } })), null);
});

// Caso de prueba: reloj defectuoso.
test('un reloj defectuoso falla cerrado con 503 y nada se escribe', async () => {
  // Monta el servicio con un reloj que devuelve un valor inválido.
  const { servicio, almacen } = montar({ reloj: { leer: () => 'ahora', lecturas: 0 } });
  // Responde 503.
  esperarError(await rechazo(servicio.confirmar('5', undefined, ADMIN)), 503, 'no_disponible');
  // Nada quedó confirmado.
  sinEfectos(almacen);
});

// Caso de prueba: composición inválida.
test('composición inválida: dependencias ausentes o mal tipadas lanzan TypeError', () => {
  // Almacén para las dependencias válidas.
  const almacen = crearAlmacenConfirmacion();
  // Dependencias base.
  const base = { repositorio: almacen.repositorio, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => INICIO };
  // Sin argumentos.
  assert.throws(() => crearConfirmacionPedidoService(), TypeError);
  // Sin repositorio.
  assert.throws(() => crearConfirmacionPedidoService({ ...base, repositorio: undefined }), TypeError);
  // Repositorio incompleto.
  assert.throws(() => crearConfirmacionPedidoService({ ...base, repositorio: { bloquearPedido: () => null } }), TypeError);
  // Sin transacción.
  assert.throws(() => crearConfirmacionPedidoService({ ...base, enTransaccion: undefined }), TypeError);
  // Sin reloj.
  assert.throws(() => crearConfirmacionPedidoService({ ...base, ahoraSegundos: undefined }), TypeError);
  // Verificador de edad que no es función.
  assert.throws(() => crearConfirmacionPedidoService({ ...base, verificarEdad: 'si' }), TypeError);
  // Push que no es función.
  assert.throws(() => crearConfirmacionPedidoService({ ...base, notificarPush: 5 }), TypeError);
  // Máximos de intentos fuera de rango.
  for (const maximoIntentos of [0, 11, 1.5]) assert.throws(() => crearConfirmacionPedidoService({ ...base, maximoIntentos }), TypeError);
  // La composición mínima válida no lanza.
  assert.doesNotThrow(() => crearConfirmacionPedidoService(base));
});

// Caso de prueba: las líneas base y el pedido base son los esperados por las demás pruebas.
test('los datos ficticios de las pruebas son coherentes: el subtotal de las líneas es el total del pedido', () => {
  // Suma de las líneas en céntimos.
  const centimos = lineasBase().reduce((suma, linea) => suma + linea.cantidad * Math.round(Number(linea.precio_unitario) * 100), 0);
  // Coincide con el total del pedido.
  assert.equal(`${centimos / 100}.00`, pedidoBase().total);
});
