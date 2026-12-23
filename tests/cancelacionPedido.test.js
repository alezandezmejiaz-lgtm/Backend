import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { crearCancelacionPedidoService } from '../src/services/pedidoCancelacionService.js';
import { ErrorAdministracion } from '../src/services/administracionService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { pedidoBase, pagoBase } from './dobles/confirmacionDobles.js';
import { INICIO } from './dobles/pedidoDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const ACTOR = Object.freeze({ id_usuario: '1', rol: 'Administrador' });
const MOTIVO = 'Pedido duplicado por el cliente';

function crearAlmacen({ estado = 'pendiente', pago = pagoBase(), movimientos = [], inventarios = [['1', 10], ['2', 3]], fallos = {}, pedido = pedidoBase() } = {}) {
  let bd = { pedido: pedido === null ? null : { ...pedido, estado }, pago: { ...pago }, inventarios: new Map(inventarios), movimientos: movimientos.map((m) => ({ ...m })), historial: [], auditorias: [], notificaciones: [] };
  let copia = null;
  let actual = null;
  let contador = 0;
  let cola = Promise.resolve();
  const eventos = [];
  const bitacora = [];

  const pasar = (nombre) => {
    const pendientes = fallos[nombre];
    if (Array.isArray(pendientes) && pendientes.length > 0) {
      const siguiente = pendientes.shift();
      if (siguiente !== null) throw siguiente;
    }
  };
  const exigir = (t, nombre, grupo) => {
    if (t !== actual || copia === null) throw new Error(`fuera-de-transaccion:${nombre}`);
    bitacora.push({ grupo, operacion: nombre, transaccion: t.id });
  };

  const repositorio = {
    async bloquearPedido(id, t) { exigir(t, 'bloquearPedido', 'pedidos'); pasar('bloquearPedido'); return copia.pedido !== null && copia.pedido.id_pedido === id ? { ...copia.pedido } : null; },
    async leerPagoPedido(id, t, bloquear = false) { exigir(t, 'leerPagoPedido', 'pedidos'); pasar('leerPagoPedido'); return { ...copia.pago }; },
    async actualizarEstadoPedido(id, desde, hacia, fecha, t) {
      exigir(t, 'actualizarEstadoPedido', 'pedidos');
      pasar('actualizarEstadoPedido');
      if (Array.isArray(fallos.filasEstado) && fallos.filasEstado.length > 0) return fallos.filasEstado.shift();
      if (copia.pedido.id_pedido !== id || copia.pedido.estado !== desde) return 0;
      copia.pedido.estado = hacia;
      return 1;
    },
    async crearHistorial(datos, t) { exigir(t, 'crearHistorial', 'pedidos'); pasar('crearHistorial'); copia.historial.push(datos); },
    async crearAuditoria(datos, t) { exigir(t, 'crearAuditoria', 'pedidos'); pasar('crearAuditoria'); copia.auditorias.push(datos); },
    async crearNotificaciones(filas, t) { exigir(t, 'crearNotificaciones', 'pedidos'); pasar('crearNotificaciones'); copia.notificaciones.push(...filas); }
  };

  const repositorioInventario = {
    async leerNetoPorPedido(id, t) {
      exigir(t, 'leerNetoPorPedido', 'inventario');
      pasar('leerNetoPorPedido');
      const netos = new Map();
      for (const m of copia.movimientos) if (m.referencia_tipo === 'pedido' && m.referencia_id === id && ['venta', 'reversion'].includes(m.tipo)) netos.set(m.id_producto, (netos.get(m.id_producto) ?? 0) + m.cantidad_cambio);
      return [...netos.entries()].sort(([a], [b]) => Number(a) - Number(b)).map(([id_producto, neto]) => ({ id_producto, neto }));
    },
    async bloquearInventario(id, t) {
      exigir(t, 'bloquearInventario', 'inventario');
      pasar('bloquearInventario');
      return copia.inventarios.has(id) ? { stock_actual: copia.inventarios.get(id), stock_minimo: 0 } : null;
    },
    async actualizarStock({ idProducto, cambio }, t) {
      exigir(t, 'actualizarStock', 'inventario');
      pasar('actualizarStock');
      copia.inventarios.set(idProducto, copia.inventarios.get(idProducto) + cambio);
      return 1;
    },
    async crearMovimiento(fila, t) {
      exigir(t, 'crearMovimiento', 'inventario');
      pasar('crearMovimiento');
      copia.movimientos.push({ ...fila });
      return { id_movimiento: String(copia.movimientos.length) };
    }
  };

  async function enTransaccion(trabajo) {
    const anterior = cola;
    let liberar;
    cola = new Promise((resolver) => { liberar = resolver; });
    await anterior;
    contador += 1;
    actual = { id: contador };
    copia = structuredClone(bd);
    eventos.push(`begin:${contador}`);
    try {
      const resultado = await trabajo(actual);
      bd = copia;
      eventos.push(`commit:${contador}`);
      return resultado;
    } catch (error) {
      eventos.push(`rollback:${contador}`);
      throw error;
    } finally {
      copia = null;
      actual = null;
      liberar();
    }
  }

  return { repositorio, repositorioInventario, enTransaccion, estado: () => bd, eventos, bitacora };
}

