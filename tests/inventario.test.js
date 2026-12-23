import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { ErrorAdministracion } from '../src/services/administracionService.js';
import { descontarPorPedido, restituirPorPedido } from '../src/services/inventarioPedidoService.js';
import { ErrorPedido } from '../src/services/pedidoService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { catalogoPermisos } from './dobles/cuentasAdminDobles.js';
import { crearAlmacenInventario } from './dobles/inventarioDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const BASE = '/api/admin/inventario';
const PERMISOS = ['inventario.consultar', 'inventario.entrada', 'inventario.salida', 'inventario.ajustar', 'inventario.minimo'];
const CODIGOS = [...PERMISOS_CARGA, ...PERMISOS];
const MAXIMO_INT = 2147483647;

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));

function datosBase() {
  return {
    productos: [{ id_producto: '10', nombre: 'Cerveza Lager' }, { id_producto: '20', nombre: 'Vino Tinto' }, { id_producto: '40', nombre: 'Agua Mineral' }, { id_producto: '50', nombre: 'Ron Añejo' }, { id_producto: '99', nombre: 'Sin inventario' }],
    inventarios: [{ id_producto: '10', stock_actual: 5, stock_minimo: 2 }, { id_producto: '20', stock_actual: 0, stock_minimo: 0 }, { id_producto: '40', stock_actual: 100, stock_minimo: 10 }, { id_producto: '50', stock_actual: MAXIMO_INT - 10, stock_minimo: 0 }]
  };
}

async function montar(t, { conServicio = true, quitar = [], fallos = {} } = {}) {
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
  const { productos, inventarios } = datosBase();
  const almacen = crearAlmacenInventario({ cuentas, permisos, rolPermisos, auditorias, productos, inventarios, fallos });
  const registros = [];
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  t.after(() => Object.assign(console, originales));
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: almacen.codigosDeRol },
    altas: { crearAuditoria: almacen.crearAuditoria, existeSesionCerrada: buscarCierresDoble(auditorias) },
    listados: {}
  };
  if (conServicio) repositorios.inventario = almacen.repositorio;
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo, token, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(cuerpo !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const sesionAdmin = async () => { const { cuerpo } = await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: CLAVE_ADMIN } }); auditorias.length = 0; return cuerpo.token; };
  const sesionUsuario = async () => { const { cuerpo } = await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: 'titular@example.test', contrasena: CLAVE_USUARIO } }); auditorias.length = 0; return cuerpo.token; };
  const stock = (id) => inventarios.find((i) => i.id_producto === id);
  return { pedir, sesionAdmin, sesionUsuario, cuentas, auditorias, almacen, registros, stock, inventarios, movimientos: almacen.movimientos };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const OPERACIONES = [
  ['GET', BASE, undefined, 'inventario.consultar'],
  ['GET', `${BASE}/10/movimientos`, undefined, 'inventario.consultar'],
  ['POST', `${BASE}/10/entradas`, { cantidad: 1 }, 'inventario.entrada'],
  ['POST', `${BASE}/10/salidas`, { cantidad: 1 }, 'inventario.salida'],
  ['POST', `${BASE}/10/ajustes`, { cambio: 1, motivo: 'conteo' }, 'inventario.ajustar'],
  ['PUT', `${BASE}/10/minimo`, { stock_minimo: 3 }, 'inventario.minimo']
];

test('sin repositorios.inventario las seis rutas no existen', async (t) => {
  const { pedir, sesionAdmin } = await montar(t, { conServicio: false });
  const token = await sesionAdmin();
  for (const [metodo, ruta, cuerpo] of OPERACIONES) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(404, 'no_encontrado'), `${metodo} ${ruta}`);
});

