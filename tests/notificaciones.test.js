import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ErrorNotificacionesRepository, crearNotificacionesRepository } from '../src/repositories/notificacionesRepository.js';
import { LIMITE_MAXIMO_NOTIFICACIONES, crearNotificacionesService } from '../src/services/notificacionesService.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));

const fila = (id, idUsuario, leida, iso, extra = {}) => ({ id_notificacion: String(id), id_usuario: idUsuario, titulo: `Titulo ${id}`, mensaje: `Mensaje ${id}`, tipo: 'pedido_nuevo', leida, fecha: new Date(iso), updated_at: null, ...extra });

function datosIniciales() {
  return [
    fila(1, '7', false, '2027-01-15T10:00:00.000Z'),
    fila(2, '7', true, '2027-01-15T11:00:00.000Z'),
    fila(3, '7', false, '2027-01-15T12:00:00.000Z'),
    fila(4, '7', false, '2027-01-15T12:00:00.000Z'),
    fila(5, '7', true, '2027-01-14T09:00:00.000Z', { tipo: null }),
    fila(6, '7', false, '2027-01-16T09:00:00.000Z'),
    fila(7, '8', false, '2027-01-15T10:30:00.000Z', { titulo: 'Aviso privado del otro titular', mensaje: 'Pedido PED-AJENO' }),
    fila(8, '8', false, '2027-01-15T10:31:00.000Z'),
    fila(9, '1', false, '2027-01-15T13:00:00.000Z', { titulo: 'Pedido nuevo', mensaje: 'Pedido nuevo PED-0001' }),
    fila(10, '1', true, '2027-01-15T09:00:00.000Z'),
    fila(11, '2', false, '2027-01-15T13:30:00.000Z')
  ];
}

function crearAlmacen({ filas = datosIniciales(), fallos = {} } = {}) {
  const contadores = { lecturas: 0, escrituras: 0, eliminaciones: 0 };
  const programado = (nombre) => {
    const cola = fallos[nombre];
    if (Array.isArray(cola) && cola.length > 0) {
      const siguiente = cola.shift();
      if (siguiente !== null) throw siguiente;
    }
  };
  const propias = (idUsuario) => filas.filter((f) => f.id_usuario === idUsuario);
  const proyectar = ({ id_notificacion, titulo, mensaje, tipo, leida, fecha }) => ({ id_notificacion, titulo, mensaje, tipo, leida, fecha });
  const repositorio = {
    async listar({ idUsuario, leida, pagina, limite }) {
      contadores.lecturas += 1;
      programado('lectura');
      const base = propias(idUsuario);
      const filtradas = base.filter((f) => leida === undefined || f.leida === leida).sort((a, b) => b.fecha - a.fecha || Number(b.id_notificacion) - Number(a.id_notificacion));
      return { total: filtradas.length, noLeidas: base.filter((f) => !f.leida).length, filas: filtradas.slice((pagina - 1) * limite, pagina * limite).map(proyectar) };
    },
    async leerPropia({ idUsuario, idNotificacion }) {
      contadores.lecturas += 1;
      programado('lectura');
      const f = filas.find((x) => x.id_notificacion === idNotificacion && x.id_usuario === idUsuario);
      return f === undefined ? null : proyectar(f);
    },
    async marcarLeida({ idUsuario, idNotificacion, fecha }) {
      programado('escritura');
      const f = filas.find((x) => x.id_notificacion === idNotificacion && x.id_usuario === idUsuario && x.leida === false);
      if (f === undefined) return 0;
      Object.assign(f, { leida: true, updated_at: fecha });
      contadores.escrituras += 1;
      return 1;
    },
    async marcarTodas({ idUsuario, fecha }) {
      programado('escritura');
      const pendientes = filas.filter((x) => x.id_usuario === idUsuario && x.leida === false);
      for (const f of pendientes) Object.assign(f, { leida: true, updated_at: fecha });
      contadores.escrituras += pendientes.length > 0 ? 1 : 0;
      return pendientes.length;
    },
    async eliminarPropia({ idUsuario, idNotificacion }) {
      programado('eliminacion');
      const indice = filas.findIndex((x) => x.id_notificacion === idNotificacion && x.id_usuario === idUsuario);
      if (indice === -1) return 0;
      filas.splice(indice, 1);
      contadores.eliminaciones += 1;
      return 1;
    }
  };
  return { repositorio, filas, contadores };
}

