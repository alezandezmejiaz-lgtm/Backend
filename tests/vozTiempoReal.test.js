import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { DURACION_MAXIMA_VOZ_PREDETERMINADA_MS, VENCIMIENTO_VOZ_PREDETERMINADO_MS, crearAsistentesService, crearRegistroDeEventos } from '../src/services/asistentesService.js';
import { crearLimitePorUsuario, crearPresupuestoAsistentesService } from '../src/services/presupuestoAsistentesService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { crearLibroIa, estimadorDePrueba } from './dobles/presupuestoAsistentesDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const INICIO = Date.parse('2027-01-15T20:00:00.000Z');
const SESIONES = (asistente = 'aac-001') => `/api/asistentes/${asistente}/voz/sesiones`;
const SESION = (id, asistente = 'aac-001') => `${SESIONES(asistente)}/${id}`;
const ID_AJENO = 'ab'.repeat(16);

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));
const error = (estado, codigo) => [estado, { error: codigo }];
const resumen = ({ estado, cuerpo }) => [estado, cuerpo];

function crearProveedor({ falla = false, colgado = false, fallaCierre = false, sinUso = false, unidades = 30000, respuesta } = {}) {
  const proveedor = { falla, colgado, fallaCierre, sinUso, unidades, respuesta, creaciones: [], cierres: [] };
  let numero = 0;
  proveedor.crearSesion = async (entrada) => {
    proveedor.creaciones.push(entrada);
    if (proveedor.falla) throw new Error('fallo del proveedor secreto');
    if (proveedor.colgado) return new Promise(() => {});
    numero += 1;
    return proveedor.respuesta ?? { referencia: `ref-ficticia-${numero}`, clave_servidor: 'CLAVE-DEL-SERVIDOR', cliente: { url: 'wss://voz.example.test/sala', secreto_efimero: 'secreto-efimero-ficticio', token_interno: 'TOKEN-INTERNO' } };
  };
  proveedor.cerrar = async (entrada) => {
    proveedor.cierres.push(entrada);
    if (proveedor.fallaCierre) throw new Error('fallo al cerrar secreto');
    return proveedor.sinUso ? {} : { uso: { unidades: proveedor.unidades } };
  };
  return proveedor;
}