test('401 sesion_no_valida en las seis rutas sin credencial, con token inválido, de Usuario o de cuenta inactiva, incluso con cuerpo mal formado, sin tocar datos', async (t) => {
  const { pedir, sesionAdmin, sesionUsuario, cuentas, almacen } = await montar(t);
  const usuario = await sesionUsuario();
  const admin = await sesionAdmin();
  for (const [metodo, ruta, cuerpo] of OPERACIONES) {
    for (const token of [undefined, 'a'.repeat(40), usuario]) {
      const r = await pedir(metodo, ruta, { token, cuerpo });
      assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store'], `${metodo} ${ruta}`);
    }
    if (cuerpo !== undefined) assert.deepEqual(resumen(await pedir(metodo, ruta, { crudo: '{no-json' })), error(401, 'sesion_no_valida'));
  }
  cuentas[0].estado = 'inactivo';
  for (const [metodo, ruta, cuerpo] of OPERACIONES) assert.deepEqual(resumen(await pedir(metodo, ruta, { token: admin, cuerpo })), error(401, 'sesion_no_valida'), `${metodo} ${ruta}`);
  assert.deepEqual([almacen.contadores.bloqueos, almacen.contadores.lecturas], [0, 0]);
});

test('403 sin_permiso por cada permiso y por rol, antes de consultar o modificar; el cuerpo inválido sin permiso da 400 y la existencia no se revela', async (t) => {
  for (const [metodo, ruta, cuerpo, permiso] of OPERACIONES) {
    const { pedir, sesionAdmin, almacen, auditorias, movimientos, stock } = await montar(t, { quitar: [permiso] });
    const token = await sesionAdmin();
    assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(403, 'sin_permiso'), `${metodo} ${ruta}`);
    if (metodo !== 'GET') assert.deepEqual(resumen(await pedir(metodo, ruta.replace('/10/', '/99/'), { token, cuerpo })), error(403, 'sin_permiso'));
    if (metodo === 'GET') assert.deepEqual(resumen(await pedir(metodo, ruta.replace('/10/', '/99/'), { token })), error(403, 'sin_permiso'));
    if (cuerpo !== undefined) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo: { ...cuerpo, tipo: 'venta' } })), error(400, 'entrada_invalida'));
    assert.deepEqual([almacen.contadores.bloqueos, almacen.contadores.lecturas, auditorias.length, movimientos.length, stock('10').stock_actual], [0, 0, 0, 0, 5]);
  }
});

test('INV1: lista ordenada con filtros por estado y nombre, paginación y clasificación; solo lectura sin auditoría', async (t) => {
  const { pedir, sesionAdmin, auditorias } = await montar(t);
  const token = await sesionAdmin();
  const todo = await pedir('GET', BASE, { token });
  assert.deepEqual([todo.estado, todo.cuerpo.pagina, todo.cuerpo.limite, todo.cuerpo.total, todo.cabeceras.get('cache-control')], [200, 1, 20, 4, 'no-store']);
  assert.deepEqual(todo.cuerpo.existencias.map((e) => [e.id_producto, e.nombre, e.stock_actual, e.stock_minimo, e.estado]), [['10', 'Cerveza Lager', 5, 2, 'disponible'], ['20', 'Vino Tinto', 0, 0, 'agotado'], ['40', 'Agua Mineral', 100, 10, 'disponible'], ['50', 'Ron Añejo', MAXIMO_INT - 10, 0, 'disponible']]);
  assert.deepEqual((await pedir('GET', `${BASE}?estado=agotado`, { token })).cuerpo.existencias.map((e) => e.id_producto), ['20']);
  assert.deepEqual((await pedir('GET', `${BASE}?q=agua`, { token })).cuerpo.existencias.map((e) => e.id_producto), ['40']);
  const pagina = await pedir('GET', `${BASE}?pagina=2&limite=3`, { token });
  assert.deepEqual([pagina.cuerpo.existencias.map((e) => e.id_producto), pagina.cuerpo.total, pagina.cuerpo.pagina, pagina.cuerpo.limite], [['50'], 4, 2, 3]);
  for (const consulta of ['estado=otro', 'pagina=0', 'pagina=abc', 'limite=0', 'limite=101', 'q=', 'otro=1', 'estado=agotado&estado=disponible']) assert.deepEqual(resumen(await pedir('GET', `${BASE}?${consulta}`, { token })), error(400, 'entrada_invalida'), consulta);
  assert.equal(auditorias.length, 0);
});

test('INV1: bajo_minimo cuando el stock positivo no supera el mínimo', async (t) => {
  const { pedir, sesionAdmin, stock } = await montar(t);
  const token = await sesionAdmin();
  stock('10').stock_actual = 2;
  assert.deepEqual((await pedir('GET', `${BASE}?estado=bajo_minimo`, { token })).cuerpo.existencias.map((e) => [e.id_producto, e.estado]), [['10', 'bajo_minimo']]);
});

