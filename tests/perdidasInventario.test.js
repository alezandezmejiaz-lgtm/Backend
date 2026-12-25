import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { CAUSAS_PERDIDA, PERMISOS_INVENTARIO, crearInventarioService } from '../src/services/inventarioService.js';
import { crearReportesService } from '../src/services/reportesService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { catalogoPermisos } from './dobles/cuentasAdminDobles.js';
import { crearAlmacenInventario } from './dobles/inventarioDobles.js';
import { crearRepositorioReportes } from './dobles/reportesDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const RUTA = '/api/admin/inventario/perdidas';
const CLAVE_IDEMPOTENCIA = 'perdida-ficticia-0123456789';
const CODIGOS = [...PERMISOS_CARGA, 'inventario.consultar', 'inventario.entrada', 'inventario.salida', 'inventario.ajustar', 'inventario.minimo', 'inventario.perdidas'];
const cuerpo = (cambios = {}) => ({ id_producto: '10', causa: 'danado', cantidad: 2, ...cambios });

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));

async function montar(t, { conServicio = true, quitar = [], fallos = {}, stock = 5 } = {}) {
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
  const inventarios = [{ id_producto: '10', stock_actual: stock, stock_minimo: 2 }, { id_producto: '20', stock_actual: 0, stock_minimo: 0 }];
  const movimientos = [];
  const almacen = crearAlmacenInventario({ cuentas, permisos, rolPermisos, auditorias, productos, inventarios, movimientos, fallos });
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: almacen.codigosDeRol },
    altas: { crearAuditoria: almacen.crearAuditoria, existeSesionCerrada: buscarCierresDoble(auditorias) },
    listados: {},
    ...(conServicio ? { inventario: almacen.repositorio } : {})
  };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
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
  return { pedir, sesionAdmin: () => iniciar('/api/admin/sesion', 'admin@example.test', CLAVE_ADMIN), sesionUsuario: () => iniciar('/api/usuarios/sesion', 'titular@example.test', CLAVE_USUARIO), cuentas, auditorias, almacen, inventarios, movimientos, stock: (id = '10') => inventarios.find((i) => i.id_producto === id).stock_actual };
}

const resumen = ({ estado, cuerpo: respuesta }) => [estado, respuesta];
const error = (estado, codigo) => [estado, { error: codigo }];

test('sin repositorios.inventario la ruta de pérdidas no existe', async (t) => {
  const { pedir, sesionAdmin } = await montar(t, { conServicio: false });
  assert.deepEqual(resumen(await pedir('POST', RUTA, { token: await sesionAdmin(), cuerpo: cuerpo() })), error(404, 'no_encontrado'));
});

test('401 sesion_no_valida sin credencial, con token inválido, de Usuario o de cuenta inactiva, también con cuerpo mal formado, sin tocar el inventario', async (t) => {
  const { pedir, sesionAdmin, sesionUsuario, cuentas, almacen, movimientos } = await montar(t);
  const admin = await sesionAdmin();
  const usuario = await sesionUsuario();
  for (const token of [undefined, 'a'.repeat(40), usuario]) assert.deepEqual(resumen(await pedir('POST', RUTA, { token, cuerpo: cuerpo() })), error(401, 'sesion_no_valida'));
  assert.deepEqual(resumen(await pedir('POST', RUTA, { crudo: '{no-json' })), error(401, 'sesion_no_valida'));
  cuentas[0].estado = 'inactivo';
  assert.deepEqual(resumen(await pedir('POST', RUTA, { token: admin, cuerpo: cuerpo() })), error(401, 'sesion_no_valida'));
  assert.deepEqual([almacen.contadores.bloqueos, movimientos.length], [0, 0]);
});

