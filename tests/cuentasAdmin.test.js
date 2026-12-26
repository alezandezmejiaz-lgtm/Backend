import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ErrorCuentasAdminRepository, crearCuentasAdminRepository } from '../src/repositories/cuentasAdminRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { PERMISOS_PROTEGIDOS, PERMISOS_RESERVADOS, crearCuentasAdminService } from '../src/services/cuentasAdminService.js';
import { generarHash, verificarContrasena as verificarContrasenaReal } from '../src/utils/hashContrasena.js';
import { crearLimitadorIntentos } from '../src/utils/limitadorIntentos.js';
import { catalogoPermisos, crearAlmacenCuentasAdmin } from './dobles/cuentasAdminDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const CLAVE_NUEVA = 'clave-nueva-ficticia-9';
const HASH_FORMA = `$argon2id$v=19$m=19456,t=2,p=1$${'A'.repeat(22)}$${'B'.repeat(43)}`;

const CODIGOS = [...PERMISOS_CARGA, 'cuentas.consultar', 'cuentas.datos_personales.consultar', 'cuentas.administrativas.crear', 'cuentas.rol.asignar', 'roles.permisos.configurar', 'roles.permisos.modificar', 'cuentas.activar', 'cuentas.desactivar', 'cuentas.acceso.restablecer', 'edad.verificar'];

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));

async function montar(t, { conServicio = true, quitar = [], fallos = {}, conRestablecimiento = false } = {}) {
  const h = await hashes();
  const fecha = new Date('2026-01-01T00:00:00.000Z');
  const base = { telefono: null, fecha_nacimiento: '1990-01-01', created_at: fecha, updated_at: fecha };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin@example.test', password_hash: h.admin },
    { ...base, id_usuario: '2', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Dos', correo: 'segundo@example.test', password_hash: h.admin },
    { ...base, id_usuario: '3', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Tres', correo: 'titular@example.test', telefono: '0990000003', password_hash: h.usuario },
    { ...base, id_usuario: '4', rol: 'Usuario', estado: 'inactivo', nombre_completo: 'Inactivo Cuatro', correo: 'inactivo@example.test', password_hash: h.usuario },
    { ...base, id_usuario: '5', rol: 'Usuario', estado: 'bloqueado', nombre_completo: 'Bloqueado Cinco', correo: 'bloqueado@example.test', password_hash: h.usuario },
    { ...base, id_usuario: '6', rol: 'Administrador', estado: 'inactivo', nombre_completo: 'Admin Seis', correo: 'seis@example.test', password_hash: h.admin }
  ];
  const permisos = catalogoPermisos(CODIGOS);
  const rolPermisos = permisos.filter((p) => !quitar.includes(p.codigo)).map((p) => ({ id_rol: '1', id_permiso: p.id_permiso }));
  const auditorias = [];
  const almacen = crearAlmacenCuentasAdmin({ cuentas, permisos, rolPermisos, auditorias, fallos });
  const registros = [];
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  t.after(() => Object.assign(console, originales));
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: almacen.codigosDeRol },
    altas: { crearAuditoria: almacen.crearAuditoria, existeSesionCerrada: buscarCierresDoble(auditorias) },
    listados: {}
  };
  if (conServicio) repositorios.cuentasAdmin = almacen.repositorio;
  if (conRestablecimiento) repositorios.restablecimiento = { leerCuentaParaRestablecer: async () => null, leerUltimaEmision: async () => null, actualizarPasswordHash: async () => 0 };
  const entorno = conRestablecimiento ? { ...ENTORNO_REVOCACION, RESTABLECIMIENTO_CLAVE: randomBytes(24).toString('hex') } : ENTORNO_REVOCACION;
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo, token, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(cuerpo !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const sesionAdmin = async (correo = 'admin@example.test') => (await pedir('POST', '/api/admin/sesion', { cuerpo: { correo, contrasena: CLAVE_ADMIN } })).cuerpo.token;
  const sesionUsuario = async () => (await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: 'titular@example.test', contrasena: CLAVE_USUARIO } })).cuerpo.token;
  const quitarPermiso = (codigo) => {
    const p = permisos.find((x) => x.codigo === codigo);
    const indice = rolPermisos.findIndex((rp) => rp.id_permiso === p.id_permiso);
    if (indice >= 0) rolPermisos.splice(indice, 1);
  };
  return { pedir, sesionAdmin, sesionUsuario, cuentas, auditorias, almacen, registros, rolPermisos, permisos, fallos, quitarPermiso };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const claves = (objeto) => Object.keys(objeto).sort();
const sinSecretos = ({ auditorias, registros, respuestas = [] }, secretos) => {
  const textos = [JSON.stringify(auditorias), JSON.stringify(respuestas), ...registros];
  for (const secreto of secretos) for (const texto of textos) assert.equal(texto.includes(secreto), false, secreto);
};
const OPERACIONES = [
  ['GET', '/api/admin/cuentas'],
  ['GET', '/api/admin/cuentas/3'],
  ['POST', '/api/admin/cuentas', { nombre_completo: 'N', correo: 'n@example.test', contrasena_actual: CLAVE_ADMIN }],
  ['PATCH', '/api/admin/cuentas/3/rol', { rol: 'Usuario', contrasena_actual: CLAVE_ADMIN }],
  ['PATCH', '/api/admin/cuentas/3/estado', { estado: 'inactivo' }],
  ['GET', '/api/admin/roles/Administrador/permisos'],
  ['PUT', '/api/admin/roles/Administrador/permisos/cuentas.consultar', { asignado: false, contrasena_actual: CLAVE_ADMIN }]
];

test('sin repositorios.cuentasAdmin las siete rutas no existen', async (t) => {
  const { pedir, sesionAdmin } = await montar(t, { conServicio: false });
  const token = await sesionAdmin();
  for (const [metodo, ruta, cuerpo] of OPERACIONES) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(404, 'no_encontrado'), `${metodo} ${ruta}`);
});

test('401 sesion_no_valida en las siete rutas sin credencial, con token inválido, con token de Usuario y con cuenta inactiva; con el cuerpo mal formado también', async (t) => {
  const { pedir, sesionAdmin, sesionUsuario, cuentas } = await montar(t);
  const usuario = await sesionUsuario();
  const admin = await sesionAdmin();
  for (const [metodo, ruta, cuerpo] of OPERACIONES) {
    for (const token of [undefined, 'a'.repeat(40), usuario]) {
      const r = await pedir(metodo, ruta, { token, cuerpo });
      assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store'], `${metodo} ${ruta}`);
    }
    if (cuerpo !== undefined) assert.deepEqual(resumen(await pedir(metodo, ruta, { crudo: '{no-json' })), error(401, 'sesion_no_valida'));
  }
  cuentas[0].estado = 'inactivo';
  for (const [metodo, ruta, cuerpo] of OPERACIONES) assert.deepEqual(resumen(await pedir(metodo, ruta, { token: admin, cuerpo })), error(401, 'sesion_no_valida'), `${metodo} ${ruta}`);
});

test('un Administrador degradado a Usuario recibe 403 sin_permiso en las siete rutas y sin datos', async (t) => {
  const { pedir, sesionAdmin, cuentas, almacen } = await montar(t);
  const token = await sesionAdmin();
  cuentas[0].rol = 'Usuario';
  for (const [metodo, ruta, cuerpo] of OPERACIONES) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(403, 'sin_permiso'), `${metodo} ${ruta}`);
  assert.deepEqual([almacen.contadores.listas, almacen.contadores.bloqueosAdmins], [0, 0]);
});

test('orden de controles: sesión, cuerpo, permiso, reautenticación (P1-14a)', async (t) => {
  const { pedir, sesionAdmin, almacen } = await montar(t, { quitar: ['cuentas.administrativas.crear', 'roles.permisos.modificar', 'cuentas.desactivar', 'cuentas.rol.asignar'] });
  const token = await sesionAdmin();
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas', { crudo: '{no-json' })), error(401, 'sesion_no_valida'));
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas', { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas', { token, cuerpo: { nombre_completo: 'N', correo: 'n@example.test', contrasena_actual: CLAVE_ADMIN } })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas', { token, cuerpo: { nombre_completo: 'N', correo: 'n@example.test' } })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('PUT', '/api/admin/roles/Administrador/permisos/cuentas.consultar', { token, cuerpo: { asignado: false, contrasena_actual: CLAVE_ADMIN } })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/cuentas/3/estado', { token, cuerpo: { estado: 'inactivo' } })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/cuentas/3/rol', { token, cuerpo: { rol: 'Usuario', contrasena_actual: CLAVE_ADMIN } })), error(403, 'sin_permiso'));
  assert.deepEqual([almacen.contadores.bloqueosAdmins, almacen.eventos.length > 0 ? almacen.eventos.filter((e) => e.startsWith('rollback')).length : 0], [0, 0]);
});

