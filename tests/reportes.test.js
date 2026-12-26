import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ErrorReportesRepository, crearReportesRepository } from '../src/repositories/reportesRepository.js';
import { ErrorAdministracion } from '../src/services/administracionService.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { MAXIMO_DIAS_PERIODO, PERMISOS_REPORTES, ZONA_REPORTES, crearReportesService } from '../src/services/reportesService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { crearRepositorioReportes, datosReportes } from './dobles/reportesDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const CLAVE = 'clave-ficticia-de-prueba';
const BASE = '/api/admin/reportes';
const ENERO = 'desde=2027-01-01&hasta=2027-02-01';
const RUTAS = [['dashboard', PERMISOS_REPORTES.dashboard], ['pedidos-por-estado', PERMISOS_REPORTES.reportes], ['inventario', PERMISOS_REPORTES.reportes], ['movimientos', PERMISOS_REPORTES.reportes], ['pagos', PERMISOS_REPORTES.reportes]];
const TODOS = [...PERMISOS_CARGA, PERMISOS_REPORTES.dashboard, PERMISOS_REPORTES.reportes, PERMISOS_REPORTES.exportar];

async function montar(t, { conServicio = true, permisos = TODOS, fallos = {}, datos = datosReportes(), fallaAuditoria = false } = {}) {
  const auditorias = [];
  const password_hash = await generarHash(CLAVE);
  const cuentas = [
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: 'admin@example.test', password_hash },
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', correo: 'usuario@example.test', password_hash }
  ];
  const asignados = { lista: permisos, falla: false };
  const doble = crearRepositorioReportes({ ...datos, fallos });
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => { if (asignados.falla) throw new Error('SELECT secreto-interno'); return asignados.lista; } },
    altas: { crearAuditoria: async (datos) => { if (datos?.accion !== 'exportar_reporte') return; if (fallaAuditoria) throw new Error('INSERT secreto-interno'); auditorias.push(datos); }, existeSesionCerrada: sinCierresDoble },
    listados: {},
    ...(conServicio ? { reportes: doble.repositorio } : {})
  };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { token, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: token ? { Authorization: `Bearer ${token}` } : {}, body: crudo });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const sesion = async (ruta, correo) => (await pedir('POST', ruta, { crudo: JSON.stringify({ correo, contrasena: CLAVE }) }).catch(() => null)) ?? null;
  const pedirCrudo = async (ruta, token) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const bytes = Buffer.from(await r.arrayBuffer());
    return { estado: r.status, cabeceras: r.headers, bytes, texto: bytes.toString('utf8').replace(/^﻿/, '') };
  };
  const iniciar = async (ruta, correo) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ correo, contrasena: CLAVE }) });
    return (await r.json()).token;
  };
  return { pedir, pedirCrudo, doble, asignados, cuentas, auditorias, sesionAdmin: () => iniciar('/api/admin/sesion', 'admin@example.test'), sesionUsuario: () => iniciar('/api/usuarios/sesion', 'usuario@example.test'), sesion };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const consultas = (doble) => doble.llamadas.length;

test('sin repositorios.reportes las cinco rutas y la exportación no existen', async (t) => {
  const { pedir, sesionAdmin } = await montar(t, { conServicio: false });
  const token = await sesionAdmin();
  for (const [ruta] of RUTAS) assert.deepEqual(resumen(await pedir('GET', `${BASE}/${ruta}`, { token })), error(404, 'no_encontrado'), ruta);
  assert.deepEqual(resumen(await pedir('GET', `${BASE}/inventario/exportacion?formato=csv`, { token })), error(404, 'no_encontrado'));
});

test('solo GET: las operaciones que dependen de decisiones pendientes y los demás métodos no existen', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  for (const ruta of ['productos-mas-vendidos', 'ventas/detalle', 'productos-mas-vendidos/exportacion?formato=csv', 'anuladas/exportacion?formato=csv', 'ventas-detalle/exportacion?formato=csv', 'menor-movimiento']) assert.deepEqual(resumen(await pedir('GET', `${BASE}/${ruta}`, { token })), error(404, 'no_encontrado'), ruta);
  for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) for (const [ruta] of RUTAS) assert.equal((await pedir(metodo, `${BASE}/${ruta}`, { token })).estado, 404, `${metodo} ${ruta}`);
});

test('401 sesion_no_valida sin credencial, con token inválido, de Usuario o de cuenta inactiva, sin consultar datos', async (t) => {
  const { pedir, sesionAdmin, sesionUsuario, cuentas, doble } = await montar(t);
  const admin = await sesionAdmin();
  const usuario = await sesionUsuario();
  for (const [ruta] of RUTAS) for (const token of [undefined, 'a'.repeat(40), usuario]) {
    const r = await pedir('GET', `${BASE}/${ruta}`, { token });
    assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store'], ruta);
  }
  cuentas[0].estado = 'inactivo';
  for (const [ruta] of RUTAS) assert.deepEqual(resumen(await pedir('GET', `${BASE}/${ruta}`, { token: admin })), error(401, 'sesion_no_valida'), ruta);
  assert.equal(consultas(doble), 0);
});

