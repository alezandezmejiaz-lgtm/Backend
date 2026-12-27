import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import test from 'node:test';
import express from 'express';
import mysql2 from 'mysql2';
import { Sequelize } from 'sequelize';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { DESTINO_AISLADO, NODE_ENV_EXIGIDO, USUARIO_MYSQL, comprobarCondicionesArranque, construirOpcionesComposicion } from '../scripts/arranqueServidor.js';
import { BASE_INTEGRACION, ErrorArranqueIntegracion, ORIGENES_CORS_INTEGRACION, TABLAS_INTEGRACION, USUARIO_INTEGRACION, VARIABLES_COMPOSICION, arrancarIntegracion, comprobarCondicionesIntegracion, construirEntornoComposicion, construirOpcionesIntegracion, leerConfiguracionIntegracion } from '../scripts/arranqueIntegracion.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { VARIABLES_ASISTENTES_IA } from '../src/config/variablesAsistentesIa.js';

const CLAVE = 'clave-ficticia-de-integracion';

const entornoValido = (extra = {}) => ({ NODE_ENV: 'integracion', INTEGRACION_MYSQL_USUARIO: USUARIO_INTEGRACION, INTEGRACION_MYSQL_CLAVE: CLAVE, INTEGRACION_MYSQL_BASE: BASE_INTEGRACION, INTEGRACION_MYSQL_PUERTO: '3306', ...extra });

