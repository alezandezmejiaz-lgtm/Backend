// TSK-091 (consultas). Pruebas del repositorio de solo consulta de pedidos con modelos dobles: columnas pedidas, titularidad dentro de la consulta,
// paginación y orden, búsqueda con comodines escapados, ausencia de transacción y bloqueos, y errores sin SQL. No usa Sequelize real ni base de datos.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Repositorio bajo prueba y su tope de cuentas.
import { crearPedidoConsultaRepository, MAXIMO_CUENTAS_BUSQUEDA } from '../src/repositories/pedidoConsultaRepository.js';

// Operadores dobles de Sequelize.
const LIKE = Symbol('like');
// Operador OR doble.
const OR = Symbol('or');

// Crea un modelo doble que registra cada operación y responde con lo programado.
function modelo(respuestas = {}) {
  // Operaciones observadas.
  const llamadas = [];
  // Construye el modelo.
  const doble = { llamadas };
  // Cada operación anota sus argumentos y devuelve o lanza lo programado.
  for (const operacion of ['findOne', 'findAll', 'count']) {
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
      // Entrega el valor o el vacío propio de cada operación.
      return valor === undefined ? (operacion === 'findAll' ? [] : operacion === 'count' ? 0 : null) : valor;
    };
  }
  // Entrega el doble.
  return doble;
}

// Construye el repositorio con modelos dobles personalizables.
function montar(m = {}, extra = {}) {
  // Modelos con respuestas por defecto.
  const modelos = { pedidoModel: m.pedido ?? modelo(), pedidoDetalleModel: m.detalle ?? modelo(), pagoModel: m.pago ?? modelo(), historialEstadoPedidoModel: m.historial ?? modelo(), usuarioModel: m.usuario ?? modelo(), productoModel: m.producto ?? modelo(), operadores: { like: LIKE, or: OR }, ...extra };
  // Entrega el repositorio.
  return crearPedidoConsultaRepository(modelos);
}

// Fila de pedido tal como la devuelve MySQL.
const fila = (id, extra = {}) => ({ id_pedido: id, id_usuario: 7, codigo: `C${id}`, estado: 'pendiente', modalidad_entrega: 'retiro', subtotal: '26', costo_entrega: '0.00', total: '26.00', observaciones: null, fecha_pedido: new Date('2027-01-01T12:00:00Z'), ...extra });
// Error de MySQL con SQL en el mensaje.
const mysql = () => Object.assign(new Error('SELECT secreto FROM pedidos'), { original: { errno: 2006, sqlMessage: 'detalle secreto' } });

// Caso de prueba: lista del titular con titularidad, orden y paginación.
test('listarPedidos filtra por titular y estado, ordena fecha DESC e id DESC y calcula limit y offset', async () => {
  // Pedido con 45 coincidencias y una página de dos filas.
  const pedido = modelo({ count: 45, findAll: [fila(30), fila(29)] });
  // Monta el repositorio.
  const repo = montar({ pedido });
  // Lista la página 3 de 20.
  const r = await repo.listarPedidos({ idUsuario: '7', estado: 'pendiente', pagina: 3, limite: 20 });
  // Total y filas convertidas con identificadores como texto e importes de dos decimales.
  assert.deepEqual([r.total, r.filas.map((f) => [f.id_pedido, f.id_usuario, f.subtotal])], [45, [['30', '7', '26.00'], ['29', '7', '26.00']]]);
  // Opciones de la lectura de filas.
  const opciones = pedido.llamadas.find((l) => l.operacion === 'findAll').argumentos[0];
  // Filtro por titular y estado, orden fijo, límite y desplazamiento de la tercera página.
  assert.deepEqual([opciones.where, opciones.order, opciones.limit, opciones.offset], [{ id_usuario: '7', estado: 'pendiente' }, [['fecha_pedido', 'DESC'], ['id_pedido', 'DESC']], 20, 40]);
  // El conteo usa exactamente las mismas condiciones.
  assert.deepEqual(pedido.llamadas.find((l) => l.operacion === 'count').argumentos[0].where, { id_usuario: '7', estado: 'pendiente' });
  // Es una lectura simple: sin transacción ni bloqueo.
  assert.deepEqual([opciones.transaction, opciones.lock, opciones.raw, opciones.logging], [undefined, undefined, true, false]);
  // No se piden columnas sensibles ni el precio vivo.
  assert.equal(opciones.attributes.some((c) => /password|correo|referencia|datos_bancarios|precio$/.test(c)), false);
});

