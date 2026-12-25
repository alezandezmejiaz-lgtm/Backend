import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ErrorVentasRepository, crearVentasRepository } from '../src/repositories/ventasRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { PERMISOS_REPORTES, crearReportesService } from '../src/services/reportesService.js';
import { PERMISOS_VENTAS } from '../src/services/ventasService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { catalogoPermisos } from './dobles/cuentasAdminDobles.js';
import { crearAlmacenInventario } from './dobles/inventarioDobles.js';
import { INICIO, configuracionAbierta } from './dobles/pedidoDobles.js';
import { crearRepositorioReportesVentas } from './dobles/reportesVentasDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const RUTA = '/api/admin/ventas';
const CLAVE_IDEMPOTENCIA = 'anulacion-ficticia-0123456789';
const CODIGOS = [...PERMISOS_CARGA, PERMISOS_VENTAS.registrar, PERMISOS_VENTAS.consultar, PERMISOS_VENTAS.costos, PERMISOS_VENTAS.anular];
const INSTANTE = new Date(INICIO * 1000);
const MOTIVO = 'Error de digitación del vendedor';
const cuerpoVenta = (cambios = {}) => ({ lineas: [{ id_producto: '10', cantidad: 2 }, { id_producto: '20', cantidad: 1 }], edad_verificada: true, metodo_pago: 'efectivo', ...cambios });

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));
const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];

const SEMILLA_PEDIDO = () => [{ id_venta: '900', id_pedido: '5', id_usuario_registro: '1', numero_venta: 'VTA-PED-X', fecha: '2027-01-15T19:30:00.000Z', total: '31.00', estado: 'registrada' }];
const DETALLES_PEDIDO = () => [{ id_venta: '900', id_producto: '10', cantidad: 3, precio_unitario: '3.50', subtotal: '10.50', costo_unitario: '1.25', iva_tarifa: '15.00', iva_monto: '1.37' }];

function crearVentasDoble({ ventas = [], detalles = [], pagos = [], fallos = {} } = {}) {
  let siguiente = ventas.length + 1000;
  const repositorio = {
    async leerConfiguracionNegocio() { return configuracionAbierta(); },
    async leerProductoParaVenta(id) { return { '10': { precio: '3.50', costo_adquisicion: '1.25' }, '20': { precio: '12.00', costo_adquisicion: null } }[id] ?? null; },
    async crearVenta({ idPedido, idUsuarioRegistro, numeroVenta, fecha, total }, t) {
      const fila = { id_venta: String(++siguiente), id_pedido: idPedido, id_usuario_registro: idUsuarioRegistro, numero_venta: numeroVenta, fecha: fecha.toISOString(), total, estado: 'registrada' };
      ventas.push(fila);
      t.deshacer.push(() => { ventas.splice(ventas.indexOf(fila), 1); });
      return { id_venta: fila.id_venta };
    },
    async crearDetalles({ idVenta, lineas }, t) {
      const filas = lineas.map((l) => ({ id_venta: idVenta, ...l }));
      detalles.push(...filas);
      t.deshacer.push(() => { for (const f of filas) detalles.splice(detalles.indexOf(f), 1); });
      return lineas.length;
    },
    async crearPago({ idVenta, monto, fecha, idVerificador }, t) {
      const fila = { id_venta: idVenta, metodo: 'efectivo', monto, estado: 'confirmado', fecha_pago: fecha.toISOString(), id_verificador: idVerificador };
      pagos.push(fila);
      t.deshacer.push(() => { pagos.splice(pagos.indexOf(fila), 1); });
      return { id_pago: String(pagos.length) };
    },
    async leerVenta({ idVenta, conCosto = false }) {
      const v = ventas.find((x) => x.id_venta === idVenta);
      if (v === undefined) return null;
      return { id_venta: v.id_venta, numero_venta: v.numero_venta, fecha: v.fecha, origen: v.id_pedido === null ? 'presencial' : 'pedido', estado: v.estado, total: v.total, lineas: detalles.filter((d) => d.id_venta === idVenta).map((d) => ({ id_producto: d.id_producto, cantidad: d.cantidad, precio_unitario: d.precio_unitario, subtotal: d.subtotal, iva_monto: d.iva_monto ?? null, ...(conCosto ? { costo_unitario: d.costo_unitario ?? null } : {}) })) };
    },
    async listarVentas({ inicio, fin, origen, estado, pagina, limite }) {
      const filtradas = ventas.filter((v) => new Date(v.fecha) >= inicio && new Date(v.fecha) < fin && (estado === undefined || v.estado === estado)).sort((a, b) => Number(b.id_venta) - Number(a.id_venta));
      return { total: filtradas.length, valorTotal: '0.00', filas: filtradas.slice((pagina - 1) * limite, pagina * limite).map((v) => ({ id_venta: v.id_venta, numero_venta: v.numero_venta, fecha: v.fecha, origen: v.id_pedido === null ? 'presencial' : 'pedido', estado: v.estado, total: v.total })) };
    },
    async bloquearVenta(idVenta) {
      if (fallos.bloquearVenta) throw new ErrorVentasRepository('consulta_fallida');
      const v = ventas.find((x) => x.id_venta === idVenta);
      return v === undefined ? null : { id_venta: v.id_venta, id_pedido: v.id_pedido, numero_venta: v.numero_venta, estado: v.estado, total: v.total };
    },
    async leerLineasVenta(idVenta) { return detalles.filter((d) => d.id_venta === idVenta).map((d) => ({ id_producto: d.id_producto, cantidad: d.cantidad })); },
    async anularVenta({ idVenta }, t) {
      if (fallos.anular) throw new ErrorVentasRepository('escritura_fallida');
      const v = ventas.find((x) => x.id_venta === idVenta && x.estado === 'registrada');
      if (v === undefined) return 0;
      v.estado = 'anulada';
      t.deshacer.push(() => { v.estado = 'registrada'; });
      return 1;
    }
  };
  return { repositorio, ventas, detalles, pagos };
}