const ventasPedido = () => [
  { id_producto: '1', id_usuario: '1', tipo: 'venta', cantidad_cambio: -2, motivo: 'confirmacion_pedido', referencia_tipo: 'pedido', referencia_id: '5' },
  { id_producto: '2', id_usuario: '1', tipo: 'venta', cantidad_cambio: -1, motivo: 'confirmacion_pedido', referencia_tipo: 'pedido', referencia_id: '5' }
];

function montarServicio(opciones = {}, dependencias = {}) {
  const almacen = crearAlmacen(opciones);
  const avisos = [];
  const permisos = dependencias.permisos ?? ['pedidos.cancelar'];
  const autorizados = [];
  const servicio = crearCancelacionPedidoService({
    repositorio: almacen.repositorio,
    repositorioInventario: almacen.repositorioInventario,
    autorizarPermisos: async (actor, requeridos) => {
      autorizados.push(requeridos);
      if (actor?.rol !== 'Administrador' || !requeridos.every((codigo) => permisos.includes(codigo))) throw new ErrorAdministracion(403, 'sin_permiso');
      return Object.freeze([...permisos]);
    },
    enTransaccion: almacen.enTransaccion,
    ahoraSegundos: () => INICIO,
    notificarPush: dependencias.notificarPush ?? (async (datos) => { avisos.push(datos); }),
    esperar: async () => {},
    aleatorio: () => 0,
    ...dependencias.extra
  });
  return { servicio, almacen, avisos, autorizados };
}

const cancelar = (servicio, ...resto) => servicio.cancelar(resto.length >= 3 ? resto[2] : ACTOR, resto.length >= 2 ? resto[1] : '5', resto.length >= 1 ? resto[0] : { motivo: MOTIVO });
const resumenError = (error) => [error.estado, error.codigo];
const stocks = (almacen) => [...almacen.estado().inventarios.entries()];

test('cancelar un pedido pendiente: estado cancelado, historial con motivo, auditoría sin motivo, notificación y push; no repone nada', async () => {
  const { servicio, almacen, avisos } = montarServicio({ estado: 'pendiente' });
  const r = await cancelar(servicio);
  assert.deepEqual([r.idempotente, r.pedido.estado, r.pedido.codigo, r.requiere_devolucion_manual], [false, 'cancelado', 'PED-CODIGO-FICTICIO', false]);
  const bd = almacen.estado();
  assert.equal(bd.pedido.estado, 'cancelado');
  assert.deepEqual(stocks(almacen), [['1', 10], ['2', 3]]);
  assert.equal(bd.movimientos.length, 0);
  assert.equal(almacen.bitacora.some((entrada) => entrada.grupo === 'inventario'), false);
  assert.deepEqual(bd.historial.map((h) => [h.id_pedido, h.id_usuario, h.estado_anterior, h.estado_nuevo, h.motivo]), [['5', '1', 'pendiente', 'cancelado', MOTIVO]]);
  assert.equal(bd.auditorias.length, 1);
  assert.deepEqual([bd.auditorias[0].accion, bd.auditorias[0].entidad, bd.auditorias[0].id_registro, bd.auditorias[0].id_usuario], ['cancelar_pedido', 'pedidos', '5', '1']);
  assert.deepEqual(bd.auditorias[0].detalle, { estado_anterior: 'pendiente', estado_nuevo: 'cancelado' });
  assert.equal(JSON.stringify(bd.auditorias).includes(MOTIVO), false);
  assert.deepEqual(bd.notificaciones.map((n) => [n.id_usuario, n.tipo, n.leida, n.mensaje]), [['7', 'pedido_cancelado', false, 'Pedido cancelado PED-CODIGO-FICTICIO']]);
  await new Promise((resolver) => setImmediate(resolver));
  assert.deepEqual(avisos, [{ tipo: 'pedido_cancelado', codigo: 'PED-CODIGO-FICTICIO', destinatarios: ['7'] }]);
  assert.deepEqual(almacen.estado().pago, pagoBase());
});

