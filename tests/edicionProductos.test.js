import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { crearAdministracionRepository } from '../src/repositories/administracionRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { ErrorAdministracion, crearAdministracionService } from '../src/services/administracionService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { crearAlmacenProductos } from './dobles/edicionProductosDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const INICIO = '2027-01-15T20:00:00.000Z';
const RUTA = '/api/admin/productos';
const IMAGEN_VIEJA = 'imagenes/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp';
const webp = (relleno = 16) => Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP'), Buffer.alloc(relleno, 7)]).toString('base64');

const producto = (id, cambios = {}) => ({ id_producto: id, id_categoria: '1', nombre: `Producto ${id}`, descripcion: null, marca: null, presentacion: '750 ml', precio: '12.50', imagen_url: IMAGEN_VIEJA, activo: true, ...cambios });
const PRODUCTOS = [producto('1', { nombre: 'Vino Tinto', marca: 'Marca A', descripcion: 'Descripción A' }), producto('2', { nombre: 'Cerveza Lager', precio: '1.75', imagen_url: 'assets/productos/lager.webp' }), producto('3', { nombre: 'Ron Añejo', precio: '20.00' })];
const CATEGORIAS = [{ id_categoria: '1', nombre: 'Vinos', activo: true }, { id_categoria: '2', nombre: 'Cervezas', activo: true }, { id_categoria: '3', nombre: 'Licores', activo: false }];

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));
const error = (estado, codigo) => [estado, { error: codigo }];

function crearServicio(opciones = {}) {
  const almacen = crearAlmacenProductos({ productos: PRODUCTOS, categorias: CATEGORIAS, ...opciones });
  let reloj = new Date(INICIO);
  const ahora = () => { reloj = new Date(reloj.getTime() + 1000); return reloj; };
  const servicio = crearAdministracionService({ altas: almacen.altas, listados: almacen.listados, enTransaccion: almacen.enTransaccion, almacen: almacen.almacen, ahora, esperar: async () => {} });
  return { servicio, almacen };
}

const fila = (almacen, id) => almacen.estado().productos.find((p) => p.id_producto === id);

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
    altas: { ...almacen.altas, crearAuditoria: async (datos, t2) => { if (datos?.entidad === 'productos') await almacen.altas.crearAuditoria(datos, t2); }, existeSesionCerrada: sinCierresDoble },
    listados: almacen.listados
  };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: almacen.almacen, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (metodo, ruta, { token, cuerpo, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method: metodo, headers: { ...(cuerpo !== undefined || crudo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciar = async (ruta, correo, contrasena) => (await pedir('POST', ruta, { cuerpo: { correo, contrasena } })).cuerpo.token;
  return { pedir, almacen, usuario: () => iniciar('/api/usuarios/sesion', 'titular7@example.test', CLAVE_USUARIO), admin: () => iniciar('/api/admin/sesion', 'admin1@example.test', CLAVE_ADMIN) };
}

test('401 sin sesión, con token inválido o de Usuario en las tres rutas, sin tocar datos', async (t) => {
  const m = await montar(t);
  const usuario = await m.usuario();
  for (const token of [undefined, 'a'.repeat(40), usuario]) {
    for (const [metodo, ruta, cuerpo] of [['PUT', `${RUTA}/1`, { nombre: 'Otro' }], ['DELETE', `${RUTA}/1`], ['GET', `${RUTA}/1/historial-precios`]]) {
      const r = await m.pedir(metodo, ruta, { token, cuerpo });
      assert.equal(r.estado, 401, `${metodo} ${ruta}`);
      assert.deepEqual(r.cuerpo, { error: 'sesion_no_valida' });
    }
  }
  assert.equal((await m.pedir('PUT', `${RUTA}/1`, { crudo: '{no-json' })).estado, 401);
  assert.deepEqual([m.almacen.llamadas.length, m.almacen.archivos.guardados.length, m.almacen.estado().auditorias.length], [0, 0, 0]);
});

test('PUT edita nombre, descripción, marca, presentación y categoría con auditoría editar_producto sin los valores', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  const r = await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { nombre: '  Vino Reserva  ', descripcion: 'Línea 1\nLínea 2', marca: 'Marca B', presentacion: '1 L', idCategoria: '2' } });
  assert.equal(r.estado, 200);
  assert.deepEqual([r.cuerpo.id, r.cuerpo.cambio, r.cuerpo.campos], ['1', true, ['nombre', 'descripcion', 'marca', 'presentacion', 'idCategoria']]);
  assert.deepEqual(r.cuerpo.producto, { id: '1', idCategoria: '2', nombre: 'Vino Reserva', descripcion: 'Línea 1\nLínea 2', marca: 'Marca B', presentacion: '1 L', precio: '12.50', activo: true });
  const guardado = fila(m.almacen, '1');
  assert.deepEqual([guardado.nombre, guardado.descripcion, guardado.marca, guardado.presentacion, guardado.id_categoria, guardado.precio, guardado.imagen_url], ['Vino Reserva', 'Línea 1\nLínea 2', 'Marca B', '1 L', '2', '12.50', IMAGEN_VIEJA]);
  const auditorias = m.almacen.estado().auditorias;
  assert.deepEqual(auditorias.map((a) => [a.accion, a.entidad, a.id_usuario, a.id_registro, a.detalle]), [['editar_producto', 'productos', '1', '1', { campos: ['nombre', 'descripcion', 'marca', 'presentacion', 'idCategoria'] }]]);
  assert.equal(JSON.stringify(auditorias).includes('Marca B'), false);
  assert.deepEqual([m.almacen.archivos.guardados.length, m.almacen.archivos.descartados.length], [0, 0]);
  const limpia = await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { descripcion: null, marca: null } });
  assert.deepEqual([limpia.cuerpo.campos, fila(m.almacen, '1').descripcion, fila(m.almacen, '1').marca], [['descripcion', 'marca'], null, null]);
});

