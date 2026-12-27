import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ErrorPerfilUsuarioRepository, crearPerfilUsuarioRepository } from '../src/repositories/perfilUsuarioRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { crearPerfilUsuarioService } from '../src/services/perfilUsuarioService.js';
import { generarHash, verificarContrasena as verificarContrasenaReal } from '../src/utils/hashContrasena.js';
import { crearLimitadorIntentos } from '../src/utils/limitadorIntentos.js';
import { SequelizeSimulado } from './dobles/modelosDoble.js';
import { crearAlmacenPerfil } from './dobles/perfilDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_ACTUAL = 'clave-titular-ficticia';
const CLAVE_NUEVA = 'clave-nueva-ficticia-1';
const HASH_FORMA = `$argon2id$v=19$m=19456,t=2,p=1$${'A'.repeat(22)}$${'B'.repeat(43)}`;

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_ACTUAL)]).then(([admin, titular]) => ({ admin, titular })));

async function montar(t, { conServicio = true, fallos = {} } = {}) {
  const h = await hashes();
  const cuentas = [
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', telefono: null, correo: 'admin@example.test', password_hash: h.admin },
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Dos', telefono: '0990000002', correo: 'titular@example.test', password_hash: h.titular },
    { id_usuario: '3', rol: 'Usuario', estado: 'inactivo', nombre_completo: 'Inactivo Tres', telefono: '0990000003', correo: 'inactivo@example.test', password_hash: h.titular }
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
    listados: {}
  };
  if (conServicio) repositorios.perfilUsuario = almacen.repositorio;
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo, token, crudo, origen } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(origen ? { Origin: origen } : {}), ...(cuerpo !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciar = async (contrasena = CLAVE_ACTUAL, correo = 'titular@example.test') => pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo, contrasena } });
  const sesionUsuario = async () => (await iniciar()).cuerpo.token;
  const sesionAdmin = async () => (await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: CLAVE_ADMIN } })).cuerpo.token;
  return { pedir, iniciar, sesionUsuario, sesionAdmin, cuentas, auditorias, almacen, registros, fallos };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const claves = (objeto) => Object.keys(objeto).sort();
const cambiar = (token, contrasena_actual = CLAVE_ACTUAL, contrasena_nueva = CLAVE_NUEVA) => ({ token, cuerpo: { contrasena_actual, contrasena_nueva } });
const sinSecretos = ({ auditorias, registros, respuestas = [] }, secretos) => {
  for (const texto of [JSON.stringify(auditorias), JSON.stringify(respuestas), ...registros]) for (const secreto of secretos) assert.equal(texto.includes(secreto), false, secreto);
};

test('sin repositorios.perfilUsuario las rutas no existen y el CORS conserva los métodos anteriores', async (t) => {
  const { pedir, sesionUsuario } = await montar(t, { conServicio: false });
  const token = await sesionUsuario();
  assert.deepEqual(resumen(await pedir('PUT', '/api/usuarios/contrasena', cambiar(token))), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await pedir('PATCH', '/api/usuarios/perfil', { token, cuerpo: { nombre_completo: 'N' } })), error(404, 'no_encontrado'));
  const previa = await pedir('OPTIONS', '/api/usuarios/contrasena', { origen: 'https://localhost' });
  assert.deepEqual([previa.estado, previa.cabeceras.get('access-control-allow-methods')], [204, 'GET,POST,DELETE']);
});

test('con el servicio la preflight de Capacitor admite PUT y PATCH y el origen ajeno no recibe permiso', async (t) => {
  const { pedir } = await montar(t);
  const previa = await pedir('OPTIONS', '/api/usuarios/contrasena', { origen: 'https://localhost' });
  assert.deepEqual([previa.estado, previa.cabeceras.get('access-control-allow-origin'), previa.cabeceras.get('access-control-allow-methods')], [204, 'https://localhost', 'GET,POST,PUT,PATCH,DELETE']);
  assert.equal((await pedir('OPTIONS', '/api/usuarios/perfil', { origen: 'https://ajeno.test' })).cabeceras.get('access-control-allow-origin'), null);
});