test('INV2: historial de más reciente a más antiguo, filtro por tipo, 404 sin inventario y 400 con identificador o filtro inválido', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  await pedir('POST', `${BASE}/10/entradas`, { token, cuerpo: { cantidad: 3, motivo: 'compra' } });
  await pedir('POST', `${BASE}/10/salidas`, { token, cuerpo: { cantidad: 1 } });
  const r = await pedir('GET', `${BASE}/10/movimientos`, { token });
  assert.deepEqual([r.estado, r.cuerpo.id_producto, r.cuerpo.total, r.cuerpo.movimientos.map((m) => [m.tipo, m.cantidad_cambio, m.motivo, m.id_usuario])], [200, '10', 2, [['salida', -1, null, '1'], ['entrada', 3, 'compra', '1']]]);
  assert.deepEqual((await pedir('GET', `${BASE}/10/movimientos?tipo=entrada&limite=1`, { token })).cuerpo.movimientos.map((m) => m.tipo), ['entrada']);
  assert.deepEqual(resumen(await pedir('GET', `${BASE}/99/movimientos`, { token })), error(404, 'no_encontrado'));
  for (const ruta of ['/abc/movimientos', '/010/movimientos', '/0/movimientos', '/10/movimientos?tipo=otro', '/10/movimientos?pagina=0']) assert.deepEqual(resumen(await pedir('GET', `${BASE}${ruta}`, { token })), error(400, 'entrada_invalida'), ruta);
});

test('INV3: entrada suma el stock, crea un movimiento positivo sin referencia y audita sin el motivo', async (t) => {
  const { pedir, sesionAdmin, stock, movimientos, auditorias } = await montar(t);
  const token = await sesionAdmin();
  const r = await pedir('POST', `${BASE}/10/entradas`, { token, cuerpo: { cantidad: 7, motivo: 'compra secreta-interna' } });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [201, 'no-store']);
  assert.deepEqual(r.cuerpo, { id_movimiento: movimientos[0].id_movimiento, id_producto: '10', tipo: 'entrada', cantidad_cambio: 7, stock_anterior: 5, stock_actual: 12, stock_minimo: 2, estado: 'disponible', repetida: false });
  assert.equal(stock('10').stock_actual, 12);
  assert.deepEqual([movimientos.length, movimientos[0].tipo, movimientos[0].cantidad_cambio, movimientos[0].referencia_tipo, movimientos[0].referencia_id, movimientos[0].id_usuario, movimientos[0].motivo], [1, 'entrada', 7, null, null, '1', 'compra secreta-interna']);
  assert.equal(auditorias.length, 1);
  assert.deepEqual([auditorias[0].accion, auditorias[0].entidad, auditorias[0].id_registro, auditorias[0].id_usuario], ['inventario_entrada', 'inventarios', '10', '1']);
  assert.deepEqual(auditorias[0].detalle, { resultado: 'exito', id_movimiento: movimientos[0].id_movimiento, cantidad_cambio: 7, stock_anterior: 5, stock_nuevo: 12 });
  assert.equal(JSON.stringify(auditorias).includes('secreta-interna'), false);
});

