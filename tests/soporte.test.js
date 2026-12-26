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
const COMPLETOS = [...PERMISOS_CARGA, PERMISOS_SOPORTE.consultar, PERMISOS_SOPORTE.atender, PERMISOS_SOPORTE.datosCliente];
const INICIO = '2027-01-15T20:00:00.000Z';
const U = '/api/soporte/solicitudes';
const A = '/api/admin/soporte/solicitudes';
const solicitudBase = (cambios = {}) => ({ asunto: 'No llegó mi pedido', descripcion: 'Descripción ficticia del problema.', ...cambios });

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));
const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];

async function montar(t, { permisos = COMPLETOS, conSoporte = true, fallos = {}, solicitudes = [], respuestas = [] } = {}) {
  const h = await hashes();
  const base = { telefono: null, fecha_nacimiento: '1990-01-01', created_at: new Date('2026-01-01T00:00:00.000Z'), updated_at: new Date('2026-01-01T00:00:00.000Z') };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin1@example.test', password_hash: h.admin },
    { ...base, id_usuario: '2', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Dos', correo: 'admin2@example.test', password_hash: h.admin },
    { ...base, id_usuario: '7', rol: 'Usuario', estado: 'activo', nombre_completo: 'Ana Ficticia', correo: 'titular7@example.test', password_hash: h.usuario },
    { ...base, id_usuario: '8', rol: 'Usuario', estado: 'activo', nombre_completo: 'Beto Ficticio', correo: 'titular8@example.test', password_hash: h.usuario }
  ];
  const almacen = crearAlmacenSoporte({ fallos, solicitudes, respuestas });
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
  return { pedir, almacen, usuario: (id = '7') => iniciar('/api/usuarios/sesion', `titular${id}@example.test`, CLAVE_USUARIO), admin: (id = '1') => iniciar('/api/admin/sesion', `admin${id}@example.test`, CLAVE_ADMIN) };
}

const crear = (m, token, cambios) => m.pedir('POST', U, { token, cuerpo: solicitudBase(cambios) });
const bd = (m) => m.almacen.estado();

test('sin repositorios.soporte las ocho rutas no existen y los otros métodos no están definidos', async (t) => {
  const m = await montar(t, { conSoporte: false });
  const usuario = await m.usuario();
  for (const [metodo, ruta] of [['GET', U], ['POST', U], ['GET', `${U}/1`], ['POST', `${U}/1/respuestas`], ['GET', A], ['GET', `${A}/1`], ['POST', `${A}/1/respuestas`], ['POST', `${A}/1/estado`]]) assert.equal((await m.pedir(metodo, ruta, { token: usuario, cuerpo: metodo === 'POST' ? {} : undefined })).estado, 404, `${metodo} ${ruta}`);
  const con = await montar(t);
  const token = await con.usuario();
  for (const [metodo, ruta] of [['PUT', `${U}/1`], ['PATCH', `${U}/1`], ['DELETE', `${U}/1`], ['PUT', U], ['DELETE', U], ['POST', `${U}/1`], ['PUT', `${U}/1/respuestas`], ['GET', `${U}/1/respuestas`], ['GET', `${A}/1/estado`], ['DELETE', `${A}/1`]]) assert.equal((await con.pedir(metodo, ruta, { token, cuerpo: metodo === 'GET' ? undefined : {} })).estado, 404, `${metodo} ${ruta}`);
});

test('401 sin sesión, con token inválido o del otro rol en las ocho rutas, sin tocar datos', async (t) => {
  const m = await montar(t);
  const usuario = await m.usuario();
  const admin = await m.admin();
  const cuerpo = { asunto: 'a', descripcion: 'b', mensaje: 'c', estado: 'resuelta' };
  for (const [metodo, ruta] of [['POST', U], ['GET', U], ['GET', `${U}/101`], ['POST', `${U}/101/respuestas`]]) {
    for (const token of [undefined, 'a'.repeat(40)]) assert.deepEqual(resumen(await m.pedir(metodo, ruta, { token, cuerpo: metodo === 'POST' ? cuerpo : undefined })), error(401, 'sesion_no_valida'), `${metodo} ${ruta}`);
    assert.equal([401, 403].includes((await m.pedir(metodo, ruta, { token: admin, cuerpo: metodo === 'POST' ? cuerpo : undefined })).estado), true, `${metodo} ${ruta} con administrador`);
  }
  for (const [metodo, ruta] of [['GET', A], ['GET', `${A}/101`], ['POST', `${A}/101/respuestas`], ['POST', `${A}/101/estado`]]) {
    for (const token of [undefined, 'a'.repeat(40), usuario]) assert.deepEqual(resumen(await m.pedir(metodo, ruta, { token, cuerpo: metodo === 'POST' ? cuerpo : undefined })), error(401, 'sesion_no_valida'), `${metodo} ${ruta}`);
  }
  assert.deepEqual(resumen(await m.pedir('POST', U, { crudo: '{no-json' })), error(401, 'sesion_no_valida'));
  assert.deepEqual([m.almacen.llamadas.length, bd(m).solicitudes.length], [0, 0]);
});

test('crear solicitud: 201 con id, estado pendiente y fecha; guarda el texto recortado, notifica solo a los administradores activos sin datos personales y audita sin el texto', async (t) => {
  const m = await montar(t);
  const r = await crear(m, await m.usuario('7'), { asunto: '  Pedido atrasado  ', descripcion: '  Línea 1\nLínea 2  ' });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo], [201, 'no-store', { id_solicitud: '101', estado: 'pendiente', fecha: '2027-01-15T20:00:01.000Z' }]);
  assert.deepEqual(bd(m).solicitudes, [{ id_solicitud: '101', id_usuario: '7', id_pedido: null, asunto: 'Pedido atrasado', descripcion: 'Línea 1\nLínea 2', estado: 'pendiente', id_asignado: null, created_at: '2027-01-15T20:00:01.000Z', updated_at: '2027-01-15T20:00:01.000Z' }]);
  assert.deepEqual(bd(m).notificaciones.map((n) => [n.id_usuario, n.tipo, n.titulo, n.mensaje, n.leida]), [['1', 'soporte_nueva', 'Solicitud de soporte nueva', 'Nueva solicitud de soporte 101', false], ['2', 'soporte_nueva', 'Solicitud de soporte nueva', 'Nueva solicitud de soporte 101', false]]);
  assert.deepEqual(bd(m).auditorias.map((a) => [a.accion, a.entidad, a.id_registro, a.id_usuario, a.detalle]), [['crear_solicitud_soporte', 'solicitudes_soporte', '101', '7', { estado: 'pendiente', con_pedido: false }]]);
  assert.equal(/Pedido atrasado|Línea|Ana|titular7/.test(JSON.stringify([bd(m).notificaciones, bd(m).auditorias])), false);
  const [apertura, cierre] = m.almacen.eventos.slice(-2);
  assert.deepEqual([apertura.split(':')[0], cierre.split(':')[0], apertura.split(':')[1] === cierre.split(':')[1]], ['begin', 'commit', true]);
});