test('cancelar un pedido confirmado repone el stock una sola vez con un movimiento reversion por producto', async () => {
  const { servicio, almacen } = montarServicio({ estado: 'confirmado', movimientos: ventasPedido(), inventarios: [['1', 8], ['2', 2]] });
  const r = await cancelar(servicio);
  assert.deepEqual([r.idempotente, r.pedido.estado], [false, 'cancelado']);
  assert.deepEqual(stocks(almacen), [['1', 10], ['2', 3]]);
  const reversiones = almacen.estado().movimientos.filter((m) => m.tipo === 'reversion');
  assert.deepEqual(reversiones.map((m) => [m.id_producto, m.cantidad_cambio, m.referencia_tipo, m.referencia_id, m.motivo, m.id_usuario]), [['1', 2, 'pedido', '5', 'cancelacion_pedido', '1'], ['2', 1, 'pedido', '5', 'cancelacion_pedido', '1']]);
  assert.deepEqual(almacen.estado().historial.map((h) => [h.estado_anterior, h.estado_nuevo]), [['confirmado', 'cancelado']]);
});

test('en_preparacion y preparado también se cancelan con reposición única', async () => {
  for (const estado of ['en_preparacion', 'preparado']) {
    const { servicio, almacen } = montarServicio({ estado, movimientos: ventasPedido(), inventarios: [['1', 8], ['2', 2]] });
    const r = await cancelar(servicio);
    assert.equal(r.pedido.estado, 'cancelado', estado);
    assert.deepEqual(stocks(almacen), [['1', 10], ['2', 3]], estado);
    assert.equal(almacen.estado().movimientos.filter((m) => m.tipo === 'reversion').length, 2, estado);
    assert.equal(almacen.estado().historial[0].estado_anterior, estado);
  }
});

test('restituirPorPedido se ejecuta dentro de la misma transacción, tras bloquear el pedido, con inventarios en orden ascendente y antes del COMMIT', async () => {
  const { servicio, almacen } = montarServicio({ estado: 'confirmado', movimientos: [...ventasPedido()].reverse(), inventarios: [['2', 2], ['1', 8]] });
  await cancelar(servicio);
  const transacciones = new Set(almacen.bitacora.map((entrada) => entrada.transaccion));
  assert.deepEqual([...transacciones], [1]);
  const operaciones = almacen.bitacora.map((entrada) => entrada.operacion);
  assert.equal(operaciones[0], 'bloquearPedido');
  assert.ok(operaciones.indexOf('leerNetoPorPedido') > operaciones.indexOf('bloquearPedido'));
  assert.ok(operaciones.indexOf('actualizarEstadoPedido') > operaciones.indexOf('crearMovimiento'));
  const bloqueos = almacen.bitacora.filter((entrada) => entrada.operacion === 'bloquearInventario').length;
  assert.equal(bloqueos, 2);
  assert.deepEqual(almacen.eventos, ['begin:1', 'commit:1']);
  assert.deepEqual(almacen.estado().movimientos.filter((m) => m.tipo === 'reversion').map((m) => m.id_producto), ['1', '2']);
});

test('repetir la cancelación responde 200 idempotente sin escrituras ni segunda reposición', async () => {
  const { servicio, almacen, avisos } = montarServicio({ estado: 'confirmado', movimientos: ventasPedido(), inventarios: [['1', 8], ['2', 2]] });
  await cancelar(servicio);
  await new Promise((resolver) => setImmediate(resolver));
  const antes = structuredClone({ ...almacen.estado(), inventarios: [...almacen.estado().inventarios] });
  const operacionesAntes = almacen.bitacora.length;
  const repetida = await cancelar(servicio);
  assert.deepEqual([repetida.idempotente, repetida.pedido.estado], [true, 'cancelado']);
  assert.deepEqual({ ...almacen.estado(), inventarios: [...almacen.estado().inventarios] }, antes);
  const nuevas = almacen.bitacora.slice(operacionesAntes).map((entrada) => entrada.operacion);
  assert.deepEqual(nuevas, ['bloquearPedido', 'leerPagoPedido']);
  assert.deepEqual(stocks(almacen), [['1', 10], ['2', 3]]);
  await new Promise((resolver) => setImmediate(resolver));
  assert.equal(avisos.length, 1);
});

