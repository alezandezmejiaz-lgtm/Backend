import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import express from 'express';
import { decodeJwt, jwtVerify } from 'jose';
import PushNotifications from '@pusher/push-notifications-server';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { crearGestionPedidoService } from '../src/services/pedidoGestionService.js';
import { TIEMPO_MAXIMO_PUSH_MS, TITULO_PUSH, armarCargaPush, calcularBeamsId, crearPushBeams, crearPushBeamsDesdeEntorno } from '../src/services/pushBeamsService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { pagoBase, pedidoBase } from './dobles/confirmacionDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const INSTANCIA = '11111111-2222-3333-4444-555555555555';
const CLAVE_BEAMS = 'clave-beams-ficticia-de-prueba';
const RUTA_USUARIO = '/api/notificaciones/beams-token';
const RUTA_ADMIN = '/api/admin/notificaciones/beams-token';

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));
const error = (estado, codigo) => [estado, { error: codigo }];
const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const esperado = (rol, id) => `${rol === 'Usuario' ? 'u' : 'a'}${createHmac('sha256', CLAVE_BEAMS).update(`${rol}:${id}`).digest('hex').slice(0, 32)}`;

function vigilarRed(t) {
  const intentos = [];
  const originales = { fetch: globalThis.fetch, http: http.request, https: https.request, conectar: net.Socket.prototype.connect, readFileSync: fs.readFileSync, openSync: fs.openSync };
  globalThis.fetch = (...argumentos) => { intentos.push(['fetch', String(argumentos[0])]); throw new Error('red prohibida'); };
  http.request = (...argumentos) => { intentos.push(['http', String(argumentos[0]?.host ?? argumentos[0])]); throw new Error('red prohibida'); };
  https.request = (...argumentos) => { intentos.push(['https', String(argumentos[0]?.host ?? argumentos[0])]); throw new Error('red prohibida'); };
  net.Socket.prototype.connect = function conectar() { intentos.push(['socket']); throw new Error('red prohibida'); };
  t.after(() => { globalThis.fetch = originales.fetch; http.request = originales.http; https.request = originales.https; net.Socket.prototype.connect = originales.conectar; });
  return intentos;
}

function crearClienteFalso({ falla = false, colgado = false, sinPublicar = false } = {}) {
  const llamadas = { token: [], publicaciones: [], opciones: null };
  const crearCliente = (opciones) => {
    llamadas.opciones = opciones;
    return {
      generateToken: (id) => { llamadas.token.push(id); return { token: `token-ficticio-${id}` }; },
      publishToUsers: sinPublicar ? undefined : async (usuarios, carga) => { llamadas.publicaciones.push({ usuarios, carga }); if (colgado) return new Promise(() => {}); if (falla) throw new Error('fallo del proveedor con datos secretos'); return { publishId: 'x' }; }
    };
  };
  return { crearCliente, llamadas };
}

test('identificador opaco: prefijo de rol más 32 hexadecimales de HMAC-SHA256 con la clave de Beams sobre «rol:id»; determinista, distinto por rol y usuario y sin datos reales', () => {
  const usuario = calcularBeamsId({ claveSecreta: CLAVE_BEAMS, rol: 'Usuario', idUsuario: '7' });
  const admin = calcularBeamsId({ claveSecreta: CLAVE_BEAMS, rol: 'Administrador', idUsuario: '7' });
  assert.match(usuario, /^u[0-9a-f]{32}$/);
  assert.match(admin, /^a[0-9a-f]{32}$/);
  assert.deepEqual([usuario, admin], [esperado('Usuario', '7'), esperado('Administrador', '7')]);
  assert.equal(usuario.slice(1) === admin.slice(1), false);
  assert.equal(calcularBeamsId({ claveSecreta: CLAVE_BEAMS, rol: 'Usuario', idUsuario: '7' }), usuario);
  assert.notEqual(calcularBeamsId({ claveSecreta: CLAVE_BEAMS, rol: 'Usuario', idUsuario: '8' }), usuario);
  assert.notEqual(calcularBeamsId({ claveSecreta: `${CLAVE_BEAMS}x`, rol: 'Usuario', idUsuario: '7' }), usuario);
  assert.equal(usuario.length, 33);
  for (const entrada of [{ claveSecreta: '', rol: 'Usuario', idUsuario: '7' }, { claveSecreta: undefined, rol: 'Usuario', idUsuario: '7' }, { claveSecreta: CLAVE_BEAMS, rol: 'Otro', idUsuario: '7' }, { claveSecreta: CLAVE_BEAMS, rol: 'Usuario', idUsuario: '07' }, { claveSecreta: CLAVE_BEAMS, rol: 'Usuario', idUsuario: 7 }, { claveSecreta: CLAVE_BEAMS, rol: 'Usuario', idUsuario: 'a@b.test' }, undefined]) assert.throws(() => calcularBeamsId(entrada), TypeError, JSON.stringify(entrada));
});