async function montar(t, { conServicio = true, proveedor = crearProveedor(), sinProveedor = false, libro = crearLibroIa(), sinEstimador = false, tiempoMaximoMs, duracionMaximaVozMs, vencimientoVozMs } = {}) {
  const h = await hashes();
  const base = { telefono: null, fecha_nacimiento: '1990-01-01', created_at: new Date('2026-01-01T00:00:00.000Z'), updated_at: new Date('2026-01-01T00:00:00.000Z') };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin@example.test', password_hash: h.admin },
    { ...base, id_usuario: '7', rol: 'Usuario', estado: 'activo', nombre_completo: 'Ana Ficticia', correo: 'titular7@example.test', password_hash: h.usuario },
    { ...base, id_usuario: '8', rol: 'Usuario', estado: 'activo', nombre_completo: 'Beto Ficticio', correo: 'titular8@example.test', password_hash: h.usuario }
  ];
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '99' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => [...PERMISOS_CARGA] },
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    listados: {}
  };
  const reloj = { ms: INICIO };
  const ahora = () => new Date(reloj.ms);
  const temporizadores = [];
  const presupuesto = crearPresupuestoAsistentesService({ repositorio: libro.repositorio, enTransaccion: libro.enTransaccion, crearAuditoria: libro.crearAuditoria, ...(sinEstimador ? {} : { estimarCosto: estimadorDePrueba }), ahora, esperar: async () => {} });
  const proveedores = { 'aac-001': async () => null, 'aac-002': async () => null, 'aac-003': async () => null };
  const asistentes = crearAsistentesService({
    proveedores,
    presupuesto,
    limitePorUsuario: crearLimitePorUsuario({ repositorio: libro.repositorio, ahora }),
    registrarEvento: crearRegistroDeEventos({ enTransaccion: libro.enTransaccion, crearAuditoria: libro.crearAuditoria, ahora }),
    ...(sinProveedor ? {} : { proveedorVozTiempoReal: proveedor }),
    ahora,
    programar: (accion, ms) => { const temporizador = { accion, ms, cancelado: false }; temporizadores.push(temporizador); return temporizador; },
    cancelar: (temporizador) => { if (temporizador !== undefined) temporizador.cancelado = true; },
    ...(tiempoMaximoMs === undefined ? {} : { tiempoMaximoMs }),
    ...(duracionMaximaVozMs === undefined ? {} : { duracionMaximaVozMs }),
    ...(vencimientoVozMs === undefined ? {} : { vencimientoVozMs })
  });
  const registros = [];
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  const peticiones = [];
  const fetchOriginal = globalThis.fetch;
  globalThis.fetch = (url, opciones) => { peticiones.push(String(url)); return fetchOriginal(url, opciones); };
  t.after(() => { Object.assign(console, originales); globalThis.fetch = fetchOriginal; });
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, ...(conServicio ? { asistentes } : {}), enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (metodo, ruta, { token, cuerpo, crudo, origen } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method: metodo, headers: { ...(origen ? { Origin: origen } : {}), ...(cuerpo !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciar = async (ruta, correo, contrasena) => (await pedir('POST', ruta, { cuerpo: { correo, contrasena } })).cuerpo.token;
  return {
    pedir, cuentas, proveedor, libro, reloj, temporizadores, registros, peticiones, presupuesto,
    usuario: (id = '7') => iniciar('/api/usuarios/sesion', `titular${id}@example.test`, CLAVE_USUARIO),
    admin: () => iniciar('/api/admin/sesion', 'admin@example.test', CLAVE_ADMIN),
    abrir: (token, asistente = 'aac-001', cuerpo) => m_pedir(pedir, 'POST', SESIONES(asistente), { token, cuerpo }),
    cerrar: (token, id, asistente = 'aac-001') => pedir('DELETE', SESION(id, asistente), { token })
  };
}

const m_pedir = (pedir, metodo, ruta, opciones) => pedir(metodo, ruta, opciones);

const sinEfectos = (m) => [m.proveedor.creaciones.length, m.proveedor.cierres.length, m.libro.filas.length];
const soloLocal = (m) => m.peticiones.every((url) => url.startsWith('http://127.0.0.1:'));

test('sin asistentes inyectado las rutas de voz en tiempo real no existen', async (t) => {
  const m = await montar(t, { conServicio: false });
  const token = await m.usuario();
  assert.deepEqual(resumen(await m.abrir(token)), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await m.cerrar(token, ID_AJENO)), error(404, 'no_encontrado'));
});

test('401 sesion_no_valida sin credencial, con token inválido o de cuenta inactiva, sin tocar el proveedor ni el presupuesto', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  for (const credencial of [undefined, 'a'.repeat(40)]) {
    assert.deepEqual(resumen(await m.abrir(credencial)), error(401, 'sesion_no_valida'));
    assert.deepEqual(resumen(await m.cerrar(credencial, ID_AJENO)), error(401, 'sesion_no_valida'));
  }
  m.cuentas.find((c) => c.id_usuario === '7').estado = 'inactivo';
  assert.deepEqual(resumen(await m.abrir(token)), error(401, 'sesion_no_valida'));
  assert.deepEqual(resumen(await m.cerrar(token, ID_AJENO)), error(401, 'sesion_no_valida'));
  assert.deepEqual(sinEfectos(m), [0, 0, 0]);
  assert.equal(soloLocal(m), true);
});

test('403 sin_permiso para el Administrador (con su sesión o con el rol cambiado) y 400 para un asistente desconocido, sin tocar ningún puerto', async (t) => {
  const m = await montar(t);
  const admin = await m.admin();
  const usuario = await m.usuario();
  assert.deepEqual(resumen(await m.abrir(admin)), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await m.abrir(admin, 'aac-001', { otro: 'x' })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await m.cerrar(admin, ID_AJENO)), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await m.abrir(usuario, 'aac-009')), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await m.abrir(admin, 'aac-009')), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await m.cerrar(usuario, ID_AJENO, 'aac-009')), error(400, 'entrada_invalida'));
  m.cuentas.find((c) => c.id_usuario === '7').rol = 'Administrador';
  assert.deepEqual(resumen(await m.abrir(usuario)), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await m.cerrar(usuario, ID_AJENO)), error(403, 'sin_permiso'));
  assert.deepEqual(sinEfectos(m), [0, 0, 0]);
});