test('OP1: lista con solo cuentas.consultar devuelve lo básico, q sin permiso adicional es 403 sin ejecutar la búsqueda y nunca hay password_hash', async (t) => {
  const { pedir, sesionAdmin, almacen, auditorias, cuentas, registros } = await montar(t, { quitar: ['cuentas.datos_personales.consultar'] });
  const token = await sesionAdmin();
  const r = await pedir('GET', '/api/admin/cuentas', { token });
  assert.deepEqual([r.estado, r.cuerpo.pagina, r.cuerpo.limite, r.cuerpo.total, r.cabeceras.get('cache-control')], [200, 1, 20, 6, 'no-store']);
  assert.deepEqual(r.cuerpo.cuentas.map((c) => claves(c)), Array(6).fill(['estado', 'id_usuario', 'rol']));
  assert.deepEqual(r.cuerpo.cuentas.map((c) => c.id_usuario), ['1', '2', '3', '4', '5', '6']);
  sinSecretos({ auditorias, registros, respuestas: [r.cuerpo] }, ['password_hash', 'titular@example.test', 'Titular Tres', '0990000003', '1990-01-01', cuentas[0].password_hash]);
  const antes = almacen.contadores.listas;
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/cuentas?q=titular', { token })), error(403, 'sin_permiso'));
  assert.deepEqual([almacen.contadores.listas, almacen.contadores.busquedasQ], [antes, 0]);
  assert.equal(auditorias.some((a) => a.accion === 'consultar_datos_personales'), false);
  const detalle = await pedir('GET', '/api/admin/cuentas/3', { token });
  assert.deepEqual([detalle.estado, claves(detalle.cuerpo)], [200, ['created_at', 'estado', 'id_usuario', 'rol', 'updated_at']]);
  assert.equal(auditorias.some((a) => a.accion === 'consultar_datos_personales'), false);
});

test('OP1: con cuentas.datos_personales.consultar la lista y el detalle añaden los cuatro campos y auditan sin copiar datos', async (t) => {
  const { pedir, sesionAdmin, auditorias, registros } = await montar(t);
  const token = await sesionAdmin();
  const lista = await pedir('GET', '/api/admin/cuentas?q=titular', { token });
  assert.deepEqual([lista.estado, lista.cuerpo.total, lista.cuerpo.cuentas.length], [200, 1, 1]);
  assert.deepEqual(claves(lista.cuerpo.cuentas[0]), ['correo', 'estado', 'fecha_nacimiento', 'id_usuario', 'nombre_completo', 'rol', 'telefono']);
  assert.deepEqual(auditorias.filter((a) => a.accion === 'consultar_datos_personales').map((a) => [a.id_usuario, a.entidad, a.id_registro, a.detalle]), [['1', 'usuarios', null, { resultado: 'exito', alcance: 'lista', cantidad: 1 }]]);
  const detalle = await pedir('GET', '/api/admin/cuentas/3', { token });
  assert.deepEqual(claves(detalle.cuerpo), ['correo', 'created_at', 'estado', 'fecha_nacimiento', 'id_usuario', 'nombre_completo', 'rol', 'telefono', 'updated_at']);
  assert.deepEqual([detalle.cuerpo.correo, detalle.cuerpo.telefono, detalle.cuerpo.fecha_nacimiento], ['titular@example.test', '0990000003', '1990-01-01']);
  assert.deepEqual(auditorias.filter((a) => a.accion === 'consultar_datos_personales').at(-1).detalle, { resultado: 'exito', alcance: 'detalle' });
  assert.equal(auditorias.filter((a) => a.accion === 'consultar_datos_personales').at(-1).id_registro, '3');
  sinSecretos({ auditorias, registros }, ['titular@example.test', 'Titular Tres', '0990000003', 'password_hash']);
  assert.equal(JSON.stringify([lista.cuerpo, detalle.cuerpo]).includes('password'), false);
});

test('OP1: filtros, paginación y bordes, q con comodines y comillas, parámetros desconocidos y repetidos', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  const ids = async (consulta) => (await pedir('GET', `/api/admin/cuentas${consulta}`, { token })).cuerpo.cuentas.map((c) => c.id_usuario);
  assert.deepEqual(await ids('?estado=inactivo'), ['4', '6']);
  assert.deepEqual(await ids('?rol=Administrador&estado=activo'), ['1', '2']);
  assert.deepEqual(await ids('?limite=2&pagina=2'), ['3', '4']);
  assert.deepEqual(await ids('?limite=100'), ['1', '2', '3', '4', '5', '6']);
  assert.deepEqual(await ids('?pagina=9'), []);
  for (const consulta of ['?limite=0', '?limite=101', '?pagina=0', '?pagina=-1', '?pagina=1.5', '?limite=abc', '?estado=borrado', '?rol=Supervisor', '?rol=administrador', '?x=1', '?q=', `?q=${'a'.repeat(101)}`, '?estado=activo&estado=inactivo', '?q=a%00b']) {
    assert.deepEqual(resumen(await pedir('GET', `/api/admin/cuentas${consulta}`, { token })), error(400, 'entrada_invalida'), consulta);
  }
  for (const q of ['%25', '_', '%27%20OR%201%3D1', '%5C']) {
    const r = await pedir('GET', `/api/admin/cuentas?q=${q}`, { token });
    assert.deepEqual([r.estado, r.cuerpo.total], [200, 0], q);
  }
  assert.deepEqual(await ids('?q=ADMIN'), ['1', '2', '6']);
});

test('OP1: detalle con id inválido 400, inexistente 404 y sin cuentas.consultar 403 antes de consultar', async (t) => {
  const { pedir, sesionAdmin, almacen, quitarPermiso } = await montar(t);
  const token = await sesionAdmin();
  for (const id of ['abc', '0', '05', '-1']) assert.deepEqual(resumen(await pedir('GET', `/api/admin/cuentas/${id}`, { token })), error(400, 'entrada_invalida'), id);
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/cuentas/99', { token })), error(404, 'no_encontrado'));
  quitarPermiso('cuentas.consultar');
  const antes = almacen.contadores.listas;
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/cuentas', { token })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/cuentas/3', { token })), error(403, 'sin_permiso'));
  assert.equal(almacen.contadores.listas, antes);
});

test('OP1: si falla la auditoría de datos personales o la lectura responde 503 sin datos', async (t) => {
  const { pedir, sesionAdmin, fallos, registros } = await montar(t);
  const token = await sesionAdmin();
  fallos.auditar = (datos) => datos.accion === 'consultar_datos_personales';
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/cuentas', { token })), error(503, 'no_disponible'));
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/cuentas/3', { token })), error(503, 'no_disponible'));
  fallos.auditar = undefined;
  fallos.lectura = true;
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/cuentas', { token })), error(503, 'no_disponible'));
  assert.equal(registros.some((linea) => linea.includes('secreto-interno')), false);
});