test('sin credenciales todo queda desactivado y sin red: no se crea cliente, el token da 503 push_no_configurado y notificar es un no-op', async (t) => {
  const intentos = vigilarRed(t);
  const { crearCliente, llamadas } = crearClienteFalso();
  for (const credenciales of [{}, { instanceId: INSTANCIA }, { secretKey: CLAVE_BEAMS }, { instanceId: '', secretKey: CLAVE_BEAMS }, { instanceId: INSTANCIA, secretKey: '' }, { instanceId: 5, secretKey: CLAVE_BEAMS }, { instanceId: INSTANCIA, secretKey: 5 }, { instanceId: '../otro/host', secretKey: CLAVE_BEAMS }, { instanceId: 'a'.repeat(101), secretKey: CLAVE_BEAMS }, { instanceId: 'host.malicioso.com', secretKey: CLAVE_BEAMS }]) {
    const push = crearPushBeams({ ...credenciales, crearCliente });
    assert.equal(push.configurado, false, JSON.stringify(credenciales));
    assert.throws(() => push.generarToken({ rol: 'Usuario', idUsuario: '7' }), (e) => e.estado === 503 && e.codigo === 'push_no_configurado');
    assert.equal(await push.notificar({ tipo: 'pedido_nuevo', codigo: 'PED-1', destinatarios: ['1'] }), undefined);
    assert.deepEqual(push.estadisticas(), { publicados: 0, fallidos: 0, tiempo_agotado: 0 });
  }
  assert.deepEqual([llamadas.opciones, intentos], [null, []]);
  const sinEntorno = crearPushBeamsDesdeEntorno({});
  assert.deepEqual([sinEntorno.configurado, await sinEntorno.notificar({ tipo: 'pedido_nuevo', destinatarios: ['1'] })], [false, undefined]);
  assert.equal(crearPushBeamsDesdeEntorno(undefined, { crearCliente }).configurado === crearPushBeamsDesdeEntorno(process.env).configurado, true);
  assert.deepEqual(intentos, []);
});