// Caso de prueba: sin coincidencias no se piden filas.
test('listarPedidos sin coincidencias devuelve total 0 y no lee filas; sin filtros no añade condiciones', async () => {
  // Conteo cero.
  const pedido = modelo({ count: 0 });
  // Monta el repositorio.
  const repo = montar({ pedido });
  // Lista sin filtros.
  assert.deepEqual(await repo.listarPedidos({ pagina: 1, limite: 20 }), { total: 0, filas: [] });
  // Solo se contó: no hubo lectura de filas.
  assert.deepEqual(pedido.llamadas.map((l) => l.operacion), ['count']);
  // Sin filtros la condición queda vacía (el Administrador ve todos).
  assert.deepEqual(pedido.llamadas[0].argumentos[0].where, {});
});

// Caso de prueba: búsqueda con comodines escapados y operadores.
test('listarPedidos con búsqueda usa código exacto OR cuentas por nombre con LIKE y los comodines escapados', async () => {
  // Dos cuentas coinciden por nombre.
  const usuario = modelo({ findAll: [{ id_usuario: 7 }, { id_usuario: 8 }] });
  // Pedidos coincidentes.
  const pedido = modelo({ count: 1, findAll: [fila(1)] });
  // Monta el repositorio.
  const repo = montar({ usuario, pedido });
  // Busca un texto con todos los caracteres especiales de LIKE.
  await repo.listarPedidos({ busqueda: 'a%b_c\\d', pagina: 1, limite: 20 });
  // Opciones de la búsqueda de cuentas.
  const cuentas = usuario.llamadas[0].argumentos[0];
  // El patrón escapa \, % y _ y rodea el texto con comodines; el valor viaja como parámetro.
  assert.deepEqual([cuentas.where.nombre_completo[LIKE], cuentas.limit, cuentas.attributes], ['%a\\%b\\_c\\\\d%', MAXIMO_CUENTAS_BUSQUEDA, ['id_usuario']]);
  // La condición de pedidos es código exacto OR titulares encontrados (lista = IN).
  assert.deepEqual(pedido.llamadas[0].argumentos[0].where[OR], [{ codigo: 'a%b_c\\d' }, { id_usuario: ['7', '8'] }]);
  // Sin cuentas coincidentes solo queda el código exacto.
  const sin = modelo({ count: 0 });
  // Monta el repositorio sin cuentas.
  await montar({ pedido: sin }).listarPedidos({ busqueda: 'PED-1', pagina: 1, limite: 20 });
  // La condición solo contiene el código.
  assert.deepEqual(sin.llamadas[0].argumentos[0].where[OR], [{ codigo: 'PED-1' }]);
});

// Caso de prueba: titularidad dentro de la consulta de un pedido.
test('leerPedido aplica el titular dentro de la propia consulta y sin él lee por identificador', async () => {
  // Pedido existente.
  const pedido = modelo({ findOne: fila(5) });
  // Monta el repositorio.
  const repo = montar({ pedido });
  // Lectura propia.
  const propio = await repo.leerPedido({ idPedido: '5', idUsuario: '7' });
  // Lectura administrativa.
  await repo.leerPedido({ idPedido: '5' });
  // Convierte la fila.
  assert.deepEqual([propio.id_pedido, propio.id_usuario, propio.total], ['5', '7', '26.00']);
  // La primera lectura filtra por pedido y titular; la segunda solo por pedido.
  assert.deepEqual(pedido.llamadas.map((l) => l.argumentos[0].where), [{ id_pedido: '5', id_usuario: '7' }, { id_pedido: '5' }]);
  // Sin fila devuelve null (inexistente o ajeno).
  assert.equal(await montar({ pedido: modelo({ findOne: null }) }).leerPedido({ idPedido: '5', idUsuario: '8' }), null);
  // Argumentos inválidos.
  for (const argumentos of [{ idPedido: 'x' }, { idPedido: '5', idUsuario: '07' }, { idPedido: 5 }]) await assert.rejects(repo.leerPedido(argumentos), (e) => e.codigo === 'entrada_invalida');
});

