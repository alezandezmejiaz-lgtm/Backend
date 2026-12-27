import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import test from 'node:test';
import express from 'express';
import mysql2 from 'mysql2';
import { Sequelize } from 'sequelize';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { DESTINO_AISLADO, NODE_ENV_EXIGIDO, USUARIO_MYSQL } from '../scripts/arranqueServidor.js';
import { BASE_INTEGRACION, USUARIO_INTEGRACION, comprobarCondicionesIntegracion, leerConfiguracionIntegracion } from '../scripts/arranqueIntegracion.js';
import { BASE_LOCAL, ErrorArranqueLocal, ORIGENES_CORS_LOCAL, TABLAS_LOCAL, USUARIO_LOCAL, VARIABLES_COMPOSICION_LOCAL, arrancarLocal, comprobarCondicionesLocal, construirEntornoComposicionLocal, construirOpcionesLocal, leerConfiguracionLocal } from '../scripts/arranqueLocal.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { VARIABLES_ASISTENTES_IA } from '../src/config/variablesAsistentesIa.js';

const CLAVE = 'clave-ficticia-local-oficial';
const HUELLAS = Object.freeze({
  'scripts/arranqueServidor.js': '7cf4ca9550c01b972c1ebe6631b2d13966bb4c2dd81493be7aa5fa0b68d67067',
  'scripts/arranqueIntegracion.js': 'ec404058557a593b32975e71767486b8c2b1492492db3601e362841649ade633',
  'scripts/servidorPruebasAisladas.js': 'c77e174042aa905afa361d1694026da2b987878b9f266c652e9e44507e3f6f82'
});

const entornoValido = (extra = {}) => ({ NODE_ENV: 'local', LICORERIA_MYSQL_USUARIO: USUARIO_LOCAL, LICORERIA_MYSQL_CLAVE: CLAVE, LICORERIA_MYSQL_BASE: BASE_LOCAL, LICORERIA_MYSQL_PUERTO: '3306', ...extra });

function crearDobles({ cuenta = `${USUARIO_LOCAL}@localhost`, base = BASE_LOCAL, puerto = 3306, tablas = TABLAS_LOCAL, columnaNota = true, filasConfiguracion = 1, autenticar = async () => {}, alterar = (opciones) => opciones, falla = false } = {}) {
  const eventos = { opciones: [], consultas: [], cierres: 0, autenticaciones: 0, escuchas: [], composiciones: [], salida: [] };
  return {
    eventos,
    crearSequelize: (opciones) => {
      eventos.opciones.push(opciones);
      const instancia = new Sequelize(alterar(opciones));
      instancia.authenticate = async () => { eventos.autenticaciones += 1; return autenticar(); };
      instancia.query = async (sql) => {
        eventos.consultas.push(sql);
        if (falla) throw new Error(`fallo con ${CLAVE}`);
        if (sql.includes('@@port')) return [{ puerto, base, cuenta }];
        if (sql.includes('information_schema.tables')) return tablas.map((tabla) => ({ tabla }));
        if (sql.includes('information_schema.columns')) return columnaNota ? [{ columna: 'nota_administrativa' }] : [];
        if (sql.includes('configuracion_negocio')) return [{ total: filasConfiguracion }];
        throw new Error('consulta no esperada');
      };
      instancia.close = async () => { eventos.cierres += 1; };
      return instancia;
    },
    componer: async (opciones) => { eventos.composiciones.push(opciones); return { app: true }; },
    construirOpcionesApp: async (opciones) => { eventos.composiciones.push({ construir: opciones }); return { repositorios: {} }; },
    escuchar: async (datos) => { eventos.escuchas.push({ puerto: datos.puerto, host: datos.host }); return { servidor: true }; },
    escribir: (texto) => { eventos.salida.push(String(texto)); }
  };
}

const arrancar = (dobles, entorno = entornoValido()) => arrancarLocal({ entorno, crearSequelize: dobles.crearSequelize, componer: dobles.componer, construirOpcionesApp: dobles.construirOpcionesApp, escuchar: dobles.escuchar, escribir: dobles.escribir });
const sinEfectos = (dobles) => [dobles.eventos.opciones.length, dobles.eventos.consultas.length, dobles.eventos.composiciones.length, dobles.eventos.escuchas.length];