test('dos solicitudes concurrentes: una cancela y repone, la otra es idempotente y el stock se repone una sola vez', async () => {
  const { servicio, almacen, avisos } = montarServicio({ estado: 'confirmado', movimientos: ventasPedido(), inventarios: [['1', 8], ['2', 2]] });
  const resultados = await Promise.all([cancelar(servicio), cancelar(servicio)]);
  assert.deepEqual(resultados.map((r) => r.idempotente).sort(), [false, true]);
  assert.deepEqual(stocks(almacen), [['1', 10], ['2', 3]]);
  assert.equal(almacen.estado().movimientos.filter((m) => m.tipo === 'reversion').length, 2);
  assert.equal(almacen.estado().historial.length, 1);
  assert.equal(almacen.estado().auditorias.length, 1);
  assert.equal(almacen.estado().notificaciones.length, 1);
  await new Promise((resolver) => setImmediate(resolver));
  assert.equal(avisos.length, 1);
});

test('un pedido entregado no se cancela: 409 transicion_no_permitida sin escrituras', async () => {
  const { servicio, almacen } = montarServicio({ estado: 'entregado', movimientos: ventasPedido() });
  await assert.rejects(cancelar(servicio), (error) => { assert.deepEqual(resumenError(error), [409, 'transicion_no_permitida']); return true; });
  const bd = almacen.estado();
  assert.deepEqual([bd.pedido.estado, bd.historial.length, bd.auditorias.length, bd.notificaciones.length, bd.movimientos.length], ['entregado', 0, 0, 0, 2]);
  assert.equal(almacen.bitacora.some((entrada) => entrada.grupo === 'inventario'), false);
});

test('pedido inexistente: 404 no_encontrado', async () => {
  const { servicio } = montarServicio({ estado: 'pendiente' });
  await assert.rejects(cancelar(servicio, { motivo: MOTIVO }, '99'), (error) => { assert.deepEqual(resumenError(error), [404, 'no_encontrado']); return true; });
});

test('permiso: sin pedidos.cancelar o sin rol Administrador responde 403 y no lee ni escribe; el permiso exigido es pedidos.cancelar', async () => {
  const sin = montarServicio({ estado: 'confirmado', movimientos: ventasPedido() }, { permisos: ['pedidos.confirmar'] });
  await assert.rejects(cancelar(sin.servicio), (error) => { assert.deepEqual(resumenError(error), [403, 'sin_permiso']); return true; });
  assert.deepEqual(sin.autorizados, [['pedidos.cancelar']]);
  assert.deepEqual([sin.almacen.bitacora.length, sin.almacen.eventos.length], [0, 0]);
  const usuario = montarServicio({ estado: 'pendiente' });
  await assert.rejects(cancelar(usuario.servicio, { motivo: MOTIVO }, '5', { id_usuario: '2', rol: 'Usuario' }), (error) => error.estado === 403);
  assert.equal(usuario.almacen.eventos.length, 0);
  const sinSesion = montarServicio({ estado: 'pendiente' });
  await assert.rejects(cancelar(sinSesion.servicio, { motivo: MOTIVO }, '5', undefined), (error) => { assert.deepEqual(resumenError(error), [401, 'sesion_no_valida']); return true; });
});

