import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { crearPedidoRepository } from '../src/repositories/pedidoRepository.js';
import { crearAlmacenComprobantes } from '../src/services/comprobanteAlmacenService.js';
import { crearPedidoService } from '../src/services/pedidoService.js';
import { armarCargaPush } from '../src/services/pushBeamsService.js';
import { CONFIGURACION, ID_COTIZACION, ID_COTIZACION_2, INICIO, configuracionAbierta, crearAlmacen, emitirCotizacion, errorRepo } from './dobles/pedidoDobles.js';

const CUENTA = { banco: 'Banco Ficticio', titular: 'Titular Ficticio Prueba', tipo_cuenta: 'ahorros', numero_cuenta: '1000000001' };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('contenido-ficticio-png')]);
const edadVerificada = async () => ({ resultado: 'verificada', metodo: 'doble_prueba' });
const configBanca = () => configuracionAbierta({ metodos_pago_json: { efectivo: true, banca_movil: true } });
const cuerpoBanca = (token, cambios = {}) => ({ cotizacion: token, total_cotizado: '26.00', metodo_pago: 'banca_movil', referencia: 'TRX-REFERENCIA-0001', ...cambios });
const cuerpoEfectivo = (token) => ({ cotizacion: token, total_cotizado: '26.00', metodo_pago: 'efectivo' });
const pausa = () => new Promise((resolver) => { setTimeout(resolver, 10); });

async function montar(t, { almacen = crearAlmacen({ configuracion: configBanca() }), conPush = true, pushFalla = false } = {}) {
  const carpeta = await mkdtemp(path.join(tmpdir(), 'aviso-pago-'));
  t.after(() => rm(carpeta, { recursive: true, force: true }));
  const avisos = [];
  const notificarPush = async (datos) => {
    avisos.push({ ...datos, notificacionesConfirmadas: almacen.confirmado.notificaciones.length, pedidosConfirmados: almacen.confirmado.pedidos.length });
    if (pushFalla) throw new Error('push caído secreto');
  };
  const servicio = crearPedidoService({ configuracion: CONFIGURACION, repositorio: almacen.repositorio, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => INICIO, verificarEdad: edadVerificada, esperar: async () => {}, aleatorio: () => 0, bancaMovil: { almacen: crearAlmacenComprobantes({ directorio: carpeta }), datosBancarios: { leer: async () => CUENTA } }, ...(conPush ? { notificarPush } : {}) });
  const registrar = (cuerpo, archivo, titular = '7') => servicio.registrar(cuerpo, titular, { multipart: true, archivo });
  return { servicio, registrar, almacen, avisos };
}

const por = (almacen, tipo) => almacen.confirmado.notificaciones.filter((n) => n.tipo === tipo);

test('banca móvil con comprobante: además del pedido nuevo, cada Administrador con pagos.verificar recibe pago_por_verificar con solo el código del pedido, en la misma transacción', async (t) => {
  const { registrar, almacen } = await montar(t);
  const resultado = await registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG });
  const codigo = resultado.pedido.codigo;
  assert.deepEqual(por(almacen, 'pedido_nuevo').map((n) => n.id_usuario), ['10', '11']);
  const avisos = por(almacen, 'pago_por_verificar');
  assert.deepEqual(avisos.map((n) => [n.id_usuario, n.titulo, n.mensaje, n.tipo, n.leida]), [['10', 'Pago por verificar', `Pago por verificar del pedido ${codigo}`, 'pago_por_verificar', false]]);
  const texto = JSON.stringify(avisos);
  for (const prohibido of ['26.00', 'TRX-REFERENCIA', 'Persona', 'ficticia@', '0991234567', 'Banco Ficticio', '1000000001', 'png']) assert.equal(texto.includes(prohibido), false, prohibido);
  const escrituras = almacen.escriturasPorTransaccion;
  assert.deepEqual([...new Set(escrituras.map((fila) => fila.transaccion))], [1]);
  assert.equal(escrituras.filter((fila) => fila.operacion === 'crearNotificaciones').length, 2);
  assert.equal(escrituras.filter((fila) => fila.operacion === 'listarVerificadoresPagos').length, 1);
  assert.equal(almacen.confirmado.pagos[0].estado, 'en_verificacion');
});