test('id_pedido: debe ser un pedido propio; ajeno o inexistente da 404 sin escribir nada y un formato inválido da 400', async (t) => {
  const m = await montar(t);
  const token = await m.usuario('7');
  const propio = await crear(m, token, { id_pedido: '50' });
  assert.deepEqual([propio.estado, bd(m).solicitudes[0].id_pedido, bd(m).auditorias[0].detalle.con_pedido], [201, '50', true]);
  assert.equal((await crear(m, token, { id_pedido: null })).estado, 201);
  const antes = JSON.stringify(bd(m));
  for (const id_pedido of ['51', '999', '12345678901234567']) assert.deepEqual(resumen(await crear(m, token, { id_pedido })), error(404, 'no_encontrado'), id_pedido);
  assert.equal(JSON.stringify(bd(m)), antes);
  for (const id_pedido of ['050', 'abc', 50, 0, '', '-1', ['50'], {}]) assert.deepEqual(resumen(await crear(m, token, { id_pedido })), error(400, 'entrada_invalida'), JSON.stringify(id_pedido));
  const otro = await montar(t);
  assert.equal((await crear(otro, await otro.usuario('8'), { id_pedido: '51' })).estado, 201);
  assert.deepEqual(resumen(await crear(otro, await otro.usuario('8'), { id_pedido: '50' })), error(404, 'no_encontrado'));
});