test('cantidades y cuerpo: solo enteros de 1 a 1.000.000, campos cerrados, motivo válido; nada se escribe y el tope de INT da 409', async (t) => {
  const { pedir, sesionAdmin, movimientos, auditorias, stock } = await montar(t);
  const token = await sesionAdmin();
  const invalidos = [{}, { cantidad: 0 }, { cantidad: -1 }, { cantidad: 1.5 }, { cantidad: '5' }, { cantidad: null }, { cantidad: true }, { cantidad: 1000001 }, { cantidad: 1, tipo: 'venta' }, { cantidad: 1, referencia_tipo: 'pedido' }, { cantidad: 1, referencia_id: '1' }, { cantidad: 1, id_usuario: '2' }, { cantidad: 1, stock_actual: 9 }, { cantidad: 1, motivo: '' }, { cantidad: 1, motivo: '   ' }, { cantidad: 1, motivo: 'a\nb' }, { cantidad: 1, motivo: 'a'.repeat(256) }, { cantidad: 1, motivo: 5 }, { cantidad: 1, clave_idempotencia: 'corta' }, { cantidad: 1, clave_idempotencia: 'con espacios en la clave' }, [1], 'texto'];
  for (const ruta of ['entradas', 'salidas']) {
    for (const cuerpo of invalidos) assert.deepEqual(resumen(await pedir('POST', `${BASE}/10/${ruta}`, { token, cuerpo })), error(400, 'entrada_invalida'), `${ruta} ${JSON.stringify(cuerpo)}`);
    assert.deepEqual(resumen(await pedir('POST', `${BASE}/10/${ruta}`, { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
    assert.deepEqual(resumen(await pedir('POST', `${BASE}/10/${ruta}`, { token, cuerpo: { cantidad: 1, motivo: 'a'.repeat(5000) } })), error(413, 'entrada_invalida'));
  }
  for (const id of ['abc', '0', '010', '-1']) assert.deepEqual(resumen(await pedir('POST', `${BASE}/${id}/entradas`, { token, cuerpo: { cantidad: 1 } })), error(400, 'entrada_invalida'));
  assert.deepEqual([movimientos.length, auditorias.length, stock('10').stock_actual], [0, 0, 5]);
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/10/entradas`, { token, cuerpo: { cantidad: 1000000 } }))[0], 201);
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/50/entradas`, { token, cuerpo: { cantidad: 11 } })), error(409, 'stock_maximo_excedido'));
  assert.equal((await pedir('POST', `${BASE}/50/entradas`, { token, cuerpo: { cantidad: 10 } })).cuerpo.stock_actual, MAXIMO_INT);
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/50/entradas`, { token, cuerpo: { cantidad: 1 } })), error(409, 'stock_maximo_excedido'));
});

test('INV4: salida resta, movimiento negativo; 409 stock_insuficiente sin cambios y el stock nunca es negativo; 404 sin inventario', async (t) => {
  const { pedir, sesionAdmin, stock, movimientos, auditorias } = await montar(t);
  const token = await sesionAdmin();
  const r = await pedir('POST', `${BASE}/10/salidas`, { token, cuerpo: { cantidad: 5 } });
  assert.deepEqual([r.estado, r.cuerpo.tipo, r.cuerpo.cantidad_cambio, r.cuerpo.stock_anterior, r.cuerpo.stock_actual, r.cuerpo.estado, movimientos[0].cantidad_cambio, auditorias[0].accion, auditorias[0].detalle.cantidad_cambio], [201, 'salida', -5, 5, 0, 'agotado', -5, 'inventario_salida', -5]);
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/10/salidas`, { token, cuerpo: { cantidad: 1 } })), error(409, 'stock_insuficiente'));
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/20/salidas`, { token, cuerpo: { cantidad: 1 } })), error(409, 'stock_insuficiente'));
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/99/salidas`, { token, cuerpo: { cantidad: 1 } })), error(404, 'no_encontrado'));
  assert.deepEqual([stock('10').stock_actual, stock('20').stock_actual, movimientos.length, auditorias.length], [0, 0, 1, 1]);
});

test('concurrencia simulada: dos salidas por la última unidad dejan una sola; dos entradas y dos ajustes se conservan todas', async (t) => {
  const { pedir, sesionAdmin, stock, movimientos } = await montar(t);
  const token = await sesionAdmin();
  stock('10').stock_actual = 1;
  const salidas = await Promise.all([1, 2].map(() => pedir('POST', `${BASE}/10/salidas`, { token, cuerpo: { cantidad: 1 } })));
  assert.deepEqual(salidas.map((r) => r.estado).sort(), [201, 409]);
  assert.deepEqual([stock('10').stock_actual, movimientos.length], [0, 1]);
  const entradas = await Promise.all([3, 4].map((cantidad) => pedir('POST', `${BASE}/40/entradas`, { token, cuerpo: { cantidad } })));
  assert.deepEqual(entradas.map((r) => r.estado), [201, 201]);
  const ajustes = await Promise.all([5, -2].map((cambio) => pedir('POST', `${BASE}/40/ajustes`, { token, cuerpo: { cambio, motivo: 'conteo' } })));
  assert.deepEqual(ajustes.map((r) => r.estado), [201, 201]);
  assert.equal(stock('40').stock_actual, 100 + 3 + 4 + 5 - 2);
});

