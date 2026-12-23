// TSK-088 (E8). Pruebas de las operaciones de confirmación del repositorio de pedidos con modelos dobles: FOR UPDATE, UPDATE condicionado,
// columnas explícitas, transacción obligatoria y clasificación de errores sin filtrar SQL. No usa Sequelize real ni base de datos.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Repositorio bajo prueba.
import { crearPedidoRepository } from '../src/repositories/pedidoRepository.js';

// Crea un modelo doble que registra cada operación y responde con lo programado.
function modelo(respuestas = {}) {
  // Operaciones observadas.
  const llamadas = [];
  // Construye el modelo.
  const doble = { llamadas };
  // Cada operación anota sus argumentos y devuelve o lanza lo programado.
  for (const operacion of ['findOne', 'findAll', 'create', 'update']) {
    // Define la operación asíncrona.
    doble[operacion] = async (...argumentos) => {
      // Anota el nombre y los argumentos.
      llamadas.push({ operacion, argumentos });
      // Toma la respuesta programada, que puede ser una función.
      const respuesta = respuestas[operacion];
      // Una función calcula la respuesta con los argumentos.
      const valor = typeof respuesta === 'function' ? respuesta(...argumentos) : respuesta;
      // Un error programado se lanza.
      if (valor instanceof Error) throw valor;
      // Entrega el valor, o una lista vacía en lecturas múltiples y null en lecturas simples.
      return valor === undefined ? (operacion === 'findAll' ? [] : operacion === 'update' ? [1] : operacion === 'create' ? {} : null) : valor;
    };
  }
  // Entrega el doble.
  return doble;
}

// Transacción doble con el catálogo LOCK de Sequelize.
const TRANSACCION = Object.freeze({ LOCK: { SHARE: 'SHARE', UPDATE: 'UPDATE' }, id: 1 });
// Operador doble «mayor o igual», como el símbolo Op.gte de Sequelize.
const GTE = Symbol('gte');
// Literal doble que conserva el texto recibido.
const literal = (texto) => ({ literal: texto });
// Error de MySQL con número y código.
const mysql = (errno, code) => Object.assign(new Error('UPDATE secreto'), { original: { errno, code, sqlMessage: 'detalle secreto' } });

// Construye el repositorio con modelos dobles personalizables.
function montar(m = {}, extra = {}) {
  // Modelos con respuestas por defecto.
  const modelos = { pedidoModel: m.pedido ?? modelo(), pedidoDetalleModel: m.detalle ?? modelo(), pagoModel: m.pago ?? modelo(), historialEstadoPedidoModel: modelo(), notificacionModel: modelo(), configuracionNegocioModel: modelo(), auditoriaModel: modelo(), usuarioModel: modelo(), rolModel: {}, productoModel: m.producto ?? modelo(), categoriaModel: m.categoria ?? modelo(), inventarioModel: m.inventario ?? modelo(), movimientoModel: m.movimiento ?? modelo(), crearLiteral: literal, operadorMayorOIgual: GTE, ...extra };
  // Entrega el repositorio.
  return crearPedidoRepository(modelos);
}

// Fila de pedido tal como la devuelve MySQL.
const FILA = { id_pedido: 5, id_usuario: 7, id_direccion: null, codigo: 'C1', estado: 'pendiente', modalidad_entrega: 'retiro', subtotal: '26.00', costo_entrega: '0.00', total: '26.00', observaciones: null, fecha_pedido: new Date('2027-01-15T19:00:00Z') };