test('403 sin_permiso sin inventario.perdidas aunque tenga inventario.salida; el cuerpo inválido sin permiso da 400 y nada se bloquea ni se escribe', async (t) => {
  const { pedir, sesionAdmin, almacen, auditorias, movimientos, stock } = await montar(t, { quitar: [PERMISOS_INVENTARIO.perdidas] });
  const token = await sesionAdmin();
  assert.deepEqual(resumen(await pedir('POST', RUTA, { token, cuerpo: cuerpo() })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await pedir('POST', RUTA, { token, cuerpo: cuerpo({ causa: 'dañado' }) })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/inventario/10/salidas', { token, cuerpo: { cantidad: 1 } }))[0], 201);
  assert.deepEqual([almacen.contadores.bloqueos, auditorias.length, movimientos.length, stock()], [1, 1, 1, 4]);
});

test('pérdida válida: descuenta con bloqueo, registra una salida con motivo normalizado y referencia perdida, audita con la observación y no crea venta ni pedido', async (t) => {
  const { pedir, sesionAdmin, stock, movimientos, auditorias } = await montar(t);
  const r = await pedir('POST', RUTA, { token: await sesionAdmin(), cuerpo: cuerpo({ observacion: 'Se cayó la caja' }) });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [201, 'no-store']);
  assert.deepEqual(r.cuerpo, { id_movimiento: movimientos[0].id_movimiento, id_producto: '10', tipo: 'salida', causa: 'danado', cantidad: 2, cantidad_cambio: -2, stock_anterior: 5, stock_actual: 3, stock_minimo: 2, estado: 'disponible', repetida: false, valorada: false });
  assert.equal(stock(), 3);
  assert.deepEqual(movimientos.map((m) => [m.tipo, m.cantidad_cambio, m.motivo, m.referencia_tipo, m.referencia_id, m.id_usuario, m.id_producto]), [['salida', -2, 'perdida:danado', 'perdida', null, '1', '10']]);
  assert.equal(movimientos[0].motivo.includes('caja'), false);
  assert.equal(auditorias.length, 1);
  assert.deepEqual([auditorias[0].accion, auditorias[0].entidad, auditorias[0].id_registro, auditorias[0].id_usuario], ['registrar_perdida', 'inventarios', '10', '1']);
  assert.deepEqual(auditorias[0].detalle, { resultado: 'exito', id_movimiento: movimientos[0].id_movimiento, id_producto: '10', causa: 'danado', cantidad: 2, cantidad_cambio: -2, stock_anterior: 5, stock_nuevo: 3, observacion: 'Se cayó la caja', valorada: false });
  assert.equal(movimientos.some((m) => ['venta', 'reversion'].includes(m.tipo) || m.referencia_id !== null), false);
  assert.equal(JSON.stringify([r.cuerpo, movimientos, auditorias]).match(/costo|valor(?!ada)|precio|venta_|pedido/i), null);
});

test('las tres causas generan exactamente perdida:danado, perdida:roto y perdida:caducado; sin observación no se audita ninguna', async (t) => {
  assert.deepEqual([...CAUSAS_PERDIDA], ['danado', 'roto', 'caducado']);
  const { pedir, sesionAdmin, movimientos, auditorias, stock } = await montar(t, { stock: 10 });
  const token = await sesionAdmin();
  for (const causa of CAUSAS_PERDIDA) assert.equal((await pedir('POST', RUTA, { token, cuerpo: cuerpo({ causa, cantidad: 1 }) })).estado, 201, causa);
  assert.deepEqual(movimientos.map((m) => m.motivo), ['perdida:danado', 'perdida:roto', 'perdida:caducado']);
  assert.deepEqual([stock(), auditorias.every((a) => !Object.hasOwn(a.detalle, 'observacion'))], [7, true]);
});

test('nunca deja stock negativo: la cantidad mayor que el stock responde 409 stock_insuficiente sin cambios, la igual lo deja en cero y el producto sin existencias también rechaza', async (t) => {
  const { pedir, sesionAdmin, stock, movimientos, auditorias } = await montar(t);
  const token = await sesionAdmin();
  assert.deepEqual(resumen(await pedir('POST', RUTA, { token, cuerpo: cuerpo({ cantidad: 6 }) })), error(409, 'stock_insuficiente'));
  assert.deepEqual(resumen(await pedir('POST', RUTA, { token, cuerpo: cuerpo({ id_producto: '20', cantidad: 1 }) })), error(409, 'stock_insuficiente'));
  assert.deepEqual([stock(), stock('20'), movimientos.length, auditorias.length], [5, 0, 0, 0]);
  const justo = await pedir('POST', RUTA, { token, cuerpo: cuerpo({ cantidad: 5 }) });
  assert.deepEqual([justo.estado, justo.cuerpo.stock_actual, justo.cuerpo.estado, stock()], [201, 0, 'agotado', 0]);
  assert.deepEqual(resumen(await pedir('POST', RUTA, { token, cuerpo: cuerpo({ cantidad: 1 }) })), error(409, 'stock_insuficiente'));
  assert.equal(stock(), 0);
});

test('cuerpo cerrado: causa sin tilde, cantidad entera de 1 a 1.000.000, observación de hasta 200 caracteres y ningún campo ajeno; 404 sin inventario', async (t) => {
  const { pedir, sesionAdmin, movimientos, auditorias, almacen } = await montar(t);
  const token = await sesionAdmin();
  const invalidos = [undefined, [], 'x', {}, { id_producto: '10', causa: 'danado' }, { causa: 'danado', cantidad: 1 }, { id_producto: '10', cantidad: 1 },
    cuerpo({ causa: 'dañado' }), cuerpo({ causa: 'Danado' }), cuerpo({ causa: 'otro' }), cuerpo({ causa: '' }), cuerpo({ causa: null }), cuerpo({ causa: ['roto'] }),
    cuerpo({ cantidad: 0 }), cuerpo({ cantidad: -1 }), cuerpo({ cantidad: 1.5 }), cuerpo({ cantidad: '2' }), cuerpo({ cantidad: null }), cuerpo({ cantidad: 1000001 }),
    cuerpo({ id_producto: 'abc' }), cuerpo({ id_producto: '010' }), cuerpo({ id_producto: 10 }), cuerpo({ id_producto: '0' }),
    cuerpo({ observacion: '' }), cuerpo({ observacion: '   ' }), cuerpo({ observacion: 'a'.repeat(201) }), cuerpo({ observacion: 'a\nb' }), cuerpo({ observacion: 5 }), cuerpo({ observacion: null }),
    cuerpo({ tipo: 'venta' }), cuerpo({ motivo: 'perdida:roto' }), cuerpo({ referencia_tipo: 'pedido' }), cuerpo({ referencia_id: '1' }), cuerpo({ id_usuario: '2' }), cuerpo({ stock_actual: 9 }), cuerpo({ costo: '1.00' }), cuerpo({ valor: 5 }), cuerpo({ clave_idempotencia: CLAVE_IDEMPOTENCIA })];
  for (const contenido of invalidos) assert.deepEqual(resumen(await pedir('POST', RUTA, { token, cuerpo: contenido })), error(400, 'entrada_invalida'), JSON.stringify(contenido));
  assert.deepEqual(resumen(await pedir('POST', RUTA, { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('POST', RUTA, { token, cuerpo: cuerpo({ observacion: 'a'.repeat(5000) }) })), error(413, 'entrada_invalida'));
  assert.deepEqual([almacen.contadores.bloqueos, movimientos.length, auditorias.length], [0, 0, 0]);
  assert.equal((await pedir('POST', RUTA, { token, cuerpo: cuerpo({ cantidad: 1000000, id_producto: '20' }) })).estado, 409);
  assert.equal((await pedir('POST', RUTA, { token, cuerpo: cuerpo({ observacion: 'a'.repeat(200), cantidad: 1 }) })).estado, 201);
  assert.deepEqual(resumen(await pedir('POST', RUTA, { token, cuerpo: cuerpo({ id_producto: '99' }) })), error(404, 'no_encontrado'));
});

test('idempotencia opcional con la cabecera Idempotency-Key: la repetición responde 200 sin escribir; otro cuerpo da 409; una clave inválida 400; sin clave cada solicitud registra una pérdida', async (t) => {
  const { pedir, sesionAdmin, stock, movimientos, auditorias } = await montar(t, { stock: 20 });
  const token = await sesionAdmin();
  const cabeceras = { 'Idempotency-Key': CLAVE_IDEMPOTENCIA };
  const primera = await pedir('POST', RUTA, { token, cuerpo: cuerpo({ observacion: 'detalle' }), cabeceras });
  assert.deepEqual([primera.estado, primera.cuerpo.repetida, stock()], [201, false, 18]);
  assert.equal(auditorias[0].detalle.clave_huella.length, 64);
  assert.equal(JSON.stringify(auditorias).includes(CLAVE_IDEMPOTENCIA), false);
  const repetida = await pedir('POST', RUTA, { token, cuerpo: cuerpo({ observacion: 'detalle' }), cabeceras });
  assert.deepEqual([repetida.estado, repetida.cuerpo, stock(), movimientos.length, auditorias.length], [200, { ...primera.cuerpo, repetida: true }, 18, 1, 1]);
  for (const distinto of [cuerpo({ cantidad: 3, observacion: 'detalle' }), cuerpo({ causa: 'roto', observacion: 'detalle' }), cuerpo({ observacion: 'otro' }), cuerpo({ id_producto: '20', observacion: 'detalle' })]) assert.deepEqual(resumen(await pedir('POST', RUTA, { token, cuerpo: distinto, cabeceras })), error(409, 'clave_idempotencia_reutilizada'), JSON.stringify(distinto));
  for (const invalida of ['corta', 'con espacios en la clave de prueba', 'a'.repeat(65)]) assert.deepEqual(resumen(await pedir('POST', RUTA, { token, cuerpo: cuerpo(), cabeceras: { 'Idempotency-Key': invalida } })), error(400, 'entrada_invalida'), invalida);
  await pedir('POST', RUTA, { token, cuerpo: cuerpo() });
  await pedir('POST', RUTA, { token, cuerpo: cuerpo() });
  assert.deepEqual([stock(), movimientos.length], [14, 3]);
  const simultaneas = await Promise.all([1, 2].map(() => pedir('POST', RUTA, { token, cuerpo: cuerpo({ cantidad: 1 }), cabeceras: { 'Idempotency-Key': 'perdida-concurrente-98765' } })));
  assert.deepEqual([simultaneas.map((r) => [r.estado, r.cuerpo.repetida]).sort(), stock()], [[[200, true], [201, false]], 13]);
});

test('concurrencia simulada: dos pérdidas por la última unidad dejan una sola y el stock en cero', async (t) => {
  const { pedir, sesionAdmin, stock, movimientos } = await montar(t, { stock: 1 });
  const token = await sesionAdmin();
  const respuestas = await Promise.all([1, 2].map(() => pedir('POST', RUTA, { token, cuerpo: cuerpo({ cantidad: 1 }) })));
  assert.deepEqual(respuestas.map((r) => r.estado).sort(), [201, 409]);
  assert.deepEqual([stock(), movimientos.length], [0, 1]);
  const otras = await montar(t, { stock: 10 });
  const tokenOtras = await otras.sesionAdmin();
  const tres = await Promise.all([3, 3, 3].map((cantidad) => otras.pedir('POST', RUTA, { token: tokenOtras, cuerpo: cuerpo({ cantidad }) })));
  assert.deepEqual([tres.map((r) => r.estado).sort(), otras.stock()], [[201, 201, 201], 1]);
});

test('reintentos 1213 y 1205 hasta 3 intentos, 503 conflicto_concurrencia al agotarlos y rollback total ante fallos de escritura o de auditoría', async (t) => {
  const reintento = await montar(t, { fallos: { interbloqueos: 2 } });
  assert.equal((await reintento.pedir('POST', RUTA, { token: await reintento.sesionAdmin(), cuerpo: cuerpo() })).estado, 201);
  assert.deepEqual([reintento.almacen.contadores.bloqueos, reintento.stock(), reintento.movimientos.length], [3, 3, 1]);
  const agotado = await montar(t, { fallos: { interbloqueos: 3 } });
  assert.deepEqual(resumen(await agotado.pedir('POST', RUTA, { token: await agotado.sesionAdmin(), cuerpo: cuerpo() })), error(503, 'conflicto_concurrencia'));
  assert.deepEqual([agotado.stock(), agotado.movimientos.length, agotado.auditorias.length], [5, 0, 0]);
  const auditoria = await montar(t, { fallos: { auditar: (datos) => datos.accion === 'registrar_perdida' } });
  assert.deepEqual(resumen(await auditoria.pedir('POST', RUTA, { token: await auditoria.sesionAdmin(), cuerpo: cuerpo() })), error(503, 'no_disponible'));
  assert.deepEqual([auditoria.stock(), auditoria.movimientos.length, auditoria.auditorias.length], [5, 0, 0]);
  const movimiento = await montar(t, { fallos: { movimiento: true } });
  assert.deepEqual(resumen(await movimiento.pedir('POST', RUTA, { token: await movimiento.sesionAdmin(), cuerpo: cuerpo() })), error(503, 'no_disponible'));
  assert.equal(movimiento.stock(), 5);
});

test('la consulta de movimientos existente lista la pérdida como salida con su motivo y el reporte de movimientos de TSK-162 la muestra como salida sin motivo', async (t) => {
  const { pedir, sesionAdmin, movimientos } = await montar(t);
  const token = await sesionAdmin();
  await pedir('POST', RUTA, { token, cuerpo: cuerpo({ observacion: 'detalle interno' }) });
  const lista = await pedir('GET', '/api/admin/inventario/10/movimientos?tipo=salida', { token });
  assert.deepEqual(lista.cuerpo.movimientos.map((m) => [m.tipo, m.cantidad_cambio, m.motivo, m.referencia_tipo]), [['salida', -2, 'perdida:danado', 'perdida']]);
  assert.equal(JSON.stringify(lista.cuerpo).includes('detalle interno'), false);
  const productos = [{ id_producto: '10', nombre: 'Cerveza Lager', activo: true }];
  const { repositorio } = crearRepositorioReportes({ pedidos: [], productos, inventarios: [], movimientos: movimientos.map((m) => ({ ...m, fecha: new Date(m.fecha) })) });
  const reportes = crearReportesService({ repositorio, autorizarPermisos: async () => [], ahora: () => new Date(movimientos[0].fecha) });
  const reporte = await reportes.movimientos({ id_usuario: '1', rol: 'Administrador' }, undefined);
  assert.deepEqual(reporte.datos.map((m) => [m.tipo, m.cantidad_cambio, m.nombre, m.referencia_tipo, Object.hasOwn(m, 'motivo')]), [['salida', -2, 'Cerveza Lager', 'perdida', false]]);
  assert.deepEqual((await reportes.movimientos({ id_usuario: '1', rol: 'Administrador' }, { tipo: 'salida' })).paginacion.total, 1);
});

test('servicio: exige el permiso inventario.perdidas antes de abrir la transacción y valida la clave de idempotencia', async () => {
  const almacen = crearAlmacenInventario({ cuentas: [], permisos: [], rolPermisos: [], auditorias: [], productos: [{ id_producto: '10', nombre: 'P' }], inventarios: [{ id_producto: '10', stock_actual: 5, stock_minimo: 1 }], movimientos: [] });
  const pedidos = [];
  const servicio = crearInventarioService({ repositorio: almacen.repositorio, autorizarPermisos: async (actor, requeridos) => { pedidos.push(requeridos); throw Object.assign(new Error('x'), { estado: 403, codigo: 'sin_permiso' }); }, enTransaccion: almacen.enTransaccion, crearAuditoria: almacen.crearAuditoria });
  await assert.rejects(servicio.registrarPerdida({ id_usuario: '1', rol: 'Administrador' }, cuerpo(), undefined), { estado: 403 });
  assert.deepEqual([pedidos, almacen.contadores.bloqueos, PERMISOS_INVENTARIO.perdidas], [[['inventario.perdidas']], 0, 'inventario.perdidas']);
  await assert.rejects(servicio.registrarPerdida({ id_usuario: '1', rol: 'Administrador' }, cuerpo(), 5), { estado: 400, codigo: 'entrada_invalida' });
  assert.equal(pedidos.length, 1);
});
