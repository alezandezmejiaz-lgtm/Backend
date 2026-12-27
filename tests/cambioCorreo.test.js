import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ErrorCorreo, crearEnviadorCorreo, leerConfiguracionCorreo, opcionesTransporte } from '../src/config/correoConfiguracion.js';
import { ErrorPerfilUsuarioRepository, crearPerfilUsuarioRepository } from '../src/repositories/perfilUsuarioRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { crearCambioCorreoService } from '../src/services/cambioCorreoService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { crearLimitadorIntentos } from '../src/utils/limitadorIntentos.js';
import { crearSolicitudCorreo, generarCodigoSeisDigitos } from '../src/utils/solicitudCorreoToken.js';
import { ASUNTO_PRUEBA, ejecutarCorreoPrueba } from '../scripts/enviarCorreoPrueba.js';
import { SequelizeSimulado } from './dobles/modelosDoble.js';
import { crearAlmacenPerfil } from './dobles/perfilDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_ACTUAL = 'clave-titular-ficticia';
const CODIGO = '482913';
const CLAVE_SMTP = 'clave-smtp-ficticia-solo-pruebas';
const ENTORNO_SMTP = Object.freeze({ SMTP_HOST: 'smtp.ejemplo.test', SMTP_PUERTO: '587', SMTP_USUARIO: 'usuario-smtp-ficticio', SMTP_CLAVE: CLAVE_SMTP, SMTP_REMITENTE: 'Licoreria Junin Currinchero <no-responder@ejemplo.test>' });
const ENTORNO_COMPLETO = Object.freeze({ ...ENTORNO_REVOCACION, RESTABLECIMIENTO_CLAVE: 'clave-ficticia-de-restablecimiento-solo-para-pruebas-9876543210', ...ENTORNO_SMTP });

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_ACTUAL)]).then(([admin, titular]) => ({ admin, titular })));

async function montar(t, { entorno = ENTORNO_COMPLETO, fallos = {}, fallaEnvio = false, codigos = [CODIGO] } = {}) {
  const h = await hashes();
  const cuentas = [
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', telefono: null, correo: 'admin@example.test', password_hash: h.admin },
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Dos', telefono: '0990000002', correo: 'titular@example.test', password_hash: h.titular },
    { id_usuario: '4', rol: 'Usuario', estado: 'activo', nombre_completo: 'Otro Titular', telefono: '0990000004', correo: 'otro@example.test', password_hash: h.titular }
  ];
  const auditorias = [];
  const almacen = crearAlmacenPerfil({ cuentas, auditorias, fallos });
  const registros = [];
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  t.after(() => Object.assign(console, originales));
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => [...PERMISOS_CARGA] },
    altas: { crearAuditoria: almacen.crearAuditoria, existeSesionCerrada: buscarCierresDoble(auditorias) },
    listados: {},
    perfilUsuario: almacen.repositorio
  };
  const reloj = { segundos: 1800000000 };
  const enviados = [];
  const transportes = [];
  const secuencia = [...codigos];
  const crearTransporte = (opciones) => {
    transportes.push(opciones);
    return {
      sendMail: async (mensaje) => {
        if (fallaEnvio) throw new Error(`smtp ${CLAVE_SMTP} secreto-interno`);
        enviados.push(mensaje);
      }
    };
  };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno, correo: { crearTransporte, ahoraSegundos: () => reloj.segundos, generarCodigo: () => secuencia.shift() ?? CODIGO } });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo, token, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(cuerpo !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const sesion = async (correo = 'titular@example.test') => (await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo, contrasena: CLAVE_ACTUAL } })).cuerpo.token;
  const sesionAdmin = async () => (await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: CLAVE_ADMIN } })).cuerpo.token;
  const solicitar = (token, cuerpo = { correo_nuevo: 'Nuevo@Example.test', contrasena: CLAVE_ACTUAL }) => pedir('POST', '/api/usuarios/perfil/correo/solicitud', { token, cuerpo });
  const verificar = (token, cuerpo) => pedir('POST', '/api/usuarios/perfil/correo/verificacion', { token, cuerpo });
  return { pedir, sesion, sesionAdmin, solicitar, verificar, cuentas, auditorias, almacen, registros, reloj, enviados, transportes, fallos };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const sinTexto = (valores, prohibidos) => {
  for (const texto of valores) for (const prohibido of prohibidos) assert.equal(String(texto).includes(prohibido), false, prohibido);
};

