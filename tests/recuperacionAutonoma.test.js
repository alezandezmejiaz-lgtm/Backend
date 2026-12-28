import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ACCION_CANJE, ACCION_EMISION } from '../src/repositories/restablecimientoRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { crearRestablecimientoService } from '../src/services/restablecimientoService.js';
import { crearCodigoRestablecimiento, normalizarCodigoCorto } from '../src/utils/codigoRestablecimiento.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { crearIntentosEmision } from '../src/utils/intentosEmision.js';
import { crearLimitadorIntentos } from '../src/utils/limitadorIntentos.js';
import { crearLimiteVentanas } from '../src/utils/limiteVentanas.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';
import { crearAlmacenRestablecimiento } from './dobles/restablecimientoDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_TITULAR = 'clave-titular-ficticia';
const CLAVE_NUEVA = 'clave-nueva-del-titular';
const CLAVE_SMTP = 'clave-smtp-ficticia-solo-pruebas';
const INICIO = 1_800_000_000;
const ENTORNO_SMTP = Object.freeze({ SMTP_HOST: 'smtp.ejemplo.test', SMTP_PUERTO: '587', SMTP_USUARIO: 'usuario-smtp-ficticio', SMTP_CLAVE: CLAVE_SMTP, SMTP_REMITENTE: 'Licoreria Junin Currinchero <no-responder@ejemplo.test>' });
const RUTA = '/api/usuarios/recuperacion/solicitud';
const ACEPTADA = [202, { solicitud: 'aceptada' }];
const LIMITADA = [429, { error: 'demasiados_intentos' }];
const NO_VALIDO = [400, { error: 'codigo_no_valido' }];

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_TITULAR), generarHash('clave-ajena-ficticia')]).then(([admin, titular, ajena]) => ({ admin, titular, ajena })));

async function montar(t, { conCorreo = true, fallaEnvio = false, diferir = false } = {}) {
  const h = await hashes();
  const cuentas = [
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: 'admin@example.test', password_hash: h.admin },
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', correo: 'titular@example.test', password_hash: h.titular },
    { id_usuario: '3', rol: 'Administrador', estado: 'activo', correo: 'otro-admin@example.test', password_hash: h.ajena },
    { id_usuario: '4', rol: 'Usuario', estado: 'inactivo', correo: 'inactivo@example.test', password_hash: h.ajena },
    { id_usuario: '5', rol: 'Usuario', estado: 'activo', correo: 'ajeno@example.test', password_hash: h.ajena }
  ];
  const auditorias = [];
  const fallos = {};
  const almacen = crearAlmacenRestablecimiento({ cuentas, auditorias, fallos });
  const reloj = { ahora: INICIO };
  const registros = [];
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  t.after(() => Object.assign(console, originales));
  const enviados = [];
  const crearTransporte = () => ({
    sendMail: async (mensaje) => {
      if (fallaEnvio) throw new Error(`smtp ${CLAVE_SMTP} secreto-interno`);
      enviados.push(mensaje);
    }
  });
  const tareas = [];
  const pendientes = [];
  const programar = (tarea) => { (diferir ? pendientes : tareas).push(diferir ? tarea : tarea()); };
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => { if (fallos.buscarCuenta) throw new Error('SELECT secreto-interno'); return cuentas.find((c) => c.correo === correo) ?? null; } },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => [...PERMISOS_CARGA] },
    altas: { crearAuditoria: almacen.crearAuditoria, existeSesionCerrada: buscarCierresDoble(auditorias) },
    listados: {},
    restablecimiento: almacen.repositorio
  };
  const entorno = { ...ENTORNO_REVOCACION, RESTABLECIMIENTO_CLAVE: randomBytes(24).toString('hex'), ...(conCorreo ? ENTORNO_SMTP : {}) };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, restablecimiento: { ahoraSegundos: () => reloj.ahora, programar }, correo: { crearTransporte }, entorno });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: cuerpo !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const solicitar = (correo) => pedir('POST', RUTA, { cuerpo: { correo } });
  const esperar = () => Promise.all(tareas.splice(0));
  const canjear = (codigo, { correo = 'titular@example.test', contrasena_nueva = CLAVE_NUEVA } = {}) => pedir('POST', '/api/usuarios/restablecimiento', { cuerpo: { correo, codigo, contrasena_nueva } });
  const iniciar = (contrasena) => pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: 'titular@example.test', contrasena } });
  const codigoDe = (mensaje) => /\b[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}\b/.exec(mensaje.text)[0];
  return { pedir, solicitar, esperar, canjear, iniciar, codigoDe, cuentas, auditorias, fallos, reloj, registros, enviados, pendientes };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];