test('la configuración se lee solo de las variables LICORERIA_*, con puerto HTTP 3000 por defecto, y no conserva la clave', () => {
  const configuracion = leerConfiguracionLocal(entornoValido());
  assert.deepEqual(configuracion, { host: '127.0.0.1', usuario: USUARIO_LOCAL, base: BASE_LOCAL, puertoMysql: 3306, puertoHttp: 3000, claveConfigurada: true });
  assert.equal(Object.isFrozen(configuracion), true);
  assert.equal(JSON.stringify(configuracion).includes(CLAVE), false);
  assert.equal(leerConfiguracionLocal(entornoValido({ LICORERIA_PUERTO_HTTP: '3200' })).puertoHttp, 3200);
  for (const puerto of ['80', '1023', '65536', 'abc', '3000.5', '-1']) assert.equal(leerConfiguracionLocal(entornoValido({ LICORERIA_PUERTO_HTTP: puerto })).puertoHttp, null, puerto);
  for (const puerto of [undefined, '', '0', '65536', 'abc', '33 06', '-1']) assert.equal(leerConfiguracionLocal(entornoValido({ LICORERIA_MYSQL_PUERTO: puerto })).puertoMysql, null, String(puerto));
  assert.deepEqual([leerConfiguracionLocal({}).usuario, leerConfiguracionLocal({}).base, leerConfiguracionLocal({}).claveConfigurada, leerConfiguracionLocal(undefined).puertoHttp], ['', '', false, 3000]);
  assert.deepEqual([BASE_LOCAL, USUARIO_LOCAL, TABLAS_LOCAL.length, new Set(TABLAS_LOCAL).size], ['licoreria_junin_currinchero_v32', 'licoreria_app', 24, 24]);
  assert.equal(leerConfiguracionLocal({ INTEGRACION_MYSQL_BASE: BASE_INTEGRACION, INTEGRACION_MYSQL_USUARIO: USUARIO_INTEGRACION }).base, '');
});

test('las guardas rechazan antes de crear la conexión: copia de prueba, bases con prueba/copia/test, base distinta, usuario, NODE_ENV, puertos y clave ausente, con mensajes fijos sin valores del entorno', async () => {
  const casos = [
    [{ LICORERIA_MYSQL_BASE: 'licoreria_prueba_copia' }, ['base_distinta', 'base_prohibida']],
    [{ LICORERIA_MYSQL_BASE: 'licoreria_junin_currinchero_v32_copia' }, ['base_distinta', 'base_prohibida']],
    [{ LICORERIA_MYSQL_BASE: 'licoreria_junin_currinchero_v32_prueba' }, ['base_distinta', 'base_prohibida']],
    [{ LICORERIA_MYSQL_BASE: 'licoreria_junin_currinchero_v32_TEST' }, ['base_distinta', 'base_prohibida']],
    [{ LICORERIA_MYSQL_BASE: 'otra_base_secreta' }, ['base_distinta']],
    [{ LICORERIA_MYSQL_BASE: 'LICORERIA_JUNIN_CURRINCHERO_V32' }, ['base_distinta']],
    [{ LICORERIA_MYSQL_BASE: '' }, ['base_distinta']],
    [{ LICORERIA_MYSQL_USUARIO: 'licoreria_integracion' }, ['usuario_distinto']],
    [{ LICORERIA_MYSQL_USUARIO: 'currinchero_demo' }, ['usuario_distinto']],
    [{ LICORERIA_MYSQL_USUARIO: 'root' }, ['usuario_distinto']],
    [{ LICORERIA_MYSQL_USUARIO: undefined }, ['usuario_distinto']],
    [{ NODE_ENV: undefined }, ['entorno_no_permitido']],
    [{ NODE_ENV: 'integracion' }, ['entorno_no_permitido']],
    [{ NODE_ENV: 'pruebas-aisladas' }, ['entorno_no_permitido']],
    [{ NODE_ENV: 'production' }, ['entorno_no_permitido']],
    [{ NODE_ENV: 'Local' }, ['entorno_no_permitido']],
    [{ NODE_ENV: ' local' }, ['entorno_no_permitido']],
    [{ LICORERIA_MYSQL_PUERTO: undefined }, ['puerto_mysql_invalido']],
    [{ LICORERIA_MYSQL_PUERTO: 'abc' }, ['puerto_mysql_invalido']],
    [{ LICORERIA_MYSQL_PUERTO: '70000' }, ['puerto_mysql_invalido']],
    [{ LICORERIA_PUERTO_HTTP: '80' }, ['puerto_http_invalido']],
    [{ LICORERIA_PUERTO_HTTP: 'abc' }, ['puerto_http_invalido']],
    [{ LICORERIA_MYSQL_CLAVE: undefined }, ['clave_ausente']],
    [{ LICORERIA_MYSQL_CLAVE: '' }, ['clave_ausente']]
  ];
  for (const [cambio, motivos] of casos) {
    const dobles = crearDobles();
    const entorno = entornoValido(cambio);
    const error = await arrancar(dobles, entorno).catch((e) => e);
    assert.equal(error instanceof ErrorArranqueLocal, true, JSON.stringify(cambio));
    assert.equal(motivos.every((motivo) => error.motivos.includes(motivo)), true, JSON.stringify(cambio));
    assert.deepEqual(sinEfectos(dobles), [0, 0, 0, 0], JSON.stringify(cambio));
    const texto = JSON.stringify([error.message, error.mensajes, error.motivos]);
    for (const secreto of [CLAVE, 'otra_base_secreta', 'root']) assert.equal(texto.includes(secreto), false, secreto);
    assert.equal(error.mensajes.every((mensaje) => typeof mensaje === 'string' && mensaje !== ''), true);
  }
});