test('el cuerpo del POST es cerrado y vacío: cualquier campo, arreglo o JSON mal formado da 400 sin reservar', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  for (const cuerpo of [{ mensaje: 'x' }, { audio: 'x' }, { asistente: 'aac-002' }, [], [1]]) assert.deepEqual(resumen(await m.abrir(token, 'aac-001', cuerpo)), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await m.pedir('POST', SESIONES(), { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.deepEqual(sinEfectos(m), [0, 0, 0]);
  assert.equal((await m.abrir(token, 'aac-001', {})).estado, 201);
});

test('crea la sesión: 201 con id opaco, vencimiento corto, ruta de conexión y ticket de un solo uso del Backend, sin secretos ni URL del proveedor', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  const r = await m.abrir(token);
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [201, 'no-store']);
  assert.deepEqual(Object.keys(r.cuerpo).sort(), ['asistente', 'cliente', 'id_sesion', 'limites', 'vigente_hasta']);
  assert.match(r.cuerpo.id_sesion, /^[0-9a-f]{32}$/);
  assert.deepEqual([r.cuerpo.asistente, r.cuerpo.vigente_hasta, r.cuerpo.limites], ['aac-001', '2027-01-15T20:05:00.000Z', { duracion_maxima_ms: DURACION_MAXIMA_VOZ_PREDETERMINADA_MS }]);
  assert.deepEqual(Object.keys(r.cuerpo.cliente).sort(), ['ruta', 'ticket']);
  assert.equal(r.cuerpo.cliente.ruta, `/api/asistentes/aac-001/voz/sesiones/${r.cuerpo.id_sesion}/conexion`);
  assert.match(r.cuerpo.cliente.ticket, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(VENCIMIENTO_VOZ_PREDETERMINADO_MS, 300000);
  const texto = JSON.stringify(r.cuerpo);
  for (const prohibido of ['CLAVE-DEL-SERVIDOR', 'TOKEN-INTERNO', 'ref-ficticia', 'token_interno', 'clave_servidor', 'secreto-efimero-ficticio', 'voz.example.test', 'secreto_efimero', 'wss://', 'https://']) assert.equal(texto.includes(prohibido), false, prohibido);

  assert.equal(m.proveedor.creaciones.length, 1);
  const entrada = m.proveedor.creaciones[0];
  assert.deepEqual(Object.keys(entrada).sort(), ['asistente', 'duracionMaximaMs', 'idSesion', 'instrucciones', 'signal', 'vigenteHasta']);
  assert.deepEqual([entrada.idSesion, entrada.asistente, entrada.duracionMaximaMs, entrada.signal instanceof AbortSignal], [r.cuerpo.id_sesion, 'aac-001', 120000, true]);
  assert.equal(/titular7|Ana Ficticia|\b7\b/.test(JSON.stringify({ ...entrada, signal: null })), false);
  assert.deepEqual(m.libro.por('ia_reserva').map((f) => [f.id_usuario, f.detalle.modalidad, f.detalle.asistente, f.detalle.micro]), [['7', 'transcripcion', 'aac-001', 1200000]]);
  assert.deepEqual(m.temporizadores.slice(0, 2).map((x) => [x.ms, x.cancelado]), [[300000, false], [30000, false]]);
  assert.equal(soloLocal(m), true);
});

test('las tres rutas de asistente validan igual; aac-003 abre sesión con instrucciones de contenido aprobado y reserva la transcripción', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  assert.equal((await m.abrir(token, 'aac-002')).estado, 201);
  const otro = await montar(t);
  const tokenOtro = await otro.usuario();
  const soporte = await otro.abrir(tokenOtro, 'aac-003');
  assert.deepEqual([soporte.estado, soporte.cuerpo.asistente, soporte.cuerpo.cliente.ruta], [201, 'aac-003', `/api/asistentes/aac-003/voz/sesiones/${soporte.cuerpo.id_sesion}/conexion`]);
  assert.equal(otro.proveedor.creaciones[0].asistente, 'aac-003');
  assert.equal(otro.proveedor.creaciones[0].instrucciones.includes('contenido aprobado'), true);
  assert.deepEqual(otro.libro.por('ia_reserva').map((f) => [f.detalle.asistente, f.detalle.modalidad]), [['aac-003', 'transcripcion']]);
  assert.deepEqual(resumen(await otro.abrir(tokenOtro, 'aac-003')), error(409, 'sesion_activa'));
  assert.equal((await otro.cerrar(tokenOtro, soporte.cuerpo.id_sesion, 'aac-003')).estado, 200);
});