test('cuerpo cerrado: motivo obligatorio de 1 a 255 caracteres; cualquier otra forma es 400 y se valida antes del permiso', async () => {
  const sin = montarServicio({ estado: 'pendiente' }, { permisos: [] });
  const invalidos = [undefined, null, [], 'texto', {}, { motivo: '' }, { motivo: '   ' }, { motivo: 5 }, { motivo: null }, { motivo: 'a'.repeat(256) }, { motivo: 'con\ncontrol' }, { motivo: MOTIVO, extra: 1 }, { motivo: MOTIVO, estado: 'confirmado' }, { motivo: MOTIVO, id_usuario: '9' }];
  for (const cuerpo of invalidos) {
    await assert.rejects(cancelar(sin.servicio, cuerpo), (error) => { assert.deepEqual(resumenError(error), [400, 'entrada_invalida'], JSON.stringify(cuerpo)); return true; });
  }
  assert.equal(sin.autorizados.length, 0);
  for (const id of ['abc', '0', '-1', '05', '1.5', '', ' 5']) {
    await assert.rejects(cancelar(sin.servicio, { motivo: MOTIVO }, id), (error) => error.estado === 400, id);
  }
  assert.equal(sin.almacen.eventos.length, 0);
  const limite = montarServicio({ estado: 'pendiente' });
  assert.equal((await cancelar(limite.servicio, { motivo: 'a'.repeat(255) })).pedido.estado, 'cancelado');
  const uno = montarServicio({ estado: 'pendiente' });
  assert.equal((await cancelar(uno.servicio, { motivo: 'x' })).pedido.estado, 'cancelado');
});

test('rollback completo ante fallo de la restitución, de la auditoría, del historial o de la notificación: estado, stock y movimientos intactos y 503', async () => {
  const casos = [
    { fallos: { crearMovimiento: [new Error('INSERT secreto-interno')] } },
    { fallos: { actualizarStock: [new Error('UPDATE secreto-interno')] } },
    { fallos: { leerNetoPorPedido: [new Error('SELECT secreto-interno')] } },
    { fallos: { crearAuditoria: [new Error('auditoria secreto-interno')] } },
    { fallos: { crearHistorial: [new Error('historial secreto-interno')] } },
    { fallos: { crearNotificaciones: [new Error('notificacion secreto-interno')] } }
  ];
  for (const caso of casos) {
    const { servicio, almacen, avisos } = montarServicio({ estado: 'confirmado', movimientos: ventasPedido(), inventarios: [['1', 8], ['2', 2]], fallos: caso.fallos });
    await assert.rejects(cancelar(servicio), (error) => { assert.deepEqual(resumenError(error), [503, 'no_disponible'], Object.keys(caso.fallos)[0]); assert.equal(String(error.message).includes('secreto'), false); return true; });
    const bd = almacen.estado();
    assert.deepEqual([bd.pedido.estado, stocks(almacen), bd.movimientos.length, bd.historial.length, bd.auditorias.length, bd.notificaciones.length], ['confirmado', [['1', 8], ['2', 2]], 2, 0, 0, 0], Object.keys(caso.fallos)[0]);
    assert.deepEqual(almacen.eventos, ['begin:1', 'rollback:1']);
    await new Promise((resolver) => setImmediate(resolver));
    assert.equal(avisos.length, 0);
  }
});

test('UPDATE condicionado con 0 filas: 409 estado_cambiado y rollback de la reposición ya aplicada', async () => {
  const { servicio, almacen } = montarServicio({ estado: 'confirmado', movimientos: ventasPedido(), inventarios: [['1', 8], ['2', 2]], fallos: { filasEstado: [0] } });
  await assert.rejects(cancelar(servicio), (error) => { assert.deepEqual(resumenError(error), [409, 'estado_cambiado']); return true; });
  assert.deepEqual([almacen.estado().pedido.estado, stocks(almacen), almacen.estado().movimientos.length], ['confirmado', [['1', 8], ['2', 2]], 2]);
  assert.deepEqual(almacen.eventos, ['begin:1', 'rollback:1']);
});

test('una restitución con saldo inconsistente (neto positivo) da 503 y revierte todo', async () => {
  const { servicio, almacen } = montarServicio({ estado: 'confirmado', movimientos: [...ventasPedido(), { id_producto: '1', id_usuario: '1', tipo: 'reversion', cantidad_cambio: 5, motivo: 'x', referencia_tipo: 'pedido', referencia_id: '5' }] });
  await assert.rejects(cancelar(servicio), (error) => { assert.deepEqual(resumenError(error), [503, 'no_disponible']); return true; });
  assert.deepEqual([almacen.estado().pedido.estado, almacen.estado().historial.length], ['confirmado', 0]);
});

