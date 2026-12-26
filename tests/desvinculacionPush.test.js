import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { crearCuentasAdminService } from '../src/services/cuentasAdminService.js';
import { crearPushBeams } from '../src/services/pushBeamsService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { crearLimitadorIntentos } from '../src/utils/limitadorIntentos.js';
import { catalogoPermisos, crearAlmacenCuentasAdmin } from './dobles/cuentasAdminDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const INSTANCIA = '11111111-2222-3333-4444-555555555555';
const CLAVE_BEAMS = 'clave-beams-ficticia-de-prueba';
const CLAVE_ADMIN = 'clave-admin-ficticia';
const HASH_FORMA = `$argon2id$v=19$m=19456,t=2,p=1$${'A'.repeat(22)}$${'B'.repeat(43)}`;
const CODIGOS = [...PERMISOS_CARGA, 'cuentas.consultar', 'cuentas.activar', 'cuentas.desactivar'];
const esperado = (rol, id) => `${rol === 'Usuario' ? 'u' : 'a'}${createHmac('sha256', CLAVE_BEAMS).update(`${rol}:${id}`).digest('hex').slice(0, 32)}`;
const actor = (id) => ({ id_usuario: id, rol: 'Administrador' });

function vigilarRed(t) {
  const intentos = [];
  const originales = { fetch: globalThis.fetch, http: http.request, https: https.request, conectar: net.Socket.prototype.connect, readFileSync: fs.readFileSync, openSync: fs.openSync };
  globalThis.fetch = (...argumentos) => { intentos.push(['fetch', String(argumentos[0])]); throw new Error('red prohibida'); };
  http.request = () => { intentos.push(['http']); throw new Error('red prohibida'); };
  https.request = () => { intentos.push(['https']); throw new Error('red prohibida'); };
  net.Socket.prototype.connect = function conectar() { intentos.push(['socket']); throw new Error('red prohibida'); };
  fs.readFileSync = (...argumentos) => { if (/\.env/.test(String(argumentos[0]))) intentos.push(['env', 'readFileSync']); return originales.readFileSync(...argumentos); };
  fs.openSync = (...argumentos) => { if (/\.env/.test(String(argumentos[0]))) intentos.push(['env', 'openSync']); return originales.openSync(...argumentos); };
  t.after(() => { globalThis.fetch = originales.fetch; http.request = originales.http; https.request = originales.https; net.Socket.prototype.connect = originales.conectar; fs.readFileSync = originales.readFileSync; fs.openSync = originales.openSync; });
  return intentos;
}

function crearClienteFalso({ falla = false, colgado = false, sinBorrado = false } = {}) {
  const llamadas = { borrados: [], publicaciones: [], opciones: null };
  const crearCliente = (opciones) => {
    llamadas.opciones = opciones;
    return {
      generateToken: (id) => ({ token: `token-ficticio-${id}` }),
      publishToUsers: async (usuarios, carga) => { llamadas.publicaciones.push({ usuarios, carga }); return { publishId: 'x' }; },
      deleteUser: sinBorrado ? undefined : async (id) => { llamadas.borrados.push(id); if (colgado) return new Promise(() => {}); if (falla) throw new Error('fallo del proveedor con datos secretos'); }
    };
  };
  return { crearCliente, llamadas };
}

function montarServicio({ cuentas, desvincularPush, auditorias = [] }) {
  const permisos = catalogoPermisos(CODIGOS);
  const almacen = crearAlmacenCuentasAdmin({ cuentas, permisos, rolPermisos: permisos.map((p) => ({ id_rol: '1', id_permiso: p.id_permiso })), auditorias, fallos: {} });
  const servicio = crearCuentasAdminService({ repositorio: almacen.repositorio, autorizarPermisos: async () => CODIGOS, identidadRepository: { buscarHashPorId: async () => 'hash' }, verificarContrasena: async () => true, generarHash: async () => HASH_FORMA, enTransaccion: almacen.enTransaccion, crearAuditoria: almacen.crearAuditoria, limitadorReautenticacion: crearLimitadorIntentos({ ahora: () => 0, ventanaFallosMs: 1000, maximoFallosPorOrigen: 50, maximoFallosPorCuentaYOrigen: 50, ventanaVolumenMs: 1000, maximoVolumenPorOrigen: 50, maximoClaves: 100, maximoTrabajos: 4, maximoUnidadesClave: 400 }), ...(desvincularPush === undefined ? {} : { desvincularPush }), esperar: async () => {} });
  return { servicio, auditorias };
}