test('PUT del precio audita actualizar_precio_producto con el precio anterior y el nuevo, sin tocar pedidos ni ventas ya registrados', async (t) => {
  const historial = { pedido_detalles: ['1'], venta_detalles: ['1'] };
  const m = await montar(t, { historial });
  const token = await m.admin();
  const r = await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { precio: '15.5' } });
  assert.deepEqual([r.estado, r.cuerpo.campos, r.cuerpo.producto.precio, fila(m.almacen, '1').precio], [200, ['precio'], '15.50', '15.50']);
  assert.deepEqual(m.almacen.estado().auditorias.map((a) => [a.accion, a.detalle, a.id_usuario, a.id_registro]), [['actualizar_precio_producto', { precio_anterior: '12.50', precio_nuevo: '15.50' }, '1', '1']]);
  assert.deepEqual(historial, { pedido_detalles: ['1'], venta_detalles: ['1'] });
  const ambos = await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { precio: '16', nombre: 'Vino Gran Reserva' } });
  assert.deepEqual(ambos.cuerpo.campos, ['nombre', 'precio']);
  assert.deepEqual(m.almacen.estado().auditorias.slice(1).map((a) => [a.accion, a.detalle]), [['actualizar_precio_producto', { precio_anterior: '15.50', precio_nuevo: '16.00' }], ['editar_producto', { campos: ['nombre'] }]]);
});

test('PUT con imagen: guarda la nueva, descarta la anterior solo tras el commit y solo si era una fotografía del almacén', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  const r = await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { imagenBase64: webp() } });
  assert.deepEqual([r.estado, r.cuerpo.campos], [200, ['imagen']]);
  assert.equal(fila(m.almacen, '1').imagen_url, 'imagenes/00000000-0000-4000-8000-000000000001.webp');
  assert.deepEqual(m.almacen.archivos.descartados, ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp']);
  assert.equal(JSON.stringify(m.almacen.estado().auditorias).includes('RIFF'), false);
  assert.equal(JSON.stringify(r.cuerpo).includes('imagenes/'), false);
  const estatica = await m.pedir('PUT', `${RUTA}/2`, { token, cuerpo: { imagenBase64: webp(32) } });
  assert.equal(estatica.estado, 200);
  assert.deepEqual(m.almacen.archivos.descartados, ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp']);
  const rota = await montar(t, { fallos: { actualizarProducto: [new Error('UPDATE secreto')] } });
  const fallo = await rota.pedir('PUT', `${RUTA}/1`, { token: await rota.admin(), cuerpo: { imagenBase64: webp() } });
  assert.deepEqual([fallo.estado, JSON.stringify(fallo.cuerpo).includes('secreto'), fila(rota.almacen, '1').imagen_url, rota.almacen.archivos.descartados], [503, false, IMAGEN_VIEJA, ['00000000-0000-4000-8000-000000000001.webp']]);
});

test('PUT idempotente: sin cambios responde 200 con cambio:false, sin escribir, auditar ni tocar archivos', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  for (const cuerpo of [{ nombre: 'Vino Tinto' }, { nombre: '  vino tinto  '.trim().replace('v', 'V').replace('t', 'T') }, { precio: '12.5' }, { precio: '12.50' }, { marca: 'Marca A', presentacion: '750 ml', idCategoria: '1' }, { descripcion: 'Descripción A' }, { nombre: 'Vino Tinto', precio: '12.50', idCategoria: '1' }]) {
    const r = await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo });
    assert.deepEqual([r.estado, r.cuerpo.cambio, r.cuerpo.campos, r.cuerpo.producto.nombre], [200, false, [], 'Vino Tinto'], JSON.stringify(cuerpo));
  }
  assert.deepEqual([m.almacen.llamadas.includes('actualizarProducto'), m.almacen.estado().auditorias.length, m.almacen.archivos.guardados.length, m.almacen.archivos.descartados.length], [false, 0, 0, 0]);
});