test('el entorno se lee solo por las dos variables nombradas y nunca desde archivos: ninguna lectura de .env y ninguna fuga de la clave', async (t) => {
  const lecturas = [];
  const originalLeer = fs.readFileSync;
  fs.readFileSync = (...argumentos) => { lecturas.push(String(argumentos[0])); return originalLeer(...argumentos); };
  t.after(() => { fs.readFileSync = originalLeer; });
  const { crearCliente, llamadas } = crearClienteFalso();
  const push = crearPushBeamsDesdeEntorno({ PUSHER_BEAMS_INSTANCE_ID: INSTANCIA, PUSHER_BEAMS_SECRET_KEY: CLAVE_BEAMS, OTRA: 'x' }, { crearCliente });
  assert.deepEqual([push.configurado, llamadas.opciones], [true, { instanceId: INSTANCIA, secretKey: CLAVE_BEAMS }]);
  assert.equal(lecturas.some((ruta) => /\.env/.test(ruta)), false);
  const fuente = await readFile(new URL('../src/services/pushBeamsService.js', import.meta.url), 'utf8');
  assert.equal(/readFile|readFileSync|dotenv|loadEnvFile|['"`][^'"`\n]*\.env['"`]/.test(fuente), false);
  assert.equal(fuente.includes(CLAVE_BEAMS) || fuente.includes(INSTANCIA), false);
  const arranque = await readFile(new URL('../scripts/arranqueServidor.js', import.meta.url), 'utf8');
  assert.equal(/process\.env\.PUSHER|\.env['"]/.test(arranque), false);
  assert.equal(/crearPushBeamsDesdeEntorno\(entorno\)/.test(arranque), true);
  assert.equal(JSON.stringify(push.estadisticas()).includes(CLAVE_BEAMS), false);
});

const AHORA = 1800000000;
const decodificar = (parte) => JSON.parse(Buffer.from(parte, 'base64url').toString('utf8'));

test('el token se firma localmente con HS256 y iat retrasado 60 s: cabecera, claims iss/sub/iat/exp, firma verificable con createHmac y sub igual a calcularBeamsId', async (t) => {
  const intentos = vigilarRed(t);
  const push = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, ahoraSegundos: () => AHORA });
  const { token } = push.generarToken({ rol: 'Usuario', idUsuario: '7' });
  const [cabecera, cuerpo, firma, sobrante] = token.split('.');
  assert.equal(sobrante, undefined);
  assert.deepEqual(decodificar(cabecera), { alg: 'HS256', typ: 'JWT' });
  assert.equal(firma, createHmac('sha256', CLAVE_BEAMS).update(`${cabecera}.${cuerpo}`).digest('base64url'));
  assert.equal(/[=+/]/.test(token), false);
  assert.deepEqual(decodificar(cuerpo), { iat: AHORA - 60, exp: AHORA - 60 + 86400, iss: `https://${INSTANCIA}.pushnotifications.pusher.com`, sub: calcularBeamsId({ claveSecreta: CLAVE_BEAMS, rol: 'Usuario', idUsuario: '7' }) });
  assert.equal(decodificar(cuerpo).sub, esperado('Usuario', '7'));
  assert.deepEqual(intentos, []);
});

test('el token tolera el desfase de reloj: con el reloj inyectado el iat queda 60 s atrás, el reloj por defecto usa la hora actual y un reloj no válido se rechaza', () => {
  const atrasado = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, ahoraSegundos: () => AHORA });
  const carga = decodeJwt(atrasado.generarToken({ rol: 'Administrador', idUsuario: '1' }).token);
  assert.deepEqual([carga.iat, carga.exp, carga.exp - carga.iat], [AHORA - 60, AHORA - 60 + 86400, 86400]);
  const antes = Math.floor(Date.now() / 1000);
  const real = decodeJwt(crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS }).generarToken({ rol: 'Usuario', idUsuario: '7' }).token);
  const despues = Math.floor(Date.now() / 1000);
  assert.equal(real.iat >= antes - 60 && real.iat <= despues - 60, true);
  assert.throws(() => crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, ahoraSegundos: 5 }), TypeError);
  for (const reloj of [() => 'x', () => 1.5, () => undefined, () => NaN]) assert.throws(() => crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, ahoraSegundos: reloj }).generarToken({ rol: 'Usuario', idUsuario: '7' }), TypeError);
});

test('el formato es compatible con el del SDK real: misma cabecera, mismo orden y tipo de claims y misma duración, salvo el iat; ambos se verifican con la misma clave', async (t) => {
  const intentos = vigilarRed(t);
  const sdk = new PushNotifications({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS });
  const beamsId = esperado('Usuario', '7');
  const relojOriginal = Date.now;
  t.after(() => { Date.now = relojOriginal; });
  Date.now = () => AHORA * 1000;
  const { token: delSdk } = sdk.generateToken(beamsId);
  Date.now = relojOriginal;
  const propio = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, ahoraSegundos: () => AHORA }).generarToken({ rol: 'Usuario', idUsuario: '7' }).token;
  const [cabeceraSdk, cuerpoSdk] = delSdk.split('.').slice(0, 2).map(decodificar);
  const [cabeceraPropia, cuerpoPropio] = propio.split('.').slice(0, 2).map(decodificar);
  assert.deepEqual(cabeceraPropia, cabeceraSdk);
  assert.deepEqual(Object.keys(cuerpoPropio), Object.keys(cuerpoSdk));
  assert.deepEqual({ ...cuerpoPropio, iat: 0, exp: 0 }, { ...cuerpoSdk, iat: 0, exp: 0 });
  assert.equal(cuerpoSdk.iat, AHORA);
  assert.equal(cuerpoPropio.iat, cuerpoSdk.iat - 60);
  assert.equal(cuerpoPropio.exp - cuerpoPropio.iat, cuerpoSdk.exp - cuerpoSdk.iat);
  assert.equal(delSdk.split('.')[0], propio.split('.')[0]);
  for (const token of [delSdk, propio]) await jwtVerify(token, new TextEncoder().encode(CLAVE_BEAMS), { algorithms: ['HS256'], issuer: cuerpoSdk.iss, subject: beamsId, currentDate: new Date((AHORA + 1) * 1000) });
  assert.deepEqual(intentos, []);
});