test('la guarda de host solo admite localhost y 127.0.0.1 y rechaza destinos remotos, dialectos distintos y conexiones alteradas', () => {
  const configuracion = leerConfiguracionLocal(entornoValido());
  const destino = (extra = {}) => ({ host: '127.0.0.1', port: 3306, database: BASE_LOCAL, username: USUARIO_LOCAL, dialect: 'mysql', dialectModule: mysql2, ...extra });
  const evaluar = (extra, entorno = entornoValido()) => comprobarCondicionesLocal({ entorno, configuracion, destino: destino(extra) });
  assert.deepEqual(evaluar({}), { permitido: true, motivos: [] });
  assert.equal(evaluar({ host: 'localhost' }).permitido, true);
  for (const host of ['10.0.0.5', 'db.example.test', '0.0.0.0', '::1', '127.0.0.2', undefined, 'LOCALHOST']) assert.deepEqual(evaluar({ host }).motivos, ['host_no_local'], String(host));
  assert.deepEqual(evaluar({ port: 3307 }).motivos, ['puerto_mysql_invalido']);
  assert.deepEqual(evaluar({ database: BASE_INTEGRACION }).motivos, ['base_distinta', 'base_prohibida']);
  assert.deepEqual(evaluar({ username: USUARIO_INTEGRACION }).motivos, ['usuario_distinto']);
  assert.deepEqual(evaluar({ dialect: 'postgres' }).motivos, ['dialecto_distinto']);
  assert.deepEqual(evaluar({ replication: { read: [], write: {} } }).motivos, ['conexion_alterada']);
  assert.deepEqual(evaluar({ dialectOptions: { socketPath: '/tmp/x' } }).motivos, ['conexion_alterada']);
  assert.deepEqual(evaluar({ ssl: true }).motivos, ['conexion_alterada']);
  assert.deepEqual(evaluar({ dialectModule: {} }).motivos, ['conexion_alterada']);
  assert.equal(comprobarCondicionesLocal({}).permitido, false);
  assert.equal(Object.isFrozen(evaluar({})), true);
});