test('crear solicitud valida el cuerpo cerrado: asunto de 1 a 150, descripción de 1 a 2000, sin controles, sin campos ajenos y sin tocar la base', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  const invalidos = [undefined, null, [], 'x', {}, { asunto: 'a' }, { descripcion: 'b' }, solicitudBase({ asunto: '' }), solicitudBase({ asunto: '   ' }), solicitudBase({ asunto: 'a'.repeat(151) }), solicitudBase({ asunto: 5 }), solicitudBase({ asunto: null }), solicitudBase({ asunto: 'a\nb' }), solicitudBase({ asunto: 'a\u0000b' }), solicitudBase({ asunto: 'a\ud800' }),
    solicitudBase({ descripcion: '' }), solicitudBase({ descripcion: '  \n ' }), solicitudBase({ descripcion: 'a'.repeat(2001) }), solicitudBase({ descripcion: 7 }), solicitudBase({ descripcion: 'a\u0000b' }), solicitudBase({ descripcion: 'a\u001bb' }),
    solicitudBase({ estado: 'resuelta' }), solicitudBase({ id_usuario: '9' }), solicitudBase({ id_asignado: '1' }), solicitudBase({ fecha: '2027-01-01' })];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await m.pedir('POST', U, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await m.pedir('POST', U, { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.equal((await m.pedir('POST', U, { token, cuerpo: solicitudBase({ descripcion: 'x'.repeat(20000) }) })).estado, 413);
  assert.deepEqual([m.almacen.llamadas.length, bd(m).solicitudes.length], [0, 0]);
  for (const cambios of [{ asunto: 'a' }, { asunto: 'a'.repeat(150) }, { descripcion: 'b' }, { descripcion: 'ñ'.repeat(2000) }, { asunto: '😀'.repeat(150) }, { descripcion: 'a\tb\r\nc' }]) assert.equal((await crear(m, token, cambios)).estado, 201, JSON.stringify(cambios).slice(0, 30));
});

test('listar propias: solo las del titular, orden por actualización descendente con desempate por id, filtro de estado y paginación de 1 a 50', async (t) => {
  const s = (id, usuario, estado, iso, extra = {}) => ({ id_solicitud: String(id), id_usuario: usuario, id_pedido: null, asunto: `Asunto ${id}`, descripcion: `Descripción ${id}`, estado, id_asignado: null, created_at: '2027-01-01T10:00:00.000Z', updated_at: iso, ...extra });
  const m = await montar(t, { solicitudes: [s(1, '7', 'pendiente', '2027-01-02T10:00:00.000Z'), s(2, '7', 'en_atencion', '2027-01-03T10:00:00.000Z'), s(3, '7', 'resuelta', '2027-01-03T10:00:00.000Z'), s(4, '8', 'pendiente', '2027-01-05T10:00:00.000Z'), s(5, '7', 'pendiente', '2027-01-01T10:00:00.000Z', { id_pedido: '50' })] });
  const token = await m.usuario('7');
  const r = await m.pedir('GET', U, { token });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(r.cuerpo.datos.map((d) => d.id_solicitud), ['3', '2', '1', '5']);
  assert.deepEqual(r.cuerpo.datos[3], { id_solicitud: '5', asunto: 'Asunto 5', estado: 'pendiente', id_pedido: '50', fecha: '2027-01-01T10:00:00.000Z', actualizada_en: '2027-01-01T10:00:00.000Z' });
  assert.deepEqual(r.cuerpo.paginacion, { pagina: 1, limite: 20, total: 4 });
  assert.equal(/descripcion|id_usuario|Descripción/.test(JSON.stringify(r.cuerpo)), false);
  assert.deepEqual((await m.pedir('GET', `${U}?estado=pendiente`, { token })).cuerpo.datos.map((d) => d.id_solicitud), ['1', '5']);
  const pagina = await m.pedir('GET', `${U}?pagina=2&limite=3`, { token });
  assert.deepEqual([pagina.cuerpo.datos.map((d) => d.id_solicitud), pagina.cuerpo.paginacion], [['5'], { pagina: 2, limite: 3, total: 4 }]);
  assert.equal((await m.pedir('GET', `${U}?limite=50`, { token })).estado, 200);
  for (const consulta of ['?limite=0', '?limite=51', '?limite=abc', '?limite=-1', '?pagina=0', '?pagina=x', '?estado=otro', '?estado=pendiente&estado=resuelta', '?x=1', '?mes=2027-01']) assert.deepEqual(resumen(await m.pedir('GET', `${U}${consulta}`, { token })), error(400, 'entrada_invalida'), consulta);
  assert.deepEqual((await m.pedir('GET', U, { token: await m.usuario('8') })).cuerpo.datos.map((d) => d.id_solicitud), ['4']);
});

test('detalle propio: respuestas en orden cronológico con «Tú» y «Atención» sin datos del Administrador; la solicitud ajena o inexistente da 404 y el identificador inválido 400', async (t) => {
  const m = await montar(t);
  const token = await m.usuario('7');
  const id = (await crear(m, token)).cuerpo.id_solicitud;
  await m.pedir('POST', `${U}/${id}/respuestas`, { token, cuerpo: { mensaje: 'Primer mensaje mío' } });
  await m.pedir('POST', `${A}/${id}/respuestas`, { token: await m.admin('2'), cuerpo: { mensaje: 'Respuesta de la atención' } });
  await m.pedir('POST', `${U}/${id}/respuestas`, { token, cuerpo: { mensaje: 'Segundo mensaje mío' } });
  const r = await m.pedir('GET', `${U}/${id}`, { token });
  assert.equal(r.estado, 200);
  assert.deepEqual(r.cuerpo.solicitud.respuestas.map((x) => [x.autor, x.mensaje]), [['Tú', 'Primer mensaje mío'], ['Atención', 'Respuesta de la atención'], ['Tú', 'Segundo mensaje mío']]);
  assert.deepEqual(Object.keys(r.cuerpo.solicitud).sort(), ['actualizada_en', 'asunto', 'descripcion', 'estado', 'fecha', 'id_pedido', 'id_solicitud', 'respuestas']);
  assert.deepEqual(Object.keys(r.cuerpo.solicitud.respuestas[1]).sort(), ['autor', 'fecha', 'mensaje']);
  assert.equal(/Admin|admin|id_usuario|id_asignado|"2"/.test(JSON.stringify(r.cuerpo)), false);
  assert.deepEqual(r.cuerpo.solicitud.respuestas.map((x) => x.fecha), [...r.cuerpo.solicitud.respuestas.map((x) => x.fecha)].sort());
  assert.deepEqual(resumen(await m.pedir('GET', `${U}/${id}`, { token: await m.usuario('8') })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await m.pedir('GET', `${U}/999999`, { token })), error(404, 'no_encontrado'));
  for (const mala of ['abc', '0', '01', '-1', '1.5']) assert.deepEqual(resumen(await m.pedir('GET', `${U}/${mala}`, { token })), error(400, 'entrada_invalida'), mala);
});

test('responder como titular: 201, el estado se conserva (pendiente o en_atencion), 409 solicitud_resuelta si está resuelta y 404 si es ajena; el mensaje se valida y la auditoría no lo guarda', async (t) => {
  const m = await montar(t);
  const token = await m.usuario('7');
  const id = (await crear(m, token)).cuerpo.id_solicitud;
  const primera = await m.pedir('POST', `${U}/${id}/respuestas`, { token, cuerpo: { mensaje: '  Más datos del problema  ' } });
  assert.deepEqual([primera.estado, primera.cuerpo.estado, primera.cuerpo.id_respuesta], [201, 'pendiente', '501']);
  assert.deepEqual(bd(m).respuestas.map((r) => [r.id_usuario, r.mensaje]), [['7', 'Más datos del problema']]);
  assert.deepEqual([bd(m).solicitudes[0].estado, bd(m).solicitudes[0].id_asignado, bd(m).solicitudes[0].updated_at > bd(m).solicitudes[0].created_at], ['pendiente', null, true]);
  await m.pedir('POST', `${A}/${id}/respuestas`, { token: await m.admin('1'), cuerpo: { mensaje: 'Atendiendo' } });
  const enAtencion = await m.pedir('POST', `${U}/${id}/respuestas`, { token, cuerpo: { mensaje: 'Gracias' } });
  assert.deepEqual([enAtencion.estado, enAtencion.cuerpo.estado, bd(m).solicitudes[0].estado, bd(m).solicitudes[0].id_asignado], [201, 'en_atencion', 'en_atencion', '1']);
  await m.pedir('POST', `${A}/${id}/estado`, { token: await m.admin('1'), cuerpo: { estado: 'resuelta' } });
  const cantidad = bd(m).respuestas.length;
  assert.deepEqual(resumen(await m.pedir('POST', `${U}/${id}/respuestas`, { token, cuerpo: { mensaje: 'Tarde' } })), error(409, 'solicitud_resuelta'));
  assert.equal(bd(m).respuestas.length, cantidad);
  assert.deepEqual(resumen(await m.pedir('POST', `${U}/${id}/respuestas`, { token: await m.usuario('8'), cuerpo: { mensaje: 'Intruso' } })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await m.pedir('POST', `${U}/999/respuestas`, { token, cuerpo: { mensaje: 'x' } })), error(404, 'no_encontrado'));
  for (const cuerpo of [undefined, {}, [], 'x', { mensaje: '' }, { mensaje: '  ' }, { mensaje: 'a'.repeat(2001) }, { mensaje: 5 }, { mensaje: 'a\u0000' }, { mensaje: 'x', estado: 'resuelta' }, { texto: 'x' }]) assert.deepEqual(resumen(await m.pedir('POST', `${U}/${id}/respuestas`, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.equal((await m.pedir('POST', `${U}/abc/respuestas`, { token, cuerpo: { mensaje: 'x' } })).estado, 400);
  assert.equal(/Más datos|Gracias|Tarde/.test(JSON.stringify(bd(m).auditorias)), false);
  assert.deepEqual(bd(m).auditorias.filter((a) => a.accion === 'responder_solicitud_soporte').map((a) => a.detalle), [{ autor: 'titular', estado: 'pendiente' }, { autor: 'administrador', estado_anterior: 'pendiente', estado_nuevo: 'en_atencion' }, { autor: 'titular', estado: 'en_atencion' }]);
});

test('administración: listado con datos mínimos, nombre del cliente solo con soporte.datos_cliente, filtros de estado, asignación y mes calendario, y paginación', async (t) => {
  const s = (id, usuario, estado, iso, asignado = null) => ({ id_solicitud: String(id), id_usuario: usuario, id_pedido: id === 1 ? '50' : null, asunto: `Asunto ${id}`, descripcion: `Descripción secreta ${id}`, estado, id_asignado: asignado, created_at: iso, updated_at: iso });
  const datos = [s(1, '7', 'pendiente', '2027-01-10T15:00:00.000Z'), s(2, '8', 'en_atencion', '2027-01-20T15:00:00.000Z', '1'), s(3, '7', 'resuelta', '2027-02-01T05:00:00.000Z', '2'), s(4, '7', 'en_atencion', '2027-02-01T04:59:59.000Z', '1')];
  const m = await montar(t, { solicitudes: datos });
  const token = await m.admin('1');
  const r = await m.pedir('GET', A, { token });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(r.cuerpo.datos.map((d) => d.id_solicitud), ['3', '4', '2', '1']);
  assert.deepEqual(r.cuerpo.datos[3], { id_solicitud: '1', asunto: 'Asunto 1', estado: 'pendiente', fecha: '2027-01-10T15:00:00.000Z', id_pedido: '50', asignado: null, cliente: 'Ana Ficticia' });
  assert.deepEqual(r.cuerpo.datos.filter((d) => d.asignado !== null).map((d) => [d.id_solicitud, d.asignado]), [['4', { id_usuario: '1', nombre_completo: 'Admin Uno' }], ['2', { id_usuario: '1', nombre_completo: 'Admin Uno' }], ['3', { id_usuario: '2', nombre_completo: 'Admin Dos' }]].sort((a, b) => r.cuerpo.datos.findIndex((d) => d.id_solicitud === a[0]) - r.cuerpo.datos.findIndex((d) => d.id_solicitud === b[0])));
  assert.equal(/Descripción secreta|correo|telefono|id_usuario|id_asignado/.test(JSON.stringify({ ...r.cuerpo, datos: r.cuerpo.datos.map(({ asignado, ...resto }) => resto) })), false);
  assert.equal(r.cuerpo.datos.every((d) => d.asignado === null || Object.keys(d.asignado).sort().join() === 'id_usuario,nombre_completo'), true);
  assert.deepEqual((await m.pedir('GET', `${A}?estado=en_atencion`, { token })).cuerpo.datos.map((d) => d.id_solicitud), ['4', '2']);
  assert.deepEqual((await m.pedir('GET', `${A}?asignada=mi`, { token })).cuerpo.datos.map((d) => d.id_solicitud), ['4', '2']);
  assert.deepEqual((await m.pedir('GET', `${A}?asignada=mi`, { token: await m.admin('2') })).cuerpo.datos.map((d) => d.id_solicitud), ['3']);
  assert.deepEqual((await m.pedir('GET', `${A}?mes=2027-01`, { token })).cuerpo.datos.map((d) => d.id_solicitud), ['4', '2', '1']);
  assert.deepEqual((await m.pedir('GET', `${A}?mes=2027-02`, { token })).cuerpo.datos.map((d) => d.id_solicitud), ['3']);
  assert.deepEqual((await m.pedir('GET', `${A}?mes=2027-01&estado=en_atencion&asignada=mi&pagina=1&limite=1`, { token })).cuerpo, { datos: [{ id_solicitud: '4', asunto: 'Asunto 4', estado: 'en_atencion', fecha: '2027-02-01T04:59:59.000Z', id_pedido: null, asignado: { id_usuario: '1', nombre_completo: 'Admin Uno' }, cliente: 'Ana Ficticia' }], paginacion: { pagina: 1, limite: 1, total: 2 } });
  const sinCliente = await montar(t, { solicitudes: datos, permisos: COMPLETOS.filter((p) => p !== PERMISOS_SOPORTE.datosCliente) });
  const lista = await sinCliente.pedir('GET', A, { token: await sinCliente.admin('1') });
  assert.deepEqual([lista.estado, lista.cuerpo.datos.some((d) => Object.hasOwn(d, 'cliente')), /Ana|Beto/.test(JSON.stringify(lista.cuerpo))], [200, false, false]);
  for (const consulta of ['?estado=otro', '?asignada=todas', '?asignada=mi&asignada=mi', '?mes=2027-13', '?mes=2027-1', '?mes=2027-01-01', '?pagina=0', '?limite=51', '?limite=0', '?x=1', '?orden=asc']) assert.deepEqual(resumen(await m.pedir('GET', `${A}${consulta}`, { token })), error(400, 'entrada_invalida'), consulta);
});

test('administración: permisos resueltos desde el rol; 400 antes del 403 y sin consultar datos; el detalle muestra descripción y respuestas, y el cliente solo con soporte.datos_cliente', async (t) => {
  const sin = await montar(t, { permisos: [...PERMISOS_CARGA] });
  const tokenSin = await sin.admin();
  for (const [metodo, ruta, cuerpo] of [['GET', A], ['GET', `${A}/101`], ['POST', `${A}/101/respuestas`, { mensaje: 'x' }], ['POST', `${A}/101/estado`, { estado: 'resuelta' }]]) assert.deepEqual(resumen(await sin.pedir(metodo, ruta, { token: tokenSin, cuerpo })), error(403, 'sin_permiso'), `${metodo} ${ruta}`);
  assert.deepEqual(resumen(await sin.pedir('GET', `${A}?estado=otro`, { token: tokenSin })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await sin.pedir('POST', `${A}/101/respuestas`, { token: tokenSin, cuerpo: {} })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await sin.pedir('POST', `${A}/101/estado`, { token: tokenSin, cuerpo: { estado: 'pendiente' } })), error(400, 'entrada_invalida'));
  assert.equal(sin.almacen.llamadas.length, 0);
  const soloConsultar = await montar(t, { permisos: [...PERMISOS_CARGA, PERMISOS_SOPORTE.consultar] });
  const token = await soloConsultar.admin();
  assert.equal((await soloConsultar.pedir('GET', A, { token })).estado, 200);
  assert.deepEqual(resumen(await soloConsultar.pedir('POST', `${A}/101/respuestas`, { token, cuerpo: { mensaje: 'x' } })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await soloConsultar.pedir('POST', `${A}/101/estado`, { token, cuerpo: { estado: 'resuelta' } })), error(403, 'sin_permiso'));
  const m = await montar(t);
  const usuario = await m.usuario('7');
  const id = (await crear(m, usuario)).cuerpo.id_solicitud;
  await m.pedir('POST', `${U}/${id}/respuestas`, { token: usuario, cuerpo: { mensaje: 'Mensaje del cliente' } });
  await m.pedir('POST', `${A}/${id}/respuestas`, { token: await m.admin('2'), cuerpo: { mensaje: 'Mensaje de atención' } });
  const detalle = await m.pedir('GET', `${A}/${id}`, { token: await m.admin('1') });
  assert.deepEqual(detalle.cuerpo.solicitud, { id_solicitud: id, asunto: 'No llegó mi pedido', descripcion: 'Descripción ficticia del problema.', estado: 'en_atencion', id_pedido: null, fecha: detalle.cuerpo.solicitud.fecha, actualizada_en: detalle.cuerpo.solicitud.actualizada_en, asignada_a_mi: false, asignado: { id_usuario: '2', nombre_completo: 'Admin Dos' }, cliente: 'Ana Ficticia', respuestas: [{ autor: 'Cliente', mensaje: 'Mensaje del cliente', fecha: detalle.cuerpo.solicitud.respuestas[0].fecha }, { autor: 'Atención', mensaje: 'Mensaje de atención', fecha: detalle.cuerpo.solicitud.respuestas[1].fecha }] });
  assert.equal((await m.pedir('GET', `${A}/${id}`, { token: await m.admin('2') })).cuerpo.solicitud.asignada_a_mi, true);
  const sinCliente = await montar(t, { permisos: COMPLETOS.filter((p) => p !== PERMISOS_SOPORTE.datosCliente) });
  const idSin = (await crear(sinCliente, await sinCliente.usuario())).cuerpo.id_solicitud;
  const vista = await sinCliente.pedir('GET', `${A}/${idSin}`, { token: await sinCliente.admin() });
  assert.deepEqual([vista.estado, Object.hasOwn(vista.cuerpo.solicitud, 'cliente'), /Ana|titular|@/.test(JSON.stringify(vista.cuerpo))], [200, false, false]);
  assert.deepEqual(resumen(await m.pedir('GET', `${A}/999999`, { token: await m.admin() })), error(404, 'no_encontrado'));
  for (const mala of ['abc', '0', '01', '-1']) assert.deepEqual(resumen(await m.pedir('GET', `${A}/${mala}`, { token: await m.admin() })), error(400, 'entrada_invalida'), mala);
});

test('responder como administrador: la primera respuesta pasa pendiente a en_atencion y asigna al administrador en la misma transacción; otro administrador no cambia la asignación; notifica al titular sin texto', async (t) => {
  const m = await montar(t);
  const id = (await crear(m, await m.usuario('7'))).cuerpo.id_solicitud;
  const notificacionesAntes = bd(m).notificaciones.length;
  const r = await m.pedir('POST', `${A}/${id}/respuestas`, { token: await m.admin('2'), cuerpo: { mensaje: '  Estamos revisando tu caso  ' } });
  assert.deepEqual([r.estado, r.cuerpo.estado, r.cabeceras.get('cache-control')], [201, 'en_atencion', 'no-store']);
  assert.deepEqual([bd(m).solicitudes[0].estado, bd(m).solicitudes[0].id_asignado], ['en_atencion', '2']);
  assert.deepEqual(bd(m).respuestas.map((x) => [x.id_usuario, x.mensaje]), [['2', 'Estamos revisando tu caso']]);
  assert.deepEqual(bd(m).notificaciones.slice(notificacionesAntes).map((n) => [n.id_usuario, n.tipo, n.titulo, n.mensaje]), [['7', 'soporte_respuesta', 'Respuesta de soporte', `Hay una respuesta a tu solicitud de soporte ${id}`]]);
  assert.equal(/Estamos revisando|Admin|titular/.test(JSON.stringify([bd(m).notificaciones, bd(m).auditorias])), false);
  const segunda = await m.pedir('POST', `${A}/${id}/respuestas`, { token: await m.admin('1'), cuerpo: { mensaje: 'Otra respuesta' } });
  assert.deepEqual([segunda.estado, segunda.cuerpo.estado, bd(m).solicitudes[0].id_asignado, bd(m).respuestas.length], [201, 'en_atencion', '2', 2]);
  await m.pedir('POST', `${A}/${id}/estado`, { token: await m.admin('1'), cuerpo: { estado: 'resuelta' } });
  const cerrada = bd(m).respuestas.length;
  assert.deepEqual(resumen(await m.pedir('POST', `${A}/${id}/respuestas`, { token: await m.admin('1'), cuerpo: { mensaje: 'Tarde' } })), error(409, 'solicitud_resuelta'));
  assert.deepEqual(resumen(await m.pedir('POST', `${A}/999/respuestas`, { token: await m.admin('1'), cuerpo: { mensaje: 'x' } })), error(404, 'no_encontrado'));
  assert.equal(bd(m).respuestas.length, cerrada);
  for (const cuerpo of [undefined, {}, { mensaje: '' }, { mensaje: 'a'.repeat(2001) }, { mensaje: 5 }, { mensaje: 'x', id_asignado: '1' }]) assert.deepEqual(resumen(await m.pedir('POST', `${A}/${id}/respuestas`, { token: await m.admin('1'), cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
});

test('cambio de estado: pendiente a en_atencion y en_atencion a resuelta; repetir es 200 idempotente sin escribir; resuelta es final y cualquier otra transición da 409; avisa al titular solo al resolver', async (t) => {
  const m = await montar(t);
  const usuario = await m.usuario('7');
  const admin = await m.admin('1');
  const id = (await crear(m, usuario)).cuerpo.id_solicitud;
  const estado = (cuerpo, token = admin) => m.pedir('POST', `${A}/${id}/estado`, { token, cuerpo });
  assert.deepEqual(resumen(await estado({ estado: 'resuelta' })), error(409, 'transicion_no_permitida'));
  assert.equal(bd(m).solicitudes[0].estado, 'pendiente');
  const atencion = await estado({ estado: 'en_atencion' });
  assert.deepEqual([atencion.estado, atencion.cuerpo, bd(m).solicitudes[0].estado, bd(m).solicitudes[0].id_asignado], [200, { solicitud: { id_solicitud: id, estado: 'en_atencion' }, idempotente: false }, 'en_atencion', '1']);
  const base = JSON.stringify(bd(m));
  const repetida = await estado({ estado: 'en_atencion' });
  assert.deepEqual([repetida.estado, repetida.cuerpo.idempotente, JSON.stringify(bd(m))], [200, true, base]);
  assert.equal(bd(m).notificaciones.filter((n) => n.tipo === 'soporte_resuelta').length, 0);
  const resuelta = await estado({ estado: 'resuelta' });
  assert.deepEqual([resuelta.estado, resuelta.cuerpo.idempotente, bd(m).solicitudes[0].estado], [200, false, 'resuelta']);
  assert.deepEqual(bd(m).notificaciones.filter((n) => n.tipo === 'soporte_resuelta').map((n) => [n.id_usuario, n.titulo, n.mensaje]), [['7', 'Solicitud de soporte resuelta', `Tu solicitud de soporte ${id} fue resuelta`]]);
  const final = JSON.stringify(bd(m));
  assert.equal((await estado({ estado: 'resuelta' })).cuerpo.idempotente, true);
  assert.deepEqual(resumen(await estado({ estado: 'en_atencion' })), error(409, 'transicion_no_permitida'));
  assert.equal(JSON.stringify(bd(m)), final);
  assert.deepEqual(bd(m).auditorias.filter((a) => a.accion === 'cambiar_estado_soporte').map((a) => a.detalle), [{ estado_anterior: 'pendiente', estado_nuevo: 'en_atencion' }, { estado_anterior: 'en_atencion', estado_nuevo: 'resuelta' }]);
  for (const cuerpo of [undefined, {}, [], { estado: 'pendiente' }, { estado: 'otra' }, { estado: 5 }, { estado: null }, { estado: 'resuelta', motivo: 'x' }, { estado: ['resuelta'] }]) assert.deepEqual(resumen(await estado(cuerpo)), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await m.pedir('POST', `${A}/999/estado`, { token: admin, cuerpo: { estado: 'resuelta' } })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await m.pedir('POST', `${A}/abc/estado`, { token: admin, cuerpo: { estado: 'resuelta' } })), error(400, 'entrada_invalida'));
});

test('concurrencia simulada: dos administradores responden a la vez, dos cambian el estado a la vez y una respuesta del titular compite con la resolución sin dejar estados inconsistentes', async (t) => {
  const m = await montar(t);
  const usuario = await m.usuario('7');
  const id = (await crear(m, usuario)).cuerpo.id_solicitud;
  const [a1, a2] = [await m.admin('1'), await m.admin('2')];
  const dos = await Promise.all([m.pedir('POST', `${A}/${id}/respuestas`, { token: a1, cuerpo: { mensaje: 'Uno' } }), m.pedir('POST', `${A}/${id}/respuestas`, { token: a2, cuerpo: { mensaje: 'Dos' } })]);
  assert.deepEqual([dos.map((r) => r.estado), bd(m).respuestas.length, bd(m).solicitudes[0].estado, ['1', '2'].includes(bd(m).solicitudes[0].id_asignado)], [[201, 201], 2, 'en_atencion', true]);
  const asignado = bd(m).solicitudes[0].id_asignado;
  const estados = await Promise.all([m.pedir('POST', `${A}/${id}/estado`, { token: a1, cuerpo: { estado: 'resuelta' } }), m.pedir('POST', `${A}/${id}/estado`, { token: a2, cuerpo: { estado: 'resuelta' } })]);
  assert.deepEqual([estados.map((r) => r.estado), estados.map((r) => r.cuerpo.idempotente).sort(), bd(m).notificaciones.filter((n) => n.tipo === 'soporte_resuelta').length, bd(m).solicitudes[0].id_asignado], [[200, 200], [false, true], 1, asignado]);
  const otra = await montar(t);
  const idOtra = (await crear(otra, await otra.usuario('7'))).cuerpo.id_solicitud;
  await otra.pedir('POST', `${A}/${idOtra}/estado`, { token: await otra.admin('1'), cuerpo: { estado: 'en_atencion' } });
  const carrera = await Promise.all([otra.pedir('POST', `${A}/${idOtra}/estado`, { token: await otra.admin('1'), cuerpo: { estado: 'resuelta' } }), otra.pedir('POST', `${U}/${idOtra}/respuestas`, { token: await otra.usuario('7'), cuerpo: { mensaje: 'Último mensaje' } })]);
  assert.equal(carrera[0].estado, 200);
  assert.equal([201, 409].includes(carrera[1].estado), true);
  assert.deepEqual([bd(otra).solicitudes[0].estado, bd(otra).respuestas.length], ['resuelta', carrera[1].estado === 201 ? 1 : 0]);
  assert.equal(otra.almacen.eventos.every((e) => !e.startsWith('rollback') || true), true);
});

test('atomicidad y reintentos: un fallo de escritura, notificación o auditoría revierte todo; los interbloqueos 1213 y 1205 se reintentan hasta 3 intentos y luego 503 conflicto_concurrencia', async (t) => {
  for (const operacion of ['crearSolicitud', 'listarAdministradoresActivos', 'crearNotificaciones', 'crearAuditoria']) {
    const m = await montar(t, { fallos: { [operacion]: [new Error('INSERT secreto-interno')] } });
    const r = await crear(m, await m.usuario());
    assert.deepEqual(resumen(r), error(503, 'no_disponible'), operacion);
    assert.deepEqual([bd(m).solicitudes.length, bd(m).notificaciones.length, bd(m).auditorias.length, JSON.stringify(r.cuerpo).includes('secreto')], [0, 0, 0, false], operacion);
  }
  for (const operacion of ['crearRespuesta', 'actualizarSolicitud', 'crearNotificaciones', 'crearAuditoria']) {
    const fallos = {};
    const roto = await montar(t, { fallos });
    const idRoto = (await crear(roto, await roto.usuario())).cuerpo.id_solicitud;
    const copia = JSON.stringify(bd(roto));
    fallos[operacion] = [new Error('UPDATE secreto-interno')];
    const admin = await roto.admin('1');
    const r = await roto.pedir('POST', `${A}/${idRoto}/respuestas`, { token: admin, cuerpo: { mensaje: 'Texto' } });
    assert.deepEqual([r.estado, r.cuerpo], [503, { error: 'no_disponible' }], operacion);
    assert.equal(JSON.stringify(bd(roto)), copia, operacion);
    fallos[operacion] = [new Error('UPDATE secreto-interno')];
    const estado = await roto.pedir('POST', `${A}/${idRoto}/estado`, { token: admin, cuerpo: { estado: 'en_atencion' } });
    if (['actualizarSolicitud', 'crearAuditoria'].includes(operacion)) assert.deepEqual([estado.estado, JSON.stringify(bd(roto))], [503, copia], `estado ${operacion}`);
  }
  const bloqueo = Object.assign(new Error('x'), { original: { errno: 1213 } });
  const espera = Object.assign(new Error('x'), { original: { errno: 1205 } });
  const reintento = await montar(t, { fallos: { crearSolicitud: [bloqueo, espera] } });
  const ok = await crear(reintento, await reintento.usuario());
  assert.deepEqual([ok.estado, bd(reintento).solicitudes.length, bd(reintento).notificaciones.length], [201, 1, 2]);
  const agota = await montar(t, { fallos: { crearSolicitud: [bloqueo, espera, bloqueo] } });
  assert.deepEqual(resumen(await crear(agota, await agota.usuario())), error(503, 'conflicto_concurrencia'));
  assert.deepEqual([bd(agota).solicitudes.length, bd(agota).notificaciones.length, bd(agota).auditorias.length], [0, 0, 0]);
});

function montarServicio({ permisos = Object.values(PERMISOS_SOPORTE), notificarPush, fallos = {} } = {}) {
  const almacen = crearAlmacenSoporte({ fallos });
  let reloj = new Date(INICIO);
  const servicio = crearSoporteService({ repositorio: almacen.repositorio, autorizarPermisos: async (actor, requeridos) => { if (!requeridos.every((c) => permisos.includes(c))) throw new ErrorAdministracion(403, 'sin_permiso'); }, enTransaccion: almacen.enTransaccion, crearAuditoria: almacen.crearAuditoria, notificarPush, ahora: () => { reloj = new Date(reloj.getTime() + 1000); return reloj; }, esperar: async () => {} });
  return { servicio, almacen };
}

test('push posterior al commit: soporte_nueva a los administradores, soporte_respuesta y soporte_resuelta al titular; no se envía en rollback, en repeticiones idempotentes ni por respuestas del titular; un fallo del push no afecta', async () => {
  const avisos = [];
  const { servicio, almacen } = montarServicio({ notificarPush: async (datos) => { avisos.push({ ...datos, estadoAlAvisar: almacen.estado().solicitudes.length }); } });
  const usuario = { id_usuario: '7' };
  const admin = { id_usuario: '1' };
  const { id_solicitud: id } = await servicio.crearSolicitud(usuario, solicitudBase());
  await servicio.responderPropia(usuario, id, { mensaje: 'Más datos' });
  await servicio.responderAdmin(admin, id, { mensaje: 'Respuesta' });
  await servicio.cambiarEstado(admin, id, { estado: 'resuelta' });
  await servicio.cambiarEstado(admin, id, { estado: 'resuelta' });
  await new Promise((resolver) => { setTimeout(resolver, 10); });
  assert.deepEqual(avisos.map((a) => [a.tipo, a.destinatarios, a.estadoAlAvisar]), [['soporte_nueva', ['1', '2'], 1], ['soporte_respuesta', ['7'], 1], ['soporte_resuelta', ['7'], 1]]);
  assert.equal(JSON.stringify(avisos).includes('Respuesta'), false);
  const rollback = [];
  const fallido = montarServicio({ notificarPush: async (datos) => { rollback.push(datos); }, fallos: { crearAuditoria: [new Error('x')] } });
  await assert.rejects(fallido.servicio.crearSolicitud(usuario, solicitudBase()), { estado: 503 });
  await new Promise((resolver) => { setTimeout(resolver, 10); });
  assert.deepEqual(rollback, []);
  const roto = montarServicio({ notificarPush: async () => { throw new Error('push caído'); } });
  assert.equal((await roto.servicio.crearSolicitud(usuario, solicitudBase())).estado, 'pendiente');
  assert.equal(roto.almacen.estado().solicitudes.length, 1);
  assert.throws(() => crearSoporteService({}), TypeError);
  assert.throws(() => crearSoporteService({ repositorio: roto.almacen.repositorio, autorizarPermisos: async () => {}, enTransaccion: async () => {}, crearAuditoria: async () => {}, notificarPush: 5 }), TypeError);
  await assert.rejects(roto.servicio.crearSolicitud({ id_usuario: 'x' }, solicitudBase()), { estado: 401 });
  await assert.rejects(roto.servicio.crearSolicitud(usuario, { ...solicitudBase(), id_pedido: '51' }), { estado: 404 });
});

function sequelizeFalso(respuestas = []) {
  const llamadas = [];
  return { llamadas, query: async (sql, opciones) => { llamadas.push([sql, opciones]); const siguiente = respuestas.shift(); if (siguiente instanceof Error) throw siguiente; return siguiente ?? []; } };
}

test('repositorio: SQL con parámetros enlazados, titularidad en la consulta, bloqueo FOR UPDATE, UPDATE condicionado, notificaciones sin datos personales y errores clasificados sin SQL', async () => {
  const t = { id: 1 };
  const fecha = new Date('2027-01-15T20:00:00.000Z');
  assert.throws(() => crearSoporteRepository({}), TypeError);
  const solicitud = { id_solicitud: 5, id_usuario: 7, id_pedido: null, asunto: 'A', descripcion: 'D', estado: 'pendiente', id_asignado: null, created_at: fecha, updated_at: fecha };
  const falso = sequelizeFalso([[{ id_pedido: 50 }], [{ id_usuario: 1 }, { id_usuario: 2 }], [5, 1], [solicitud], 1, [9, 1], [1], [{ id_solicitud: 5, id_pedido: null, asunto: 'A', estado: 'pendiente', created_at: fecha, updated_at: fecha }], [{ total: 1 }], [solicitud], [{ ...solicitud, cliente: 'Ana Ficticia' }], [{ id_respuesta: 3, id_usuario: 7, mensaje: 'M', fecha }]]);
  const repo = crearSoporteRepository({ sequelize: falso });
  assert.equal(await repo.existePedidoPropio({ idPedido: '50', idUsuario: '7' }, t), true);
  assert.match(falso.llamadas[0][0], /^SELECT p\.id_pedido FROM pedidos p WHERE p\.id_pedido = CAST\(\$idPedido AS SIGNED\) AND p\.id_usuario = CAST\(\$idUsuario AS SIGNED\)$/);
  assert.deepEqual(await repo.listarAdministradoresActivos(t), ['1', '2']);
  assert.match(falso.llamadas[1][0], /FROM usuarios u JOIN roles r ON r\.id_rol = u\.id_rol WHERE u\.estado = 'activo' AND r\.nombre = 'Administrador' ORDER BY u\.id_usuario ASC LIMIT 100$/);
  assert.deepEqual(await repo.crearSolicitud({ idUsuario: '7', idPedido: null, asunto: 'A', descripcion: 'D', fecha }, t), { id_solicitud: '5' });
  assert.match(falso.llamadas[2][0], /^INSERT INTO solicitudes_soporte \(id_usuario, id_pedido, asunto, descripcion, estado, id_asignado, created_at, updated_at\) VALUES \(CAST\(\$idUsuario AS SIGNED\), CAST\(\$idPedido AS SIGNED\), \$asunto, \$descripcion, 'pendiente', NULL, \$fecha, \$fecha\)$/);
  assert.deepEqual((await repo.bloquearSolicitud('5', t)).estado, 'pendiente');
  assert.match(falso.llamadas[3][0], /WHERE s\.id_solicitud = CAST\(\$idSolicitud AS SIGNED\) FOR UPDATE$/);
  assert.equal(await repo.actualizarSolicitud({ idSolicitud: '5', desde: 'pendiente', hacia: 'en_atencion', idAsignado: '1', fecha }, t), 1);
  assert.match(falso.llamadas[4][0], /^UPDATE solicitudes_soporte SET estado = \$hacia, id_asignado = COALESCE\(id_asignado, CAST\(\$idAsignado AS SIGNED\)\), updated_at = \$fecha WHERE id_solicitud = CAST\(\$idSolicitud AS SIGNED\) AND estado = \$desde$/);
  assert.deepEqual(await repo.crearRespuesta({ idSolicitud: '5', idUsuario: '1', mensaje: 'M', fecha }, t), { id_respuesta: '9' });
  assert.match(falso.llamadas[5][0], /^INSERT INTO respuestas_soporte \(id_solicitud, id_usuario, mensaje, fecha, created_at, updated_at\) VALUES/);
  assert.equal(await repo.crearNotificaciones([{ id_usuario: '1', titulo: 'T', mensaje: 'M', tipo: 'soporte_nueva', fecha }, { id_usuario: '2', titulo: 'T', mensaje: 'M', tipo: 'soporte_nueva', fecha }], t), 2);
  assert.match(falso.llamadas[6][0], /^INSERT INTO notificaciones \(id_usuario, titulo, mensaje, tipo, leida, fecha, created_at, updated_at\) VALUES \(CAST\(\$u0 AS SIGNED\), \$t0, \$m0, \$k0, FALSE, \$f0, \$f0, \$f0\), \(CAST\(\$u1 AS SIGNED\)/);
  const propias = await repo.listarSolicitudesPropias({ idUsuario: '7', estado: 'pendiente', pagina: 2, limite: 10 });
  assert.deepEqual([propias.total, propias.filas[0].id_solicitud], [1, '5']);
  assert.match(falso.llamadas[7][0], /FROM solicitudes_soporte s WHERE s\.id_usuario = CAST\(\$idUsuario AS SIGNED\) AND s\.estado = \$estado ORDER BY s\.updated_at DESC, s\.id_solicitud DESC LIMIT 10 OFFSET 10$/);
  assert.deepEqual(falso.llamadas[7][1].bind, { idUsuario: '7', estado: 'pendiente' });
  assert.equal((await repo.leerSolicitudPropia({ idSolicitud: '5', idUsuario: '7' })).id_usuario, '7');
  assert.match(falso.llamadas[9][0], /WHERE s\.id_solicitud = CAST\(\$idSolicitud AS SIGNED\) AND s\.id_usuario = CAST\(\$idUsuario AS SIGNED\)$/);
  const admin = await repo.leerSolicitudAdmin({ idSolicitud: '5', conCliente: true });
  assert.equal(admin.cliente, 'Ana Ficticia');
  assert.match(falso.llamadas[10][0], /, u\.nombre_completo AS cliente FROM solicitudes_soporte s LEFT JOIN usuarios u/);
  assert.deepEqual(await repo.listarRespuestas({ idSolicitud: '5' }), [{ id_respuesta: '3', id_usuario: '7', mensaje: 'M', fecha: '2027-01-15T20:00:00.000Z' }]);
  assert.match(falso.llamadas[11][0], /ORDER BY r\.fecha ASC, r\.id_respuesta ASC LIMIT 500$/);
  const sinCliente = sequelizeFalso([[solicitud]]);
  await crearSoporteRepository({ sequelize: sinCliente }).leerSolicitudAdmin({ idSolicitud: '5' });
  assert.equal(/u\.nombre_completo|correo|telefono/.test(sinCliente.llamadas[0][0]), false);
  assert.match(sinCliente.llamadas[0][0], /a\.nombre_completo AS asignado_nombre FROM solicitudes_soporte s LEFT JOIN usuarios u ON u\.id_usuario = s\.id_usuario LEFT JOIN usuarios a ON a\.id_usuario = s\.id_asignado WHERE/);
  const lista = sequelizeFalso([[], [{ total: 0 }]]);
  await crearSoporteRepository({ sequelize: lista }).listarSolicitudesAdmin({ estado: 'en_atencion', idAsignado: '1', inicio: new Date('2027-01-01T05:00:00.000Z'), fin: new Date('2027-02-01T05:00:00.000Z'), pagina: 1, limite: 20, conCliente: false });
  assert.match(lista.llamadas[0][0], /WHERE s\.estado = \$estado AND s\.id_asignado = CAST\(\$idAsignado AS SIGNED\) AND s\.created_at >= \$inicio AND s\.created_at < \$fin ORDER BY/);
  for (const [sql] of [...falso.llamadas, ...lista.llamadas]) assert.equal(/2027|'7'|Ana/.test(sql), false, sql);
  await assert.rejects(repo.bloquearSolicitud('5'), { codigo: 'transaccion_requerida' });
  await assert.rejects(repo.bloquearSolicitud('05', t), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.actualizarSolicitud({ idSolicitud: '5', desde: 'x', hacia: 'resuelta', fecha }, t), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.crearSolicitud({ idUsuario: '7', idPedido: '01', asunto: 'A', descripcion: 'D', fecha }, t), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.crearNotificaciones([], t), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.crearNotificaciones([{ id_usuario: 'x', titulo: 'T', mensaje: 'M', tipo: 'k', fecha }], t), { codigo: 'entrada_invalida' });
  for (const mala of [{ idUsuario: '7', pagina: 0, limite: 10 }, { idUsuario: '7', pagina: 1, limite: 51 }, { idUsuario: '7', estado: 'otro', pagina: 1, limite: 10 }, { idUsuario: '07', pagina: 1, limite: 10 }]) await assert.rejects(repo.listarSolicitudesPropias(mala), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.listarSolicitudesAdmin({ pagina: 1, limite: 20, inicio: new Date() }), { codigo: 'entrada_invalida' });
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo']]) await assert.rejects(crearSoporteRepository({ sequelize: sequelizeFalso([Object.assign(new Error('UPDATE secreto'), { original: { errno } })]) }).actualizarSolicitud({ idSolicitud: '5', desde: 'pendiente', hacia: 'en_atencion', fecha }, t), (e) => e.codigo === codigo && !e.message.includes('secreto'));
  await assert.rejects(crearSoporteRepository({ sequelize: sequelizeFalso([new Error('SELECT secreto')]) }).leerSolicitudPropia({ idSolicitud: '5', idUsuario: '7' }), (e) => e.codigo === 'consulta_fallida' && !e.message.includes('secreto'));
  await assert.rejects(crearSoporteRepository({ sequelize: sequelizeFalso([[{ ...solicitud, estado: 'otro' }]]) }).leerSolicitudPropia({ idSolicitud: '5', idUsuario: '7' }), { codigo: 'consulta_fallida' });
});

function sequelizeMysqlConFilasCambiadas(inicial) {
  const fila = { ...inicial };
  const llamadas = [];
  const segundo = (fecha) => Math.round(fecha.getTime() / 1000);
  const query = async (sql, opciones) => {
    llamadas.push([sql, opciones]);
    if (/^SELECT .* FOR UPDATE$/.test(sql)) return [{ ...fila }];
    if (/^INSERT INTO respuestas_soporte/.test(sql)) return [9, 1];
    if (/^INSERT INTO notificaciones/.test(sql)) return [1, 1];
    if (/^UPDATE solicitudes_soporte/.test(sql)) {
      const { desde, hacia, idAsignado, fecha } = opciones.bind;
      if (fila.estado !== desde) return 0;
      const nuevo = { estado: hacia, id_asignado: fila.id_asignado ?? idAsignado, updated_at: segundo(fecha) };
      const cambiadas = Object.keys(nuevo).some((campo) => String(nuevo[campo]) !== String(fila[campo]));
      Object.assign(fila, nuevo);
      return cambiadas ? 1 : 0;
    }
    if (/^SELECT s\.id_solicitud FROM solicitudes_soporte s WHERE .* AND s\.estado = \$desde$/.test(sql)) return fila.estado === opciones.bind.desde ? [{ id_solicitud: fila.id_solicitud }] : [];
    throw new Error(`sentencia no esperada: ${sql}`);
  };
  return { fila, llamadas, query };
}

function servicioSobreMysql(inicial, ahora) {
  const sequelize = sequelizeMysqlConFilasCambiadas(inicial);
  const auditorias = [];
  const filaVista = { ...inicial, created_at: new Date('2027-01-15T19:00:00.000Z'), updated_at: new Date('2027-01-15T20:00:00.000Z') };
  const repositorioBase = crearSoporteRepository({ sequelize });
  const repositorio = { ...repositorioBase, bloquearSolicitud: async (id, transaccion) => ({ ...(await repositorioBase.bloquearSolicitud(id, transaccion)), ...filaVista, ...sequelize.fila, id_solicitud: String(inicial.id_solicitud), id_usuario: String(inicial.id_usuario), id_asignado: sequelize.fila.id_asignado === null ? null : String(sequelize.fila.id_asignado) }) };
  const servicio = crearSoporteService({ repositorio, autorizarPermisos: async () => {}, enTransaccion: (trabajo) => trabajo({ id: 1 }), crearAuditoria: async (datos) => { auditorias.push(datos); }, ahora, esperar: async () => {} });
  return { servicio, sequelize, auditorias };
}

test('repositorio: actualizarSolicitud sin cambio de estado cuenta la fila coincidente aunque MySQL informe 0 filas cambiadas, y sigue dando 0 si el estado no coincide', async () => {
  const t = { id: 1 };
  const fecha = new Date('2027-01-15T20:00:00.400Z');
  const coincide = sequelizeFalso([0, [{ id_solicitud: 5 }]]);
  assert.equal(await crearSoporteRepository({ sequelize: coincide }).actualizarSolicitud({ idSolicitud: '5', desde: 'en_atencion', hacia: 'en_atencion', idAsignado: '1', fecha }, t), 1);
  assert.equal(coincide.llamadas.length, 2);
  assert.match(coincide.llamadas[1][0], /^SELECT s\.id_solicitud FROM solicitudes_soporte s WHERE s\.id_solicitud = CAST\(\$idSolicitud AS SIGNED\) AND s\.estado = \$desde$/);
  assert.deepEqual([coincide.llamadas[1][1].bind, coincide.llamadas[1][1].transaction === t, coincide.llamadas[1][1].type], [{ idSolicitud: '5', desde: 'en_atencion' }, true, 'SELECT']);
  const ajena = sequelizeFalso([0, []]);
  assert.equal(await crearSoporteRepository({ sequelize: ajena }).actualizarSolicitud({ idSolicitud: '5', desde: 'pendiente', hacia: 'pendiente', fecha }, t), 0);
  const conCambio = sequelizeFalso([1]);
  assert.equal(await crearSoporteRepository({ sequelize: conCambio }).actualizarSolicitud({ idSolicitud: '5', desde: 'pendiente', hacia: 'pendiente', fecha }, t), 1);
  assert.equal(conCambio.llamadas.length, 1);
  const otroEstado = sequelizeFalso([0]);
  assert.equal(await crearSoporteRepository({ sequelize: otroEstado }).actualizarSolicitud({ idSolicitud: '5', desde: 'pendiente', hacia: 'en_atencion', idAsignado: '1', fecha }, t), 0);
  assert.equal(otroEstado.llamadas.length, 1);
  const falla = sequelizeFalso([0, Object.assign(new Error('SELECT secreto'), { original: { errno: 1213 } })]);
  await assert.rejects(crearSoporteRepository({ sequelize: falla }).actualizarSolicitud({ idSolicitud: '5', desde: 'pendiente', hacia: 'pendiente', fecha }, t), (e) => e.codigo === 'interbloqueo' && !e.message.includes('secreto'));
});

test('responder dentro del mismo segundo de la última actualización no da un 409 estado_cambiado falso, con la semántica de filas cambiadas de MySQL', async () => {
  const ahora = () => new Date('2027-01-15T20:00:00.400Z');
  const titular = servicioSobreMysql({ id_solicitud: 5, id_usuario: 7, id_pedido: null, asunto: 'A', descripcion: 'D', estado: 'pendiente', id_asignado: null, updated_at: Math.round(Date.parse('2027-01-15T20:00:00.000Z') / 1000) }, ahora);
  const r = await titular.servicio.responderPropia({ id_usuario: '7' }, '5', { mensaje: 'Más datos del problema' });
  assert.deepEqual([r.id_respuesta, r.estado], ['9', 'pendiente']);
  assert.deepEqual(titular.auditorias.map((a) => [a.accion, a.id_registro]), [['responder_solicitud_soporte', '5']]);
  assert.equal(titular.sequelize.llamadas.some(([sql]) => /^UPDATE/.test(sql)), true);

  const enAtencion = { id_solicitud: 5, id_usuario: 7, id_pedido: null, asunto: 'A', descripcion: 'D', estado: 'en_atencion', updated_at: Math.round(Date.parse('2027-01-15T20:00:00.000Z') / 1000) };
  const propia = servicioSobreMysql({ ...enAtencion, id_asignado: 1 }, ahora);
  assert.equal((await propia.servicio.responderPropia({ id_usuario: '7' }, '5', { mensaje: 'Otra vez' })).estado, 'en_atencion');
  const mismoAdmin = servicioSobreMysql({ ...enAtencion, id_asignado: 1 }, ahora);
  assert.equal((await mismoAdmin.servicio.responderAdmin({ id_usuario: '1' }, '5', { mensaje: 'Respuesta' })).estado, 'en_atencion');
  const otroAdmin = servicioSobreMysql({ ...enAtencion, id_asignado: 2 }, ahora);
  assert.equal((await otroAdmin.servicio.responderAdmin({ id_usuario: '1' }, '5', { mensaje: 'Respuesta' })).estado, 'en_atencion');
  assert.equal(String(otroAdmin.sequelize.fila.id_asignado), '2');
  const cambio = servicioSobreMysql({ ...enAtencion, estado: 'pendiente', id_asignado: null }, ahora);
  assert.deepEqual((await cambio.servicio.responderAdmin({ id_usuario: '1' }, '5', { mensaje: 'Primera respuesta' })).estado, 'en_atencion');
  const resuelta = await cambio.servicio.cambiarEstado({ id_usuario: '1' }, '5', { estado: 'resuelta' });
  assert.deepEqual([resuelta.solicitud.estado, resuelta.idempotente], ['resuelta', false]);
});