test('INV5: ajuste con signo y motivo obligatorio; cambio 0, fuera de rango, sin motivo o campos ajenos dan 400; 409 por resultado negativo o por tope', async (t) => {
  const { pedir, sesionAdmin, stock, movimientos, auditorias } = await montar(t);
  const token = await sesionAdmin();
  const mas = await pedir('POST', `${BASE}/10/ajustes`, { token, cuerpo: { cambio: 4, motivo: 'conteo físico' } });
  assert.deepEqual([mas.estado, mas.cuerpo.tipo, mas.cuerpo.cantidad_cambio, mas.cuerpo.stock_actual, movimientos[0].motivo, auditorias[0].accion], [201, 'ajuste', 4, 9, 'conteo físico', 'inventario_ajuste']);
  const menos = await pedir('POST', `${BASE}/10/ajustes`, { token, cuerpo: { cambio: -9, motivo: 'merma' } });
  assert.deepEqual([menos.estado, menos.cuerpo.cantidad_cambio, menos.cuerpo.stock_actual, menos.cuerpo.estado], [201, -9, 0, 'agotado']);
  for (const cuerpo of [{ cambio: 1 }, { motivo: 'x' }, { cambio: 0, motivo: 'x' }, { cambio: 1.5, motivo: 'x' }, { cambio: '1', motivo: 'x' }, { cambio: 1000001, motivo: 'x' }, { cambio: -1000001, motivo: 'x' }, { cambio: 1, motivo: '' }, { cambio: 1, motivo: '  ' }, { cambio: 1, motivo: 'x', tipo: 'ajuste' }, { cambio: 1, motivo: 'x', cantidad: 1 }]) assert.deepEqual(resumen(await pedir('POST', `${BASE}/10/ajustes`, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/10/ajustes`, { token, cuerpo: { cambio: -1, motivo: 'x' } })), error(409, 'stock_insuficiente'));
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/50/ajustes`, { token, cuerpo: { cambio: 11, motivo: 'x' } })), error(409, 'stock_maximo_excedido'));
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/99/ajustes`, { token, cuerpo: { cambio: 1, motivo: 'x' } })), error(404, 'no_encontrado'));
  assert.deepEqual([stock('10').stock_actual, movimientos.length, auditorias.length], [0, 2, 2]);
});

test('INV6: define el mínimo, calcula la alerta por cruce descendente, no cambia el stock ni crea movimiento y el mismo valor no escribe ni audita', async (t) => {
  const { pedir, sesionAdmin, stock, movimientos, auditorias } = await montar(t);
  const token = await sesionAdmin();
  const cruce = await pedir('PUT', `${BASE}/10/minimo`, { token, cuerpo: { stock_minimo: 5 } });
  assert.deepEqual(cruce.cuerpo, { id_producto: '10', stock_minimo: 5, stock_actual: 5, estado: 'bajo_minimo', cambio: true, alerta: true });
  assert.deepEqual(auditorias[0].detalle, { resultado: 'exito', minimo_anterior: 2, minimo_nuevo: 5 });
  assert.equal(auditorias[0].accion, 'inventario_minimo_definido');
  assert.equal((await pedir('PUT', `${BASE}/10/minimo`, { token, cuerpo: { stock_minimo: 6 } })).cuerpo.alerta, false);
  assert.equal((await pedir('PUT', `${BASE}/10/minimo`, { token, cuerpo: { stock_minimo: 1 } })).cuerpo.alerta, false);
  assert.equal((await pedir('PUT', `${BASE}/20/minimo`, { token, cuerpo: { stock_minimo: 3 } })).cuerpo.alerta, false);
  const antes = auditorias.length;
  assert.deepEqual((await pedir('PUT', `${BASE}/10/minimo`, { token, cuerpo: { stock_minimo: 1 } })).cuerpo, { id_producto: '10', stock_minimo: 1, stock_actual: 5, estado: 'disponible', cambio: false, alerta: false });
  assert.deepEqual([auditorias.length, stock('10').stock_actual, movimientos.length], [antes, 5, 0]);
  for (const cuerpo of [{}, { stock_minimo: -1 }, { stock_minimo: 1000001 }, { stock_minimo: 1.5 }, { stock_minimo: '1' }, { stock_minimo: 1, stock_actual: 1 }]) assert.deepEqual(resumen(await pedir('PUT', `${BASE}/10/minimo`, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.equal((await pedir('PUT', `${BASE}/10/minimo`, { token, cuerpo: { stock_minimo: 0 } })).estado, 200);
  assert.deepEqual(resumen(await pedir('PUT', `${BASE}/99/minimo`, { token, cuerpo: { stock_minimo: 1 } })), error(404, 'no_encontrado'));
});

test('idempotencia opcional: misma clave y cuerpo repite el resultado con 200 sin escribir; otro cuerpo, producto o acción distinta se trata según la clave', async (t) => {
  const { pedir, sesionAdmin, stock, movimientos, auditorias } = await montar(t);
  const token = await sesionAdmin();
  const clave = 'clave-ficticia-0123456789';
  const primera = await pedir('POST', `${BASE}/10/entradas`, { token, cuerpo: { cantidad: 4, clave_idempotencia: clave } });
  assert.deepEqual([primera.estado, primera.cuerpo.repetida], [201, false]);
  assert.equal(auditorias[0].detalle.clave_huella.length, 64);
  assert.equal(JSON.stringify(auditorias).includes(clave), false);
  const repetida = await pedir('POST', `${BASE}/10/entradas`, { token, cuerpo: { cantidad: 4, clave_idempotencia: clave } });
  assert.deepEqual([repetida.estado, repetida.cuerpo], [200, { ...primera.cuerpo, repetida: true }]);
  assert.deepEqual([stock('10').stock_actual, movimientos.length, auditorias.length], [9, 1, 1]);
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/10/entradas`, { token, cuerpo: { cantidad: 5, clave_idempotencia: clave } })), error(409, 'clave_idempotencia_reutilizada'));
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/40/entradas`, { token, cuerpo: { cantidad: 4, clave_idempotencia: clave } })), error(409, 'clave_idempotencia_reutilizada'));
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/10/entradas`, { token, cuerpo: { cantidad: 4, motivo: 'otro', clave_idempotencia: clave } })), error(409, 'clave_idempotencia_reutilizada'));
  const dobles = await Promise.all([1, 2].map(() => pedir('POST', `${BASE}/40/salidas`, { token, cuerpo: { cantidad: 2, clave_idempotencia: 'clave-concurrente-98765' } })));
  assert.deepEqual(dobles.map((r) => [r.estado, r.cuerpo.repetida]).sort(), [[200, true], [201, false]]);
  assert.deepEqual([stock('40').stock_actual, movimientos.length], [98, 2]);
});