// Caso de prueba: líneas, pago, historial, productos y usuarios.
test('las lecturas de líneas, pago, historial, productos y cuentas piden solo las columnas permitidas', async () => {
  // Modelos con filas de ejemplo.
  const detalle = modelo({ findAll: [{ id_producto: 1, cantidad: '2', precio_unitario: '10.5', subtotal: '21' }] });
  // Pago.
  const pago = modelo({ findOne: { metodo: 'efectivo', estado: 'pendiente', monto: '26' }, findAll: [{ id_pedido: 5, metodo: 'efectivo', estado: 'pendiente' }] });
  // Historial.
  const historial = modelo({ findAll: [{ estado_anterior: null, estado_nuevo: 'pendiente', motivo: undefined, id_usuario: 7, fecha_cambio: new Date('2027-01-01T12:00:00Z') }, { estado_anterior: 'pendiente', estado_nuevo: 'confirmado', motivo: 'x', id_usuario: null, fecha_cambio: new Date('2027-01-01T13:00:00Z') }] });
  // Productos y cuentas.
  const producto = modelo({ findAll: [{ id_producto: 1, nombre: 'Vino ficticio' }] });
  // Cuentas.
  const usuario = modelo({ findAll: [{ id_usuario: 7, nombre_completo: 'Ana Ficticia' }], findOne: { id_usuario: 7, nombre_completo: 'Ana Ficticia', telefono: null } });
  // Monta el repositorio.
  const repo = montar({ detalle, pago, historial, producto, usuario });
  // Líneas con tipos normalizados.
  assert.deepEqual(await repo.leerDetalles('5'), [{ id_producto: '1', cantidad: 2, precio_unitario: '10.50', subtotal: '21.00' }]);
  // Pago con monto de dos decimales.
  assert.deepEqual(await repo.leerPago('5'), { metodo: 'efectivo', estado: 'pendiente', monto: '26.00' });
  // Pagos de varios pedidos con identificador como texto.
  assert.deepEqual(await repo.leerPagos(['5']), [{ id_pedido: '5', metodo: 'efectivo', estado: 'pendiente' }]);
  // Historial con actor como texto o null y motivo null si falta.
  assert.deepEqual((await repo.leerHistorial('5')).map((h) => [h.motivo, h.id_usuario]), [[null, '7'], ['x', null]]);
  // Nombres de productos y de cuentas como mapas.
  assert.deepEqual([[...(await repo.leerNombresProductos(['1'])).entries()], [...(await repo.leerNombresUsuarios(['7'])).entries()]], [[['1', 'Vino ficticio']], [['7', 'Ana Ficticia']]]);
  // Contacto: id, nombre y teléfono, con teléfono nulo conservado.
  assert.deepEqual(await repo.leerContactoUsuario('7'), { id_usuario: '7', nombre_completo: 'Ana Ficticia', telefono: null });
  // Columnas pedidas a cuentas: nunca correo, hash ni fecha de nacimiento.
  assert.deepEqual(usuario.llamadas.map((l) => l.argumentos[0].attributes), [['id_usuario', 'nombre_completo'], ['id_usuario', 'nombre_completo', 'telefono']]);
  // Columnas pedidas a pagos: nunca la referencia ni el comprobante.
  assert.deepEqual(pago.llamadas.map((l) => l.argumentos[0].attributes), [['metodo', 'estado', 'monto'], ['id_pedido', 'metodo', 'estado']]);
  // Columnas pedidas a productos: solo id y nombre, sin precio vivo.
  assert.deepEqual(producto.llamadas[0].argumentos[0].attributes, ['id_producto', 'nombre']);
  // El historial se lee en orden cronológico.
  assert.deepEqual(historial.llamadas[0].argumentos[0].order, [['fecha_cambio', 'ASC'], ['id_historial', 'ASC']]);
  // Ninguna lectura usa transacción ni bloqueo.
  for (const m of [detalle, pago, historial, producto, usuario]) for (const l of m.llamadas) assert.deepEqual([l.argumentos[0].transaction, l.argumentos[0].lock], [undefined, undefined]);
});