test('PUT 400: cuerpo cerrado con al menos un campo y datos válidos; nada se guarda ni se escribe', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  const entrada = [{}, [], null, 'x', { activo: false }, { id_producto: '2' }, { nombre: 'A', extra: 1 }, { nombre: '' }, { nombre: '   ' }, { nombre: 'a'.repeat(151) }, { nombre: 'a\nb' }, { nombre: 5 }, { nombre: null }, { presentacion: '' }, { presentacion: 'p'.repeat(101) }, { presentacion: null }, { descripcion: '' }, { descripcion: 'd'.repeat(1001) }, { descripcion: 'a\u0000b' }, { descripcion: 5 }, { marca: '' }, { marca: 'm'.repeat(101) }, { marca: 5 }, { idCategoria: 2 }, { idCategoria: '0' }, { idCategoria: '02' }, { idCategoria: 'x' }, { idCategoria: null }];
  for (const cuerpo of entrada) assert.deepEqual([(await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo })).estado, JSON.stringify(cuerpo)], [400, JSON.stringify(cuerpo)]);
  for (const cuerpo of entrada.slice(0, 3)) assert.deepEqual((await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo })).cuerpo, { error: 'entrada_invalida' });
  assert.deepEqual((await m.pedir('PUT', `${RUTA}/1`, { token, crudo: '{no-json' })).cuerpo, { error: 'entrada_invalida' });
  for (const precio of ['0', '0.00', '-1', '1.234', 'abc', 12.5, '', '12345678', '1,5', null, ' 5']) assert.deepEqual([(await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { precio } })).cuerpo, String(precio)], [{ error: 'precio_invalido' }, String(precio)]);
  for (const imagenBase64 of ['', 'no es base64!', Buffer.from('GIF89a').toString('base64'), Buffer.from('RIFF....WAVE').toString('base64'), 5, null, webp(500 * 1024)]) assert.deepEqual([(await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { imagenBase64 } })).cuerpo, typeof imagenBase64], [{ error: 'imagen_invalida' }, typeof imagenBase64]);
  for (const id of ['0', 'abc', '01', '-1', '1.5']) assert.deepEqual((await m.pedir('PUT', `${RUTA}/${id}`, { token, cuerpo: { nombre: 'Otro' } })).cuerpo, { error: 'entrada_invalida' }, id);
  assert.deepEqual([m.almacen.llamadas.length, m.almacen.archivos.guardados.length, m.almacen.estado().auditorias.length], [0, 0, 0]);
});

test('PUT 404 si el producto no existe y no deja la imagen nueva huérfana', async (t) => {
  const m = await montar(t);
  const r = await m.pedir('PUT', `${RUTA}/99`, { token: await m.admin(), cuerpo: { imagenBase64: webp(), nombre: 'Nuevo' } });
  assert.deepEqual([r.estado, r.cuerpo], [404, { error: 'no_encontrado' }]);
  assert.deepEqual([m.almacen.archivos.guardados.length, m.almacen.archivos.descartados], [1, ['00000000-0000-4000-8000-000000000001.webp']]);
});

test('PUT 409 ya_existe por nombre repetido (sin distinguir mayúsculas ni tildes, también si la base lo rechaza), pero no con el nombre del propio producto', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  for (const nombre of ['Cerveza Lager', 'cerveza lager', 'RON AÑEJO', 'ron anejo']) assert.deepEqual((await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { nombre, imagenBase64: webp() } })).cuerpo, { error: 'ya_existe' }, nombre);
  assert.deepEqual([fila(m.almacen, '1').nombre, fila(m.almacen, '1').imagen_url, m.almacen.estado().auditorias.length, m.almacen.archivos.guardados.length === m.almacen.archivos.descartados.length], ['Vino Tinto', IMAGEN_VIEJA, 0, true]);
  const propio = await m.pedir('PUT', `${RUTA}/3`, { token, cuerpo: { nombre: 'RON ANEJO' } });
  assert.deepEqual([propio.estado, fila(m.almacen, '3').nombre], [200, 'RON ANEJO']);
  const unico = Object.assign(new Error('Duplicate entry secreto'), { original: { errno: 1062 } });
  const base = await montar(t, { fallos: { actualizarProducto: [unico] } });
  const r = await base.pedir('PUT', `${RUTA}/1`, { token: await base.admin(), cuerpo: { nombre: 'Nuevo nombre' } });
  assert.deepEqual([r.estado, r.cuerpo, base.almacen.estado().auditorias.length], [409, { error: 'ya_existe' }, 0]);
});