async function montar(t, { conServicio = true, almacen = crearAlmacen() } = {}) {
  const h = await hashes();
  const base = { telefono: null, fecha_nacimiento: '1990-01-01', created_at: new Date('2026-01-01T00:00:00.000Z'), updated_at: new Date('2026-01-01T00:00:00.000Z') };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin1@example.test', password_hash: h.admin },
    { ...base, id_usuario: '2', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Dos', correo: 'admin2@example.test', password_hash: h.admin },
    { ...base, id_usuario: '7', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Siete', correo: 'titular7@example.test', password_hash: h.usuario },
    { ...base, id_usuario: '8', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Ocho', correo: 'titular8@example.test', password_hash: h.usuario },
    { ...base, id_usuario: '9', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Nueve', correo: 'titular9@example.test', password_hash: h.usuario }
  ];
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '99' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => [...PERMISOS_CARGA] },
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    listados: {},
    ...(conServicio ? { notificaciones: almacen.repositorio } : {})
  };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { token, origen, cuerpo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(origen ? { Origin: origen } : {}), ...(cuerpo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciar = async (ruta, correo, contrasena) => (await pedir('POST', ruta, { cuerpo: { correo, contrasena } })).cuerpo.token;
  return {
    pedir, almacen, cuentas,
    usuario: (id = '7') => iniciar('/api/usuarios/sesion', `titular${id}@example.test`, CLAVE_USUARIO),
    admin: (id = '1') => iniciar('/api/admin/sesion', `admin${id}@example.test`, CLAVE_ADMIN)
  };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const ids = (r) => r.cuerpo.datos.map((d) => d.id_notificacion);

test('sin repositorios.notificaciones las siete rutas no existen', async (t) => {
  const { pedir, usuario, admin } = await montar(t, { conServicio: false });
  const tokenU = await usuario();
  const tokenA = await admin();
  for (const [metodo, ruta, token] of [['GET', '/api/notificaciones', tokenU], ['POST', '/api/notificaciones/lectura', tokenU], ['POST', '/api/notificaciones/6/lectura', tokenU], ['DELETE', '/api/notificaciones/6', tokenU], ['GET', '/api/admin/notificaciones', tokenA], ['POST', '/api/admin/notificaciones/lectura', tokenA], ['POST', '/api/admin/notificaciones/9/lectura', tokenA]]) assert.deepEqual(resumen(await pedir(metodo, ruta, { token })), error(404, 'no_encontrado'), `${metodo} ${ruta}`);
});

test('401 sesion_no_valida sin credencial, con token inválido, con la sesión del otro rol o de cuenta inactiva, sin tocar datos', async (t) => {
  const { pedir, usuario, admin, cuentas, almacen } = await montar(t);
  const tokenU = await usuario();
  const tokenA = await admin();
  const antes = JSON.stringify(almacen.filas);
  const usuarioRutas = [['GET', '/api/notificaciones'], ['POST', '/api/notificaciones/lectura'], ['POST', '/api/notificaciones/6/lectura'], ['DELETE', '/api/notificaciones/6']];
  const adminRutas = [['GET', '/api/admin/notificaciones'], ['POST', '/api/admin/notificaciones/lectura'], ['POST', '/api/admin/notificaciones/9/lectura']];
  for (const token of [undefined, 'a'.repeat(40), tokenA]) for (const [metodo, ruta] of usuarioRutas) assert.deepEqual(resumen(await pedir(metodo, ruta, { token })), error(401, 'sesion_no_valida'), `${metodo} ${ruta}`);
  for (const token of [undefined, 'a'.repeat(40), tokenU]) for (const [metodo, ruta] of adminRutas) assert.deepEqual(resumen(await pedir(metodo, ruta, { token })), error(401, 'sesion_no_valida'), `${metodo} ${ruta}`);
  cuentas.find((c) => c.id_usuario === '7').estado = 'inactivo';
  assert.deepEqual(resumen(await pedir('GET', '/api/notificaciones', { token: tokenU })), error(401, 'sesion_no_valida'));
  cuentas.find((c) => c.id_usuario === '1').estado = 'inactivo';
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/notificaciones', { token: tokenA })), error(401, 'sesion_no_valida'));
  assert.deepEqual([JSON.stringify(almacen.filas), almacen.contadores.lecturas, almacen.contadores.escrituras], [antes, 0, 0]);
});

test('lista del titular: solo sus avisos, fecha descendente con desempate por id, datos mínimos, contador no_leidas y sin caché', async (t) => {
  const { pedir, usuario } = await montar(t);
  const r = await pedir('GET', '/api/notificaciones', { token: await usuario() });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cabeceras.get('x-content-type-options')], [200, 'no-store', 'nosniff']);
  assert.deepEqual(ids(r), ['6', '4', '3', '2', '1', '5']);
  assert.deepEqual([r.cuerpo.paginacion, r.cuerpo.no_leidas], [{ pagina: 1, limite: 20, total: 6 }, 4]);
  assert.deepEqual(Object.keys(r.cuerpo.datos[0]).sort(), ['fecha', 'id_notificacion', 'leida', 'mensaje', 'tipo', 'titulo']);
  assert.deepEqual(r.cuerpo.datos[0], { id_notificacion: '6', titulo: 'Titulo 6', mensaje: 'Mensaje 6', tipo: 'pedido_nuevo', leida: false, fecha: '2027-01-16T09:00:00.000Z' });
  assert.equal(r.cuerpo.datos.at(-1).tipo, null);
  const texto = JSON.stringify(r.cuerpo);
  for (const prohibido of ['otro titular', 'PED-AJENO', 'PED-0001', 'id_usuario', 'updated_at']) assert.equal(texto.includes(prohibido), false, prohibido);
});

test('paginación y filtros: límite de 1 a 50, página, leida=true o false, contador independiente del filtro y listas vacías sin error', async (t) => {
  const { pedir, usuario } = await montar(t);
  const token = await usuario();
  const p1 = await pedir('GET', '/api/notificaciones?limite=2&pagina=1', { token });
  const p2 = await pedir('GET', '/api/notificaciones?limite=2&pagina=2', { token });
  const p4 = await pedir('GET', '/api/notificaciones?limite=2&pagina=4', { token });
  assert.deepEqual([ids(p1), ids(p2), ids(p4), p2.cuerpo.paginacion], [['6', '4'], ['3', '2'], [], { pagina: 2, limite: 2, total: 6 }]);
  const sinLeer = await pedir('GET', '/api/notificaciones?leida=false', { token });
  const leidas = await pedir('GET', '/api/notificaciones?leida=true', { token });
  assert.deepEqual([ids(sinLeer), sinLeer.cuerpo.paginacion.total, sinLeer.cuerpo.no_leidas, ids(leidas), leidas.cuerpo.paginacion.total, leidas.cuerpo.no_leidas], [['6', '4', '3', '1'], 4, 4, ['2', '5'], 2, 4]);
  const combinado = await pedir('GET', '/api/notificaciones?leida=false&limite=3&pagina=2', { token });
  assert.deepEqual(ids(combinado), ['1']);
  const maximo = await pedir('GET', `/api/notificaciones?limite=${LIMITE_MAXIMO_NOTIFICACIONES}`, { token });
  assert.deepEqual([maximo.estado, maximo.cuerpo.paginacion.limite], [200, 50]);
  const vacio = await pedir('GET', '/api/notificaciones', { token: await usuario('9') });
  assert.deepEqual([vacio.estado, vacio.cuerpo], [200, { datos: [], paginacion: { pagina: 1, limite: 20, total: 0 }, no_leidas: 0 }]);
});

test('parámetros inválidos, repetidos o ajenos dan 400 entrada_invalida sin consultar', async (t) => {
  const { pedir, usuario, almacen } = await montar(t);
  const token = await usuario();
  for (const consulta of ['limite=51', 'limite=0', 'limite=-1', 'limite=1.5', 'limite=abc', 'pagina=0', 'pagina=x', 'pagina=1000000', 'leida=1', 'leida=TRUE', 'leida=', 'leida=si', 'pagina=1&pagina=2', 'leida=true&leida=false', 'id_usuario=8', 'orden=asc', 'q=x']) assert.deepEqual(resumen(await pedir('GET', `/api/notificaciones?${consulta}`, { token })), error(400, 'entrada_invalida'), consulta);
  assert.equal(almacen.contadores.lecturas, 0);
});

test('marcar una notificación propia como leída: 200 con la notificación, repetir es 200 idempotente sin nueva escritura y el contador baja una sola vez', async (t) => {
  const { pedir, usuario, almacen } = await montar(t);
  const token = await usuario();
  const r = await pedir('POST', '/api/notificaciones/3/lectura', { token });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo.idempotente, r.cuerpo.notificacion], [200, 'no-store', false, { id_notificacion: '3', titulo: 'Titulo 3', mensaje: 'Mensaje 3', tipo: 'pedido_nuevo', leida: true, fecha: '2027-01-15T12:00:00.000Z' }]);
  assert.equal(almacen.contadores.escrituras, 1);
  for (const id of ['3', '2']) {
    const repetida = await pedir('POST', `/api/notificaciones/${id}/lectura`, { token });
    assert.deepEqual([repetida.estado, repetida.cuerpo.idempotente, repetida.cuerpo.notificacion.leida], [200, true, true], id);
  }
  assert.equal(almacen.contadores.escrituras, 1);
  assert.equal((await pedir('GET', '/api/notificaciones', { token })).cuerpo.no_leidas, 3);
  assert.equal(almacen.filas.find((f) => f.id_notificacion === '2').updated_at, null);
});