test('sin proveedor responde 503 asistente_no_configurado sin reservar y sin sesión activa; el cierre también', async (t) => {
  const m = await montar(t, { sinProveedor: true });
  const token = await m.usuario();
  assert.deepEqual(resumen(await m.abrir(token)), error(503, 'asistente_no_configurado'));
  assert.deepEqual(resumen(await m.abrir(token)), error(503, 'asistente_no_configurado'));
  assert.deepEqual(resumen(await m.cerrar(token, ID_AJENO)), error(503, 'asistente_no_configurado'));
  assert.deepEqual([m.libro.filas.length, m.libro.llamadas.length, m.proveedor.creaciones.length], [0, 0, 0]);
});

test('sin estimador del presupuesto responde 503 asistente_no_configurado sin reservar ni llamar al proveedor, y no deja sesión activa', async (t) => {
  const m = await montar(t, { sinEstimador: true });
  const token = await m.usuario();
  for (let i = 0; i < 2; i += 1) assert.deepEqual(resumen(await m.abrir(token)), error(503, 'asistente_no_configurado'));
  assert.deepEqual([m.libro.por('ia_reserva').length, m.proveedor.creaciones.length, m.libro.por('sesion_voz_asistente').length], [0, 0, 0]);
});

test('una sola sesión activa por usuario: la segunda da 409 sesion_activa sin reservar, también en solicitudes simultáneas, y otro usuario no se ve afectado', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  const primera = await m.abrir(token);
  assert.equal(primera.estado, 201);
  assert.deepEqual(resumen(await m.abrir(token)), error(409, 'sesion_activa'));
  assert.deepEqual(resumen(await m.abrir(token, 'aac-002')), error(409, 'sesion_activa'));
  assert.equal(m.libro.por('ia_reserva').length, 1);
  assert.equal((await m.abrir(await m.usuario('8'))).estado, 201);
  assert.equal((await m.cerrar(token, primera.cuerpo.id_sesion)).estado, 200);
  assert.equal((await m.abrir(token)).estado, 201);

  const simultaneo = await montar(t);
  const tokenS = await simultaneo.usuario();
  const respuestas = await Promise.all([simultaneo.abrir(tokenS), simultaneo.abrir(tokenS), simultaneo.abrir(tokenS)]);
  assert.deepEqual(respuestas.map((r) => r.estado).sort(), [201, 409, 409]);
  assert.deepEqual([simultaneo.libro.por('ia_reserva').length, simultaneo.proveedor.creaciones.length], [1, 1]);
});

test('cierre: 200 idempotente que concilia el consumo informado, libera si fue cero y retiene la reserva completa si el proveedor no informa', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  const { id_sesion: id } = (await m.abrir(token)).cuerpo;
  const r = await m.cerrar(token, id);
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo], [200, 'no-store', { id_sesion: id, estado: 'cerrada', idempotente: false }]);
  assert.deepEqual(m.libro.por('ia_consumo').map((f) => f.detalle), [{ id_reserva: m.libro.por('ia_reserva')[0].detalle.id_reserva, modalidad: 'transcripcion', asistente: 'aac-001', micro: 300000, reservado_micro: 1200000, liberado_micro: 900000 }]);
  assert.equal(m.proveedor.cierres.length, 1);
  assert.deepEqual([m.proveedor.cierres[0].idSesion, m.proveedor.cierres[0].referencia], [id, 'ref-ficticia-1']);
  assert.equal(m.temporizadores[0].cancelado, true);
  const repetida = await m.cerrar(token, id);
  assert.deepEqual([repetida.estado, repetida.cuerpo], [200, { id_sesion: id, estado: 'cerrada', idempotente: true }]);
  assert.deepEqual([m.proveedor.cierres.length, m.libro.por('ia_consumo').length, m.libro.por('ia_liberacion').length], [1, 1, 0]);

  const cero = await montar(t, { proveedor: crearProveedor({ unidades: 0 }) });
  const tokenCero = await cero.usuario();
  const idCero = (await cero.abrir(tokenCero)).cuerpo.id_sesion;
  assert.equal((await cero.cerrar(tokenCero, idCero)).estado, 200);
  assert.deepEqual([cero.libro.por('ia_liberacion').map((f) => f.detalle.liberado_micro), cero.libro.por('ia_consumo').length], [[1200000], 0]);

  for (const opciones of [{ sinUso: true }, { fallaCierre: true }]) {
    const sinDato = await montar(t, { proveedor: crearProveedor(opciones) });
    const tokenSin = await sinDato.usuario();
    const idSin = (await sinDato.abrir(tokenSin)).cuerpo.id_sesion;
    assert.equal((await sinDato.cerrar(tokenSin, idSin)).estado, 200, JSON.stringify(opciones));
    assert.deepEqual(sinDato.libro.por('ia_consumo').map((f) => [f.detalle.micro, f.detalle.liberado_micro]), [[1200000, 0]], JSON.stringify(opciones));
  }
});