test('con efectivo no se avisa de ningún pago por verificar ni se consultan verificadores', async (t) => {
  const { registrar, almacen, avisos } = await montar(t, { almacen: crearAlmacen({ configuracion: configBanca() }) });
  await registrar(cuerpoEfectivo(emitirCotizacion().token), undefined);
  assert.deepEqual([por(almacen, 'pago_por_verificar').length, por(almacen, 'pedido_nuevo').length, almacen.llamadas.listarVerificadoresPagos], [0, 2, undefined]);
  await pausa();
  assert.deepEqual(avisos.map((a) => a.tipo), ['pedido_nuevo']);
});

test('sin Administradores con pagos.verificar no se crea ningún aviso de pago ni push de pago, pero el pedido nuevo se avisa igual', async (t) => {
  const { registrar, almacen, avisos } = await montar(t, { almacen: crearAlmacen({ configuracion: configBanca(), verificadores: [] }) });
  const resultado = await registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG });
  assert.equal(resultado.idempotente, false);
  assert.deepEqual([por(almacen, 'pago_por_verificar').length, por(almacen, 'pedido_nuevo').length], [0, 2]);
  await pausa();
  assert.deepEqual(avisos.map((a) => a.tipo), ['pedido_nuevo']);
});

test('el reenvío idempotente del pedido no duplica avisos internos ni push', async (t) => {
  const { registrar, almacen, avisos } = await montar(t);
  const cuerpo = cuerpoBanca(emitirCotizacion().token);
  const primero = await registrar(cuerpo, { buffer: PNG });
  await pausa();
  const antes = [almacen.confirmado.notificaciones.length, avisos.length];
  const segundo = await registrar({ ...cuerpo, referencia: 'OTRA-REF' }, { buffer: PNG });
  await pausa();
  assert.deepEqual([segundo.idempotente, segundo.pedido.id_pedido], [true, primero.pedido.id_pedido]);
  assert.deepEqual([almacen.confirmado.notificaciones.length, avisos.length, por(almacen, 'pago_por_verificar').length], [...antes, 1]);
  assert.deepEqual(antes, [3, 2]);
});

test('push posterior al commit: pago_por_verificar con el código y solo a los verificadores; un fallo del push no afecta al pedido', async (t) => {
  const { registrar, almacen, avisos } = await montar(t);
  const resultado = await registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG });
  await pausa();
  assert.deepEqual(avisos.map((a) => [a.tipo, a.codigo, a.destinatarios, a.pedidosConfirmados, a.notificacionesConfirmadas]), [['pedido_nuevo', resultado.pedido.codigo, ['10', '11'], 1, 3], ['pago_por_verificar', resultado.pedido.codigo, ['10'], 1, 3]]);
  assert.equal(JSON.stringify(avisos).includes('26.00'), false);
  const caido = await montar(t, { pushFalla: true });
  const ok = await caido.registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG });
  await pausa();
  assert.deepEqual([ok.idempotente, caido.almacen.confirmado.pedidos.length, caido.avisos.length], [false, 1, 2]);
  const sinPush = await montar(t, { conPush: false });
  assert.equal((await sinPush.registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG })).idempotente, false);
  assert.equal(por(sinPush.almacen, 'pago_por_verificar').length, 1);
});

test('un fallo al avisar hace rollback total como los demás avisos internos: sin pedido, pago, comprobante, avisos ni push', async (t) => {
  const casos = [
    ['aviso de pago', { crearNotificaciones: [null, errorRepo('escritura_fallida')] }],
    ['lectura de verificadores', { listarVerificadoresPagos: [errorRepo('lectura_fallida')] }],
    ['aviso de pedido nuevo', { crearNotificaciones: [errorRepo('escritura_fallida')] }]
  ];
  for (const [nombre, fallos] of casos) {
    const { registrar, almacen, avisos } = await montar(t, { almacen: crearAlmacen({ configuracion: configBanca(), fallos }) });
    await assert.rejects(registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG }), (e) => e.estado === 503 && e.codigo === 'no_disponible', nombre);
    await pausa();
    assert.deepEqual([Object.values(almacen.confirmado).map((filas) => filas.length), avisos.length], [[0, 0, 0, 0, 0, 0, 0], 0], nombre);
  }
});

