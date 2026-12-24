import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { crearConfiguracionRepository } from '../src/repositories/configuracionRepository.js';
import { crearDatosBancariosService } from '../src/services/datosBancariosService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const CLAVE = 'clave-ficticia-de-prueba';
const RUTA = '/api/pagos/banca-movil/datos';
const CUENTA = {
  banco: 'Banco Ficticio',
  titular: 'Titular Ficticio Prueba',
  tipo_cuenta: 'ahorros',
  numero_cuenta: '1000000001'
};

async function montar(t, { respuesta = { datos: CUENTA }, conLectura = true, falla = false } = {}) {
  const password_hash = await generarHash(CLAVE);
  const cuentas = [
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: 'admin@example.test', password_hash },
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', correo: 'usuario@example.test', password_hash }
  ];
  const llamadas = [];
  const escritura = async () => { throw new Error('escritura-no-permitida'); };
  const configuracion = {
    leerConfiguracion: async () => { llamadas.push('leerConfiguracion'); return null; },
    leerConfiguracionBloqueada: escritura,
    actualizarConfiguracion: escritura,
    ...(conLectura ? { leerDatosBancarios: async () => { llamadas.push('leerDatosBancarios'); if (falla) throw new Error('SELECT secreto-interno'); return typeof respuesta === 'function' ? respuesta() : respuesta; } } : {})
  };
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => ['categorias.crear', 'productos.crear', 'inventario.registrar'] },
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    listados: {},
    configuracion
  };
  const registros = [];
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  t.after(() => Object.assign(console, originales));
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { token, origen, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(origen ? { Origin: origen } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(crudo ? { 'Content-Type': 'application/json' } : {}) }, body: crudo });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciar = async (ruta, correo) => (await pedir('POST', ruta, { crudo: JSON.stringify({ correo, contrasena: CLAVE }) })).cuerpo.token;
  return { pedir, llamadas, registros, cuentas, sesionUsuario: () => iniciar('/api/usuarios/sesion', 'usuario@example.test'), sesionAdmin: () => iniciar('/api/admin/sesion', 'admin@example.test') };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];

test('sin la operación de lectura en el repositorio de configuración la ruta no existe', async (t) => {
  const { pedir, sesionUsuario, llamadas } = await montar(t, { conLectura: false });
  assert.deepEqual(resumen(await pedir('GET', RUTA, { token: await sesionUsuario() })), error(404, 'no_encontrado'));
  assert.deepEqual(llamadas, []);
});

test('401 sesion_no_valida sin credencial, con token inválido, con token de Administrador o con la cuenta inactiva, sin leer la configuración', async (t) => {
  const { pedir, sesionUsuario, sesionAdmin, cuentas, llamadas } = await montar(t);
  const usuario = await sesionUsuario();
  const admin = await sesionAdmin();
  for (const token of [undefined, 'a'.repeat(40), admin]) {
    const r = await pedir('GET', RUTA, { token });
    assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store']);
  }
  cuentas[1].estado = 'inactivo';
  assert.deepEqual(resumen(await pedir('GET', RUTA, { token: usuario })), error(401, 'sesion_no_valida'));
  assert.deepEqual(llamadas, []);
});

test('200 con solo los campos de presentación: banco, titular, tipo de cuenta y número, sin caché y sin datos internos de la fila', async (t) => {
  const { pedir, sesionUsuario, registros } = await montar(t, { respuesta: { datos: { ...CUENTA, cedula: '0000000000', correo: 'interno@example.test', observaciones: 'nota interna', id_banco: 7 } } });
  const r = await pedir('GET', RUTA, { token: await sesionUsuario() });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cabeceras.get('x-content-type-options')], [200, 'no-store', 'nosniff']);
  assert.deepEqual(r.cuerpo, { banco: 'Banco Ficticio', titular: 'Titular Ficticio Prueba', tipo_cuenta: 'ahorros', numero_cuenta: '1000000001' });
  for (const prohibido of ['0000000000', 'interno@example.test', 'nota interna', 'id_banco']) assert.equal(JSON.stringify(r.cuerpo).includes(prohibido), false, prohibido);
  for (const linea of registros) assert.equal(linea.includes('1000000001'), false);
});

test('acepta beneficiario como sinónimo de titular, tipo de cuenta ausente o nulo como null y el JSON como texto', async (t) => {
  const { banco, numero_cuenta } = CUENTA;
  for (const datos of [{ banco, beneficiario: 'Beneficiario Ficticio', numero_cuenta }, JSON.stringify({ banco, beneficiario: 'Beneficiario Ficticio', tipo_cuenta: null, numero_cuenta })]) {
    const { pedir, sesionUsuario } = await montar(t, { respuesta: { datos } });
    const r = await pedir('GET', RUTA, { token: await sesionUsuario() });
    assert.deepEqual(r.cuerpo, { banco, titular: 'Beneficiario Ficticio', tipo_cuenta: null, numero_cuenta });
  }
  const { pedir, sesionUsuario } = await montar(t, { respuesta: { datos: { banco: ' Banco Ficticio ', titular: ' Titular ', numero_cuenta: ' 1000000001 ' } } });
  assert.deepEqual((await pedir('GET', RUTA, { token: await sesionUsuario() })).cuerpo, { banco: 'Banco Ficticio', titular: 'Titular', tipo_cuenta: null, numero_cuenta: '1000000001' });
});