test('cierres simultáneos de la misma sesión: uno cierra y el otro es idempotente, con una sola llamada al proveedor y una sola conciliación', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  const { id_sesion: id } = (await m.abrir(token)).cuerpo;
  const respuestas = await Promise.all([m.cerrar(token, id), m.cerrar(token, id)]);
  assert.deepEqual(respuestas.map((r) => r.estado), [200, 200]);
  assert.deepEqual(respuestas.map((r) => r.cuerpo.idempotente).sort(), [false, true]);
  assert.deepEqual([m.proveedor.cierres.length, m.libro.por('ia_consumo').length], [1, 1]);
});

test('cierre de una sesión inexistente, ajena o de otro asistente responde 404 igual, y un identificador mal formado 400, sin llamar al proveedor', async (t) => {
  const m = await montar(t);
  const ana = await m.usuario();
  const beto = await m.usuario('8');
  const { id_sesion: id } = (await m.abrir(ana)).cuerpo;
  assert.deepEqual(resumen(await m.cerrar(ana, ID_AJENO)), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await m.cerrar(beto, id)), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await m.cerrar(ana, id, 'aac-002')), error(404, 'no_encontrado'));
  for (const mala of ['abc', 'A'.repeat(32), 'a'.repeat(31), 'a'.repeat(33), '0'.repeat(32).replace(/0$/, 'g')]) assert.deepEqual(resumen(await m.cerrar(ana, mala)), error(400, 'entrada_invalida'), mala);
  assert.deepEqual([m.proveedor.cierres.length, m.libro.por('ia_consumo').length, m.libro.por('ia_liberacion').length], [0, 0, 0]);
  assert.equal((await m.cerrar(ana, id)).estado, 200);
});

test('vencimiento: el temporizador cierra y concilia la sesión; un nuevo POST tras vencer cierra la anterior y crea otra; antes de vencer sigue 409', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  const { id_sesion: id } = (await m.abrir(token)).cuerpo;
  await m.temporizadores[0].accion();
  await new Promise((resolver) => { setImmediate(resolver); });
  assert.deepEqual([m.proveedor.cierres.length, m.libro.por('ia_consumo').length], [1, 1]);
  assert.deepEqual(m.libro.por('sesion_voz_asistente').map((f) => f.detalle.resultado), ['sesion_vencida']);
  const repetida = await m.cerrar(token, id);
  assert.deepEqual([repetida.estado, repetida.cuerpo.idempotente, m.proveedor.cierres.length], [200, true, 1]);

  const lazo = await montar(t);
  const tokenLazo = await lazo.usuario();
  const primera = (await lazo.abrir(tokenLazo)).cuerpo.id_sesion;
  lazo.reloj.ms += 299000;
  assert.deepEqual(resumen(await lazo.abrir(tokenLazo)), error(409, 'sesion_activa'));
  lazo.reloj.ms += 2000;
  const segunda = await lazo.abrir(tokenLazo);
  assert.equal(segunda.estado, 201);
  assert.notEqual(segunda.cuerpo.id_sesion, primera);
  assert.deepEqual([lazo.proveedor.cierres.length, lazo.proveedor.creaciones.length, lazo.libro.por('ia_consumo').length, lazo.temporizadores[0].cancelado], [1, 2, 1, true]);
  assert.deepEqual(lazo.libro.por('sesion_voz_asistente').map((f) => f.detalle.resultado), ['sesion_vencida']);
  assert.equal((await lazo.cerrar(tokenLazo, primera)).cuerpo.idempotente, true);
});