// Caso de prueba: la configuración del negocio se lee con la transacción cuando se entrega y sin ella como en E1.
test('leerConfiguracionNegocio pasa la transacción a Sequelize cuando se entrega y conserva la lectura sin transacción de E1', async () => {
  // Fila de configuración existente.
  const configuracion = modelo({ findOne: { horarios_json: { a: 1 }, modalidades_json: { b: 2 }, metodos_pago_json: { c: 3 }, datos_bancarios_json: 'secreto' } });
  // Monta el repositorio con ese modelo.
  const repo = montar({}, { configuracionNegocioModel: configuracion });
  // Lectura con transacción, como la hace E8.
  const conTransaccion = await repo.leerConfiguracionNegocio(TRANSACCION);
  // Lectura sin transacción, como la hace E1.
  const sinTransaccion = await repo.leerConfiguracionNegocio();
  // Ambas entregan solo las tres columnas necesarias.
  assert.deepEqual([Object.keys(conTransaccion), Object.keys(sinTransaccion)], [['horarios_json', 'modalidades_json', 'metodos_pago_json'], ['horarios_json', 'modalidades_json', 'metodos_pago_json']]);
  // Sequelize recibió la transacción en la primera lectura y ninguna en la segunda.
  assert.deepEqual(configuracion.llamadas.map((l) => l.argumentos[0].transaction), [TRANSACCION, undefined]);
  // La columna sensible no se pidió en ningún caso.
  assert.equal(configuracion.llamadas.every((l) => !l.argumentos[0].attributes.includes('datos_bancarios_json')), true);
  // Un valor entregado que no sea una transacción se rechaza en lugar de leer fuera de ella.
  for (const invalida of [null, 'x', 5]) await assert.rejects(repo.leerConfiguracionNegocio(invalida), (e) => e.codigo === 'transaccion_requerida');
});

// Caso de prueba: bloquear el pedido con FOR UPDATE.
test('bloquearPedido usa FOR UPDATE dentro de la transacción y entrega ids como texto', async () => {
  // Pedido existente.
  const pedido = modelo({ findOne: FILA });
  // Monta el repositorio.
  const repo = montar({ pedido });
  // Lee y bloquea.
  const fila = await repo.bloquearPedido('5', TRANSACCION);
  // Identificadores como texto e importes de dos decimales.
  assert.deepEqual([fila.id_pedido, fila.id_usuario, fila.id_direccion, fila.total, fila.estado], ['5', '7', null, '26.00', 'pendiente']);
  // Opciones de la lectura.
  const opciones = pedido.llamadas[0].argumentos[0];
  // Bloqueo exclusivo dentro de la transacción y filtro por identificador.
  assert.deepEqual([opciones.lock, opciones.transaction, opciones.where], ['UPDATE', TRANSACCION, { id_pedido: '5' }]);
  // Sin fila devuelve null.
  assert.equal(await montar({ pedido: modelo({ findOne: null }) }).bloquearPedido('5', TRANSACCION), null);
  // Sin transacción se rechaza.
  await assert.rejects(montar().bloquearPedido('5', undefined), (e) => e.codigo === 'transaccion_requerida');
  // Identificador inválido.
  await assert.rejects(montar().bloquearPedido('abc', TRANSACCION), (e) => e.codigo === 'entrada_invalida');
  // Una transacción sin LOCK.UPDATE nunca lee sin bloqueo: falla cerrado.
  await assert.rejects(montar({ pedido }).bloquearPedido('5', { id: 2, LOCK: {} }), (e) => e.codigo === 'bloqueo_no_disponible');
});

// Caso de prueba: pago con y sin bloqueo.
test('leerPagoPedido bloquea solo cuando se pide y devuelve el monto con dos decimales', async () => {
  // Pago existente.
  const pago = modelo({ findOne: { metodo: 'efectivo', estado: 'pendiente', monto: '26' } });
  // Monta el repositorio.
  const repo = montar({ pago });
  // Lectura con bloqueo.
  assert.deepEqual(await repo.leerPagoPedido('5', TRANSACCION, true), { metodo: 'efectivo', estado: 'pendiente', monto: '26.00' });
  // Lectura sin bloqueo.
  await repo.leerPagoPedido('5', TRANSACCION);
  // La primera pidió FOR UPDATE y la segunda no.
  assert.deepEqual(pago.llamadas.map((l) => l.argumentos[0].lock), ['UPDATE', undefined]);
  // Sin fila devuelve null.
  assert.equal(await montar({ pago: modelo({ findOne: null }) }).leerPagoPedido('5', TRANSACCION), null);
  // Sin transacción se rechaza.
  await assert.rejects(repo.leerPagoPedido('5'), (e) => e.codigo === 'transaccion_requerida');
});