test('PUT 400 categoria_no_valida si la categoría no existe o está inactiva; la categoría actual no se revalida', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  for (const idCategoria of ['3', '99']) assert.deepEqual((await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { idCategoria, nombre: 'Otro nombre' } })).cuerpo, { error: 'categoria_no_valida' }, idCategoria);
  assert.deepEqual([fila(m.almacen, '1').id_categoria, fila(m.almacen, '1').nombre, m.almacen.estado().auditorias.length], ['1', 'Vino Tinto', 0]);
  m.almacen.estado().categorias.find((c) => c.id_categoria === '1').activo = false;
  const igual = await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { idCategoria: '1', marca: 'Marca Nueva' } });
  assert.deepEqual([igual.estado, igual.cuerpo.campos], [200, ['marca']]);
});

test('concurrencia: dos ediciones simultáneas se serializan con el bloqueo del producto, sin perder cambios ni duplicar nombres', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  const respuestas = await Promise.all([m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { precio: '20' } }), m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { marca: 'Marca C' } })]);
  assert.deepEqual(respuestas.map((r) => r.estado), [200, 200]);
  assert.deepEqual([fila(m.almacen, '1').precio, fila(m.almacen, '1').marca, m.almacen.estado().auditorias.length], ['20.00', 'Marca C', 2]);
  const mismoNombre = await Promise.all([m.pedir('PUT', `${RUTA}/2`, { token, cuerpo: { nombre: 'Nombre Nuevo' } }), m.pedir('PUT', `${RUTA}/3`, { token, cuerpo: { nombre: 'nombre nuevo' } })]);
  assert.deepEqual(mismoNombre.map((r) => r.estado).sort(), [200, 409]);
  assert.equal(m.almacen.estado().productos.filter((p) => p.nombre.toLowerCase() === 'nombre nuevo').length, 1);
  const iguales = await Promise.all([m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { precio: '30' } }), m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { precio: '30' } })]);
  assert.deepEqual(iguales.map((r) => r.cuerpo.cambio).sort(), [false, true]);
});

test('reintentos 1213 y 1205 hasta 3 intentos y rollback total ante fallos de escritura o de auditoría, sin detalles', async (t) => {
  const bloqueo = Object.assign(new Error('x'), { original: { errno: 1213 } });
  const espera = Object.assign(new Error('x'), { original: { errno: 1205 } });
  const reintento = await montar(t, { fallos: { bloquearProducto: [bloqueo, espera] } });
  assert.equal((await reintento.pedir('PUT', `${RUTA}/1`, { token: await reintento.admin(), cuerpo: { precio: '9' } })).estado, 200);
  assert.equal(fila(reintento.almacen, '1').precio, '9.00');
  const agota = await montar(t, { fallos: { bloquearProducto: [bloqueo, espera, bloqueo] } });
  const r = await agota.pedir('PUT', `${RUTA}/1`, { token: await agota.admin(), cuerpo: { precio: '9', imagenBase64: webp() } });
  assert.deepEqual([r.estado, r.cuerpo, fila(agota.almacen, '1').precio, agota.almacen.archivos.descartados.length], [503, { error: 'conflicto_concurrencia' }, '12.50', 1]);
  for (const operacion of ['crearAuditoria', 'actualizarProducto', 'buscarProducto']) {
    const roto = await montar(t, { fallos: { [operacion]: [new Error('INSERT secreto')] } });
    const e = await roto.pedir('PUT', `${RUTA}/1`, { token: await roto.admin(), cuerpo: { precio: '9', nombre: 'Nombre Distinto' } });
    assert.deepEqual([e.estado, JSON.stringify(e.cuerpo).includes('secreto'), fila(roto.almacen, '1').precio, fila(roto.almacen, '1').nombre, roto.almacen.estado().auditorias.length], [503, false, '12.50', 'Vino Tinto', 0], operacion);
  }
});

test('DELETE elimina un producto sin historial junto con su inventario, audita eliminar_producto y retira su fotografía tras el commit', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  const r = await m.pedir('DELETE', `${RUTA}/1`, { token });
  assert.deepEqual([r.estado, r.cuerpo], [200, { id: '1', eliminado: true }]);
  assert.deepEqual([fila(m.almacen, '1'), m.almacen.estado().inventarios.some((i) => i.id_producto === '1'), m.almacen.estado().productos.length, m.almacen.estado().inventarios.length], [undefined, false, 2, 2]);
  assert.deepEqual(m.almacen.estado().auditorias.map((a) => [a.accion, a.entidad, a.id_usuario, a.id_registro, a.detalle]), [['eliminar_producto', 'productos', '1', '1', { nombre: 'Vino Tinto' }]]);
  assert.deepEqual(m.almacen.archivos.descartados, ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp']);
  assert.deepEqual((await m.pedir('DELETE', `${RUTA}/1`, { token })).cuerpo, { error: 'no_encontrado' });
  assert.equal((await m.pedir('DELETE', `${RUTA}/2`, { token })).estado, 200);
  assert.deepEqual(m.almacen.archivos.descartados.length, 1);
});