function crearDobles({ cuenta = `${USUARIO_INTEGRACION}@localhost`, base = BASE_INTEGRACION, puerto = 3306, tablas = TABLAS_INTEGRACION, filasConfiguracion = 1, autenticar = async () => {}, alterar = (opciones) => opciones, falla = false } = {}) {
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

const arrancar = (dobles, entorno = entornoValido()) => arrancarIntegracion({ entorno, crearSequelize: dobles.crearSequelize, componer: dobles.componer, construirOpcionesApp: dobles.construirOpcionesApp, escuchar: dobles.escuchar, escribir: dobles.escribir });

const sinEfectos = (dobles) => [dobles.eventos.opciones.length, dobles.eventos.consultas.length, dobles.eventos.composiciones.length, dobles.eventos.escuchas.length];

test('la configuración se lee solo de las variables INTEGRACION_*, con puerto HTTP 3100 por defecto, y no conserva la clave', () => {
  const configuracion = leerConfiguracionIntegracion(entornoValido());
  assert.deepEqual(configuracion, { host: '127.0.0.1', usuario: USUARIO_INTEGRACION, base: BASE_INTEGRACION, puertoMysql: 3306, puertoHttp: 3100, claveConfigurada: true });
  assert.equal(Object.isFrozen(configuracion), true);
  assert.equal(JSON.stringify(configuracion).includes(CLAVE), false);
  assert.equal(leerConfiguracionIntegracion(entornoValido({ INTEGRACION_PUERTO_HTTP: '3200' })).puertoHttp, 3200);
  for (const puerto of ['80', '1023', '65536', 'abc', '3100.5', '-1']) assert.equal(leerConfiguracionIntegracion(entornoValido({ INTEGRACION_PUERTO_HTTP: puerto })).puertoHttp, null, puerto);
  for (const puerto of [undefined, '', '0', '65536', 'abc', '33 06', '-1']) assert.equal(leerConfiguracionIntegracion(entornoValido({ INTEGRACION_MYSQL_PUERTO: puerto })).puertoMysql, null, String(puerto));
  assert.deepEqual([leerConfiguracionIntegracion({}).usuario, leerConfiguracionIntegracion({}).base, leerConfiguracionIntegracion({}).claveConfigurada, leerConfiguracionIntegracion(undefined).puertoHttp], ['', '', false, 3100]);
  assert.deepEqual([BASE_INTEGRACION, USUARIO_INTEGRACION, TABLAS_INTEGRACION.length, new Set(TABLAS_INTEGRACION).size], ['licoreria_prueba_copia', 'licoreria_integracion', 24, 24]);
});

test('las guardas rechazan antes de crear la conexión: base original, base distinta, usuario distinto, NODE_ENV, puertos y clave ausente, con mensajes fijos sin valores del entorno', async () => {
  const casos = [
    [{ INTEGRACION_MYSQL_BASE: 'licoreria_junin_currinchero_v32' }, ['base_distinta', 'base_original']],
    [{ INTEGRACION_MYSQL_BASE: 'otra_base_secreta' }, ['base_distinta']],
    [{ INTEGRACION_MYSQL_BASE: 'licoreria_prueba_copia_v32' }, ['base_distinta', 'base_original']],
    [{ INTEGRACION_MYSQL_BASE: 'LICORERIA_PRUEBA_COPIA' }, ['base_distinta']],
    [{ INTEGRACION_MYSQL_BASE: '' }, ['base_distinta']],
    [{ INTEGRACION_MYSQL_USUARIO: 'currinchero_demo' }, ['usuario_distinto']],
    [{ INTEGRACION_MYSQL_USUARIO: 'root' }, ['usuario_distinto']],
    [{ INTEGRACION_MYSQL_USUARIO: undefined }, ['usuario_distinto']],
    [{ NODE_ENV: undefined }, ['entorno_no_permitido']],
    [{ NODE_ENV: 'pruebas-aisladas' }, ['entorno_no_permitido']],
    [{ NODE_ENV: 'production' }, ['entorno_no_permitido']],
    [{ NODE_ENV: 'Integracion' }, ['entorno_no_permitido']],
    [{ NODE_ENV: ' integracion' }, ['entorno_no_permitido']],
    [{ INTEGRACION_MYSQL_PUERTO: undefined }, ['puerto_mysql_invalido']],
    [{ INTEGRACION_MYSQL_PUERTO: 'abc' }, ['puerto_mysql_invalido']],
    [{ INTEGRACION_MYSQL_PUERTO: '70000' }, ['puerto_mysql_invalido']],
    [{ INTEGRACION_PUERTO_HTTP: '80' }, ['puerto_http_invalido']],
    [{ INTEGRACION_PUERTO_HTTP: 'abc' }, ['puerto_http_invalido']],
    [{ INTEGRACION_MYSQL_CLAVE: undefined }, ['clave_ausente']],
    [{ INTEGRACION_MYSQL_CLAVE: '' }, ['clave_ausente']]
  ];
  for (const [cambio, motivos] of casos) {
    const dobles = crearDobles();
    const entorno = entornoValido(cambio);
    await assert.rejects(arrancar(dobles, entorno), (error) => error instanceof ErrorArranqueIntegracion && motivos.every((motivo) => error.motivos.includes(motivo)), JSON.stringify(Object.keys(cambio)));
    assert.deepEqual(sinEfectos(dobles), [0, 0, 0, 0], JSON.stringify(Object.keys(cambio)));
    const error = await arrancar(dobles, entorno).catch((e) => e);
    const texto = JSON.stringify([error.message, error.mensajes, error.motivos]);
    for (const secreto of [CLAVE, 'otra_base_secreta', 'root']) assert.equal(texto.includes(secreto), false, secreto);
    assert.equal(error.mensajes.every((mensaje) => typeof mensaje === 'string' && mensaje !== ''), true);
  }
});

test('la guarda de host solo admite localhost y 127.0.0.1 y rechaza destinos remotos, dialectos distintos y conexiones alteradas', () => {
  const configuracion = leerConfiguracionIntegracion(entornoValido());
  const destino = (extra = {}) => ({ host: '127.0.0.1', port: 3306, database: BASE_INTEGRACION, username: USUARIO_INTEGRACION, dialect: 'mysql', dialectModule: mysql2, ...extra });
  const evaluar = (extra, entorno = entornoValido()) => comprobarCondicionesIntegracion({ entorno, configuracion, destino: destino(extra) });
  assert.deepEqual(evaluar({}), { permitido: true, motivos: [] });
  assert.equal(evaluar({ host: 'localhost' }).permitido, true);
  for (const host of ['10.0.0.5', 'db.example.test', '0.0.0.0', '::1', '127.0.0.2', undefined, 'LOCALHOST']) assert.deepEqual(evaluar({ host }).motivos, ['host_no_local'], String(host));
  assert.deepEqual(evaluar({ port: 3307 }).motivos, ['puerto_mysql_invalido']);
  assert.deepEqual(evaluar({ dialect: 'postgres' }).motivos, ['dialecto_distinto']);
  assert.deepEqual(evaluar({ replication: { read: [], write: {} } }).motivos, ['conexion_alterada']);
  assert.deepEqual(evaluar({ dialectOptions: { socketPath: '/tmp/x' } }).motivos, ['conexion_alterada']);
  assert.deepEqual(evaluar({ ssl: true }).motivos, ['conexion_alterada']);
  assert.deepEqual(evaluar({ dialectModule: {} }).motivos, ['conexion_alterada']);
  assert.deepEqual(comprobarCondicionesIntegracion({}).permitido, false);
  assert.equal(Object.isFrozen(evaluar({})), true);
});

test('las opciones de Sequelize usan mysql2 autorizado, el host local, la base y la cuenta de integración, sin SQL en el registro y con la clave solo en memoria', () => {
  const configuracion = leerConfiguracionIntegracion(entornoValido());
  const opciones = construirOpcionesIntegracion(configuracion, CLAVE);
  assert.deepEqual([opciones.host, opciones.port, opciones.database, opciones.username, opciones.dialect, opciones.dialectModule === mysql2, opciones.logging, opciones.password], ['127.0.0.1', 3306, BASE_INTEGRACION, USUARIO_INTEGRACION, 'mysql', true, false, CLAVE]);
  assert.deepEqual(Object.keys(opciones.dialectOptions).sort(), ['bigNumberStrings', 'connectTimeout', 'supportBigNumbers']);
  assert.equal(opciones.replication, undefined);
  assert.equal(JSON.stringify({ ...opciones, password: undefined }).includes(CLAVE), false);
});

test('arranque válido: verifica servidor y estructura de solo lectura, compone con los orígenes locales exactos, escucha en 127.0.0.1:3100 y no imprime la clave', async () => {
  const dobles = crearDobles();
  const resultado = await arrancar(dobles);
  assert.deepEqual(dobles.eventos.opciones.map((o) => [o.host, o.port, o.database, o.username, o.password]), [['127.0.0.1', 3306, BASE_INTEGRACION, USUARIO_INTEGRACION, CLAVE]]);
  assert.deepEqual(dobles.eventos.consultas, ['SELECT @@port AS puerto, DATABASE() AS base, CURRENT_USER() AS cuenta', "SELECT table_name AS tabla FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'", 'SELECT COUNT(*) AS total FROM configuracion_negocio']);
  assert.equal(dobles.eventos.consultas.every((sql) => /^SELECT /.test(sql)), true);
  assert.deepEqual([dobles.eventos.autenticaciones, dobles.eventos.cierres], [1, 0]);
  assert.deepEqual(dobles.eventos.escuchas, [{ puerto: 3100, host: '127.0.0.1' }]);
  assert.deepEqual(resultado.resumen, { tablas: 24, filasConfiguracion: 1 });
  const composicion = dobles.eventos.composiciones.find((c) => c.origenesCors !== undefined);
  assert.deepEqual(composicion.origenesCors, ['http://localhost:8100', 'http://localhost:4200', 'http://localhost:4201']);
  assert.equal(composicion.express, express);
  assert.equal(dobles.eventos.composiciones.some((c) => c.construir !== undefined), true);
  const salida = dobles.eventos.salida.join('\n');
  assert.equal(salida.includes(CLAVE), false);
  assert.match(salida, /base licoreria_prueba_copia \| tablas 24\/24 \| configuracion_negocio 1 fila\(s\)/);
  assert.match(salida, /http:\/\/127\.0\.0\.1:3100/);
});

test('el puerto MySQL y el puerto HTTP configurados se respetan y el servidor conectado debe coincidir con el puerto informado', async () => {
  const dobles = crearDobles({ puerto: 3307 });
  await arrancar(dobles, entornoValido({ INTEGRACION_PUERTO_HTTP: '3555', INTEGRACION_MYSQL_PUERTO: '3307' }));
  assert.deepEqual([dobles.eventos.opciones[0].port, dobles.eventos.escuchas[0].puerto], [3307, 3555]);
  const distinto = crearDobles({ puerto: 3306 });
  await assert.rejects(arrancar(distinto, entornoValido({ INTEGRACION_MYSQL_PUERTO: '3307' })), (error) => error.motivos.includes('servidor_no_coincide'));
  assert.deepEqual([distinto.eventos.cierres, distinto.eventos.escuchas.length, distinto.eventos.composiciones.length], [1, 0, 0]);
});

test('tras conectar, la base, la cuenta y el puerto reales deben coincidir; si no, se cierra la conexión y se aborta con mensaje fijo sin datos', async () => {
  const variantes = [{ base: 'licoreria_junin_currinchero_v32' }, { base: 'otra' }, { base: null }, { cuenta: 'currinchero_demo@localhost' }, { cuenta: `${USUARIO_INTEGRACION}@` }, { cuenta: USUARIO_INTEGRACION }, { cuenta: `${USUARIO_INTEGRACION}@a@b` }, { cuenta: null }, { puerto: 3307 }, { puerto: null }, { falla: true }];
  for (const variante of variantes) {
    const dobles = crearDobles(variante);
    const error = await arrancar(dobles).catch((e) => e);
    assert.equal(error instanceof ErrorArranqueIntegracion, true, JSON.stringify(variante));
    assert.deepEqual(error.motivos, ['servidor_no_coincide'], JSON.stringify(variante));
    assert.deepEqual([dobles.eventos.cierres, dobles.eventos.escuchas.length, dobles.eventos.composiciones.length], [1, 0, 0], JSON.stringify(variante));
    const texto = JSON.stringify([error.message, error.mensajes]);
    for (const secreto of [CLAVE, 'currinchero_demo', 'v32_dato']) assert.equal(texto.includes(secreto), false);
  }
  const aceptada = crearDobles({ cuenta: `${USUARIO_INTEGRACION}@127.0.0.1` });
  await arrancar(aceptada);
  assert.equal(aceptada.eventos.escuchas.length, 1);
});

test('una conexión rechazada aborta con mensaje fijo, cierra la conexión y no filtra el error del controlador', async () => {
  const dobles = crearDobles({ autenticar: async () => { throw new Error(`Access denied for ${USUARIO_INTEGRACION} using password ${CLAVE}`); } });
  const error = await arrancar(dobles).catch((e) => e);
  assert.deepEqual(error.motivos, ['conexion_rechazada']);
  assert.equal(JSON.stringify([error.message, error.mensajes, error.motivos]).includes(CLAVE), false);
  assert.deepEqual([dobles.eventos.cierres, dobles.eventos.consultas.length, dobles.eventos.escuchas.length], [1, 0, 0]);
});

test('la estructura exige las 24 tablas y la fila de configuracion_negocio antes de escuchar', async () => {
  const variantes = [
    [{ tablas: TABLAS_INTEGRACION.slice(1) }, 'estructura_incompleta'],
    [{ tablas: [...TABLAS_INTEGRACION, 'tabla_extra'] }, 'estructura_incompleta'],
    [{ tablas: [...TABLAS_INTEGRACION.slice(1), 'tabla_extra'] }, 'estructura_incompleta'],
    [{ tablas: TABLAS_INTEGRACION.filter((t) => t !== 'gastos_operativos') }, 'estructura_incompleta'],
    [{ tablas: [] }, 'estructura_incompleta'],
    [{ filasConfiguracion: 0 }, 'configuracion_ausente'],
    [{ filasConfiguracion: 'x' }, 'configuracion_ausente']
  ];
  for (const [variante, motivo] of variantes) {
    const dobles = crearDobles(variante);
    const error = await arrancar(dobles).catch((e) => e);
    assert.deepEqual(error.motivos, [motivo], JSON.stringify(Object.keys(variante)));
    assert.deepEqual([dobles.eventos.cierres, dobles.eventos.escuchas.length, dobles.eventos.composiciones.length], [1, 0, 0]);
  }
  assert.deepEqual(TABLAS_INTEGRACION.filter((t) => ['tarifas_iva', 'perdidas_inventario', 'gastos_operativos'].includes(t)).length, 3);
});

test('las guardas también se aplican a la instancia ya creada: host remoto, socket o réplica alteran el destino y abortan antes de conectar', async () => {
  const alteraciones = [
    (o) => ({ ...o, host: '10.1.2.3' }),
    (o) => ({ ...o, dialectOptions: { ...o.dialectOptions, socketPath: '/tmp/mysql.sock' } }),
    (o) => ({ ...o, database: 'licoreria_junin_currinchero_v32' }),
    (o) => ({ ...o, username: 'currinchero_demo' })
  ];
  for (const alterar of alteraciones) {
    const dobles = crearDobles({ alterar });
    const error = await arrancar(dobles).catch((e) => e);
    assert.equal(error instanceof ErrorArranqueIntegracion, true);
    assert.deepEqual([dobles.eventos.autenticaciones, dobles.eventos.consultas.length, dobles.eventos.cierres, dobles.eventos.escuchas.length], [0, 0, 1, 0]);
  }
});

test('la composición solo recibe variables permitidas: nunca las INTEGRACION_MYSQL_*, ni claves de OpenAI ni otras; las claves de sesión ausentes se generan aleatorias por proceso', () => {
  const entorno = entornoValido({ OPENAI_API_KEY: 'sk-ficticia', OTRA: 'x', JWT_CLAVE_ADMIN: 'a'.repeat(40), PUSHER_BEAMS_INSTANCE_ID: 'instancia', COMPROBANTES_DIR: 'C:/ficticio', PATH: 'x' });
  const filtrado = construirEntornoComposicion(entorno);
  assert.deepEqual(Object.keys(filtrado).sort(), ['COMPROBANTES_DIR', 'JWT_CLAVE_ADMIN', 'PUSHER_BEAMS_INSTANCE_ID', 'RESTABLECIMIENTO_CLAVE', 'REVOCACION_CLAVE']);
  assert.match(filtrado.REVOCACION_CLAVE, /^[0-9a-f]{64}$/);
  assert.match(filtrado.RESTABLECIMIENTO_CLAVE, /^[0-9a-f]{64}$/);
  assert.notEqual(filtrado.REVOCACION_CLAVE, filtrado.RESTABLECIMIENTO_CLAVE);
  assert.notEqual(construirEntornoComposicion(entorno).REVOCACION_CLAVE, filtrado.REVOCACION_CLAVE);
  assert.equal(JSON.stringify(filtrado).includes(CLAVE), false);
  assert.equal(JSON.stringify(filtrado).includes('sk-ficticia'), false);
  const fijas = construirEntornoComposicion({ REVOCACION_CLAVE: 'r'.repeat(40), RESTABLECIMIENTO_CLAVE: 's'.repeat(40) });
  assert.deepEqual([fijas.REVOCACION_CLAVE, fijas.RESTABLECIMIENTO_CLAVE], ['r'.repeat(40), 's'.repeat(40)]);
  assert.equal(Object.isFrozen(filtrado), true);
  assert.equal(VARIABLES_COMPOSICION.some((nombre) => /INTEGRACION_MYSQL/.test(nombre) || (/OPENAI/.test(nombre) && !VARIABLES_ASISTENTES_IA.includes(nombre))), false);
  assert.deepEqual(VARIABLES_COMPOSICION.filter((nombre) => /OPENAI/.test(nombre)), [...VARIABLES_ASISTENTES_IA]);
  assert.equal(VARIABLES_COMPOSICION.includes('OPENAI_API_KEY'), false);
  const conIa = construirEntornoComposicion({ ...entorno, LICORERIA_OPENAI_API_KEY: 'sk-ficticia-ia', LICORERIA_OPENAI_MODELO_TEXTO: 'modelo-x' });
  assert.deepEqual([conIa.LICORERIA_OPENAI_API_KEY, conIa.LICORERIA_OPENAI_MODELO_TEXTO, conIa.OPENAI_API_KEY, conIa.INTEGRACION_MYSQL_CLAVE], ['sk-ficticia-ia', 'modelo-x', undefined, undefined]);
});

test('la composición real con la conexión sustituida arranca sin tocar MySQL y permite solo los orígenes locales exactos, sin comodines ni el origen de Capacitor', async (t) => {
  const dobles = crearDobles();
  let app;
  const resultado = await arrancarIntegracion({
    entorno: entornoValido(),
    crearSequelize: dobles.crearSequelize,
    escuchar: async (datos) => { app = datos.app; return { servidor: true }; },
    escribir: dobles.escribir
  });
  assert.equal(resultado.resumen.tablas, 24);
  const servidor = await abrirServidorLocal(app, t);
  const pedir = (metodo, ruta, origen) => fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method: metodo, headers: origen === undefined ? {} : { Origin: origen } });
  for (const origen of ORIGENES_CORS_INTEGRACION) {
    const r = await pedir('OPTIONS', '/api/usuarios/sesion', origen);
    assert.deepEqual([r.status, r.headers.get('access-control-allow-origin'), r.headers.get('access-control-allow-headers'), r.headers.get('vary'), r.headers.get('access-control-allow-credentials')], [204, origen, 'Content-Type, Authorization', 'Origin', null], origen);
    assert.match(r.headers.get('access-control-allow-methods'), /POST/);
  }
  for (const origen of ['https://localhost', 'http://localhost:9999', 'http://localhost', 'http://127.0.0.1:8100', 'https://localhost:8100', 'null', '*', 'http://otro.example.test']) assert.equal((await pedir('OPTIONS', '/api/usuarios/sesion', origen)).headers.get('access-control-allow-origin'), null, origen);
  assert.equal((await pedir('OPTIONS', '/api/usuarios/sesion')).headers.get('access-control-allow-origin'), null);
  assert.equal(dobles.eventos.consultas.every((sql) => /^SELECT /.test(sql)), true);
  assert.equal(dobles.eventos.consultas.length, 3);
  assert.equal(dobles.eventos.salida.join('\n').includes(CLAVE), false);
});

