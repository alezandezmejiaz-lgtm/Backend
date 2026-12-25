import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ErrorVentasRepository, crearVentasRepository } from '../src/repositories/ventasRepository.js';
import { ErrorAdministracion } from '../src/services/administracionService.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { crearGestionPedidoService } from '../src/services/pedidoGestionService.js';
import { PERMISOS_VENTAS, crearVentasService, numeroVentaPresencial } from '../src/services/ventasService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { catalogoPermisos } from './dobles/cuentasAdminDobles.js';
import { crearAlmacenInventario } from './dobles/inventarioDobles.js';
import { INICIO, configuracionAbierta } from './dobles/pedidoDobles.js';
import { pagoBase, pedidoBase } from './dobles/confirmacionDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const RUTA = '/api/admin/ventas';
const CLAVE_IDEMPOTENCIA = 'venta-ficticia-0123456789';
const CODIGOS = [...PERMISOS_CARGA, PERMISOS_VENTAS.registrar, PERMISOS_VENTAS.consultar, PERMISOS_VENTAS.costos, PERMISOS_VENTAS.anular];
const INSTANTE = new Date(INICIO * 1000);
const cuerpoVenta = (cambios = {}) => ({ lineas: [{ id_producto: '10', cantidad: 2 }, { id_producto: '20', cantidad: 1 }], edad_verificada: true, metodo_pago: 'efectivo', ...cambios });

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));
const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];

const catalogoBase = () => new Map([
  ['10', { precio: '3.50', costo: '1.25', activo: true }],
  ['20', { precio: '12.00', costo: null, activo: true }],
  ['30', { precio: '1.00', costo: '0.50', activo: false }],
  ['50', { precio: '2.00', costo: '1.00', activo: true }],
  ['60', { precio: '0.00', costo: null, activo: true }],
  ['70', { precio: '9999999999.99', costo: null, activo: true }]
]);
const inventariosBase = (stock = 5) => [
  { id_producto: '10', stock_actual: stock, stock_minimo: 2 },
  { id_producto: '20', stock_actual: 3, stock_minimo: 1 },
  { id_producto: '30', stock_actual: 9, stock_minimo: 1 },
  { id_producto: '50', stock_actual: 1, stock_minimo: 0 },
  { id_producto: '60', stock_actual: 5, stock_minimo: 0 },
  { id_producto: '70', stock_actual: 5, stock_minimo: 0 }
];

function crearVentasDoble({ catalogo = catalogoBase(), ventas = [], detalles = [], pagos = [], configuracion = configuracionAbierta(), fallos = {} } = {}) {
  let siguiente = ventas.length;
  const estado = { configuracion };
  const repositorio = {
    async leerConfiguracionNegocio() {
      if (fallos.config) throw new ErrorVentasRepository('consulta_fallida');
      return estado.configuracion;
    },
    async leerProductoParaVenta(id) {
      const p = catalogo.get(id);
      return p === undefined || !p.activo ? null : { precio: p.precio, costo_adquisicion: p.costo ?? null };
    },
    async crearVenta({ idPedido, idUsuarioRegistro, numeroVenta, fecha, total }, t) {
      if (fallos.duplicados > 0) {
        fallos.duplicados -= 1;
        throw new ErrorVentasRepository('duplicado');
      }
      if (fallos.venta) throw new ErrorVentasRepository('escritura_fallida');
      if (ventas.some((v) => v.numero_venta === numeroVenta || (idPedido !== null && v.id_pedido === idPedido))) throw new ErrorVentasRepository('duplicado');
      const fila = { id_venta: String(++siguiente), id_pedido: idPedido, id_usuario_registro: idUsuarioRegistro, numero_venta: numeroVenta, fecha: fecha.toISOString(), total, estado: 'registrada' };
      ventas.push(fila);
      t.deshacer.push(() => { ventas.splice(ventas.indexOf(fila), 1); });
      return { id_venta: fila.id_venta };
    },
    async crearDetalles({ idVenta, lineas, fecha }, t) {
      if (fallos.detalles) throw new ErrorVentasRepository('escritura_fallida');
      const filas = lineas.map((l) => ({ id_venta: idVenta, ...l }));
      detalles.push(...filas);
      t.deshacer.push(() => { for (const f of filas) detalles.splice(detalles.indexOf(f), 1); });
      return lineas.length;
    },
    async crearPago({ idVenta, monto, fecha, idVerificador }, t) {
      if (fallos.pago) throw new ErrorVentasRepository('escritura_fallida');
      const fila = { id_venta: idVenta, id_pedido: null, metodo: 'efectivo', monto, estado: 'confirmado', fecha_pago: fecha.toISOString(), id_verificador: idVerificador };
      pagos.push(fila);
      t.deshacer.push(() => { pagos.splice(pagos.indexOf(fila), 1); });
      return { id_pago: String(pagos.length) };
    },
    async leerVenta({ idVenta, conCosto = false }) {
      const v = ventas.find((x) => x.id_venta === idVenta);
      if (v === undefined) return null;
      return { id_venta: v.id_venta, numero_venta: v.numero_venta, fecha: v.fecha, origen: v.id_pedido === null ? 'presencial' : 'pedido', estado: v.estado, total: v.total, lineas: detalles.filter((d) => d.id_venta === idVenta).map((d) => ({ id_producto: d.id_producto, cantidad: d.cantidad, precio_unitario: d.precio_unitario, subtotal: d.subtotal, iva_monto: d.iva_monto ?? null, ...(conCosto ? { costo_unitario: d.costo_unitario ?? null } : {}) })) };
    },
    async bloquearVenta(idVenta) {
      const v = ventas.find((x) => x.id_venta === idVenta);
      return v === undefined ? null : { id_venta: v.id_venta, id_pedido: v.id_pedido, numero_venta: v.numero_venta, estado: v.estado, total: v.total };
    },
    async leerLineasVenta(idVenta) {
      return detalles.filter((d) => d.id_venta === idVenta).map((d) => ({ id_producto: d.id_producto, cantidad: d.cantidad }));
    },
    async anularVenta({ idVenta }, t) {
      const v = ventas.find((x) => x.id_venta === idVenta && x.estado === 'registrada');
      if (v === undefined) return 0;
      v.estado = 'anulada';
      t.deshacer.push(() => { v.estado = 'registrada'; });
      return 1;
    },
    async listarVentas({ inicio, fin, origen, estado: estadoVenta, pagina, limite }) {
      if (fallos.lectura) throw new ErrorVentasRepository('consulta_fallida');
      const filtradas = ventas.filter((v) => new Date(v.fecha) >= inicio && new Date(v.fecha) < fin && (origen === undefined || (origen === 'pedido') === (v.id_pedido !== null)) && (estadoVenta === undefined || v.estado === estadoVenta)).sort((a, b) => Number(b.id_venta) - Number(a.id_venta));
      const centimos = filtradas.reduce((suma, v) => suma + BigInt(v.total.replace('.', '')), 0n);
      const texto = String(centimos).padStart(3, '0');
      return { total: filtradas.length, valorTotal: `${texto.slice(0, -2)}.${texto.slice(-2)}`, filas: filtradas.slice((pagina - 1) * limite, pagina * limite).map((v) => ({ id_venta: v.id_venta, numero_venta: v.numero_venta, fecha: v.fecha, origen: v.id_pedido === null ? 'presencial' : 'pedido', estado: v.estado, total: v.total })) };
    }
  };
  return { repositorio, ventas, detalles, pagos, estado, catalogo };
}