test('DELETE con historial en pedido_detalles, venta_detalles, perdidas_inventario o movimientos_inventario responde 409 con_historial, indica desactivar y no borra nada', async (t) => {
  for (const tabla of ['pedido_detalles', 'venta_detalles', 'perdidas_inventario', 'movimientos_inventario']) {
    const m = await montar(t, { historial: { [tabla]: ['1'] } });
    const r = await m.pedir('DELETE', `${RUTA}/1`, { token: await m.admin() });
    assert.deepEqual([r.estado, r.cuerpo.error, /desactív/.test(r.cuerpo.detalle)], [409, 'con_historial', true], tabla);
    assert.deepEqual([fila(m.almacen, '1').nombre, m.almacen.estado().inventarios.length, m.almacen.estado().auditorias.length, m.almacen.archivos.descartados.length, m.almacen.llamadas.includes('eliminarProducto')], ['Vino Tinto', 3, 0, 0, false], tabla);
    const desactivar = await m.pedir('PATCH', `${RUTA}/1`, { token: await m.admin(), cuerpo: { activo: false } });
    assert.deepEqual([desactivar.estado, desactivar.cuerpo], [200, { id: '1', activo: false }], tabla);
  }
  const otro = await montar(t, { historial: { pedido_detalles: ['2'] } });
  assert.equal((await otro.pedir('DELETE', `${RUTA}/1`, { token: await otro.admin() })).estado, 200);
});

test('DELETE 400 con identificador inválido, 404 si no existe y rollback total ante fallos, sin detalles', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  for (const id of ['0', 'abc', '01', '-1']) assert.deepEqual((await m.pedir('DELETE', `${RUTA}/${id}`, { token })).cuerpo, { error: 'entrada_invalida' }, id);
  assert.deepEqual((await m.pedir('DELETE', `${RUTA}/99`, { token })).cuerpo, { error: 'no_encontrado' });
  assert.deepEqual(m.almacen.llamadas.filter((n) => n !== 'bloquearProducto'), []);
  for (const operacion of ['crearAuditoria', 'eliminarProducto', 'eliminarInventario', 'contarHistorial']) {
    const roto = await montar(t, { fallos: { [operacion]: [new Error('DELETE secreto')] } });
    const e = await roto.pedir('DELETE', `${RUTA}/1`, { token: await roto.admin() });
    assert.deepEqual([e.estado, JSON.stringify(e.cuerpo).includes('secreto'), fila(roto.almacen, '1')?.nombre, roto.almacen.estado().inventarios.length, roto.almacen.estado().auditorias.length, roto.almacen.archivos.descartados.length], [503, false, 'Vino Tinto', 3, 0, 0], operacion);
  }
  const agota = await montar(t, { fallos: { bloquearProducto: Array.from({ length: 3 }, () => Object.assign(new Error('x'), { original: { errno: 1213 } })) } });
  assert.deepEqual((await agota.pedir('DELETE', `${RUTA}/1`, { token: await agota.admin() })).cuerpo, { error: 'conflicto_concurrencia' });
});