test('el token firmado localmente: sub igual al identificador opaco, emisor de la instancia, HS256 con la clave de Beams y vigencia de 24 horas', async (t) => {
  const intentos = vigilarRed(t);
  const push = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS });
  assert.equal(push.configurado, true);
  const { token } = push.generarToken({ rol: 'Usuario', idUsuario: '7' });
  const carga = decodeJwt(token);
  assert.equal(carga.sub, esperado('Usuario', '7'));
  assert.equal(carga.iss, `https://${INSTANCIA}.pushnotifications.pusher.com`);
  assert.equal(carga.exp - carga.iat, 86400);
  const verificado = await jwtVerify(token, new TextEncoder().encode(CLAVE_BEAMS), { algorithms: ['HS256'], issuer: carga.iss, subject: carga.sub });
  assert.equal(verificado.payload.sub, carga.sub);
  assert.equal(JSON.stringify(carga).includes('"7"') || /correo|@|nombre/.test(JSON.stringify(carga)), false);
  assert.equal(decodeJwt(push.generarToken({ rol: 'Administrador', idUsuario: '7' }).token).sub, esperado('Administrador', '7'));
  assert.deepEqual(Object.keys(push.generarToken({ rol: 'Usuario', idUsuario: '7' })), ['token']);
  assert.throws(() => push.generarToken({ rol: 'Usuario', idUsuario: 'x' }), TypeError);
  assert.deepEqual(intentos, []);
});

async function montar(t, { conPush = true, configurado = true, permisos = [...PERMISOS_CARGA] } = {}) {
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
    permisos: { codigosDeRol: async () => permisos },
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    listados: {},
    notificaciones: { listar: async () => ({ filas: [], total: 0 }), leerPropia: async () => null, marcarLeida: async () => 0, marcarTodas: async () => 0, eliminarPropia: async () => 0 }
  };
  const push = crearPushBeams(configurado ? { instanceId: INSTANCIA, secretKey: CLAVE_BEAMS } : {});
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, ...(conPush ? { push } : {}), enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (metodo, ruta, { token, cuerpo, origen } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method: metodo, headers: { ...(origen ? { Origin: origen } : {}), ...(cuerpo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciar = async (ruta, correo, contrasena) => (await pedir('POST', ruta, { cuerpo: { correo, contrasena } })).cuerpo.token;
  return { pedir, usuario: (id = '7') => iniciar('/api/usuarios/sesion', `titular${id}@example.test`, CLAVE_USUARIO), admin: () => iniciar('/api/admin/sesion', 'admin@example.test', CLAVE_ADMIN) };
}

test('GET /api/notificaciones/beams-token: 200 {token} con sub opaco y determinista por usuario, sin caché y sin datos personales; usuarios distintos reciben identificadores distintos', async (t) => {
  const m = await montar(t);
  const uno = await m.pedir('GET', RUTA_USUARIO, { token: await m.usuario('7') });
  assert.deepEqual([uno.estado, uno.cabeceras.get('cache-control'), Object.keys(uno.cuerpo)], [200, 'no-store', ['token']]);
  const sub = decodeJwt(uno.cuerpo.token).sub;
  assert.equal(sub, esperado('Usuario', '7'));
  const otra = await m.pedir('GET', RUTA_USUARIO, { token: await m.usuario('7') });
  assert.equal(decodeJwt(otra.cuerpo.token).sub, sub);
  const otro = await m.pedir('GET', RUTA_USUARIO, { token: await m.usuario('8') });
  assert.equal(decodeJwt(otro.cuerpo.token).sub, esperado('Usuario', '8'));
  assert.equal(/titular|Ana|@/.test(JSON.stringify([uno.cuerpo, decodeJwt(uno.cuerpo.token)])), false);
});

test('GET /api/admin/notificaciones/beams-token: sesión de Administrador, prefijo a y claim distinto del de un Usuario con el mismo identificador', async (t) => {
  const m = await montar(t);
  const r = await m.pedir('GET', RUTA_ADMIN, { token: await m.admin() });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), decodeJwt(r.cuerpo.token).sub], [200, 'no-store', esperado('Administrador', '1')]);
  assert.equal(decodeJwt(r.cuerpo.token).sub.startsWith('a'), true);
  const usuario = await m.pedir('GET', RUTA_USUARIO, { token: await m.usuario('7') });
  assert.equal(decodeJwt(usuario.cuerpo.token).sub.startsWith('u'), true);
});