test('un interbloqueo reintenta la transacción completa sin duplicar avisos', async (t) => {
  const { registrar, almacen } = await montar(t, { almacen: crearAlmacen({ configuracion: configBanca(), fallos: { listarVerificadoresPagos: [errorRepo('interbloqueo'), null] } }) });
  const resultado = await registrar(cuerpoBanca(emitirCotizacion({ id_cotizacion: ID_COTIZACION_2 }).token), { buffer: PNG });
  assert.equal(resultado.idempotente, false);
  assert.deepEqual([por(almacen, 'pago_por_verificar').length, por(almacen, 'pedido_nuevo').length, almacen.confirmado.pedidos.length], [1, 2, 1]);
  assert.equal(ID_COTIZACION === ID_COTIZACION_2, false);
});

test('el servicio exige listarVerificadoresPagos cuando se compone con banca móvil', () => {
  const almacen = crearAlmacen();
  const bancaMovil = { almacen: { disponible: async () => true, guardar: async () => ({}), descartarPreparado: async () => true }, datosBancarios: { leer: async () => CUENTA } };
  const base = { configuracion: CONFIGURACION, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => INICIO };
  assert.doesNotThrow(() => crearPedidoService({ ...base, repositorio: almacen.repositorio, bancaMovil }));
  assert.throws(() => crearPedidoService({ ...base, repositorio: { ...almacen.repositorio, listarVerificadoresPagos: undefined }, bancaMovil }), TypeError);
  assert.doesNotThrow(() => crearPedidoService({ ...base, repositorio: { ...almacen.repositorio, listarVerificadoresPagos: undefined } }));
});

test('repositorio: listarVerificadoresPagos filtra Administradores activos con pagos.verificar con parámetros enlazados, exige la transacción y clasifica los errores sin SQL', async () => {
  const llamadas = [];
  const modelo = { findOne: async () => null, findAll: async () => [], create: async () => ({}) };
  const sequelize = { query: async (sql, opciones) => { llamadas.push([sql, opciones]); return [{ id_usuario: 10 }, { id_usuario: '12' }]; } };
  const modelos = { pedidoModel: modelo, pedidoDetalleModel: modelo, pagoModel: modelo, historialEstadoPedidoModel: modelo, notificacionModel: modelo, configuracionNegocioModel: modelo, auditoriaModel: modelo, usuarioModel: { ...modelo, sequelize }, rolModel: {}, productoModel: modelo, categoriaModel: modelo };
  const repo = crearPedidoRepository(modelos);
  const transaccion = { id: 1 };
  assert.deepEqual(await repo.listarVerificadoresPagos(transaccion), ['10', '12']);
  const [sql, opciones] = llamadas[0];
  assert.match(sql, /^SELECT u\.id_usuario FROM usuarios u JOIN roles r ON r\.id_rol = u\.id_rol WHERE u\.estado = 'activo' AND r\.nombre = \$rol AND EXISTS \(SELECT 1 FROM rol_permisos rp JOIN permisos p ON p\.id_permiso = rp\.id_permiso WHERE rp\.id_rol = u\.id_rol AND p\.codigo = 'pagos\.verificar'\) ORDER BY u\.id_usuario ASC LIMIT 100$/);
  assert.deepEqual([opciones.bind, opciones.transaction === transaccion, opciones.type, opciones.logging], [{ rol: 'Administrador' }, true, 'SELECT', false]);
  assert.equal(/correo|telefono|password|nombre_completo/.test(sql), false);
  await assert.rejects(repo.listarVerificadoresPagos(), { codigo: 'transaccion_requerida' });
  const roto = crearPedidoRepository({ ...modelos, usuarioModel: { ...modelo, sequelize: { query: async () => { throw Object.assign(new Error('SELECT secreto'), { original: { errno: 1213 } }); } } } });
  await assert.rejects(roto.listarVerificadoresPagos(transaccion), (e) => e.codigo === 'interbloqueo' && !e.message.includes('secreto'));
  const sinConsulta = crearPedidoRepository({ ...modelos, usuarioModel: { ...modelo, sequelize: {} } });
  await assert.rejects(sinConsulta.listarVerificadoresPagos(transaccion), { codigo: 'lectura_fallida' });
});

test('el texto del push de pago por verificar es fijo y el aviso va dirigido a Administradores, sin importe ni datos personales', () => {
  const carga = armarCargaPush({ tipo: 'pago_por_verificar', codigo: 'PED-0001' });
  assert.equal(carga.web.notification.body, 'Pago por verificar PED-0001');
  assert.equal(/26|importe|total|correo|telefono|comprobante/i.test(JSON.stringify(carga)), false);
  assert.equal(armarCargaPush({ tipo: 'pago_por_verificar', codigo: 'con espacios' }).web.notification.body, 'Pago por verificar');
});