async function montar(t, { conVentas = true, quitar = [], fallos = {}, stock = 5, tarifas = [{ vigente_desde: '2026-01-01', tarifa: '15.00' }], ventas = [], detalles = [], configuracion, instante = INSTANTE } = {}) {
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
  const inventarios = inventariosBase(stock);
  const movimientos = [];
  const almacen = crearAlmacenInventario({ cuentas, permisos, rolPermisos, auditorias, productos, inventarios, movimientos, fallos });
  const doble = crearVentasDoble({ ventas, detalles, configuracion: configuracion ?? configuracionAbierta(), fallos });
  const reloj = { valor: instante };
  let numero = 0;
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: almacen.codigosDeRol },
    altas: { crearAuditoria: almacen.crearAuditoria, existeSesionCerrada: buscarCierresDoble(auditorias) },
    listados: {},
    inventario: almacen.repositorio,
    ivaCostos: { listarTarifas: async () => [], crearTarifa: async () => '1', bloquearProducto: async () => null, actualizarCostoProducto: async () => 0, leerTarifaVigente: async (dia) => [...tarifas].filter((f) => f.vigente_desde <= dia).sort((a, b) => (a.vigente_desde < b.vigente_desde ? 1 : -1))[0] ?? null },
    ...(conVentas ? { ventas: doble.repositorio } : {})
  };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION, ventas: { ahora: () => reloj.valor, esperar: async () => {}, generarNumero: () => `VP-TEST-${++numero}` } });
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
    pedir, reloj, doble, ventas: doble.ventas, detalles: doble.detalles, pagos: doble.pagos, auditorias, almacen, movimientos, inventarios, catalogo: doble.catalogo,
    sesionAdmin: () => iniciar('/api/admin/sesion', 'admin@example.test', CLAVE_ADMIN),
    sesionUsuario: () => iniciar('/api/usuarios/sesion', 'titular@example.test', CLAVE_USUARIO),
    stock: (id = '10') => inventarios.find((i) => i.id_producto === id).stock_actual
  };
}

const intacto = (m) => [m.ventas.length, m.detalles.length, m.pagos.length, m.movimientos.length, m.auditorias.length];

test('venta presencial: descuenta el stock una vez, toma precio vigente, calcula IVA y costo históricos, crea venta, detalles, movimientos tipo venta, pago confirmado y auditoría sin datos personales', async (t) => {
  const m = await montar(t);
  const r = await m.pedir('POST', RUTA, { token: await m.sesionAdmin(), cuerpo: cuerpoVenta() });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [201, 'no-store']);
  assert.deepEqual(r.cuerpo, { id_venta: '1', numero_venta: 'VP-TEST-1', fecha: '2027-01-15T20:00:00.000Z', lineas: [{ id_producto: '10', cantidad: 2, precio_unitario: '3.50', subtotal: '7.00' }, { id_producto: '20', cantidad: 1, precio_unitario: '12.00', subtotal: '12.00' }], total: '19.00', repetida: false });
  assert.equal(/costo|iva/.test(JSON.stringify(r.cuerpo)), false);
  assert.deepEqual([m.stock('10'), m.stock('20')], [3, 2]);
  assert.deepEqual(m.ventas, [{ id_venta: '1', id_pedido: null, id_usuario_registro: '1', numero_venta: 'VP-TEST-1', fecha: '2027-01-15T20:00:00.000Z', total: '19.00', estado: 'registrada' }]);
  assert.deepEqual(m.detalles, [
    { id_venta: '1', id_producto: '10', cantidad: 2, precio_unitario: '3.50', subtotal: '7.00', costo_unitario: '1.25', iva_tarifa: '15.00', iva_monto: '0.91' },
    { id_venta: '1', id_producto: '20', cantidad: 1, precio_unitario: '12.00', subtotal: '12.00', costo_unitario: null, iva_tarifa: '15.00', iva_monto: '1.57' }
  ]);
  assert.deepEqual(m.movimientos.map((x) => [x.id_producto, x.tipo, x.cantidad_cambio, x.motivo, x.referencia_tipo, x.referencia_id, x.id_usuario]), [['10', 'venta', -2, 'venta_presencial', 'venta', '1', '1'], ['20', 'venta', -1, 'venta_presencial', 'venta', '1', '1']]);
  assert.deepEqual(m.pagos, [{ id_venta: '1', id_pedido: null, metodo: 'efectivo', monto: '19.00', estado: 'confirmado', fecha_pago: '2027-01-15T20:00:00.000Z', id_verificador: '1' }]);
  assert.equal(m.auditorias.length, 1);
  assert.deepEqual([m.auditorias[0].accion, m.auditorias[0].entidad, m.auditorias[0].id_registro, m.auditorias[0].id_usuario, m.auditorias[0].detalle], ['registrar_venta', 'ventas', '1', '1', { resultado: 'exito', id_venta: '1', numero_venta: 'VP-TEST-1', total: '19.00', productos: [{ id_producto: '10', cantidad: 2 }, { id_producto: '20', cantidad: 1 }] }]);
  assert.equal(/admin@example|Admin Uno|correo|nombre_completo|telefono/.test(JSON.stringify(m.auditorias)), false);
});

test('venta presencial sin tarifa vigente deja IVA NULL, sin costo deja costo NULL y la tarifa se elige por el día de Ecuador', async (t) => {
  const sinTarifa = await montar(t, { tarifas: [] });
  assert.equal((await sinTarifa.pedir('POST', RUTA, { token: await sinTarifa.sesionAdmin(), cuerpo: cuerpoVenta() })).estado, 201);
  assert.deepEqual(sinTarifa.detalles.map((d) => [d.iva_tarifa, d.iva_monto, d.costo_unitario]), [[null, null, '1.25'], [null, null, null]]);
  const futura = await montar(t, { tarifas: [{ vigente_desde: '2027-01-16', tarifa: '15.00' }, { vigente_desde: '2026-01-01', tarifa: '12.00' }] });
  await futura.pedir('POST', RUTA, { token: await futura.sesionAdmin(), cuerpo: cuerpoVenta({ lineas: [{ id_producto: '20', cantidad: 1 }] }) });
  assert.deepEqual(futura.detalles.map((d) => [d.iva_tarifa, d.iva_monto]), [['12.00', '1.29']]);
});

test('stock: el descuento no deja stock negativo, el stock exacto alcanza y la última unidad la gana una sola de dos ventas simultáneas', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  assert.deepEqual(resumen(await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta({ lineas: [{ id_producto: '10', cantidad: 6 }] }) })), error(409, 'stock_insuficiente'));
  assert.deepEqual([intacto(m), m.stock()], [[0, 0, 0, 0, 0], 5]);
  assert.equal((await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta({ lineas: [{ id_producto: '10', cantidad: 5 }] }) })).estado, 201);
  assert.equal(m.stock(), 0);
  assert.deepEqual(resumen(await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta({ lineas: [{ id_producto: '10', cantidad: 1 }] }) })), error(409, 'stock_insuficiente'));
  const ultima = await montar(t);
  const tokenUltima = await ultima.sesionAdmin();
  const dos = await Promise.all(['venta-ficticia-aaaaaaaaaa', 'venta-ficticia-bbbbbbbbbb'].map((clave) => ultima.pedir('POST', RUTA, { token: tokenUltima, cuerpo: cuerpoVenta({ lineas: [{ id_producto: '50', cantidad: 1 }] }), cabeceras: { 'Idempotency-Key': clave } })));
  assert.deepEqual(dos.map((r) => r.estado).sort(), [201, 409]);
  assert.deepEqual(dos.find((r) => r.estado === 409).cuerpo, { error: 'stock_insuficiente' });
  assert.deepEqual([ultima.stock('50'), ultima.ventas.length, ultima.pagos.length, ultima.movimientos.length], [0, 1, 1, 1]);
});

test('productos inactivos o inexistentes dan 409 producto_no_disponible; precio cero o total fuera de DECIMAL(12,2) dan 409 total_no_valido; nada se escribe', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  for (const [lineas, codigo] of [[[{ id_producto: '10', cantidad: 1 }, { id_producto: '30', cantidad: 1 }], 'producto_no_disponible'], [[{ id_producto: '999', cantidad: 1 }], 'producto_no_disponible'], [[{ id_producto: '60', cantidad: 1 }], 'total_no_valido'], [[{ id_producto: '70', cantidad: 2 }], 'total_no_valido']]) {
    assert.deepEqual(resumen(await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta({ lineas }) })), error(409, codigo), JSON.stringify(lineas));
    assert.deepEqual([intacto(m), m.stock('10'), m.stock('30'), m.stock('60'), m.stock('70')], [[0, 0, 0, 0, 0], 5, 9, 5, 5]);
  }
});