test('sin credenciales las dos rutas responden 503 push_no_configurado sin caché; sin sesión 401; con la sesión del otro rol no se emite token; solo GET', async (t) => {
  const sin = await montar(t, { configurado: false });
  assert.deepEqual(resumen(await sin.pedir('GET', RUTA_USUARIO, { token: await sin.usuario() })), error(503, 'push_no_configurado'));
  assert.deepEqual(resumen(await sin.pedir('GET', RUTA_ADMIN, { token: await sin.admin() })), error(503, 'push_no_configurado'));
  assert.equal((await sin.pedir('GET', RUTA_USUARIO, { token: await sin.usuario() })).cabeceras.get('cache-control'), 'no-store');
  const sinOpcion = await montar(t, { conPush: false });
  assert.deepEqual(resumen(await sinOpcion.pedir('GET', RUTA_USUARIO, { token: await sinOpcion.usuario() })), error(503, 'push_no_configurado'));
  const m = await montar(t);
  const usuario = await m.usuario();
  const admin = await m.admin();
  for (const token of [undefined, 'a'.repeat(40)]) for (const ruta of [RUTA_USUARIO, RUTA_ADMIN]) assert.deepEqual(resumen(await m.pedir('GET', ruta, { token })), error(401, 'sesion_no_valida'), ruta);
  assert.equal([401, 403].includes((await m.pedir('GET', RUTA_USUARIO, { token: admin })).estado), true);
  assert.deepEqual(resumen(await m.pedir('GET', RUTA_ADMIN, { token: usuario })), error(401, 'sesion_no_valida'));
  for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) for (const ruta of [RUTA_USUARIO, RUTA_ADMIN]) assert.equal((await m.pedir(metodo, ruta, { token: ruta === RUTA_ADMIN ? admin : usuario, cuerpo: {} })).estado, metodo === 'DELETE' && ruta === RUTA_USUARIO ? 400 : 404, `${metodo} ${ruta}`);
  assert.equal((await m.pedir('GET', '/api/notificaciones', { token: usuario })).estado, 200);
});

test('CORS: la ruta de token admite GET desde el origen de la app y no desde otros orígenes', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  const propio = await m.pedir('GET', RUTA_USUARIO, { token, origen: 'https://localhost' });
  assert.deepEqual([propio.cabeceras.get('access-control-allow-origin'), /GET/.test(propio.cabeceras.get('access-control-allow-methods'))], ['https://localhost', true]);
  const ajeno = await m.pedir('GET', RUTA_USUARIO, { token, origen: 'https://otro.example.test' });
  assert.equal(ajeno.cabeceras.get('access-control-allow-origin'), null);
});

test('carga mínima: título genérico, cuerpo con el tipo de aviso y, solo si existe, el código del pedido; nada de importes, motivos, nombres ni comprobantes', () => {
  assert.deepEqual(armarCargaPush({ tipo: 'pedido_confirmado', codigo: 'PED-AB12CD' }), { web: { notification: { title: TITULO_PUSH, body: 'Pedido confirmado PED-AB12CD' } }, fcm: { notification: { title: TITULO_PUSH, body: 'Pedido confirmado PED-AB12CD' } } });
  assert.equal(TITULO_PUSH, 'Licorería Junín Currinchero');
  assert.equal(armarCargaPush({ tipo: 'pedido_nuevo' }).web.notification.body, 'Pedido nuevo');
  assert.equal(armarCargaPush({ tipo: 'pago_rechazado', codigo: null }).fcm.notification.body, 'Pago rechazado');
  for (const codigo of ['PED 1', 'ped<script>', 'a'.repeat(41), '', 5, 'correo@example.test', 'Ana Ficticia']) assert.equal(armarCargaPush({ tipo: 'pedido_entregado', codigo }).web.notification.body, 'Pedido entregado', String(codigo));
  assert.equal(armarCargaPush({ tipo: 'tipo_inventado', codigo: 'PED-1' }).web.notification.body, 'Tienes un aviso nuevo PED-1');
  assert.equal(armarCargaPush({ tipo: '__proto__' }).web.notification.body, 'Tienes un aviso nuevo');
  assert.equal(armarCargaPush().web.notification.body, 'Tienes un aviso nuevo');
  const carga = armarCargaPush({ tipo: 'pago_confirmado', codigo: 'PED-1', total: '31.00', motivo: 'secreto', nombre: 'Ana' });
  assert.equal(/31|secreto|Ana|comprobante|monto/.test(JSON.stringify(carga)), false);
  assert.deepEqual(Object.keys(carga).sort(), ['fcm', 'web']);
});