test('OP2: validación de campos cerrados, permiso, reautenticación, duplicado y alta correcta sin secretos', async (t) => {
  const { pedir, sesionAdmin, auditorias, cuentas, registros, fallos } = await montar(t);
  const token = await sesionAdmin();
  const valido = { nombre_completo: 'Nueva Persona', correo: 'Nueva@Example.test', telefono: '0991111111', contrasena_actual: CLAVE_ADMIN };
  const invalidos = [{ ...valido, rol: 'Administrador' }, { ...valido, id_rol: '1' }, { ...valido, estado: 'activo' }, { ...valido, password_hash: 'x' }, { ...valido, contrasena: 'otra' }, { ...valido, nombre_completo: undefined }, { ...valido, nombre_completo: '   ' }, { ...valido, nombre_completo: 'a'.repeat(151) }, { ...valido, nombre_completo: 'con\u0007control' }, { ...valido, correo: 'sin-arroba' }, { ...valido, correo: `${'a'.repeat(140)}@example.test` }, { ...valido, telefono: null }, { ...valido, telefono: '' }, { ...valido, telefono: 'a'.repeat(21) }, { ...valido, contrasena_actual: '' }, { ...valido, contrasena_actual: null }, { ...valido, contrasena_actual: 5 }, { ...valido, contrasena_actual: undefined }, [], 'texto'];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas', { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.equal((await pedir('POST', '/api/admin/cuentas', { token, cuerpo: { ...valido, relleno: 'a'.repeat(5000) } })).estado, 413);
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas', { token, cuerpo: { ...valido, contrasena_actual: 'incorrecta' } })), error(403, 'reautenticacion_invalida'));
  assert.equal(cuentas.length, 6);
  const creada = await pedir('POST', '/api/admin/cuentas', { token, cuerpo: valido });
  assert.deepEqual([creada.estado, creada.cabeceras.get('cache-control')], [201, 'no-store']);
  assert.deepEqual(creada.cuerpo, { id_usuario: creada.cuerpo.id_usuario, rol: 'Administrador', estado: 'activo' });
  const nueva = cuentas.at(-1);
  assert.deepEqual([nueva.rol, nueva.estado, nueva.correo, nueva.telefono], ['Administrador', 'activo', 'nueva@example.test', '0991111111']);
  assert.match(nueva.password_hash, /^\$argon2id\$/);
  const fila = auditorias.find((a) => a.accion === 'crear_cuenta_administrativa');
  assert.deepEqual([fila.id_usuario, fila.entidad, fila.id_registro, fila.detalle], ['1', 'usuarios', creada.cuerpo.id_usuario, { resultado: 'exito', rol: 'Administrador' }]);
  sinSecretos({ auditorias, registros, respuestas: [creada.cuerpo] }, [CLAVE_ADMIN, 'incorrecta', 'nueva@example.test', 'Nueva Persona', '0991111111', nueva.password_hash, 'password_hash']);
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas', { token, cuerpo: { nombre_completo: 'Otra', correo: 'NUEVA@example.test', contrasena_actual: CLAVE_ADMIN } })), error(409, 'correo_duplicado'));
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas', { token, cuerpo: { nombre_completo: 'Otra', correo: 'admin@example.test', contrasena_actual: CLAVE_ADMIN } })), error(409, 'correo_duplicado'));
  const sinTelefono = await pedir('POST', '/api/admin/cuentas', { token, cuerpo: { nombre_completo: 'Sin Telefono', correo: 'sintel@example.test', contrasena_actual: CLAVE_ADMIN } });
  assert.equal(sinTelefono.estado, 201);
  assert.equal(cuentas.at(-1).telefono, null);
  const antes = cuentas.length;
  fallos.auditar = (datos) => datos.accion === 'crear_cuenta_administrativa';
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas', { token, cuerpo: { nombre_completo: 'Fallo', correo: 'fallo@example.test', contrasena_actual: CLAVE_ADMIN } })), error(503, 'no_disponible'));
  assert.equal(cuentas.length, antes);
});

test('OP2: sin cuentas.administrativas.crear 403 y el registro público no crea Administradores', async (t) => {
  const { pedir, sesionAdmin, cuentas } = await montar(t, { quitar: ['cuentas.administrativas.crear'] });
  const token = await sesionAdmin();
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas', { token, cuerpo: { nombre_completo: 'N', correo: 'n@example.test', contrasena_actual: CLAVE_ADMIN } })), error(403, 'sin_permiso'));
  assert.equal(cuentas.length, 6);
});