test('403 sin_permiso: dashboard exige dashboard.consultar y el resto reportes.consultar; los parámetros inválidos se rechazan con 400 antes del permiso y nada se consulta', async (t) => {
  for (const [ruta, permiso] of RUTAS) {
    const { pedir, sesionAdmin, doble } = await montar(t, { permisos: TODOS.filter((p) => p !== permiso) });
    const token = await sesionAdmin();
    assert.deepEqual(resumen(await pedir('GET', `${BASE}/${ruta}`, { token })), error(403, 'sin_permiso'), ruta);
    assert.deepEqual(resumen(await pedir('GET', `${BASE}/${ruta}?otro=1`, { token })), error(400, 'entrada_invalida'), ruta);
    assert.equal(consultas(doble), 0);
  }
  const soloDashboard = await montar(t, { permisos: [...PERMISOS_CARGA, PERMISOS_REPORTES.dashboard] });
  const token = await soloDashboard.sesionAdmin();
  assert.equal((await soloDashboard.pedir('GET', `${BASE}/dashboard?${ENERO}`, { token })).estado, 200);
  for (const ruta of ['pedidos-por-estado', 'inventario', 'movimientos']) assert.deepEqual(resumen(await soloDashboard.pedir('GET', `${BASE}/${ruta}`, { token })), error(403, 'sin_permiso'), ruta);
  const soloReportes = await montar(t, { permisos: [...PERMISOS_CARGA, PERMISOS_REPORTES.reportes] });
  assert.equal((await soloReportes.pedir('GET', `${BASE}/dashboard`, { token: await soloReportes.sesionAdmin() })).estado, 403);
});

test('dashboard parcial: productos, pedidos recibidos y operativos, pendientes, existencias bajas y pedidos recientes con datos mínimos; sin ventas ni ingresos', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const r = await pedir('GET', `${BASE}/dashboard?${ENERO}`, { token: await sesionAdmin() });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cabeceras.get('x-content-type-options')], [200, 'no-store', 'nosniff']);
  const c = r.cuerpo;
  assert.deepEqual([c.productos_registrados, c.pedidos_recibidos, c.pedidos_operativos, c.pedidos_pendientes, c.existencias_bajas, c.periodo, c.zona], [5, 10, 8, 4, { agotados: 1, bajo_minimo: 2 }, { desde: '2027-01-01', hasta: '2027-02-01' }, ZONA_REPORTES]);
  assert.equal(Number.isNaN(Date.parse(c.actualizado_en)), false);
  assert.deepEqual(c.pedidos_recientes.map((p) => p.id_pedido), ['8', '7', '12', '11', '10', '9', '4', '3', '2', '1']);
  assert.deepEqual(Object.keys(c.pedidos_recientes[0]).sort(), ['codigo', 'estado', 'fecha_pedido', 'id_pedido', 'total']);
  assert.deepEqual(Object.keys(c).sort(), ['actualizado_en', 'existencias_bajas', 'pedidos_operativos', 'pedidos_pendientes', 'pedidos_recibidos', 'pedidos_recientes', 'periodo', 'productos_registrados', 'zona']);
  assert.equal(c.pedidos_recientes[0].total, '10.00');
});

test('pedidos por estado: seis estados con cancelado aparte, período [desde, hasta) en hora de Ecuador y período sin datos con ceros', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  const r = await pedir('GET', `${BASE}/pedidos-por-estado?${ENERO}`, { token });
  assert.deepEqual(r.cuerpo.datos, [{ estado: 'pendiente', cantidad: 3 }, { estado: 'confirmado', cantidad: 1 }, { estado: 'en_preparacion', cantidad: 1 }, { estado: 'preparado', cantidad: 1 }, { estado: 'entregado', cantidad: 2 }, { estado: 'cancelado', cantidad: 2 }]);
  assert.deepEqual([r.cuerpo.total, r.cuerpo.datos.reduce((s, d) => s + d.cantidad, 0), r.cuerpo.periodo, r.cuerpo.zona], [10, 10, { desde: '2027-01-01', hasta: '2027-02-01' }, 'America/Guayaquil']);
  const dia = await pedir('GET', `${BASE}/pedidos-por-estado?desde=2027-01-01&hasta=2027-01-02`, { token });
  assert.deepEqual([dia.cuerpo.total, dia.cuerpo.datos.find((d) => d.estado === 'preparado').cantidad, dia.cuerpo.datos.find((d) => d.estado === 'pendiente').cantidad], [1, 1, 0]);
  const previo = await pedir('GET', `${BASE}/pedidos-por-estado?desde=2026-12-31&hasta=2027-01-01`, { token });
  assert.deepEqual([previo.cuerpo.total, previo.cuerpo.datos.find((d) => d.estado === 'pendiente').cantidad], [1, 1]);
  const vacio = await pedir('GET', `${BASE}/pedidos-por-estado?desde=2026-02-01&hasta=2026-02-02`, { token });
  assert.deepEqual([vacio.estado, vacio.cuerpo.total, vacio.cuerpo.datos.map((d) => d.cantidad)], [200, 0, [0, 0, 0, 0, 0, 0]]);
});