test('historial de precios: cambios del producto de más reciente a más antiguo, paginados de 1 a 50, solo con el id del responsable', async (t) => {
  const m = await montar(t);
  const token = await m.admin();
  for (const precio of ['13', '14', '15', '16']) await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { precio } });
  await m.pedir('PUT', `${RUTA}/3`, { token, cuerpo: { precio: '21' } });
  await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { marca: 'Otra marca' } });
  const r = await m.pedir('GET', `${RUTA}/1/historial-precios`, { token });
  assert.equal(r.estado, 200);
  assert.deepEqual(r.cuerpo.datos.map((d) => [d.precio_anterior, d.precio_nuevo]), [['15.00', '16.00'], ['14.00', '15.00'], ['13.00', '14.00'], ['12.50', '13.00']]);
  assert.deepEqual(r.cuerpo.paginacion, { pagina: 1, limite: 20, total: 4 });
  assert.equal(r.cuerpo.datos.every((d) => Object.keys(d).sort().join() === 'fecha,id_usuario,precio_anterior,precio_nuevo' && d.id_usuario === '1' && !Number.isNaN(Date.parse(d.fecha))), true);
  assert.equal(r.cuerpo.datos.every((d, i, lista) => i === 0 || lista[i - 1].fecha > d.fecha), true);
  assert.equal(/Admin Uno|correo|nombre/.test(JSON.stringify(r.cuerpo)), false);
  const pagina = await m.pedir('GET', `${RUTA}/1/historial-precios?pagina=2&limite=3`, { token });
  assert.deepEqual([pagina.cuerpo.datos.map((d) => d.precio_nuevo), pagina.cuerpo.paginacion], [['13.00'], { pagina: 2, limite: 3, total: 4 }]);
  assert.deepEqual((await m.pedir('GET', `${RUTA}/2/historial-precios`, { token })).cuerpo, { datos: [], paginacion: { pagina: 1, limite: 20, total: 0 } });
  assert.deepEqual((await m.pedir('GET', `${RUTA}/99/historial-precios`, { token })).cuerpo, { error: 'no_encontrado' });
  for (const consulta of ['?pagina=0', '?limite=0', '?limite=51', '?pagina=x', '?x=1', '?pagina=1&pagina=2', '?limite=-1']) assert.deepEqual((await m.pedir('GET', `${RUTA}/1/historial-precios${consulta}`, { token })).cuerpo, { error: 'entrada_invalida' }, consulta);
  for (const id of ['0', 'abc', '01']) assert.deepEqual((await m.pedir('GET', `${RUTA}/${id}/historial-precios`, { token })).cuerpo, { error: 'entrada_invalida' }, id);
  const fallo = await montar(t, { fallos: { listarCambiosPrecio: [new Error('SELECT secreto')] } });
  const e = await fallo.pedir('GET', `${RUTA}/1/historial-precios`, { token: await fallo.admin() });
  assert.deepEqual([e.estado, JSON.stringify(e.cuerpo).includes('secreto')], [503, false]);
});

test('servicio: dependencias ausentes no se aceptan en silencio y los identificadores no textuales se rechazan', async () => {
  const { servicio } = crearServicio();
  for (const id of [1, null, undefined, {}, '0']) {
    await assert.rejects(servicio.editarProducto(id, { nombre: 'X' }, '1'), { estado: 400 });
    await assert.rejects(servicio.eliminarProducto(id, '1'), { estado: 400 });
    await assert.rejects(servicio.historialPrecios(id, {}), { estado: 400 });
  }
  await assert.rejects(servicio.historialPrecios('1', undefined), { estado: 400 });
  assert.equal(new ErrorAdministracion(409, 'con_historial').detalle, undefined);
  assert.deepEqual(Object.keys(servicio).sort(), ['cambiarEstadoProducto', 'consultar', 'crearCategoria', 'crearProducto', 'editarCategoria', 'editarProducto', 'eliminarCategoria', 'eliminarProducto', 'historialPrecios']);
});

function sequelizeFalso(respuestas = []) {
  const llamadas = [];
  return { llamadas, query: async (sql, opciones) => { llamadas.push([sql, opciones]); const siguiente = respuestas.shift(); if (siguiente instanceof Error) throw siguiente; return siguiente ?? []; } };
}