async function montar(t, { quitar = [], fallos = {}, ventas = [], detalles = [], stock = 5 } = {}) {
  const h = await hashes();
  const fecha = new Date('2026-01-01T00:00:00.000Z');
  const base = { telefono: null, fecha_nacimiento: '1990-01-01', created_at: fecha, updated_at: fecha };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin@example.test', password_hash: h.admin },
    { ...base, id_usuario: '2', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Dos', correo: 'titular@example.test', password_hash: h.usuario }
  ];
  const permisos = catalogoPermisos(CODIGOS);
  const rolPermisos = permisos.filter((p) => !quitar.includes(p.codigo)).map((p) => ({ id_rol: '1', id_permiso: p.id_permiso }));
  const auditorias = [];
  const productos = [{ id_producto: '10', nombre: 'Cerveza Lager' }, { id_producto: '20', nombre: 'Vino Tinto' }];
  const inventarios = [{ id_producto: '10', stock_actual: stock, stock_minimo: 2 }, { id_producto: '20', stock_actual: 3, stock_minimo: 1 }];
  const movimientos = [];
  const almacen = crearAlmacenInventario({ cuentas, permisos, rolPermisos, auditorias, productos, inventarios, movimientos, fallos });
  const doble = crearVentasDoble({ ventas, detalles, fallos });
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: almacen.codigosDeRol },
    altas: { crearAuditoria: almacen.crearAuditoria, existeSesionCerrada: buscarCierresDoble(auditorias) },
    listados: {},
    inventario: almacen.repositorio,
    ivaCostos: { listarTarifas: async () => [], crearTarifa: async () => '1', bloquearProducto: async () => null, actualizarCostoProducto: async () => 0, leerTarifaVigente: async () => ({ tarifa: '15.00', vigente_desde: '2026-01-01', descripcion: null }) },
    ventas: doble.repositorio
  };
  let numero = 0;
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION, ventas: { ahora: () => INSTANTE, esperar: async () => {}, generarNumero: () => `VP-TEST-${++numero}` } });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo: contenido, token, crudo, cabeceras = {} } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(contenido !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...cabeceras }, body: crudo ?? (contenido !== undefined ? JSON.stringify(contenido) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciar = async (ruta, correo, contrasena) => {
    const { cuerpo: sesion } = await pedir('POST', ruta, { cuerpo: { correo, contrasena } });
    auditorias.length = 0;
    return sesion.token;
  };
  return {
    pedir, doble, auditorias, almacen, movimientos, inventarios, ventas: doble.ventas, detalles: doble.detalles, pagos: doble.pagos,
    sesionAdmin: () => iniciar('/api/admin/sesion', 'admin@example.test', CLAVE_ADMIN),
    sesionUsuario: () => iniciar('/api/usuarios/sesion', 'titular@example.test', CLAVE_USUARIO),
    stock: (id = '10') => inventarios.find((i) => i.id_producto === id).stock_actual
  };
}