test('titularidad: una notificación ajena, de otro rol o inexistente responde 404 sin modificarla; un identificador mal formado 400', async (t) => {
  const { pedir, usuario, admin, almacen } = await montar(t);
  const token = await usuario();
  const antes = JSON.stringify(almacen.filas);
  for (const id of ['7', '8', '9', '11', '999']) assert.deepEqual(resumen(await pedir('POST', `/api/notificaciones/${id}/lectura`, { token })), error(404, 'no_encontrado'), id);
  const tokenA = await admin();
  for (const id of ['1', '6', '7', '11']) assert.deepEqual(resumen(await pedir('POST', `/api/admin/notificaciones/${id}/lectura`, { token: tokenA })), error(404, 'no_encontrado'), `admin ${id}`);
  for (const id of ['abc', '0', '01', '-1', '1.5', '12345678901234567890']) {
    assert.deepEqual(resumen(await pedir('POST', `/api/notificaciones/${id}/lectura`, { token })), error(400, 'entrada_invalida'), id);
    assert.deepEqual(resumen(await pedir('POST', `/api/admin/notificaciones/${id}/lectura`, { token: tokenA })), error(400, 'entrada_invalida'), id);
  }
  assert.deepEqual([JSON.stringify(almacen.filas), almacen.contadores.escrituras], [antes, 0]);
});

