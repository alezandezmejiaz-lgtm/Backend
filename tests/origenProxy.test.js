import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import mysql2 from 'mysql2';
import { Sequelize } from 'sequelize';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { VARIABLES_ORIGEN_PROXY, VARIABLE_RANGOS_PROXY, leerConfiguracionProxy } from '../src/config/origenProxy.js';
import { REINTENTO_AUTENTICACION_SEGUNDOS, REINTENTO_VOLUMEN_SEGUNDOS, esRutaAutenticacion } from '../src/middlewares/reintentoLimite.js';
import { crearResolvedorOrigen } from '../src/utils/origenCliente.js';
import { VARIABLES_COMPOSICION_LOCAL, construirEntornoComposicionLocal } from '../scripts/arranqueLocal.js';
import { VARIABLES_COMPOSICION } from '../scripts/arranqueIntegracion.js';
import { construirOpcionesComposicion } from '../scripts/arranqueServidor.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION } from './dobles/revocacionDobles.js';

const peticion = (remoteAddress, cabeceras = {}) => ({ socket: { remoteAddress }, headers: cabeceras });
const resolverDe = (entorno) => crearResolvedorOrigen(leerConfiguracionProxy(entorno));
const LIMITE_VOLUMEN = 300;
const MENSAJE_PROXY = /LICORERIA_PROXY_RANGOS/;

test('proxy: sin LICORERIA_PROXY_RANGOS o vacía se conserva la IP del socket y se ignora CF-Connecting-IP falsificada', () => {
  for (const entorno of [{}, { LICORERIA_PROXY_RANGOS: '' }, { LICORERIA_PROXY_RANGOS: '   ' }, { LICORERIA_PROXY_RANGOS: undefined }, { LICORERIA_PROXY_RANGOS: 5 }]) {
    assert.deepEqual(leerConfiguracionProxy(entorno), { confiarCloudflare: false, rangosCloudflare: [] });
    const resolver = resolverDe(entorno);
    assert.equal(resolver(peticion('192.0.2.10', { 'cf-connecting-ip': '203.0.113.7' })), '192.0.2.10');
    assert.equal(resolver(peticion('127.0.0.1', { 'cf-connecting-ip': '203.0.113.7' })), '127.0.0.1');
    assert.equal(resolver({ socket: {}, headers: {} }), 'desconocido');
  }
});

test('proxy: con rangos y par dentro de ellos se usa la IP de CF-Connecting-IP', () => {
  const resolver = resolverDe({ LICORERIA_PROXY_RANGOS: '192.0.2.0/24, 2001:db8::/32' });
  assert.equal(resolver(peticion('192.0.2.10', { 'cf-connecting-ip': '203.0.113.7' })), '203.0.113.7');
  assert.equal(resolver(peticion('::ffff:192.0.2.10', { 'cf-connecting-ip': '203.0.113.7' })), '203.0.113.7');
  assert.equal(resolver(peticion('2001:db8::5', { 'cf-connecting-ip': '198.51.100.9' })), '198.51.100.9');
  assert.equal(resolver(peticion('192.0.2.10', { 'cf-connecting-ip': '2001:DB8:0:0:0:0:0:1' })), '2001:db8::1');
});

test('proxy: con rangos y par fuera de ellos o cabecera no válida se ignora la cabecera', () => {
  const resolver = resolverDe({ LICORERIA_PROXY_RANGOS: '192.0.2.0/24' });
  assert.equal(resolver(peticion('198.51.100.20', { 'cf-connecting-ip': '203.0.113.7' })), '198.51.100.20');
  assert.equal(resolver(peticion('127.0.0.1', { 'cf-connecting-ip': '203.0.113.7' })), '127.0.0.1');
  for (const cabecera of [undefined, '', 'basura', '203.0.113.7, 203.0.113.8', '203.0.113.7/32', '203.0.113.256']) {
    assert.equal(resolver(peticion('192.0.2.10', cabecera === undefined ? {} : { 'cf-connecting-ip': cabecera })), '192.0.2.10', String(cabecera));
  }
  assert.equal(resolver({ socket: {}, headers: { 'cf-connecting-ip': '203.0.113.7' } }), 'desconocido');
});