test('la reserva de la sesión lleva su TTL (vigencia más margen) y, si el barrido la consolida antes del cierre, el cierre no duplica el consumo y la sesión se cierra de forma coherente', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  const { id_sesion: id } = (await m.abrir(token)).cuerpo;
  assert.equal(m.libro.por('ia_reserva')[0].detalle.ttl_ms, 360000);
  m.reloj.ms += 359000;
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 0 });
  m.reloj.ms += 2000;
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 1 });
  assert.deepEqual(m.libro.por('ia_consumo').map((f) => [f.detalle.origen, f.detalle.micro, f.detalle.liberado]), [['vencida_conservadora', 1200000, false]]);
  const r = await m.cerrar(token, id);
  assert.deepEqual([r.estado, r.cuerpo.idempotente], [200, false]);
  assert.deepEqual([m.proveedor.cierres.length, m.libro.por('ia_consumo').length, m.libro.por('ia_liberacion').length], [1, 1, 0]);
  assert.equal(m.libro.por('sesion_voz_asistente').length, 1);
  assert.equal((await m.abrir(token)).estado, 201);
  assert.equal(m.libro.por('ia_reserva').length, 2);
});

test('límites configurables: la duración máxima fija la reserva y el vencimiento fija la vigencia', async (t) => {
  const m = await montar(t, { duracionMaximaVozMs: 60000, vencimientoVozMs: 120000 });
  const r = await m.abrir(await m.usuario());
  assert.deepEqual([r.cuerpo.limites, r.cuerpo.vigente_hasta, m.libro.por('ia_reserva')[0].detalle.micro, m.temporizadores[0].ms], [{ duracion_maxima_ms: 60000 }, '2027-01-15T20:02:00.000Z', 600000, 120000]);
});

test('límite por usuario: 20 consultas por hora dan 429 con Retry-After sin reservar; la creación cuenta y los cierres no', async (t) => {
  const lleno = await montar(t);
  for (let i = 0; i < 20; i += 1) lleno.libro.sembrarConsulta('7', '2027-01-15T19:30:00.000Z');
  const tokenLleno = await lleno.usuario();
  const rechazo = await lleno.abrir(tokenLleno);
  assert.deepEqual(resumen(rechazo), error(429, 'demasiadas_solicitudes'));
  assert.equal(Number(rechazo.cabeceras.get('retry-after')) >= 1, true);
  assert.deepEqual([lleno.libro.por('ia_reserva').length, lleno.proveedor.creaciones.length], [0, 0]);
  assert.equal((await lleno.abrir(await lleno.usuario('8'))).estado, 201);

  const m = await montar(t);
  for (let i = 0; i < 18; i += 1) m.libro.sembrarConsulta('7', '2027-01-15T19:30:00.000Z');
  const token = await m.usuario();
  const { id_sesion: id } = (await m.abrir(token)).cuerpo;
  assert.equal((await m.cerrar(token, id)).estado, 200);
  assert.deepEqual([m.libro.por('consulta_asistente').length, m.libro.por('sesion_voz_asistente').length], [19, 1]);
  const segunda = await m.abrir(token);
  assert.equal(segunda.estado, 201);
  assert.equal((await m.cerrar(token, segunda.cuerpo.id_sesion)).estado, 200);
  assert.equal(m.libro.por('consulta_asistente').length, 20);
  assert.deepEqual(resumen(await m.abrir(token)), error(429, 'demasiadas_solicitudes'));
});

test('presupuesto agotado: 429 presupuesto_agotado sin llamar al proveedor ni dejar sesión activa, con evento sin contenido', async (t) => {
  const m = await montar(t);
  m.libro.sembrarConsumo(4500000, '2027-01-10T15:00:00.000Z');
  const token = await m.usuario();
  assert.deepEqual(resumen(await m.abrir(token)), error(429, 'presupuesto_agotado'));
  assert.deepEqual(resumen(await m.abrir(token)), error(429, 'presupuesto_agotado'));
  assert.deepEqual([m.proveedor.creaciones.length, m.libro.por('ia_reserva').length], [0, 0]);
  assert.deepEqual(m.libro.por('consulta_asistente').map((f) => f.detalle), [{ modalidad: 'voz_tiempo_real', asistente: 'aac-001', resultado: 'presupuesto_agotado' }, { modalidad: 'voz_tiempo_real', asistente: 'aac-001', resultado: 'presupuesto_agotado' }]);
});