const cuentasBase = () => [
  { id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'A', correo: 'a@example.test' },
  { id_usuario: '2', rol: 'Administrador', estado: 'activo', nombre_completo: 'B', correo: 'b@example.test' },
  { id_usuario: '3', rol: 'Usuario', estado: 'activo', nombre_completo: 'C', correo: 'c@example.test' },
  { id_usuario: '4', rol: 'Usuario', estado: 'inactivo', nombre_completo: 'D', correo: 'd@example.test' },
  { id_usuario: '5', rol: 'Usuario', estado: 'bloqueado', nombre_completo: 'E', correo: 'e@example.test' }
];

test('desactivar una cuenta Usuario o Administrador desvincula su dispositivo una sola vez, después del commit y con su rol; la respuesta no cambia', async () => {
  const llamadas = [];
  const auditorias = [];
  const { servicio } = montarServicio({ cuentas: cuentasBase(), auditorias, desvincularPush: async (datos) => { llamadas.push({ datos, auditoriasAlLlamar: auditorias.length }); } });
  assert.deepEqual(await servicio.cambiarEstadoCuenta(actor('1'), '3', { estado: 'inactivo' }), { id_usuario: '3', estado: 'inactivo', cambio: true });
  assert.deepEqual(await servicio.cambiarEstadoCuenta(actor('1'), '2', { estado: 'inactivo', contrasena_actual: 'x' }), { id_usuario: '2', estado: 'inactivo', cambio: true });
  assert.deepEqual(llamadas, [{ datos: { rol: 'Usuario', idUsuario: '3' }, auditoriasAlLlamar: 1 }, { datos: { rol: 'Administrador', idUsuario: '2' }, auditoriasAlLlamar: 2 }]);
});

test('activar una cuenta, repetir el mismo estado, una transición rechazada o una entrada inválida no desvinculan nada', async () => {
  const llamadas = [];
  const { servicio } = montarServicio({ cuentas: cuentasBase(), desvincularPush: async (datos) => { llamadas.push(datos); } });
  assert.equal((await servicio.cambiarEstadoCuenta(actor('1'), '4', { estado: 'activo' })).cambio, true);
  assert.equal((await servicio.cambiarEstadoCuenta(actor('1'), '4', { estado: 'activo' })).cambio, false);
  assert.equal((await servicio.cambiarEstadoCuenta(actor('1'), '3', { estado: 'activo' })).cambio, false);
  await assert.rejects(servicio.cambiarEstadoCuenta(actor('1'), '5', { estado: 'inactivo' }), { estado: 409, codigo: 'transicion_no_permitida' });
  await assert.rejects(servicio.cambiarEstadoCuenta(actor('1'), '5', { estado: 'bloqueado' }), { estado: 400, codigo: 'entrada_invalida' });
  await assert.rejects(servicio.cambiarEstadoCuenta(actor('1'), '1', { estado: 'inactivo', contrasena_actual: 'x' }), { estado: 403, codigo: 'operacion_sobre_si_mismo' });
  assert.deepEqual(llamadas, []);
});

test('si el puerto de desvinculación falla la operación sigue siendo exitosa y la auditoría no lleva texto del push', async () => {
  const auditorias = [];
  const { servicio } = montarServicio({ cuentas: cuentasBase(), auditorias, desvincularPush: async () => { throw new Error('fallo del proveedor con datos secretos'); } });
  assert.deepEqual(await servicio.cambiarEstadoCuenta(actor('1'), '3', { estado: 'inactivo' }), { id_usuario: '3', estado: 'inactivo', cambio: true });
  const fila = auditorias.find((a) => a.accion === 'desactivar_cuenta');
  assert.deepEqual(fila.detalle, { resultado: 'exito', estado_anterior: 'activo', estado_nuevo: 'inactivo' });
  assert.equal(/secreto|push|beams/i.test(JSON.stringify(auditorias)), false);
});