test('un confirmado sin descuento neto pendiente (ya revertido) se cancela sin reponer de nuevo', async () => {
  const revertidos = [...ventasPedido(), { id_producto: '1', id_usuario: '1', tipo: 'reversion', cantidad_cambio: 2, motivo: 'cancelacion_pedido', referencia_tipo: 'pedido', referencia_id: '5' }, { id_producto: '2', id_usuario: '1', tipo: 'reversion', cantidad_cambio: 1, motivo: 'cancelacion_pedido', referencia_tipo: 'pedido', referencia_id: '5' }];
  const { servicio, almacen } = montarServicio({ estado: 'confirmado', movimientos: revertidos });
  const r = await cancelar(servicio);
  assert.equal(r.pedido.estado, 'cancelado');
  assert.deepEqual([stocks(almacen), almacen.estado().movimientos.length], [[['1', 10], ['2', 3]], 4]);
});

test('reintentos: 1213 y 1205 se repiten con la misma fecha y sin efectos parciales; agotados dan 503 conflicto_concurrencia con Retry-After 1', async () => {
  const interbloqueo = Object.assign(new Error('x'), { original: { errno: 1213 } });
  const espera = Object.assign(new Error('x'), { codigo: 'espera_bloqueo' });
  const exito = montarServicio({ estado: 'confirmado', movimientos: ventasPedido(), inventarios: [['1', 8], ['2', 2]], fallos: { actualizarStock: [interbloqueo, null, espera] } });
  const r = await cancelar(exito.servicio);
  assert.equal(r.pedido.estado, 'cancelado');
  assert.deepEqual(exito.almacen.eventos, ['begin:1', 'rollback:1', 'begin:2', 'rollback:2', 'begin:3', 'commit:3']);
  assert.deepEqual(stocks(exito.almacen), [['1', 10], ['2', 3]]);
  assert.equal(exito.almacen.estado().movimientos.filter((m) => m.tipo === 'reversion').length, 2);
  const agotado = montarServicio({ estado: 'confirmado', movimientos: ventasPedido(), inventarios: [['1', 8], ['2', 2]], fallos: { leerNetoPorPedido: [interbloqueo, interbloqueo, interbloqueo] } });
  await assert.rejects(cancelar(agotado.servicio), (error) => { assert.deepEqual([error.estado, error.codigo, error.retryAfter], [503, 'conflicto_concurrencia', 1]); return true; });
  assert.deepEqual([agotado.almacen.estado().pedido.estado, stocks(agotado.almacen)], ['confirmado', [['1', 8], ['2', 2]]]);
});

test('el pago asociado no se altera y requiere_devolucion_manual es true solo si estaba confirmado', async () => {
  const confirmado = montarServicio({ estado: 'confirmado', movimientos: ventasPedido(), pago: { metodo: 'banca_movil', estado: 'confirmado', monto: '26.00' } });
  const r = await cancelar(confirmado.servicio);
  assert.equal(r.requiere_devolucion_manual, true);
  assert.deepEqual(confirmado.almacen.estado().pago, { metodo: 'banca_movil', estado: 'confirmado', monto: '26.00' });
  const pendiente = montarServicio({ estado: 'pendiente' });
  assert.equal((await cancelar(pendiente.servicio)).requiere_devolucion_manual, false);
  assert.deepEqual(pendiente.almacen.estado().pago, pagoBase());
});

test('un fallo del push no afecta al resultado y el push se emite solo tras el COMMIT', async () => {
  const { servicio, almacen } = montarServicio({ estado: 'pendiente' }, { notificarPush: async () => { throw new Error('push-secreto'); } });
  const r = await cancelar(servicio);
  assert.equal(r.pedido.estado, 'cancelado');
  await new Promise((resolver) => setImmediate(resolver));
  assert.deepEqual(almacen.eventos, ['begin:1', 'commit:1']);
  const conRollback = montarServicio({ estado: 'pendiente', fallos: { crearAuditoria: [new Error('x')] } });
  await assert.rejects(cancelar(conRollback.servicio));
  await new Promise((resolver) => setImmediate(resolver));
  assert.equal(conRollback.avisos.length, 0);
});