test('marcar todas como leídas: solo las propias, responde la cantidad actualizada y repetir devuelve 0 sin escribir', async (t) => {
  const { pedir, usuario, almacen } = await montar(t);
  const token = await usuario();
  const r = await pedir('POST', '/api/notificaciones/lectura', { token });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo], [200, 'no-store', { actualizadas: 4 }]);
  assert.deepEqual(almacen.filas.filter((f) => !f.leida).map((f) => f.id_notificacion), ['7', '8', '9', '11']);
  const otra = await pedir('POST', '/api/notificaciones/lectura', { token });
  assert.deepEqual([otra.estado, otra.cuerpo, almacen.contadores.escrituras], [200, { actualizadas: 0 }, 1]);
  assert.equal((await pedir('GET', '/api/notificaciones', { token })).cuerpo.no_leidas, 0);
  const sin = await pedir('POST', '/api/notificaciones/lectura', { token: await usuario('9') });
  assert.deepEqual([sin.estado, sin.cuerpo], [200, { actualizadas: 0 }]);
});

test('Administrador: bandeja propia sin permiso adicional, separada de la de otros administradores y de los titulares, con las mismas operaciones', async (t) => {
  const { pedir, admin, almacen } = await montar(t);
  const token = await admin('1');
  const r = await pedir('GET', '/api/admin/notificaciones', { token });
  assert.deepEqual([r.estado, ids(r), r.cuerpo.no_leidas, r.cabeceras.get('cache-control')], [200, ['9', '10'], 1, 'no-store']);
  assert.equal(JSON.stringify(r.cuerpo).includes('PED-AJENO'), false);
  const otro = await pedir('GET', '/api/admin/notificaciones', { token: await admin('2') });
  assert.deepEqual(ids(otro), ['11']);
  const leida = await pedir('POST', '/api/admin/notificaciones/9/lectura', { token });
  const repetida = await pedir('POST', '/api/admin/notificaciones/9/lectura', { token });
  assert.deepEqual([leida.cuerpo.idempotente, repetida.cuerpo.idempotente, repetida.estado], [false, true, 200]);
  const filtro = await pedir('GET', '/api/admin/notificaciones?leida=false&limite=1', { token });
  assert.deepEqual([ids(filtro), filtro.cuerpo.no_leidas], [[], 0]);
  const todas = await pedir('POST', '/api/admin/notificaciones/lectura', { token: await admin('2') });
  assert.deepEqual(todas.cuerpo, { actualizadas: 1 });
  assert.deepEqual(almacen.filas.filter((f) => !f.leida && ['7', '8'].includes(f.id_usuario)).length, 6);
});

