import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { crearAdministracionRepository } from '../src/repositories/administracionRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { crearCatalogoPublicoService } from '../src/services/catalogoPublicoService.js';
import { crearAlmacenProductos } from './dobles/edicionProductosDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';
import { generarHash } from '../src/utils/hashContrasena.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const RUTA = '/api/admin/categorias';

const producto = (id, idCategoria, nombre, cambios = {}) => ({ id_producto: id, id_categoria: idCategoria, nombre, descripcion: null, marca: null, presentacion: '750 ml', precio: '12.50', imagen_url: null, activo: true, ...cambios });
const PRODUCTOS = [producto('1', '1', 'Vino Tinto'), producto('2', '2', 'Cerveza Lager'), producto('3', '1', 'Vino Blanco', { activo: false })];
const CATEGORIAS = [
  { id_categoria: '1', nombre: 'Vinos', descripcion: 'Vinos de mesa', activo: true },
  { id_categoria: '2', nombre: 'Cervezas', activo: true },
  { id_categoria: '3', nombre: 'Licores', descripcion: null, activo: true },
  { id_categoria: '4', nombre: 'Ron Añejo', descripcion: null, activo: false }
];

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));

const categoria = (almacen, id) => almacen.estado().categorias.find((c) => c.id_categoria === id);
const auditorias = (almacen) => almacen.estado().auditorias.map((a) => [a.accion, a.entidad, a.id_usuario, a.id_registro, a.detalle]);

function repositorioPublico(almacen) {
  const visibles = () => almacen.estado().productos.filter((p) => p.activo && almacen.estado().categorias.some((c) => c.id_categoria === p.id_categoria && c.activo));
  const proyectar = (p) => ({ id_producto: p.id_producto, nombre: p.nombre, descripcion: null, marca: null, presentacion: p.presentacion, precio: p.precio, imagen_url: null, id_categoria: p.id_categoria, categoria: almacen.estado().categorias.find((c) => c.id_categoria === p.id_categoria).nombre, disponible: true, stock_maximo_compra: 5 });
  return {
    async listarProductos({ pagina, limite }) { const filas = visibles(); return { total: filas.length, filas: filas.slice((pagina - 1) * limite, pagina * limite).map(proyectar) }; },
    async leerProducto(id) { const p = visibles().find((x) => x.id_producto === id); return p === undefined ? null : proyectar(p); }
  };
}