// Caso de prueba: validaciones y errores.
test('entradas inválidas, filas inconsistentes y fallos de la base se sustituyen por errores fijos sin SQL', async () => {
  // Repositorio de referencia.
  const repo = montar();
  // Argumentos inválidos.
  await assert.rejects(repo.listarPedidos({ idUsuario: '07', pagina: 1, limite: 20 }), (e) => e.codigo === 'entrada_invalida');
  // Página y límite inválidos.
  for (const [pagina, limite] of [[0, 20], [1, 0], [1.5, 20], ['1', 20]]) await assert.rejects(repo.listarPedidos({ pagina, limite }), (e) => e.codigo === 'entrada_invalida');
  // Listas de identificadores inválidas: vacía, demasiado larga o con elementos no canónicos.
  for (const ids of [[], ['x'], Array.from({ length: 201 }, (_, i) => String(i + 1)), 'texto']) await assert.rejects(repo.leerPagos(ids), (e) => e.codigo === 'entrada_invalida');
  // Identificadores de una sola lectura inválidos.
  for (const operacion of ['leerDetalles', 'leerPago', 'leerHistorial', 'leerContactoUsuario']) await assert.rejects(repo[operacion]('0'), (e) => e.codigo === 'entrada_invalida');
  // Un importe que no es texto es una fila inconsistente.
  await assert.rejects(montar({ pedido: modelo({ count: 1, findAll: [fila(1, { total: 26 })] }) }).listarPedidos({ pagina: 1, limite: 20 }), (e) => e.codigo === 'fila_inconsistente');
  // Un fallo de la base se sustituye por un error fijo sin mensaje original ni causa.
  await assert.rejects(montar({ pedido: modelo({ count: mysql() }) }).listarPedidos({ pagina: 1, limite: 20 }), (e) => e.codigo === 'lectura_fallida' && !e.message.includes('secreto') && e.cause === undefined);
  // Lo mismo en el resto de lecturas.
  await assert.rejects(montar({ pago: modelo({ findOne: mysql() }) }).leerPago('5'), (e) => e.codigo === 'lectura_fallida' && !e.message.includes('secreto'));
});

// Caso de prueba: composición inválida.
test('una composición incompleta lanza TypeError sin describir lo recibido', () => {
  // Sin argumentos.
  assert.throws(() => crearPedidoConsultaRepository(), TypeError);
  // Sin operadores.
  assert.throws(() => montar({}, { operadores: undefined }), TypeError);
  // Sin el operador LIKE.
  assert.throws(() => montar({}, { operadores: { or: OR } }), TypeError);
  // Modelo de pedidos sin count.
  assert.throws(() => montar({}, { pedidoModel: { findOne() {}, findAll() {} } }), TypeError);
  // Modelo sin lecturas.
  assert.throws(() => montar({}, { pagoModel: {} }), TypeError);
});

import { esFechaCalendario, inicioDiaEcuador, inicioDiaSiguienteEcuador } from '../src/utils/fechaEcuador.js';

const GTE = Symbol('gte');
const LT = Symbol('lt');