test('el origen CORS de componerServidorLocal sigue siendo solo https://localhost por defecto y rechaza listas con comodines, vacías o con rutas', async () => {
  for (const origenesCors of [['*'], [], 'https://localhost', ['http://localhost:8100/ruta'], ['localhost'], [5], ['http://*'], ['http://localhost:8100 ']]) await assert.rejects(componerServidorLocal({ express, repositorios: {}, origenesCors }), TypeError, JSON.stringify(origenesCors));
  const fuente = await readFile(new URL('../src/config/composicionAdministracion.js', import.meta.url), 'utf8');
  assert.equal(/ORIGENES_CORS_PREDETERMINADOS = Object\.freeze\(\['https:\/\/localhost'\]\)/.test(fuente), true);
});

test('el servidor HTTP escucha solo en 127.0.0.1 y un puerto ocupado aborta con mensaje fijo', async (t) => {
  const libre = await new Promise((resolver) => { const sonda = createServer(); sonda.listen(0, '127.0.0.1', () => { const { port } = sonda.address(); sonda.close(() => resolver(port)); }); });
  const dobles = crearDobles();
  const aplicacion = express();
  let escuchando;
  const entorno = entornoValido({ INTEGRACION_PUERTO_HTTP: String(Math.max(libre, 1024)) });
  const resultado = await arrancarIntegracion({ entorno, crearSequelize: dobles.crearSequelize, componer: async () => aplicacion, construirOpcionesApp: async () => ({}), escribir: dobles.escribir });
  escuchando = resultado.servidor;
  t.after(() => new Promise((resolver) => { escuchando.close(() => resolver()); }));
  assert.deepEqual([escuchando.address().address, escuchando.address().port], ['127.0.0.1', Math.max(libre, 1024)]);
  const segundo = crearDobles();
  const error = await arrancarIntegracion({ entorno, crearSequelize: segundo.crearSequelize, componer: async () => express(), construirOpcionesApp: async () => ({}), escribir: segundo.escribir }).catch((e) => e);
  assert.equal(error instanceof ErrorArranqueIntegracion, true);
  assert.deepEqual(error.motivos, ['puerto_http_ocupado']);
});