test('solicitud: 202 idéntico para correo registrado, inexistente, de Administrador e inactivo, con tiempo de respuesta independiente del trabajo diferido', async (t) => {
  const { solicitar, pendientes, enviados, auditorias } = await montar(t, { diferir: true });
  const respuestas = [];
  for (const correo of ['titular@example.test', 'nadie@example.test', 'admin@example.test', 'inactivo@example.test']) respuestas.push(await solicitar(correo));
  for (const r of respuestas) assert.deepEqual([resumen(r), r.cabeceras.get('cache-control')], [ACEPTADA, 'no-store']);
  assert.equal(pendientes.length, 4);
  assert.deepEqual([enviados.length, auditorias.length], [0, 0]);
  for (const tarea of pendientes) await tarea();
  assert.equal(enviados.length, 1);
  assert.equal(auditorias.length, 1);
});

test('solicitud: solo la cuenta Usuario activa recibe el código, en su correo registrado, en español, sin enlaces ni datos personales', async (t) => {
  const { solicitar, esperar, enviados, codigoDe, auditorias, registros } = await montar(t);
  for (const correo of ['Titular@Example.test', 'nadie@example.test', 'admin@example.test', 'inactivo@example.test']) assert.deepEqual(resumen(await solicitar(correo)), ACEPTADA);
  await esperar();
  assert.equal(enviados.length, 1);
  const [mensaje] = enviados;
  assert.deepEqual([mensaje.to, mensaje.from, mensaje.subject.includes('Licorería Junín Currinchero')], ['titular@example.test', ENTORNO_SMTP.SMTP_REMITENTE, true]);
  assert.equal(mensaje.text.includes('15 minutos'), true);
  assert.equal(/https?:\/\//i.test(mensaje.text), false);
  assert.equal(mensaje.text.includes('titular@example.test'), false);
  const codigo = codigoDe(mensaje);
  assert.match(codigo, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.equal(auditorias.length, 1);
  assert.deepEqual([auditorias[0].accion, auditorias[0].id_usuario, auditorias[0].id_registro, auditorias[0].detalle.canal, auditorias[0].detalle.exp, auditorias[0].detalle.vigencia_segundos], [ACCION_EMISION, '2', '2', 'correo', INICIO + 900, 900]);
  assert.deepEqual(Object.keys(auditorias[0].detalle).sort(), ['canal', 'codigo_huella', 'exp', 'formato', 'id_emision', 'nonce_huella', 'resultado', 'rol_destino', 'vigencia_segundos']);
  assert.match(auditorias[0].detalle.codigo_huella, /^[0-9a-f]{64}$/);
  assert.match(auditorias[0].detalle.id_emision, /^[0-9a-f]{32}$/);
  for (const texto of [JSON.stringify(auditorias), ...registros]) {
    assert.equal(texto.includes(codigo), false);
    assert.equal(texto.includes(codigo.replace('-', '')), false);
    assert.equal(texto.includes('titular@example.test'), false);
    assert.equal(texto.includes(CLAVE_SMTP), false);
  }
});

test('canje: el código enviado por correo restablece una sola vez, cambia la contraseña y el código reutilizado se rechaza', async (t) => {
  const { solicitar, esperar, enviados, codigoDe, canjear, iniciar, auditorias } = await montar(t);
  await solicitar('titular@example.test');
  await esperar();
  const codigo = codigoDe(enviados[0]);
  assert.deepEqual(resumen(await canjear(` ${codigo.toLowerCase().replace('-', ' ')} `)), [200, { restablecido: true }]);
  assert.equal((await iniciar(CLAVE_TITULAR)).estado, 401);
  assert.equal((await iniciar(CLAVE_NUEVA)).estado, 200);
  assert.deepEqual(resumen(await canjear(codigo, { contrasena_nueva: 'otra-clave-nueva-ficticia' })), NO_VALIDO);
  assert.deepEqual(resumen(await canjear(codigo, { contrasena_nueva: CLAVE_NUEVA })), NO_VALIDO);
  assert.equal(auditorias.filter((a) => a.accion === 'restablecimiento_canjeado').length, 1);
});

test('canje: un código nuevo invalida el anterior y el código vence a los 900 segundos', async (t) => {
  const { solicitar, esperar, enviados, codigoDe, canjear, reloj } = await montar(t);
  await solicitar('titular@example.test');
  await esperar();
  await solicitar('titular@example.test');
  await esperar();
  assert.equal(enviados.length, 2);
  const [primero, segundo] = enviados.map(codigoDe);
  assert.notEqual(primero, segundo);
  assert.deepEqual(resumen(await canjear(primero)), NO_VALIDO);
  reloj.ahora = INICIO + 900;
  assert.deepEqual(resumen(await canjear(segundo)), NO_VALIDO);
  reloj.ahora = INICIO + 899;
  assert.deepEqual(resumen(await canjear(segundo)), [200, { restablecido: true }]);
});

test('canje: un código de la cuenta de Administrador nunca se emite por este canal y un código de otra cuenta no sirve', async (t) => {
  const { solicitar, esperar, enviados, codigoDe, canjear, auditorias } = await montar(t);
  await solicitar('admin@example.test');
  await solicitar('ajeno@example.test');
  await esperar();
  assert.deepEqual(enviados.map((m) => m.to), ['ajeno@example.test']);
  assert.deepEqual(auditorias.map((a) => a.id_usuario), ['5']);
  assert.deepEqual(resumen(await canjear(codigoDe(enviados[0]), { correo: 'titular@example.test' })), NO_VALIDO);
});

test('límites: 3 solicitudes por correo cada 15 minutos con 429, Retry-After y cuerpo idénticos para correo registrado o inexistente', async (t) => {
  const { solicitar, esperar, enviados, reloj } = await montar(t);
  const resultados = {};
  for (const correo of ['titular@example.test', 'nadie@example.test']) {
    for (let i = 0; i < 3; i += 1) assert.deepEqual(resumen(await solicitar(correo)), ACEPTADA);
    const bloqueada = await solicitar(correo);
    resultados[correo] = [resumen(bloqueada), bloqueada.cabeceras.get('retry-after'), bloqueada.cabeceras.get('cache-control')];
  }
  assert.deepEqual(resultados['titular@example.test'], [LIMITADA, '900', 'no-store']);
  assert.deepEqual(resultados['nadie@example.test'], resultados['titular@example.test']);
  await esperar();
  assert.equal(enviados.length, 3);
  reloj.ahora = INICIO + 901;
  assert.deepEqual(resumen(await solicitar('titular@example.test')), ACEPTADA);
  await esperar();
});

test('límites: 10 solicitudes por IP cada hora aunque los correos sean distintos', async (t) => {
  const { solicitar, esperar } = await montar(t);
  for (let i = 0; i < 10; i += 1) assert.deepEqual(resumen(await solicitar(`persona${i}@example.test`)), ACEPTADA);
  const bloqueada = await solicitar('persona10@example.test');
  assert.deepEqual([resumen(bloqueada), bloqueada.cabeceras.get('retry-after')], [LIMITADA, '3600']);
  await esperar();
});

test('entrada: formato inválido, campos extra o cuerpo no objeto dan 400 entrada_invalida sin consumir límites ni emitir', async (t) => {
  const { pedir, solicitar, esperar, enviados, auditorias } = await montar(t);
  const rechazos = [await solicitar('sin-arroba'), await solicitar(''), await solicitar(7), await pedir('POST', RUTA, { cuerpo: { correo: 'titular@example.test', otro: 1 } }), await pedir('POST', RUTA, { cuerpo: [] }), await pedir('POST', RUTA, { cuerpo: {} })];
  for (const r of rechazos) assert.deepEqual(resumen(r), [400, { error: 'entrada_invalida' }]);
  await esperar();
  assert.deepEqual([enviados.length, auditorias.length], [0, 0]);
  for (let i = 0; i < 3; i += 1) assert.deepEqual(resumen(await solicitar('titular@example.test')), ACEPTADA);
});

test('correo no configurado: responde 202 igual, no emite ni audita y registra el fallo sin datos personales', async (t) => {
  const { solicitar, esperar, enviados, auditorias, registros } = await montar(t, { conCorreo: false });
  assert.deepEqual(resumen(await solicitar('titular@example.test')), ACEPTADA);
  await esperar();
  assert.deepEqual([enviados.length, auditorias.length], [0, 0]);
  assert.equal(registros.some((texto) => texto.includes('correo_no_configurado')), true);
  assert.equal(registros.some((texto) => texto.includes('titular@example.test')), false);
});

test('fallo de envío: 202 igual y registro genérico sin correo, secretos ni detalles del transporte', async (t) => {
  const { solicitar, esperar, registros, enviados } = await montar(t, { fallaEnvio: true });
  assert.deepEqual(resumen(await solicitar('titular@example.test')), ACEPTADA);
  await esperar();
  assert.equal(enviados.length, 0);
  assert.equal(registros.some((texto) => texto.includes('envio_fallido')), true);
  for (const texto of registros) for (const prohibido of [CLAVE_SMTP, 'secreto-interno', 'titular@example.test']) assert.equal(texto.includes(prohibido), false);
});

test('fallo de lectura de la cuenta: 202 igual y registro genérico sin SQL ni correo', async (t) => {
  const { solicitar, esperar, registros, fallos, enviados } = await montar(t);
  fallos.buscarCuenta = true;
  assert.deepEqual(resumen(await solicitar('titular@example.test')), ACEPTADA);
  await esperar();
  assert.equal(enviados.length, 0);
  assert.equal(registros.some((texto) => texto.includes('fallo_interno')), true);
  for (const texto of registros) for (const prohibido of ['secreto-interno', 'titular@example.test']) assert.equal(texto.includes(prohibido), false);
});

test('límite de ventanas: reglas por ventana, espera exacta y saturación acotada', () => {
  const reloj = { ahora: 1000 };
  const limite = crearLimiteVentanas({ ahoraSegundos: () => reloj.ahora, reglas: [{ ventanaSegundos: 900, maximo: 3 }, { ventanaSegundos: 86400, maximo: 10 }], maximoClaves: 2 });
  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual(limite.comprobar('a'), { admitido: true });
    limite.anotar('a');
    reloj.ahora += 10;
  }
  assert.deepEqual(limite.comprobar('a'), { admitido: false, reintentoSegundos: 870 });
  reloj.ahora = 1000 + 900;
  assert.deepEqual(limite.comprobar('a'), { admitido: true });
  let ahora = 5000;
  const diario = crearLimiteVentanas({ ahoraSegundos: () => ahora, reglas: [{ ventanaSegundos: 900, maximo: 3 }, { ventanaSegundos: 86400, maximo: 10 }] });
  for (let i = 0; i < 10; i += 1) {
    assert.equal(diario.comprobar('b').admitido, true);
    diario.anotar('b');
    ahora += 901;
  }
  assert.equal(diario.comprobar('b').admitido, false);
  assert.equal(diario.comprobar('b').reintentoSegundos, 5000 + 86400 - ahora);
  limite.anotar('b');
  assert.deepEqual(limite.comprobar('c'), { admitido: false, reintentoSegundos: 60 });
  assert.throws(() => crearLimiteVentanas({ ahoraSegundos: () => 0, reglas: [] }), TypeError);
});

const hashFalso = (n) => `$argon2id$v=19$m=19456,t=2,p=1$${String(n).padStart(22, 'A')}$${'B'.repeat(43)}`;
const ERRONEOS = ['00000000', '11111111', '22222222', '33333333', '44444444'];
const NO_VALIDO_SERVICIO = { resultado: 'codigo_no_valido' };
const RESTABLECIDO = { resultado: 'restablecido' };

function montarServicio() {
  const cuentas = [
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', correo: 'titular@example.test', password_hash: hashFalso(1) },
    { id_usuario: '5', rol: 'Usuario', estado: 'activo', correo: 'ajeno@example.test', password_hash: hashFalso(2) }
  ];
  const auditorias = [];
  const almacen = crearAlmacenRestablecimiento({ cuentas, auditorias });
  const reloj = { ahora: INICIO };
  const ahoraSegundos = () => reloj.ahora;
  const codigos = crearCodigoRestablecimiento({ clave: randomBytes(32), ahoraSegundos });
  const amplio = () => crearLimitadorIntentos({ ahora: () => Math.floor(performance.now()), ventanaFallosMs: 900000, maximoFallosPorOrigen: 1000, maximoFallosPorCuentaYOrigen: 1000, ventanaVolumenMs: 60000, maximoVolumenPorOrigen: 1000, maximoClaves: 1000, maximoTrabajos: 4, maximoUnidadesClave: 400 });
  const enviados = [];
  const tareas = [];
  let secuencia = 100;
  let origenes = 0;
  const servicio = crearRestablecimientoService({
    repositorio: almacen.repositorio,
    cuentaRepository: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidadRepository: { buscarHashPorId: async () => null },
    enTransaccion: almacen.enTransaccion,
    crearAuditoria: almacen.crearAuditoria,
    verificarContrasena: async () => false,
    generarHash: async () => hashFalso(++secuencia),
    hashReferencia: hashFalso(999),
    codigos,
    limitadorEmision: amplio(),
    limitadorReautenticacion: amplio(),
    limitadorCanje: amplio(),
    ahoraSegundos,
    enviador: { configurado: true, enviar: async (mensaje) => { enviados.push(mensaje); } },
    programar: (tarea) => { tareas.push(tarea()); },
    registrarFallo: () => {}
  });
  const solicitar = async (correo = 'titular@example.test') => {
    const respuesta = servicio.solicitarRecuperacion({ correo }, `origen-${++origenes}`);
    await Promise.all(tareas.splice(0));
    return respuesta;
  };
  const ultimoCodigo = () => /\b[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}\b/.exec(enviados.at(-1).text)[0];
  const canjear = (codigo, { correo = 'titular@example.test', contrasena_nueva = CLAVE_NUEVA } = {}) => servicio.restablecer({ correo, codigo, contrasena_nueva }, `origen-${++origenes}`);
  const emitirLargo = (idUsuario, passwordHash) => {
    const generado = codigos.emitir({ idUsuario, passwordHash });
    auditorias.push({ id_usuario: idUsuario, accion: ACCION_EMISION, entidad: 'usuarios', id_registro: '1', detalle: { resultado: 'exito', nonce_huella: generado.nonceHuella, exp: generado.exp } });
    return generado.codigo;
  };
  return { cuentas, auditorias, reloj, codigos, enviados, solicitar, ultimoCodigo, canjear, emitirLargo };
}

test('código corto: alfabeto Crockford de 32 símbolos, normalización (mayúsculas, espacios, guiones, O→0, I/L→1) y formas inválidas', () => {
  assert.equal(normalizarCodigoCorto('abcd-efgh'), 'ABCDEFGH');
  assert.equal(normalizarCodigoCorto(' ab cd - ef gh '), 'ABCDEFGH');
  assert.equal(normalizarCodigoCorto('oOiI-lL01'), '00111101');
  for (const invalido of ['ABCDEFGU', 'ABCDEFG', 'ABCDEFGHJ', 'ABCD-EFG!', '', 'r1.2.3.x.y', 7, null, 'A'.repeat(65), 'ABCDEFGÑ']) assert.equal(normalizarCodigoCorto(invalido), null);
});

test('código corto: 8 símbolos aleatorios del alfabeto, huella HMAC ligada a cuenta, emisión, hash y código, y vigencia exacta de 900 s', () => {
  const reloj = { ahora: INICIO };
  const codigos = crearCodigoRestablecimiento({ clave: randomBytes(32), ahoraSegundos: () => reloj.ahora });
  const vistos = new Set();
  for (let i = 0; i < 200; i += 1) {
    const emitido = codigos.emitirCorto({ idUsuario: '2', passwordHash: 'hash-uno' });
    assert.match(emitido.codigo, /^[0-9A-HJKMNP-TV-Z]{8}$/);
    assert.equal(emitido.codigoVisible, `${emitido.codigo.slice(0, 4)}-${emitido.codigo.slice(4)}`);
    vistos.add(emitido.codigo);
  }
  assert.ok(vistos.size > 190);
  const g = codigos.emitirCorto({ idUsuario: '2', passwordHash: 'hash-uno' });
  assert.equal(g.exp, INICIO + 900);
  assert.equal(g.codigoHuella.includes(g.codigo), false);
  const base = { idUsuario: '2', idEmision: g.idEmision, exp: g.exp, passwordHash: 'hash-uno', codigo: g.codigo, huella: g.codigoHuella };
  assert.equal(codigos.verificarCorto(base), true);
  assert.equal(codigos.verificarCorto({ ...base, codigo: g.codigoVisible.toLowerCase() }), true);
  for (const alterado of [{ passwordHash: 'hash-dos' }, { idUsuario: '3' }, { idEmision: 'f'.repeat(32) }, { exp: g.exp + 1 }, { codigo: `${g.codigo[0] === '0' ? '1' : '0'}${g.codigo.slice(1)}` }, { huella: 'f'.repeat(64) }, { huella: 'zz' }]) assert.equal(codigos.verificarCorto({ ...base, ...alterado }), false);
  reloj.ahora = INICIO + 899;
  assert.equal(codigos.verificarCorto(base), true);
  for (const segundos of [900, 901]) {
    reloj.ahora = INICIO + segundos;
    assert.equal(codigos.verificarCorto(base), false);
  }
});

test('intentos por emisión: 5 reservas por emisión, independientes entre emisiones, acotadas y vencidas con la emisión', () => {
  const reloj = { ahora: INICIO };
  const intentos = crearIntentosEmision({ ahoraSegundos: () => reloj.ahora, maximoClaves: 2 });
  for (let i = 0; i < 5; i += 1) assert.equal(intentos.reservar('a', INICIO + 900), true);
  assert.equal(intentos.reservar('a', INICIO + 900), false);
  assert.equal(intentos.reservar('b', INICIO + 900), true);
  assert.equal(intentos.reservar('c', INICIO + 900), false);
  reloj.ahora = INICIO + 901;
  assert.equal(intentos.reservar('a', INICIO + 900), false);
  assert.equal(intentos.reservar('c', INICIO + 1800), true);
  assert.throws(() => crearIntentosEmision({}), TypeError);
});

test('canje simultáneo: tres canjes con el mismo código y la misma contraseña, exactamente uno triunfa; el código usado no se reutiliza aunque la contraseña sea idéntica', async () => {
  const s = montarServicio();
  await s.solicitar();
  const codigo = s.ultimoCodigo();
  const antes = s.cuentas[0].password_hash;
  const resultados = await Promise.all([s.canjear(codigo), s.canjear(codigo.toLowerCase()), s.canjear(codigo.replace('-', ' '))]);
  assert.deepEqual(resultados.map((r) => r.resultado).sort(), ['codigo_no_valido', 'codigo_no_valido', 'restablecido']);
  const despues = s.cuentas[0].password_hash;
  assert.notEqual(despues, antes);
  assert.equal(s.auditorias.filter((a) => a.accion === ACCION_CANJE).length, 1);
  const fila = s.auditorias.find((a) => a.accion === ACCION_EMISION).detalle;
  const base = { idUsuario: '2', idEmision: fila.id_emision, exp: fila.exp, codigo, huella: fila.codigo_huella };
  assert.equal(s.codigos.verificarCorto({ ...base, passwordHash: antes }), true);
  assert.equal(s.codigos.verificarCorto({ ...base, passwordHash: despues }), false);
  assert.deepEqual(await s.canjear(codigo), NO_VALIDO_SERVICIO);
  assert.deepEqual(await s.canjear(codigo, { contrasena_nueva: 'otra-clave-nueva-ficticia' }), NO_VALIDO_SERVICIO);
  assert.equal(s.cuentas[0].password_hash, despues);
  assert.equal(s.auditorias.filter((a) => a.accion === ACCION_CANJE).length, 1);
});

test('intentos quemados: 5 intentos desde orígenes distintos queman la emisión aunque el sexto sea el código correcto; una emisión nueva vuelve a permitir el canje', async () => {
  const s = montarServicio();
  await s.solicitar();
  const codigo = s.ultimoCodigo();
  for (const erroneo of ERRONEOS) assert.deepEqual(await s.canjear(erroneo), NO_VALIDO_SERVICIO);
  const hash = s.cuentas[0].password_hash;
  assert.deepEqual(await s.canjear(codigo), NO_VALIDO_SERVICIO);
  assert.equal(s.cuentas[0].password_hash, hash);
  await s.solicitar();
  assert.notEqual(s.ultimoCodigo(), codigo);
  assert.deepEqual(await s.canjear(s.ultimoCodigo()), RESTABLECIDO);
});

test('intentos quemados: cuatro fallos y el código correcto en el quinto intento aún restablecen', async () => {
  const s = montarServicio();
  await s.solicitar();
  for (const erroneo of ERRONEOS.slice(0, 4)) assert.deepEqual(await s.canjear(erroneo), NO_VALIDO_SERVICIO);
  assert.deepEqual(await s.canjear(s.ultimoCodigo()), RESTABLECIDO);
});

test('caducidad: a 899 s el código corto sirve y a 900 s se rechaza', async () => {
  const a = montarServicio();
  await a.solicitar();
  a.reloj.ahora = INICIO + 899;
  assert.deepEqual(await a.canjear(a.ultimoCodigo()), RESTABLECIDO);
  const b = montarServicio();
  await b.solicitar();
  b.reloj.ahora = INICIO + 900;
  assert.deepEqual(await b.canjear(b.ultimoCodigo()), NO_VALIDO_SERVICIO);
});

test('invalidación: una emisión nueva anula el código corto anterior', async () => {
  const s = montarServicio();
  await s.solicitar();
  const primero = s.ultimoCodigo();
  await s.solicitar();
  const segundo = s.ultimoCodigo();
  assert.notEqual(primero, segundo);
  assert.deepEqual(await s.canjear(primero), NO_VALIDO_SERVICIO);
  assert.deepEqual(await s.canjear(segundo), RESTABLECIDO);
});

test('código largo del Administrador: sigue funcionando por el mismo canje y una emisión presencial posterior anula el código corto pendiente', async () => {
  const s = montarServicio();
  assert.deepEqual(await s.canjear(s.emitirLargo('2', s.cuentas[0].password_hash)), RESTABLECIDO);
  const t = montarServicio();
  await t.solicitar();
  const corto = t.ultimoCodigo();
  const largo = t.emitirLargo('2', t.cuentas[0].password_hash);
  assert.deepEqual(await t.canjear(corto), NO_VALIDO_SERVICIO);
  assert.deepEqual(await t.canjear(largo), RESTABLECIDO);
});

test('rechazo uniforme: código corto con forma válida contra correo inexistente, cuenta sin emisión o código de otra cuenta', async () => {
  const s = montarServicio();
  await s.solicitar();
  const codigo = s.ultimoCodigo();
  const respuestas = [await s.canjear('ABCD-EFGH'), await s.canjear('ABCD-EFGH', { correo: 'nadie@example.test' }), await s.canjear('ABCD-EFGH', { correo: 'ajeno@example.test' }), await s.canjear(codigo, { correo: 'ajeno@example.test' }), await s.canjear('no es un codigo')];
  for (const respuesta of respuestas) assert.deepEqual(respuesta, NO_VALIDO_SERVICIO);
});