test('inventario: instantánea con clasificación agotado, bajo_minimo y disponible, filtros por estado y producto y paginación estable', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  const r = await pedir('GET', `${BASE}/inventario`, { token });
  assert.deepEqual(r.cuerpo.datos.map((d) => [d.id_producto, d.nombre, d.activo, d.stock_actual, d.stock_minimo, d.estado]), [['1', 'Vino ficticio', true, 0, 0, 'agotado'], ['2', 'Ron ficticio', true, 3, 3, 'bajo_minimo'], ['3', 'Licor inactivo', false, 1, 5, 'bajo_minimo'], ['4', 'Cerveza ficticia', true, 4, 3, 'disponible'], ['5', 'Agua ficticia', true, 50, 10, 'disponible']]);
  assert.deepEqual([r.cuerpo.paginacion, r.cuerpo.zona, Object.keys(r.cuerpo).sort()], [{ pagina: 1, limite: 20, total: 5 }, 'America/Guayaquil', ['actualizado_en', 'datos', 'paginacion', 'zona']]);
  assert.deepEqual((await pedir('GET', `${BASE}/inventario?estado=bajo_minimo`, { token })).cuerpo.datos.map((d) => d.id_producto), ['2', '3']);
  assert.deepEqual((await pedir('GET', `${BASE}/inventario?estado=agotado&producto=1`, { token })).cuerpo.datos.map((d) => d.id_producto), ['1']);
  const sinFilas = (await pedir('GET', `${BASE}/inventario?estado=agotado&producto=5`, { token })).cuerpo;
  assert.deepEqual([sinFilas.datos, sinFilas.paginacion, sinFilas.zona], [[], { pagina: 1, limite: 20, total: 0 }, 'America/Guayaquil']);
  const p1 = await pedir('GET', `${BASE}/inventario?limite=2&pagina=1`, { token });
  const p3 = await pedir('GET', `${BASE}/inventario?limite=2&pagina=3`, { token });
  assert.deepEqual([p1.cuerpo.datos.map((d) => d.id_producto), p3.cuerpo.datos.map((d) => d.id_producto), p3.cuerpo.paginacion], [['1', '2'], ['5'], { pagina: 3, limite: 2, total: 5 }]);
  assert.deepEqual((await pedir('GET', `${BASE}/inventario?pagina=9`, { token })).cuerpo.datos, []);
});

test('movimientos: período, producto, tipo y paginación con orden fecha e id descendentes, con signo y sin motivo ni usuario', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  const r = await pedir('GET', `${BASE}/movimientos?${ENERO}`, { token });
  assert.deepEqual(r.cuerpo.datos.map((m) => m.id_movimiento), ['5', '4', '3', '2', '1']);
  assert.deepEqual(r.cuerpo.datos.map((m) => m.cantidad_cambio), [2, 3, -1, -2, 10]);
  assert.deepEqual(Object.keys(r.cuerpo.datos[0]).sort(), ['cantidad_cambio', 'fecha', 'id_movimiento', 'id_producto', 'nombre', 'referencia_id', 'referencia_tipo', 'tipo']);
  assert.deepEqual([r.cuerpo.datos[1].nombre, r.cuerpo.datos[3].referencia_tipo, r.cuerpo.datos[3].referencia_id, r.cuerpo.datos[0].referencia_tipo, r.cuerpo.paginacion, r.cuerpo.periodo], ['Ron ficticio', 'pedido', '4', 'pedido', { pagina: 1, limite: 20, total: 5 }, { desde: '2027-01-01', hasta: '2027-02-01' }]);
  assert.deepEqual((await pedir('GET', `${BASE}/movimientos?${ENERO}&producto=1`, { token })).cuerpo.datos.map((m) => m.id_movimiento), ['5', '2', '1']);
  assert.deepEqual((await pedir('GET', `${BASE}/movimientos?${ENERO}&tipo=venta`, { token })).cuerpo.datos.map((m) => m.id_movimiento), ['2']);
  assert.deepEqual((await pedir('GET', `${BASE}/movimientos?${ENERO}&producto=2&tipo=ajuste`, { token })).cuerpo.datos.map((m) => m.id_movimiento), ['4']);
  const p2 = await pedir('GET', `${BASE}/movimientos?${ENERO}&limite=2&pagina=2`, { token });
  assert.deepEqual([p2.cuerpo.datos.map((m) => m.id_movimiento), p2.cuerpo.paginacion], [['3', '2'], { pagina: 2, limite: 2, total: 5 }]);
  const vacio = await pedir('GET', `${BASE}/movimientos?desde=2026-02-01&hasta=2026-02-02`, { token });
  assert.deepEqual([vacio.estado, vacio.cuerpo.datos, vacio.cuerpo.paginacion.total], [200, [], 0]);
  const limites = await pedir('GET', `${BASE}/movimientos?desde=2027-01-01&hasta=2027-01-02`, { token });
  assert.deepEqual(limites.cuerpo.datos, []);
  assert.deepEqual((await pedir('GET', `${BASE}/movimientos?desde=2026-12-31&hasta=2027-01-01`, { token })).cuerpo.datos.map((m) => m.id_movimiento), ['6']);
});