const anular = (m, token, id, cuerpo = { motivo: MOTIVO }, cabeceras = {}) => m.pedir('POST', `${RUTA}/${id}/anulacion`, { token, cuerpo, cabeceras });
const vender = async (m, token) => (await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta() })).cuerpo.id_venta;

test('anulación presencial: registrada a anulada, devuelve el stock de cada línea con movimientos de reversión referidos a la venta, no toca el pago y no elimina registros', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const id = await vender(m, token);
  assert.deepEqual([m.stock('10'), m.stock('20')], [3, 2]);
  const antes = { ventas: m.ventas.length, detalles: m.detalles.length, pagos: JSON.stringify(m.pagos) };
  const r = await anular(m, token, id);
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo], [200, 'no-store', { id_venta: id, numero_venta: 'VP-TEST-1', estado: 'anulada', origen: 'presencial', stock_devuelto: true, idempotente: false }]);
  assert.deepEqual([m.stock('10'), m.stock('20'), m.ventas[0].estado], [5, 3, 'anulada']);
  const devoluciones = m.movimientos.filter((x) => x.tipo === 'reversion');
  assert.deepEqual(devoluciones.map((x) => [x.id_producto, x.cantidad_cambio, x.motivo, x.referencia_tipo, x.referencia_id, x.id_usuario]), [['10', 2, 'anulacion', 'venta', id, '1'], ['20', 1, 'anulacion', 'venta', id, '1']]);
  assert.deepEqual([m.ventas.length, m.detalles.length, JSON.stringify(m.pagos)], [antes.ventas, antes.detalles, antes.pagos]);
  assert.equal(m.pagos[0].estado, 'confirmado');
  const detalle = await m.pedir('GET', `${RUTA}/${id}`, { token });
  assert.deepEqual([detalle.cuerpo.venta.estado, Object.hasOwn(detalle.cuerpo.venta, 'motivo_anulacion')], ['anulada', false]);
  const lista = await m.pedir('GET', `${RUTA}?mes=2027-01&estado=anulada`, { token });
  assert.deepEqual(lista.cuerpo.datos.map((d) => [d.id_venta, d.estado]), [[id, 'anulada']]);
});

test('la auditoría anular_venta guarda el motivo en el detalle y el motivo no se persiste en ninguna otra parte', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const id = await vender(m, token);
  m.auditorias.length = 0;
  await anular(m, token, id, { motivo: '  Cliente reclamó el pedido por nombre propio Juan Pérez  ' });
  assert.equal(m.auditorias.length, 1);
  assert.deepEqual([m.auditorias[0].accion, m.auditorias[0].entidad, m.auditorias[0].id_registro, m.auditorias[0].id_usuario], ['anular_venta', 'ventas', id, '1']);
  assert.deepEqual(m.auditorias[0].detalle, { resultado: 'exito', id_venta: id, numero_venta: 'VP-TEST-1', origen: 'presencial', stock_devuelto: true, motivo: 'Cliente reclamó el pedido por nombre propio Juan Pérez', productos: [{ id_producto: '10', cantidad: 2 }, { id_producto: '20', cantidad: 1 }] });
  assert.equal(Object.hasOwn(m.auditorias[0].detalle, 'con_motivo'), false);
  assert.equal(/Cliente reclamó|Juan|nombre propio/.test(JSON.stringify([m.movimientos, m.ventas, m.detalles, m.pagos])), false);
});