test('proxy: LICORERIA_PROXY_RANGOS tiene prioridad sobre las variables anteriores y estas siguen funcionando sin ella', () => {
  assert.deepEqual(leerConfiguracionProxy({ LICORERIA_PROXY_RANGOS: '192.0.2.0/24', CONFIAR_CLOUDFLARE: 'false', CLOUDFLARE_RANGOS: '198.51.100.0/24' }), { confiarCloudflare: true, rangosCloudflare: ['192.0.2.0/24'] });
  assert.deepEqual(leerConfiguracionProxy({ CONFIAR_CLOUDFLARE: 'true', CLOUDFLARE_RANGOS: '198.51.100.0/24' }), { confiarCloudflare: true, rangosCloudflare: ['198.51.100.0/24'] });
  assert.deepEqual(leerConfiguracionProxy({ CLOUDFLARE_RANGOS: '198.51.100.0/24' }), { confiarCloudflare: false, rangosCloudflare: [] });
});

test('proxy: rangos no válidos hacen fallar la configuración con un mensaje fijo que no repite el valor', () => {
  for (const texto of ['basura-secreta', '192.0.2.0/24,', ',192.0.2.0/24', '192.0.2.0/24,basura-secreta', '0.0.0.0/0', '::/0', '192.0.2.0/33', '192.0.2.0', '192.0.2.0/24;198.51.100.0/24']) {
    assert.throws(() => leerConfiguracionProxy({ LICORERIA_PROXY_RANGOS: texto }), (error) => MENSAJE_PROXY.test(error.message) && /Configuracion de origen invalida/.test(error.message) && !error.message.includes('secreta'), texto);
  }
});

test('proxy: la variable se declara en las listas de composición local y de integración y solo se copia si no está vacía', () => {
  assert.deepEqual([...VARIABLES_ORIGEN_PROXY], [VARIABLE_RANGOS_PROXY]);
  assert.equal(VARIABLES_COMPOSICION_LOCAL.includes(VARIABLE_RANGOS_PROXY), true);
  assert.equal(VARIABLES_COMPOSICION.includes(VARIABLE_RANGOS_PROXY), true);
  assert.equal(construirEntornoComposicionLocal({ LICORERIA_PROXY_RANGOS: '192.0.2.0/24' }).LICORERIA_PROXY_RANGOS, '192.0.2.0/24');
  assert.equal(Object.hasOwn(construirEntornoComposicionLocal({ LICORERIA_PROXY_RANGOS: '' }), 'LICORERIA_PROXY_RANGOS'), false);
  assert.equal(Object.hasOwn(construirEntornoComposicionLocal({}), 'LICORERIA_PROXY_RANGOS'), false);
});

test('proxy: las rutas de autenticación y recuperación se reconocen solo por método y ruta exactos', () => {
  for (const [metodo, ruta] of [['POST', '/api/usuarios/sesion'], ['POST', '/api/admin/sesion'], ['POST', '/api/usuarios/registro'], ['POST', '/api/usuarios/restablecimiento'], ['POST', '/api/usuarios/recuperacion/solicitud'], ['POST', '/api/admin/cuentas/7/codigo-restablecimiento'], ['POST', '/API/USUARIOS/SESION/']]) assert.equal(esRutaAutenticacion(metodo, ruta), true, `${metodo} ${ruta}`);
  for (const [metodo, ruta] of [['GET', '/api/usuarios/sesion'], ['DELETE', '/api/admin/sesion'], ['POST', '/api/usuarios/perfil'], ['POST', '/api/usuarios/sesion/otra'], ['POST', '/api/admin/cuentas/7/rol'], ['POST', undefined]]) assert.equal(esRutaAutenticacion(metodo, ruta), false, `${metodo} ${ruta}`);
});

const repositoriosDobles = () => ({ registro: { crearUsuario: async () => ({ id_usuario: '1' }) }, cuentas: { buscarCuentaPorCorreo: async () => null }, identidades: { buscarIdentidadPorId: async () => null, buscarHashPorId: async () => null }, permisos: { codigosDeRol: async () => [] }, altas: { crearAuditoria: async () => {}, existeSesionCerrada: async () => false }, listados: {} });