test('solicitud: 202 con token firmado, envía el código solo al correo nuevo normalizado y el código no aparece en respuesta, token, registros ni auditoría', async (t) => {
  const { sesion, solicitar, enviados, transportes, registros, auditorias, cuentas } = await montar(t);
  const token = await sesion();
  const r = await solicitar(token);
  assert.deepEqual([r.estado, Object.keys(r.cuerpo).sort(), r.cuerpo.expira_en_segundos, r.cabeceras.get('cache-control')], [202, ['expira_en_segundos', 'solicitud'], 900, 'no-store']);
  assert.equal(typeof r.cuerpo.solicitud, 'string');
  assert.equal(enviados.length, 1);
  assert.deepEqual([enviados[0].to, enviados[0].from, enviados[0].subject.includes('Licorería Junín Currinchero')], ['nuevo@example.test', ENTORNO_SMTP.SMTP_REMITENTE, true]);
  assert.equal(enviados[0].text.includes(CODIGO), true);
  assert.equal(enviados[0].text.includes('15 minutos'), true);
  assert.equal(/https?:\/\//i.test(enviados[0].text), false);
  assert.equal(enviados[0].text.includes('titular@example.test'), false);
  const carga = Buffer.from(r.cuerpo.solicitud.split('.')[1], 'base64url').toString('utf8');
  sinTexto([JSON.stringify(r.cuerpo), carga, JSON.stringify(auditorias), ...registros], [CODIGO, CLAVE_ACTUAL, CLAVE_SMTP]);
  assert.deepEqual(JSON.parse(carga).sub, '2');
  assert.equal(carga.includes('nuevo@example.test'), true);
  assert.equal(cuentas[1].correo, 'titular@example.test');
  assert.deepEqual([transportes.length, transportes[0].host, transportes[0].port, transportes[0].secure, transportes[0].requireTLS, transportes[0].connectionTimeout, transportes[0].socketTimeout], [1, 'smtp.ejemplo.test', 587, false, true, 10000, 10000]);
});

test('solicitud: contraseña incorrecta 403 credenciales_invalidas, no envía correo y no cierra la sesión', async (t) => {
  const { sesion, solicitar, enviados, pedir } = await montar(t);
  const token = await sesion();
  assert.deepEqual(resumen(await solicitar(token, { correo_nuevo: 'nuevo@example.test', contrasena: 'incorrecta-ficticia' })), error(403, 'credenciales_invalidas'));
  assert.equal(enviados.length, 0);
  assert.equal((await pedir('GET', '/api/usuarios/perfil', { token })).estado, 200);
});

test('solicitud: el mismo correo actual, aunque cambie la capitalización, responde 400 entrada_invalida sin enviar', async (t) => {
  const { sesion, solicitar, enviados } = await montar(t);
  const token = await sesion();
  for (const correo of ['titular@example.test', 'TITULAR@Example.Test']) assert.deepEqual(resumen(await solicitar(token, { correo_nuevo: correo, contrasena: CLAVE_ACTUAL })), error(400, 'entrada_invalida'), correo);
  assert.equal(enviados.length, 0);
});

test('solicitud y verificación: 401 sin sesión, con token inválido y con token de Administrador', async (t) => {
  const { sesion, sesionAdmin, solicitar, verificar, enviados } = await montar(t);
  await sesion();
  const admin = await sesionAdmin();
  for (const token of [undefined, 'a'.repeat(40), admin]) {
    for (const [operacion, cuerpo] of [[solicitar, { correo_nuevo: 'nuevo@example.test', contrasena: CLAVE_ACTUAL }], [verificar, { solicitud: 'x', codigo: CODIGO }]]) {
      const r = await operacion(token, cuerpo);
      assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store']);
    }
  }
  assert.equal(enviados.length, 0);
});

test('solicitud: cuerpos cerrados e inválidos responden 400 entrada_invalida, 413 y no consumen el envío', async (t) => {
  const { sesion, pedir, solicitar, enviados } = await montar(t);
  const token = await sesion();
  const invalidos = [{}, { correo_nuevo: 'nuevo@example.test' }, { contrasena: CLAVE_ACTUAL }, { correo_nuevo: 5, contrasena: CLAVE_ACTUAL }, { correo_nuevo: 'sin-arroba', contrasena: CLAVE_ACTUAL }, { correo_nuevo: 'a b@example.test', contrasena: CLAVE_ACTUAL }, { correo_nuevo: `${'a'.repeat(150)}@example.test`, contrasena: CLAVE_ACTUAL }, { correo_nuevo: 'nuevo@example.test', contrasena: '' }, { correo_nuevo: 'nuevo@example.test', contrasena: null }, { correo_nuevo: 'nuevo@example.test', contrasena: CLAVE_ACTUAL, rol: 'Administrador' }, [], 'texto'];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await solicitar(token, cuerpo)), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await pedir('POST', '/api/usuarios/perfil/correo/solicitud', { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.equal((await solicitar(token, { correo_nuevo: 'nuevo@example.test', contrasena: 'a'.repeat(5000) })).estado, 413);
  assert.equal(enviados.length, 0);
});

test('solicitud: el cuarto intento en 15 minutos responde 429 con Retry-After sin enviar otro correo', async (t) => {
  const { sesion, solicitar, enviados } = await montar(t, { codigos: ['111111', '222222', '333333', '444444'] });
  const token = await sesion();
  for (let n = 0; n < 3; n += 1) assert.equal((await solicitar(token)).estado, 202);
  const limitado = await solicitar(token);
  assert.deepEqual([limitado.estado, limitado.cuerpo, limitado.cabeceras.get('retry-after'), limitado.cabeceras.get('cache-control')], [429, { error: 'demasiados_intentos' }, '900', 'no-store']);
  assert.equal(enviados.length, 3);
});

test('solicitud: la respuesta es idéntica exista o no el correo nuevo en otra cuenta', async (t) => {
  const { sesion, solicitar } = await montar(t);
  const token = await sesion();
  const libre = await solicitar(token, { correo_nuevo: 'libre@example.test', contrasena: CLAVE_ACTUAL });
  const ocupado = await solicitar(token, { correo_nuevo: 'otro@example.test', contrasena: CLAVE_ACTUAL });
  assert.deepEqual([libre.estado, ocupado.estado, Object.keys(libre.cuerpo).sort(), Object.keys(ocupado.cuerpo).sort()], [202, 202, ['expira_en_segundos', 'solicitud'], ['expira_en_segundos', 'solicitud']]);
});

test('verificación: con el código correcto actualiza el correo, responde 200 {correo} con no-store, audita sin datos personales y el nuevo correo inicia sesión', async (t) => {
  const { sesion, solicitar, verificar, cuentas, auditorias, registros, pedir } = await montar(t);
  const token = await sesion();
  const { cuerpo: { solicitud } } = await solicitar(token);
  const r = await verificar(token, { solicitud, codigo: CODIGO });
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [200, { correo: 'nuevo@example.test' }, 'no-store']);
  assert.equal(cuentas[1].correo, 'nuevo@example.test');
  const fila = auditorias.find((a) => a.accion === 'actualizar_correo');
  assert.deepEqual([fila.id_usuario, fila.entidad, fila.id_registro, fila.detalle], ['2', 'usuarios', '2', { resultado: 'exito' }]);
  sinTexto([JSON.stringify(auditorias), ...registros], [CODIGO, solicitud, 'nuevo@example.test', 'titular@example.test', CLAVE_ACTUAL]);
  assert.equal((await pedir('GET', '/api/usuarios/perfil', { token })).cuerpo.correo, 'nuevo@example.test');
  const inicio = await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: 'nuevo@example.test', contrasena: CLAVE_ACTUAL } });
  assert.equal(inicio.estado, 200);
});