// Caso de prueba: líneas del pedido.
test('leerDetallesPedido lee las líneas dentro de la transacción con tipos normalizados', async () => {
  // Líneas tal como las devuelve MySQL.
  const detalle = modelo({ findAll: [{ id_producto: 1, cantidad: '2', precio_unitario: '10.5', subtotal: '21' }] });
  // Monta el repositorio.
  const repo = montar({ detalle });
  // Lee.
  assert.deepEqual(await repo.leerDetallesPedido('5', TRANSACCION), [{ id_producto: '1', cantidad: 2, precio_unitario: '10.50', subtotal: '21.00' }]);
  // Dentro de la transacción y en orden de inserción.
  assert.deepEqual([detalle.llamadas[0].argumentos[0].transaction, detalle.llamadas[0].argumentos[0].order], [TRANSACCION, [['id_detalle_pedido', 'ASC']]]);
  // Sin transacción se rechaza.
  await assert.rejects(repo.leerDetallesPedido('5'), (e) => e.codigo === 'transaccion_requerida');
});

// Caso de prueba: producto activo sin precio ni bloqueo.
test('leerProductoActivo lee producto y categoría activos dentro de la transacción, sin bloqueo y sin precio', async () => {
  // Producto y categoría activos.
  const producto = modelo({ findOne: { id_producto: 1, id_categoria: 2 } });
  // Categoría activa.
  const categoria = modelo({ findOne: { id_categoria: 2 } });
  // Monta el repositorio.
  const repo = montar({ producto, categoria });
  // Está disponible.
  assert.equal(await repo.leerProductoActivo('1', TRANSACCION), true);
  // Opciones de la lectura del producto.
  const opciones = producto.llamadas[0].argumentos[0];
  // Sin bloqueo, con transacción y filtrando activo.
  assert.deepEqual([opciones.lock, opciones.transaction, opciones.where, opciones.attributes.includes('precio')], [undefined, TRANSACCION, { id_producto: '1', activo: true }, false]);
  // Producto inexistente o inactivo.
  assert.equal(await montar({ producto: modelo({ findOne: null }) }).leerProductoActivo('1', TRANSACCION), false);
  // Categoría inactiva.
  assert.equal(await montar({ producto, categoria: modelo({ findOne: null }) }).leerProductoActivo('1', TRANSACCION), false);
  // Sin transacción se rechaza.
  await assert.rejects(repo.leerProductoActivo('1'), (e) => e.codigo === 'transaccion_requerida');
});

// Caso de prueba: inventario con FOR UPDATE.
test('bloquearInventario usa FOR UPDATE por producto y falla cerrado ante stock inconsistente', async () => {
  // Inventario con 7 unidades.
  const inventario = modelo({ findOne: { stock_actual: 7 } });
  // Monta el repositorio.
  const repo = montar({ inventario });
  // Lee y bloquea.
  assert.equal(await repo.bloquearInventario('3', TRANSACCION), 7);
  // Opciones de la lectura.
  const opciones = inventario.llamadas[0].argumentos[0];
  // Bloqueo exclusivo dentro de la transacción y solo la columna de stock.
  assert.deepEqual([opciones.lock, opciones.transaction, opciones.where, opciones.attributes], ['UPDATE', TRANSACCION, { id_producto: '3' }, ['stock_actual']]);
  // Sin fila devuelve null.
  assert.equal(await montar({ inventario: modelo({ findOne: null }) }).bloquearInventario('3', TRANSACCION), null);
  // Un stock negativo o no numérico es una lectura inconsistente.
  for (const stock_actual of [-1, 'x', 1.5]) await assert.rejects(montar({ inventario: modelo({ findOne: { stock_actual } }) }).bloquearInventario('3', TRANSACCION), (e) => e.codigo === 'fila_inconsistente');
  // Sin el modelo de inventarios la operación no está configurada.
  await assert.rejects(montar({}, { inventarioModel: undefined }).bloquearInventario('3', TRANSACCION), (e) => e.codigo === 'no_configurado');
  // Sin transacción o con identificador inválido se rechaza.
  await assert.rejects(repo.bloquearInventario('3'), (e) => e.codigo === 'transaccion_requerida');
  // Identificador inválido.
  await assert.rejects(repo.bloquearInventario('x', TRANSACCION), (e) => e.codigo === 'entrada_invalida');
});