test('401 sesion_no_valida sin credencial, con token inválido, con token administrativo y con cuenta inactiva, también con cuerpo mal formado', async (t) => {
  const { pedir, sesionUsuario, sesionAdmin, cuentas } = await montar(t);
  const usuario = await sesionUsuario();
  const admin = await sesionAdmin();
  const operaciones = [['PUT', '/api/usuarios/contrasena', { contrasena_actual: CLAVE_ACTUAL, contrasena_nueva: CLAVE_NUEVA }], ['PATCH', '/api/usuarios/perfil', { nombre_completo: 'N' }]];
  for (const [metodo, ruta, cuerpo] of operaciones) {
    for (const token of [undefined, 'a'.repeat(40), admin]) {
      const r = await pedir(metodo, ruta, { token, cuerpo });
      assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store'], `${metodo} ${ruta}`);
    }
    assert.deepEqual(resumen(await pedir(metodo, ruta, { crudo: '{no-json' })), error(401, 'sesion_no_valida'));
  }
  cuentas[1].estado = 'inactivo';
  for (const [metodo, ruta, cuerpo] of operaciones) assert.deepEqual(resumen(await pedir(metodo, ruta, { token: usuario, cuerpo })), error(401, 'sesion_no_valida'));
});

test('cambio de contraseña: 200, la sesión vigente y las anteriores dejan de valer, solo sirve la nueva y la auditoría no lleva secretos', async (t) => {
  const { pedir, iniciar, sesionUsuario, cuentas, auditorias, registros, almacen } = await montar(t);
  const token = await sesionUsuario();
  const otraSesion = await sesionUsuario();
  assert.equal((await pedir('GET', '/api/usuarios/perfil', { token })).estado, 200);
  const hashAnterior = cuentas[1].password_hash;
  const r = await pedir('PUT', '/api/usuarios/contrasena', cambiar(token));
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [200, { actualizada: true }, 'no-store']);
  assert.notEqual(cuentas[1].password_hash, hashAnterior);
  assert.match(cuentas[1].password_hash, /^\$argon2id\$/);
  assert.equal(almacen.contadores.actualizacionesHash, 1);
  for (const anterior of [token, otraSesion]) {
    assert.deepEqual(resumen(await pedir('GET', '/api/usuarios/perfil', { token: anterior })), error(401, 'sesion_no_valida'));
    assert.deepEqual(resumen(await pedir('PUT', '/api/usuarios/contrasena', cambiar(anterior, CLAVE_NUEVA, 'otra-clave-nueva-2'))), error(401, 'sesion_no_valida'));
  }
  assert.equal((await iniciar(CLAVE_ACTUAL)).estado, 401);
  const nueva = await iniciar(CLAVE_NUEVA);
  assert.equal(nueva.estado, 200);
  assert.equal((await pedir('GET', '/api/usuarios/perfil', { token: nueva.cuerpo.token })).estado, 200);
  const fila = auditorias.find((a) => a.accion === 'cambio_contrasena');
  assert.deepEqual([fila.id_usuario, fila.entidad, fila.id_registro, fila.detalle], ['2', 'usuarios', '2', { resultado: 'exito' }]);
  assert.equal(auditorias.filter((a) => a.accion === 'cambio_contrasena').length, 1);
  sinSecretos({ auditorias, registros, respuestas: [r.cuerpo] }, [CLAVE_ACTUAL, CLAVE_NUEVA, hashAnterior, cuentas[1].password_hash, 'titular@example.test', 'password_hash']);
  assert.equal(registros.includes('PUT /api/usuarios/contrasena -> 200'), true);
});