test('las opciones de Sequelize usan mysql2 autorizado, el host local, la base y la cuenta oficiales, un pool de 5 y la clave solo en memoria', () => {
  const opciones = construirOpcionesLocal(leerConfiguracionLocal(entornoValido()), CLAVE);
  assert.deepEqual([opciones.host, opciones.port, opciones.database, opciones.username, opciones.dialect, opciones.dialectModule === mysql2, opciones.logging, opciones.password], ['127.0.0.1', 3306, BASE_LOCAL, USUARIO_LOCAL, 'mysql', true, false, CLAVE]);
  assert.equal(opciones.pool.max, 5);
  assert.deepEqual(Object.keys(opciones.dialectOptions).sort(), ['bigNumberStrings', 'connectTimeout', 'supportBigNumbers']);
  assert.equal(opciones.replication, undefined);
  assert.equal(JSON.stringify({ ...opciones, password: undefined }).includes(CLAVE), false);
});

test('arranque válido: verifica servidor, 24 tablas, columna de la nota y configuración de solo lectura, compone con los orígenes explícitos, escucha en 127.0.0.1:3000 y no imprime la clave', async () => {
  const dobles = crearDobles();
  const resultado = await arrancar(dobles);
  assert.deepEqual(dobles.eventos.opciones.map((o) => [o.host, o.port, o.database, o.username, o.password]), [['127.0.0.1', 3306, BASE_LOCAL, USUARIO_LOCAL, CLAVE]]);
  assert.equal(dobles.eventos.consultas.length, 4);
  assert.equal(dobles.eventos.consultas[0], 'SELECT @@port AS puerto, DATABASE() AS base, CURRENT_USER() AS cuenta');
  assert.match(dobles.eventos.consultas[2], /information_schema\.columns .*table_name = 'usuarios' AND column_name = 'nota_administrativa'/);
  assert.equal(dobles.eventos.consultas.every((sql) => /^SELECT /.test(sql)), true);
  assert.deepEqual([dobles.eventos.autenticaciones, dobles.eventos.cierres], [1, 0]);
  assert.deepEqual(dobles.eventos.escuchas, [{ puerto: 3000, host: '127.0.0.1' }]);
  assert.deepEqual(resultado.resumen, { tablas: 24, filasConfiguracion: 1, columnaNota: true });
  const composicion = dobles.eventos.composiciones.find((c) => c.origenesCors !== undefined);
  assert.deepEqual(composicion.origenesCors, ['http://localhost:8100', 'http://localhost:4200', 'http://localhost:4201', 'https://localhost', 'capacitor://localhost']);
  assert.equal(composicion.origenesCors.some((origen) => origen.includes('*')), false);
  assert.equal(composicion.express, express);
  const salida = dobles.eventos.salida.join('\n');
  assert.equal(salida.includes(CLAVE), false);
  assert.match(salida, /base licoreria_junin_currinchero_v32 \| tablas 24\/24 \| usuarios\.nota_administrativa presente \| configuracion_negocio 1 fila\(s\)/);
  assert.match(salida, /http:\/\/127\.0\.0\.1:3000/);
});

test('el puerto MySQL y el puerto HTTP configurados se respetan y el servidor conectado debe coincidir con el puerto informado', async () => {
  const dobles = crearDobles({ puerto: 3307 });
  await arrancar(dobles, entornoValido({ LICORERIA_PUERTO_HTTP: '3555', LICORERIA_MYSQL_PUERTO: '3307' }));
  assert.deepEqual([dobles.eventos.opciones[0].port, dobles.eventos.escuchas[0].puerto], [3307, 3555]);
  const distinto = crearDobles({ puerto: 3306 });
  await assert.rejects(arrancar(distinto, entornoValido({ LICORERIA_MYSQL_PUERTO: '3307' })), (error) => error.motivos.includes('servidor_no_coincide'));
  assert.deepEqual([distinto.eventos.cierres, distinto.eventos.escuchas.length, distinto.eventos.composiciones.length], [1, 0, 0]);
});