test('listarPedidos con desde y hasta usa parámetros de rango sobre fecha_pedido en UTC-5 combinados con titular y estado, y el conteo usa las mismas condiciones', async () => {
  const pedido = modelo({ count: 2, findAll: [fila(30), fila(29)] });
  const repo = montar({ pedido }, { operadores: { like: LIKE, or: OR, gte: GTE, lt: LT } });
  await repo.listarPedidos({ idUsuario: '7', estado: 'pendiente', desde: '2027-01-01', hasta: '2027-01-31', pagina: 1, limite: 20 });
  const donde = pedido.llamadas.find((l) => l.operacion === 'findAll').argumentos[0].where;
  assert.deepEqual([donde.id_usuario, donde.estado, donde.fecha_pedido[GTE].toISOString(), donde.fecha_pedido[LT].toISOString()], ['7', 'pendiente', '2027-01-01T05:00:00.000Z', '2027-02-01T05:00:00.000Z']);
  assert.equal(pedido.llamadas.find((l) => l.operacion === 'count').argumentos[0].where.fecha_pedido[GTE].getTime(), donde.fecha_pedido[GTE].getTime());
  const soloDesde = modelo({ count: 0 });
  await montar({ pedido: soloDesde }, { operadores: { like: LIKE, or: OR, gte: GTE, lt: LT } }).listarPedidos({ desde: '2027-03-05', pagina: 1, limite: 20 });
  const unico = soloDesde.llamadas[0].argumentos[0].where.fecha_pedido;
  assert.deepEqual([Object.getOwnPropertySymbols(unico).length, unico[GTE].toISOString()], [1, '2027-03-05T05:00:00.000Z']);
  const soloHasta = modelo({ count: 0 });
  await montar({ pedido: soloHasta }, { operadores: { like: LIKE, or: OR, gte: GTE, lt: LT } }).listarPedidos({ hasta: '2027-03-05', pagina: 1, limite: 20 });
  assert.deepEqual([Object.getOwnPropertySymbols(soloHasta.llamadas[0].argumentos[0].where.fecha_pedido).length, soloHasta.llamadas[0].argumentos[0].where.fecha_pedido[LT].toISOString()], [1, '2027-03-06T05:00:00.000Z']);
  const sinFechas = modelo({ count: 0 });
  await montar({ pedido: sinFechas }, { operadores: { like: LIKE, or: OR, gte: GTE, lt: LT } }).listarPedidos({ idUsuario: '7', pagina: 1, limite: 20 });
  assert.deepEqual(sinFechas.llamadas[0].argumentos[0].where, { id_usuario: '7' });
});

test('listarPedidos rechaza fechas inválidas o la ausencia de operadores de rango con entrada_invalida sin consultar', async () => {
  const pedido = modelo({ count: 1 });
  const completo = montar({ pedido }, { operadores: { like: LIKE, or: OR, gte: GTE, lt: LT } });
  for (const parametros of [{ desde: '2027-02-30' }, { hasta: '2027-1-1' }, { desde: 5 }, { hasta: '' }]) await assert.rejects(completo.listarPedidos({ ...parametros, pagina: 1, limite: 20 }), { codigo: 'entrada_invalida' });
  const sinRango = montar({ pedido });
  await assert.rejects(sinRango.listarPedidos({ desde: '2027-01-01', pagina: 1, limite: 20 }), { codigo: 'entrada_invalida' });
  assert.equal(pedido.llamadas.length, 0);
  assert.deepEqual(await sinRango.listarPedidos({ pagina: 1, limite: 20 }), { total: 1, filas: [] });
});

test('utilidades de día de Ecuador: calendario real, año acotado y límites en UTC', () => {
  for (const valida of ['2027-01-01', '2028-02-29', '2000-01-01', '2100-12-31']) assert.equal(esFechaCalendario(valida), true, valida);
  for (const invalida of ['2027-02-29', '2027-04-31', '2027-13-01', '1999-12-31', '2101-01-01', '2027-1-01', '', null, undefined, 20270101]) assert.equal(esFechaCalendario(invalida), false, String(invalida));
  assert.deepEqual([inicioDiaEcuador('2027-01-01').toISOString(), inicioDiaSiguienteEcuador('2027-01-01').toISOString(), inicioDiaSiguienteEcuador('2027-12-31').toISOString(), inicioDiaSiguienteEcuador('2028-02-28').toISOString()], ['2027-01-01T05:00:00.000Z', '2027-01-02T05:00:00.000Z', '2028-01-01T05:00:00.000Z', '2028-02-29T05:00:00.000Z']);
  assert.throws(() => inicioDiaEcuador('2027-02-30'), TypeError);
});