test('horario oficial: abre a las 00:00 de Ecuador, cierra a las 24:00, domingo cerrado y configuración ausente o inválida da 409 fuera_de_horario sin escribir', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const pedirEn = async (instante) => { m.reloj.valor = new Date(instante); return m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta({ lineas: [{ id_producto: '50', cantidad: 1 }] }) }); };
  for (const cerrado of ['2027-01-17T05:00:00.000Z', '2027-01-17T20:00:00.000Z', '2027-01-18T04:59:59.000Z']) {
    assert.deepEqual(resumen(await pedirEn(cerrado)), error(409, 'fuera_de_horario'), cerrado);
    assert.deepEqual([intacto(m), m.stock('50')], [[0, 0, 0, 0, 0], 1], cerrado);
  }
  for (const abierto of ['2027-01-15T05:00:00.000Z', '2027-01-15T18:59:59.000Z', '2027-01-16T05:00:00.000Z', '2027-01-18T05:00:00.000Z']) {
    const otro = await montar(t);
    otro.reloj.valor = new Date(abierto);
    assert.equal((await otro.pedir('POST', RUTA, { token: await otro.sesionAdmin(), cuerpo: cuerpoVenta({ lineas: [{ id_producto: '50', cantidad: 1 }] }) })).estado, 201, abierto);
  }
  assert.equal((await pedirEn('2027-01-15T19:00:00.000Z')).estado, 201);
  const ultimoSegundo = await montar(t);
  ultimoSegundo.reloj.valor = new Date('2027-01-16T04:59:59.000Z');
  assert.equal((await ultimoSegundo.pedir('POST', RUTA, { token: await ultimoSegundo.sesionAdmin(), cuerpo: cuerpoVenta() })).estado, 201);
  for (const configuracion of [null, { horarios_json: 'x', modalidades_json: {}, metodos_pago_json: {} }, { horarios_json: { zona: 'Otra/Zona', dias: [] }, modalidades_json: {}, metodos_pago_json: {} }]) {
    const sin = await montar(t, { configuracion: configuracion ?? undefined });
    if (configuracion === null) sin.doble.estado.configuracion = null;
    assert.deepEqual(resumen(await sin.pedir('POST', RUTA, { token: await sin.sesionAdmin(), cuerpo: cuerpoVenta() })), error(409, 'fuera_de_horario'));
    assert.deepEqual(intacto(sin), [0, 0, 0, 0, 0]);
  }
  const roto = await montar(t, { fallos: { config: true } });
  assert.deepEqual(resumen(await roto.pedir('POST', RUTA, { token: await roto.sesionAdmin(), cuerpo: cuerpoVenta() })), error(503, 'no_disponible'));
});

test('edad: sin edad_verificada o con false responde 422 edad_no_verificada sin escribir; el permiso se comprueba antes y el cuerpo inválido da 400 antes del permiso', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const sinEdad = { lineas: [{ id_producto: '10', cantidad: 1 }], metodo_pago: 'efectivo' };
  assert.deepEqual(resumen(await m.pedir('POST', RUTA, { token, cuerpo: sinEdad })), error(422, 'edad_no_verificada'));
  assert.deepEqual(resumen(await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta({ edad_verificada: false }) })), error(422, 'edad_no_verificada'));
  assert.deepEqual([intacto(m), m.stock()], [[0, 0, 0, 0, 0], 5]);
  const sinPermiso = await montar(t, { quitar: [PERMISOS_VENTAS.registrar] });
  const tokenSin = await sinPermiso.sesionAdmin();
  assert.deepEqual(resumen(await sinPermiso.pedir('POST', RUTA, { token: tokenSin, cuerpo: sinEdad })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await sinPermiso.pedir('POST', RUTA, { token: tokenSin, cuerpo: cuerpoVenta() })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await sinPermiso.pedir('POST', RUTA, { token: tokenSin, cuerpo: cuerpoVenta({ metodo_pago: 'banca_movil' }) })), error(400, 'entrada_invalida'));
  assert.deepEqual([intacto(sinPermiso), sinPermiso.almacen.contadores.bloqueos], [[0, 0, 0, 0, 0], 0]);
});

test('validaciones del cuerpo cerrado: líneas de 1 a 30 con productos distintos, cantidad entera de 1 a 999, método efectivo, sin campos ajenos y cabecera de idempotencia con el patrón', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const treintaYUna = Array.from({ length: 31 }, (_, i) => ({ id_producto: String(i + 1), cantidad: 1 }));
  const invalidos = [undefined, [], 'x', null, {}, { metodo_pago: 'efectivo' }, { lineas: [{ id_producto: '10', cantidad: 1 }] },
    cuerpoVenta({ lineas: [] }), cuerpoVenta({ lineas: 'x' }), cuerpoVenta({ lineas: null }), cuerpoVenta({ lineas: treintaYUna }),
    cuerpoVenta({ lineas: [{ id_producto: '10', cantidad: 1 }, { id_producto: '10', cantidad: 2 }] }),
    cuerpoVenta({ lineas: [{ id_producto: '10', cantidad: 0 }] }), cuerpoVenta({ lineas: [{ id_producto: '10', cantidad: 1000 }] }), cuerpoVenta({ lineas: [{ id_producto: '10', cantidad: -1 }] }), cuerpoVenta({ lineas: [{ id_producto: '10', cantidad: 1.5 }] }), cuerpoVenta({ lineas: [{ id_producto: '10', cantidad: '2' }] }), cuerpoVenta({ lineas: [{ id_producto: '10', cantidad: null }] }),
    cuerpoVenta({ lineas: [{ id_producto: 10, cantidad: 1 }] }), cuerpoVenta({ lineas: [{ id_producto: '010', cantidad: 1 }] }), cuerpoVenta({ lineas: [{ id_producto: 'x', cantidad: 1 }] }), cuerpoVenta({ lineas: [{ id_producto: '0', cantidad: 1 }] }),
    cuerpoVenta({ lineas: [{ id_producto: '10' }] }), cuerpoVenta({ lineas: [{ cantidad: 1 }] }), cuerpoVenta({ lineas: [{ id_producto: '10', cantidad: 1, precio_unitario: '0.01' }] }), cuerpoVenta({ lineas: [null] }), cuerpoVenta({ lineas: [[]] }),
    cuerpoVenta({ metodo_pago: 'banca_movil' }), cuerpoVenta({ metodo_pago: 'Efectivo' }), cuerpoVenta({ metodo_pago: null }), { lineas: [{ id_producto: '10', cantidad: 1 }], edad_verificada: true },
    cuerpoVenta({ edad_verificada: 'si' }), cuerpoVenta({ edad_verificada: 1 }), cuerpoVenta({ edad_verificada: null }),
    cuerpoVenta({ total: '1.00' }), cuerpoVenta({ id_usuario: '9' }), cuerpoVenta({ precio: '0.01' }), cuerpoVenta({ fecha: '2027-01-01' }), cuerpoVenta({ id_pedido: '5' })];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await m.pedir('POST', RUTA, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await m.pedir('POST', RUTA, { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.equal((await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta({ lineas: [{ id_producto: '10', cantidad: 1 }], extra: 'x'.repeat(5000) }) })).estado, 413);
  for (const clave of ['corta', 'a'.repeat(65), 'con espacio 0123456789', 'ñ'.repeat(16)]) assert.deepEqual(resumen(await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta(), cabeceras: { 'Idempotency-Key': clave } })), error(400, 'entrada_invalida'), clave);
  assert.deepEqual([intacto(m), m.stock()], [[0, 0, 0, 0, 0], 5]);
  const treinta = Array.from({ length: 30 }, (_, i) => ({ id_producto: '10', cantidad: 1 })).slice(0, 1);
  assert.equal((await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta({ lineas: treinta.map((l) => ({ ...l, cantidad: 999 })) }) })).estado, 409);
});