test('publicación: publishToUsers con los identificadores opacos del rol del aviso, sin ids reales, sin duplicados ni inválidos; pedido_nuevo va a administradores y el resto al titular', async () => {
  const { crearCliente, llamadas } = crearClienteFalso();
  const push = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente });
  await push.notificar({ tipo: 'pedido_nuevo', codigo: 'PED-9', destinatarios: ['1', '2', '1', 'x', 5, '07', null] });
  await push.notificar({ tipo: 'pedido_confirmado', codigo: 'PED-9', destinatarios: ['7'] });
  assert.deepEqual(llamadas.publicaciones.map((p) => p.usuarios), [[esperado('Administrador', '1'), esperado('Administrador', '2')], [esperado('Usuario', '7')]]);
  assert.deepEqual(llamadas.publicaciones[0].carga, armarCargaPush({ tipo: 'pedido_nuevo', codigo: 'PED-9' }));
  assert.equal(/"1"|"2"|"7"|titular|@/.test(JSON.stringify(llamadas.publicaciones)), false);
  await push.notificar({ tipo: 'pedido_nuevo', destinatarios: [] });
  await push.notificar({ tipo: 'pedido_nuevo', destinatarios: ['x'] });
  await push.notificar({ tipo: 'pedido_nuevo', destinatarios: 'no-lista' });
  await push.notificar();
  assert.equal(llamadas.publicaciones.length, 2);
  assert.deepEqual(push.estadisticas(), { publicados: 2, fallidos: 0, tiempo_agotado: 0 });
  const muchos = Array.from({ length: 150 }, (_, i) => String(i + 1));
  await push.notificar({ tipo: 'pedido_nuevo', destinatarios: muchos });
  assert.equal(llamadas.publicaciones.at(-1).usuarios.length, 100);
  assert.throws(() => crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente: () => ({}) }), TypeError);
  assert.throws(() => crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente: 5 }), TypeError);
  assert.throws(() => crearPushBeams({ tiempoMaximoMs: 0 }), TypeError);
  assert.equal(TIEMPO_MAXIMO_PUSH_MS, 5000);
});

test('avisos de soporte: soporte_nueva va a los administradores, soporte_respuesta y soporte_resuelta al titular, con el texto del tipo y sin código ni contenido de la solicitud', async () => {
  const { crearCliente, llamadas } = crearClienteFalso();
  const push = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente });
  await push.notificar({ tipo: 'soporte_nueva', destinatarios: ['1', '2'] });
  await push.notificar({ tipo: 'soporte_respuesta', destinatarios: ['7'] });
  await push.notificar({ tipo: 'soporte_resuelta', destinatarios: ['7'] });
  assert.deepEqual(llamadas.publicaciones.map((p) => p.usuarios), [[esperado('Administrador', '1'), esperado('Administrador', '2')], [esperado('Usuario', '7')], [esperado('Usuario', '7')]]);
  assert.deepEqual(llamadas.publicaciones.map((p) => p.carga.web.notification.body), ['Solicitud de soporte nueva', 'Respuesta de soporte', 'Solicitud de soporte resuelta']);
  assert.equal(/asunto|descripcion|mensaje/i.test(JSON.stringify(llamadas.publicaciones.map((p) => p.carga))), false);
});