test('OP3: validación, protecciones, idempotencia, auditoría y fallo de auditoría', async (t) => {
  const { pedir, sesionAdmin, auditorias, cuentas, fallos, registros } = await montar(t);
  const token = await sesionAdmin();
  const ruta = (id) => `/api/admin/cuentas/${id}/rol`;
  for (const cuerpo of [{ rol: 'Supervisor', contrasena_actual: CLAVE_ADMIN }, { rol: 'administrador', contrasena_actual: CLAVE_ADMIN }, { rol: 'Usuario' }, { contrasena_actual: CLAVE_ADMIN }, { rol: 'Usuario', contrasena_actual: '' }, { rol: 'Usuario', contrasena_actual: CLAVE_ADMIN, id_rol: '2' }, { rol: null, contrasena_actual: CLAVE_ADMIN }]) {
    assert.deepEqual(resumen(await pedir('PATCH', ruta(3), { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  }
  for (const id of ['abc', '0', '05']) assert.deepEqual(resumen(await pedir('PATCH', ruta(id), { token, cuerpo: { rol: 'Usuario', contrasena_actual: CLAVE_ADMIN } })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('PATCH', ruta(3), { token, cuerpo: { rol: 'Usuario', contrasena_actual: 'incorrecta' } })), error(403, 'reautenticacion_invalida'));
  assert.deepEqual(resumen(await pedir('PATCH', ruta(99), { token, cuerpo: { rol: 'Usuario', contrasena_actual: CLAVE_ADMIN } })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await pedir('PATCH', ruta(1), { token, cuerpo: { rol: 'Usuario', contrasena_actual: CLAVE_ADMIN } })), error(403, 'operacion_sobre_si_mismo'));
  assert.deepEqual(resumen(await pedir('PATCH', ruta(5), { token, cuerpo: { rol: 'Administrador', contrasena_actual: CLAVE_ADMIN } })), error(409, 'transicion_no_permitida'));
  assert.deepEqual(resumen(await pedir('PATCH', ruta(3), { token, cuerpo: { rol: 'Usuario', contrasena_actual: CLAVE_ADMIN } })), [200, { id_usuario: '3', rol: 'Usuario', cambio: false }]);
  assert.equal(auditorias.some((a) => a.accion === 'asignar_rol'), false);
  fallos.auditar = (datos) => datos.accion === 'asignar_rol';
  assert.deepEqual(resumen(await pedir('PATCH', ruta(3), { token, cuerpo: { rol: 'Administrador', contrasena_actual: CLAVE_ADMIN } })), error(503, 'no_disponible'));
  assert.equal(cuentas[2].rol, 'Usuario');
  fallos.auditar = undefined;
  assert.deepEqual(resumen(await pedir('PATCH', ruta(3), { token, cuerpo: { rol: 'Administrador', contrasena_actual: CLAVE_ADMIN } })), [200, { id_usuario: '3', rol: 'Administrador', cambio: true }]);
  const fila = auditorias.find((a) => a.accion === 'asignar_rol');
  assert.deepEqual([fila.id_usuario, fila.entidad, fila.id_registro, fila.detalle], ['1', 'usuarios', '3', { resultado: 'exito', rol_anterior: 'Usuario', rol_nuevo: 'Administrador' }]);
  assert.deepEqual(resumen(await pedir('PATCH', ruta(3), { token, cuerpo: { rol: 'Administrador', contrasena_actual: CLAVE_ADMIN } })), [200, { id_usuario: '3', rol: 'Administrador', cambio: false }]);
  assert.equal(auditorias.filter((a) => a.accion === 'asignar_rol').length, 1);
  assert.deepEqual(resumen(await pedir('PATCH', ruta(3), { token, cuerpo: { rol: 'Usuario', contrasena_actual: CLAVE_ADMIN } })), [200, { id_usuario: '3', rol: 'Usuario', cambio: true }]);
  sinSecretos({ auditorias, registros }, [CLAVE_ADMIN, 'incorrecta', 'password_hash']);
});

test('OP3: el rol se lee en cada solicitud: un Administrador degradado pierde el acceso administrativo', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  const segundo = await sesionAdmin('segundo@example.test');
  assert.equal((await pedir('PATCH', '/api/admin/cuentas/2/rol', { token, cuerpo: { rol: 'Usuario', contrasena_actual: CLAVE_ADMIN } })).estado, 200);
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/cuentas', { token: segundo })), error(403, 'sin_permiso'));
});

test('OP4: catálogo completo con la marca de asignación, 404 de rol inexistente y 400 de rol inválido', async (t) => {
  const { pedir, sesionAdmin, quitarPermiso } = await montar(t);
  const token = await sesionAdmin();
  quitarPermiso('cuentas.activar');
  const r = await pedir('GET', '/api/admin/roles/Administrador/permisos', { token });
  assert.deepEqual([r.estado, r.cuerpo.rol, r.cuerpo.permisos.length], [200, 'Administrador', CODIGOS.length]);
  assert.deepEqual(r.cuerpo.permisos.find((p) => p.codigo === 'cuentas.activar'), { codigo: 'cuentas.activar', descripcion: 'Permiso cuentas.activar', asignado: false });
  assert.equal(r.cuerpo.permisos.find((p) => p.codigo === 'cuentas.consultar').asignado, true);
  const usuario = await pedir('GET', '/api/admin/roles/Usuario/permisos', { token });
  assert.deepEqual([usuario.estado, usuario.cuerpo.permisos.every((p) => p.asignado === false)], [200, true]);
  for (const rol of ['Supervisor', 'administrador', 'ADMINISTRADOR']) assert.deepEqual(resumen(await pedir('GET', `/api/admin/roles/${rol}/permisos`, { token })), error(400, 'entrada_invalida'), rol);
});

test('OP4: sin roles.permisos.configurar responde 403 sin consultar el catálogo', async (t) => {
  const { pedir, sesionAdmin, quitarPermiso } = await montar(t);
  const token = await sesionAdmin();
  quitarPermiso('roles.permisos.configurar');
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/roles/Administrador/permisos', { token })), error(403, 'sin_permiso'));
});

test('OP4: rol Usuario inexistente en la base responde 404', async (t) => {
  const h = await hashes();
  const permisos = catalogoPermisos(CODIGOS);
  const cuentas = [{ id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'A', correo: 'admin@example.test', password_hash: h.admin }];
  const auditorias = [];
  const almacen = crearAlmacenCuentasAdmin({ cuentas, roles: [{ id_rol: '1', nombre: 'Administrador' }], permisos, rolPermisos: permisos.map((p) => ({ id_rol: '1', id_permiso: p.id_permiso })), auditorias });
  assert.equal(await almacen.repositorio.listarPermisosDeRol('Usuario'), null);
  const servicio = crearCuentasAdminService({ repositorio: almacen.repositorio, autorizarPermisos: async () => CODIGOS, identidadRepository: { buscarHashPorId: async () => h.admin }, verificarContrasena: async () => true, generarHash: async () => HASH_FORMA, enTransaccion: almacen.enTransaccion, crearAuditoria: almacen.crearAuditoria, limitadorReautenticacion: crearLimitadorIntentos({ ahora: () => 0, ventanaFallosMs: 1000, maximoFallosPorOrigen: 5, maximoFallosPorCuentaYOrigen: 5, ventanaVolumenMs: 1000, maximoVolumenPorOrigen: 50, maximoClaves: 100, maximoTrabajos: 4, maximoUnidadesClave: 400 }) });
  await assert.rejects(servicio.consultarPermisosRol({ id_usuario: '1', rol: 'Administrador' }, 'Usuario'), { estado: 404, codigo: 'no_encontrado' });
});

test('OP5: las altas están cerradas, el rol Usuario no es configurable y las retiradas respetan reservados y protegidos', async (t) => {
  const { pedir, sesionAdmin, rolPermisos, auditorias, permisos } = await montar(t);
  const token = await sesionAdmin();
  const ruta = (rol, codigo) => `/api/admin/roles/${rol}/permisos/${codigo}`;
  const cuerpo = (asignado) => ({ asignado, contrasena_actual: CLAVE_ADMIN });
  const antes = JSON.stringify(rolPermisos);
  for (const codigo of ['cuentas.consultar', 'roles.permisos.modificar', 'edad.verificar']) assert.deepEqual(resumen(await pedir('PUT', ruta('Administrador', codigo), { token, cuerpo: cuerpo(true) })), error(409, 'operacion_cerrada'), codigo);
  for (const asignado of [true, false]) assert.deepEqual(resumen(await pedir('PUT', ruta('Usuario', 'cuentas.consultar'), { token, cuerpo: cuerpo(asignado) })), error(409, 'rol_no_configurable'));
  for (const codigo of PERMISOS_RESERVADOS) assert.deepEqual(resumen(await pedir('PUT', ruta('Administrador', codigo), { token, cuerpo: cuerpo(false) })), error(409, 'permiso_reservado'), codigo);
  for (const codigo of PERMISOS_CARGA) assert.deepEqual(resumen(await pedir('PUT', ruta('Administrador', codigo), { token, cuerpo: cuerpo(false) })), error(409, 'permiso_protegido'), codigo);
  assert.equal(PERMISOS_PROTEGIDOS.includes('roles.permisos.configurar'), true);
  assert.deepEqual(resumen(await pedir('PUT', ruta('Administrador', 'permiso.inexistente'), { token, cuerpo: cuerpo(false) })), error(404, 'no_encontrado'));
  assert.equal(JSON.stringify(rolPermisos), antes);
  assert.equal(auditorias.some((a) => ['retirar_permiso', 'asignar_permiso'].includes(a.accion)), false);
  const retirada = await pedir('PUT', ruta('Administrador', 'cuentas.consultar'), { token, cuerpo: cuerpo(false) });
  assert.deepEqual(resumen(retirada), [200, { rol: 'Administrador', codigo: 'cuentas.consultar', asignado: false, cambio: true }]);
  const fila = auditorias.find((a) => a.accion === 'retirar_permiso');
  const idPermiso = permisos.find((p) => p.codigo === 'cuentas.consultar').id_permiso;
  assert.deepEqual([fila.id_usuario, fila.entidad, fila.id_registro, fila.detalle], ['1', 'rol_permisos', idPermiso, { resultado: 'exito', rol: 'Administrador', codigo: 'cuentas.consultar', beneficia_actor: true }]);
  assert.deepEqual(resumen(await pedir('PUT', ruta('Administrador', 'cuentas.consultar'), { token, cuerpo: cuerpo(false) })), [200, { rol: 'Administrador', codigo: 'cuentas.consultar', asignado: false, cambio: false }]);
  assert.equal(auditorias.filter((a) => a.accion === 'retirar_permiso').length, 1);
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/cuentas', { token })), error(403, 'sin_permiso'));
});

test('OP5: validación, permiso según asignado, reautenticación y fallo de auditoría', async (t) => {
  const { pedir, sesionAdmin, rolPermisos, fallos, quitarPermiso } = await montar(t);
  const token = await sesionAdmin();
  const ruta = '/api/admin/roles/Administrador/permisos/cuentas.activar';
  for (const cuerpo of [{ asignado: 'false', contrasena_actual: CLAVE_ADMIN }, { asignado: false }, { contrasena_actual: CLAVE_ADMIN }, { asignado: false, contrasena_actual: '' }, { asignado: false, contrasena_actual: CLAVE_ADMIN, motivo: 'x' }, { asignado: null, contrasena_actual: CLAVE_ADMIN }]) {
    assert.deepEqual(resumen(await pedir('PUT', ruta, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  }
  for (const codigo of ['con espacio', 'a'.repeat(101), 'con%2Fbarra']) assert.deepEqual(resumen(await pedir('PUT', `/api/admin/roles/Administrador/permisos/${codigo.replace(' ', '%20')}`, { token, cuerpo: { asignado: false, contrasena_actual: CLAVE_ADMIN } })), error(400, 'entrada_invalida'), codigo);
  assert.deepEqual(resumen(await pedir('PUT', '/api/admin/roles/Supervisor/permisos/cuentas.activar', { token, cuerpo: { asignado: false, contrasena_actual: CLAVE_ADMIN } })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('PUT', ruta, { token, cuerpo: { asignado: false, contrasena_actual: 'incorrecta' } })), error(403, 'reautenticacion_invalida'));
  const antes = rolPermisos.length;
  fallos.auditar = (datos) => datos.accion === 'retirar_permiso';
  assert.deepEqual(resumen(await pedir('PUT', ruta, { token, cuerpo: { asignado: false, contrasena_actual: CLAVE_ADMIN } })), error(503, 'no_disponible'));
  assert.equal(rolPermisos.length, antes);
  fallos.auditar = undefined;
  quitarPermiso('roles.permisos.configurar');
  assert.deepEqual(resumen(await pedir('PUT', ruta, { token, cuerpo: { asignado: true, contrasena_actual: CLAVE_ADMIN } })), error(403, 'sin_permiso'));
  assert.equal((await pedir('PUT', ruta, { token, cuerpo: { asignado: false, contrasena_actual: CLAVE_ADMIN } })).estado, 200);
});

test('OP6: permisos por estado, transiciones, bloqueado, idempotencia, auditoría y efecto sobre la sesión', async (t) => {
  const { pedir, sesionAdmin, auditorias, cuentas, fallos, registros } = await montar(t);
  const token = await sesionAdmin();
  const segundo = await sesionAdmin('segundo@example.test');
  const ruta = (id) => `/api/admin/cuentas/${id}/estado`;
  for (const cuerpo of [{ estado: 'bloqueado' }, { estado: 'Activo' }, {}, { estado: 'activo', rol: 'Usuario' }, { estado: 'activo', contrasena_actual: '' }, { estado: null }]) assert.deepEqual(resumen(await pedir('PATCH', ruta(4), { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await pedir('PATCH', ruta(99), { token, cuerpo: { estado: 'activo' } })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await pedir('PATCH', ruta(5), { token, cuerpo: { estado: 'activo' } })), error(409, 'transicion_no_permitida'));
  assert.deepEqual(resumen(await pedir('PATCH', ruta(5), { token, cuerpo: { estado: 'inactivo' } })), error(409, 'transicion_no_permitida'));
  assert.deepEqual(resumen(await pedir('PATCH', ruta(4), { token, cuerpo: { estado: 'activo' } })), [200, { id_usuario: '4', estado: 'activo', cambio: true }]);
  const fila = auditorias.find((a) => a.accion === 'activar_cuenta');
  assert.deepEqual([fila.id_usuario, fila.entidad, fila.id_registro, fila.detalle], ['1', 'usuarios', '4', { resultado: 'exito', estado_anterior: 'inactivo', estado_nuevo: 'activo' }]);
  assert.deepEqual(resumen(await pedir('PATCH', ruta(4), { token, cuerpo: { estado: 'activo' } })), [200, { id_usuario: '4', estado: 'activo', cambio: false }]);
  assert.equal(auditorias.filter((a) => a.accion === 'activar_cuenta').length, 1);
  assert.deepEqual(resumen(await pedir('PATCH', ruta(4), { token, cuerpo: { estado: 'inactivo' } })), [200, { id_usuario: '4', estado: 'inactivo', cambio: true }]);
  assert.equal(auditorias.some((a) => a.accion === 'desactivar_cuenta'), true);
  assert.deepEqual(resumen(await pedir('PATCH', ruta(1), { token, cuerpo: { estado: 'inactivo', contrasena_actual: CLAVE_ADMIN } })), error(403, 'operacion_sobre_si_mismo'));
  assert.deepEqual(resumen(await pedir('PATCH', ruta(2), { token, cuerpo: { estado: 'inactivo' } })), error(403, 'reautenticacion_invalida'));
  assert.deepEqual(resumen(await pedir('PATCH', ruta(3), { token, cuerpo: { estado: 'inactivo', contrasena_actual: 'incorrecta' } })), error(403, 'reautenticacion_invalida'));
  assert.equal(cuentas[2].estado, 'activo');
  fallos.auditar = (datos) => datos.accion === 'desactivar_cuenta';
  assert.deepEqual(resumen(await pedir('PATCH', ruta(3), { token, cuerpo: { estado: 'inactivo' } })), error(503, 'no_disponible'));
  assert.equal(cuentas[2].estado, 'activo');
  fallos.auditar = undefined;
  assert.deepEqual(resumen(await pedir('PATCH', ruta(2), { token, cuerpo: { estado: 'inactivo', contrasena_actual: CLAVE_ADMIN } })), [200, { id_usuario: '2', estado: 'inactivo', cambio: true }]);
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/cuentas', { token: segundo })), error(401, 'sesion_no_valida'));
  assert.equal((await pedir('PATCH', ruta(2), { token, cuerpo: { estado: 'activo', contrasena_actual: CLAVE_ADMIN } })).estado, 200);
  assert.equal((await pedir('GET', '/api/admin/cuentas', { token: segundo })).estado, 200);
  sinSecretos({ auditorias, registros }, [CLAVE_ADMIN, 'incorrecta', 'password_hash']);
});

test('OP6: sin cuentas.activar o sin cuentas.desactivar 403 y sin cambio', async (t) => {
  const { pedir, sesionAdmin, cuentas } = await montar(t, { quitar: ['cuentas.activar', 'cuentas.desactivar'] });
  const token = await sesionAdmin();
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/cuentas/4/estado', { token, cuerpo: { estado: 'activo' } })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/cuentas/3/estado', { token, cuerpo: { estado: 'inactivo' } })), error(403, 'sin_permiso'));
  assert.deepEqual([cuentas[2].estado, cuentas[3].estado], ['activo', 'inactivo']);
});

test('retirar permisos retirables cambia lo que el Administrador puede hacer en su siguiente solicitud (P1-17a)', async (t) => {
  const { pedir, sesionAdmin, auditorias } = await montar(t);
  const token = await sesionAdmin();
  const retirar = (codigo) => pedir('PUT', `/api/admin/roles/Administrador/permisos/${codigo}`, { token, cuerpo: { asignado: false, contrasena_actual: CLAVE_ADMIN } });
  assert.equal((await retirar('cuentas.datos_personales.consultar')).cuerpo.cambio, true);
  const lista = await pedir('GET', '/api/admin/cuentas', { token });
  assert.deepEqual([lista.estado, claves(lista.cuerpo.cuentas[0])], [200, ['estado', 'id_usuario', 'rol']]);
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/cuentas?q=a', { token })), error(403, 'sin_permiso'));
  assert.equal((await retirar('cuentas.activar')).cuerpo.cambio, true);
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/cuentas/4/estado', { token, cuerpo: { estado: 'activo' } })), error(403, 'sin_permiso'));
  assert.equal((await retirar('cuentas.desactivar')).cuerpo.cambio, true);
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/cuentas/3/estado', { token, cuerpo: { estado: 'inactivo' } })), error(403, 'sin_permiso'));
  assert.equal((await retirar('cuentas.consultar')).cuerpo.cambio, true);
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/cuentas', { token })), error(403, 'sin_permiso'));
  assert.equal(auditorias.filter((a) => a.accion === 'retirar_permiso').length, 4);
});

test('cinco reautenticaciones incorrectas de un Administrador agotan el presupuesto: 429 demasiadas_solicitudes aunque la contraseña sea correcta', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  const intento = (contrasena_actual) => pedir('PATCH', '/api/admin/cuentas/3/rol', { token, cuerpo: { rol: 'Usuario', contrasena_actual } });
  for (let n = 0; n < 5; n += 1) assert.deepEqual(resumen(await intento('incorrecta')), error(403, 'reautenticacion_invalida'));
  assert.deepEqual(resumen(await intento(CLAVE_ADMIN)), error(429, 'demasiadas_solicitudes'));
});

test('fallo al leer permisos o cuentas responde 503 sin detalles ni mensajes internos', async (t) => {
  const { pedir, sesionAdmin, fallos, registros } = await montar(t);
  const token = await sesionAdmin();
  fallos.permisos = true;
  for (const [metodo, ruta, cuerpo] of OPERACIONES) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(503, 'no_disponible'), `${metodo} ${ruta}`);
  fallos.permisos = false;
  fallos.lectura = true;
  assert.deepEqual(resumen(await pedir('GET', '/api/admin/cuentas/3', { token })), error(503, 'no_disponible'));
  assert.equal(registros.some((linea) => linea.includes('secreto-interno')), false);
});

test('las rutas con identificadores se registran sin el id numérico', async (t) => {
  const { pedir, sesionAdmin, registros } = await montar(t);
  const token = await sesionAdmin();
  await pedir('GET', '/api/admin/cuentas/3', { token });
  await pedir('PATCH', '/api/admin/cuentas/4/estado', { token, cuerpo: { estado: 'activo' } });
  assert.equal(registros.includes('GET /api/admin/cuentas/:id -> 200'), true);
  assert.equal(registros.includes('PATCH /api/admin/cuentas/:id/estado -> 200'), true);
  assert.equal(registros.some((linea) => /\/cuentas\/[34]\b/.test(linea)), false);
});

function montarServicio({ cuentas, fallos = {}, auditorias = [], permisosAsignados = CODIGOS, verificarContrasena = async () => true, hashAdministrador = 'hash', maximoFallos = 50, desvincularPush } = {}) {
  const permisos = catalogoPermisos(CODIGOS);
  const almacen = crearAlmacenCuentasAdmin({ cuentas, permisos, rolPermisos: permisos.map((p) => ({ id_rol: '1', id_permiso: p.id_permiso })), auditorias, fallos });
  const servicio = crearCuentasAdminService({ repositorio: almacen.repositorio, autorizarPermisos: async () => permisosAsignados, identidadRepository: { buscarHashPorId: async () => hashAdministrador }, verificarContrasena, generarHash: async () => HASH_FORMA, enTransaccion: almacen.enTransaccion, crearAuditoria: almacen.crearAuditoria, limitadorReautenticacion: crearLimitadorIntentos({ ahora: () => 0, ventanaFallosMs: 1000, maximoFallosPorOrigen: maximoFallos, maximoFallosPorCuentaYOrigen: maximoFallos, ventanaVolumenMs: 1000, maximoVolumenPorOrigen: 50, maximoClaves: 100, maximoTrabajos: 4, maximoUnidadesClave: 400 }), ...(desvincularPush === undefined ? {} : { desvincularPush }), esperar: async () => {} });
  return { servicio, almacen, auditorias };
}

const dosAdministradores = () => [
  { id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'A', correo: 'a@example.test' },
  { id_usuario: '2', rol: 'Administrador', estado: 'activo', nombre_completo: 'B', correo: 'b@example.test' }
];
const actor = (id) => ({ id_usuario: id, rol: 'Administrador' });
const activos = (cuentas) => cuentas.filter((c) => c.rol === 'Administrador' && c.estado === 'activo').length;

test('invariante del último Administrador: degradaciones cruzadas simultáneas confirman una y la otra recibe 409 ultimo_administrador', async () => {
  for (let repeticion = 0; repeticion < 20; repeticion += 1) {
    const cuentas = dosAdministradores();
    const { servicio } = montarServicio({ cuentas });
    const resultados = await Promise.allSettled(repeticion % 2 === 0
      ? [servicio.asignarRol(actor('1'), '2', { rol: 'Usuario', contrasena_actual: 'x' }), servicio.asignarRol(actor('2'), '1', { rol: 'Usuario', contrasena_actual: 'x' })]
      : [servicio.asignarRol(actor('2'), '1', { rol: 'Usuario', contrasena_actual: 'x' }), servicio.asignarRol(actor('1'), '2', { rol: 'Usuario', contrasena_actual: 'x' })]);
    assert.deepEqual(resultados.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    const rechazo = resultados.find((r) => r.status === 'rejected').reason;
    assert.deepEqual([rechazo.estado, rechazo.codigo], [409, 'ultimo_administrador']);
    assert.equal(activos(cuentas), 1);
  }
});

test('invariante del último Administrador: desactivaciones cruzadas simultáneas confirman una y la otra recibe 409 ultimo_administrador', async () => {
  for (let repeticion = 0; repeticion < 20; repeticion += 1) {
    const cuentas = dosAdministradores();
    const { servicio, auditorias } = montarServicio({ cuentas });
    const resultados = await Promise.allSettled([servicio.cambiarEstadoCuenta(actor('1'), '2', { estado: 'inactivo', contrasena_actual: 'x' }), servicio.cambiarEstadoCuenta(actor('2'), '1', { estado: 'inactivo', contrasena_actual: 'x' })]);
    assert.deepEqual(resultados.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    assert.deepEqual([resultados.find((r) => r.status === 'rejected').reason.codigo], ['ultimo_administrador']);
    assert.equal(activos(cuentas), 1);
    assert.equal(auditorias.filter((a) => a.accion === 'desactivar_cuenta').length, 1);
  }
});

test('el último Administrador no se degrada ni se desactiva por un tercero sin permisos de sesión: sin administradores restantes se rechaza', async () => {
  const cuentas = [{ id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'A', correo: 'a@example.test' }, { id_usuario: '3', rol: 'Usuario', estado: 'activo', nombre_completo: 'C', correo: 'c@example.test' }];
  const { servicio } = montarServicio({ cuentas });
  await assert.rejects(servicio.asignarRol(actor('9'), '1', { rol: 'Usuario', contrasena_actual: 'x' }), { estado: 409, codigo: 'ultimo_administrador' });
  await assert.rejects(servicio.cambiarEstadoCuenta(actor('9'), '1', { estado: 'inactivo', contrasena_actual: 'x' }), { estado: 409, codigo: 'ultimo_administrador' });
  assert.equal(activos(cuentas), 1);
});

test('interbloqueos: hasta dos reintentos internos y después 503 reintentable sin cambio ni violar el invariante', async () => {
  const cuentas = dosAdministradores();
  const fallos = { interbloqueos: 2 };
  const { servicio, almacen, auditorias } = montarServicio({ cuentas, fallos });
  assert.deepEqual(await servicio.cambiarEstadoCuenta(actor('1'), '2', { estado: 'inactivo', contrasena_actual: 'x' }), { id_usuario: '2', estado: 'inactivo', cambio: true });
  assert.equal(almacen.contadores.bloqueosAdmins, 3);
  assert.equal(auditorias.filter((a) => a.accion === 'desactivar_cuenta').length, 1);
  cuentas[1].estado = 'activo';
  fallos.interbloqueos = 3;
  await assert.rejects(servicio.cambiarEstadoCuenta(actor('1'), '2', { estado: 'inactivo', contrasena_actual: 'x' }), { estado: 503, codigo: 'no_disponible' });
  assert.equal(cuentas[1].estado, 'activo');
  assert.equal(activos(cuentas), 2);
  assert.deepEqual(await servicio.cambiarEstadoCuenta(actor('1'), '2', { estado: 'inactivo', contrasena_actual: 'x' }), { id_usuario: '2', estado: 'inactivo', cambio: true });
  await assert.rejects(servicio.cambiarEstadoCuenta(actor('2'), '1', { estado: 'inactivo', contrasena_actual: 'x' }), { estado: 409, codigo: 'ultimo_administrador' });
});

test('el servicio exige todas sus dependencias', () => {
  for (const dependencias of [undefined, {}, { repositorio: {} }]) assert.throws(() => crearCuentasAdminService(dependencias), { name: 'TypeError', message: 'Dependencias de cuentas administrativas incompletas.' });
});

function repositorioConSequelize({ respuestas = [], create, findOne } = {}) {
  const llamadas = [];
  const sequelize = { query: async (sql, opciones) => { llamadas.push({ sql, opciones }); const siguiente = respuestas.shift(); if (siguiente instanceof Error) throw siguiente; return siguiente; } };
  const repositorio = crearCuentasAdminRepository({ sequelize, usuarioModel: { create: create ?? (async () => ({ id_usuario: 7 })) }, rolModel: { findOne: findOne ?? (async () => ({ id_rol: '1' })) } });
  return { repositorio, llamadas };
}

test('repositorio: consultas con parámetros enlazados, comodines escapados, límites enteros y sin datos personales por defecto', async () => {
  const { repositorio, llamadas } = repositorioConSequelize({ respuestas: [[{ id_usuario: 3, rol: 'Usuario', estado: 'activo' }], [{ total: '1' }]] });
  const lista = await repositorio.listarCuentas({ estado: 'activo', rol: 'Usuario', pagina: 2, limite: 20, datosPersonales: false });
  assert.deepEqual(lista, { total: 1, filas: [{ id_usuario: '3', rol: 'Usuario', estado: 'activo' }] });
  assert.match(llamadas[0].sql, /ORDER BY u\.id_usuario ASC LIMIT 20 OFFSET 20$/);
  assert.equal(/nombre_completo|correo|telefono|fecha_nacimiento|password/.test(llamadas[0].sql), false);
  assert.deepEqual(llamadas[0].opciones.bind, { estado: 'activo', rol: 'Usuario' });
  assert.equal(llamadas[0].opciones.logging, false);
  const conQ = repositorioConSequelize({ respuestas: [[], [{ total: 0 }]] });
  const q = "a'%_\\x";
  await conQ.repositorio.listarCuentas({ q, pagina: 1, limite: 10, datosPersonales: true });
  assert.equal(conQ.llamadas[0].sql.includes("a'"), false);
  assert.equal(conQ.llamadas[0].opciones.bind.q, "%a'\\%\\_\\\\x%");
  assert.match(conQ.llamadas[0].sql, /LIKE \$q ESCAPE/);
  for (const parametros of [{ pagina: 0, limite: 20 }, { pagina: 1, limite: 0 }, { pagina: 1, limite: 101 }, { pagina: 1.5, limite: 20 }, { pagina: '1', limite: 20 }]) await assert.rejects(repositorio.listarCuentas(parametros), (e) => e.codigo === 'entrada_invalida');
});

test('repositorio: bloqueos FOR UPDATE ordenados, transacción obligatoria, identificadores validados y escrituras con BULKUPDATE y BULKDELETE', async () => {
  const transaction = { id: 't' };
  const { repositorio, llamadas } = repositorioConSequelize({ respuestas: [[{ id_usuario: 1 }, { id_usuario: '2' }], [{ id_usuario: 2, rol: 'Administrador', estado: 'activo' }], 1, 1, 1] });
  assert.deepEqual(await repositorio.bloquearAdministradoresActivos(transaction), ['1', '2']);
  assert.match(llamadas[0].sql, /ORDER BY u\.id_usuario ASC FOR UPDATE$/);
  assert.deepEqual(await repositorio.leerCuentaBloqueada('2', transaction), { id_usuario: '2', rol: 'Administrador', estado: 'activo' });
  assert.match(llamadas[1].sql, /CAST\(\$idUsuario AS SIGNED\) FOR UPDATE$/);
  assert.equal(llamadas[1].opciones.transaction, transaction);
  const fecha = new Date();
  assert.equal(await repositorio.cambiarRol({ idUsuario: '2', rol: 'Usuario', fecha }, transaction), 1);
  assert.equal(await repositorio.cambiarEstado({ idUsuario: '2', estado: 'inactivo', fecha }, transaction), 1);
  assert.equal(await repositorio.retirarAsignacion({ idRol: '1', idPermiso: '4' }, transaction), 1);
  assert.deepEqual(llamadas.slice(2).map((l) => l.opciones.type), ['BULKUPDATE', 'BULKUPDATE', 'BULKDELETE']);
  await assert.rejects(repositorio.bloquearAdministradoresActivos(), (e) => e.codigo === 'transaccion_requerida');
  await assert.rejects(repositorio.leerCuentaBloqueada('abc', transaction), (e) => e.codigo === 'entrada_invalida');
  await assert.rejects(repositorio.cambiarEstado({ idUsuario: '2', estado: 'bloqueado', fecha }, transaction), (e) => e.codigo === 'entrada_invalida');
  await assert.rejects(repositorio.cambiarRol({ idUsuario: '2', rol: 'Usuario', fecha: 'ayer' }, transaction), (e) => e.codigo === 'entrada_invalida');
  assert.throws(() => { repositorio.otra = () => {}; }, TypeError);
  assert.throws(() => crearCuentasAdminRepository({}), { name: 'TypeError', message: 'Dependencias de cuentas administrativas incompletas.' });
});

test('repositorio: clasifica interbloqueo y espera agotada, oculta el SQL y detecta el correo duplicado', async () => {
  const transaction = { id: 't' };
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo'], [1064, 'consulta_fallida']]) {
    const { repositorio } = repositorioConSequelize({ respuestas: [Object.assign(new Error('SELECT secreto-interno'), { original: { errno } })] });
    await assert.rejects(repositorio.bloquearAdministradoresActivos(transaction), (e) => e instanceof ErrorCuentasAdminRepository && e.codigo === codigo && !e.message.includes('secreto') && e.cause === undefined);
  }
  const duplicado = Object.assign(new Error('Duplicate secreto'), { name: 'SequelizeUniqueConstraintError', fields: { 'usuarios.correo': 'x' } });
  const { repositorio } = repositorioConSequelize({ create: async () => { throw duplicado; } });
  const datos = { nombre_completo: 'N', correo: 'n@example.test', telefono: null, password_hash: HASH_FORMA, fecha: new Date() };
  await assert.rejects(repositorio.crearCuentaAdministrativa(datos, { id: 't' }), (e) => e.codigo === 'correo_duplicado' && !e.message.includes('secreto'));
  const ajeno = repositorioConSequelize({ create: async () => { throw Object.assign(new Error('x'), { name: 'SequelizeUniqueConstraintError', fields: { 'usuarios.otro': 'x' } }); } });
  await assert.rejects(ajeno.repositorio.crearCuentaAdministrativa(datos, { id: 't' }), (e) => e.codigo === 'escritura_fallida');
  const correcto = repositorioConSequelize();
  assert.deepEqual(await correcto.repositorio.crearCuentaAdministrativa(datos, { id: 't' }), { id_usuario: '7' });
  for (const cambio of [{ password_hash: 'texto-plano' }, { nombre_completo: '' }, { fecha: 'ayer' }, { telefono: 5 }]) await assert.rejects(correcto.repositorio.crearCuentaAdministrativa({ ...datos, ...cambio }, { id: 't' }), (e) => e.codigo === 'entrada_invalida');
  await assert.rejects(correcto.repositorio.crearCuentaAdministrativa(datos), (e) => e.codigo === 'transaccion_requerida');
});

test('repositorio: catálogo de permisos con la marca de asignación y rol inexistente como null', async () => {
  const { repositorio, llamadas } = repositorioConSequelize({ respuestas: [[{ id_rol: 1 }], [{ codigo: 'a', descripcion: null, asignado: 1 }, { codigo: 'b', descripcion: 'B', asignado: '0' }], []] });
  assert.deepEqual(await repositorio.listarPermisosDeRol('Administrador'), [{ codigo: 'a', descripcion: null, asignado: true }, { codigo: 'b', descripcion: 'B', asignado: false }]);
  assert.deepEqual(llamadas[1].opciones.bind, { idRol: '1' });
  assert.equal(await repositorio.listarPermisosDeRol('Usuario'), null);
});

test('OP6: seis solicitudes sin contraseña a un Administrador: cinco 403 contados y la sexta 429 sin tocar la transacción ni las lecturas bloqueadas', async (t) => {
  const { pedir, sesionAdmin, almacen, auditorias, cuentas } = await montar(t);
  const token = await sesionAdmin();
  const sinContrasena = () => pedir('PATCH', '/api/admin/cuentas/2/estado', { token, cuerpo: { estado: 'inactivo' } });
  for (let n = 0; n < 5; n += 1) assert.deepEqual(resumen(await sinContrasena()), error(403, 'reautenticacion_invalida'), `intento ${n + 1}`);
  assert.deepEqual(resumen(await sinContrasena()), error(429, 'demasiadas_solicitudes'));
  assert.deepEqual(resumen(await sinContrasena()), error(429, 'demasiadas_solicitudes'));
  assert.equal(almacen.contadores.bloqueosAdmins, 0);
  assert.equal(auditorias.some((a) => a.accion === 'desactivar_cuenta'), false);
  assert.equal(cuentas[1].estado, 'activo');
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/cuentas/2/estado', { token, cuerpo: { estado: 'inactivo', contrasena_actual: CLAVE_ADMIN } })), error(429, 'demasiadas_solicitudes'));
  assert.equal(almacen.contadores.bloqueosAdmins, 0);
});

test('OP6: sin presupuesto de reautenticación una cuenta Usuario sigue cambiando de estado sin contraseña y un objetivo inexistente responde 404', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  for (let n = 0; n < 5; n += 1) await pedir('PATCH', '/api/admin/cuentas/2/estado', { token, cuerpo: { estado: 'inactivo' } });
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/cuentas/2/estado', { token, cuerpo: { estado: 'inactivo' } })), error(429, 'demasiadas_solicitudes'));
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/cuentas/4/estado', { token, cuerpo: { estado: 'activo' } })), [200, { id_usuario: '4', estado: 'activo', cambio: true }]);
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/cuentas/99/estado', { token, cuerpo: { estado: 'activo' } })), error(404, 'no_encontrado'));
});

test('el presupuesto de reautenticación es único y compartido entre OP6, OP3 y OP7', async (t) => {
  const { pedir, sesionAdmin, almacen, auditorias } = await montar(t, { conRestablecimiento: true });
  const token = await sesionAdmin();
  const op6SinContrasena = () => pedir('PATCH', '/api/admin/cuentas/2/estado', { token, cuerpo: { estado: 'inactivo' } });
  const op3Incorrecta = () => pedir('PATCH', '/api/admin/cuentas/3/rol', { token, cuerpo: { rol: 'Usuario', contrasena_actual: 'incorrecta' } });
  const op7Incorrecta = () => pedir('POST', '/api/admin/cuentas/3/codigo-restablecimiento', { token, cuerpo: { identidad_verificada: true, contrasena_actual: 'incorrecta' } });
  for (const operacion of [op6SinContrasena, op6SinContrasena, op3Incorrecta, op7Incorrecta, op3Incorrecta]) {
    assert.deepEqual(resumen(await operacion()), error(403, 'reautenticacion_invalida'));
  }
  const bloqueos = almacen.contadores.bloqueosAdmins;
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/cuentas/3/rol', { token, cuerpo: { rol: 'Usuario', contrasena_actual: CLAVE_ADMIN } })), error(429, 'demasiadas_solicitudes'));
  assert.deepEqual(resumen(await op6SinContrasena()), error(429, 'demasiadas_solicitudes'));
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/cuentas/3/estado', { token, cuerpo: { estado: 'inactivo', contrasena_actual: CLAVE_ADMIN } })), error(429, 'demasiadas_solicitudes'));
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas/3/codigo-restablecimiento', { token, cuerpo: { identidad_verificada: true, contrasena_actual: CLAVE_ADMIN } })), error(429, 'demasiadas_solicitudes'));
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas', { token, cuerpo: { nombre_completo: 'N', correo: 'n@example.test', contrasena_actual: CLAVE_ADMIN } })), error(429, 'demasiadas_solicitudes'));
  assert.deepEqual(resumen(await pedir('PUT', '/api/admin/roles/Administrador/permisos/cuentas.consultar', { token, cuerpo: { asignado: false, contrasena_actual: CLAVE_ADMIN } })), error(429, 'demasiadas_solicitudes'));
  assert.equal(almacen.contadores.bloqueosAdmins, bloqueos);
  assert.equal(auditorias.some((a) => ['asignar_rol', 'desactivar_cuenta', 'crear_cuenta_administrativa', 'retirar_permiso'].includes(a.accion)), false);
});

test('reautenticación: contraseña incorrecta o hash propio con formato no admitido es 403 contado, y el sexto intento 429', async () => {
  const cuentas = dosAdministradores();
  const { servicio, almacen } = montarServicio({ cuentas, verificarContrasena: verificarContrasenaReal, hashAdministrador: 'texto-plano-sin-formato', maximoFallos: 5 });
  for (let n = 0; n < 5; n += 1) await assert.rejects(servicio.asignarRol(actor('1'), '2', { rol: 'Usuario', contrasena_actual: 'x' }), { estado: 403, codigo: 'reautenticacion_invalida' });
  await assert.rejects(servicio.asignarRol(actor('1'), '2', { rol: 'Usuario', contrasena_actual: 'x' }), { estado: 429, codigo: 'demasiadas_solicitudes' });
  assert.equal(almacen.contadores.bloqueosAdmins, 0);
  assert.equal(activos(cuentas), 2);
});

test('reautenticación: una contraseña incorrecta con un hash válido es 403 contado', async () => {
  const cuentas = dosAdministradores();
  const hash = await generarHash(CLAVE_ADMIN);
  const { servicio } = montarServicio({ cuentas, verificarContrasena: verificarContrasenaReal, hashAdministrador: hash, maximoFallos: 2 });
  for (let n = 0; n < 2; n += 1) await assert.rejects(servicio.asignarRol(actor('1'), '2', { rol: 'Usuario', contrasena_actual: 'incorrecta' }), { estado: 403, codigo: 'reautenticacion_invalida' });
  await assert.rejects(servicio.asignarRol(actor('1'), '2', { rol: 'Usuario', contrasena_actual: CLAVE_ADMIN }), { estado: 429, codigo: 'demasiadas_solicitudes' });
});

test('reautenticación: un fallo de infraestructura del verificador responde 503 sin contabilizar fallo, sin alterar datos y sin transacción', async () => {
  const cuentas = dosAdministradores();
  const estado = { falla: true };
  const verificarContrasena = async () => { if (estado.falla) throw new Error('argon2 secreto-interno'); return true; };
  const { servicio, almacen, auditorias } = montarServicio({ cuentas, verificarContrasena, maximoFallos: 5 });
  const intentos = [
    () => servicio.asignarRol(actor('1'), '2', { rol: 'Usuario', contrasena_actual: 'x' }),
    () => servicio.cambiarEstadoCuenta(actor('1'), '2', { estado: 'inactivo', contrasena_actual: 'x' }),
    () => servicio.modificarPermiso(actor('1'), 'Administrador', 'cuentas.activar', { asignado: false, contrasena_actual: 'x' }),
    () => servicio.crearCuentaAdministrativa(actor('1'), { nombre_completo: 'N', correo: 'n@example.test', contrasena_actual: 'x' })
  ];
  for (let ronda = 0; ronda < 2; ronda += 1) {
    for (const intento of intentos) {
      const rechazo = await intento().then(() => null, (e) => e);
      assert.deepEqual([rechazo.estado, rechazo.codigo, rechazo.message.includes('secreto')], [503, 'no_disponible', false]);
    }
  }
  assert.deepEqual([almacen.contadores.bloqueosAdmins, auditorias.length, cuentas.length, activos(cuentas)], [0, 0, 2, 2]);
  estado.falla = false;
  assert.deepEqual(await servicio.asignarRol(actor('1'), '2', { rol: 'Usuario', contrasena_actual: 'x' }), { id_usuario: '2', rol: 'Usuario', cambio: true });
});

test('reautenticación: un fallo de lectura del hash del Administrador responde 503 sin contabilizar fallo', async () => {
  const cuentas = dosAdministradores();
  const permisos = catalogoPermisos(CODIGOS);
  const almacen = crearAlmacenCuentasAdmin({ cuentas, permisos, rolPermisos: permisos.map((p) => ({ id_rol: '1', id_permiso: p.id_permiso })), auditorias: [] });
  const estado = { falla: true };
  const servicio = crearCuentasAdminService({ repositorio: almacen.repositorio, autorizarPermisos: async () => CODIGOS, identidadRepository: { buscarHashPorId: async () => { if (estado.falla) throw new Error('SELECT secreto-interno'); return 'hash'; } }, verificarContrasena: async () => true, generarHash: async () => HASH_FORMA, enTransaccion: almacen.enTransaccion, crearAuditoria: almacen.crearAuditoria, limitadorReautenticacion: crearLimitadorIntentos({ ahora: () => 0, ventanaFallosMs: 1000, maximoFallosPorOrigen: 1, maximoFallosPorCuentaYOrigen: 1, ventanaVolumenMs: 1000, maximoVolumenPorOrigen: 50, maximoClaves: 100, maximoTrabajos: 4, maximoUnidadesClave: 400 }), esperar: async () => {} });
  for (let n = 0; n < 3; n += 1) await assert.rejects(servicio.asignarRol(actor('1'), '2', { rol: 'Usuario', contrasena_actual: 'x' }), { estado: 503, codigo: 'no_disponible' });
  estado.falla = false;
  assert.equal((await servicio.asignarRol(actor('1'), '2', { rol: 'Usuario', contrasena_actual: 'x' })).cambio, true);
});

test('el servicio solo pide desvincular el dispositivo al desactivar una cuenta con cambio real y exige que el puerto sea una función', async () => {
  const llamadas = [];
  const { servicio } = montarServicio({ cuentas: dosAdministradores(), desvincularPush: async (datos) => { llamadas.push(datos); } });
  assert.equal((await servicio.cambiarEstadoCuenta(actor('1'), '2', { estado: 'inactivo', contrasena_actual: 'x' })).cambio, true);
  assert.equal((await servicio.cambiarEstadoCuenta(actor('1'), '2', { estado: 'inactivo', contrasena_actual: 'x' })).cambio, false);
  assert.equal((await servicio.cambiarEstadoCuenta(actor('1'), '2', { estado: 'activo', contrasena_actual: 'x' })).cambio, true);
  assert.deepEqual(llamadas, [{ rol: 'Administrador', idUsuario: '2' }]);
  assert.throws(() => montarServicio({ cuentas: dosAdministradores(), desvincularPush: 'no' }), { name: 'TypeError', message: 'Dependencias de cuentas administrativas incompletas.' });
});