test('tras conectar, la base, la cuenta y el puerto reales deben coincidir; si no, se cierra la conexión y se aborta con mensaje fijo sin datos', async () => {
  const variantes = [{ base: 'licoreria_prueba_copia' }, { base: 'otra' }, { base: null }, { cuenta: 'licoreria_integracion@localhost' }, { cuenta: `${USUARIO_LOCAL}@` }, { cuenta: USUARIO_LOCAL }, { cuenta: `${USUARIO_LOCAL}@a@b` }, { cuenta: null }, { puerto: 3307 }, { puerto: null }, { falla: true }];
  for (const variante of variantes) {
    const dobles = crearDobles(variante);
    const error = await arrancar(dobles).catch((e) => e);
    assert.equal(error instanceof ErrorArranqueLocal, true, JSON.stringify(variante));
    assert.deepEqual(error.motivos, ['servidor_no_coincide'], JSON.stringify(variante));
    assert.deepEqual([dobles.eventos.cierres, dobles.eventos.escuchas.length, dobles.eventos.composiciones.length], [1, 0, 0], JSON.stringify(variante));
    const texto = JSON.stringify([error.message, error.mensajes]);
    for (const secreto of [CLAVE, 'licoreria_integracion', 'currinchero_demo']) assert.equal(texto.includes(secreto), false);
  }
  const aceptada = crearDobles({ cuenta: `${USUARIO_LOCAL}@127.0.0.1` });
  await arrancar(aceptada);
  assert.equal(aceptada.eventos.escuchas.length, 1);
});

test('una conexión rechazada aborta con mensaje fijo, cierra la conexión y no filtra el error del controlador', async () => {
  const dobles = crearDobles({ autenticar: async () => { throw new Error(`Access denied for ${USUARIO_LOCAL} using password ${CLAVE}`); } });
  const error = await arrancar(dobles).catch((e) => e);
  assert.deepEqual(error.motivos, ['conexion_rechazada']);
  assert.equal(JSON.stringify([error.message, error.mensajes, error.motivos]).includes(CLAVE), false);
  assert.deepEqual([dobles.eventos.cierres, dobles.eventos.consultas.length, dobles.eventos.escuchas.length], [1, 0, 0]);
});

test('la estructura exige las 24 tablas, la columna usuarios.nota_administrativa y la fila de configuracion_negocio antes de escuchar', async () => {
  const variantes = [
    [{ tablas: TABLAS_LOCAL.slice(1) }, 'estructura_incompleta'],
    [{ tablas: [...TABLAS_LOCAL, 'tabla_extra'] }, 'estructura_incompleta'],
    [{ tablas: [...TABLAS_LOCAL.slice(1), 'tabla_extra'] }, 'estructura_incompleta'],
    [{ tablas: TABLAS_LOCAL.filter((t) => t !== 'gastos_operativos') }, 'estructura_incompleta'],
    [{ tablas: TABLAS_LOCAL.slice(0, 21) }, 'estructura_incompleta'],
    [{ tablas: [] }, 'estructura_incompleta'],
    [{ columnaNota: false }, 'columna_nota_ausente'],
    [{ filasConfiguracion: 0 }, 'configuracion_ausente'],
    [{ filasConfiguracion: 'x' }, 'configuracion_ausente']
  ];
  for (const [variante, motivo] of variantes) {
    const dobles = crearDobles(variante);
    const error = await arrancar(dobles).catch((e) => e);
    assert.deepEqual(error.motivos, [motivo], JSON.stringify(Object.keys(variante)));
    assert.deepEqual([dobles.eventos.cierres, dobles.eventos.escuchas.length, dobles.eventos.composiciones.length], [1, 0, 0]);
  }
});

test('las guardas también se aplican a la instancia ya creada: host remoto, socket, base o usuario alterados abortan antes de conectar', async () => {
  const alteraciones = [
    (o) => ({ ...o, host: '10.1.2.3' }),
    (o) => ({ ...o, dialectOptions: { ...o.dialectOptions, socketPath: '/tmp/mysql.sock' } }),
    (o) => ({ ...o, database: 'licoreria_prueba_copia' }),
    (o) => ({ ...o, username: 'licoreria_integracion' })
  ];
  for (const alterar of alteraciones) {
    const dobles = crearDobles({ alterar });
    const error = await arrancar(dobles).catch((e) => e);
    assert.equal(error instanceof ErrorArranqueLocal, true);
    assert.deepEqual([dobles.eventos.autenticaciones, dobles.eventos.consultas.length, dobles.eventos.cierres, dobles.eventos.escuchas.length], [0, 0, 1, 0]);
  }
});