test('un fallo del proveedor o un tiempo agotado se tragan, se cuentan y nunca rechazan ni dejan temporizadores; el evento técnico no lleva datos', async () => {
  const eventos = [];
  const fallo = crearClienteFalso({ falla: true });
  const pushFallo = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente: fallo.crearCliente, alFallar: (codigo) => eventos.push(codigo) });
  assert.equal(await pushFallo.notificar({ tipo: 'pedido_nuevo', codigo: 'PED-1', destinatarios: ['1'] }), undefined);
  const colgado = crearClienteFalso({ colgado: true });
  const pushColgado = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente: colgado.crearCliente, tiempoMaximoMs: 30, alFallar: (codigo) => eventos.push(codigo) });
  const inicio = Date.now();
  assert.equal(await pushColgado.notificar({ tipo: 'pedido_nuevo', codigo: 'PED-1', destinatarios: ['1'] }), undefined);
  assert.equal(Date.now() - inicio < 2000, true);
  const sinMetodo = crearClienteFalso({ sinPublicar: true });
  assert.throws(() => crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente: sinMetodo.crearCliente }), TypeError);
  assert.deepEqual([pushFallo.estadisticas(), pushColgado.estadisticas()], [{ publicados: 0, fallidos: 1, tiempo_agotado: 0 }, { publicados: 0, fallidos: 0, tiempo_agotado: 1 }]);
  assert.deepEqual(eventos, ['fallidos', 'tiempo_agotado']);
  const rompeEvento = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente: fallo.crearCliente, alFallar: () => { throw new Error('boom'); } });
  assert.equal(await rompeEvento.notificar({ tipo: 'pedido_nuevo', destinatarios: ['1'] }), undefined);
  const sincronico = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente: () => ({ generateToken: () => ({ token: 'x' }), publishToUsers: () => { throw new Error('síncrono'); } }) });
  assert.equal(await sincronico.notificar({ tipo: 'pedido_nuevo', destinatarios: ['1'] }), undefined);
  assert.equal(sincronico.estadisticas().fallidos, 1);
  const registros = [];
  const original = console.log;
  console.log = (...partes) => registros.push(partes.join(' '));
  try {
    const porEntorno = crearPushBeamsDesdeEntorno({ PUSHER_BEAMS_INSTANCE_ID: INSTANCIA, PUSHER_BEAMS_SECRET_KEY: CLAVE_BEAMS }, { crearCliente: fallo.crearCliente });
    await porEntorno.notificar({ tipo: 'pedido_nuevo', codigo: 'PED-SECRETO', destinatarios: ['1'] });
  } finally {
    console.log = original;
  }
  assert.deepEqual(registros, ['Fallo de push: fallidos']);
});

function crearAlmacenEntrega({ fallos = {} } = {}) {
  let bd = { pedido: { ...pedidoBase(), estado: 'preparado' }, pago: { ...pagoBase(), estado: 'confirmado' }, historial: [], auditorias: [], notificaciones: [] };
  let copia = null;
  let actual = null;
  const repositorio = {
    async bloquearPedido(id, t) { return copia.pedido.id_pedido === id ? { ...copia.pedido } : null; },
    async leerPagoPedido() { return { ...copia.pago }; },
    async actualizarEstadoPedido(id, desde, hacia) { if (copia.pedido.estado !== desde) return 0; copia.pedido.estado = hacia; return 1; },
    async crearHistorial(datos) { copia.historial.push(datos); },
    async crearAuditoria(datos) { copia.auditorias.push(datos); },
    async crearNotificaciones(filas) { copia.notificaciones.push(...filas); }
  };
  const repositorioPagos = { async confirmarPagoEfectivo() { return 1; } };
  async function enTransaccion(trabajo) {
    actual = { id: 1 };
    copia = structuredClone(bd);
    try {
      const resultado = await trabajo(actual);
      if (fallos.commit) throw new Error('commit caído');
      bd = copia;
      return resultado;
    } finally {
      copia = null;
      actual = null;
    }
  }
  return { repositorio, repositorioPagos, enTransaccion, estado: () => bd };
}