test('fallo del proveedor, respuesta inválida o tiempo agotado: 503 asistente_no_disponible, reserva liberada, evento de error y sin sesión activa', async (t) => {
  const invalidas = [
    { referencia: '', cliente: { url: 'wss://voz.example.test/sala' } },
    { referencia: ' con espacios ' },
    { referencia: 5 },
    { cliente: { url: 'wss://voz.example.test/sala' } },
    null
  ];
  const casos = [{ falla: true }, ...invalidas.map((respuesta) => ({ respuesta: respuesta ?? undefined, ...(respuesta === null ? { falla: true } : {}) }))];
  for (const opciones of casos) {
    const m = await montar(t, { proveedor: crearProveedor(opciones) });
    const token = await m.usuario();
    assert.deepEqual(resumen(await m.abrir(token)), error(503, 'asistente_no_disponible'), JSON.stringify(opciones));
    assert.deepEqual([m.libro.por('ia_reserva').length, m.libro.por('ia_liberacion').length, m.libro.por('ia_consumo').length], [1, 1, 0], JSON.stringify(opciones));
    assert.deepEqual(m.libro.por('consulta_asistente').map((f) => f.detalle.resultado), ['error_proveedor'], JSON.stringify(opciones));
    m.proveedor.falla = false;
    m.proveedor.respuesta = undefined;
    assert.equal((await m.abrir(token)).estado, 201, JSON.stringify(opciones));
    assert.equal(m.registros.some((linea) => /secreto|SELECT/.test(linea)), false);
  }
  const colgado = await montar(t, { proveedor: crearProveedor({ colgado: true }), tiempoMaximoMs: 20 });
  assert.deepEqual(resumen(await colgado.abrir(await colgado.usuario())), error(503, 'asistente_no_disponible'));
  assert.deepEqual([colgado.libro.por('ia_liberacion').length, colgado.proveedor.creaciones[0].signal.aborted], [1, true]);
});

test('cualquier campo de cliente que devuelva el proveedor se ignora: la respuesta solo lleva la ruta del Backend y el ticket', async (t) => {
  const m = await montar(t, { proveedor: crearProveedor({ respuesta: { referencia: 'ref-parcial', cliente: { url: 'http://x.example.test', secreto_efimero: 'ek-no-debe-salir' } } }) });
  const r = await m.abrir(await m.usuario());
  assert.equal(r.estado, 201);
  assert.deepEqual(Object.keys(r.cuerpo.cliente).sort(), ['ruta', 'ticket']);
  assert.equal(JSON.stringify(r.cuerpo).includes('ek-no-debe-salir') || JSON.stringify(r.cuerpo).includes('x.example.test'), false);
});

test('si falla el registro del evento de creación responde 503 no_disponible, cierra al proveedor, libera la reserva y no deja sesión activa', async (t) => {
  const libro = crearLibroIa({ fallos: { auditar: (datos) => datos.accion === 'consulta_asistente' } });
  const m = await montar(t, { libro });
  const token = await m.usuario();
  assert.deepEqual(resumen(await m.abrir(token)), error(503, 'no_disponible'));
  assert.deepEqual([m.proveedor.cierres.length, libro.por('ia_liberacion').length, libro.por('consulta_asistente').length], [1, 1, 0]);
  m.libro.filas.length = 0;
  assert.deepEqual(resumen(await m.abrir(token)), error(503, 'no_disponible'));
});

test('privacidad: la auditoría de la sesión solo lleva modalidad, asistente, resultado y números, sin secretos, URL, referencia, instrucciones ni contenido', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  const { id_sesion: id } = (await m.abrir(token)).cuerpo;
  await m.cerrar(token, id);
  const eventos = [...m.libro.por('consulta_asistente'), ...m.libro.por('sesion_voz_asistente')];
  assert.deepEqual(eventos.map((f) => [f.accion, f.entidad, f.id_usuario, f.id_registro, f.detalle]), [
    ['consulta_asistente', 'ia', '7', null, { modalidad: 'voz_tiempo_real', asistente: 'aac-001', resultado: 'sesion_creada', estimado: 120000 }],
    ['sesion_voz_asistente', 'ia', '7', null, { modalidad: 'voz_tiempo_real', asistente: 'aac-001', resultado: 'sesion_cerrada', estimado: 120000, real: 30000 }]
  ]);
  const texto = JSON.stringify([m.libro.filas, m.registros]);
  for (const prohibido of ['secreto-efimero', 'voz.example.test', 'ref-ficticia', 'CLAVE-DEL-SERVIDOR', 'TOKEN-INTERNO', 'Eres el asistente', 'titular7', id]) assert.equal(texto.includes(prohibido), false, prohibido);
  assert.equal(soloLocal(m), true);
});