// Caso de prueba: descuento condicionado.
test('descontarStock emite un UPDATE condicionado stock_actual >= cantidad y devuelve las filas afectadas', async () => {
  // Una fila afectada.
  const inventario = modelo({ update: [1] });
  // Monta el repositorio.
  const repo = montar({ inventario });
  // Fecha de la operación.
  const fecha = new Date('2027-01-15T20:00:00Z');
  // Descuenta tres unidades.
  assert.equal(await repo.descontarStock('3', 3, fecha, TRANSACCION), 1);
  // Valores y opciones del UPDATE.
  const [valores, opciones] = inventario.llamadas[0].argumentos;
  // El literal resta la cantidad validada y se marca la actualización.
  assert.deepEqual([valores.stock_actual, valores.updated_at], [{ literal: 'stock_actual - 3' }, fecha]);
  // La condición exige existencias suficientes dentro de la transacción.
  assert.deepEqual([opciones.where.id_producto, opciones.where.stock_actual[GTE], opciones.transaction], ['3', 3, TRANSACCION]);
  // Cero filas afectadas se informa tal cual para que el servicio decida.
  assert.equal(await montar({ inventario: modelo({ update: [0] }) }).descontarStock('3', 3, fecha, TRANSACCION), 0);
  // Cantidades inválidas, incluido texto que intentaría inyectar SQL en el literal.
  for (const cantidad of [0, -1, 1.5, '1; DROP TABLE x', NaN, null]) await assert.rejects(repo.descontarStock('3', cantidad, fecha, TRANSACCION), (e) => e.codigo === 'entrada_invalida');
  // El literal nunca se construyó con una cantidad inválida.
  assert.equal(inventario.llamadas.length, 1);
  // Sin literal u operador inyectados no se puede construir el UPDATE.
  await assert.rejects(montar({}, { crearLiteral: undefined }).descontarStock('3', 1, fecha, TRANSACCION), (e) => e.codigo === 'no_configurado');
  // Sin operador.
  await assert.rejects(montar({}, { operadorMayorOIgual: undefined }).descontarStock('3', 1, fecha, TRANSACCION), (e) => e.codigo === 'no_configurado');
  // Sin transacción se rechaza.
  await assert.rejects(repo.descontarStock('3', 1, fecha), (e) => e.codigo === 'transaccion_requerida');
});

// Caso de prueba: transición condicionada del pedido.
test('actualizarEstadoPedido cambia el estado solo si coincide el esperado y valida el ENUM', async () => {
  // Una fila afectada.
  const pedido = modelo({ update: [1] });
  // Monta el repositorio.
  const repo = montar({ pedido });
  // Fecha de la operación.
  const fecha = new Date('2027-01-15T20:00:00Z');
  // Confirma.
  assert.equal(await repo.actualizarEstadoPedido('5', 'pendiente', 'confirmado', fecha, TRANSACCION), 1);
  // Valores y opciones del UPDATE.
  const [valores, opciones] = pedido.llamadas[0].argumentos;
  // Cambia solo estado y marca de actualización, condicionado por el estado previo.
  assert.deepEqual([valores, opciones.where, opciones.transaction], [{ estado: 'confirmado', updated_at: fecha }, { id_pedido: '5', estado: 'pendiente' }, TRANSACCION]);
  // Estados fuera del ENUM.
  for (const [desde, hacia] of [['x', 'confirmado'], ['pendiente', 'y'], ['pendiente', undefined]]) await assert.rejects(repo.actualizarEstadoPedido('5', desde, hacia, fecha, TRANSACCION), (e) => e.codigo === 'entrada_invalida');
  // Sin transacción se rechaza.
  await assert.rejects(repo.actualizarEstadoPedido('5', 'pendiente', 'confirmado', fecha), (e) => e.codigo === 'transaccion_requerida');
});