test('integración con un servicio real: el push se envía solo tras el commit con la carga mínima; un fallo, un tiempo agotado o un commit fallido no cambian ni revierten la operación', async () => {
  const ACTOR = Object.freeze({ id_usuario: '1', rol: 'Administrador' });
  const ENTREGA = Object.freeze({ identidad_verificada: true, edad_verificada: true });
  const construir = (cliente, opciones = {}) => {
    const almacen = crearAlmacenEntrega(opciones);
    const push = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente: cliente.crearCliente, tiempoMaximoMs: 30 });
    const servicio = crearGestionPedidoService({ repositorio: almacen.repositorio, repositorioPagos: almacen.repositorioPagos, autorizarPermisos: async () => {}, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => 1800043200, notificarPush: push.notificar, esperar: async () => {}, aleatorio: () => 0 });
    return { almacen, push, servicio };
  };
  const bueno = crearClienteFalso();
  const a = construir(bueno);
  const r = await a.servicio.entregar(ACTOR, '5', ENTREGA);
  await new Promise((resolver) => { setTimeout(resolver, 20); });
  assert.deepEqual([r.idempotente, a.almacen.estado().pedido.estado, bueno.llamadas.publicaciones.length], [false, 'entregado', 1]);
  assert.deepEqual(bueno.llamadas.publicaciones[0].usuarios, [esperado('Usuario', '7')]);
  assert.deepEqual(bueno.llamadas.publicaciones[0].carga, armarCargaPush({ tipo: 'pedido_entregado', codigo: 'PED-CODIGO-FICTICIO' }));
  assert.equal(/26\.00|efectivo|incidencia|motivo/i.test(JSON.stringify(bueno.llamadas.publicaciones)), false);
  const repetida = await a.servicio.entregar(ACTOR, '5', ENTREGA);
  await new Promise((resolver) => { setTimeout(resolver, 20); });
  assert.deepEqual([repetida.idempotente, bueno.llamadas.publicaciones.length], [true, 1]);
  for (const [nombre, opciones, esperadas] of [['falla', { falla: true }, { publicados: 0, fallidos: 1, tiempo_agotado: 0 }], ['colgado', { colgado: true }, { publicados: 0, fallidos: 0, tiempo_agotado: 1 }]]) {
    const malo = crearClienteFalso(opciones);
    const b = construir(malo);
    const respuesta = await b.servicio.entregar(ACTOR, '5', ENTREGA);
    assert.deepEqual([respuesta.idempotente, respuesta.pedido.estado, b.almacen.estado().pedido.estado, b.almacen.estado().notificaciones.length], [false, 'entregado', 'entregado', 1], nombre);
    await new Promise((resolver) => { setTimeout(resolver, 80); });
    assert.deepEqual(b.push.estadisticas(), esperadas, nombre);
  }
  const conCommitCaido = crearClienteFalso();
  const c = construir(conCommitCaido, { fallos: { commit: true } });
  await assert.rejects(c.servicio.entregar(ACTOR, '5', ENTREGA), (e) => e.estado === 503);
  await new Promise((resolver) => { setTimeout(resolver, 20); });
  assert.deepEqual([c.almacen.estado().pedido.estado, conCommitCaido.llamadas.publicaciones.length], ['preparado', 0]);
});

test('el SDK real nunca llega a la red en las pruebas: publicar con un cliente real y red bloqueada se traga el fallo y se cuenta', async (t) => {
  const intentos = vigilarRed(t);
  const push = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS });
  await push.notificar({ tipo: 'pedido_nuevo', codigo: 'PED-1', destinatarios: ['1'] });
  assert.deepEqual(push.estadisticas(), { publicados: 0, fallidos: 1, tiempo_agotado: 0 });
  assert.equal(intentos.every(([tipo, destino]) => tipo === 'https' && destino === `${INSTANCIA}.pushnotifications.pusher.com`), true);
  assert.equal(intentos.length, 1);
});

test('aviso de asignación de soporte: soporte_asignada va al Administrador asignado con su texto y sin código ni contenido de la solicitud', async () => {
  const { crearCliente, llamadas } = crearClienteFalso();
  const push = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente });
  await push.notificar({ tipo: 'soporte_asignada', destinatarios: ['2'] });
  assert.deepEqual(llamadas.publicaciones.map((p) => p.usuarios), [[esperado('Administrador', '2')]]);
  assert.deepEqual(llamadas.publicaciones.map((p) => p.carga.web.notification.body), ['Solicitud de soporte asignada']);
  assert.equal(/asunto|descripcion|mensaje/i.test(JSON.stringify(llamadas.publicaciones.map((p) => p.carga))), false);
});

test('aviso de pago por verificar: pago_por_verificar va a los Administradores con el código del pedido y un texto fijo, sin importe ni datos personales', async () => {
  const { crearCliente, llamadas } = crearClienteFalso();
  const push = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente });
  await push.notificar({ tipo: 'pago_por_verificar', codigo: 'PED-0001', destinatarios: ['1', '2'] });
  assert.deepEqual(llamadas.publicaciones.map((p) => p.usuarios), [[esperado('Administrador', '1'), esperado('Administrador', '2')]]);
  assert.deepEqual(llamadas.publicaciones.map((p) => p.carga.web.notification.body), ['Pago por verificar PED-0001']);
  assert.equal(/importe|total|comprobante|correo|telefono/i.test(JSON.stringify(llamadas.publicaciones.map((p) => p.carga))), false);
});