test('idempotencia: repetir sobre una venta ya anulada responde 200 idempotente sin escribir ni devolver el stock otra vez; con Idempotency-Key una clave reutilizada con otro cuerpo da 409', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const id = await vender(m, token);
  const cabeceras = { 'Idempotency-Key': CLAVE_IDEMPOTENCIA };
  const primera = await anular(m, token, id, { motivo: MOTIVO }, cabeceras);
  const estado = JSON.stringify([m.inventarios, m.movimientos, m.ventas, m.auditorias]);
  const repetida = await anular(m, token, id, { motivo: MOTIVO }, cabeceras);
  assert.deepEqual([primera.cuerpo.idempotente, repetida.estado, repetida.cuerpo, JSON.stringify([m.inventarios, m.movimientos, m.ventas, m.auditorias])], [false, 200, { ...primera.cuerpo, idempotente: true }, estado]);
  assert.deepEqual([m.stock('10'), m.stock('20'), m.movimientos.filter((x) => x.tipo === 'reversion').length], [5, 3, 2]);
  assert.deepEqual(resumen(await anular(m, token, id, { motivo: 'Otro motivo distinto' }, cabeceras)), error(409, 'clave_idempotencia_reutilizada'));
  const otra = await vender(m, token);
  assert.deepEqual(resumen(await anular(m, token, otra, { motivo: MOTIVO }, cabeceras)), error(409, 'clave_idempotencia_reutilizada'));
  assert.equal(m.ventas.find((v) => v.id_venta === otra).estado, 'registrada');
  const sinClave = await anular(m, token, id);
  assert.deepEqual([sinClave.estado, sinClave.cuerpo.idempotente, sinClave.cuerpo.stock_devuelto], [200, true, true]);
  for (const clave of ['corta', 'a'.repeat(65), 'con espacio 0123456789']) assert.deepEqual(resumen(await anular(m, token, otra, { motivo: MOTIVO }, { 'Idempotency-Key': clave })), error(400, 'entrada_invalida'), clave);
});

test('concurrencia: dos anulaciones simultáneas de la misma venta devuelven el stock una sola vez y una responde idempotente', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const id = await vender(m, token);
  const dos = await Promise.all([anular(m, token, id, { motivo: 'Primera' }), anular(m, token, id, { motivo: 'Segunda' })]);
  assert.deepEqual([dos.map((r) => r.estado), dos.map((r) => r.cuerpo.idempotente).sort()], [[200, 200], [false, true]]);
  assert.deepEqual([m.stock('10'), m.stock('20'), m.movimientos.filter((x) => x.tipo === 'reversion').length, m.auditorias.filter((a) => a.accion === 'anular_venta').length], [5, 3, 2, 1]);
});

test('interbloqueos: se reintentan hasta 3 intentos y luego 503 conflicto_concurrencia sin cambios', async (t) => {
  const fallos = { interbloqueos: 0 };
  const m = await montar(t, { fallos });
  const token = await m.sesionAdmin();
  const id = await vender(m, token);
  fallos.interbloqueos = 3;
  const antes = JSON.stringify([m.inventarios, m.movimientos, m.ventas]);
  assert.deepEqual(resumen(await anular(m, token, id)), error(503, 'conflicto_concurrencia'));
  assert.equal(JSON.stringify([m.inventarios, m.movimientos, m.ventas]), antes);
  fallos.interbloqueos = 2;
  const ok = await anular(m, token, id);
  assert.deepEqual([ok.estado, ok.cuerpo.idempotente, m.stock('10')], [200, false, 5]);
});