test('cambio de contraseña: estructura inválida 400 entrada_invalida, política 400 contrasena_debil y 413, sin consumir presupuesto ni escribir', async (t) => {
  const { pedir, sesionUsuario, almacen, cuentas } = await montar(t);
  const token = await sesionUsuario();
  const hash = cuentas[1].password_hash;
  const invalidos = [{}, { contrasena_actual: CLAVE_ACTUAL }, { contrasena_nueva: CLAVE_NUEVA }, { contrasena_actual: '', contrasena_nueva: CLAVE_NUEVA }, { contrasena_actual: CLAVE_ACTUAL, contrasena_nueva: 5 }, { contrasena_actual: null, contrasena_nueva: CLAVE_NUEVA }, { contrasena_actual: CLAVE_ACTUAL, contrasena_nueva: CLAVE_NUEVA, correo: 'x@example.test' }, { contrasena_actual: CLAVE_ACTUAL, contrasena_nueva: CLAVE_NUEVA, password_hash: 'x' }, [], 'texto'];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await pedir('PUT', '/api/usuarios/contrasena', { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await pedir('PUT', '/api/usuarios/contrasena', { token })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('PUT', '/api/usuarios/contrasena', { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.equal((await pedir('PUT', '/api/usuarios/contrasena', cambiar(token, CLAVE_ACTUAL, 'a'.repeat(5000)))).estado, 413);
  for (const debil of ['1234567', 'a'.repeat(129), 'sustituto-\ud800-suelto', CLAVE_ACTUAL, '']) assert.deepEqual(resumen(await pedir('PUT', '/api/usuarios/contrasena', cambiar(token, CLAVE_ACTUAL, debil))), error(400, 'contrasena_debil'), debil);
  assert.deepEqual(resumen(await pedir('PUT', '/api/usuarios/contrasena', cambiar(token, 'otra-actual-ficticia', 'otra-actual-ficticia'))), error(400, 'contrasena_debil'));
  assert.deepEqual([cuentas[1].password_hash, almacen.contadores.lecturasBloqueadas], [hash, 0]);
  assert.equal((await pedir('PUT', '/api/usuarios/contrasena', cambiar(token, CLAVE_ACTUAL, 'a'.repeat(8)))).estado, 200);
});

test('cambio de contraseña: contraseña actual incorrecta 403 contado y el sexto intento 429 aunque sea correcta', async (t) => {
  const { pedir, sesionUsuario, cuentas, almacen, auditorias } = await montar(t);
  const token = await sesionUsuario();
  const hash = cuentas[1].password_hash;
  for (let n = 0; n < 5; n += 1) assert.deepEqual(resumen(await pedir('PUT', '/api/usuarios/contrasena', cambiar(token, 'incorrecta-ficticia'))), error(403, 'reautenticacion_invalida'));
  const limitado = await pedir('PUT', '/api/usuarios/contrasena', cambiar(token));
  assert.deepEqual([limitado.estado, limitado.cuerpo, limitado.cabeceras.get('cache-control')], [429, { error: 'demasiados_intentos' }, 'no-store']);
  assert.deepEqual([cuentas[1].password_hash, almacen.contadores.lecturasBloqueadas, auditorias.some((a) => a.accion === 'cambio_contrasena')], [hash, 0, false]);
});

test('cambio de contraseña: fallo de auditoría o de escritura responde 503 sin cambiar el hash ni la sesión', async (t) => {
  const { pedir, sesionUsuario, cuentas, fallos, registros, auditorias } = await montar(t);
  const token = await sesionUsuario();
  const hash = cuentas[1].password_hash;
  fallos.auditar = (datos) => datos.accion === 'cambio_contrasena';
  assert.deepEqual(resumen(await pedir('PUT', '/api/usuarios/contrasena', cambiar(token))), error(503, 'no_disponible'));
  assert.equal(cuentas[1].password_hash, hash);
  fallos.auditar = undefined;
  fallos.actualizar = true;
  assert.deepEqual(resumen(await pedir('PUT', '/api/usuarios/contrasena', cambiar(token))), error(503, 'no_disponible'));
  fallos.actualizar = false;
  fallos.lectura = true;
  assert.deepEqual(resumen(await pedir('PUT', '/api/usuarios/contrasena', cambiar(token))), error(503, 'no_disponible'));
  fallos.lectura = false;
  assert.equal(cuentas[1].password_hash, hash);
  assert.equal((await pedir('GET', '/api/usuarios/perfil', { token })).estado, 200);
  sinSecretos({ auditorias, registros }, ['secreto-interno']);
  assert.equal((await pedir('PUT', '/api/usuarios/contrasena', cambiar(token))).estado, 200);
});

test('perfil: actualiza nombre y teléfono con los validadores del registro, devuelve el perfil sin correo ni hash y audita solo los nombres de campo', async (t) => {
  const { pedir, sesionUsuario, cuentas, auditorias, registros } = await montar(t);
  const token = await sesionUsuario();
  const r = await pedir('PATCH', '/api/usuarios/perfil', { token, cuerpo: { nombre_completo: 'Nombre Actualizado' } });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(r.cuerpo, { id_usuario: '2', nombre_completo: 'Nombre Actualizado', telefono: '0990000002', rol: 'Usuario' });
  assert.deepEqual(claves(r.cuerpo), ['id_usuario', 'nombre_completo', 'rol', 'telefono']);
  const completo = await pedir('PATCH', '/api/usuarios/perfil', { token, cuerpo: { nombre_completo: 'Otro Nombre', telefono: '0991234567' } });
  assert.deepEqual(completo.cuerpo, { id_usuario: '2', nombre_completo: 'Otro Nombre', telefono: '0991234567', rol: 'Usuario' });
  const soloTelefono = await pedir('PATCH', '/api/usuarios/perfil', { token, cuerpo: { telefono: '0997654321' } });
  assert.deepEqual(soloTelefono.cuerpo, { id_usuario: '2', nombre_completo: 'Otro Nombre', telefono: '0997654321', rol: 'Usuario' });
  assert.deepEqual(auditorias.filter((a) => a.accion === 'actualizar_perfil').map((a) => [a.id_usuario, a.entidad, a.id_registro, a.detalle]), [['2', 'usuarios', '2', { resultado: 'exito', campos: ['nombre_completo'] }], ['2', 'usuarios', '2', { resultado: 'exito', campos: ['nombre_completo', 'telefono'] }], ['2', 'usuarios', '2', { resultado: 'exito', campos: ['telefono'] }]]);
  assert.equal(cuentas[1].correo, 'titular@example.test');
  assert.equal(cuentas[1].password_hash.startsWith('$argon2id$'), true);
  sinSecretos({ auditorias, registros }, ['Nombre Actualizado', 'Otro Nombre', '0991234567', '0997654321', 'titular@example.test', 'password_hash']);
  sinSecretos({ auditorias: [], registros: [], respuestas: [r.cuerpo, completo.cuerpo, soloTelefono.cuerpo] }, ['titular@example.test', 'password_hash']);
  assert.deepEqual(resumen(await pedir('GET', '/api/usuarios/perfil', { token })), [200, { id_usuario: '2', nombre_completo: 'Otro Nombre', telefono: '0997654321', correo: 'titular@example.test', rol: 'Usuario' }]);
});

test('GET perfil: devuelve los datos del titular autenticado sin campos sensibles y con no-store', async (t) => {
  const { pedir, sesionUsuario, cuentas } = await montar(t);
  const token = await sesionUsuario();
  const r = await pedir('GET', '/api/usuarios/perfil', { token });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(r.cuerpo, { id_usuario: '2', nombre_completo: 'Titular Dos', telefono: '0990000002', correo: 'titular@example.test', rol: 'Usuario' });
  assert.deepEqual(claves(r.cuerpo), ['correo', 'id_usuario', 'nombre_completo', 'rol', 'telefono']);
  const texto = JSON.stringify(r.cuerpo);
  for (const prohibido of ['password', 'hash', 'fecha_nacimiento', 'estado', 'argon2', cuentas[1].password_hash]) assert.equal(texto.includes(prohibido), false, prohibido);
  cuentas[1].telefono = null;
  assert.deepEqual((await pedir('GET', '/api/usuarios/perfil', { token })).cuerpo.telefono, null);
});

test('GET perfil: cada Usuario ve solo su propia fila y no admite parámetros que seleccionen otra cuenta', async (t) => {
  const { pedir, iniciar, cuentas, almacen } = await montar(t);
  cuentas.push({ id_usuario: '4', rol: 'Usuario', estado: 'activo', nombre_completo: 'Otro Titular', telefono: '0990000004', correo: 'otro@example.test', password_hash: cuentas[1].password_hash });
  const propio = (await iniciar()).cuerpo.token;
  const ajeno = (await iniciar(CLAVE_ACTUAL, 'otro@example.test')).cuerpo.token;
  assert.equal((await pedir('GET', '/api/usuarios/perfil', { token: propio })).cuerpo.id_usuario, '2');
  assert.equal((await pedir('GET', '/api/usuarios/perfil', { token: ajeno })).cuerpo.id_usuario, '4');
  for (const consulta of ['?id_usuario=4', '?id=4', '?correo=otro@example.test']) {
    const r = await pedir('GET', `/api/usuarios/perfil${consulta}`, { token: propio });
    assert.deepEqual([r.estado, r.cuerpo.id_usuario, r.cuerpo.correo], [200, '2', 'titular@example.test'], consulta);
  }
  assert.deepEqual(resumen(await pedir('GET', '/api/usuarios/4', { token: propio })), error(404, 'no_encontrado'));
  assert.equal(almacen.contadores.lecturasPerfil >= 5, true);
});

test('GET perfil: 401 sin credencial, con token inválido, con token administrativo y con cuenta inactiva; 503 ante fallo de lectura', async (t) => {
  const { pedir, sesionUsuario, sesionAdmin, cuentas, fallos } = await montar(t);
  const token = await sesionUsuario();
  const admin = await sesionAdmin();
  for (const credencial of [undefined, 'a'.repeat(40), admin]) {
    const r = await pedir('GET', '/api/usuarios/perfil', { token: credencial });
    assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store']);
  }
  fallos.lecturaPerfil = true;
  assert.deepEqual(resumen(await pedir('GET', '/api/usuarios/perfil', { token })), error(503, 'no_disponible'));
  fallos.lecturaPerfil = false;
  cuentas[1].estado = 'inactivo';
  assert.deepEqual(resumen(await pedir('GET', '/api/usuarios/perfil', { token })), error(401, 'sesion_no_valida'));
  cuentas[1].estado = 'activo';
  cuentas[1].rol = 'Administrador';
  assert.deepEqual(resumen(await pedir('GET', '/api/usuarios/perfil', { token })), error(401, 'sesion_no_valida'));
});

test('GET perfil: sin el servicio de perfil conserva la respuesta mínima {rol}', async (t) => {
  const { pedir, sesionUsuario } = await montar(t, { conServicio: false });
  const token = await sesionUsuario();
  assert.deepEqual(resumen(await pedir('GET', '/api/usuarios/perfil', { token })), [200, { rol: 'Usuario' }]);
});

test('perfil: repetir los mismos valores responde 200 sin escribir ni auditar y el correo nunca cambia', async (t) => {
  const { pedir, sesionUsuario, auditorias, cuentas } = await montar(t);
  const token = await sesionUsuario();
  const r = await pedir('PATCH', '/api/usuarios/perfil', { token, cuerpo: { nombre_completo: 'Titular Dos', telefono: '0990000002' } });
  assert.deepEqual(resumen(r), [200, { id_usuario: '2', nombre_completo: 'Titular Dos', telefono: '0990000002', rol: 'Usuario' }]);
  assert.equal(auditorias.some((a) => a.accion === 'actualizar_perfil'), false);
  for (const cuerpo of [{ correo: 'nuevo@example.test' }, { nombre_completo: 'Nuevo', correo: 'nuevo@example.test' }, { correo: null }]) assert.deepEqual(resumen(await pedir('PATCH', '/api/usuarios/perfil', { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual([cuentas[1].correo, cuentas[1].nombre_completo], ['titular@example.test', 'Titular Dos']);
});

test('perfil: cuerpos inválidos 400, 413 y fallos 503 sin cambios', async (t) => {
  const { pedir, sesionUsuario, cuentas, fallos, auditorias } = await montar(t);
  const token = await sesionUsuario();
  const invalidos = [{}, [], 'texto', null, { nombre_completo: '' }, { nombre_completo: '   ' }, { nombre_completo: 'a'.repeat(151) }, { nombre_completo: 'con\u0007control' }, { nombre_completo: 5 }, { nombre_completo: null }, { telefono: '' }, { telefono: null }, { telefono: 'a'.repeat(21) }, { telefono: 12345 }, { rol: 'Administrador' }, { estado: 'activo' }, { password_hash: 'x' }, { id_usuario: '9' }, { nombre_completo: 'Valido', rol: 'Administrador' }];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await pedir('PATCH', '/api/usuarios/perfil', { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await pedir('PATCH', '/api/usuarios/perfil', { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('PATCH', '/api/usuarios/perfil', { token })), error(400, 'entrada_invalida'));
  assert.equal((await pedir('PATCH', '/api/usuarios/perfil', { token, cuerpo: { nombre_completo: 'a'.repeat(5000) } })).estado, 413);
  fallos.auditar = (datos) => datos.accion === 'actualizar_perfil';
  assert.deepEqual(resumen(await pedir('PATCH', '/api/usuarios/perfil', { token, cuerpo: { nombre_completo: 'Cambio Fallido' } })), error(503, 'no_disponible'));
  fallos.auditar = undefined;
  fallos.lectura = true;
  assert.deepEqual(resumen(await pedir('PATCH', '/api/usuarios/perfil', { token, cuerpo: { nombre_completo: 'Cambio Fallido' } })), error(503, 'no_disponible'));
  assert.equal(cuentas[1].nombre_completo, 'Titular Dos');
  assert.equal(auditorias.some((a) => a.accion === 'actualizar_perfil'), false);
});

function montarServicio({ cuentas, fallos = {}, verificarContrasena = async () => true, generarHashFalso, maximoFallos = 5, hashActual } = {}) {
  const auditorias = [];
  const almacen = crearAlmacenPerfil({ cuentas, auditorias, fallos });
  let numero = 0;
  const servicio = crearPerfilUsuarioService({
    repositorio: almacen.repositorio,
    identidadRepository: { buscarHashPorId: async (id) => { if (hashActual?.falla) throw new Error('SELECT secreto-interno'); return cuentas.find((c) => c.id_usuario === id)?.password_hash ?? null; } },
    verificarContrasena,
    generarHash: generarHashFalso ?? (async () => `${HASH_FORMA}#${++numero}`),
    enTransaccion: almacen.enTransaccion,
    crearAuditoria: almacen.crearAuditoria,
    limitador: crearLimitadorIntentos({ ahora: () => 0, ventanaFallosMs: 1000, maximoFallosPorOrigen: 50, maximoFallosPorCuentaYOrigen: maximoFallos, ventanaVolumenMs: 1000, maximoVolumenPorOrigen: 50, maximoClaves: 100, maximoTrabajos: 4, maximoUnidadesClave: 400 })
  });
  return { servicio, almacen, auditorias };
}

const titular = () => [{ id_usuario: '2', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular', telefono: null, password_hash: 'hash-original' }];
const usuario = { id_usuario: '2', rol: 'Usuario' };
const cuerpoCambio = { contrasena_actual: 'actual-ficticia', contrasena_nueva: 'nueva-ficticia-1' };

test('cambio de contraseña: dos cambios simultáneos con la misma contraseña actual confirman uno y el otro recibe 409 conflicto por el UPDATE condicionado', async () => {
  for (let repeticion = 0; repeticion < 20; repeticion += 1) {
    const cuentas = titular();
    const { servicio, almacen, auditorias } = montarServicio({ cuentas });
    const resultados = await Promise.allSettled([servicio.cambiarContrasena(usuario, { ...cuerpoCambio, contrasena_nueva: 'nueva-ficticia-1' }, 'o'), servicio.cambiarContrasena(usuario, { ...cuerpoCambio, contrasena_nueva: 'nueva-ficticia-2' }, 'o')]);
    assert.deepEqual(resultados.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    assert.deepEqual([resultados.find((r) => r.status === 'rejected').reason.estado, resultados.find((r) => r.status === 'rejected').reason.codigo], [409, 'conflicto']);
    assert.deepEqual([almacen.contadores.actualizacionesHash, auditorias.filter((a) => a.accion === 'cambio_contrasena').length], [1, 1]);
    assert.notEqual(cuentas[0].password_hash, 'hash-original');
  }
});

test('cambio de contraseña: el UPDATE condicionado que afecta 0 filas responde 409 y revierte', async () => {
  const cuentas = titular();
  const { servicio, auditorias } = montarServicio({ cuentas });
  const original = cuentas[0].password_hash;
  const repositorio = { leerPerfil: async () => null, leerCuentaBloqueada: async () => ({ ...cuentas[0] }), actualizarPasswordHash: async () => 0, actualizarPerfil: async () => 0 };
  const sinFilas = crearPerfilUsuarioService({ repositorio, identidadRepository: { buscarHashPorId: async () => original }, verificarContrasena: async () => true, generarHash: async () => HASH_FORMA, enTransaccion: (trabajo) => trabajo({}), crearAuditoria: async (datos) => auditorias.push(datos), limitador: crearLimitadorIntentos({ ahora: () => 0, ventanaFallosMs: 1000, maximoFallosPorOrigen: 5, maximoFallosPorCuentaYOrigen: 5, ventanaVolumenMs: 1000, maximoVolumenPorOrigen: 50, maximoClaves: 100, maximoTrabajos: 4, maximoUnidadesClave: 400 }) });
  await assert.rejects(sinFilas.cambiarContrasena(usuario, cuerpoCambio, 'o'), { estado: 409, codigo: 'conflicto' });
  assert.equal(auditorias.length, 0);
  assert.equal(cuentas[0].password_hash, original);
  void servicio;
});

test('cambio de contraseña: un fallo de infraestructura del verificador, de la lectura del hash o del generador responde 503 sin contabilizar fallo', async () => {
  for (const variante of ['verificador', 'lectura', 'generador']) {
    const cuentas = titular();
    const estado = { falla: true };
    const hashActual = { falla: false };
    const { servicio, almacen } = montarServicio({
      cuentas,
      maximoFallos: 2,
      hashActual,
      verificarContrasena: async () => { if (variante === 'verificador' && estado.falla) throw new Error('argon2 secreto-interno'); return true; },
      generarHashFalso: async () => { if (variante === 'generador' && estado.falla) throw new Error('argon2 secreto-interno'); return HASH_FORMA; }
    });
    hashActual.falla = variante === 'lectura';
    for (let n = 0; n < 4; n += 1) {
      const rechazo = await servicio.cambiarContrasena(usuario, cuerpoCambio, 'o').then(() => null, (e) => e);
      assert.deepEqual([rechazo.estado, rechazo.codigo, rechazo.message.includes('secreto')], [503, 'no_disponible', false], variante);
    }
    assert.deepEqual([cuentas[0].password_hash, almacen.contadores.lecturasBloqueadas], ['hash-original', 0], variante);
    estado.falla = false;
    hashActual.falla = false;
    assert.deepEqual(await servicio.cambiarContrasena(usuario, cuerpoCambio, 'o'), { actualizada: true }, variante);
  }
});

test('cambio de contraseña: un hash propio con formato no admitido es 403 contado (verificador real)', async () => {
  const cuentas = titular();
  cuentas[0].password_hash = 'texto-plano-sin-formato';
  const { servicio } = montarServicio({ cuentas, verificarContrasena: verificarContrasenaReal, maximoFallos: 2 });
  for (let n = 0; n < 2; n += 1) await assert.rejects(servicio.cambiarContrasena(usuario, cuerpoCambio, 'o'), { estado: 403, codigo: 'reautenticacion_invalida' });
  await assert.rejects(servicio.cambiarContrasena(usuario, cuerpoCambio, 'o'), { estado: 429, codigo: 'demasiados_intentos' });
});

test('perfil: la cuenta que deja de estar activa o de ser Usuario entre la autenticación y la escritura recibe 401 sin escribir', async () => {
  const cuentas = titular();
  const { servicio, auditorias } = montarServicio({ cuentas });
  cuentas[0].estado = 'inactivo';
  await assert.rejects(servicio.actualizarPerfil(usuario, { nombre_completo: 'Nuevo' }), { estado: 401, codigo: 'sesion_no_valida' });
  await assert.rejects(servicio.cambiarContrasena(usuario, cuerpoCambio, 'o'), { estado: 401, codigo: 'sesion_no_valida' });
  cuentas[0].estado = 'activo';
  cuentas[0].rol = 'Administrador';
  await assert.rejects(servicio.actualizarPerfil(usuario, { nombre_completo: 'Nuevo' }), { estado: 401, codigo: 'sesion_no_valida' });
  assert.deepEqual([cuentas[0].nombre_completo, auditorias.length], ['Titular', 0]);
});

test('el servicio exige todas sus dependencias', () => {
  for (const dependencias of [undefined, {}, { repositorio: {} }]) assert.throws(() => crearPerfilUsuarioService(dependencias), { name: 'TypeError', message: 'Dependencias de perfil de usuario incompletas.' });
});

function modeloDoble(respuesta) {
  return { opciones: [], sequelize: new SequelizeSimulado(), async findOne(opciones) { this.opciones.push(opciones); if (respuesta instanceof Error) throw respuesta; return respuesta; }, async update(valores, opciones) { this.opciones.push({ valores, ...opciones }); if (respuesta instanceof Error) throw respuesta; return respuesta; } };
}

test('repositorio: exige modelos, lee la cuenta con bloqueo FOR UPDATE y bind, y expone solo cuatro operaciones', async () => {
  for (const modelos of [undefined, {}, { usuarioModel: modeloDoble(null) }, { usuarioModel: { findOne() {}, update() {} }, rolModel: {} }]) assert.throws(() => crearPerfilUsuarioRepository(modelos), { name: 'TypeError', message: 'Modelos de perfil incompletos.' });
  const usuarioModel = modeloDoble({ id_usuario: '2', estado: 'activo', nombre_completo: 'N', telefono: null, password_hash: 'h', rol: { nombre: 'Usuario' } });
  const repositorio = crearPerfilUsuarioRepository({ usuarioModel, rolModel: {} });
  assert.deepEqual(Object.keys(repositorio).sort(), ['actualizarCorreo', 'actualizarPasswordHash', 'actualizarPerfil', 'leerCuentaBloqueada', 'leerPerfil']);
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  assert.deepEqual(await repositorio.leerCuentaBloqueada('2', transaction), { id_usuario: '2', rol: 'Usuario', estado: 'activo', nombre_completo: 'N', telefono: null, password_hash: 'h' });
  const consulta = usuarioModel.opciones[0];
  assert.deepEqual([consulta.where.id_usuario[SequelizeSimulado.Op.eq], consulta.bind, consulta.lock, consulta.logging], [{ literal: 'CAST($idUsuario AS SIGNED)' }, { idUsuario: '2' }, 'UPDATE', false]);
  await assert.rejects(repositorio.leerCuentaBloqueada('2'), (e) => e.codigo === 'transaccion_requerida');
  await assert.rejects(repositorio.leerCuentaBloqueada('abc', transaction), (e) => e.codigo === 'entrada_invalida');
  assert.equal(await crearPerfilUsuarioRepository({ usuarioModel: modeloDoble(null), rolModel: {} }).leerCuentaBloqueada('2', transaction), null);
  for (const respuesta of [{ id_usuario: '2', estado: 'activo', nombre_completo: 'N', telefono: 5, password_hash: 'h', rol: { nombre: 'Usuario' } }, { id_usuario: '2', estado: 'activo', nombre_completo: 'N', telefono: null, password_hash: null, rol: { nombre: 'Usuario' } }, { id_usuario: '2', estado: 'activo', nombre_completo: 'N', telefono: null, password_hash: 'h', rol: null }, Object.assign(new Error('SELECT secreto-interno'), { original: { errno: 1213 } })]) {
    const repo = crearPerfilUsuarioRepository({ usuarioModel: modeloDoble(respuesta), rolModel: {} });
    await assert.rejects(repo.leerCuentaBloqueada('2', transaction), (e) => e instanceof ErrorPerfilUsuarioRepository && !e.message.includes('secreto') && e.cause === undefined);
  }
});

test('repositorio: leerPerfil lee sin bloqueo solo las columnas del perfil con bind, valida el identificador y falla cerrado', async () => {
  const usuarioModel = modeloDoble({ id_usuario: 2, estado: 'activo', nombre_completo: 'N', telefono: null, correo: 'n@example.test', rol: { nombre: 'Usuario' } });
  const repositorio = crearPerfilUsuarioRepository({ usuarioModel, rolModel: {} });
  assert.deepEqual(await repositorio.leerPerfil('2'), { id_usuario: '2', rol: 'Usuario', estado: 'activo', nombre_completo: 'N', telefono: null, correo: 'n@example.test' });
  const consulta = usuarioModel.opciones[0];
  assert.deepEqual(consulta.attributes, ['id_usuario', 'estado', 'nombre_completo', 'telefono', 'correo']);
  assert.deepEqual([consulta.where.id_usuario[SequelizeSimulado.Op.eq], consulta.bind, consulta.lock, consulta.transaction, consulta.logging], [{ literal: 'CAST($idUsuario AS SIGNED)' }, { idUsuario: '2' }, undefined, undefined, false]);
  await assert.rejects(repositorio.leerPerfil('abc'), (e) => e.codigo === 'entrada_invalida');
  assert.equal(await crearPerfilUsuarioRepository({ usuarioModel: modeloDoble(null), rolModel: {} }).leerPerfil('2'), null);
  for (const respuesta of [{ id_usuario: '2', estado: 'activo', nombre_completo: 'N', telefono: null, correo: null, rol: { nombre: 'Usuario' } }, { id_usuario: '2', estado: 'activo', nombre_completo: 'N', telefono: 5, correo: 'n@example.test', rol: { nombre: 'Usuario' } }, new Error('SELECT secreto-interno')]) {
    await assert.rejects(crearPerfilUsuarioRepository({ usuarioModel: modeloDoble(respuesta), rolModel: {} }).leerPerfil('2'), (e) => e instanceof ErrorPerfilUsuarioRepository && !e.message.includes('secreto'));
  }
});

test('repositorio: el cambio del hash y del perfil son UPDATE condicionados, exigen transacción y validan sus entradas', async () => {
  const usuarioModel = modeloDoble([1]);
  const repositorio = crearPerfilUsuarioRepository({ usuarioModel, rolModel: {} });
  const transaction = { id: 't' };
  const fecha = new Date();
  assert.equal(await repositorio.actualizarPasswordHash({ idUsuario: '2', hashAnterior: 'ant', hashNuevo: HASH_FORMA, fecha }, transaction), 1);
  assert.deepEqual(usuarioModel.opciones[0].where, { id_usuario: '2', password_hash: 'ant', estado: 'activo' });
  assert.equal(await repositorio.actualizarPerfil({ idUsuario: '2', nombre_completo: 'Nuevo', fecha }, transaction), 1);
  assert.deepEqual([usuarioModel.opciones[1].valores, usuarioModel.opciones[1].where], [{ nombre_completo: 'Nuevo', updated_at: fecha }, { id_usuario: '2', estado: 'activo' }]);
  await assert.rejects(repositorio.actualizarPasswordHash({ idUsuario: '2', hashAnterior: 'ant', hashNuevo: HASH_FORMA, fecha }), (e) => e.codigo === 'transaccion_requerida');
  for (const cambio of [{ idUsuario: 'abc' }, { hashAnterior: '' }, { hashNuevo: 'texto-plano' }, { fecha: 'ayer' }]) await assert.rejects(repositorio.actualizarPasswordHash({ idUsuario: '2', hashAnterior: 'ant', hashNuevo: HASH_FORMA, fecha, ...cambio }, transaction), (e) => e.codigo === 'entrada_invalida');
  for (const cambio of [{ nombre_completo: undefined }, { nombre_completo: '' }, { nombre_completo: 5 }, { idUsuario: 'x' }]) await assert.rejects(repositorio.actualizarPerfil({ idUsuario: '2', nombre_completo: 'N', fecha, ...cambio }, transaction), (e) => e.codigo === 'entrada_invalida');
  await assert.rejects(repositorio.actualizarPerfil({ idUsuario: '2', fecha }, transaction), (e) => e.codigo === 'entrada_invalida');
  for (const [respuesta, codigo] of [[[2], 'escritura_fallida'], [Object.assign(new Error('UPDATE secreto-interno'), { original: { errno: 1205 } }), 'espera_bloqueo'], [new Error('x'), 'escritura_fallida']]) {
    const repo = crearPerfilUsuarioRepository({ usuarioModel: modeloDoble(respuesta), rolModel: {} });
    await assert.rejects(repo.actualizarPasswordHash({ idUsuario: '2', hashAnterior: 'ant', hashNuevo: HASH_FORMA, fecha }, transaction), (e) => e.codigo === codigo && !e.message.includes('secreto'));
  }
});