test('el puerto desvincularPush es opcional y debe ser una función; sin él la desactivación funciona igual', async () => {
  assert.throws(() => montarServicio({ cuentas: cuentasBase(), desvincularPush: 5 }), { name: 'TypeError', message: 'Dependencias de cuentas administrativas incompletas.' });
  const { servicio } = montarServicio({ cuentas: cuentasBase() });
  assert.deepEqual(await servicio.cambiarEstadoCuenta(actor('1'), '3', { estado: 'inactivo' }), { id_usuario: '3', estado: 'inactivo', cambio: true });
});

test('push sin credenciales: desvincularUsuario es un no-op sin cliente, sin red y sin leer .env', async (t) => {
  const intentos = vigilarRed(t);
  const { crearCliente, llamadas } = crearClienteFalso();
  for (const credenciales of [{}, { instanceId: INSTANCIA }, { secretKey: CLAVE_BEAMS }]) {
    const push = crearPushBeams({ ...credenciales, crearCliente });
    assert.equal(await push.desvincularUsuario({ rol: 'Usuario', idUsuario: '7' }), undefined);
    assert.deepEqual(push.estadisticas(), { publicados: 0, fallidos: 0, tiempo_agotado: 0 });
  }
  assert.deepEqual([llamadas.opciones, llamadas.borrados, intentos], [null, [], []]);
});

test('push configurado: pide al SDK deleteUser con el identificador opaco del rol correcto, sin tocar publishToUsers ni la red real', async (t) => {
  const intentos = vigilarRed(t);
  const { crearCliente, llamadas } = crearClienteFalso();
  const push = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente });
  await push.desvincularUsuario({ rol: 'Usuario', idUsuario: '7' });
  await push.desvincularUsuario({ rol: 'Administrador', idUsuario: '7' });
  assert.deepEqual(llamadas.borrados, [esperado('Usuario', '7'), esperado('Administrador', '7')]);
  assert.notEqual(llamadas.borrados[0], llamadas.borrados[1]);
  assert.equal(llamadas.publicaciones.length, 0);
  assert.equal(/Ana|correo|@/.test(JSON.stringify(llamadas.borrados)), false);
  assert.deepEqual([push.estadisticas(), intentos], [{ publicados: 0, fallidos: 0, tiempo_agotado: 0 }, []]);
});

test('push configurado: un error del SDK, un cliente sin deleteUser o datos inválidos se absorben, se cuentan como fallidos y nunca lanzan', async () => {
  const fallos = [];
  const { crearCliente } = crearClienteFalso({ falla: true });
  const push = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente, alFallar: (codigo) => fallos.push(codigo) });
  await assert.doesNotReject(push.desvincularUsuario({ rol: 'Usuario', idUsuario: '7' }));
  await assert.doesNotReject(push.desvincularUsuario({ rol: 'Otro', idUsuario: '7' }));
  await assert.doesNotReject(push.desvincularUsuario({ rol: 'Usuario', idUsuario: '07' }));
  await assert.doesNotReject(push.desvincularUsuario());
  assert.deepEqual(push.estadisticas(), { publicados: 0, fallidos: 4, tiempo_agotado: 0 });
  assert.deepEqual(fallos, ['fallidos', 'fallidos', 'fallidos', 'fallidos']);
  const sin = crearClienteFalso({ sinBorrado: true });
  const pushSin = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente: sin.crearCliente });
  await assert.doesNotReject(pushSin.desvincularUsuario({ rol: 'Usuario', idUsuario: '7' }));
  assert.equal(pushSin.estadisticas().fallidos, 1);
});