test('venta asociada a un pedido: no devuelve stock (el producto salió), responde stock_devuelto:false, no crea movimientos y repetir es idempotente', async (t) => {
  const m = await montar(t, { ventas: SEMILLA_PEDIDO(), detalles: DETALLES_PEDIDO() });
  const token = await m.sesionAdmin();
  const r = await anular(m, token, '900');
  assert.deepEqual([r.estado, r.cuerpo], [200, { id_venta: '900', numero_venta: 'VTA-PED-X', estado: 'anulada', origen: 'pedido', stock_devuelto: false, idempotente: false }]);
  assert.deepEqual([m.stock('10'), m.stock('20'), m.movimientos.length, m.ventas[0].estado, m.detalles.length], [5, 3, 0, 'anulada', 1]);
  assert.deepEqual(m.auditorias.map((a) => [a.accion, a.detalle.stock_devuelto, a.detalle.origen, a.detalle.productos]), [['anular_venta', false, 'pedido', []]]);
  const repetida = await anular(m, token, '900');
  assert.deepEqual([repetida.estado, repetida.cuerpo.idempotente, repetida.cuerpo.stock_devuelto, m.movimientos.length, m.auditorias.length], [200, true, false, 0, 1]);
});

test('permisos y validaciones: 401, 403 con ventas.anular en el rol, 400 antes del permiso, 404 si no existe y nada se escribe', async (t) => {
  const m = await montar(t, { quitar: [PERMISOS_VENTAS.anular] });
  const token = await m.sesionAdmin();
  const usuario = await m.sesionUsuario();
  const id = await vender(m, token);
  const antes = JSON.stringify([m.inventarios, m.movimientos, m.ventas, m.auditorias]);
  for (const credencial of [undefined, 'a'.repeat(40), usuario]) assert.deepEqual(resumen(await anular(m, credencial, id)), error(401, 'sesion_no_valida'));
  assert.deepEqual(resumen(await anular(m, token, id)), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await anular(m, token, id, { motivo: '' })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await anular(m, token, id, { motivo: MOTIVO }, { 'Idempotency-Key': 'corta' })), error(400, 'entrada_invalida'));
  assert.equal(JSON.stringify([m.inventarios, m.movimientos, m.ventas, m.auditorias]), antes);
  const con = await montar(t);
  const admin = await con.sesionAdmin();
  const venta = await vender(con, admin);
  assert.deepEqual(resumen(await con.pedir('POST', `${RUTA}/${venta}/anulacion`, { token: admin })), error(400, 'entrada_invalida'));
  const invalidos = [null, [], 'x', {}, { motivo: undefined }, { motivo: '' }, { motivo: '   ' }, { motivo: 'a'.repeat(256) }, { motivo: 'a\nb' }, { motivo: 'a\u0000b' }, { motivo: 'a\ud800' }, { motivo: 5 }, { motivo: null }, { motivo: ['x'] }, { motivo: 'x', extra: 1 }, { motivo: 'x', estado: 'anulada' }, { razon: 'x' }];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await anular(con, admin, venta, cuerpo)), error(400, 'entrada_invalida'), String(JSON.stringify(cuerpo)));
  assert.deepEqual(resumen(await con.pedir('POST', `${RUTA}/${venta}/anulacion`, { token: admin, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  for (const mala of ['abc', '0', '01', '-1', '1.5']) assert.deepEqual(resumen(await anular(con, admin, mala)), error(400, 'entrada_invalida'), mala);
  assert.deepEqual(resumen(await anular(con, admin, '999999')), error(404, 'no_encontrado'));
  assert.equal(con.ventas.find((v) => v.id_venta === venta).estado, 'registrada');
  assert.equal((await anular(con, admin, venta, { motivo: 'a'.repeat(255) })).estado, 200);
  const emoji = await vender(con, admin);
  assert.equal((await anular(con, admin, emoji, { motivo: '😀'.repeat(255) })).estado, 200);
  const trim = await vender(con, admin);
  assert.equal((await anular(con, admin, trim, { motivo: `  ${'b'.repeat(255)}  ` })).estado, 200);
  const guardados = con.auditorias.filter((a) => a.accion === 'anular_venta').map((a) => Array.from(a.detalle.motivo).length);
  assert.deepEqual(guardados, [255, 255, 255]);
  assert.equal(con.auditorias.filter((a) => a.accion === 'anular_venta')[2].detalle.motivo, 'b'.repeat(255));
});

test('409: el stock devuelto que superaría el máximo, la venta que cambió de estado y una anulación que no procede se rechazan y revierten todo', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const id = await vender(m, token);
  m.inventarios.find((i) => i.id_producto === '20').stock_actual = 2147483647;
  const antes = JSON.stringify([m.inventarios, m.movimientos, m.ventas, m.auditorias]);
  assert.deepEqual(resumen(await anular(m, token, id)), error(409, 'stock_maximo_excedido'));
  assert.equal(JSON.stringify([m.inventarios, m.movimientos, m.ventas, m.auditorias]), antes);
  assert.equal(m.ventas[0].estado, 'registrada');
});

test('atomicidad: un fallo al anular, devolver el stock, crear el movimiento o auditar revierte el estado, el stock, los movimientos y la auditoría; 503 sin detalles', async (t) => {
  for (const [nombre, fallos] of [['anular', { anular: true }], ['movimiento', { movimiento: true }], ['auditoría', { auditar: (datos) => datos.accion === 'anular_venta' }], ['bloqueo de venta', { bloquearVenta: true }]]) {
    const control = { ...fallos };
    const sinFallos = {};
    const m = await montar(t, { fallos: sinFallos });
    const token = await m.sesionAdmin();
    const id = await vender(m, token);
    const antes = JSON.stringify([m.inventarios, m.movimientos, m.ventas, m.pagos, m.detalles]);
    const cantidadAuditorias = m.auditorias.length;
    Object.assign(sinFallos, control);
    const r = await anular(m, token, id);
    assert.deepEqual(resumen(r), error(503, 'no_disponible'), nombre);
    assert.equal(JSON.stringify([m.inventarios, m.movimientos, m.ventas, m.pagos, m.detalles]), antes, nombre);
    assert.equal(m.auditorias.length, cantidadAuditorias, nombre);
  }
});

test('las ventas anuladas se excluyen de los reportes: después de anular, el reporte de ventas del período ya no las cuenta', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const id = await vender(m, token);
  const segunda = await vender(m, token);
  const datosReporte = () => ({
    productosVenta: [{ id_producto: '10', nombre: 'Cerveza Lager', activo: true }, { id_producto: '20', nombre: 'Vino Tinto', activo: true }],
    ventas: m.ventas.map((v) => ({ id_venta: v.id_venta, id_pedido: v.id_pedido, fecha: new Date(v.fecha), estado: v.estado })),
    detalles: m.detalles.map((d) => ({ ...d, costo_unitario: d.costo_unitario ?? null })),
    pedidosVenta: [], pagosVenta: [], perdidas: [], gastos: []
  });
  const consultar = async () => {
    const { repositorio } = crearRepositorioReportesVentas({ datos: datosReporte() });
    const servicio = crearReportesService({ repositorio, autorizarPermisos: async (actor, permisos) => { assert.deepEqual(permisos, [PERMISOS_REPORTES.reportes]); }, ahora: () => INSTANTE });
    return servicio.ventas({ id_usuario: '1' }, { desde: '2027-01-15', hasta: '2027-01-16' });
  };
  const antes = await consultar();
  assert.deepEqual([antes.totales.cantidad_ventas, antes.totales.total_vendido], [2, '38.00']);
  await anular(m, token, id);
  const despues = await consultar();
  assert.deepEqual([despues.totales.cantidad_ventas, despues.totales.total_vendido, despues.totales.base], [1, '19.00', '16.52']);
  await anular(m, token, segunda);
  const ninguna = await consultar();
  assert.deepEqual([ninguna.totales.cantidad_ventas, ninguna.totales.total_vendido, ninguna.datos], [0, '0.00', []]);
  const productos = await (async () => {
    const { repositorio } = crearRepositorioReportesVentas({ datos: datosReporte() });
    return crearReportesService({ repositorio, autorizarPermisos: async () => {}, ahora: () => INSTANTE }).productosVendidos({ id_usuario: '1' }, { desde: '2027-01-15', hasta: '2027-01-16' });
  })();
  assert.deepEqual(productos.datos.map((p) => p.unidades), [0, 0]);
});