test('parámetros inválidos responden 400 entrada_invalida sin eco y sin consultar: fechas, períodos, filtros, paginación, repetidos, extra e intentos de inyección', async (t) => {
  const { pedir, sesionAdmin, doble } = await montar(t);
  const token = await sesionAdmin();
  const periodo = ['desde=2027-02-30&hasta=2027-03-01', 'desde=2027-01-01&hasta=2027-01-01', 'desde=2027-02-01&hasta=2027-01-01', 'desde=2027-01-01&hasta=2028-01-03', 'desde=2027-01-01', 'hasta=2027-02-01', 'desde=&hasta=2027-02-01', 'desde=2027-1-1&hasta=2027-02-01', 'desde=2027-01-01T00:00:00Z&hasta=2027-02-01', 'desde=1999-12-31&hasta=2000-01-02', 'desde=2027-01-01&desde=2027-01-02&hasta=2027-02-01', 'desde[a]=1&hasta=2027-02-01', 'desde=2027-01-01&hasta=2027-02-01&agrupar=dia', 'desde=2027-01-01&hasta=2027-02-01&top=5'];
  for (const consulta of periodo) for (const ruta of ['dashboard', 'pedidos-por-estado', 'movimientos', 'pagos']) assert.deepEqual(resumen(await pedir('GET', `${BASE}/${ruta}?${consulta}`, { token })), error(400, 'entrada_invalida'), `${ruta} ${consulta}`);
  const otros = [['inventario', 'estado=otro'], ['inventario', 'estado=agotado&estado=disponible'], ['inventario', 'producto=abc'], ['inventario', 'producto=01'], ['inventario', "producto=1%20OR%201%3D1"], ['inventario', "estado=x'%3B%20DROP%20TABLE%20inventarios"], ['inventario', 'pagina=0'], ['inventario', 'pagina=100001'], ['inventario', 'limite=0'], ['inventario', 'limite=101'], ['inventario', 'limite=1.5'], ['inventario', `${ENERO}`], ['movimientos', `${ENERO}&tipo=anulado`], ['movimientos', `${ENERO}&producto=-1`], ['movimientos', `${ENERO}&tipo=venta&tipo=salida`], ['movimientos', `${ENERO}&pagina=x`], ['movimientos', `${ENERO}&estado=entrada`], ['pedidos-por-estado', `${ENERO}&estado=pendiente`], ['dashboard', `${ENERO}&pagina=1`]];
  for (const [ruta, consulta] of otros) {
    const r = await pedir('GET', `${BASE}/${ruta}?${consulta}`, { token });
    assert.deepEqual(resumen(r), error(400, 'entrada_invalida'), `${ruta} ${consulta}`);
    assert.equal(JSON.stringify(r.cuerpo).includes('DROP'), false);
  }
  assert.equal(consultas(doble), 0);
  assert.equal((await pedir('GET', `${BASE}/movimientos?desde=2027-01-01&hasta=2028-01-02`, { token })).estado, 200);
  assert.equal(MAXIMO_DIAS_PERIODO, 366);
});

test('datos mínimos: ninguna respuesta incluye contacto, identificador de usuario, observaciones, motivos ni datos internos', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  for (const [ruta] of RUTAS) {
    const texto = JSON.stringify((await pedir('GET', `${BASE}/${ruta}?${ruta === 'inventario' ? '' : ENERO}`, { token })).cuerpo);
    for (const prohibido of ['id_usuario', 'correo', 'telefono', 'direccion', 'observaciones', 'dato interno', 'motivo', 'password', 'REF-SECRETA', 'referencia_pago', 'id_verificador']) assert.equal(texto.includes(prohibido), false, `${ruta} ${prohibido}`);
  }
});

test('un fallo de lectura o de permisos responde 503 no_disponible sin detalles internos', async (t) => {
  for (const [ruta, operacion] of [['dashboard', 'contarProductos'], ['dashboard', 'listarPedidosRecientes'], ['pedidos-por-estado', 'contarPedidosPorEstado'], ['inventario', 'listarInventario'], ['movimientos', 'listarMovimientos'], ['pagos', 'contarPagosPorMetodoEstado']]) {
    const { pedir, sesionAdmin } = await montar(t, { fallos: { [operacion]: true } });
    const r = await pedir('GET', `${BASE}/${ruta}?${ruta === 'inventario' ? '' : ENERO}`, { token: await sesionAdmin() });
    assert.deepEqual([...resumen(r), JSON.stringify(r.cuerpo).includes('secreto')], [503, { error: 'no_disponible' }, false], `${ruta} ${operacion}`);
  }
  const permisos = await montar(t);
  const token = await permisos.sesionAdmin();
  permisos.asignados.falla = true;
  assert.deepEqual(resumen(await permisos.pedir('GET', `${BASE}/inventario`, { token })), error(503, 'no_disponible'));
  assert.equal(consultas(permisos.doble), 0);
});

test('servicio: período por defecto igual al mes en curso en hora de Ecuador, reloj defectuoso y dependencias incompletas', async () => {
  const datos = datosReportes();
  const { repositorio, llamadas } = crearRepositorioReportes(datos);
  const servicio = (ahora) => crearReportesService({ repositorio, autorizarPermisos: async () => [], ahora });
  const periodoDe = async (iso) => (await servicio(() => new Date(iso)).pedidosPorEstado({ id_usuario: '1', rol: 'Administrador' }, undefined)).periodo;
  assert.deepEqual(await periodoDe('2027-01-15T12:00:00.000Z'), { desde: '2027-01-01', hasta: '2027-02-01' });
  assert.deepEqual(await periodoDe('2027-01-01T04:59:59.000Z'), { desde: '2026-12-01', hasta: '2027-01-01' });
  assert.deepEqual(await periodoDe('2027-01-01T05:00:00.000Z'), { desde: '2027-01-01', hasta: '2027-02-01' });
  assert.deepEqual(await periodoDe('2026-12-20T10:00:00.000Z'), { desde: '2026-12-01', hasta: '2027-01-01' });
  assert.deepEqual(await periodoDe('2028-02-29T23:00:00.000Z'), { desde: '2028-02-01', hasta: '2028-03-01' });
  assert.equal(llamadas[0].argumentos[0].inicio.toISOString(), '2027-01-01T05:00:00.000Z');
  assert.equal(llamadas[0].argumentos[0].fin.toISOString(), '2027-02-01T05:00:00.000Z');
  const actor = { id_usuario: '1', rol: 'Administrador' };
  for (const ahora of [() => 'hoy', () => new Date('x'), () => { throw new Error('reloj'); }]) await assert.rejects(servicio(ahora).dashboard(actor, undefined), (e) => e instanceof ErrorAdministracion && e.estado === 503 && e.codigo === 'no_disponible');
  assert.throws(() => crearReportesService({}), TypeError);
  assert.throws(() => crearReportesService({ repositorio, autorizarPermisos: async () => [], ahora: 5 }), TypeError);
  assert.throws(() => crearReportesService({ repositorio: { ...repositorio, listarMovimientos: undefined }, autorizarPermisos: async () => [] }), TypeError);
});