test('eliminar una notificación propia: 200 {eliminada:true} con no-store, la quita de la lista y el contador de no leídas refleja la eliminación', async (t) => {
  const { pedir, usuario, almacen } = await montar(t);
  const token = await usuario();
  const antes = await pedir('GET', '/api/notificaciones', { token });
  assert.deepEqual([antes.cuerpo.paginacion.total, antes.cuerpo.no_leidas], [6, 4]);
  const r = await pedir('DELETE', '/api/notificaciones/3', { token });
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control'), r.cabeceras.get('x-content-type-options')], [200, { eliminada: true }, 'no-store', 'nosniff']);
  assert.equal(almacen.contadores.eliminaciones, 1);
  const despues = await pedir('GET', '/api/notificaciones', { token });
  assert.deepEqual([ids(despues), despues.cuerpo.paginacion.total, despues.cuerpo.no_leidas], [['6', '4', '2', '1', '5'], 5, 3]);
  const leida = await pedir('DELETE', '/api/notificaciones/2', { token });
  assert.equal(leida.estado, 200);
  const sinLeer = await pedir('GET', '/api/notificaciones', { token });
  assert.deepEqual([sinLeer.cuerpo.paginacion.total, sinLeer.cuerpo.no_leidas], [4, 3]);
});

test('eliminar es idempotente: repetir el DELETE responde 404 no_encontrado sin error de servidor y sin nueva eliminación', async (t) => {
  const { pedir, usuario, almacen } = await montar(t);
  const token = await usuario();
  assert.equal((await pedir('DELETE', '/api/notificaciones/1', { token })).estado, 200);
  const repetida = await pedir('DELETE', '/api/notificaciones/1', { token });
  assert.deepEqual([resumen(repetida), repetida.cabeceras.get('cache-control')], [error(404, 'no_encontrado'), 'no-store']);
  assert.equal(almacen.contadores.eliminaciones, 1);
});

test('eliminar: una notificación ajena, de otro rol o inexistente responde 404 igual y no elimina nada aunque el id exista', async (t) => {
  const { pedir, usuario, almacen } = await montar(t);
  const token = await usuario();
  const antes = JSON.stringify(almacen.filas);
  const respuestas = [];
  for (const id of ['7', '8', '9', '11', '999']) respuestas.push(resumen(await pedir('DELETE', `/api/notificaciones/${id}`, { token })));
  assert.deepEqual(respuestas, Array.from({ length: 5 }, () => error(404, 'no_encontrado')));
  assert.deepEqual([JSON.stringify(almacen.filas), almacen.contadores.eliminaciones], [antes, 0]);
  const otro = await pedir('GET', '/api/notificaciones', { token: await usuario('8') });
  assert.deepEqual([ids(otro), otro.cuerpo.no_leidas], [['8', '7'], 2]);
});

