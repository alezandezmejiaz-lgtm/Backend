import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { crearSoporteRepository } from '../src/repositories/soporteRepository.js';
import { ErrorAdministracion } from '../src/services/administracionService.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { PERMISOS_SOPORTE, crearSoporteService } from '../src/services/soporteService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { crearAlmacenSoporte } from './dobles/soporteDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const COMPLETOS = [...PERMISOS_CARGA, PERMISOS_SOPORTE.consultar, PERMISOS_SOPORTE.atender, PERMISOS_SOPORTE.datosCliente, PERMISOS_SOPORTE.asignar];
const INICIO = '2027-01-15T20:00:00.000Z';
const A = '/api/admin/soporte/solicitudes';
const ASIGNABLES = '/api/admin/soporte/asignables';
const fechaIso = '2027-01-15T19:00:00.000Z';
const solicitud = (id, estado = 'pendiente', asignado = null, usuario = '7') => ({ id_solicitud: String(id), id_usuario: usuario, id_pedido: null, asunto: `Asunto secreto ${id}`, descripcion: `Descripción secreta ${id}`, estado, id_asignado: asignado, created_at: fechaIso, updated_at: fechaIso });
const USUARIOS = [
  { id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno' },
  { id_usuario: '2', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Dos' },
  { id_usuario: '3', rol: 'Administrador', estado: 'inactivo', nombre_completo: 'Admin Inactivo' },
  { id_usuario: '4', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Sin Atender', atender: false },
  { id_usuario: '7', rol: 'Usuario', estado: 'activo', nombre_completo: 'Ana Ficticia' },
  { id_usuario: '8', rol: 'Usuario', estado: 'activo', nombre_completo: 'Beto Ficticio' }
];

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));
const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];