test('la composición solo recibe variables permitidas, las claves JWT inválidas abortan y las ausentes se generan aleatorias por proceso', async () => {
  const entorno = entornoValido({ OPENAI_API_KEY: 'sk-ficticia', OTRA: 'x', JWT_CLAVE_ADMIN: 'a'.repeat(40), PUSHER_BEAMS_INSTANCE_ID: 'instancia', COMPROBANTES_DIR: 'C:/ficticio', PATH: 'x' });
  const filtrado = construirEntornoComposicionLocal(entorno);
  assert.deepEqual(Object.keys(filtrado).sort(), ['COMPROBANTES_DIR', 'JWT_CLAVE_ADMIN', 'PUSHER_BEAMS_INSTANCE_ID', 'RESTABLECIMIENTO_CLAVE', 'REVOCACION_CLAVE']);
  assert.match(filtrado.REVOCACION_CLAVE, /^[0-9a-f]{64}$/);
  assert.notEqual(construirEntornoComposicionLocal(entorno).REVOCACION_CLAVE, filtrado.REVOCACION_CLAVE);
  assert.equal(JSON.stringify(filtrado).includes(CLAVE), false);
  assert.equal(JSON.stringify(filtrado).includes('sk-ficticia'), false);
  assert.equal(Object.isFrozen(filtrado), true);
  assert.equal(VARIABLES_COMPOSICION_LOCAL.some((nombre) => /LICORERIA_MYSQL/.test(nombre) || (/OPENAI/.test(nombre) && !VARIABLES_ASISTENTES_IA.includes(nombre))), false);
  assert.deepEqual(VARIABLES_COMPOSICION_LOCAL.filter((nombre) => /OPENAI/.test(nombre)), [...VARIABLES_ASISTENTES_IA]);
  assert.equal(VARIABLES_COMPOSICION_LOCAL.includes('OPENAI_API_KEY'), false);
  const conIa = construirEntornoComposicionLocal({ ...entorno, LICORERIA_OPENAI_API_KEY: 'sk-ficticia-ia', LICORERIA_OPENAI_MODELO_TEXTO: 'modelo-x', LICORERIA_OPENAI_MODELO_VOZ: 'voz-x' });
  assert.deepEqual([conIa.LICORERIA_OPENAI_API_KEY, conIa.LICORERIA_OPENAI_MODELO_TEXTO, conIa.LICORERIA_OPENAI_MODELO_VOZ, conIa.OPENAI_API_KEY, conIa.LICORERIA_MYSQL_CLAVE], ['sk-ficticia-ia', 'modelo-x', 'voz-x', undefined, undefined]);
  const conClaves = crearDobles();
  await arrancar(conClaves, { ...entorno, JWT_CLAVE_USUARIO: 'u'.repeat(40) });
  const composicion = conClaves.eventos.composiciones.find((c) => c.origenesCors !== undefined);
  assert.deepEqual([composicion.entorno.JWT_CLAVE_ADMIN, composicion.entorno.JWT_CLAVE_USUARIO], ['a'.repeat(40), 'u'.repeat(40)]);
  assert.equal(Object.keys(composicion.entorno).some((nombre) => /LICORERIA|OPENAI/.test(nombre)), false);
  for (const invalida of [{ JWT_CLAVE_ADMIN: 'corta' }, { JWT_CLAVE_USUARIO: 'x'.repeat(40), JWT_CLAVE_ADMIN: 'x'.repeat(40) }]) {
    const dobles = crearDobles();
    const error = await arrancar(dobles, entornoValido(invalida)).catch((e) => e);
    assert.deepEqual(error.motivos, ['claves_sesion_invalidas'], JSON.stringify(Object.keys(invalida)));
    assert.deepEqual(sinEfectos(dobles), [0, 0, 0, 0]);
    assert.equal(JSON.stringify([error.message, error.mensajes]).includes('x'.repeat(10)), false);
  }
});