test('eliminar: identificador mal formado 400 entrada_invalida sin tocar datos; titular tomado solo del JWT, nunca del cuerpo ni de la consulta', async (t) => {
  const { pedir, usuario, almacen } = await montar(t);
  const token = await usuario();
  const antes = JSON.stringify(almacen.filas);
  for (const id of ['abc', '0', '01', '-1', '1.5', '12345678901234567890']) assert.deepEqual(resumen(await pedir('DELETE', `/api/notificaciones/${id}`, { token })), error(400, 'entrada_invalida'), id);
  assert.deepEqual([JSON.stringify(almacen.filas), almacen.contadores.eliminaciones], [antes, 0]);
  const forzado = await pedir('DELETE', '/api/notificaciones/7?id_usuario=8', { token, cuerpo: { id_usuario: '8' } });
  assert.deepEqual([resumen(forzado), almacen.contadores.eliminaciones], [error(404, 'no_encontrado'), 0]);
});

test('eliminar: sin sesión 401, con sesión de Administrador 401 y un fallo del repositorio responde 503 sin detalles; un interbloqueo se reintenta', async (t) => {
  const { pedir, usuario, admin, almacen } = await montar(t);
  const antes = JSON.stringify(almacen.filas);
  for (const token of [undefined, 'a'.repeat(40), await admin()]) assert.deepEqual(resumen(await pedir('DELETE', '/api/notificaciones/6', { token })), error(401, 'sesion_no_valida'));
  assert.deepEqual([JSON.stringify(almacen.filas), almacen.contadores.eliminaciones], [antes, 0]);
  const falla = await montar(t, { almacen: crearAlmacen({ fallos: { eliminacion: [new Error('DELETE secreto')] } }) });
  const roto = await falla.pedir('DELETE', '/api/notificaciones/6', { token: await falla.usuario() });
  assert.deepEqual([roto.estado, roto.cuerpo, JSON.stringify(roto.cuerpo).includes('secreto')], [503, { error: 'no_disponible' }, false]);
  const dos = await montar(t, { almacen: crearAlmacen({ fallos: { eliminacion: [new ErrorNotificacionesRepository('interbloqueo'), new ErrorNotificacionesRepository('espera_bloqueo'), null] } }) });
  assert.deepEqual((await dos.pedir('DELETE', '/api/notificaciones/6', { token: await dos.usuario() })).cuerpo, { eliminada: true });
  const tres = await montar(t, { almacen: crearAlmacen({ fallos: { eliminacion: Array.from({ length: 3 }, () => new ErrorNotificacionesRepository('interbloqueo')) } }) });
  assert.deepEqual(resumen(await tres.pedir('DELETE', '/api/notificaciones/6', { token: await tres.usuario() })), error(503, 'no_disponible'));
});

test('eliminar: el servicio rechaza titular inválido, id inválido y conteos inconsistentes del repositorio', async () => {
  const almacen = crearAlmacen();
  const servicio = crearNotificacionesService({ repositorio: almacen.repositorio });
  for (const titular of [undefined, '', '07', 7, null]) await assert.rejects(servicio.eliminar(titular, '1'), { estado: 401, codigo: 'sesion_no_valida' });
  for (const id of [undefined, '', '01', 'x', 3]) await assert.rejects(servicio.eliminar('7', id), { estado: 400, codigo: 'entrada_invalida' });
  assert.equal(almacen.contadores.eliminaciones, 0);
  for (const conteo of [-1, 1.5, Number.NaN]) await assert.rejects(crearNotificacionesService({ repositorio: { ...almacen.repositorio, eliminarPropia: async () => conteo } }).eliminar('7', '1'), { estado: 503, codigo: 'no_disponible' });
  assert.deepEqual(await servicio.eliminar('7', '1'), { eliminada: true });
});