test('repositorio: consultas con bind, columnas sin datos personales, orden y límites fijos y errores sin SQL', async () => {
  const consultas = [];
  const sequelize = { query: async (sql, opciones) => { consultas.push([sql, opciones]); return sql.startsWith('SELECT COUNT(*) AS total') ? [{ total: 0 }] : []; } };
  const repositorio = crearReportesRepository({ sequelize });
  const inicio = new Date('2027-01-01T05:00:00.000Z');
  const fin = new Date('2027-02-01T05:00:00.000Z');
  await repositorio.listarMovimientos({ inicio, fin, producto: '3', tipo: 'venta', pagina: 2, limite: 10 });
  const [sql, opciones] = consultas[0];
  assert.deepEqual([opciones.bind, opciones.type, sql.includes('LIMIT 10 OFFSET 10'), sql.includes('ORDER BY m.fecha DESC, m.id_movimiento DESC'), sql.includes('motivo'), sql.includes('id_usuario'), sql.includes("'venta'")], [{ inicio, fin, producto: '3', tipo: 'venta' }, 'SELECT', true, true, false, false, false]);
  await repositorio.listarInventario({ estado: 'bajo_minimo', pagina: 1, limite: 5 });
  assert.deepEqual([consultas[2][0].includes('i.stock_actual > 0 AND i.stock_actual <= i.stock_minimo'), consultas[2][0].includes('ORDER BY i.id_producto ASC'), consultas[2][0].includes('correo')], [true, true, false]);
  await repositorio.contarPedidosPorEstado({ inicio, fin });
  assert.deepEqual([consultas.at(-1)[0].includes('p.fecha_pedido >= $inicio AND p.fecha_pedido < $fin'), consultas.at(-1)[0].includes('id_usuario')], [true, false]);
  await repositorio.listarPedidosRecientes({ limite: 10 });
  assert.equal(consultas.at(-1)[0].includes('id_usuario'), false);
  for (const parametros of [{ inicio, fin: 'x', pagina: 1, limite: 5 }, { inicio, fin, tipo: 'anulado', pagina: 1, limite: 5 }, { inicio, fin, producto: '03', pagina: 1, limite: 5 }, { inicio, fin, pagina: 0, limite: 5 }, { inicio, fin, pagina: 1, limite: 101 }]) await assert.rejects(repositorio.listarMovimientos(parametros), { codigo: 'entrada_invalida' });
  await assert.rejects(repositorio.listarInventario({ estado: 'x', pagina: 1, limite: 5 }), { codigo: 'entrada_invalida' });
  await assert.rejects(repositorio.listarPedidosRecientes({ limite: 0 }), { codigo: 'entrada_invalida' });
  assert.throws(() => crearReportesRepository({}), TypeError);
  const falla = crearReportesRepository({ sequelize: { query: async () => { throw new Error('SELECT secreto FROM pedidos'); } } });
  await assert.rejects(falla.contarProductos(), (e) => e instanceof ErrorReportesRepository && e.codigo === 'consulta_fallida' && !e.message.includes('secreto'));
  const inconsistente = crearReportesRepository({ sequelize: { query: async () => [{ estado: 'raro', cantidad: 1 }] } });
  await assert.rejects(inconsistente.contarPedidosPorEstado({ inicio, fin }), { codigo: 'consulta_fallida' });
  const completo = crearReportesRepository({ sequelize: { query: async (sql) => (sql.includes('GROUP BY') ? [{ estado: 'entregado', cantidad: '3' }] : sql.includes('inventarios i') && sql.includes('SUM') ? [{ agotados: '2', bajo_minimo: '1' }] : [{ id_pedido: 9, codigo: 'C', estado: 'entregado', fecha_pedido: new Date('2027-01-02T00:00:00Z'), total: '7.5' }]) } });
  assert.deepEqual((await completo.contarPedidosPorEstado({ inicio, fin })).entregado, 3);
  assert.deepEqual(await completo.contarExistenciasBajas(), { agotados: 2, bajo_minimo: 1 });
});

test('pagos: agrupa por método y estado con cantidad y suma exacta, ocho combinaciones, período [desde, hasta), fecha de referencia declarada y sin referencias ni usuario', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const r = await pedir('GET', `${BASE}/pagos?${ENERO}`, { token: await sesionAdmin() });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo.fecha_referencia, r.cuerpo.periodo, r.cuerpo.zona], [200, 'no-store', 'pagos.created_at', { desde: '2027-01-01', hasta: '2027-02-01' }, 'America/Guayaquil']);
  assert.deepEqual(r.cuerpo.datos.map((d) => [d.metodo, d.estado, d.cantidad, d.monto_total]), [
    ['efectivo', 'pendiente', 1, '26.00'], ['efectivo', 'en_verificacion', 0, '0.00'], ['efectivo', 'confirmado', 2, '10.60'], ['efectivo', 'rechazado', 0, '0.00'],
    ['banca_movil', 'pendiente', 0, '0.00'], ['banca_movil', 'en_verificacion', 1, '31.50'], ['banca_movil', 'confirmado', 0, '0.00'], ['banca_movil', 'rechazado', 1, '5.00']
  ]);
  assert.deepEqual(r.cuerpo.totales, { cantidad: 5, monto_total: '73.10' });
  assert.deepEqual(Object.keys(r.cuerpo.datos[0]).sort(), ['cantidad', 'estado', 'metodo', 'monto_total']);
  const vacio = await pedir('GET', `${BASE}/pagos?desde=2026-02-01&hasta=2026-02-02`, { token: await sesionAdmin() });
  assert.deepEqual([vacio.estado, vacio.cuerpo.totales, vacio.cuerpo.datos.every((d) => d.cantidad === 0 && d.monto_total === '0.00')], [200, { cantidad: 0, monto_total: '0.00' }, true]);
  const borde = await pedir('GET', `${BASE}/pagos?desde=2026-12-31&hasta=2027-01-01`, { token: await sesionAdmin() });
  assert.deepEqual([borde.cuerpo.totales], [{ cantidad: 1, monto_total: '7.00' }]);
});