async function montar(t, { permisos = COMPLETOS, conSoporte = true, fallos = {}, solicitudes = [solicitud(1), solicitud(2, 'resuelta', '1'), solicitud(3, 'en_atencion', '2')], usuarios = USUARIOS } = {}) {
  const h = await hashes();
  const base = { telefono: null, fecha_nacimiento: '1990-01-01', created_at: new Date('2026-01-01T00:00:00.000Z'), updated_at: new Date('2026-01-01T00:00:00.000Z') };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin1@example.test', password_hash: h.admin },
    { ...base, id_usuario: '2', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Dos', correo: 'admin2@example.test', password_hash: h.admin },
    { ...base, id_usuario: '7', rol: 'Usuario', estado: 'activo', nombre_completo: 'Ana Ficticia', correo: 'titular7@example.test', password_hash: h.usuario }
  ];
  const almacen = crearAlmacenSoporte({ fallos, solicitudes, usuarios });
  const pushes = [];
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '99' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => permisos },
    altas: { crearAuditoria: async (datos, t2) => { if (datos?.entidad === 'solicitudes_soporte') await almacen.crearAuditoria(datos, t2); }, existeSesionCerrada: sinCierresDoble },
    listados: {},
    ...(conSoporte ? { soporte: almacen.repositorio } : {})
  };
  let reloj = new Date(INICIO);
  const ahora = () => { reloj = new Date(reloj.getTime() + 1000); return reloj; };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION, soporte: { ahora, esperar: async () => {} } });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (metodo, ruta, { token, cuerpo, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method: metodo, headers: { ...(cuerpo !== undefined || crudo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciar = async (ruta, correo, contrasena) => (await pedir('POST', ruta, { cuerpo: { correo, contrasena } })).cuerpo.token;
  return { pedir, almacen, pushes, usuario: () => iniciar('/api/usuarios/sesion', 'titular7@example.test', CLAVE_USUARIO), admin: (id = '1') => iniciar('/api/admin/sesion', `admin${id}@example.test`, CLAVE_ADMIN) };
}

const asignar = (m, token, id, cuerpo) => m.pedir('POST', `${A}/${id}/asignacion`, { token, cuerpo });
const bd = (m) => m.almacen.estado();
const fila = (m, id) => bd(m).solicitudes.find((s) => s.id_solicitud === String(id));

test('sin repositorios.soporte las rutas de asignación no existen', async (t) => {
  const m = await montar(t, { conSoporte: false });
  const token = await m.admin();
  assert.equal((await asignar(m, token, 1, { id_asignado: '2' })).estado, 404);
  assert.equal((await m.pedir('GET', ASIGNABLES, { token })).estado, 404);
});

test('401 sin sesión, con token inválido o de Usuario en las dos rutas, sin tocar datos', async (t) => {
  const m = await montar(t);
  const usuario = await m.usuario();
  for (const token of [undefined, 'a'.repeat(40), usuario]) {
    assert.deepEqual(resumen(await asignar(m, token, 1, { id_asignado: '2' })), error(401, 'sesion_no_valida'));
    assert.deepEqual(resumen(await m.pedir('GET', ASIGNABLES, { token })), error(401, 'sesion_no_valida'));
  }
  assert.deepEqual(resumen(await m.pedir('POST', `${A}/1/asignacion`, { crudo: '{no-json' })), error(401, 'sesion_no_valida'));
  assert.deepEqual([m.almacen.llamadas.length, fila(m, 1).id_asignado], [0, null]);
});

test('403 sin soporte.asignar en las dos rutas, aunque tenga atender o consultar; 400 antes del 403 y sin consultar datos', async (t) => {
  const m = await montar(t, { permisos: [...PERMISOS_CARGA, PERMISOS_SOPORTE.consultar, PERMISOS_SOPORTE.atender, PERMISOS_SOPORTE.datosCliente] });
  const token = await m.admin();
  assert.deepEqual(resumen(await asignar(m, token, 1, { id_asignado: '2' })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await m.pedir('GET', ASIGNABLES, { token })), error(403, 'sin_permiso'));
  for (const [id, cuerpo] of [['abc', { id_asignado: '2' }], ['1', {}], ['1', { id_asignado: 2 }]]) assert.deepEqual(resumen(await asignar(m, token, id, cuerpo)), error(400, 'entrada_invalida'));
  assert.deepEqual([m.almacen.llamadas.length, fila(m, 1).id_asignado, bd(m).auditorias.length], [0, null, 0]);
});

test('asigna: 200, cambia solo id_asignado, notifica al asignado sin el texto de la solicitud, audita solo ids y avisa por push después del commit', async (t) => {
  const m = await montar(t);
  const token = await m.admin('1');
  const r = await asignar(m, token, 1, { id_asignado: '2' });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo], [200, 'no-store', { solicitud: { id_solicitud: '1', id_asignado: '2' }, idempotente: false }]);
  assert.deepEqual([fila(m, 1).id_asignado, fila(m, 1).estado], ['2', 'pendiente']);
  assert.equal(fila(m, 1).updated_at > fechaIso, true);
  assert.deepEqual(bd(m).notificaciones.map((n) => [n.id_usuario, n.tipo, n.titulo, n.mensaje]), [['2', 'soporte_asignada', 'Solicitud de soporte asignada', 'Se te asignó la solicitud de soporte 1']]);
  assert.deepEqual(bd(m).auditorias.map((a) => [a.accion, a.entidad, a.id_usuario, a.id_registro, a.detalle]), [['asignar_solicitud', 'solicitudes_soporte', '1', '1', { id_asignado_anterior: null, id_asignado_nuevo: '2', estado: 'pendiente' }]]);
  const texto = JSON.stringify([bd(m).auditorias, bd(m).notificaciones, r.cuerpo]);
  for (const prohibido of ['secreto', 'Ana', 'Admin Dos', 'titular7', '@example']) assert.equal(texto.includes(prohibido), false, prohibido);
});

test('es idempotente: repetir la asignación a la misma persona responde 200 sin escribir, notificar ni auditar; reasignar registra al anterior', async (t) => {
  const m = await montar(t);
  const token = await m.admin('1');
  await asignar(m, token, 1, { id_asignado: '2' });
  const antes = [bd(m).notificaciones.length, bd(m).auditorias.length, m.almacen.llamadas.filter((n) => n === 'asignarSolicitud').length, fila(m, 1).updated_at];
  const repetida = await asignar(m, token, 1, { id_asignado: '2' });
  assert.deepEqual(resumen(repetida), [200, { solicitud: { id_solicitud: '1', id_asignado: '2' }, idempotente: true }]);
  assert.deepEqual([bd(m).notificaciones.length, bd(m).auditorias.length, m.almacen.llamadas.filter((n) => n === 'asignarSolicitud').length, fila(m, 1).updated_at], antes);
  const reasigna = await asignar(m, token, 1, { id_asignado: '1' });
  assert.deepEqual([reasigna.estado, reasigna.cuerpo.idempotente, fila(m, 1).id_asignado], [200, false, '1']);
  assert.deepEqual(bd(m).auditorias.at(-1).detalle, { id_asignado_anterior: '2', id_asignado_nuevo: '1', estado: 'pendiente' });
  const enAtencion = await asignar(m, token, 3, { id_asignado: '1' });
  assert.deepEqual([enAtencion.estado, fila(m, 3).estado, fila(m, 3).id_asignado], [200, 'en_atencion', '1']);
});

test('422 asignado_no_autorizado si el destino no es un Administrador activo con soporte.atender, sin escribir, notificar ni auditar', async (t) => {
  const m = await montar(t);
  const token = await m.admin('1');
  for (const destino of ['3', '4', '7', '8', '99']) assert.deepEqual(resumen(await asignar(m, token, 1, { id_asignado: destino })), error(422, 'asignado_no_autorizado'), destino);
  assert.deepEqual([fila(m, 1).id_asignado, bd(m).notificaciones.length, bd(m).auditorias.length, m.almacen.llamadas.includes('asignarSolicitud')], [null, 0, 0, false]);
});

test('409 solicitud_resuelta: una solicitud resuelta no se reasigna, aunque el destino sea el actual o no esté autorizado', async (t) => {
  const m = await montar(t);
  const token = await m.admin('1');
  for (const destino of ['2', '1', '3']) assert.deepEqual(resumen(await asignar(m, token, 2, { id_asignado: destino })), error(409, 'solicitud_resuelta'), destino);
  assert.deepEqual([fila(m, 2).id_asignado, bd(m).notificaciones.length, bd(m).auditorias.length], ['1', 0, 0]);
});

test('404 si la solicitud no existe y 400 ante identificadores y cuerpos inválidos, sin escribir', async (t) => {
  const m = await montar(t);
  const token = await m.admin('1');
  assert.deepEqual(resumen(await asignar(m, token, 999, { id_asignado: '2' })), error(404, 'no_encontrado'));
  for (const id of ['abc', '0', '01', '-1', '1.5']) assert.deepEqual(resumen(await asignar(m, token, id, { id_asignado: '2' })), error(400, 'entrada_invalida'), id);
  for (const cuerpo of [{}, [], null, 'x', { id_asignado: 2 }, { id_asignado: null }, { id_asignado: '' }, { id_asignado: '02' }, { id_asignado: 'abc' }, { id_asignado: '2', extra: 1 }, { id_asignado: ['2'] }, { asignado: '2' }]) assert.deepEqual(resumen(await asignar(m, token, 1, cuerpo)), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await m.pedir('POST', `${A}/1/asignacion`, { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.deepEqual([fila(m, 1).id_asignado, bd(m).auditorias.length, bd(m).notificaciones.length], [null, 0, 0]);
});

test('concurrencia: dos asignaciones simultáneas se serializan con el bloqueo de la solicitud y la auditoría encadena al anterior', async (t) => {
  const m = await montar(t);
  const token = await m.admin('1');
  const respuestas = await Promise.all([asignar(m, token, 1, { id_asignado: '1' }), asignar(m, token, 1, { id_asignado: '2' })]);
  assert.deepEqual(respuestas.map((r) => r.estado), [200, 200]);
  assert.equal(['1', '2'].includes(fila(m, 1).id_asignado), true);
  const [primera, segunda] = bd(m).auditorias.map((a) => a.detalle);
  assert.deepEqual([primera.id_asignado_anterior, segunda.id_asignado_anterior, segunda.id_asignado_anterior === primera.id_asignado_nuevo, segunda.id_asignado_nuevo === fila(m, 1).id_asignado], [null, primera.id_asignado_nuevo, true, true]);
  assert.equal(bd(m).notificaciones.length, 2);
  const mismos = await montar(t);
  const tokenM = await mismos.admin('1');
  const iguales = await Promise.all([asignar(mismos, tokenM, 1, { id_asignado: '2' }), asignar(mismos, tokenM, 1, { id_asignado: '2' })]);
  assert.deepEqual(iguales.map((r) => r.cuerpo.idempotente).sort(), [false, true]);
  assert.deepEqual([bd(mismos).auditorias.length, bd(mismos).notificaciones.length], [1, 1]);
});

test('reintentos 1213 y 1205 hasta 3 intentos, y rollback total ante fallos de escritura, notificación o auditoría', async (t) => {
  const bloqueo = Object.assign(new Error('x'), { original: { errno: 1213 } });
  const espera = Object.assign(new Error('x'), { original: { errno: 1205 } });
  const reintento = await montar(t, { fallos: { bloquearSolicitud: [bloqueo, espera] } });
  assert.equal((await asignar(reintento, await reintento.admin(), 1, { id_asignado: '2' })).estado, 200);
  assert.equal(fila(reintento, 1).id_asignado, '2');
  const agota = await montar(t, { fallos: { bloquearSolicitud: [bloqueo, espera, bloqueo] } });
  assert.deepEqual(resumen(await asignar(agota, await agota.admin(), 1, { id_asignado: '2' })), error(503, 'conflicto_concurrencia'));
  assert.deepEqual([fila(agota, 1).id_asignado, bd(agota).auditorias.length], [null, 0]);
  for (const operacion of ['asignarSolicitud', 'crearNotificaciones', 'crearAuditoria', 'leerAsignable']) {
    const roto = await montar(t, { fallos: { [operacion]: [new Error('INSERT secreto')] } });
    const r = await asignar(roto, await roto.admin(), 1, { id_asignado: '2' });
    assert.deepEqual([r.estado, JSON.stringify(r.cuerpo).includes('secreto'), fila(roto, 1).id_asignado, bd(roto).notificaciones.length, bd(roto).auditorias.length], [503, false, null, 0, 0], operacion);
  }
});

test('push posterior al commit: soporte_asignada al asignado solo tras confirmar; no se envía en repeticiones idempotentes, destinos no autorizados ni rollback', async () => {
  const avisos = [];
  const almacen = crearAlmacenSoporte({ solicitudes: [solicitud(1)], usuarios: USUARIOS, fallos: { crearAuditoria: [null, new Error('x')] } });
  const servicio = crearSoporteService({ repositorio: almacen.repositorio, autorizarPermisos: async () => {}, enTransaccion: almacen.enTransaccion, crearAuditoria: almacen.crearAuditoria, notificarPush: async (datos) => { avisos.push({ ...datos, confirmadas: almacen.estado().auditorias.length }); }, ahora: () => new Date(INICIO), esperar: async () => {} });
  await servicio.asignar({ id_usuario: '1' }, '1', { id_asignado: '2' });
  await servicio.asignar({ id_usuario: '1' }, '1', { id_asignado: '2' });
  await assert.rejects(servicio.asignar({ id_usuario: '1' }, '1', { id_asignado: '3' }), { estado: 422 });
  await assert.rejects(servicio.asignar({ id_usuario: '1' }, '1', { id_asignado: '1' }), { estado: 503 });
  await new Promise((resolver) => { setTimeout(resolver, 10); });
  assert.deepEqual(avisos, [{ tipo: 'soporte_asignada', destinatarios: ['2'], confirmadas: 1 }]);
  assert.equal(JSON.stringify(avisos).includes('secreto'), false);
});

test('servicio: una escritura que no cambia ninguna fila da 409 estado_cambiado y un puerto de push que falla no afecta', async () => {
  const almacen = crearAlmacenSoporte({ solicitudes: [solicitud(1)], usuarios: USUARIOS });
  const reloj = () => new Date(INICIO);
  const permiso = async () => {};
  const sinFilas = crearSoporteService({ repositorio: { ...almacen.repositorio, asignarSolicitud: async (datos, t) => { await almacen.repositorio.asignarSolicitud(datos, t); return 0; } }, autorizarPermisos: permiso, enTransaccion: almacen.enTransaccion, crearAuditoria: almacen.crearAuditoria, ahora: reloj, esperar: async () => {} });
  await assert.rejects(sinFilas.asignar({ id_usuario: '1' }, '1', { id_asignado: '2' }), { estado: 409, codigo: 'estado_cambiado' });
  assert.deepEqual([almacen.estado().auditorias.length, almacen.estado().notificaciones.length], [0, 0]);
  const conPushRoto = crearSoporteService({ repositorio: almacen.repositorio, autorizarPermisos: permiso, enTransaccion: almacen.enTransaccion, crearAuditoria: almacen.crearAuditoria, notificarPush: async () => { throw new Error('push caído'); }, ahora: reloj, esperar: async () => {} });
  assert.equal((await conPushRoto.asignar({ id_usuario: '1' }, '1', { id_asignado: '2' })).idempotente, false);
  await assert.rejects(conPushRoto.asignar({ id_usuario: 'x' }, '1', { id_asignado: '2' }), { estado: 401 });
  await assert.rejects(conPushRoto.listarAsignables({ id_usuario: 'x' }), { estado: 401 });
  assert.equal(PERMISOS_SOPORTE.asignar, 'soporte.asignar');
  assert.throws(() => crearSoporteService({ repositorio: { ...almacen.repositorio, asignarSolicitud: undefined }, autorizarPermisos: permiso, enTransaccion: almacen.enTransaccion, crearAuditoria: almacen.crearAuditoria }), TypeError);
});

test('GET asignables: solo Administradores activos con soporte.atender, con id y nombre y nada más, ordenados por nombre', async (t) => {
  const m = await montar(t);
  const r = await m.pedir('GET', ASIGNABLES, { token: await m.admin('1') });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(r.cuerpo, { datos: [{ id_usuario: '1', nombre_completo: 'Admin Uno' }, { id_usuario: '2', nombre_completo: 'Admin Dos' }].sort((a, b) => (a.nombre_completo < b.nombre_completo ? -1 : 1)) });
  assert.equal(r.cuerpo.datos.every((d) => Object.keys(d).sort().join() === 'id_usuario,nombre_completo'), true);
  assert.equal(/correo|telefono|password|rol|estado|@example/.test(JSON.stringify(r.cuerpo)), false);
  assert.equal((await m.pedir('GET', `${ASIGNABLES}?x=1`, { token: await m.admin('1') })).estado, 200);
  const fallo = await montar(t, { fallos: { listarAsignables: [new Error('SELECT secreto')] } });
  const e = await fallo.pedir('GET', ASIGNABLES, { token: await fallo.admin('1') });
  assert.deepEqual([e.estado, JSON.stringify(e.cuerpo).includes('secreto')], [503, false]);
});

test('el listado y el detalle de administración muestran el asignado con su nombre solo con soporte.consultar; el cliente sigue exigiendo soporte.datos_cliente', async (t) => {
  const m = await montar(t, { permisos: [...PERMISOS_CARGA, PERMISOS_SOPORTE.consultar] });
  const token = await m.admin('1');
  const lista = await m.pedir('GET', A, { token });
  assert.deepEqual(lista.cuerpo.datos.map((d) => [d.id_solicitud, d.asignado]).sort(), [['1', null], ['2', { id_usuario: '1', nombre_completo: 'Admin Uno' }], ['3', { id_usuario: '2', nombre_completo: 'Admin Dos' }]]);
  assert.equal(lista.cuerpo.datos.some((d) => Object.hasOwn(d, 'cliente')), false);
  assert.equal(/Ana|Beto/.test(JSON.stringify(lista.cuerpo)), false);
  const detalle = await m.pedir('GET', `${A}/3`, { token });
  assert.deepEqual([detalle.cuerpo.solicitud.asignado, detalle.cuerpo.solicitud.asignada_a_mi, Object.hasOwn(detalle.cuerpo.solicitud, 'cliente')], [{ id_usuario: '2', nombre_completo: 'Admin Dos' }, false, false]);
  assert.equal((await m.pedir('GET', `${A}/1`, { token })).cuerpo.solicitud.asignado, null);
  const filtrada = await m.pedir('GET', `${A}?asignada=mi`, { token });
  assert.deepEqual(filtrada.cuerpo.datos.map((d) => d.id_solicitud), ['2']);
});

function sequelizeFalso(respuestas = []) {
  const llamadas = [];
  return { llamadas, query: async (sql, opciones) => { llamadas.push([sql, opciones]); const siguiente = respuestas.shift(); if (siguiente instanceof Error) throw siguiente; return siguiente ?? []; } };
}

test('repositorio: asignarSolicitud solo actualiza si la fila cambia (sin falso negativo de filas cambiadas), leerAsignable y listarAsignables usan parámetros enlazados y no leen datos personales', async () => {
  const t = { id: 1 };
  const fecha = new Date('2027-01-15T20:00:00.400Z');
  const falso = sequelizeFalso([1, 0, [{ id_usuario: 2 }], [], [{ id_usuario: 1, nombre_completo: 'Admin Uno' }, { id_usuario: 2, nombre_completo: 'Admin Dos' }]]);
  const repo = crearSoporteRepository({ sequelize: falso });
  assert.equal(await repo.asignarSolicitud({ idSolicitud: '5', idAsignado: '2', estado: 'en_atencion', fecha }, t), 1);
  assert.match(falso.llamadas[0][0], /^UPDATE solicitudes_soporte SET id_asignado = CAST\(\$idAsignado AS SIGNED\), updated_at = \$fecha WHERE id_solicitud = CAST\(\$idSolicitud AS SIGNED\) AND estado = \$estado AND NOT \(id_asignado <=> CAST\(\$idAsignado AS SIGNED\)\)$/);
  assert.deepEqual([falso.llamadas[0][1].bind, falso.llamadas[0][1].type, falso.llamadas[0][1].transaction === t], [{ idSolicitud: '5', idAsignado: '2', estado: 'en_atencion', fecha }, 'BULKUPDATE', true]);
  assert.equal(await repo.asignarSolicitud({ idSolicitud: '5', idAsignado: '2', estado: 'pendiente', fecha }, t), 0);
  assert.equal(falso.llamadas.length, 2);
  assert.equal(await repo.leerAsignable('2', t), true);
  assert.match(falso.llamadas[2][0], /^SELECT u\.id_usuario FROM usuarios u JOIN roles r ON r\.id_rol = u\.id_rol WHERE u\.estado = 'activo' AND r\.nombre = 'Administrador' AND EXISTS \(SELECT 1 FROM rol_permisos rp JOIN permisos p ON p\.id_permiso = rp\.id_permiso WHERE rp\.id_rol = u\.id_rol AND p\.codigo = 'soporte\.atender'\) AND u\.id_usuario = CAST\(\$idUsuario AS SIGNED\)$/);
  assert.deepEqual(falso.llamadas[2][1].bind, { idUsuario: '2' });
  assert.equal(await repo.leerAsignable('3', t), false);
  assert.deepEqual(await repo.listarAsignables(), [{ id_usuario: '1', nombre_completo: 'Admin Uno' }, { id_usuario: '2', nombre_completo: 'Admin Dos' }]);
  assert.match(falso.llamadas[4][0], /^SELECT u\.id_usuario, u\.nombre_completo FROM usuarios u .* ORDER BY u\.nombre_completo ASC, u\.id_usuario ASC LIMIT 100$/);
  for (const [sql] of falso.llamadas) assert.equal(/correo|telefono|password|fecha_nacimiento|2027|'2'/.test(sql), false, sql);
  await assert.rejects(repo.asignarSolicitud({ idSolicitud: '5', idAsignado: '2', estado: 'pendiente', fecha }), { codigo: 'transaccion_requerida' });
  for (const mala of [{ idSolicitud: '05', idAsignado: '2', estado: 'pendiente', fecha }, { idSolicitud: '5', idAsignado: 'x', estado: 'pendiente', fecha }, { idSolicitud: '5', idAsignado: '2', estado: 'resuelta', fecha }, { idSolicitud: '5', idAsignado: '2', estado: 'otro', fecha }, { idSolicitud: '5', idAsignado: '2', estado: 'pendiente', fecha: 'ayer' }]) await assert.rejects(repo.asignarSolicitud(mala, t), { codigo: 'entrada_invalida' }, JSON.stringify(mala));
  await assert.rejects(repo.leerAsignable('2'), { codigo: 'transaccion_requerida' });
  await assert.rejects(repo.leerAsignable('02', t), { codigo: 'entrada_invalida' });
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo']]) await assert.rejects(crearSoporteRepository({ sequelize: sequelizeFalso([Object.assign(new Error('UPDATE secreto'), { original: { errno } })]) }).asignarSolicitud({ idSolicitud: '5', idAsignado: '2', estado: 'pendiente', fecha }, t), (e) => e.codigo === codigo && !e.message.includes('secreto'));
  await assert.rejects(crearSoporteRepository({ sequelize: sequelizeFalso([new Error('SELECT secreto')]) }).listarAsignables(), (e) => e.codigo === 'consulta_fallida' && !e.message.includes('secreto'));
  const lectura = sequelizeFalso([[{ id_solicitud: 5, id_usuario: 7, id_pedido: null, asunto: 'A', descripcion: 'D', estado: 'en_atencion', id_asignado: 2, created_at: fecha, updated_at: fecha, asignado_nombre: 'Admin Dos' }], [{ id_solicitud: 5, id_pedido: null, asunto: 'A', estado: 'en_atencion', id_asignado: 2, asignado_nombre: null, created_at: fecha, updated_at: fecha }], [{ total: 1 }]]);
  const lecturas = crearSoporteRepository({ sequelize: lectura });
  assert.equal((await lecturas.leerSolicitudAdmin({ idSolicitud: '5' })).asignado_nombre, 'Admin Dos');
  const lista = await lecturas.listarSolicitudesAdmin({ pagina: 1, limite: 20 });
  assert.deepEqual([lista.filas[0].id_asignado, lista.filas[0].asignado_nombre], ['2', null]);
  assert.match(lectura.llamadas[1][0], /a\.nombre_completo AS asignado_nombre FROM solicitudes_soporte s LEFT JOIN usuarios u ON u\.id_usuario = s\.id_usuario LEFT JOIN usuarios a ON a\.id_usuario = s\.id_asignado/);
});

test('el servicio de asignación no usa SQL ni importa el repositorio, y la semilla del permiso no se ejecuta desde el código', async () => {
  const { readFile } = await import('node:fs/promises');
  const fuente = await readFile(new URL('../src/services/soporteService.js', import.meta.url), 'utf8');
  assert.equal(/sequelize|SELECT |UPDATE |INSERT |repositories/i.test(fuente), false);
  const rutas = await readFile(new URL('../src/routes/soporteRoutes.js', import.meta.url), 'utf8');
  assert.equal(/app\.post\('\/api\/admin\/soporte\/solicitudes\/:id\/asignacion'/.test(rutas) && /app\.get\('\/api\/admin\/soporte\/asignables'/.test(rutas), true);
});