test('composición incompleta: faltan operaciones o dependencias y el servicio no se crea', async () => {
  const { almacen } = montarServicio();
  const base = { repositorio: almacen.repositorio, repositorioInventario: almacen.repositorioInventario, autorizarPermisos: async () => [], enTransaccion: almacen.enTransaccion, ahoraSegundos: () => INICIO };
  assert.throws(() => crearCancelacionPedidoService(), TypeError);
  assert.throws(() => crearCancelacionPedidoService({ ...base, repositorioInventario: undefined }), TypeError);
  assert.throws(() => crearCancelacionPedidoService({ ...base, repositorio: { bloquearPedido: () => null } }), TypeError);
  assert.throws(() => crearCancelacionPedidoService({ ...base, autorizarPermisos: undefined }), TypeError);
  assert.throws(() => crearCancelacionPedidoService({ ...base, notificarPush: 5 }), TypeError);
  for (const maximoIntentos of [0, 11, 1.5]) assert.throws(() => crearCancelacionPedidoService({ ...base, maximoIntentos }), TypeError);
  assert.doesNotThrow(() => crearCancelacionPedidoService(base));
});

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const RUTA = '/api/admin/pedidos/5/cancelacion';

async function montarHttp(t, { permisos = [...PERMISOS_CARGA, 'pedidos.cancelar'], conInventario = true, opcionesAlmacen = {} } = {}) {
  const almacen = crearAlmacen({ estado: 'confirmado', movimientos: ventasPedido(), inventarios: [['1', 8], ['2', 2]], ...opcionesAlmacen });
  const cuentas = [
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: 'admin@example.test', password_hash: await generarHash(CLAVE_ADMIN) },
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', correo: 'usuario@example.test', password_hash: await generarHash(CLAVE_USUARIO) }
  ];
  const asignados = { lista: permisos };
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => asignados.lista },
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    listados: {},
    ...(conInventario ? { inventario: { ...almacen.repositorioInventario, listarExistencias: async () => ({ filas: [], total: 0 }), leerInventario: async () => null, listarMovimientos: async () => ({ filas: [], total: 0 }), actualizarMinimo: async () => 0, buscarPorClave: async () => null } } : {})
  };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, pedidosAdmin: { repositorio: { ...Object.fromEntries(['leerDetallesPedido', 'leerConfiguracionNegocio', 'leerProductoActivo', 'bloquearInventario', 'descontarStock', 'crearMovimientos'].map((nombre) => [nombre, async () => { throw new Error(`no-usado:${nombre}`); }])), ...almacen.repositorio }, ahoraSegundos: () => INICIO, esperar: async () => {} }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo, token, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(cuerpo !== undefined || crudo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo === undefined ? undefined : JSON.stringify(cuerpo)) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const sesion = async (ruta, correo, contrasena) => {
    const r = await pedir('POST', ruta, { cuerpo: { correo, contrasena } });
    assert.equal(r.estado, 200);
    return r.cuerpo.token;
  };
  return { pedir, almacen, asignados, cuentas, sesionAdmin: () => sesion('/api/admin/sesion', 'admin@example.test', CLAVE_ADMIN), sesionUsuario: () => sesion('/api/usuarios/sesion', 'usuario@example.test', CLAVE_USUARIO) };
}