async function montar(t, opciones = {}) {
  const h = await hashes();
  const base = { telefono: null, fecha_nacimiento: '1990-01-01', created_at: new Date('2026-01-01T00:00:00.000Z'), updated_at: new Date('2026-01-01T00:00:00.000Z') };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin1@example.test', password_hash: h.admin },
    { ...base, id_usuario: '7', rol: 'Usuario', estado: 'activo', nombre_completo: 'Ana Ficticia', correo: 'titular7@example.test', password_hash: h.usuario }
  ];
  const almacen = crearAlmacenProductos({ productos: PRODUCTOS, categorias: CATEGORIAS, ...opciones });
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '99' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => [...PERMISOS_CARGA] },
    altas: { ...almacen.altas, crearAuditoria: async (datos, t2) => { if (datos?.entidad === 'productos' || datos?.entidad === 'categorias') await almacen.altas.crearAuditoria(datos, t2); }, existeSesionCerrada: sinCierresDoble },
    listados: almacen.listados
  };
  const catalogoPublico = crearCatalogoPublicoService({ catalogoService: { listarCategorias: async () => [] }, repositorio: repositorioPublico(almacen) });
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, catalogoPublico, enTransaccion: almacen.enTransaccion, almacen: almacen.almacen, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (metodo, ruta, { token, cuerpo, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method: metodo, headers: { ...(cuerpo !== undefined || crudo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciar = async (ruta, correo, contrasena) => (await pedir('POST', ruta, { cuerpo: { correo, contrasena } })).cuerpo.token;
  return { pedir, almacen, usuario: () => iniciar('/api/usuarios/sesion', 'titular7@example.test', CLAVE_USUARIO), admin: () => iniciar('/api/admin/sesion', 'admin1@example.test', CLAVE_ADMIN) };
}

test('401 sin sesión, con token inválido o de Usuario en PATCH y DELETE, sin tocar datos', async (t) => {
  const m = await montar(t);
  const usuario = await m.usuario();
  for (const token of [undefined, 'a'.repeat(40), usuario]) {
    for (const [metodo, cuerpo] of [['PATCH', { nombre: 'Otro' }], ['DELETE']]) {
      const r = await m.pedir(metodo, `${RUTA}/3`, { token, cuerpo });
      assert.deepEqual([r.estado, r.cuerpo], [401, { error: 'sesion_no_valida' }], `${metodo} ${token ? 'token' : 'sin token'}`);
    }
  }
  assert.equal((await m.pedir('PATCH', `${RUTA}/3`, { crudo: '{no-json' })).estado, 401);
  assert.deepEqual([m.almacen.llamadas.length, m.almacen.estado().auditorias.length, categoria(m.almacen, '3').nombre], [0, 0, 'Licores']);
});

test('PATCH edita nombre, descripción y estado, audita una sola vez con valores anterior y nuevo y responde no-store', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  const r = await m.pedir('PATCH', `${RUTA}/1`, { token, cuerpo: { nombre: '  Vinos Selectos  ', descripcion: 'Línea 1\nLínea 2', activo: false } });
  assert.equal(r.estado, 200);
  assert.equal(r.cabeceras.get('cache-control'), 'no-store');
  assert.deepEqual(r.cuerpo, { cambio: true, categoria: { id: '1', nombre: 'Vinos Selectos', descripcion: 'Línea 1\nLínea 2', activo: false } });
  assert.deepEqual([categoria(m.almacen, '1').nombre, categoria(m.almacen, '1').descripcion, categoria(m.almacen, '1').activo], ['Vinos Selectos', 'Línea 1\nLínea 2', false]);
  assert.deepEqual(auditorias(m.almacen), [['actualizar_categoria', 'categorias', '1', '1', { campos: ['nombre', 'descripcion', 'activo'], anterior: { nombre: 'Vinos', descripcion: 'Vinos de mesa', activo: true }, nuevo: { nombre: 'Vinos Selectos', descripcion: 'Línea 1\nLínea 2', activo: false } }]]);
  assert.equal(/Ficticia|titular7|correo/.test(JSON.stringify(m.almacen.estado().auditorias)), false);
  const solo = await m.pedir('PATCH', `${RUTA}/2`, { token, cuerpo: { descripcion: 'Cervezas artesanales' } });
  assert.deepEqual([solo.estado, solo.cuerpo.cambio, solo.cuerpo.categoria], [200, true, { id: '2', nombre: 'Cervezas', descripcion: 'Cervezas artesanales', activo: true }]);
  const quita = await m.pedir('PATCH', `${RUTA}/2`, { token, cuerpo: { descripcion: null } });
  assert.deepEqual([quita.cuerpo.categoria.descripcion, categoria(m.almacen, '2').descripcion, m.almacen.estado().auditorias.length], [null, null, 3]);
  assert.deepEqual(m.almacen.estado().auditorias.at(-1).detalle, { campos: ['descripcion'], anterior: { descripcion: 'Cervezas artesanales' }, nuevo: { descripcion: null } });
});

test('PATCH idempotente: repetir los mismos valores responde 200 con cambio:false, sin escribir ni auditar', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  for (const cuerpo of [{ nombre: 'Vinos' }, { nombre: '  Vinos ' }, { descripcion: 'Vinos de mesa' }, { activo: true }, { nombre: 'Vinos', descripcion: 'Vinos de mesa', activo: true }]) {
    const r = await m.pedir('PATCH', `${RUTA}/1`, { token, cuerpo });
    assert.deepEqual([r.estado, r.cuerpo], [200, { cambio: false, categoria: { id: '1', nombre: 'Vinos', descripcion: 'Vinos de mesa', activo: true } }], JSON.stringify(cuerpo));
  }
  const sinDescripcion = await m.pedir('PATCH', `${RUTA}/3`, { token, cuerpo: { descripcion: null } });
  assert.deepEqual([sinDescripcion.estado, sinDescripcion.cuerpo.cambio], [200, false]);
  assert.deepEqual([m.almacen.llamadas.includes('actualizarCategoria'), m.almacen.estado().auditorias.length], [false, 0]);
  const primero = await m.pedir('PATCH', `${RUTA}/3`, { token, cuerpo: { activo: false } });
  const segundo = await m.pedir('PATCH', `${RUTA}/3`, { token, cuerpo: { activo: false } });
  assert.deepEqual([primero.cuerpo.cambio, segundo.cuerpo.cambio, m.almacen.estado().auditorias.length], [true, false, 1]);
});

test('PATCH 409 nombre_duplicado sin distinguir mayúsculas ni acentos, también si la base lo rechaza, pero no con el nombre de la propia categoría', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  for (const nombre of ['Cervezas', 'cervezas', 'CERVEZAS', 'ron anejo', 'RON AÑEJO']) assert.deepEqual((await m.pedir('PATCH', `${RUTA}/1`, { token, cuerpo: { nombre } })).cuerpo, { error: 'nombre_duplicado' }, nombre);
  assert.deepEqual([categoria(m.almacen, '1').nombre, m.almacen.estado().auditorias.length], ['Vinos', 0]);
  const propia = await m.pedir('PATCH', `${RUTA}/1`, { token, cuerpo: { nombre: 'VINOS' } });
  assert.deepEqual([propia.estado, propia.cuerpo.cambio, categoria(m.almacen, '1').nombre], [200, true, 'VINOS']);
  const unico = Object.assign(new Error('Duplicate entry secreto'), { original: { errno: 1062 } });
  const base = await montar(t, { fallos: { actualizarCategoria: [unico] } });
  const r = await base.pedir('PATCH', `${RUTA}/1`, { token: await base.admin(), cuerpo: { nombre: 'Nuevo nombre' } });
  assert.deepEqual([r.estado, r.cuerpo, base.almacen.estado().auditorias.length], [409, { error: 'nombre_duplicado' }, 0]);
});