test('repositorio: SQL con parámetros enlazados, bloqueo FOR UPDATE, comprobación de las cuatro tablas de historial, borrado de inventario y producto, y el historial desde auditorias', async () => {
  const t = { id: 1 };
  const fecha = new Date('2027-01-15T20:00:00.000Z');
  const sequelize = sequelizeFalso([
    [{ id_producto: 1, id_categoria: 2, nombre: 'Vino', descripcion: null, marca: 'M', presentacion: '750 ml', precio: '12.50', imagen_url: null, activo: 1 }],
    [],
    [{ pedidos: 0, ventas: 1, perdidas: 0, movimientos: 0 }],
    [{ fecha, id_usuario: 1, detalle: '{"precio_anterior":"1.00","precio_nuevo":"2.00"}' }, { fecha: '2027-01-14T10:00:00.000Z', id_usuario: null, detalle: { precio_anterior: '0.50', precio_nuevo: '1.00' } }],
    [{ total: 2 }]
  ]);
  const actualizaciones = [];
  const destrucciones = [];
  const productoModel = { sequelize, update: async (valores, opciones) => { actualizaciones.push([valores, opciones]); return [1]; }, destroy: async (opciones) => { destrucciones.push(['productos', opciones]); return 1; } };
  const inventarioModel = { destroy: async (opciones) => { destrucciones.push(['inventarios', opciones]); return 1; } };
  const repo = crearAdministracionRepository({ categoriaModel: {}, productoModel, inventarioModel });
  assert.deepEqual(await repo.bloquearProducto('1', t), { id_producto: '1', id_categoria: '2', nombre: 'Vino', descripcion: null, marca: 'M', presentacion: '750 ml', precio: '12.50', imagen_url: null, activo: true });
  assert.match(sequelize.llamadas[0][0], /FROM productos p WHERE p\.id_producto = CAST\(\$id AS SIGNED\) FOR UPDATE$/);
  assert.deepEqual([sequelize.llamadas[0][1].bind, sequelize.llamadas[0][1].transaction === t], [{ id: '1' }, true]);
  assert.equal(await repo.bloquearProducto('9', t), null);
  assert.deepEqual(await repo.contarHistorial('1', t), { pedidos: false, ventas: true, perdidas: false, movimientos: false });
  for (const tabla of ['pedido_detalles', 'venta_detalles', 'perdidas_inventario', 'movimientos_inventario']) assert.match(sequelize.llamadas[2][0], new RegExp(`FROM ${tabla} d WHERE d\\.id_producto = CAST\\(\\$id AS SIGNED\\)`));
  assert.equal(await repo.actualizarProducto('1', { nombre: 'Nuevo', precio: '3.00' }, fecha, t), 1);
  assert.deepEqual([actualizaciones[0][0], actualizaciones[0][1].where, actualizaciones[0][1].transaction === t], [{ nombre: 'Nuevo', precio: '3.00', updated_at: fecha }, { id_producto: '1' }, true]);
  for (const mala of [{}, null, { activo: true }, { id_producto: '2' }, { password_hash: 'x' }]) await assert.rejects(repo.actualizarProducto('1', mala, fecha, t), TypeError, JSON.stringify(mala));
  assert.deepEqual([await repo.eliminarInventario('1', t), await repo.eliminarProducto('1', t), destrucciones.map(([n, o]) => [n, o.where, o.transaction === t])], [1, 1, [['inventarios', { id_producto: '1' }, true], ['productos', { id_producto: '1' }, true]]]);
  const cambios = await repo.listarCambiosPrecio({ idProducto: '1', pagina: 2, limite: 10 });
  assert.deepEqual(cambios, { total: 2, filas: [{ fecha: '2027-01-15T20:00:00.000Z', id_usuario: '1', precio_anterior: '1.00', precio_nuevo: '2.00' }, { fecha: '2027-01-14T10:00:00.000Z', id_usuario: null, precio_anterior: '0.50', precio_nuevo: '1.00' }] });
  assert.match(sequelize.llamadas[3][0], /^SELECT a\.fecha, a\.id_usuario, a\.detalle FROM auditorias a WHERE a\.entidad = 'productos' AND a\.accion = 'actualizar_precio_producto' AND a\.id_registro = CAST\(\$id AS SIGNED\) ORDER BY a\.fecha DESC, a\.id_auditoria DESC LIMIT 10 OFFSET 10$/);
  assert.deepEqual([sequelize.llamadas[3][1].bind, sequelize.llamadas[4][1].bind], [{ id: '1' }, { id: '1' }]);
  for (const [sql] of sequelize.llamadas) assert.equal(/correo|password|nombre_completo|telefono/.test(sql), false, sql);
  for (const mala of [{ idProducto: '1', pagina: 0, limite: 10 }, { idProducto: '1', pagina: 1, limite: 51 }, { idProducto: '1', pagina: 1.5, limite: 10 }, { idProducto: '1', pagina: 1, limite: 0 }]) await assert.rejects(repo.listarCambiosPrecio(mala), TypeError, JSON.stringify(mala));
  const inconsistente = crearAdministracionRepository({ categoriaModel: {}, productoModel: { sequelize: sequelizeFalso([[{ fecha: 'no es fecha', id_usuario: 1, detalle: '{}' }], [{ total: 1 }]]) }, inventarioModel });
  await assert.rejects(inconsistente.listarCambiosPrecio({ idProducto: '1', pagina: 1, limite: 10 }), TypeError);
});