test('HTTP: sin sesión 401, token de Usuario 401 y rol cambiado 403, siempre sin caché y sin tocar el pedido', async (t) => {
  const { pedir, sesionAdmin, sesionUsuario, cuentas, almacen } = await montarHttp(t);
  const sin = await pedir('POST', RUTA, { cuerpo: { motivo: MOTIVO } });
  assert.deepEqual([sin.estado, sin.cuerpo, sin.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store']);
  const usuario = await pedir('POST', RUTA, { token: await sesionUsuario(), cuerpo: { motivo: MOTIVO } });
  assert.deepEqual([usuario.estado, usuario.cuerpo], [401, { error: 'sesion_no_valida' }]);
  const token = await sesionAdmin();
  cuentas[0].rol = 'Usuario';
  const rol = await pedir('POST', RUTA, { token, cuerpo: { motivo: MOTIVO } });
  assert.deepEqual([rol.estado, rol.cuerpo], [403, { error: 'sin_permiso' }]);
  assert.equal(almacen.bitacora.length, 0);
  assert.equal(almacen.estado().pedido.estado, 'confirmado');
});

test('HTTP: orden de controles autenticar → cuerpo → permiso; sin pedidos.cancelar 403 y con cuerpo inválido 400 aun sin permiso', async (t) => {
  const { pedir, sesionAdmin, asignados, almacen } = await montarHttp(t, { permisos: [...PERMISOS_CARGA] });
  const token = await sesionAdmin();
  const sinPermiso = await pedir('POST', RUTA, { token, cuerpo: { motivo: MOTIVO } });
  assert.deepEqual([sinPermiso.estado, sinPermiso.cuerpo, sinPermiso.cabeceras.get('cache-control')], [403, { error: 'sin_permiso' }, 'no-store']);
  assert.equal(almacen.bitacora.length, 0);
  for (const cuerpo of [{}, { motivo: '' }, { motivo: MOTIVO, extra: true }, { motivo: 'a'.repeat(256) }]) {
    const r = await pedir('POST', RUTA, { token, cuerpo });
    assert.deepEqual([r.estado, r.cuerpo], [400, { error: 'entrada_invalida' }], JSON.stringify(cuerpo));
  }
  const sinCuerpo = await pedir('POST', RUTA, { token });
  assert.deepEqual([sinCuerpo.estado, sinCuerpo.cuerpo], [400, { error: 'entrada_invalida' }]);
  const malFormado = await pedir('POST', RUTA, { token, crudo: '{"motivo":' });
  assert.deepEqual([malFormado.estado, malFormado.cuerpo], [400, { error: 'entrada_invalida' }]);
  assert.equal(almacen.bitacora.length, 0);
  asignados.lista = [...PERMISOS_CARGA, 'pedidos.cancelar'];
  assert.equal((await pedir('POST', RUTA, { token, cuerpo: { motivo: MOTIVO } })).estado, 200);
});

test('HTTP: cancelación 200 con reposición única, repetición 200 idempotente, pedido inexistente 404 y estado no permitido 409', async (t) => {
  const { pedir, sesionAdmin, almacen } = await montarHttp(t);
  const token = await sesionAdmin();
  const primera = await pedir('POST', RUTA, { token, cuerpo: { motivo: MOTIVO } });
  assert.deepEqual([primera.estado, primera.cuerpo.idempotente, primera.cuerpo.pedido.estado, primera.cuerpo.requiere_devolucion_manual, primera.cabeceras.get('cache-control')], [200, false, 'cancelado', false, 'no-store']);
  assert.deepEqual([...almacen.estado().inventarios.entries()], [['1', 10], ['2', 3]]);
  const repetida = await pedir('POST', RUTA, { token, cuerpo: { motivo: MOTIVO } });
  assert.deepEqual([repetida.estado, repetida.cuerpo.idempotente, repetida.cabeceras.get('cache-control')], [200, true, 'no-store']);
  assert.deepEqual([...almacen.estado().inventarios.entries()], [['1', 10], ['2', 3]]);
  assert.equal(almacen.estado().movimientos.filter((m) => m.tipo === 'reversion').length, 2);
  const inexistente = await pedir('POST', '/api/admin/pedidos/99/cancelacion', { token, cuerpo: { motivo: MOTIVO } });
  assert.deepEqual([inexistente.estado, inexistente.cuerpo], [404, { error: 'no_encontrado' }]);
  const entregado = await montarHttp(t, { opcionesAlmacen: { estado: 'entregado' } });
  const r = await entregado.pedir('POST', RUTA, { token: await entregado.sesionAdmin(), cuerpo: { motivo: MOTIVO } });
  assert.deepEqual([r.estado, r.cuerpo], [409, { error: 'transicion_no_permitida' }]);
});

test('HTTP: fallo de la auditoría responde 503 no_disponible sin detalles y sin efectos; sin repositorio de inventario la ruta no existe', async (t) => {
  const fallo = await montarHttp(t, { opcionesAlmacen: { fallos: { crearAuditoria: [new Error('SQL secreto-interno')] } } });
  const r = await fallo.pedir('POST', RUTA, { token: await fallo.sesionAdmin(), cuerpo: { motivo: MOTIVO } });
  assert.deepEqual([r.estado, r.cuerpo, JSON.stringify(r.cuerpo).includes('secreto')], [503, { error: 'no_disponible' }, false]);
  assert.deepEqual([fallo.almacen.estado().pedido.estado, [...fallo.almacen.estado().inventarios.entries()]], ['confirmado', [['1', 8], ['2', 2]]]);
  const ausente = await montarHttp(t, { conInventario: false });
  const noRuta = await ausente.pedir('POST', RUTA, { token: await ausente.sesionAdmin(), cuerpo: { motivo: MOTIVO } });
  assert.deepEqual([noRuta.estado, noRuta.cuerpo], [404, { error: 'no_encontrado' }]);
});