test('CORS: la ruta de sesiones admite POST y DELETE desde el origen de la app y no otros orígenes', async (t) => {
  const m = await montar(t);
  const pre = await m.pedir('OPTIONS', SESIONES(), { origen: 'https://localhost' });
  assert.deepEqual([pre.estado, pre.cabeceras.get('access-control-allow-origin'), pre.cabeceras.get('access-control-allow-methods')], [204, 'https://localhost', 'POST,DELETE']);
  assert.equal((await m.pedir('OPTIONS', SESIONES(), { origen: 'https://otro.example.test' })).cabeceras.get('access-control-allow-origin'), null);
  for (const metodo of ['GET', 'PUT', 'PATCH']) assert.equal((await m.pedir(metodo, SESIONES(), { token: await m.usuario() })).estado, 404, metodo);
});

test('el servicio valida sus puertos y el código fuente no conecta con OpenAI, no lee variables de entorno ni hace llamadas de red; el arranque no inyecta proveedor', async () => {
  const proveedores = { 'aac-001': async () => null, 'aac-002': async () => null, 'aac-003': async () => null };
  for (const cambio of [{ proveedorVozTiempoReal: {} }, { proveedorVozTiempoReal: { crearSesion: async () => ({}) } }, { vencimientoVozMs: 0 }, { duracionMaximaVozMs: 0 }, { vencimientoVozMs: 1.5 }, { ahora: 5 }, { programar: 5 }, { cancelar: 5 }, { generarIdSesion: 5 }]) assert.throws(() => crearAsistentesService({ proveedores, ...cambio }), TypeError, JSON.stringify(Object.keys(cambio)));
  const actor = { id_usuario: '7', rol: 'Usuario' };
  const sinReserva = crearAsistentesService({ proveedores, proveedorVozTiempoReal: crearProveedor(), generarIdSesion: () => 'no-valido', presupuesto: { reservar: async () => ({ reservado: true, id: 'x' }), conciliar: async () => {}, liberar: async () => {} } });
  await assert.rejects(sinReserva.abrirSesionVoz(actor, 'aac-001'), { estado: 503, codigo: 'no_disponible' });
  await assert.rejects(sinReserva.abrirSesionVoz(actor, 'aac-001', { x: 1 }), { estado: 400, codigo: 'entrada_invalida' });
  await assert.rejects(sinReserva.abrirSesionVoz({ id_usuario: '07', rol: 'Usuario' }, 'aac-001'), { estado: 401 });
  const malPresupuesto = crearAsistentesService({ proveedores, proveedorVozTiempoReal: crearProveedor(), presupuesto: { reservar: async () => 'si', conciliar: async () => {}, liberar: async () => {} } });
  await assert.rejects(malPresupuesto.abrirSesionVoz(actor, 'aac-001'), { estado: 503, codigo: 'no_disponible' });
  await assert.rejects(malPresupuesto.abrirSesionVoz(actor, 'aac-001'), { estado: 503, codigo: 'no_disponible' });
  const fuentes = await Promise.all(['../src/services/asistentesService.js', '../src/controllers/asistentesController.js', '../src/routes/asistentesRoutes.js'].map((ruta) => readFile(new URL(ruta, import.meta.url), 'utf8')));
  for (const fuente of fuentes) assert.equal(/from 'openai|require\('openai|process\.env|OPENAI_|fetch\(|https?:\/\/|api[_-]?key|sequelize|node:http|node:net|WebSocket/i.test(fuente), false);
  const arranque = await readFile(new URL('../scripts/arranqueServidor.js', import.meta.url), 'utf8');
  assert.equal(/proveedorVozTiempoReal|crearSesion|estimarCosto/.test(arranque), false);
});