test('autenticación y rutas: 401 sin credencial, token inválido o de Usuario en las tres rutas; sin repositorio de ventas las rutas no existen; no hay edición ni borrado y la anulación solo existe como POST /:id/anulacion', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const usuario = await m.sesionUsuario();
  for (const t401 of [undefined, 'a'.repeat(40), usuario]) {
    for (const [metodo, ruta, cuerpo] of [['GET', RUTA], ['GET', `${RUTA}/1`], ['POST', RUTA, cuerpoVenta()]]) assert.deepEqual(resumen(await m.pedir(metodo, ruta, { token: t401, cuerpo })), error(401, 'sesion_no_valida'), `${metodo} ${ruta}`);
  }
  assert.deepEqual(resumen(await m.pedir('POST', RUTA, { crudo: '{no-json' })), error(401, 'sesion_no_valida'));
  for (const [metodo, ruta] of [['PUT', `${RUTA}/1`], ['PATCH', `${RUTA}/1`], ['DELETE', `${RUTA}/1`], ['POST', `${RUTA}/1/anulaciones`], ['GET', `${RUTA}/1/anulacion`], ['POST', `${RUTA}/1`], ['PUT', RUTA], ['DELETE', RUTA]]) assert.equal((await m.pedir(metodo, ruta, { token, cuerpo: metodo === 'GET' ? undefined : {} })).estado, 404, `${metodo} ${ruta}`);
  assert.deepEqual(resumen(await m.pedir('POST', `${RUTA}/1/anulacion`, { token: undefined, cuerpo: { motivo: 'x' } })), error(401, 'sesion_no_valida'));
  assert.deepEqual(resumen(await m.pedir('POST', `${RUTA}/1/anulacion`, { token: usuario, cuerpo: { motivo: 'x' } })), error(401, 'sesion_no_valida'));
  assert.deepEqual(resumen(await m.pedir('POST', `${RUTA}/999/anulacion`, { token, cuerpo: { motivo: 'x' } })), error(404, 'no_encontrado'));
  const sin = await montar(t, { conVentas: false });
  const tokenSin = await sin.sesionAdmin();
  for (const [metodo, ruta, cuerpo] of [['GET', RUTA], ['GET', `${RUTA}/1`], ['POST', RUTA, cuerpoVenta()], ['POST', `${RUTA}/1/anulacion`, { motivo: 'x' }]]) assert.equal((await sin.pedir(metodo, ruta, { token: tokenSin, cuerpo })).estado, 404, `${metodo} ${ruta}`);
});

test('idempotencia: la misma clave devuelve la misma venta sin duplicar venta, detalles, pago, movimientos, stock ni auditoría; con otro cuerpo da 409', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const cabeceras = { 'Idempotency-Key': CLAVE_IDEMPOTENCIA };
  const primera = await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta(), cabeceras });
  m.catalogo.get('10').precio = '9.99';
  const repetida = await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta({ lineas: [{ id_producto: '20', cantidad: 1 }, { id_producto: '10', cantidad: 2 }] }), cabeceras });
  assert.deepEqual([primera.estado, repetida.estado, repetida.cuerpo], [201, 200, { ...primera.cuerpo, repetida: true }]);
  assert.deepEqual([intacto(m), m.stock('10'), m.stock('20')], [[1, 2, 1, 2, 1], 3, 2]);
  assert.equal(m.auditorias[0].detalle.clave_huella.length, 64);
  assert.deepEqual(resumen(await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta({ lineas: [{ id_producto: '10', cantidad: 1 }] }), cabeceras })), error(409, 'clave_idempotencia_reutilizada'));
  assert.deepEqual(intacto(m), [1, 2, 1, 2, 1]);
  const sinClave = await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta({ lineas: [{ id_producto: '20', cantidad: 1 }] }) });
  assert.deepEqual([sinClave.estado, sinClave.cuerpo.repetida, m.ventas.length], [201, false, 2]);
});

test('atomicidad: un fallo al crear venta, detalles, pago, movimiento o auditoría revierte stock, venta, detalles, pago, movimientos y auditoría; 503 sin detalles', async (t) => {
  const escenarios = [['venta', { venta: true }], ['detalles', { detalles: true }], ['pago', { pago: true }], ['movimiento', { movimiento: true }], ['auditoría', { auditar: (datos) => datos.accion === 'registrar_venta' }], ['lectura de inventario', { lecturaInventario: true }]];
  for (const [nombre, fallos] of escenarios) {
    const m = await montar(t, { fallos });
    const r = await m.pedir('POST', RUTA, { token: await m.sesionAdmin(), cuerpo: cuerpoVenta() });
    assert.deepEqual(resumen(r), error(503, 'no_disponible'), nombre);
    assert.deepEqual([intacto(m), m.stock('10'), m.stock('20')], [[0, 0, 0, 0, 0], 5, 3], nombre);
  }
});

test('concurrencia: los interbloqueos se reintentan hasta 3 intentos, un número de venta duplicado se regenera y agotar los intentos da 503 conflicto_concurrencia sin escribir', async (t) => {
  const reintento = await montar(t, { fallos: { interbloqueos: 1 } });
  assert.equal((await reintento.pedir('POST', RUTA, { token: await reintento.sesionAdmin(), cuerpo: cuerpoVenta() })).estado, 201);
  assert.deepEqual([reintento.ventas.length, reintento.pagos.length, reintento.stock('10')], [1, 1, 3]);
  const duplicado = await montar(t, { fallos: { duplicados: 1 } });
  const r = await duplicado.pedir('POST', RUTA, { token: await duplicado.sesionAdmin(), cuerpo: cuerpoVenta() });
  assert.deepEqual([r.estado, r.cuerpo.numero_venta, duplicado.ventas.length], [201, 'VP-TEST-2', 1]);
  const agota = await montar(t, { fallos: { interbloqueos: 3 } });
  assert.deepEqual(resumen(await agota.pedir('POST', RUTA, { token: await agota.sesionAdmin(), cuerpo: cuerpoVenta() })), error(503, 'conflicto_concurrencia'));
  assert.deepEqual([intacto(agota), agota.stock('10')], [[0, 0, 0, 0, 0], 5]);
});

const SEMILLA_VENTAS = () => [
  { id_venta: '1', id_pedido: null, id_usuario_registro: '1', numero_venta: 'VP-A', fecha: '2027-02-01T04:59:59.999Z', total: '10.00', estado: 'registrada' },
  { id_venta: '2', id_pedido: '5', id_usuario_registro: '1', numero_venta: 'VTA-PED-1', fecha: '2027-02-01T05:00:00.000Z', total: '31.00', estado: 'registrada' },
  { id_venta: '3', id_pedido: null, id_usuario_registro: '1', numero_venta: 'VP-B', fecha: '2027-02-15T12:00:00.000Z', total: '4.50', estado: 'registrada' },
  { id_venta: '4', id_pedido: null, id_usuario_registro: '1', numero_venta: 'VP-C', fecha: '2027-03-01T04:59:59.999Z', total: '2.00', estado: 'anulada' },
  { id_venta: '5', id_pedido: '9', id_usuario_registro: '1', numero_venta: 'VTA-PED-2', fecha: '2027-03-01T05:00:00.000Z', total: '8.00', estado: 'registrada' }
];
const SEMILLA_DETALLES = () => [
  { id_venta: '3', id_producto: '10', cantidad: 2, precio_unitario: '3.50', subtotal: '7.00', costo_unitario: '1.25', iva_tarifa: '15.00', iva_monto: '0.91' },
  { id_venta: '3', id_producto: '20', cantidad: 1, precio_unitario: '12.00', subtotal: '12.00', costo_unitario: null, iva_tarifa: null, iva_monto: null }
];