test('PATCH 400: cuerpo cerrado con al menos un campo y tipos válidos; nada se guarda ni se audita', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  const entrada = [{}, [], null, 'x', 5, { imagen_url: 'x' }, { id_categoria: '2' }, { nombre: 'A', extra: 1 }, { activo: true, id: '1' }, { nombre: '' }, { nombre: '   ' }, { nombre: 'a'.repeat(101) }, { nombre: 'a\nb' }, { nombre: 'a\u0000b' }, { nombre: 5 }, { nombre: null }, { nombre: ['x'] }, { descripcion: 5 }, { descripcion: true }, { descripcion: {} }, { descripcion: 'd'.repeat(65536) }, { descripcion: 'a\u0000b' }, { activo: 'true' }, { activo: 1 }, { activo: 0 }, { activo: null }];
  for (const cuerpo of entrada) assert.deepEqual([(await m.pedir('PATCH', `${RUTA}/1`, { token, cuerpo })).estado, JSON.stringify(cuerpo).slice(0, 60)], [400, JSON.stringify(cuerpo).slice(0, 60)]);
  for (const cuerpo of entrada.slice(0, 3)) assert.deepEqual((await m.pedir('PATCH', `${RUTA}/1`, { token, cuerpo })).cuerpo, { error: 'entrada_invalida' });
  assert.deepEqual((await m.pedir('PATCH', `${RUTA}/1`, { token, crudo: '{no-json' })).cuerpo, { error: 'entrada_invalida' });
  assert.deepEqual((await m.pedir('PATCH', `${RUTA}/1`, { token })).cuerpo, { error: 'entrada_invalida' });
  for (const id of ['0', 'abc', '01', '-1', '1.5']) assert.deepEqual((await m.pedir('PATCH', `${RUTA}/${id}`, { token, cuerpo: { nombre: 'Otro' } })).cuerpo, { error: 'entrada_invalida' }, id);
  assert.deepEqual([m.almacen.llamadas.length, m.almacen.estado().auditorias.length, categoria(m.almacen, '1').nombre], [0, 0, 'Vinos']);
  const larga = await m.pedir('PATCH', `${RUTA}/1`, { token, cuerpo: { descripcion: 'd'.repeat(65535) } });
  assert.deepEqual([larga.estado, larga.cuerpo.categoria.descripcion.length], [200, 65535]);
  const vacia = await m.pedir('PATCH', `${RUTA}/1`, { token, cuerpo: { descripcion: '   ' } });
  assert.deepEqual([vacia.estado, vacia.cuerpo.categoria.descripcion], [200, null]);
});