test('exportación CSV de pedidos por estado y pagos: UTF-8 con BOM, CRLF, encabezados snake_case, cabeceras seguras y mismos datos del reporte', async (t) => {
  const { pedirCrudo, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  const r = await pedirCrudo(`${BASE}/pedidos-por-estado/exportacion?formato=csv&${ENERO}`, token);
  assert.deepEqual([r.estado, r.cabeceras.get('content-type'), r.cabeceras.get('content-disposition'), r.cabeceras.get('cache-control'), r.cabeceras.get('x-content-type-options')], [200, 'text/csv; charset=utf-8', 'attachment; filename="reporte-pedidos-por-estado-2027-01-01-2027-02-01.csv"', 'no-store', 'nosniff']);
  assert.deepEqual([...r.bytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF]);
  assert.equal(r.texto, 'estado,cantidad\r\npendiente,3\r\nconfirmado,1\r\nen_preparacion,1\r\npreparado,1\r\nentregado,2\r\ncancelado,2\r\n');
  const pagos = await pedirCrudo(`${BASE}/pagos/exportacion?formato=csv&${ENERO}`, token);
  assert.equal(pagos.cabeceras.get('content-disposition'), 'attachment; filename="reporte-pagos-2027-01-01-2027-02-01.csv"');
  assert.deepEqual(pagos.texto.split('\r\n').slice(0, 4), ['metodo,estado,cantidad,monto_total', 'efectivo,pendiente,1,26.00', 'efectivo,en_verificacion,0,0.00', 'efectivo,confirmado,2,10.60']);
  assert.equal(pagos.texto.includes('REF-SECRETA'), false);
});

test('exportación CSV de inventario y movimientos: columnas del contrato, cantidades con signo sin alterar, nombre de archivo seguro y vacío con solo encabezados', async (t) => {
  const { pedirCrudo, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  const inventario = await pedirCrudo(`${BASE}/inventario/exportacion?formato=csv&estado=bajo_minimo`, token);
  assert.deepEqual(inventario.texto.split('\r\n'), ['id_producto,nombre,activo,stock_actual,stock_minimo,estado', '2,Ron ficticio,true,3,3,bajo_minimo', '3,Licor inactivo,false,1,5,bajo_minimo', '']);
  assert.match(inventario.cabeceras.get('content-disposition'), /^attachment; filename="reporte-inventario-[0-9]{4}-[0-9]{2}-[0-9]{2}\.csv"$/);
  const movimientos = await pedirCrudo(`${BASE}/movimientos/exportacion?formato=csv&${ENERO}&producto=1`, token);
  assert.deepEqual(movimientos.texto.split('\r\n'), ['id_movimiento,id_producto,nombre,tipo,cantidad_cambio,fecha,referencia_tipo,referencia_id', '5,1,Vino ficticio,reversion,2,2027-01-08T15:00:00.000Z,pedido,4', '2,1,Vino ficticio,venta,-2,2027-01-06T15:00:00.000Z,pedido,4', '1,1,Vino ficticio,entrada,10,2027-01-05T15:00:00.000Z,,', '']);
  for (const prohibido of ['motivo', 'id_usuario']) assert.equal(movimientos.texto.includes(prohibido), false, prohibido);
  const vacio = await pedirCrudo(`${BASE}/movimientos/exportacion?formato=csv&desde=2026-02-01&hasta=2026-02-02`, token);
  assert.deepEqual([vacio.estado, vacio.texto], [200, 'id_movimiento,id_producto,nombre,tipo,cantidad_cambio,fecha,referencia_tipo,referencia_id\r\n']);
});

test('exportación CSV: escapa fórmulas con apóstrofo en textos, comillas, comas y saltos de línea, sin alterar los números', async (t) => {
  const datos = datosReportes();
  const nombres = ['=1+1', '+SUMA(A1)', '-2+3', '@cmd', '\tvalor', '\rvalor', 'Ron, añejo', 'Vino "ficticio"', 'línea 1\nlínea 2', '=HYPERLINK("x","y")'];
  datos.productos = nombres.map((nombre, i) => ({ id_producto: String(i + 1), nombre, activo: true }));
  datos.inventarios = nombres.map((_, i) => ({ id_producto: String(i + 1), stock_actual: 5, stock_minimo: 1 }));
  const { pedirCrudo, sesionAdmin } = await montar(t, { datos });
  const r = await pedirCrudo(`${BASE}/inventario/exportacion?formato=csv`, await sesionAdmin());
  const filas = r.texto.split('\r\n');
  assert.deepEqual(filas.slice(1, 7).map((linea) => linea.split(',').slice(0, 2).join(',')), ["1,'=1+1", "2,'+SUMA(A1)", "3,'-2+3", "4,'@cmd", "5,'\tvalor", '6,"\'\rvalor"']);
  assert.equal(r.texto.includes('"\'\rvalor"'), true);
  assert.equal(r.texto.includes('"Ron, añejo"'), true);
  assert.equal(r.texto.includes('"línea 1\nlínea 2"'), true);
  assert.equal(r.texto.includes('"\'=HYPERLINK(""x"",""y"")"'), true);
  const lineas = r.texto.split('\r\n');
  assert.equal(lineas[0], 'id_producto,nombre,activo,stock_actual,stock_minimo,estado');
  assert.equal(r.texto.includes(',5,1,disponible'), true);
});

test('exportación CSV: 20 000 filas se entregan y 20 001 responden 422 exportacion_excede_limite con el límite y sin archivo', async (t) => {
  const datos = datosReportes();
  const base = new Date('2027-01-15T12:00:00.000Z').getTime();
  datos.movimientos = Array.from({ length: 20001 }, (_, i) => ({ id_movimiento: String(i + 1), id_producto: '1', tipo: 'entrada', cantidad_cambio: 1, fecha: new Date(base + i * 1000), referencia_tipo: null, referencia_id: null }));
  const { pedirCrudo, sesionAdmin } = await montar(t, { datos });
  const token = await sesionAdmin();
  const exceso = await pedirCrudo(`${BASE}/movimientos/exportacion?formato=csv&${ENERO}`, token);
  assert.deepEqual([exceso.estado, JSON.parse(exceso.texto), exceso.cabeceras.get('content-disposition'), exceso.cabeceras.get('content-type')], [422, { error: 'exportacion_excede_limite', detalle: { limite: 20000 } }, null, 'application/json; charset=utf-8']);
  datos.movimientos.pop();
  const justo = await pedirCrudo(`${BASE}/movimientos/exportacion?formato=csv&${ENERO}`, token);
  assert.deepEqual([justo.estado, justo.texto.split('\r\n').length], [200, 20002]);
});

test('exportación CSV: exige reportes.consultar y reportes.exportar, valida antes del permiso y rechaza formatos, parámetros de paginación y reportes no exportables', async (t) => {
  for (const faltante of [PERMISOS_REPORTES.exportar, PERMISOS_REPORTES.reportes]) {
    const { pedirCrudo, sesionAdmin, doble } = await montar(t, { permisos: TODOS.filter((p) => p !== faltante) });
    const token = await sesionAdmin();
    const r = await pedirCrudo(`${BASE}/pedidos-por-estado/exportacion?formato=csv&${ENERO}`, token);
    assert.deepEqual([r.estado, JSON.parse(r.texto)], [403, { error: 'sin_permiso' }], faltante);
    assert.equal((await pedirCrudo(`${BASE}/pedidos-por-estado/exportacion?formato=csv&desde=2027-02-30&hasta=2027-03-01`, token)).estado, 400);
    assert.equal(consultas(doble), 0);
  }
  const { pedirCrudo, sesionAdmin, sesionUsuario, doble } = await montar(t);
  const token = await sesionAdmin();
  for (const consulta of ['', 'formato=pdf', 'formato=CSV', 'formato=csv&formato=csv', 'formato=csv&pagina=1', 'formato=csv&limite=5', `formato=csv&${ENERO}&otro=1`, 'formato=csv&desde=2027-01-01', 'formato=csv&estado=bajo_minimo', `formato=csv&${ENERO}&tipo=anulado`]) {
    const r = await pedirCrudo(`${BASE}/movimientos/exportacion?${consulta}`, token);
    assert.deepEqual([r.estado, JSON.parse(r.texto)], [400, { error: 'entrada_invalida' }], consulta);
  }
  assert.equal((await pedirCrudo(`${BASE}/inventario/exportacion?formato=csv&estado=otro`, token)).estado, 400);
  assert.equal((await pedirCrudo(`${BASE}/inventario/exportacion?formato=csv&producto=01`, token)).estado, 400);
  for (const ruta of ['anuladas', 'productos-mas-vendidos', 'ventas-detalle', 'dashboard', 'otro']) assert.deepEqual([(await pedirCrudo(`${BASE}/${ruta}/exportacion?formato=csv&${ENERO}`, token)).estado], [404], ruta);
  assert.equal(consultas(doble), 0);
  for (const sinSesion of [undefined, 'a'.repeat(40), await sesionUsuario()]) {
    const r = await pedirCrudo(`${BASE}/pagos/exportacion?formato=csv&${ENERO}`, sinSesion);
    assert.deepEqual([r.estado, JSON.parse(r.texto)], [401, { error: 'sesion_no_valida' }]);
  }
});

test('exportación CSV: un fallo de lectura responde 503 no_disponible sin archivo ni detalles internos', async (t) => {
  for (const [reporte, operacion] of [['pedidos-por-estado', 'contarPedidosPorEstado'], ['pagos', 'contarPagosPorMetodoEstado'], ['inventario', 'exportarInventario'], ['movimientos', 'exportarMovimientos']]) {
    const { pedirCrudo, sesionAdmin } = await montar(t, { fallos: { [operacion]: true } });
    const r = await pedirCrudo(`${BASE}/${reporte}/exportacion?formato=csv&${reporte === 'inventario' ? '' : ENERO}`, await sesionAdmin());
    assert.deepEqual([r.estado, JSON.parse(r.texto), r.cabeceras.get('content-disposition')], [503, { error: 'no_disponible' }, null], reporte);
  }
});

test('utilidades CSV: escape de fórmulas solo en texto, comillas por coma, comilla, CR y LF, nulos vacíos y nombre de archivo seguro', async () => {
  const { celdaCsv, escaparFormula, generarCsv, nombreArchivoSeguro } = await import('../src/utils/csv.js');
  assert.deepEqual(['=a', '+a', '-a', '@a', '\ta', '\ra', 'a=', '', 'texto'].map(escaparFormula), ["'=a", "'+a", "'-a", "'@a", "'\ta", "'\ra", 'a=', '', 'texto']);
  assert.deepEqual([celdaCsv(-5, 'numero'), celdaCsv('-5', 'numero'), celdaCsv('-5'), celdaCsv(null), celdaCsv(undefined), celdaCsv(true, 'numero'), celdaCsv('a,b'), celdaCsv('a"b'), celdaCsv('a\nb'), celdaCsv('=a,b')], ['-5', '-5', "'-5", '', '', 'true', '"a,b"', '"a""b"', '"a\nb"', '"\'=a,b"']);
  assert.equal(generarCsv([{ clave: 'a', tipo: 'texto' }], []), '\uFEFFa\r\n');
  assert.equal(nombreArchivoSeguro('reporte', 'Pagos/../x', '2027-01-01'), 'reporte-pagos-..-x-2027-01-01.csv'.replace('..', '--'));
  assert.equal(/^[a-z0-9-]+\.csv$/.test(nombreArchivoSeguro('reporte', '<script>"\r\n', '2027-01-01')), true);
});

test('auditoría de exportaciones: cada CSV exitoso registra exportar_reporte con reporte, desde, hasta y filas, sin contenido ni datos personales, y los rechazos no registran nada', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const r = await m.pedirCrudo(`${BASE}/pedidos-por-estado/exportacion?formato=csv&${ENERO}`, token);
  assert.equal(r.estado, 200);
  assert.deepEqual(m.auditorias.map((a) => [a.accion, a.entidad, a.id_usuario, a.id_registro, a.detalle]), [['exportar_reporte', 'reportes', '1', null, { reporte: 'pedidos-por-estado', desde: '2027-01-01', hasta: '2027-02-01', filas: 6 }]]);
  await m.pedirCrudo(`${BASE}/pagos/exportacion?formato=csv&${ENERO}`, token);
  await m.pedirCrudo(`${BASE}/movimientos/exportacion?formato=csv&${ENERO}&producto=1`, token);
  const inventario = await m.pedirCrudo(`${BASE}/inventario/exportacion?formato=csv&estado=bajo_minimo`, token);
  assert.deepEqual(m.auditorias.slice(1).map((a) => [a.detalle.reporte, a.detalle.desde, a.detalle.hasta, a.detalle.filas]), [['pagos', '2027-01-01', '2027-02-01', m.auditorias[1].detalle.filas], ['movimientos', '2027-01-01', '2027-02-01', m.auditorias[2].detalle.filas], ['inventario', null, null, inventario.texto.split('\r\n').filter((linea) => linea !== '').length - 1]]);
  assert.equal(m.auditorias.every((a) => a.fecha instanceof Date && a.created_at === a.fecha && Object.keys(a.detalle).sort().join() === 'desde,filas,hasta,reporte'), true);
  assert.equal(/REF-SECRETA|estado,cantidad|correo|telefono|@example/.test(JSON.stringify(m.auditorias)), false);
  const antes = m.auditorias.length;
  for (const ruta of ['pedidos-por-estado/exportacion?formato=pdf', 'pedidos-por-estado/exportacion?formato=csv&desde=2027-02-01&hasta=2027-01-01', 'productos-mas-vendidos/exportacion?formato=csv', 'pagos/exportacion']) assert.notEqual((await m.pedirCrudo(`${BASE}/${ruta}`, token)).estado, 200, ruta);
  assert.equal((await m.pedirCrudo(`${BASE}/pagos?${ENERO}`, token)).estado, 200);
  assert.equal(m.auditorias.length, antes);
  const sinPermiso = await montar(t, { permisos: [...PERMISOS_CARGA, PERMISOS_REPORTES.reportes] });
  assert.equal((await sinPermiso.pedirCrudo(`${BASE}/pagos/exportacion?formato=csv&${ENERO}`, await sinPermiso.sesionAdmin())).estado, 403);
  assert.deepEqual([sinPermiso.auditorias.length], [0]);
});

test('auditoría de exportaciones: si la auditoría falla responde 503 no_disponible sin entregar el archivo ni detalles', async (t) => {
  const m = await montar(t, { fallaAuditoria: true });
  const token = await m.sesionAdmin();
  for (const [ruta, consulta] of [['pedidos-por-estado', ENERO], ['pagos', ENERO], ['inventario', 'estado=bajo_minimo'], ['movimientos', ENERO]]) {
    const r = await m.pedirCrudo(`${BASE}/${ruta}/exportacion?formato=csv&${consulta}`, token);
    assert.deepEqual([r.estado, r.cabeceras.get('content-type'), r.cabeceras.get('content-disposition'), JSON.parse(r.texto), r.texto.includes('secreto')], [503, 'application/json; charset=utf-8', null, { error: 'no_disponible' }, false], ruta);
  }
  assert.equal(m.auditorias.length, 0);
});

test('el servicio de reportes acepta un registrador de exportaciones opcional y rechaza uno que no sea una función', () => {
  const repositorio = crearRepositorioReportes({ ...datosReportes() }).repositorio;
  assert.doesNotThrow(() => crearReportesService({ repositorio, autorizarPermisos: async () => [] }));
  assert.doesNotThrow(() => crearReportesService({ repositorio, autorizarPermisos: async () => [], registrarExportacion: async () => {} }));
  assert.throws(() => crearReportesService({ repositorio, autorizarPermisos: async () => [], registrarExportacion: 5 }), TypeError);
});