test('la composición real con la conexión sustituida permite solo los orígenes explícitos de Web, AdminWeb y Capacitor, sin comodines', async (t) => {
  const dobles = crearDobles();
  let app;
  const resultado = await arrancarLocal({ entorno: entornoValido(), crearSequelize: dobles.crearSequelize, escuchar: async (datos) => { app = datos.app; return { servidor: true }; }, escribir: dobles.escribir });
  assert.equal(resultado.resumen.tablas, 24);
  const servidor = await abrirServidorLocal(app, t);
  const pedir = (metodo, ruta, origen) => fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method: metodo, headers: origen === undefined ? {} : { Origin: origen } });
  for (const origen of ORIGENES_CORS_LOCAL) {
    const r = await pedir('OPTIONS', '/api/usuarios/sesion', origen);
    assert.deepEqual([r.status, r.headers.get('access-control-allow-origin'), r.headers.get('access-control-allow-headers'), r.headers.get('vary'), r.headers.get('access-control-allow-credentials')], [204, origen, 'Content-Type, Authorization', 'Origin', null], origen);
    assert.match(r.headers.get('access-control-allow-methods'), /POST/);
  }
  for (const origen of ['http://localhost:9999', 'http://localhost', 'http://127.0.0.1:8100', 'https://localhost:8100', 'capacitor://otro', 'ionic://localhost', 'null', '*', 'http://otro.example.test']) assert.equal((await pedir('OPTIONS', '/api/usuarios/sesion', origen)).headers.get('access-control-allow-origin'), null, origen);
  assert.equal((await pedir('OPTIONS', '/api/usuarios/sesion')).headers.get('access-control-allow-origin'), null);
  assert.equal(dobles.eventos.consultas.every((sql) => /^SELECT /.test(sql)), true);
  assert.equal(dobles.eventos.salida.join('\n').includes(CLAVE), false);
});

test('el origen CORS de la composición sigue rechazando comodines, rutas, listas vacías y esquemas distintos de http, https y capacitor', async () => {
  for (const origenesCors of [['*'], [], 'https://localhost', ['http://localhost:8100/ruta'], ['localhost'], [5], ['http://*'], ['capacitor:'], ['capacitor://*'], ['ionic://localhost'], ['ftp://localhost'], ['capacitor://localhost/ruta']]) await assert.rejects(componerServidorLocal({ express, repositorios: {}, origenesCors }), TypeError, JSON.stringify(origenesCors));
});

test('el servidor HTTP escucha solo en 127.0.0.1 y un puerto ocupado aborta con mensaje fijo', async (t) => {
  const libre = await new Promise((resolver) => { const sonda = createServer(); sonda.listen(0, '127.0.0.1', () => { const { port } = sonda.address(); sonda.close(() => resolver(port)); }); });
  const puerto = Math.max(libre, 1024);
  const dobles = crearDobles();
  const entorno = entornoValido({ LICORERIA_PUERTO_HTTP: String(puerto) });
  const resultado = await arrancarLocal({ entorno, crearSequelize: dobles.crearSequelize, componer: async () => express(), construirOpcionesApp: async () => ({}), escribir: dobles.escribir });
  t.after(() => new Promise((resolver) => { resultado.servidor.close(() => resolver()); }));
  assert.deepEqual([resultado.servidor.address().address, resultado.servidor.address().port], ['127.0.0.1', puerto]);
  const segundo = crearDobles();
  const error = await arrancarLocal({ entorno, crearSequelize: segundo.crearSequelize, componer: async () => express(), construirOpcionesApp: async () => ({}), escribir: segundo.escribir }).catch((e) => e);
  assert.equal(error instanceof ErrorArranqueLocal, true);
  assert.deepEqual(error.motivos, ['puerto_http_ocupado']);
});