test('reintentos: 1213 y 1205 se repiten hasta 3 intentos totales; agotados dan 503 conflicto_concurrencia y un fallo común 503 no_disponible sin efectos', async (t) => {
  const { pedir, sesionAdmin, stock, movimientos, auditorias, almacen } = await montar(t, { fallos: { interbloqueos: 2 } });
  const token = await sesionAdmin();
  assert.equal((await pedir('POST', `${BASE}/10/entradas`, { token, cuerpo: { cantidad: 1 } })).estado, 201);
  assert.equal(almacen.contadores.bloqueos, 3);
  assert.deepEqual([stock('10').stock_actual, movimientos.length, auditorias.length], [6, 1, 1]);
});

test('reintentos agotados, errno crudo y fallos de dependencia responden con códigos fijos y sin efectos parciales', async (t) => {
  const agotados = await montar(t, { fallos: { interbloqueos: 3 } });
  const tokenA = await agotados.sesionAdmin();
  assert.deepEqual(resumen(await agotados.pedir('POST', `${BASE}/10/salidas`, { token: tokenA, cuerpo: { cantidad: 1 } })), error(503, 'conflicto_concurrencia'));
  assert.deepEqual([agotados.stock('10').stock_actual, agotados.movimientos.length, agotados.auditorias.length, agotados.almacen.contadores.bloqueos], [5, 0, 0, 3]);

  const crudo = await montar(t, { fallos: { errnoCrudo: 1 } });
  const tokenC = await crudo.sesionAdmin();
  assert.equal((await crudo.pedir('POST', `${BASE}/10/salidas`, { token: tokenC, cuerpo: { cantidad: 1 } })).estado, 201);

  const auditoria = await montar(t, { fallos: { auditar: (datos) => datos.accion === 'inventario_entrada' } });
  const tokenU = await auditoria.sesionAdmin();
  assert.deepEqual(resumen(await auditoria.pedir('POST', `${BASE}/10/entradas`, { token: tokenU, cuerpo: { cantidad: 3 } })), error(503, 'no_disponible'));
  assert.deepEqual([auditoria.stock('10').stock_actual, auditoria.movimientos.length, auditoria.auditorias.filter((a) => a.accion === 'inventario_entrada').length], [5, 0, 0]);

  const movimiento = await montar(t, { fallos: { movimiento: true } });
  const tokenM = await movimiento.sesionAdmin();
  assert.deepEqual(resumen(await movimiento.pedir('POST', `${BASE}/10/entradas`, { token: tokenM, cuerpo: { cantidad: 3 } })), error(503, 'no_disponible'));
  assert.equal(movimiento.stock('10').stock_actual, 5);

  const lectura = await montar(t, { fallos: { lecturaInventario: true } });
  const tokenL = await lectura.sesionAdmin();
  for (const [metodo, ruta, cuerpo] of [OPERACIONES[0], OPERACIONES[1], OPERACIONES[3], OPERACIONES[5]]) {
    const r = await lectura.pedir(metodo, ruta, { token: tokenL, cuerpo });
    assert.deepEqual(resumen(r), error(503, 'no_disponible'), `${metodo} ${ruta}`);
  }
  assert.equal(lectura.registros.some((linea) => linea.includes('SELECT') || linea.includes('INSERT')), false);
});