test('CORS: /api/notificaciones admite GET, POST y DELETE solo desde el origen de la app, sin credenciales; las rutas administrativas no llevan CORS', async (t) => {
  const { pedir } = await montar(t);
  const ok = await pedir('OPTIONS', '/api/notificaciones', { origen: 'https://localhost' });
  assert.deepEqual([ok.estado, ok.cabeceras.get('access-control-allow-origin'), ok.cabeceras.get('access-control-allow-methods'), ok.cabeceras.get('access-control-allow-headers'), ok.cabeceras.get('access-control-allow-credentials')], [204, 'https://localhost', 'GET,POST,DELETE', 'Content-Type, Authorization', null]);
  const otro = await pedir('OPTIONS', '/api/notificaciones/5/lectura', { origen: 'https://otro.example.test' });
  assert.equal(otro.cabeceras.get('access-control-allow-origin'), null);
  const admin = await pedir('GET', '/api/admin/notificaciones', { origen: 'https://localhost' });
  assert.equal(admin.cabeceras.get('access-control-allow-origin'), null);
});

test('un fallo del repositorio responde 503 no_disponible sin detalles y un interbloqueo se reintenta hasta 3 intentos', async (t) => {
  const falla = await montar(t, { almacen: crearAlmacen({ fallos: { lectura: [new Error('SELECT secreto')], escritura: [new Error('UPDATE secreto')] } }) });
  const token = await falla.usuario();
  const lectura = await falla.pedir('GET', '/api/notificaciones', { token });
  assert.deepEqual([lectura.estado, lectura.cuerpo, JSON.stringify(lectura.cuerpo).includes('secreto')], [503, { error: 'no_disponible' }, false]);
  const escritura = await falla.pedir('POST', '/api/notificaciones/lectura', { token });
  assert.deepEqual([escritura.estado, escritura.cuerpo], [503, { error: 'no_disponible' }]);
  const dos = await montar(t, { almacen: crearAlmacen({ fallos: { escritura: [new ErrorNotificacionesRepository('interbloqueo'), new ErrorNotificacionesRepository('espera_bloqueo'), null] } }) });
  assert.deepEqual((await dos.pedir('POST', '/api/notificaciones/lectura', { token: await dos.usuario() })).cuerpo, { actualizadas: 4 });
  const tres = await montar(t, { almacen: crearAlmacen({ fallos: { escritura: Array.from({ length: 3 }, () => new ErrorNotificacionesRepository('interbloqueo')) } }) });
  assert.deepEqual(resumen(await tres.pedir('POST', '/api/notificaciones/lectura', { token: await tres.usuario() })), error(503, 'no_disponible'));
});

test('servicio: dependencias incompletas, reloj defectuoso y titular inválido', async () => {
  assert.throws(() => crearNotificacionesService({}), TypeError);
  assert.throws(() => crearNotificacionesService({ repositorio: {} }), TypeError);
  const almacen = crearAlmacen();
  assert.throws(() => crearNotificacionesService({ repositorio: almacen.repositorio, ahora: 5 }), TypeError);
  for (const ahora of [() => { throw new Error('x'); }, () => 'ayer', () => new Date('x')]) await assert.rejects(crearNotificacionesService({ repositorio: almacen.repositorio, ahora }).marcarTodas('7'), { estado: 503, codigo: 'no_disponible' });
  const servicio = crearNotificacionesService({ repositorio: almacen.repositorio });
  for (const titular of [undefined, '', '07', 7, null]) await assert.rejects(servicio.listar(titular, undefined), { estado: 401, codigo: 'sesion_no_valida' });
  assert.equal((await servicio.listar('7', undefined)).datos.length, 6);
});