test('el módulo no lee archivos .env ni variables de OpenAI, no importa el sistema de archivos y no imprime credenciales', async () => {
  const fuente = await readFile(new URL('../scripts/arranqueIntegracion.js', import.meta.url), 'utf8');
  assert.equal(/node:fs|readFile|dotenv|loadEnvFile|['"`/\\]\.env\b|OPENAI|fetch\(|child_process/i.test(fuente), false);
  assert.equal(/console\.log\([^)]*(clave|password)/i.test(fuente), false);
  assert.equal((fuente.match(/process\.env/g) ?? []).length, 3);
  assert.equal((fuente.match(/entorno = process\.env/g) ?? []).length, 3);
  assert.equal(/process\.env\.[A-Z]/.test(fuente), false);
  assert.equal(/\bleerContrasenaOculta\b|stdin/.test(fuente), false);
  const pruebas = await readFile(new URL('./arranqueIntegracion.test.js', import.meta.url), 'utf8');
  assert.equal(/readFile\(new URL\('\.\.\/\.env/.test(pruebas), false);
});

test('el arranque aislado no se modifica ni se debilita: constantes, guardas y ausencia de referencias a la integración', async () => {
  const fuente = await readFile(new URL('../scripts/arranqueServidor.js', import.meta.url), 'utf8');
  assert.equal(/integracion|INTEGRACION|licoreria_prueba_copia/i.test(fuente), false);
  const lanzador = await readFile(new URL('../scripts/servidorPruebasAisladas.js', import.meta.url), 'utf8');
  assert.equal(/integracion|INTEGRACION|licoreria_prueba_copia/i.test(lanzador), false);
  assert.deepEqual([USUARIO_MYSQL, NODE_ENV_EXIGIDO, DESTINO_AISLADO.port, DESTINO_AISLADO.database, DESTINO_AISLADO.host], ['currinchero_demo', 'pruebas-aisladas', 3307, 'licoreria_junin_currinchero_v32', '127.0.0.1']);
  const destinoIntegracion = { host: '127.0.0.1', port: 3306, database: BASE_INTEGRACION, username: USUARIO_INTEGRACION, dialect: 'mysql', dialectModule: mysql2 };
  const condiciones = comprobarCondicionesArranque({ entorno: entornoValido({ PRUEBAS_AISLADAS: 'SI_SOLO_DATOS_FICTICIOS' }), destino: destinoIntegracion, escucha: { host: '127.0.0.1', puerto: 3001 } });
  assert.equal(condiciones.permitido, false);
  for (const motivo of ['destino_no_aislado', 'base_distinta', 'usuario_distinto', 'entorno_no_permitido']) assert.equal(condiciones.motivos.includes(motivo), true, motivo);
  const opciones = await construirOpcionesComposicion({ sequelize: new Sequelize({ dialect: 'mysql', dialectModule: mysql2, logging: false }), entorno: construirEntornoComposicion({}) });
  assert.equal(opciones.pedidos.verificarEdad, undefined);
  assert.equal(opciones.pedidosAdmin.verificarEdad, undefined);
});

test('package.json solo añade el script integracion, sin tocar dependencias', async () => {
  const manifiesto = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(manifiesto.scripts, { test: 'node --test', integracion: 'node scripts/arranqueIntegracion.js', iniciar: 'node scripts/arranqueLocal.js' });
  assert.deepEqual(Object.keys(manifiesto.dependencies).sort(), ['@pusher/push-notifications-server', 'argon2', 'express', 'jose', 'multer', 'mysql2', 'nodemailer', 'sequelize', 'ws']);
});