test('404 si no hay fila de configuración o la fila no tiene datos bancarios', async (t) => {
  for (const respuesta of [null, { datos: null }, { datos: undefined }]) {
    const { pedir, sesionUsuario } = await montar(t, { respuesta });
    const r = await pedir('GET', RUTA, { token: await sesionUsuario() });
    assert.deepEqual([...resumen(r), r.cabeceras.get('cache-control')], [404, { error: 'no_encontrado' }, 'no-store'], JSON.stringify(respuesta));
  }
});

test('503 no_disponible y sin detalles si el JSON no es interpretable o la lectura falla: falla cerrado', async (t) => {
  const invalidos = ['{no-json', '[]', '[{"banco":"x"}]', 5, true, {}, { banco: 'B', titular: 'T' }, { titular: 'T', numero_cuenta: '1000000001' }, { banco: 'B', numero_cuenta: '1000000001' }, { banco: 'B', titular: 'T', numero_cuenta: '12345' }, { banco: 'B', titular: 'T', numero_cuenta: 'ABC-123456' }, { banco: 'B', titular: 'T', numero_cuenta: 1000000001 }, { banco: '', titular: 'T', numero_cuenta: '1000000001' }, { banco: 'B', titular: 'T\n', numero_cuenta: '1000000001' }, { banco: 'x'.repeat(101), titular: 'T', numero_cuenta: '1000000001' }, { banco: 'B', titular: 'T', tipo_cuenta: 5, numero_cuenta: '1000000001' }, { banco: 'B', titular: 'T', tipo_cuenta: '', numero_cuenta: '1000000001' }];
  for (const datos of invalidos) {
    const { pedir, sesionUsuario } = await montar(t, { respuesta: { datos } });
    const r = await pedir('GET', RUTA, { token: await sesionUsuario() });
    assert.deepEqual([...resumen(r), r.cabeceras.get('cache-control')], [503, { error: 'no_disponible' }, 'no-store'], JSON.stringify(datos));
    assert.equal(JSON.stringify(r.cuerpo).includes('1000000001'), false);
  }
  const falla = await montar(t, { falla: true });
  const r = await falla.pedir('GET', RUTA, { token: await falla.sesionUsuario() });
  assert.deepEqual([...resumen(r), JSON.stringify(r.cuerpo).includes('secreto')], [503, { error: 'no_disponible' }, false]);
});

test('la operación es de solo lectura: no escribe en la configuración, no habilita la banca móvil y solo admite GET', async (t) => {
  const { pedir, sesionUsuario, llamadas } = await montar(t);
  const token = await sesionUsuario();
  assert.equal((await pedir('GET', RUTA, { token })).estado, 200);
  for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await pedir(metodo, RUTA, { token })).estado, 404, metodo);
  assert.deepEqual(llamadas, ['leerDatosBancarios']);
  assert.equal((await pedir('GET', '/api/negocio')).estado, 404);
});

test('CORS: el origen de la app puede leer la ruta con GET y la preflight no exige sesión', async (t) => {
  const { pedir } = await montar(t);
  const r = await pedir('OPTIONS', RUTA, { origen: 'https://localhost' });
  assert.deepEqual([r.estado, r.cabeceras.get('access-control-allow-origin'), r.cabeceras.get('access-control-allow-methods'), r.cabeceras.get('access-control-allow-credentials')], [204, 'https://localhost', 'GET', null]);
  assert.equal((await pedir('OPTIONS', RUTA, { origen: 'https://otro.example.test' })).cabeceras.get('access-control-allow-origin'), null);
});

test('servicio y repositorio: dependencias incompletas, lectura de solo la columna bancaria y errores sin detalles', async () => {
  assert.throws(() => crearDatosBancariosService({}), TypeError);
  assert.throws(() => crearDatosBancariosService({ repositorio: {} }), TypeError);
  const llamadas = [];
  const sequelize = { literal: (texto) => texto };
  const modelo = (respuesta) => ({ sequelize, findOne: async (opciones) => { llamadas.push(opciones); if (respuesta instanceof Error) throw respuesta; return respuesta; }, update: async () => [1] });
  const repo = crearConfiguracionRepository({ configuracionModel: modelo({ datos_bancarios_json: CUENTA }) });
  assert.deepEqual(await repo.leerDatosBancarios(), { datos: CUENTA });
  assert.deepEqual([llamadas[0].attributes, llamadas[0].order, llamadas[0].transaction, llamadas[0].lock], [['datos_bancarios_json'], [['id_configuracion', 'ASC']], undefined, undefined]);
  assert.deepEqual(await crearConfiguracionRepository({ configuracionModel: modelo({ datos_bancarios_json: null }) }).leerDatosBancarios(), { datos: null });
  assert.equal(await crearConfiguracionRepository({ configuracionModel: modelo(null) }).leerDatosBancarios(), null);
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo'], [1062, 'consulta_fallida']]) await assert.rejects(crearConfiguracionRepository({ configuracionModel: modelo(Object.assign(new Error('SELECT secreto'), { original: { errno } })) }).leerDatosBancarios(), (e) => e.codigo === codigo && !e.message.includes('secreto'));
});