test('repositorio: consultas con parámetros enlazados, UPDATE condicionado por id_usuario y leida, límite de 50 y errores clasificados sin SQL', async () => {
  const llamadas = [];
  const sequelize = { query: async (sql, opciones) => { llamadas.push([sql, opciones]); return sql.startsWith('UPDATE') ? 1 : sql.includes('COUNT') ? [{ total: 2 }] : []; } };
  const repo = crearNotificacionesRepository({ sequelize });
  assert.throws(() => crearNotificacionesRepository({}), TypeError);
  const listado = await repo.listar({ idUsuario: '7', leida: false, pagina: 3, limite: 10 });
  assert.deepEqual([listado.total, listado.noLeidas, listado.filas], [2, 2, []]);
  assert.match(llamadas[0][0], /WHERE n\.id_usuario = CAST\(\$idUsuario AS SIGNED\) AND n\.leida = \$leida ORDER BY n\.fecha DESC, n\.id_notificacion DESC LIMIT 10 OFFSET 20$/);
  assert.deepEqual([llamadas[0][1].bind, llamadas[2][1].bind], [{ idUsuario: '7', leida: 0 }, { idUsuario: '7' }]);
  assert.match(llamadas[2][0], /n\.leida = 0$/);
  const fecha = new Date('2027-01-15T20:00:00.000Z');
  assert.equal(await repo.marcarLeida({ idUsuario: '7', idNotificacion: '3', fecha }), 1);
  assert.match(llamadas[3][0], /WHERE id_notificacion = CAST\(\$idNotificacion AS SIGNED\) AND id_usuario = CAST\(\$idUsuario AS SIGNED\) AND leida = 0$/);
  assert.equal(await repo.marcarTodas({ idUsuario: '7', fecha }), 1);
  assert.match(llamadas[4][0], /WHERE id_usuario = CAST\(\$idUsuario AS SIGNED\) AND leida = 0$/);
  for (const [sql] of llamadas) assert.equal(/'7'|'3'|2027/.test(sql), false, sql);
  for (const entrada of [{ idUsuario: '07', pagina: 1, limite: 5 }, { idUsuario: '7', pagina: 0, limite: 5 }, { idUsuario: '7', pagina: 1, limite: 51 }, { idUsuario: '7', pagina: 1, limite: 5, leida: 'false' }]) await assert.rejects(repo.listar(entrada), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.marcarLeida({ idUsuario: '7', idNotificacion: '03', fecha }), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.marcarLeida({ idUsuario: '7', idNotificacion: '3', fecha: 'hoy' }), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.marcarTodas({ idUsuario: '7' }), { codigo: 'entrada_invalida' });
  const borrado = [];
  const eliminador = crearNotificacionesRepository({ sequelize: { query: async (sql, opciones) => { borrado.push([sql, opciones]); return 1; } } });
  assert.equal(await eliminador.eliminarPropia({ idUsuario: '7', idNotificacion: '3' }), 1);
  assert.match(borrado[0][0], /^DELETE FROM notificaciones WHERE id_notificacion = CAST\(\$idNotificacion AS SIGNED\) AND id_usuario = CAST\(\$idUsuario AS SIGNED\)$/);
  assert.deepEqual([borrado[0][1].bind, borrado[0][1].type], [{ idUsuario: '7', idNotificacion: '3' }, 'BULKDELETE']);
  assert.equal(/'7'|'3'/.test(borrado[0][0]), false);
  await assert.rejects(eliminador.eliminarPropia({ idUsuario: '07', idNotificacion: '3' }), { codigo: 'entrada_invalida' });
  await assert.rejects(eliminador.eliminarPropia({ idUsuario: '7', idNotificacion: '03' }), { codigo: 'entrada_invalida' });
  await assert.rejects(eliminador.eliminarPropia(), { codigo: 'entrada_invalida' });
  await assert.rejects(crearNotificacionesRepository({ sequelize: { query: async () => { throw Object.assign(new Error('DELETE secreto'), { original: { errno: 1213 } }); } } }).eliminarPropia({ idUsuario: '7', idNotificacion: '3' }), (e) => e.codigo === 'interbloqueo' && !e.message.includes('secreto'));
  const fila = { id_notificacion: 4, titulo: 'T', mensaje: 'M', tipo: null, leida: 1, fecha };
  const lector = crearNotificacionesRepository({ sequelize: { query: async () => [fila] } });
  assert.deepEqual(await lector.leerPropia({ idUsuario: '7', idNotificacion: '4' }), { id_notificacion: '4', titulo: 'T', mensaje: 'M', tipo: null, leida: true, fecha: fecha.toISOString() });
  await assert.rejects(crearNotificacionesRepository({ sequelize: { query: async () => [{ ...fila, fecha: null }] } }).leerPropia({ idUsuario: '7', idNotificacion: '4' }), { codigo: 'consulta_fallida' });
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo'], [1062, 'escritura_fallida']]) {
    const roto = crearNotificacionesRepository({ sequelize: { query: async () => { throw Object.assign(new Error('UPDATE secreto'), { original: { errno } }); } } });
    await assert.rejects(roto.marcarTodas({ idUsuario: '7', fecha }), (e) => e.codigo === codigo && !e.message.includes('secreto'));
  }
});