test('verificación: código incorrecto, mal formado o ajeno responde 400 codigo_invalido idéntico y no cambia el correo', async (t) => {
  const { sesion, solicitar, verificar, cuentas, auditorias } = await montar(t);
  const token = await sesion();
  const { cuerpo: { solicitud } } = await solicitar(token);
  for (const codigo of ['000000', '48291', '4829133', 'abcdef', ' 482913']) assert.deepEqual(resumen(await verificar(token, { solicitud, codigo })), error(400, 'codigo_invalido'), codigo);
  assert.deepEqual(resumen(await verificar(token, { solicitud: `${solicitud}x`, codigo: CODIGO })), error(400, 'codigo_invalido'));
  assert.deepEqual(resumen(await verificar(token, { solicitud: 'texto.sin.firma', codigo: CODIGO })), error(400, 'codigo_invalido'));
  assert.deepEqual([cuentas[1].correo, auditorias.some((a) => a.accion === 'actualizar_correo')], ['titular@example.test', false]);
});

test('verificación: cuerpo no cerrado responde 400 entrada_invalida', async (t) => {
  const { sesion, verificar } = await montar(t);
  const token = await sesion();
  for (const cuerpo of [{}, { solicitud: 'x' }, { codigo: CODIGO }, { solicitud: 5, codigo: CODIGO }, { solicitud: 'x', codigo: 482913 }, { solicitud: 'x', codigo: CODIGO, correo: 'a@b.c' }, []]) assert.deepEqual(resumen(await verificar(token, cuerpo)), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
});

test('verificación: la solicitud vencida a los 15 minutos responde 400 codigo_invalido', async (t) => {
  const { sesion, solicitar, verificar, reloj, cuentas } = await montar(t);
  const token = await sesion();
  const { cuerpo: { solicitud } } = await solicitar(token);
  reloj.segundos += 899;
  const vigente = await verificar(token, { solicitud, codigo: '000000' });
  assert.deepEqual(resumen(vigente), error(400, 'codigo_invalido'));
  reloj.segundos += 2;
  assert.deepEqual(resumen(await verificar(token, { solicitud, codigo: CODIGO })), error(400, 'codigo_invalido'));
  assert.equal(cuentas[1].correo, 'titular@example.test');
});

test('verificación: la solicitud de otro usuario responde 400 codigo_invalido y no cambia ninguna cuenta', async (t) => {
  const { sesion, solicitar, verificar, cuentas } = await montar(t);
  const titular = await sesion();
  const otro = await sesion('otro@example.test');
  const { cuerpo: { solicitud } } = await solicitar(titular);
  assert.deepEqual(resumen(await verificar(otro, { solicitud, codigo: CODIGO })), error(400, 'codigo_invalido'));
  assert.deepEqual([cuentas[1].correo, cuentas[2].correo], ['titular@example.test', 'otro@example.test']);
});

test('verificación: el correo que ya pertenece a otra cuenta responde 409 correo_no_disponible sin cambiar nada', async (t) => {
  const { sesion, solicitar, verificar, cuentas, auditorias } = await montar(t);
  const token = await sesion();
  const { cuerpo: { solicitud } } = await solicitar(token, { correo_nuevo: 'Otro@example.test', contrasena: CLAVE_ACTUAL });
  assert.deepEqual(resumen(await verificar(token, { solicitud, codigo: CODIGO })), error(409, 'correo_no_disponible'));
  assert.deepEqual([cuentas[1].correo, cuentas[2].correo, auditorias.some((a) => a.accion === 'actualizar_correo')], ['titular@example.test', 'otro@example.test', false]);
});

test('verificación: tras cinco intentos por solicitud el sexto responde 429 con Retry-After aunque el código sea correcto', async (t) => {
  const { sesion, solicitar, verificar, cuentas } = await montar(t);
  const token = await sesion();
  const { cuerpo: { solicitud } } = await solicitar(token);
  for (let n = 0; n < 5; n += 1) assert.deepEqual(resumen(await verificar(token, { solicitud, codigo: '000000' })), error(400, 'codigo_invalido'));
  const limitado = await verificar(token, { solicitud, codigo: CODIGO });
  assert.deepEqual([limitado.estado, limitado.cuerpo, limitado.cabeceras.get('retry-after'), limitado.cabeceras.get('cache-control')], [429, { error: 'demasiados_intentos' }, '900', 'no-store']);
  assert.equal(cuentas[1].correo, 'titular@example.test');
});

test('verificación: repetir la misma solicitud tras cambiar el correo responde 400 y no escribe ni audita otra vez', async (t) => {
  const { sesion, solicitar, verificar, cuentas, auditorias } = await montar(t);
  const token = await sesion();
  const { cuerpo: { solicitud } } = await solicitar(token);
  assert.equal((await verificar(token, { solicitud, codigo: CODIGO })).estado, 200);
  assert.deepEqual(resumen(await verificar(token, { solicitud, codigo: CODIGO })), error(400, 'codigo_invalido'));
  cuentas[1].correo = 'tercero@example.test';
  assert.deepEqual(resumen(await verificar(token, { solicitud, codigo: CODIGO })), error(400, 'codigo_invalido'));
  assert.deepEqual([cuentas[1].correo, auditorias.filter((a) => a.accion === 'actualizar_correo').length], ['tercero@example.test', 1]);
});

test('sin variables SMTP o sin clave de firma ambas rutas responden 503 correo_no_configurado y no se crea ningún transporte', async (t) => {
  const variantes = [{ ...ENTORNO_COMPLETO, SMTP_HOST: undefined }, { ...ENTORNO_COMPLETO, SMTP_CLAVE: '' }, { ...ENTORNO_COMPLETO, SMTP_PUERTO: 'abc' }, ENTORNO_REVOCACION, { ...ENTORNO_REVOCACION, ...ENTORNO_SMTP }];
  for (const entorno of variantes) {
    const { sesion, solicitar, verificar, transportes, enviados } = await montar(t, { entorno });
    const token = await sesion();
    assert.deepEqual(resumen(await solicitar(token)), error(503, 'correo_no_configurado'));
    assert.deepEqual(resumen(await verificar(token, { solicitud: 'x', codigo: CODIGO })), error(503, 'correo_no_configurado'));
    assert.deepEqual([transportes.length, enviados.length], [0, 0]);
  }
});

test('un fallo del transporte responde 503 sin detalles ni secretos en respuesta ni registros', async (t) => {
  const { sesion, solicitar, registros, enviados } = await montar(t, { fallaEnvio: true });
  const token = await sesion();
  const r = await solicitar(token);
  assert.deepEqual([r.estado, r.cuerpo], [503, { error: 'no_disponible' }]);
  assert.equal(enviados.length, 0);
  sinTexto([JSON.stringify(r.cuerpo), ...registros], [CLAVE_SMTP, 'secreto-interno', CODIGO, 'smtp.ejemplo.test']);
});

test('un fallo de escritura o de auditoría en la verificación responde 503 y revierte el correo', async (t) => {
  const { sesion, solicitar, verificar, cuentas, fallos } = await montar(t);
  const token = await sesion();
  const { cuerpo: { solicitud } } = await solicitar(token);
  fallos.auditar = (datos) => datos.accion === 'actualizar_correo';
  assert.deepEqual(resumen(await verificar(token, { solicitud, codigo: CODIGO })), error(503, 'no_disponible'));
  assert.equal(cuentas[1].correo, 'titular@example.test');
  fallos.auditar = undefined;
  fallos.actualizarCorreo = true;
  assert.deepEqual(resumen(await verificar(token, { solicitud, codigo: CODIGO })), error(503, 'no_disponible'));
  assert.equal(cuentas[1].correo, 'titular@example.test');
});

test('la cuenta que deja de estar activa responde 401 en la verificación', async (t) => {
  const { sesion, solicitar, verificar, cuentas } = await montar(t);
  const token = await sesion();
  const { cuerpo: { solicitud } } = await solicitar(token);
  cuentas[1].estado = 'inactivo';
  assert.deepEqual(resumen(await verificar(token, { solicitud, codigo: CODIGO })), error(401, 'sesion_no_valida'));
});

test('configuración SMTP: exige las cinco variables, el puerto 465 usa conexión segura y los demás STARTTLS obligatorio con tiempos de 10 s', () => {
  assert.equal(leerConfiguracionCorreo({}), null);
  assert.equal(leerConfiguracionCorreo(null), null);
  for (const faltante of Object.keys(ENTORNO_SMTP)) assert.equal(leerConfiguracionCorreo({ ...ENTORNO_SMTP, [faltante]: undefined }), null, faltante);
  for (const invalido of [{ SMTP_PUERTO: '0' }, { SMTP_PUERTO: '70000' }, { SMTP_PUERTO: '58x' }, { SMTP_HOST: 'host con espacio' }, { SMTP_REMITENTE: 'sin-arroba' }, { SMTP_REMITENTE: 'a@b.test\r\nBcc: x@y.test' }]) assert.equal(leerConfiguracionCorreo({ ...ENTORNO_SMTP, ...invalido }), null, JSON.stringify(invalido));
  const seguro = opcionesTransporte(leerConfiguracionCorreo({ ...ENTORNO_SMTP, SMTP_PUERTO: '465' }));
  assert.deepEqual([seguro.secure, seguro.requireTLS, seguro.port], [true, false, 465]);
  const starttls = opcionesTransporte(leerConfiguracionCorreo({ ...ENTORNO_SMTP, SMTP_PUERTO: '2525' }));
  assert.deepEqual([starttls.secure, starttls.requireTLS, starttls.connectionTimeout, starttls.greetingTimeout, starttls.socketTimeout, starttls.disableFileAccess, starttls.disableUrlAccess], [false, true, 10000, 10000, 10000, true, true]);
  assert.deepEqual(starttls.auth, { user: ENTORNO_SMTP.SMTP_USUARIO, pass: CLAVE_SMTP });
});

test('enviador: sin configuración rechaza correo_no_configurado sin crear transporte; con configuración valida el mensaje y oculta el detalle del fallo', async () => {
  let creados = 0;
  const sinConfiguracion = crearEnviadorCorreo({ configuracion: null, crearTransporte: () => { creados += 1; return {}; } });
  assert.equal(sinConfiguracion.configurado, false);
  await assert.rejects(sinConfiguracion.enviar({ destino: 'a@example.test', asunto: 'x', texto: 'y' }), { name: 'ErrorCorreo', codigo: 'correo_no_configurado' });
  assert.equal(creados, 0);
  const configuracion = leerConfiguracionCorreo(ENTORNO_SMTP);
  const enviador = crearEnviadorCorreo({ configuracion, crearTransporte: () => ({ sendMail: async () => { throw new Error(`falla ${CLAVE_SMTP}`); } }) });
  for (const mensaje of [{ destino: 'no-es-correo', asunto: 'x', texto: 'y' }, { destino: 'a@example.test', asunto: 'x\r\nBcc: z', texto: 'y' }, undefined]) await assert.rejects(enviador.enviar(mensaje), (e) => e instanceof ErrorCorreo && e.codigo === 'mensaje_invalido');
  await assert.rejects(enviador.enviar({ destino: 'a@example.test', asunto: 'x', texto: 'y' }), (e) => e instanceof ErrorCorreo && e.codigo === 'envio_fallido' && !e.message.includes(CLAVE_SMTP) && e.cause === undefined);
  const colgado = crearEnviadorCorreo({ configuracion, crearTransporte: () => ({ sendMail: () => new Promise(() => {}) }), tiempoMaximoMs: 20 });
  await assert.rejects(colgado.enviar({ destino: 'a@example.test', asunto: 'x', texto: 'y' }), { codigo: 'tiempo_agotado' });
  const sinMetodo = crearEnviadorCorreo({ configuracion, crearTransporte: () => ({}) });
  await assert.rejects(sinMetodo.enviar({ destino: 'a@example.test', asunto: 'x', texto: 'y' }), { codigo: 'transporte_invalido' });
});

test('token de solicitud: exige clave de 256 bits, el código de 6 dígitos nunca viaja y la clave de otra instancia no valida', async () => {
  const clave = Buffer.alloc(32, 7);
  const ahoraSegundos = () => 1800000000;
  assert.throws(() => crearSolicitudCorreo({ clave: Buffer.alloc(8), ahoraSegundos }), { name: 'TypeError' });
  assert.throws(() => crearSolicitudCorreo({ clave, ahoraSegundos: undefined }), { name: 'TypeError' });
  const firmador = crearSolicitudCorreo({ clave, ahoraSegundos });
  const solicitud = await firmador.emitir({ idUsuario: '2', correoNuevo: 'a@example.test', correoActual: 'b@example.test', codigo: CODIGO });
  assert.equal(Buffer.from(solicitud.split('.')[1], 'base64url').toString('utf8').includes(CODIGO), false);
  const datos = await firmador.leer(solicitud);
  assert.deepEqual([datos.idUsuario, datos.correoNuevo, datos.exp], ['2', 'a@example.test', 1800000900]);
  assert.equal(firmador.codigoCoincide({ datos, correoActual: 'b@example.test', codigo: CODIGO }), true);
  assert.equal(firmador.codigoCoincide({ datos, correoActual: 'c@example.test', codigo: CODIGO }), false);
  assert.equal(firmador.codigoCoincide({ datos, correoActual: 'b@example.test', codigo: '000000' }), false);
  assert.equal(await crearSolicitudCorreo({ clave: Buffer.alloc(32, 8), ahoraSegundos }).leer(solicitud), null);
  assert.equal(await firmador.leer(`${solicitud.slice(0, -2)}AA`), null);
  for (const codigo of ['', '12345', 'abcdef', 123456, undefined]) await assert.rejects(firmador.emitir({ idUsuario: '2', correoNuevo: 'a@example.test', correoActual: 'b@example.test', codigo }), { name: 'TypeError' });
  for (let n = 0; n < 50; n += 1) assert.match(generarCodigoSeisDigitos(), /^[0-9]{6}$/);
});

test('servicio: exige todas sus dependencias', () => {
  for (const dependencias of [undefined, {}, { repositorio: {} }]) assert.throws(() => crearCambioCorreoService(dependencias), { name: 'TypeError', message: 'Dependencias de cambio de correo incompletas.' });
});

test('servicio: las verificaciones simultáneas con el mismo código confirman una sola y la otra recibe 400', async () => {
  const cuentas = [{ id_usuario: '2', rol: 'Usuario', estado: 'activo', nombre_completo: 'T', telefono: null, correo: 'viejo@example.test', password_hash: 'h' }];
  const auditorias = [];
  const almacen = crearAlmacenPerfil({ cuentas, auditorias });
  const reloj = () => 1800000000;
  const solicitudes = crearSolicitudCorreo({ clave: Buffer.alloc(32, 3), ahoraSegundos: reloj });
  const servicio = crearCambioCorreoService({
    repositorio: almacen.repositorio,
    identidadRepository: { buscarHashPorId: async () => 'h' },
    verificarContrasena: async () => true,
    enTransaccion: almacen.enTransaccion,
    crearAuditoria: almacen.crearAuditoria,
    limitador: crearLimitadorIntentos({ ahora: () => 0, ventanaFallosMs: 1000, maximoFallosPorOrigen: 3, maximoFallosPorCuentaYOrigen: 3, ventanaVolumenMs: 1000, maximoVolumenPorOrigen: 50, maximoClaves: 100, maximoTrabajos: 4, maximoUnidadesClave: 400 }),
    enviador: { configurado: true, enviar: async () => {} },
    solicitudes,
    generarCodigo: () => CODIGO,
    ahoraSegundos: reloj
  });
  const usuario = { id_usuario: '2', rol: 'Usuario' };
  const { solicitud } = await servicio.solicitar(usuario, { correo_nuevo: 'nuevo@example.test', contrasena: 'x' });
  const resultados = await Promise.allSettled([servicio.verificar(usuario, { solicitud, codigo: CODIGO }), servicio.verificar(usuario, { solicitud, codigo: CODIGO })]);
  assert.deepEqual(resultados.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.deepEqual([resultados.find((r) => r.status === 'rejected').reason.estado, resultados.find((r) => r.status === 'rejected').reason.codigo], [400, 'codigo_invalido']);
  assert.deepEqual([cuentas[0].correo, auditorias.filter((a) => a.accion === 'actualizar_correo').length], ['nuevo@example.test', 1]);
});

function modeloDoble(respuesta) {
  return { opciones: [], sequelize: new SequelizeSimulado(), async findOne() { return null; }, async update(valores, opciones) { this.opciones.push({ valores, ...opciones }); if (respuesta instanceof Error) throw respuesta; return respuesta; } };
}

test('repositorio: actualizarCorreo es un UPDATE condicionado por el correo anterior, exige transacción, valida entradas y clasifica el duplicado', async () => {
  const usuarioModel = modeloDoble([1]);
  const repositorio = crearPerfilUsuarioRepository({ usuarioModel, rolModel: {} });
  const transaction = { id: 't' };
  const fecha = new Date();
  assert.equal(await repositorio.actualizarCorreo({ idUsuario: '2', correoAnterior: 'a@example.test', correoNuevo: 'b@example.test', fecha }, transaction), 1);
  assert.deepEqual([usuarioModel.opciones[0].valores, usuarioModel.opciones[0].where, usuarioModel.opciones[0].logging], [{ correo: 'b@example.test', updated_at: fecha }, { id_usuario: '2', correo: 'a@example.test', estado: 'activo' }, false]);
  await assert.rejects(repositorio.actualizarCorreo({ idUsuario: '2', correoAnterior: 'a@example.test', correoNuevo: 'b@example.test', fecha }), (e) => e.codigo === 'transaccion_requerida');
  for (const cambio of [{ idUsuario: 'abc' }, { correoAnterior: '' }, { correoNuevo: 5 }, { fecha: 'ayer' }]) await assert.rejects(repositorio.actualizarCorreo({ idUsuario: '2', correoAnterior: 'a@example.test', correoNuevo: 'b@example.test', fecha, ...cambio }, transaction), (e) => e.codigo === 'entrada_invalida');
  const duplicado = Object.assign(new Error('Duplicate secreto-interno'), { name: 'SequelizeUniqueConstraintError', fields: { 'usuarios.correo': 'b@example.test' } });
  await assert.rejects(crearPerfilUsuarioRepository({ usuarioModel: modeloDoble(duplicado), rolModel: {} }).actualizarCorreo({ idUsuario: '2', correoAnterior: 'a@example.test', correoNuevo: 'b@example.test', fecha }, transaction), (e) => e instanceof ErrorPerfilUsuarioRepository && e.codigo === 'correo_duplicado' && !e.message.includes('secreto'));
  const ajeno = Object.assign(new Error('x'), { name: 'SequelizeUniqueConstraintError', fields: { otra: 1 } });
  await assert.rejects(crearPerfilUsuarioRepository({ usuarioModel: modeloDoble(ajeno), rolModel: {} }).actualizarCorreo({ idUsuario: '2', correoAnterior: 'a@example.test', correoNuevo: 'b@example.test', fecha }, transaction), (e) => e.codigo === 'escritura_fallida');
  await assert.rejects(crearPerfilUsuarioRepository({ usuarioModel: modeloDoble([2]), rolModel: {} }).actualizarCorreo({ idUsuario: '2', correoAnterior: 'a@example.test', correoNuevo: 'b@example.test', fecha }, transaction), (e) => e.codigo === 'escritura_fallida');
});

test('script de prueba: envía un único correo fijo al destino indicado o al remitente y solo imprime enviado o fallo con un código', async () => {
  const salida = [];
  const enviados = [];
  const crearTransporte = () => ({ sendMail: async (mensaje) => { enviados.push(mensaje); } });
  assert.equal(await ejecutarCorreoPrueba({ entorno: ENTORNO_SMTP, argumentos: ['destino@example.test'], crearTransporte, escribir: (texto) => salida.push(texto) }), true);
  assert.equal(await ejecutarCorreoPrueba({ entorno: ENTORNO_SMTP, argumentos: [], crearTransporte, escribir: (texto) => salida.push(texto) }), true);
  assert.deepEqual(enviados.map((m) => [m.to, m.subject]), [['destino@example.test', ASUNTO_PRUEBA], ['no-responder@ejemplo.test', ASUNTO_PRUEBA]]);
  assert.equal(ASUNTO_PRUEBA, 'Prueba de correo de Licoreria Junin Currinchero');
  assert.deepEqual(salida, ['enviado', 'enviado']);
  const fallidas = [];
  assert.equal(await ejecutarCorreoPrueba({ entorno: ENTORNO_SMTP, crearTransporte: () => ({ sendMail: async () => { throw new Error(`falla ${CLAVE_SMTP} smtp.ejemplo.test`); } }), escribir: (texto) => fallidas.push(texto) }), false);
  assert.equal(await ejecutarCorreoPrueba({ entorno: {}, crearTransporte, escribir: (texto) => fallidas.push(texto) }), false);
  assert.equal(await ejecutarCorreoPrueba({ entorno: ENTORNO_SMTP, argumentos: ['no-es-correo'], crearTransporte, escribir: (texto) => fallidas.push(texto) }), false);
  assert.deepEqual(fallidas, ['fallo: envio_fallido', 'fallo: correo_no_configurado', 'fallo: destino_invalido']);
  assert.equal(enviados.length, 2);
});