test('GET /api/admin/ventas: mes calendario de Ecuador, origen y estado, paginación y total del mes; sin mes usa el mes en curso; sin datos personales ni costos', async (t) => {
  const m = await montar(t, { ventas: SEMILLA_VENTAS(), detalles: SEMILLA_DETALLES() });
  const token = await m.sesionAdmin();
  const feb = await m.pedir('GET', `${RUTA}?mes=2027-02`, { token });
  assert.deepEqual([feb.estado, feb.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(feb.cuerpo, {
    mes: '2027-02',
    datos: [
      { id_venta: '4', numero_venta: 'VP-C', fecha: '2027-03-01T04:59:59.999Z', origen: 'presencial', estado: 'anulada', total: '2.00' },
      { id_venta: '3', numero_venta: 'VP-B', fecha: '2027-02-15T12:00:00.000Z', origen: 'presencial', estado: 'registrada', total: '4.50' },
      { id_venta: '2', numero_venta: 'VTA-PED-1', fecha: '2027-02-01T05:00:00.000Z', origen: 'pedido', estado: 'registrada', total: '31.00' }
    ],
    paginacion: { pagina: 1, limite: 20, total: 3 },
    total_mes: { registros: 3, total: '37.50' }
  });
  assert.equal(/admin@example|Admin Uno|id_usuario|correo|costo|id_pedido/.test(JSON.stringify(feb.cuerpo)), false);
  assert.deepEqual((await m.pedir('GET', `${RUTA}?mes=2027-02&origen=pedido`, { token })).cuerpo.datos.map((d) => d.id_venta), ['2']);
  const presencial = await m.pedir('GET', `${RUTA}?mes=2027-02&origen=presencial`, { token });
  assert.deepEqual([presencial.cuerpo.datos.map((d) => d.id_venta), presencial.cuerpo.total_mes], [['4', '3'], { registros: 2, total: '6.50' }]);
  assert.deepEqual((await m.pedir('GET', `${RUTA}?mes=2027-02&estado=anulada`, { token })).cuerpo.datos.map((d) => d.id_venta), ['4']);
  const pagina = await m.pedir('GET', `${RUTA}?mes=2027-02&pagina=2&limite=2`, { token });
  assert.deepEqual([pagina.cuerpo.datos.map((d) => d.id_venta), pagina.cuerpo.paginacion], [['2'], { pagina: 2, limite: 2, total: 3 }]);
  assert.deepEqual((await m.pedir('GET', `${RUTA}?mes=2027-03`, { token })).cuerpo.datos.map((d) => d.id_venta), ['5']);
  const defecto = await m.pedir('GET', RUTA, { token });
  assert.deepEqual([defecto.cuerpo.mes, defecto.cuerpo.datos.map((d) => d.id_venta)], ['2027-01', ['1']]);
  assert.deepEqual((await m.pedir('GET', `${RUTA}?mes=2030-01`, { token })).cuerpo.total_mes, { registros: 0, total: '0.00' });
});

test('GET /api/admin/ventas: 400 antes del permiso, 403 sin ventas.consultar y 503 sin detalles ante un fallo de lectura', async (t) => {
  const m = await montar(t, { ventas: SEMILLA_VENTAS(), quitar: [PERMISOS_VENTAS.consultar] });
  const token = await m.sesionAdmin();
  for (const consulta of ['?mes=2027-13', '?mes=2027-2', '?mes=1999-12', '?origen=otro', '?estado=otro', '?pagina=0', '?pagina=x', '?limite=0', '?limite=51', '?x=1', '?mes=2027-01&mes=2027-02', '?origen=pedido&origen=presencial']) assert.deepEqual(resumen(await m.pedir('GET', `${RUTA}${consulta}`, { token })), error(400, 'entrada_invalida'), consulta);
  assert.deepEqual(resumen(await m.pedir('GET', RUTA, { token })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await m.pedir('GET', `${RUTA}/3`, { token })), error(403, 'sin_permiso'));
  const roto = await montar(t, { ventas: SEMILLA_VENTAS(), fallos: { lectura: true } });
  const caido = await roto.pedir('GET', `${RUTA}?mes=2027-02`, { token: await roto.sesionAdmin() });
  assert.deepEqual([caido.estado, caido.cuerpo], [503, { error: 'no_disponible' }]);
});

test('GET /api/admin/ventas/:id: líneas con cantidad, precio, subtotal e IVA; el costo solo con ventas.costos.consultar; 400 por identificador inválido y 404 si no existe', async (t) => {
  const m = await montar(t, { ventas: SEMILLA_VENTAS(), detalles: SEMILLA_DETALLES() });
  const token = await m.sesionAdmin();
  const con = await m.pedir('GET', `${RUTA}/3`, { token });
  assert.deepEqual([con.estado, con.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(con.cuerpo, { venta: { id_venta: '3', numero_venta: 'VP-B', fecha: '2027-02-15T12:00:00.000Z', origen: 'presencial', estado: 'registrada', total: '4.50', lineas: [
    { id_producto: '10', cantidad: 2, precio_unitario: '3.50', subtotal: '7.00', iva_monto: '0.91', costo_unitario: '1.25' },
    { id_producto: '20', cantidad: 1, precio_unitario: '12.00', subtotal: '12.00', iva_monto: null, costo_unitario: null }] } });
  const sinCostos = await montar(t, { ventas: SEMILLA_VENTAS(), detalles: SEMILLA_DETALLES(), quitar: [PERMISOS_VENTAS.costos] });
  const sin = await sinCostos.pedir('GET', `${RUTA}/3`, { token: await sinCostos.sesionAdmin() });
  assert.equal(sin.estado, 200);
  assert.deepEqual(sin.cuerpo.venta.lineas.map((l) => Object.keys(l)), [['id_producto', 'cantidad', 'precio_unitario', 'subtotal', 'iva_monto'], ['id_producto', 'cantidad', 'precio_unitario', 'subtotal', 'iva_monto']]);
  assert.equal(/costo/.test(JSON.stringify(sin.cuerpo)), false);
  assert.deepEqual(resumen(await m.pedir('GET', `${RUTA}/99`, { token })), error(404, 'no_encontrado'));
  for (const id of ['abc', '0', '01', '-1', '1.5']) assert.deepEqual(resumen(await m.pedir('GET', `${RUTA}/${id}`, { token })), error(400, 'entrada_invalida'), id);
});

test('venta presencial registrada se puede consultar con su comprobante y la consulta del detalle expone el costo guardado solo al permiso de costos', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const creada = await m.pedir('POST', RUTA, { token, cuerpo: cuerpoVenta() });
  const detalle = await m.pedir('GET', `${RUTA}/${creada.cuerpo.id_venta}`, { token });
  assert.deepEqual([detalle.estado, detalle.cuerpo.venta.total, detalle.cuerpo.venta.origen, detalle.cuerpo.venta.lineas.map((l) => [l.id_producto, l.costo_unitario, l.iva_monto])], [200, '19.00', 'presencial', [['10', '1.25', '0.91'], ['20', null, '1.57']]]);
});

function crearAlmacenEntrega({ pedido = { ...pedidoBase(), estado: 'preparado', costo_entrega: '5.00', total: '31.00' }, pago = { ...pagoBase(), estado: 'confirmado' }, lineas, ventas = [], fallos = {} } = {}) {
  const lineasPedido = lineas ?? [
    { id_producto: '1', cantidad: 2, precio_unitario: '10.50', subtotal: '21.00', costo_unitario: '6.00', iva_tarifa: '15.00', iva_monto: '2.74' },
    { id_producto: '2', cantidad: 1, precio_unitario: '5.00', subtotal: '5.00', costo_unitario: null, iva_tarifa: null, iva_monto: null }
  ];
  let bd = { pedido: { ...pedido }, pago: { ...pago }, historial: [], auditorias: [], notificaciones: [], ventas: structuredClone(ventas), detalles: [] };
  let copia = null;
  let actual = null;
  let contador = 0;
  const llamadas = [];
  const exigir = (t) => { if (t !== actual || copia === null) throw new Error('fuera-de-transaccion'); };
  const registrar = (nombre) => { llamadas.push(nombre); if (fallos[nombre]) throw new Error(`fallo ${nombre}`); };
  const repositorio = {
    async bloquearPedido(id, t) { exigir(t); return copia.pedido.id_pedido === id ? { ...copia.pedido } : null; },
    async leerPagoPedido(id, t) { exigir(t); return { ...copia.pago }; },
    async actualizarEstadoPedido(id, desde, hacia, fecha, t) { exigir(t); registrar('actualizarEstadoPedido'); if (copia.pedido.estado !== desde) return 0; copia.pedido.estado = hacia; return 1; },
    async crearHistorial(datos, t) { exigir(t); registrar('crearHistorial'); copia.historial.push(datos); },
    async crearAuditoria(datos, t) { exigir(t); registrar('crearAuditoria'); copia.auditorias.push(datos); },
    async crearNotificaciones(filas, t) { exigir(t); registrar('crearNotificaciones'); copia.notificaciones.push(...filas); }
  };
  const repositorioPagos = { async confirmarPagoEfectivo(datos, t) { exigir(t); registrar('confirmarPagoEfectivo'); copia.pago.estado = 'confirmado'; return 1; } };
  const repositorioVentas = {
    async existeVentaDePedido(id, t) { exigir(t); registrar('existeVentaDePedido'); return copia.ventas.find((v) => v.id_pedido === id)?.id_venta ?? null; },
    async leerLineasPedido(id, t) { exigir(t); registrar('leerLineasPedido'); return structuredClone(lineasPedido); },
    async crearVenta(datos, t) { exigir(t); registrar('crearVenta'); const fila = { id_venta: String(copia.ventas.length + 1), id_pedido: datos.idPedido, id_usuario_registro: datos.idUsuarioRegistro, numero_venta: datos.numeroVenta, fecha: datos.fecha.toISOString(), total: datos.total, estado: 'registrada' }; copia.ventas.push(fila); return { id_venta: fila.id_venta }; },
    async crearDetalles(datos, t) { exigir(t); registrar('crearDetalles'); copia.detalles.push(...datos.lineas.map((l) => ({ id_venta: datos.idVenta, ...l }))); return datos.lineas.length; }
  };
  async function enTransaccion(trabajo) {
    contador += 1;
    actual = { id: contador };
    copia = structuredClone(bd);
    try {
      const resultado = await trabajo(actual);
      bd = copia;
      return resultado;
    } finally {
      copia = null;
      actual = null;
    }
  }
  return { repositorio, repositorioPagos, repositorioVentas, enTransaccion, estado: () => bd, llamadas };
}

function montarEntrega(opciones = {}, { sinPuerto = false } = {}) {
  const almacen = crearAlmacenEntrega(opciones);
  const servicio = crearGestionPedidoService({ repositorio: almacen.repositorio, repositorioPagos: almacen.repositorioPagos, ...(sinPuerto ? {} : { repositorioVentas: almacen.repositorioVentas }), autorizarPermisos: async (actor, requeridos) => { if (!requeridos.every((c) => ['pedidos.entregar'].includes(c))) throw new ErrorAdministracion(403, 'sin_permiso'); }, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => INICIO, esperar: async () => {}, aleatorio: () => 0 });
  return { servicio, almacen };
}
const ACTOR = Object.freeze({ id_usuario: '1', rol: 'Administrador' });
const ENTREGA = Object.freeze({ identidad_verificada: true, edad_verificada: true });

test('venta asociada al entregar: se crea en la misma transacción con el total del pedido (incluye domicilio) y copia cantidad, precio, subtotal, costo e IVA de cada línea, sin stock, movimientos ni otro pago', async () => {
  const { servicio, almacen } = montarEntrega();
  const r = await servicio.entregar(ACTOR, '5', ENTREGA);
  assert.deepEqual([r.idempotente, r.pedido.estado, r.pedido.total, r.pedido.costo_entrega], [false, 'entregado', '31.00', '5.00']);
  const e = almacen.estado();
  assert.deepEqual(e.ventas, [{ id_venta: '1', id_pedido: '5', id_usuario_registro: '1', numero_venta: 'VTA-PED-CODIGO-FICTICIO', fecha: new Date(INICIO * 1000).toISOString(), total: '31.00', estado: 'registrada' }]);
  assert.deepEqual(e.detalles, [
    { id_venta: '1', id_producto: '1', cantidad: 2, precio_unitario: '10.50', subtotal: '21.00', costo_unitario: '6.00', iva_tarifa: '15.00', iva_monto: '2.74' },
    { id_venta: '1', id_producto: '2', cantidad: 1, precio_unitario: '5.00', subtotal: '5.00', costo_unitario: null, iva_tarifa: null, iva_monto: null }
  ]);
  assert.deepEqual(e.pago, { ...pagoBase(), estado: 'confirmado' });
  assert.deepEqual([e.historial.length, e.auditorias.length, e.notificaciones.length], [1, 1, 1]);
  assert.equal(almacen.llamadas.some((n) => ['actualizarStock', 'crearMovimiento', 'crearMovimientos', 'crearPago', 'descontarStock'].includes(n)), false);
  assert.deepEqual(almacen.llamadas.filter((n) => n.includes('Venta') || n === 'crearDetalles' || n === 'leerLineasPedido'), ['existeVentaDePedido', 'leerLineasPedido', 'crearVenta', 'crearDetalles']);
});

test('venta asociada con pago en efectivo pendiente: confirma el pago del pedido y crea la venta en la misma transacción; el número de venta cabe en 40 caracteres', async () => {
  const largo = { ...pedidoBase(), estado: 'preparado', codigo: 'P'.repeat(40), total: '26.00' };
  const { servicio, almacen } = montarEntrega({ pedido: largo, pago: pagoBase() });
  await servicio.entregar(ACTOR, '5', { ...ENTREGA, efectivo_recibido: true });
  const e = almacen.estado();
  assert.deepEqual([e.pago.estado, e.ventas.length, e.ventas[0].numero_venta.length, e.ventas[0].numero_venta.startsWith('VTA-P'), e.ventas[0].total], ['confirmado', 1, 40, true, '26.00']);
});

test('idempotencia de la entrega: repetirla no crea otra venta ni vuelve a copiar líneas, y una venta ya existente del pedido no se duplica', async () => {
  const { servicio, almacen } = montarEntrega();
  await servicio.entregar(ACTOR, '5', ENTREGA);
  const llamadasAntes = almacen.llamadas.length;
  const repetida = await servicio.entregar(ACTOR, '5', ENTREGA);
  assert.deepEqual([repetida.idempotente, almacen.estado().ventas.length, almacen.estado().detalles.length, almacen.llamadas.length], [true, 1, 2, llamadasAntes]);
  const previa = [{ id_venta: '77', id_pedido: '5', id_usuario_registro: '1', numero_venta: 'VTA-PREVIA', fecha: '2027-01-01T00:00:00.000Z', total: '31.00', estado: 'registrada' }];
  const existente = montarEntrega({ ventas: previa });
  const r = await existente.servicio.entregar(ACTOR, '5', ENTREGA);
  assert.deepEqual([r.pedido.estado, existente.almacen.estado().ventas.map((v) => v.id_venta), existente.almacen.estado().detalles.length], ['entregado', ['77'], 0]);
});

test('rollback de la entrega: si falla la venta, los detalles o la lectura de líneas, el pedido sigue preparado, el pago no se confirma y no queda venta; sin líneas da 503', async () => {
  for (const operacion of ['existeVentaDePedido', 'leerLineasPedido', 'crearVenta', 'crearDetalles', 'crearHistorial', 'crearAuditoria']) {
    const { servicio, almacen } = montarEntrega({ pedido: { ...pedidoBase(), estado: 'preparado' }, pago: pagoBase(), fallos: { [operacion]: true } });
    await assert.rejects(servicio.entregar(ACTOR, '5', { ...ENTREGA, efectivo_recibido: true }), (e) => e.estado === 503 && e.codigo === 'no_disponible' && !e.message.includes('fallo'), operacion);
    const e = almacen.estado();
    assert.deepEqual([e.pedido.estado, e.pago.estado, e.ventas.length, e.detalles.length, e.historial.length, e.auditorias.length], ['preparado', 'pendiente', 0, 0, 0, 0], operacion);
  }
  const vacio = montarEntrega({ lineas: [] });
  await assert.rejects(vacio.servicio.entregar(ACTOR, '5', ENTREGA), (e) => e.estado === 503);
  assert.deepEqual([vacio.almacen.estado().pedido.estado, vacio.almacen.estado().ventas.length], ['preparado', 0]);
});

test('sin puerto de ventas la entrega no crea venta y las demás transiciones no la tocan; un puerto incompleto lanza TypeError', async () => {
  const sin = montarEntrega({}, { sinPuerto: true });
  await sin.servicio.entregar(ACTOR, '5', ENTREGA);
  assert.deepEqual([sin.almacen.estado().pedido.estado, sin.almacen.estado().ventas.length, sin.almacen.llamadas.includes('crearVenta')], ['entregado', 0, false]);
  const preparacion = montarEntrega({ pedido: { ...pedidoBase(), estado: 'confirmado' } });
  await preparacion.servicio.iniciarPreparacion(ACTOR, '5', undefined).catch(() => {});
  assert.equal(preparacion.almacen.estado().ventas.length, 0);
  const almacen = crearAlmacenEntrega();
  const base = { repositorio: almacen.repositorio, repositorioPagos: almacen.repositorioPagos, autorizarPermisos: async () => {}, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => INICIO };
  assert.throws(() => crearGestionPedidoService({ ...base, repositorioVentas: {} }), TypeError);
  assert.throws(() => crearGestionPedidoService({ ...base, repositorioVentas: { existeVentaDePedido: async () => null } }), TypeError);
  assert.doesNotThrow(() => crearGestionPedidoService({ ...base, repositorioVentas: almacen.repositorioVentas }));
});

test('servicio de ventas: exige dependencias y el número de venta presencial deriva del día de Ecuador, cabe en 40 caracteres y no se repite', () => {
  assert.throws(() => crearVentasService({}), TypeError);
  const doble = crearVentasDoble();
  const inventario = { bloquearInventario: async () => null, actualizarStock: async () => 1, crearMovimiento: async () => ({}), buscarPorClave: async () => null };
  const comun = { autorizarPermisos: async () => {}, enTransaccion: async () => {}, crearAuditoria: async () => {} };
  assert.throws(() => crearVentasService({ repositorio: doble.repositorio, inventario: {}, ...comun }), TypeError);
  assert.throws(() => crearVentasService({ repositorio: doble.repositorio, inventario, ...comun, leerTarifaIva: 5 }), TypeError);
  assert.doesNotThrow(() => crearVentasService({ repositorio: doble.repositorio, inventario, ...comun }));
  const numero = numeroVentaPresencial(new Date('2027-01-16T03:00:00.000Z'));
  assert.match(numero, /^VP-20270115-[0-9A-F]{10}$/);
  assert.equal(numero.length <= 40, true);
  assert.equal(new Set(Array.from({ length: 200 }, () => numeroVentaPresencial(INSTANTE))).size, 200);
});

function sequelizeFalso(respuestas = []) {
  const llamadas = [];
  return { llamadas, query: async (sql, opciones) => { llamadas.push([sql, opciones]); const siguiente = respuestas.shift(); if (siguiente instanceof Error) throw siguiente; return siguiente ?? []; } };
}

test('repositorio de ventas: SQL con parámetros enlazados, bloqueos FOR SHARE y FOR UPDATE, filas en una sola inserción, validación y errores clasificados sin SQL', async () => {
  const t = { id: 1 };
  const fecha = new Date('2027-01-15T20:00:00.000Z');
  assert.throws(() => crearVentasRepository({}), TypeError);
  const falso = sequelizeFalso([[{ horarios_json: { a: 1 }, modalidades_json: {}, metodos_pago_json: {} }], [{ precio: '3.5', costo_adquisicion: null }], [], [{ id_venta: 4 }], [11, 1], [12, 1], [13, 1]]);
  const repo = crearVentasRepository({ sequelize: falso });
  assert.deepEqual(await repo.leerConfiguracionNegocio(t), { horarios_json: { a: 1 }, modalidades_json: {}, metodos_pago_json: {} });
  assert.match(falso.llamadas[0][0], /^SELECT horarios_json, modalidades_json, metodos_pago_json FROM configuracion_negocio ORDER BY id_configuracion ASC LIMIT 1$/);
  assert.deepEqual(await repo.leerProductoParaVenta('10', t), { precio: '3.50', costo_adquisicion: null });
  assert.match(falso.llamadas[1][0], /FROM productos p JOIN categorias c ON c\.id_categoria = p\.id_categoria WHERE p\.id_producto = CAST\(\$idProducto AS SIGNED\) AND p\.activo = TRUE AND c\.activo = TRUE FOR SHARE$/);
  assert.equal(await repo.existeVentaDePedido('5', t), null);
  assert.equal(await repo.existeVentaDePedido('5', t), '4');
  assert.match(falso.llamadas[3][0], /WHERE v\.id_pedido = CAST\(\$idPedido AS SIGNED\) FOR UPDATE$/);
  assert.deepEqual(await repo.crearVenta({ idPedido: null, idUsuarioRegistro: '1', numeroVenta: 'VP-1', fecha, total: '19.00' }, t), { id_venta: '11' });
  assert.match(falso.llamadas[4][0], /^INSERT INTO ventas \(id_pedido, id_usuario_registro, numero_venta, fecha, total, estado, created_at, updated_at\) VALUES \(CAST\(\$idPedido AS SIGNED\), CAST\(\$idUsuarioRegistro AS SIGNED\), \$numeroVenta, \$fecha, \$total, 'registrada', \$fecha, \$fecha\)$/);
  assert.deepEqual(falso.llamadas[4][1].bind, { idPedido: null, idUsuarioRegistro: '1', numeroVenta: 'VP-1', fecha, total: '19.00' });
  const lineas = [{ id_producto: '10', cantidad: 2, precio_unitario: '3.50', subtotal: '7.00', costo_unitario: '1.25', iva_tarifa: '15.00', iva_monto: '0.91' }, { id_producto: '20', cantidad: 1, precio_unitario: '12.00', subtotal: '12.00', costo_unitario: null, iva_tarifa: null, iva_monto: null }];
  assert.equal(await repo.crearDetalles({ idVenta: '11', lineas, fecha }, t), 2);
  assert.match(falso.llamadas[5][0], /^INSERT INTO venta_detalles \(id_venta, id_producto, cantidad, precio_unitario, subtotal, costo_unitario, iva_tarifa, iva_monto, created_at, updated_at\) VALUES \(CAST\(\$idVenta AS SIGNED\), CAST\(\$p0 AS SIGNED\), \$c0, \$u0, \$s0, \$k0, \$t0, \$m0, \$fecha, \$fecha\), \(CAST\(\$idVenta AS SIGNED\), CAST\(\$p1 AS SIGNED\)/);
  assert.deepEqual([falso.llamadas[5][1].bind.k0, falso.llamadas[5][1].bind.k1, falso.llamadas[5][1].bind.t1, falso.llamadas[5][1].bind.m1], ['1.25', null, null, null]);
  assert.deepEqual(await repo.crearPago({ idVenta: '11', monto: '19.00', fecha, idVerificador: '1' }, t), { id_pago: '13' });
  assert.match(falso.llamadas[6][0], /^INSERT INTO pagos \(id_pedido, id_venta, metodo, monto, estado, fecha_pago, id_verificador, created_at, updated_at\) VALUES \(NULL, CAST\(\$idVenta AS SIGNED\), 'efectivo', \$monto, 'confirmado', \$fecha, CAST\(\$idVerificador AS SIGNED\), \$fecha, \$fecha\)$/);
  for (const [sql] of falso.llamadas) assert.equal(/2027|VP-1|19\.00/.test(sql), false, sql);
  await assert.rejects(repo.leerProductoParaVenta('10'), { codigo: 'transaccion_requerida' });
  await assert.rejects(repo.leerProductoParaVenta('010', t), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.crearVenta({ idUsuarioRegistro: '1', numeroVenta: 'x'.repeat(41), fecha, total: '1.00' }, t), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.crearVenta({ idUsuarioRegistro: '1', numeroVenta: 'VP', fecha, total: '-1' }, t), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.crearVenta({ idPedido: '01', idUsuarioRegistro: '1', numeroVenta: 'VP', fecha, total: '1.00' }, t), { codigo: 'entrada_invalida' });
  for (const malas of [[], Array.from({ length: 31 }, () => lineas[0]), [{ ...lineas[0], cantidad: 0 }], [{ ...lineas[0], iva_monto: null }], [{ ...lineas[0], precio_unitario: 3.5 }], [{ ...lineas[0], id_producto: '01' }]]) await assert.rejects(repo.crearDetalles({ idVenta: '11', lineas: malas, fecha }, t), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.crearPago({ idVenta: '11', monto: 'x', fecha, idVerificador: '1' }, t), { codigo: 'entrada_invalida' });
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo'], [1062, 'duplicado']]) await assert.rejects(crearVentasRepository({ sequelize: sequelizeFalso([Object.assign(new Error('INSERT secreto'), { original: { errno } })]) }).crearVenta({ idUsuarioRegistro: '1', numeroVenta: 'VP', fecha, total: '1.00' }, t), (e) => e.codigo === codigo && !e.message.includes('secreto'));
  await assert.rejects(crearVentasRepository({ sequelize: sequelizeFalso([Object.assign(new Error('x'), { original: { errno: 1062 } })]) }).crearPago({ idVenta: '1', monto: '1.00', fecha, idVerificador: '1' }, t), { codigo: 'escritura_fallida' });
});

test('repositorio de ventas: lectura de líneas de pedido, detalle con o sin costo y listado por mes con filtros enlazados y total del mes', async () => {
  const t = { id: 1 };
  const fecha = new Date('2027-02-10T15:00:00.000Z');
  const lineas = sequelizeFalso([[{ id_producto: 1, cantidad: 2, precio_unitario: '10.5', subtotal: '21', costo_unitario: '6', iva_tarifa: '15', iva_monto: '2.74' }, { id_producto: 2, cantidad: 1, precio_unitario: '5', subtotal: '5', costo_unitario: null, iva_tarifa: null, iva_monto: null }]]);
  assert.deepEqual(await crearVentasRepository({ sequelize: lineas }).leerLineasPedido('5', t), [{ id_producto: '1', cantidad: 2, precio_unitario: '10.50', subtotal: '21.00', costo_unitario: '6.00', iva_tarifa: '15.00', iva_monto: '2.74' }, { id_producto: '2', cantidad: 1, precio_unitario: '5.00', subtotal: '5.00', costo_unitario: null, iva_tarifa: null, iva_monto: null }]);
  assert.match(lineas.llamadas[0][0], /FROM pedido_detalles pd WHERE pd\.id_pedido = CAST\(\$idPedido AS SIGNED\) ORDER BY pd\.id_detalle_pedido ASC$/);
  const cabecera = [{ id_venta: 3, numero_venta: 'VP-B', fecha, total: '4.5', estado: 'registrada', origen: 'presencial' }];
  const fila = { id_producto: 10, cantidad: 2, precio_unitario: '3.5', subtotal: '7', iva_monto: '0.91', costo_unitario: '1.25' };
  const sin = sequelizeFalso([cabecera, [fila]]);
  const detalleSin = await crearVentasRepository({ sequelize: sin }).leerVenta({ idVenta: '3' });
  assert.deepEqual(detalleSin.lineas, [{ id_producto: '10', cantidad: 2, precio_unitario: '3.50', subtotal: '7.00', iva_monto: '0.91' }]);
  assert.equal(/costo_unitario/.test(sin.llamadas[1][0]), false);
  const con = sequelizeFalso([cabecera, [fila]]);
  const detalleCon = await crearVentasRepository({ sequelize: con }).leerVenta({ idVenta: '3', conCosto: true });
  assert.deepEqual([detalleCon.lineas[0].costo_unitario, /vd\.costo_unitario/.test(con.llamadas[1][0]), detalleCon.total, detalleCon.fecha], ['1.25', true, '4.50', '2027-02-10T15:00:00.000Z']);
  assert.equal(await crearVentasRepository({ sequelize: sequelizeFalso([[]]) }).leerVenta({ idVenta: '9' }), null);
  await assert.rejects(crearVentasRepository({ sequelize: sequelizeFalso() }).leerVenta({ idVenta: '09' }), { codigo: 'entrada_invalida' });
  const listado = sequelizeFalso([[{ id_venta: 9, numero_venta: 'VTA-X', fecha, estado: 'registrada', total: '31', origen: 'pedido' }], [{ total: 21, valor_total: '105.5' }]]);
  const r = await crearVentasRepository({ sequelize: listado }).listarVentas({ inicio: new Date('2027-02-01T05:00:00.000Z'), fin: new Date('2027-03-01T05:00:00.000Z'), origen: 'pedido', estado: 'registrada', pagina: 2, limite: 20 });
  assert.deepEqual(r, { total: 21, valorTotal: '105.50', filas: [{ id_venta: '9', numero_venta: 'VTA-X', fecha: '2027-02-10T15:00:00.000Z', origen: 'pedido', estado: 'registrada', total: '31.00' }] });
  assert.match(listado.llamadas[0][0], /FROM ventas v WHERE v\.fecha >= \$inicio AND v\.fecha < \$fin AND v\.id_pedido IS NOT NULL AND v\.estado = \$estado ORDER BY v\.fecha DESC, v\.id_venta DESC LIMIT 20 OFFSET 20$/);
  assert.match(listado.llamadas[1][0], /^SELECT COUNT\(\*\) AS total, COALESCE\(SUM\(v\.total\), 0\) AS valor_total FROM ventas v WHERE/);
  assert.deepEqual(listado.llamadas[0][1].bind, { inicio: new Date('2027-02-01T05:00:00.000Z'), fin: new Date('2027-03-01T05:00:00.000Z'), estado: 'registrada' });
  for (const [sql] of listado.llamadas) assert.equal(/2027|registrada'/.test(sql), false, sql);
  const presencial = sequelizeFalso([[], [{ total: 0, valor_total: 0 }]]);
  await crearVentasRepository({ sequelize: presencial }).listarVentas({ inicio: fecha, fin: fecha, origen: 'presencial', pagina: 1, limite: 50 });
  assert.match(presencial.llamadas[0][0], /AND v\.id_pedido IS NULL ORDER BY/);
  for (const mala of [{ inicio: 'x', fin: fecha, pagina: 1, limite: 20 }, { inicio: fecha, fin: fecha, pagina: 0, limite: 20 }, { inicio: fecha, fin: fecha, pagina: 1, limite: 51 }, { inicio: fecha, fin: fecha, pagina: 1, limite: 20, origen: 'otro' }, { inicio: fecha, fin: fecha, pagina: 1, limite: 20, estado: 'otro' }]) await assert.rejects(crearVentasRepository({ sequelize: sequelizeFalso() }).listarVentas(mala), { codigo: 'entrada_invalida' });
  await assert.rejects(crearVentasRepository({ sequelize: sequelizeFalso([new Error('SELECT secreto')]) }).listarVentas({ inicio: fecha, fin: fecha, pagina: 1, limite: 20 }), (e) => e.codigo === 'consulta_fallida' && !e.message.includes('secreto'));
});