test('PATCH 404 si la categoría no existe', async (t) => {
  const m = await montar(t);
  const r = await m.pedir('PATCH', `${RUTA}/99`, { token: await m.admin(), cuerpo: { nombre: 'Nueva' } });
  assert.deepEqual([r.estado, r.cuerpo, m.almacen.estado().auditorias.length], [404, { error: 'no_encontrado' }, 0]);
});

test('desactivar oculta los productos de la categoría en GET /api/productos y reactivar los vuelve a mostrar', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  const ids = async () => (await m.pedir('GET', '/api/productos')).cuerpo.datos.map((p) => p.id_producto);
  assert.deepEqual(await ids(), ['1', '2']);
  assert.equal((await m.pedir('GET', '/api/productos/1')).estado, 200);
  const apagar = await m.pedir('PATCH', `${RUTA}/1`, { token, cuerpo: { activo: false } });
  assert.deepEqual([apagar.estado, apagar.cuerpo.categoria.activo], [200, false]);
  assert.deepEqual(await ids(), ['2']);
  assert.deepEqual((await m.pedir('GET', '/api/productos/1')).cuerpo, { error: 'no_encontrado' });
  assert.deepEqual([m.almacen.estado().productos.find((p) => p.id_producto === '1').activo, m.almacen.estado().productos.length], [true, 3]);
  const encender = await m.pedir('PATCH', `${RUTA}/1`, { token, cuerpo: { activo: true } });
  assert.deepEqual([encender.estado, encender.cuerpo.categoria.activo], [200, true]);
  assert.deepEqual(await ids(), ['1', '2']);
  assert.deepEqual(m.almacen.estado().auditorias.map((a) => [a.accion, a.detalle.nuevo.activo]), [['actualizar_categoria', false], ['actualizar_categoria', true]]);
});

test('DELETE elimina una categoría sin productos, audita eliminar_categoria una sola vez y nunca borra productos', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  const r = await m.pedir('DELETE', `${RUTA}/3`, { token });
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [200, { eliminada: true }, 'no-store']);
  assert.deepEqual([categoria(m.almacen, '3'), m.almacen.estado().categorias.length, m.almacen.estado().productos.length, m.almacen.estado().inventarios.length], [undefined, 3, 3, 3]);
  assert.deepEqual(auditorias(m.almacen), [['eliminar_categoria', 'categorias', '1', '3', { nombre: 'Licores' }]]);
  assert.deepEqual((await m.pedir('DELETE', `${RUTA}/3`, { token })).cuerpo, { error: 'no_encontrado' });
  assert.equal(m.almacen.estado().auditorias.length, 1);
  assert.equal((await m.pedir('DELETE', `${RUTA}/4`, { token })).estado, 200);
});

test('DELETE con productos, activos o inactivos, responde 409 con_productos, indica desactivar y no borra nada', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  for (const id of ['1', '2']) {
    const r = await m.pedir('DELETE', `${RUTA}/${id}`, { token });
    assert.deepEqual([r.estado, r.cuerpo.error, /desactív/.test(r.cuerpo.detalle)], [409, 'con_productos', true], id);
  }
  const soloInactivos = await montar(t, { productos: [producto('1', '1', 'Vino', { activo: false })], categorias: CATEGORIAS });
  assert.deepEqual((await soloInactivos.pedir('DELETE', `${RUTA}/1`, { token: await soloInactivos.admin() })).cuerpo.error, 'con_productos');
  assert.deepEqual([m.almacen.estado().categorias.length, m.almacen.estado().productos.length, m.almacen.estado().auditorias.length, m.almacen.llamadas.includes('eliminarCategoria')], [4, 3, 0, false]);
  const desactivar = await m.pedir('PATCH', `${RUTA}/1`, { token, cuerpo: { activo: false } });
  assert.deepEqual([desactivar.estado, desactivar.cuerpo.categoria.activo], [200, false]);
  const clave = Object.assign(new Error('FK secreto'), { original: { errno: 1451 } });
  const base = await montar(t, { fallos: { eliminarCategoria: [clave] } });
  const fk = await base.pedir('DELETE', `${RUTA}/3`, { token: await base.admin() });
  assert.deepEqual([fk.estado, fk.cuerpo.error, JSON.stringify(fk.cuerpo).includes('secreto'), base.almacen.estado().categorias.length, base.almacen.estado().auditorias.length], [409, 'con_productos', false, 4, 0]);
});