// Caso de prueba: movimientos de inventario.
test('crearMovimientos inserta con columnas explícitas del SQL y exige transacción y modelo', async () => {
  // Modelo de movimientos que registra.
  const movimiento = modelo();
  // Monta el repositorio.
  const repo = montar({ movimiento });
  // Inserta dos movimientos.
  await repo.crearMovimientos([{ id_producto: '1' }, { id_producto: '2' }], TRANSACCION);
  // Se insertaron dos filas.
  assert.equal(movimiento.llamadas.length, 2);
  // Columnas explícitas, incluidas las de referencia ya existentes en el SQL, y la transacción.
  assert.deepEqual([movimiento.llamadas[0].argumentos[1].fields, movimiento.llamadas[0].argumentos[1].transaction], [['id_producto', 'id_usuario', 'tipo', 'cantidad_cambio', 'motivo', 'referencia_tipo', 'referencia_id', 'fecha', 'created_at', 'updated_at'], TRANSACCION]);
  // Sin transacción se rechaza.
  await assert.rejects(repo.crearMovimientos([{}]), (e) => e.codigo === 'transaccion_requerida');
  // Sin el modelo no está configurado.
  await assert.rejects(montar({}, { movimientoModel: undefined }).crearMovimientos([{}], TRANSACCION), (e) => e.codigo === 'no_configurado');
});

// Caso de prueba: clasificación de errores en las operaciones nuevas.
test('los errores 1213 y 1205 se clasifican y el resto se sanea sin SQL ni causa', async () => {
  // Interbloqueo al bloquear el inventario.
  await assert.rejects(montar({ inventario: modelo({ findOne: mysql(1213) }) }).bloquearInventario('3', TRANSACCION), (e) => e.codigo === 'interbloqueo');
  // Espera agotada al bloquear el pedido.
  await assert.rejects(montar({ pedido: modelo({ findOne: mysql(1205) }) }).bloquearPedido('5', TRANSACCION), (e) => e.codigo === 'espera_bloqueo');
  // Interbloqueo al descontar.
  await assert.rejects(montar({ inventario: modelo({ update: mysql(undefined, 'ER_LOCK_DEADLOCK') }) }).descontarStock('3', 1, new Date(), TRANSACCION), (e) => e.codigo === 'interbloqueo');
  // El CHECK de stock negativo se informa como fallo de escritura, sin SQL ni causa.
  await assert.rejects(montar({ inventario: modelo({ update: mysql(3819, 'ER_CHECK_CONSTRAINT_VIOLATED') }) }).descontarStock('3', 1, new Date(), TRANSACCION), (e) => e.codigo === 'escritura_fallida' && !e.message.includes('secreto') && e.cause === undefined);
  // Un fallo de lectura se sanea.
  await assert.rejects(montar({ pago: modelo({ findOne: mysql(2006) }) }).leerPagoPedido('5', TRANSACCION), (e) => e.codigo === 'lectura_fallida' && !e.message.includes('secreto'));
});

test('leerStockProducto lee el stock sin bloqueo dentro de la transacción y falla cerrado ante stock inconsistente o identificador inválido', async () => {
  const inventario = modelo({ findOne: { stock_actual: 4 } });
  const repo = montar({ inventario });
  assert.equal(await repo.leerStockProducto('3', TRANSACCION), 4);
  const opciones = inventario.llamadas[0].argumentos[0];
  assert.deepEqual([opciones.lock, opciones.transaction, opciones.where, opciones.attributes], [undefined, TRANSACCION, { id_producto: '3' }, ['stock_actual']]);
  assert.equal(await montar({ inventario: modelo({ findOne: null }) }).leerStockProducto('3', TRANSACCION), null);
  await assert.rejects(montar({ inventario: modelo({ findOne: { stock_actual: -1 } }) }).leerStockProducto('3', TRANSACCION), { codigo: 'fila_inconsistente' });
  await assert.rejects(repo.leerStockProducto('03', TRANSACCION), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.leerStockProducto('3', undefined), { codigo: 'transaccion_requerida' });
});