const componerYAbrir = async (entorno, t) => {
  const app = await componerServidorLocal({ express, repositorios: repositoriosDobles(), catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, entorno: { ...ENTORNO_REVOCACION, ...entorno } });
  const servidor = await abrirServidorLocal(app, t);
  const base = `http://127.0.0.1:${servidor.address().port}`;
  const pedir = async (metodo, ruta, { ip, cuerpo } = {}) => {
    const cabeceras = { ...(ip === undefined ? {} : { 'cf-connecting-ip': ip }), ...(cuerpo === undefined ? {} : { 'Content-Type': 'application/json' }) };
    const respuesta = await fetch(`${base}${ruta}`, { method: metodo, headers: cabeceras, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    const texto = await respuesta.text();
    return { estado: respuesta.status, cuerpo: texto === '' ? null : JSON.parse(texto), cabeceras: respuesta.headers };
  };
  return pedir;
};

test('composición: el limitador de volumen cuenta por la IP real con rangos y por el socket sin ellos, y responde 429 con Retry-After constante', async (t) => {
  const conProxy = await componerYAbrir({ LICORERIA_PROXY_RANGOS: '127.0.0.1/32' }, t);
  const sinProxy = await componerYAbrir({}, t);
  const ajeno = await componerYAbrir({ LICORERIA_PROXY_RANGOS: '192.0.2.0/24' }, t);

  for (let i = 1; i <= LIMITE_VOLUMEN; i += 1) assert.equal((await conProxy('GET', '/ruta-inexistente', { ip: '203.0.113.7' })).estado, 404, `IP real ${i}`);
  const limitada = await conProxy('GET', '/ruta-inexistente', { ip: '203.0.113.7' });
  assert.equal(limitada.estado, 429);
  assert.deepEqual(limitada.cuerpo, { error: 'demasiadas_solicitudes' });
  assert.equal(limitada.cabeceras.get('retry-after'), String(REINTENTO_VOLUMEN_SEGUNDOS));
  assert.equal(limitada.cabeceras.get('cache-control'), 'no-store');
  assert.equal((await conProxy('GET', '/ruta-inexistente', { ip: '203.0.113.8' })).estado, 404);
  const limitadaUsuarios = await conProxy('POST', '/api/usuarios/sesion', { ip: '203.0.113.7', cuerpo: { correo: 'a@example.test', contrasena: 'x' } });
  assert.equal(limitadaUsuarios.estado, 429);
  assert.deepEqual(limitadaUsuarios.cuerpo, { error: 'demasiados_intentos' });
  assert.equal(limitadaUsuarios.cabeceras.get('retry-after'), String(REINTENTO_VOLUMEN_SEGUNDOS));

  for (let i = 1; i <= LIMITE_VOLUMEN; i += 1) assert.equal((await sinProxy('GET', '/ruta-inexistente', { ip: `100.64.${i >> 8}.${i & 255}` })).estado, 404, `socket ${i}`);
  const sinConfiar = await sinProxy('GET', '/ruta-inexistente', { ip: '203.0.113.99' });
  assert.equal(sinConfiar.estado, 429);
  assert.equal(sinConfiar.cabeceras.get('retry-after'), String(REINTENTO_VOLUMEN_SEGUNDOS));

  for (let i = 1; i <= LIMITE_VOLUMEN; i += 1) assert.equal((await ajeno('GET', '/ruta-inexistente', { ip: `100.65.${i >> 8}.${i & 255}` })).estado, 404, `par fuera ${i}`);
  assert.equal((await ajeno('GET', '/ruta-inexistente', { ip: '203.0.113.50' })).estado, 429);
});

test('composición: el inicio de sesión limita por IP real, responde 429 constante con Retry-After y no distingue cuentas existentes', async (t) => {
  const pedir = await componerYAbrir({ LICORERIA_PROXY_RANGOS: '127.0.0.1/32' }, t);
  const intento = (ip, correo) => pedir('POST', '/api/usuarios/sesion', { ip, cuerpo: { correo, contrasena: 'otra-clave-incorrecta' } });

  for (let i = 0; i < 5; i += 1) assert.deepEqual([(await intento('203.0.113.7', 'nadie@example.test')).estado, (await intento('203.0.113.20', 'nadie@example.test')).estado], [401, 401]);
  const primera = await intento('203.0.113.7', 'nadie@example.test');
  assert.equal(primera.estado, 429);
  assert.deepEqual(primera.cuerpo, { error: 'demasiados_intentos' });
  assert.equal(primera.cabeceras.get('retry-after'), String(REINTENTO_AUTENTICACION_SEGUNDOS));
  assert.equal(primera.cabeceras.get('cache-control'), 'no-store');

  const otraCuenta = await intento('203.0.113.7', 'otra-cuenta@example.test');
  assert.equal(otraCuenta.estado, 401);
  assert.equal((await intento('203.0.113.30', 'nadie@example.test')).estado, 401);

  const admin = await pedir('POST', '/api/admin/sesion', { ip: '203.0.113.40', cuerpo: { correo: 'admin@example.test', contrasena: 'otra-clave-incorrecta' } });
  assert.equal(admin.estado, 401);
  for (let i = 0; i < 5; i += 1) await pedir('POST', '/api/admin/sesion', { ip: '203.0.113.41', cuerpo: { correo: 'admin@example.test', contrasena: 'otra-clave-incorrecta' } });
  const adminLimitado = await pedir('POST', '/api/admin/sesion', { ip: '203.0.113.41', cuerpo: { correo: 'admin@example.test', contrasena: 'otra-clave-incorrecta' } });
  assert.equal(adminLimitado.estado, 429);
  assert.deepEqual(adminLimitado.cuerpo, { error: 'demasiados_intentos' });
  assert.equal(adminLimitado.cabeceras.get('retry-after'), String(REINTENTO_AUTENTICACION_SEGUNDOS));
});

test('composición: el inicio de sesión sin rangos limita por el socket e ignora CF-Connecting-IP falsificada', async (t) => {
  const pedir = await componerYAbrir({}, t);
  const intento = (ip) => pedir('POST', '/api/usuarios/sesion', { ip, cuerpo: { correo: 'nadie@example.test', contrasena: 'otra-clave-incorrecta' } });
  for (let i = 0; i < 5; i += 1) assert.equal((await intento(`198.51.100.${i + 1}`)).estado, 401);
  const limitado = await intento('198.51.100.200');
  assert.equal(limitado.estado, 429);
  assert.equal(limitado.cabeceras.get('retry-after'), String(REINTENTO_AUTENTICACION_SEGUNDOS));
});

test('composición: LICORERIA_PROXY_RANGOS no válida hace fallar la composición y vacía la deja como antes', async () => {
  const base = { express, repositorios: repositoriosDobles(), catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' } };
  for (const texto of ['basura-secreta', '192.0.2.0/24,basura-secreta', '0.0.0.0/0']) {
    await assert.rejects(componerServidorLocal({ ...base, entorno: { ...ENTORNO_REVOCACION, LICORERIA_PROXY_RANGOS: texto } }), (error) => MENSAJE_PROXY.test(error.message) && !error.message.includes('secreta'), texto);
  }
  for (const texto of ['', '   ']) assert.equal(typeof (await componerServidorLocal({ ...base, entorno: { ...ENTORNO_REVOCACION, LICORERIA_PROXY_RANGOS: texto } })), 'function');
});

const RUTAS_PRIVADAS = [
  ['POST', '/api/usuarios/sesion', { correo: 'a@example.test', contrasena: 'x' }],
  ['POST', '/api/usuarios/registro', { correo: 'a@example.test' }],
  ['POST', '/api/usuarios/restablecimiento', { correo: 'a@example.test' }],
  ['GET', '/api/usuarios/perfil'],
  ['GET', '/api/usuarios/direcciones'],
  ['POST', '/api/usuarios/direcciones', { direccion: 'Calle ficticia' }],
  ['PUT', '/api/usuarios/contrasena', { contrasena_actual: 'x', contrasena_nueva: 'y' }],
  ['PATCH', '/api/usuarios/perfil', { nombre_completo: 'N' }],
  ['POST', '/api/admin/sesion', { correo: 'a@example.test', contrasena: 'x' }],
  ['GET', '/api/admin/cuentas'],
  ['GET', '/api/admin/cuentas/3'],
  ['POST', '/api/admin/cuentas/2/codigo-restablecimiento', { identidad_verificada: true, contrasena_actual: 'x' }],
  ['GET', '/api/admin/clientes'],
  ['GET', '/api/admin/clientes/2'],
  ['GET', '/api/admin/pedidos'],
  ['GET', '/api/admin/pedidos/5'],
  ['POST', '/api/admin/pedidos/5/confirmacion'],
  ['GET', '/api/pedidos'],
  ['GET', '/api/pedidos/5'],
  ['POST', '/api/pedidos'],
  ['GET', '/api/pedidos/5/comprobante'],
  ['POST', '/api/pedidos/5/cancelacion'],
  ['POST', '/api/cotizaciones'],
  ['GET', '/api/pagos/banca-movil/datos'],
  ['GET', '/api/admin/pagos/verificacion'],
  ['GET', '/api/admin/pagos/5/comprobante'],
  ['POST', '/api/admin/pagos/5/aprobacion', { ingreso_verificado: true }],
  ['GET', '/api/admin/ventas'],
  ['GET', '/api/admin/ventas/1'],
  ['GET', '/api/admin/reportes/dashboard'],
  ['GET', '/api/admin/reportes/ventas/exportacion?formato=csv'],
  ['GET', '/api/admin/gastos'],
  ['GET', '/api/admin/iva/tarifas'],
  ['GET', '/api/admin/inventario'],
  ['GET', '/api/admin/configuracion'],
  ['GET', '/api/soporte/solicitudes'],
  ['POST', '/api/soporte/solicitudes', { asunto: 'a', descripcion: 'b' }],
  ['GET', '/api/admin/soporte/solicitudes'],
  ['GET', '/api/notificaciones'],
  ['POST', '/api/notificaciones/lectura'],
  ['GET', '/api/notificaciones/beams-token'],
  ['GET', '/api/admin/notificaciones'],
  ['GET', '/api/admin/notificaciones/beams-token'],
  ['POST', '/api/asistentes/aac-001/consultas', { mensaje: 'precio del vino' }],
  ['POST', '/api/asistentes/aac-002/consultas', { mensaje: 'mi pedido' }],
  ['POST', '/api/asistentes/aac-003/consultas', { mensaje: 'ayuda' }],
  ['POST', '/api/asistentes/aac-001/voz/mensajes'],
  ['POST', '/api/asistentes/aac-003/voz/sesiones'],
  ['GET', '/api/admin/asistentes/consumo'],
  ['GET', '/api/ruta-inexistente'],
  ['GET', '/api/productos?q=']
];

test('composición real: todas las respuestas de rutas privadas, de error y de rechazo previo llevan Cache-Control no-store', async (t) => {
  const sequelize = new Sequelize({ dialect: 'mysql', dialectModule: mysql2, logging: false });
  const prohibida = async () => { throw new Error('conexion prohibida en pruebas'); };
  sequelize.connectionManager.getConnection = prohibida;
  sequelize.authenticate = prohibida;
  t.after(() => sequelize.close());
  const opciones = await construirOpcionesComposicion({ sequelize, entorno: {} });
  const app = await componerServidorLocal({ express, ...opciones, entorno: { REVOCACION_CLAVE: randomBytes(24).toString('hex'), JWT_CLAVE_USUARIO: randomBytes(24).toString('hex'), JWT_CLAVE_ADMIN: randomBytes(24).toString('hex'), RESTABLECIMIENTO_CLAVE: randomBytes(24).toString('hex') } });
  const servidor = await abrirServidorLocal(app, t);
  const base = `http://127.0.0.1:${servidor.address().port}`;
  for (const [metodo, ruta, cuerpo] of RUTAS_PRIVADAS) {
    const respuesta = await fetch(`${base}${ruta}`, { method: metodo, headers: cuerpo === undefined ? {} : { 'Content-Type': 'application/json' }, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    await respuesta.text();
    assert.equal(respuesta.headers.get('cache-control'), 'no-store', `${metodo} ${ruta} (${respuesta.status})`);
  }
  for (const [metodo, ruta] of [['POST', '/api/usuarios/sesion'], ['POST', '/api/admin/sesion'], ['POST', '/api/usuarios/registro']]) {
    const malformada = await fetch(`${base}${ruta}`, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: '{"correo":' });
    await malformada.text();
    assert.equal(malformada.status, 400, `${metodo} ${ruta}`);
    assert.equal(malformada.headers.get('cache-control'), 'no-store', `${metodo} ${ruta} malformada`);
  }
  for (const ruta of ['/api/usuarios/sesion', '/api/pedidos', '/api/notificaciones', '/api/asistentes/aac-001/consultas']) {
    const previa = await fetch(`${base}${ruta}`, { method: 'OPTIONS', headers: { Origin: 'https://localhost', 'Access-Control-Request-Method': 'POST' } });
    await previa.text();
    assert.equal(previa.headers.get('cache-control'), 'no-store', `OPTIONS ${ruta}`);
  }
});