test('DELETE 400 con identificador inválido y 404 si no existe, sin consultar la base en el primer caso', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  for (const id of ['0', 'abc', '01', '-1', '1.5']) assert.deepEqual((await m.pedir('DELETE', `${RUTA}/${id}`, { token })).cuerpo, { error: 'entrada_invalida' }, id);
  assert.equal(m.almacen.llamadas.length, 0);
  assert.deepEqual((await m.pedir('DELETE', `${RUTA}/99`, { token })).cuerpo, { error: 'no_encontrado' });
});

test('fallos de escritura o de auditoría revierten todo y no filtran detalles; los interbloqueos se reintentan hasta 3 veces', async (t) => {
  for (const operacion of ['actualizarCategoria', 'crearAuditoria', 'buscarCategoria']) {
    const roto = await montar(t, { fallos: { [operacion]: [new Error('UPDATE secreto')] } });
    const e = await roto.pedir('PATCH', `${RUTA}/1`, { token: await roto.admin(), cuerpo: { nombre: 'Otro nombre', activo: false } });
    assert.deepEqual([e.estado, JSON.stringify(e.cuerpo).includes('secreto'), categoria(roto.almacen, '1').nombre, categoria(roto.almacen, '1').activo, roto.almacen.estado().auditorias.length], [503, false, 'Vinos', true, 0], operacion);
  }
  for (const operacion of ['crearAuditoria', 'eliminarCategoria', 'tieneProductosCategoria']) {
    const roto = await montar(t, { fallos: { [operacion]: [new Error('DELETE secreto')] } });
    const e = await roto.pedir('DELETE', `${RUTA}/3`, { token: await roto.admin() });
    assert.deepEqual([e.estado, JSON.stringify(e.cuerpo).includes('secreto'), roto.almacen.estado().categorias.length, roto.almacen.estado().auditorias.length], [503, false, 4, 0], operacion);
  }
  const bloqueo = Object.assign(new Error('x'), { original: { errno: 1213 } });
  const reintento = await montar(t, { fallos: { bloquearCategoria: [bloqueo, bloqueo] } });
  assert.equal((await reintento.pedir('PATCH', `${RUTA}/1`, { token: await reintento.admin(), cuerpo: { activo: false } })).estado, 200);
  const agota = await montar(t, { fallos: { bloquearCategoria: [bloqueo, bloqueo, bloqueo] } });
  assert.deepEqual((await agota.pedir('DELETE', `${RUTA}/3`, { token: await agota.admin() })).cuerpo, { error: 'conflicto_concurrencia' });
});

test('concurrencia: dos PATCH con el mismo nombre se serializan y solo uno gana; dos idénticos auditan una vez', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  const mismoNombre = await Promise.all([m.pedir('PATCH', `${RUTA}/1`, { token, cuerpo: { nombre: 'Nombre Nuevo' } }), m.pedir('PATCH', `${RUTA}/3`, { token, cuerpo: { nombre: 'nombre nuevo' } })]);
  assert.deepEqual(mismoNombre.map((r) => r.estado).sort(), [200, 409]);
  assert.equal(m.almacen.estado().categorias.filter((c) => c.nombre.toLowerCase() === 'nombre nuevo').length, 1);
  const iguales = await Promise.all([m.pedir('PATCH', `${RUTA}/2`, { token, cuerpo: { activo: false } }), m.pedir('PATCH', `${RUTA}/2`, { token, cuerpo: { activo: false } })]);
  assert.deepEqual(iguales.map((r) => r.cuerpo.cambio).sort(), [false, true]);
  assert.equal(m.almacen.estado().auditorias.filter((a) => a.id_registro === '2').length, 1);
});