test('el módulo no lee archivos .env ni variables de OpenAI, no importa el sistema de archivos y no imprime credenciales', async () => {
  const fuente = await readFile(new URL('../scripts/arranqueLocal.js', import.meta.url), 'utf8');
  assert.equal(/node:fs|readFile|dotenv|loadEnvFile|['"`/\\]\.env\b|OPENAI|fetch\(|child_process|readline|stdin/i.test(fuente), false);
  assert.equal(/console\.log\([^)]*(clave|password)/i.test(fuente), false);
  assert.equal((fuente.match(/process\.env/g) ?? []).length, 3);
  assert.equal(/process\.env\.[A-Z]/.test(fuente), false);
  assert.equal(/INTEGRACION_|licoreria_integracion/.test(fuente), false);
});

test('los arranques aislado e integración quedan intactos y no se debilitan: contenido fijado, sin referencias al arranque local y guardas mutuamente excluyentes', async () => {
  for (const [ruta, huella] of Object.entries(HUELLAS)) {
    const contenido = (await readFile(new URL(`../${ruta}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
    assert.equal(createHash('sha256').update(contenido).digest('hex'), huella, ruta);
    assert.equal(/LICORERIA_|arranqueLocal|licoreria_app/.test(contenido), false, ruta);
  }
  assert.deepEqual([USUARIO_MYSQL, NODE_ENV_EXIGIDO, DESTINO_AISLADO.port, DESTINO_AISLADO.database], ['currinchero_demo', 'pruebas-aisladas', 3307, 'licoreria_junin_currinchero_v32']);
  const configuracionIntegracion = leerConfiguracionIntegracion({ NODE_ENV: 'integracion', INTEGRACION_MYSQL_USUARIO: USUARIO_INTEGRACION, INTEGRACION_MYSQL_CLAVE: CLAVE, INTEGRACION_MYSQL_BASE: BASE_LOCAL, INTEGRACION_MYSQL_PUERTO: '3306' });
  const destinoLocal = { host: '127.0.0.1', port: 3306, database: BASE_LOCAL, username: USUARIO_LOCAL, dialect: 'mysql', dialectModule: mysql2 };
  const integracionConLocal = comprobarCondicionesIntegracion({ entorno: { NODE_ENV: 'integracion' }, configuracion: configuracionIntegracion, destino: destinoLocal });
  assert.equal(integracionConLocal.permitido, false);
  assert.equal(integracionConLocal.motivos.includes('base_distinta') && integracionConLocal.motivos.includes('usuario_distinto'), true);
  const destinoIntegracion = { host: '127.0.0.1', port: 3306, database: BASE_INTEGRACION, username: USUARIO_INTEGRACION, dialect: 'mysql', dialectModule: mysql2 };
  const localConIntegracion = comprobarCondicionesLocal({ entorno: { NODE_ENV: 'integracion' }, configuracion: leerConfiguracionLocal(entornoValido({ LICORERIA_MYSQL_BASE: BASE_INTEGRACION, LICORERIA_MYSQL_USUARIO: USUARIO_INTEGRACION })), destino: destinoIntegracion });
  assert.deepEqual(localConIntegracion.motivos.filter((m) => ['entorno_no_permitido', 'base_distinta', 'base_prohibida', 'usuario_distinto'].includes(m)).sort(), ['base_distinta', 'base_prohibida', 'entorno_no_permitido', 'usuario_distinto']);
});

test('package.json solo añade el script iniciar sin tocar dependencias, y el documento operativo no supera 30 líneas ni incluye valores', async () => {
  const manifiesto = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(manifiesto.scripts, { test: 'node --test', integracion: 'node scripts/arranqueIntegracion.js', iniciar: 'node scripts/arranqueLocal.js' });
  assert.deepEqual(Object.keys(manifiesto.dependencies).sort(), ['@pusher/push-notifications-server', 'argon2', 'express', 'jose', 'multer', 'mysql2', 'nodemailer', 'sequelize', 'ws']);
  const documento = await readFile(new URL('../docs/operacion/arranque-local-oficial.md', import.meta.url), 'utf8');
  assert.equal(documento.trimEnd().split('\n').length <= 30, true);
  assert.equal(/LICORERIA_MYSQL_CLAVE\s*=|\$env:[A-Z_]+\s*=\s*['"]?[A-Za-z0-9]/.test(documento), false);
  assert.equal(documento.includes(CLAVE), false);
});