function almacenPedidos() {
  const { productos, inventarios } = datosBase();
  const auditorias = [];
  const movimientos = [
    { id_movimiento: '1', id_producto: '10', id_usuario: '1', tipo: 'venta', cantidad_cambio: -3, motivo: 'confirmacion_pedido', referencia_tipo: 'pedido', referencia_id: '7', fecha: 'f' },
    { id_movimiento: '2', id_producto: '40', id_usuario: '1', tipo: 'venta', cantidad_cambio: -2, motivo: 'confirmacion_pedido', referencia_tipo: 'pedido', referencia_id: '7', fecha: 'f' }
  ];
  const almacen = crearAlmacenInventario({ cuentas: [], permisos: [], rolPermisos: [], auditorias, productos, inventarios, movimientos });
  const restituir = (idPedido) => almacen.enTransaccion((t) => restituirPorPedido({ repositorio: almacen.repositorio, idPedido, idActor: '1', fecha: new Date('2026-02-01T00:00:00.000Z') }, t));
  return { almacen, inventarios, movimientos, restituir };
}

test('restituirPorPedido: repone el saldo pendiente una sola vez, es idempotente y una llamada concurrente no repone de nuevo', async () => {
  const { inventarios, movimientos, restituir } = almacenPedidos();
  const [primera, segunda] = await Promise.all([restituir('7'), restituir('7')]);
  assert.deepEqual([primera, segunda].map((r) => r.aplicada).sort(), [false, true]);
  const aplicada = primera.aplicada ? primera : segunda;
  assert.deepEqual(aplicada.productos, [{ id_producto: '10', restituido: 3 }, { id_producto: '40', restituido: 2 }]);
  assert.deepEqual([inventarios[0].stock_actual, inventarios[2].stock_actual], [8, 102]);
  assert.deepEqual(movimientos.filter((m) => m.tipo === 'reversion').map((m) => [m.id_producto, m.cantidad_cambio, m.referencia_tipo, m.referencia_id, m.motivo]), [['10', 3, 'pedido', '7', 'cancelacion_pedido'], ['40', 2, 'pedido', '7', 'cancelacion_pedido']]);
  assert.deepEqual(await restituir('7'), { aplicada: false, productos: [] });
  assert.equal(movimientos.length, 4);
});