test('GET /api/admin/catalogo sigue devolviendo las categorías con id, nombre, descripción y estado, reflejando los cambios', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  const antes = await m.pedir('GET', '/api/admin/catalogo', { token });
  assert.deepEqual(antes.cuerpo.categorias[0], { id: '1', nombre: 'Vinos', descripcion: 'Vinos de mesa', activo: true });
  assert.deepEqual(Object.keys(antes.cuerpo).sort(), ['categorias', 'productos']);
  await m.pedir('PATCH', `${RUTA}/1`, { token, cuerpo: { nombre: 'Vinos Finos', activo: false } });
  await m.pedir('DELETE', `${RUTA}/3`, { token });
  const despues = (await m.pedir('GET', '/api/admin/catalogo', { token })).cuerpo.categorias;
  assert.deepEqual(despues.map((c) => [c.id, c.nombre, c.activo]), [['1', 'Vinos Finos', false], ['2', 'Cervezas', true], ['4', 'Ron Añejo', false]]);
});

function sequelizeFalso(respuestas = []) {
  const llamadas = [];
  return { llamadas, query: async (sql, opciones) => { llamadas.push([sql, opciones]); const siguiente = respuestas.shift(); if (siguiente instanceof Error) throw siguiente; return siguiente ?? []; } };
}

test('repositorio: bloqueo FOR UPDATE de la categoría, existencia de productos, actualización y borrado con parámetros enlazados y transacción', async () => {
  const t = { id: 1 };
  const fecha = new Date('2027-01-15T20:00:00.000Z');
  const sequelize = sequelizeFalso([[{ id_categoria: 4, nombre: 'Vinos', descripcion: null, activo: 1 }], [], [{ productos: 1 }], [{ productos: 0 }], []]);
  const actualizaciones = [];
  const destrucciones = [];
  const categoriaModel = { update: async (valores, opciones) => { actualizaciones.push([valores, opciones]); return [1]; }, destroy: async (opciones) => { destrucciones.push(opciones); return 1; } };
  const repo = crearAdministracionRepository({ categoriaModel, productoModel: { sequelize }, inventarioModel: {} });
  assert.deepEqual(await repo.bloquearCategoria('4', t), { id_categoria: '4', nombre: 'Vinos', descripcion: null, activo: true });
  assert.match(sequelize.llamadas[0][0], /FROM categorias c WHERE c\.id_categoria = CAST\(\$id AS SIGNED\) FOR UPDATE$/);
  assert.deepEqual([sequelize.llamadas[0][1].bind, sequelize.llamadas[0][1].transaction === t], [{ id: '4' }, true]);
  assert.equal(await repo.bloquearCategoria('9', t), null);
  assert.equal(await repo.tieneProductosCategoria('4', t), true);
  assert.equal(await repo.tieneProductosCategoria('5', t), false);
  assert.match(sequelize.llamadas[2][0], /FROM productos p WHERE p\.id_categoria = CAST\(\$id AS SIGNED\)/);
  assert.equal(await repo.actualizarCategoria('4', { nombre: 'Nuevo', activo: false }, fecha, t), 1);
  assert.deepEqual([actualizaciones[0][0], actualizaciones[0][1].where, actualizaciones[0][1].transaction === t], [{ nombre: 'Nuevo', activo: false, updated_at: fecha }, { id_categoria: '4' }, true]);
  for (const mala of [{}, null, { imagen_url: 'x' }, { id_categoria: '2' }, { created_at: fecha }]) await assert.rejects(repo.actualizarCategoria('4', mala, fecha, t), TypeError, JSON.stringify(mala));
  assert.equal(await repo.eliminarCategoria('4', t), 1);
  assert.deepEqual([destrucciones[0].where, destrucciones[0].transaction === t], [{ id_categoria: '4' }, true]);
  for (const [sql] of sequelize.llamadas) assert.equal(/correo|password|nombre_completo|telefono/.test(sql), false, sql);
});