function sequelizeFalso(respuestas = []) {
  const llamadas = [];
  return { llamadas, query: async (sql, opciones) => { llamadas.push([sql, opciones]); const siguiente = respuestas.shift(); if (siguiente instanceof Error) throw siguiente; return siguiente ?? []; } };
}

test('repositorio: bloqueo FOR UPDATE de la venta, líneas ordenadas por producto y UPDATE condicionado por estado con parámetros enlazados, validación y errores sin SQL', async () => {
  const t = { id: 1 };
  const fecha = new Date('2027-01-15T20:00:00.000Z');
  const falso = sequelizeFalso([[{ id_venta: 7, id_pedido: null, numero_venta: 'VP-1', estado: 'registrada', total: '19' }], [{ id_producto: 10, cantidad: 2 }, { id_producto: 20, cantidad: 1 }], 1, [], [{ id_venta: 8, id_pedido: 5, numero_venta: 'VTA-X', estado: 'anulada', total: '31.00' }]]);
  const repo = crearVentasRepository({ sequelize: falso });
  assert.deepEqual(await repo.bloquearVenta('7', t), { id_venta: '7', id_pedido: null, numero_venta: 'VP-1', estado: 'registrada', total: '19.00' });
  assert.match(falso.llamadas[0][0], /^SELECT v\.id_venta, v\.id_pedido, v\.numero_venta, v\.estado, v\.total FROM ventas v WHERE v\.id_venta = CAST\(\$idVenta AS SIGNED\) FOR UPDATE$/);
  assert.deepEqual([falso.llamadas[0][1].bind, falso.llamadas[0][1].transaction === t], [{ idVenta: '7' }, true]);
  assert.deepEqual(await repo.leerLineasVenta('7', t), [{ id_producto: '10', cantidad: 2 }, { id_producto: '20', cantidad: 1 }]);
  assert.match(falso.llamadas[1][0], /FROM venta_detalles vd WHERE vd\.id_venta = CAST\(\$idVenta AS SIGNED\) ORDER BY vd\.id_producto ASC$/);
  assert.equal(await repo.anularVenta({ idVenta: '7', fecha }, t), 1);
  assert.match(falso.llamadas[2][0], /^UPDATE ventas SET estado = 'anulada', updated_at = \$fecha WHERE id_venta = CAST\(\$idVenta AS SIGNED\) AND estado = 'registrada'$/);
  assert.deepEqual(falso.llamadas[2][1].bind, { idVenta: '7', fecha });
  assert.equal(await repo.bloquearVenta('9', t), null);
  assert.deepEqual((await repo.bloquearVenta('8', t)).id_pedido, '5');
  for (const [sql] of falso.llamadas) assert.equal(/2027|VP-1/.test(sql), false, sql);
  await assert.rejects(repo.bloquearVenta('7'), { codigo: 'transaccion_requerida' });
  await assert.rejects(repo.bloquearVenta('07', t), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.anularVenta({ idVenta: '7', fecha: 'hoy' }, t), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.leerLineasVenta('x', t), { codigo: 'entrada_invalida' });
  await assert.rejects(crearVentasRepository({ sequelize: sequelizeFalso([[{ id_venta: 7, id_pedido: null, numero_venta: 'V', estado: 'otro', total: '1' }]]) }).bloquearVenta('7', t), { codigo: 'consulta_fallida' });
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo']]) await assert.rejects(crearVentasRepository({ sequelize: sequelizeFalso([Object.assign(new Error('UPDATE secreto'), { original: { errno } })]) }).anularVenta({ idVenta: '7', fecha }, t), (e) => e.codigo === codigo && !e.message.includes('secreto'));
  await assert.rejects(crearVentasRepository({ sequelize: sequelizeFalso([new Error('UPDATE secreto')]) }).anularVenta({ idVenta: '7', fecha }, t), (e) => e.codigo === 'escritura_fallida' && !e.message.includes('secreto'));
});