test('restituirPorPedido: sin descuento previo no escribe; neto positivo y desbordamiento dan 503 y revierten; un fallo a mitad deja el stock intacto', async () => {
  const sin = almacenPedidos();
  assert.deepEqual(await sin.restituir('8'), { aplicada: false, productos: [] });
  assert.equal(sin.movimientos.length, 2);

  const positivo = almacenPedidos();
  positivo.movimientos.push({ id_movimiento: '3', id_producto: '10', id_usuario: '1', tipo: 'reversion', cantidad_cambio: 5, motivo: 'x', referencia_tipo: 'pedido', referencia_id: '7', fecha: 'f' });
  await assert.rejects(positivo.restituir('7'), (e) => e instanceof ErrorAdministracion && e.estado === 503 && e.codigo === 'no_disponible');
  assert.deepEqual([positivo.inventarios[0].stock_actual, positivo.inventarios[2].stock_actual, positivo.movimientos.length], [5, 100, 3]);

  const desborde = almacenPedidos();
  desborde.movimientos.push({ id_movimiento: '3', id_producto: '50', id_usuario: '1', tipo: 'venta', cantidad_cambio: -50, motivo: 'x', referencia_tipo: 'pedido', referencia_id: '9', fecha: 'f' });
  await assert.rejects(desborde.restituir('9'), (e) => e.estado === 503);
  assert.equal(desborde.inventarios[3].stock_actual, MAXIMO_INT - 10);

  const fallo = almacenPedidos();
  const original = fallo.almacen.repositorio.crearMovimiento;
  let llamadas = 0;
  fallo.almacen.repositorio.crearMovimiento = async (...args) => { if ((llamadas += 1) === 2) throw new Error('INSERT secreto-interno'); return original(...args); };
  await assert.rejects(fallo.restituir('7'));
  assert.deepEqual([fallo.inventarios[0].stock_actual, fallo.inventarios[2].stock_actual, fallo.movimientos.length], [5, 100, 2]);
});

test('descontarPorPedido: comprueba todo antes de descontar, descuenta con UPDATE condicionado y registra movimientos venta negativos con la referencia del pedido', async () => {
  const stocks = { 10: 5, 40: 100 };
  const llamadas = [];
  const filas = [];
  const repositorio = {
    bloquearInventario: async (id) => { llamadas.push(`bloquear:${id}`); return stocks[id] ?? null; },
    descontarStock: async (id, cantidad) => { llamadas.push(`descontar:${id}`); if (stocks[id] < cantidad) return 0; stocks[id] -= cantidad; return 1; },
    crearMovimientos: async (movimientos) => { filas.push(...movimientos); }
  };
  const fecha = new Date('2026-03-01T00:00:00.000Z');
  await descontarPorPedido({ repositorio, idPedido: '7', productos: [['10', 2], ['40', 3]], idActor: '1', fecha }, {});
  assert.deepEqual(llamadas, ['bloquear:10', 'bloquear:40', 'descontar:10', 'descontar:40']);
  assert.deepEqual(stocks, { 10: 3, 40: 97 });
  assert.deepEqual(filas.map((f) => [f.id_producto, f.tipo, f.cantidad_cambio, f.referencia_tipo, f.referencia_id, f.motivo, f.id_usuario]), [['10', 'venta', -2, 'pedido', '7', 'confirmacion_pedido', '1'], ['40', 'venta', -3, 'pedido', '7', 'confirmacion_pedido', '1']]);
  llamadas.length = 0;
  await assert.rejects(descontarPorPedido({ repositorio, idPedido: '8', productos: [['10', 1], ['40', 500]], idActor: '1', fecha }, {}), (e) => e instanceof ErrorPedido && e.estado === 409 && e.codigo === 'stock_insuficiente');
  assert.deepEqual(llamadas, ['bloquear:10', 'bloquear:40']);
  await assert.rejects(descontarPorPedido({ repositorio, idPedido: '8', productos: [['77', 1]], idActor: '1', fecha }, {}), (e) => e.codigo === 'producto_no_disponible');
  assert.deepEqual([stocks, filas.length], [{ 10: 3, 40: 97 }, 2]);
});