test('push configurado: un proveedor colgado agota el tiempo máximo, se cuenta como tiempo_agotado y no bloquea', async () => {
  const { crearCliente } = crearClienteFalso({ colgado: true });
  const push = crearPushBeams({ instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente, tiempoMaximoMs: 20 });
  const inicio = Date.now();
  await assert.doesNotReject(push.desvincularUsuario({ rol: 'Administrador', idUsuario: '3' }));
  assert.equal(Date.now() - inicio < 2000, true);
  assert.deepEqual(push.estadisticas(), { publicados: 0, fallidos: 0, tiempo_agotado: 1 });
});

test('composición: PATCH /api/admin/cuentas/:id/estado desactiva y desvincula en Beams solo con credenciales; activar no desvincula y sin credenciales no hay llamadas', async (t) => {
  const hashAdmin = await generarHash(CLAVE_ADMIN);
  const fecha = new Date('2026-01-01T00:00:00.000Z');
  const base = { telefono: null, fecha_nacimiento: '1990-01-01', created_at: fecha, updated_at: fecha, password_hash: hashAdmin };
  const montar = async (configurado) => {
    const cuentas = [
      { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin@example.test' },
      { ...base, id_usuario: '3', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Tres', correo: 'titular@example.test' },
      { ...base, id_usuario: '4', rol: 'Usuario', estado: 'inactivo', nombre_completo: 'Inactivo Cuatro', correo: 'inactivo@example.test' }
    ];
    const permisos = catalogoPermisos(CODIGOS);
    const auditorias = [];
    const almacen = crearAlmacenCuentasAdmin({ cuentas, permisos, rolPermisos: permisos.map((p) => ({ id_rol: '1', id_permiso: p.id_permiso })), auditorias, fallos: {} });
    const repositorios = {
      registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
      cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
      identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
      permisos: { codigosDeRol: almacen.codigosDeRol },
      altas: { crearAuditoria: almacen.crearAuditoria, existeSesionCerrada: buscarCierresDoble(auditorias) },
      listados: {},
      cuentasAdmin: almacen.repositorio
    };
    const { crearCliente, llamadas } = crearClienteFalso();
    const push = crearPushBeams(configurado ? { instanceId: INSTANCIA, secretKey: CLAVE_BEAMS, crearCliente } : { crearCliente });
    const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, push, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
    const servidor = await abrirServidorLocal(app, t);
    const pedir = async (metodo, ruta, { token, cuerpo } = {}) => {
      const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method: metodo, headers: { ...(cuerpo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
      const texto = await r.text();
      return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null };
    };
    const token = (await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: CLAVE_ADMIN } })).cuerpo.token;
    return { pedir, token, llamadas, push };
  };
  const con = await montar(true);
  const desactivada = await con.pedir('PATCH', '/api/admin/cuentas/3/estado', { token: con.token, cuerpo: { estado: 'inactivo' } });
  assert.deepEqual([desactivada.estado, desactivada.cuerpo], [200, { id_usuario: '3', estado: 'inactivo', cambio: true }]);
  assert.deepEqual(con.llamadas.borrados, [esperado('Usuario', '3')]);
  const repetida = await con.pedir('PATCH', '/api/admin/cuentas/3/estado', { token: con.token, cuerpo: { estado: 'inactivo' } });
  assert.equal(repetida.cuerpo.cambio, false);
  const activada = await con.pedir('PATCH', '/api/admin/cuentas/4/estado', { token: con.token, cuerpo: { estado: 'activo' } });
  assert.equal(activada.cuerpo.cambio, true);
  assert.deepEqual(con.llamadas.borrados, [esperado('Usuario', '3')]);
  const sin = await montar(false);
  const respuesta = await sin.pedir('PATCH', '/api/admin/cuentas/3/estado', { token: sin.token, cuerpo: { estado: 'inactivo' } });
  assert.deepEqual([respuesta.estado, respuesta.cuerpo.cambio, sin.llamadas.borrados, sin.llamadas.opciones], [200, true, [], null]);
});