test('GET /api/admin/catalogo: cada producto incluye descripcion, marca, presentacion e imagen_url (null si no existen o no son válidas), conserva los campos anteriores y no expone costo ni procedencia', async (t) => {
  const m = await montar(t, { productos: [...PRODUCTOS, producto('4', { nombre: 'Sin datos', marca: null, descripcion: null, presentacion: null })] });
  const token = await m.admin();
  const r = await m.pedir('GET', '/api/admin/catalogo', { token });
  assert.equal(r.estado, 200);
  assert.deepEqual(r.cuerpo.productos[0], { id: '1', idCategoria: '1', categoria: 'Vinos', nombre: 'Vino Tinto', descripcion: 'Descripción A', marca: 'Marca A', presentacion: '750 ml', precio: 12.5, activo: true, stock: 5, minimo: 1, imagen_url: IMAGEN_VIEJA });
  assert.deepEqual(r.cuerpo.productos.at(-1), { id: '4', idCategoria: '1', categoria: 'Vinos', nombre: 'Sin datos', descripcion: null, marca: null, presentacion: null, precio: 12.5, activo: true, stock: 5, minimo: 1, imagen_url: IMAGEN_VIEJA });
  for (const p of r.cuerpo.productos) assert.deepEqual(Object.keys(p), ['id', 'idCategoria', 'categoria', 'nombre', 'descripcion', 'marca', 'presentacion', 'precio', 'activo', 'stock', 'minimo', 'imagen_url']);
  assert.equal(/costo|procedencia|Oculta/i.test(JSON.stringify(r.cuerpo)), false);
  assert.deepEqual(Object.keys(r.cuerpo).sort(), ['categorias', 'productos']);
  const editado = await m.pedir('PUT', `${RUTA}/1`, { token, cuerpo: { descripcion: 'Nueva descripción', marca: 'Nueva marca', presentacion: '1 L' } });
  assert.equal(editado.estado, 200);
  const despues = (await m.pedir('GET', '/api/admin/catalogo', { token })).cuerpo.productos[0];
  assert.deepEqual([despues.descripcion, despues.marca, despues.presentacion], ['Nueva descripción', 'Nueva marca', '1 L']);
});

test('GET /api/admin/catalogo: imagen_url es null si es NULL, ruta absoluta, con ../, URL externa o formato distinto de imagenes/<uuid>.webp', async (t) => {
  const invalidas = [null, '/etc/passwd', 'C:\\datos\\foto.webp', '../imagenes/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp', 'imagenes/../aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp', 'https://externo.example.test/a.webp', 'http://externo.example.test/imagenes/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp', '//externo.example.test/a.webp', 'assets/productos/lager.webp', 'imagenes/foto.png', 'imagenes/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp\n'];
  const productos = [producto('1', { nombre: 'Valida' }), ...invalidas.map((imagen_url, i) => producto(String(i + 2), { nombre: `Invalida ${i + 2}`, imagen_url }))];
  const m = await montar(t, { productos });
  const token = await m.admin();
  const r = await m.pedir('GET', '/api/admin/catalogo', { token });
  assert.equal(r.estado, 200);
  assert.equal(r.cuerpo.productos.length, invalidas.length + 1);
  const porNombre = new Map(r.cuerpo.productos.map((p) => [p.nombre, p.imagen_url]));
  assert.equal(porNombre.get('Valida'), IMAGEN_VIEJA);
  invalidas.forEach((valor, i) => assert.equal(porNombre.get(`Invalida ${i + 2}`), null, String(valor)));
});

test('servicio: consultar devuelve imagen_url válida, null para NULL y null para valores no válidos o de otro tipo', async () => {
  const filas = [IMAGEN_VIEJA, null, undefined, '/abs/foto.webp', '../x.webp', 'https://externo.example.test/a.webp', 5, {}].map((imagen_url, i) => ({ id_producto: String(i + 1), id_categoria: '1', categoria: { nombre: 'Vinos' }, nombre: `P${i}`, descripcion: null, marca: null, presentacion: null, precio: '1.00', activo: true, inventario: null, imagen_url }));
  const servicio = crearAdministracionService({ altas: {}, listados: { listarCategorias: async () => [], listarProductos: async () => filas }, enTransaccion: async (trabajo) => trabajo({}), almacen: {} });
  const { productos } = await servicio.consultar();
  assert.deepEqual(productos.map((p) => p.imagen_url), [IMAGEN_VIEJA, null, null, null, null, null, null, null]);
  assert.deepEqual(Object.keys(productos[0]), ['id', 'idCategoria', 'categoria', 'nombre', 'descripcion', 'marca', 'presentacion', 'precio', 'activo', 'stock', 'minimo', 'imagen_url']);
});

test('repositorio: el listado administrativo selecciona descripcion, marca, presentacion e imagen_url y nunca costo_adquisicion ni procedencia', async () => {
  const consultas = [];
  const productoModel = { findAll: async (opciones) => { consultas.push(opciones); return []; } };
  const repo = crearAdministracionRepository({ categoriaModel: { name: 'categoria' }, productoModel, inventarioModel: { name: 'inventario' } });
  assert.deepEqual(await repo.listarProductos(), []);
  assert.deepEqual(consultas[0].attributes, ['id_producto', 'id_categoria', 'nombre', 'descripcion', 'marca', 'presentacion', 'precio', 'activo', 'imagen_url']);
  assert.equal(consultas[0].attributes.some((c) => ['costo_adquisicion', 'procedencia'].includes(c)), false);
  assert.deepEqual([consultas[0].limit, consultas[0].raw, consultas[0].nest], [200, true, true]);
});