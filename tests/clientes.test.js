import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ErrorClientesRepository, crearClientesRepository } from '../src/repositories/clientesRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { PERMISOS_CLIENTES, crearClientesService } from '../src/services/clientesService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { catalogoPermisos } from './dobles/cuentasAdminDobles.js';
import { crearAlmacenClientes } from './dobles/clientesDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const BASE = '/api/admin/clientes';
const CODIGOS = [...PERMISOS_CARGA, PERMISOS_CLIENTES.consultar, PERMISOS_CLIENTES.datosContacto, PERMISOS_CLIENTES.modificar, PERMISOS_CLIENTES.notaConsultar, PERMISOS_CLIENTES.notaModificar];
const RUTAS = [['GET', BASE, undefined, PERMISOS_CLIENTES.consultar], ['GET', `${BASE}/2`, undefined, PERMISOS_CLIENTES.consultar], ['GET', `${BASE}/2/pedidos`, undefined, PERMISOS_CLIENTES.consultar], ['PATCH', `${BASE}/2`, { telefono: '0991111111' }, PERMISOS_CLIENTES.modificar], ['PUT', `${BASE}/2/nota`, { nota: 'Nota ficticia' }, PERMISOS_CLIENTES.notaModificar]];

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));

async function montar(t, { conServicio = true, quitar = [], fallos = {} } = {}) {
  const h = await hashes();
  const fecha = new Date('2026-01-01T00:00:00.000Z');
  const base = { fecha_nacimiento: '1990-01-01', created_at: fecha, updated_at: fecha };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin@example.test', telefono: null, password_hash: h.admin },
    { ...base, id_usuario: '2', rol: 'Usuario', estado: 'activo', nombre_completo: 'Ana Lopez', correo: 'ana@example.test', telefono: '0990000002', password_hash: h.usuario },
    { ...base, id_usuario: '3', rol: 'Usuario', estado: 'inactivo', nombre_completo: 'Beto_Perez', correo: 'beto@example.test', telefono: '0990000003', password_hash: h.usuario },
    { ...base, id_usuario: '4', rol: 'Usuario', estado: 'bloqueado', nombre_completo: '100%_Carlos', correo: 'carlos@example.test', telefono: null, password_hash: h.usuario },
    { ...base, id_usuario: '5', rol: 'Administrador', estado: 'activo', nombre_completo: 'Ana Admin', correo: 'ana-admin@example.test', telefono: '0990000005', password_hash: h.admin }
  ];
  const direcciones = [
    { id_direccion: '10', id_usuario: '2', direccion: 'Calle Secreta A', referencia: 'Casa azul', latitud: '-0.93440000', longitud: '-80.21280000', principal: true },
    { id_direccion: '11', id_usuario: '2', direccion: 'Calle B', referencia: null, latitud: null, longitud: null, principal: false },
    { id_direccion: '12', id_usuario: '5', direccion: 'Calle de admin', referencia: null, latitud: null, longitud: null, principal: true }
  ];
  const pedido = (id, idUsuario, estado, dia, total) => ({ id_pedido: id, id_usuario: idUsuario, codigo: `PED-${id}`, estado, modalidad_entrega: 'retiro', fecha_pedido: new Date(Date.UTC(2026, 1, dia)), total });
  const pedidos = [pedido('1', '2', 'entregado', 1, '10.50'), pedido('2', '2', 'pendiente', 2, '5.25'), pedido('3', '2', 'cancelado', 3, '100.00'), pedido('4', '2', 'entregado', 4, '1.00'), pedido('5', '2', 'confirmado', 5, '2.00'), pedido('6', '2', 'entregado', 6, '3.00'), pedido('7', '2', 'entregado', 7, '4.00'), pedido('8', '3', 'entregado', 8, '9.99')];
  const permisos = catalogoPermisos(CODIGOS);
  const rolPermisos = permisos.filter((p) => !quitar.includes(p.codigo)).map((p) => ({ id_rol: '1', id_permiso: p.id_permiso }));
  const auditorias = [];
  const almacen = crearAlmacenClientes({ cuentas, permisos, rolPermisos, auditorias, direcciones, pedidos, fallos });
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
  if (conServicio) repositorios.clientes = almacen.repositorio;
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo, token, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(cuerpo !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const sesionAdmin = async () => {
    const { cuerpo } = await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: CLAVE_ADMIN } });
    auditorias.length = 0;
    return cuerpo.token;
  };
  const sesionUsuario = async () => (await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: 'ana@example.test', contrasena: CLAVE_USUARIO } })).cuerpo.token;
  return { pedir, sesionAdmin, sesionUsuario, cuentas, auditorias, almacen, registros, direcciones, hashes: h };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const ids = (r) => r.cuerpo.clientes.map((c) => c.id_usuario);
const sinSensibles = (textos, h) => { for (const texto of textos) for (const prohibido of ['password_hash', 'fecha_nacimiento', '1990-01-01', h.usuario, h.admin]) assert.equal(String(texto).includes(prohibido), false, prohibido); };

test('sin repositorios.clientes las cuatro rutas no existen', async (t) => {
  const { pedir, sesionAdmin } = await montar(t, { conServicio: false });
  const token = await sesionAdmin();
  for (const [metodo, ruta, cuerpo] of RUTAS) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(404, 'no_encontrado'), `${metodo} ${ruta}`);
});

test('401 sesion_no_valida sin credencial, con token inválido, de Usuario o de cuenta inactiva, también con cuerpo mal formado, sin leer datos', async (t) => {
  const { pedir, sesionAdmin, sesionUsuario, cuentas, almacen } = await montar(t);
  const admin = await sesionAdmin();
  const usuario = await sesionUsuario();
  for (const [metodo, ruta, cuerpo] of RUTAS) {
    for (const token of [undefined, 'a'.repeat(40), usuario]) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(401, 'sesion_no_valida'), `${metodo} ${ruta}`);
    if (cuerpo !== undefined) assert.deepEqual(resumen(await pedir(metodo, ruta, { crudo: '{no-json' })), error(401, 'sesion_no_valida'));
  }
  cuentas[0].estado = 'inactivo';
  for (const [metodo, ruta, cuerpo] of RUTAS) assert.deepEqual(resumen(await pedir(metodo, ruta, { token: admin, cuerpo })), error(401, 'sesion_no_valida'));
  assert.deepEqual([almacen.contadores.lecturas, almacen.contadores.bloqueos], [0, 0]);
});

test('403 sin_permiso por cada permiso antes de leer o escribir; con cuerpo inválido sin permiso responde 400', async (t) => {
  for (const [metodo, ruta, cuerpo, permiso] of RUTAS) {
    const { pedir, sesionAdmin, almacen, auditorias, cuentas } = await montar(t, { quitar: [permiso] });
    const token = await sesionAdmin();
    assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(403, 'sin_permiso'), `${metodo} ${ruta}`);
    if (cuerpo !== undefined) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo: { correo: 'x@example.test' } })), error(400, 'entrada_invalida'));
    assert.deepEqual([almacen.contadores.lecturas, almacen.contadores.bloqueos, auditorias.length, cuentas[1].telefono], [0, 0, 0, '0990000002']);
  }
});

test('lista con solo clientes.consultar: datos mínimos, solo rol Usuario, sin correo ni teléfono, sin auditoría y sin sensibles', async (t) => {
  const { pedir, sesionAdmin, auditorias, hashes: h } = await montar(t, { quitar: [PERMISOS_CLIENTES.datosContacto] });
  const token = await sesionAdmin();
  const r = await pedir('GET', BASE, { token });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo.pagina, r.cuerpo.limite, r.cuerpo.total], [200, 'no-store', 1, 20, 3]);
  assert.deepEqual(r.cuerpo.clientes, [
    { id_usuario: '2', nombre_completo: 'Ana Lopez', estado: 'activo', fecha_registro: '2026-01-01T00:00:00.000Z', numero_pedidos: 4 },
    { id_usuario: '3', nombre_completo: 'Beto_Perez', estado: 'inactivo', fecha_registro: '2026-01-01T00:00:00.000Z', numero_pedidos: 1 },
    { id_usuario: '4', nombre_completo: '100%_Carlos', estado: 'bloqueado', fecha_registro: '2026-01-01T00:00:00.000Z', numero_pedidos: 0 }
  ]);
  assert.equal(auditorias.length, 0);
  sinSensibles([JSON.stringify(r.cuerpo)], h);
  for (const texto of ['@example.test', '099000']) assert.equal(JSON.stringify(r.cuerpo).includes(texto), false);
});

test('lista con clientes.datos_contacto: añade correo y teléfono, busca por correo y audita sin copiar los datos', async (t) => {
  const { pedir, sesionAdmin, auditorias, registros, hashes: h } = await montar(t);
  const token = await sesionAdmin();
  const r = await pedir('GET', BASE, { token });
  assert.deepEqual(r.cuerpo.clientes.map((c) => [c.id_usuario, c.correo, c.telefono]), [['2', 'ana@example.test', '0990000002'], ['3', 'beto@example.test', '0990000003'], ['4', 'carlos@example.test', null]]);
  assert.deepEqual(ids(await pedir('GET', `${BASE}?q=carlos%40example`, { token })), ['4']);
  assert.deepEqual(auditorias.map((a) => [a.accion, a.entidad, a.id_usuario, a.id_registro, a.detalle]), [['consultar_datos_contacto', 'usuarios', '1', null, { resultado: 'exito', alcance: 'lista', cantidad: 3 }], ['consultar_datos_contacto', 'usuarios', '1', null, { resultado: 'exito', alcance: 'lista', cantidad: 1 }]]);
  for (const prohibido of ['ana@example.test', '0990000002', 'Ana Lopez', 'carlos']) assert.equal(JSON.stringify(auditorias).includes(prohibido), false, prohibido);
  sinSensibles([JSON.stringify(r.cuerpo), JSON.stringify(auditorias), ...registros], h);
});

test('filtros: nombre parcial con comodines escapados, estado, correo solo con permiso de contacto, paginación estable y validación estricta', async (t) => {
  const completo = await montar(t);
  const token = await completo.sesionAdmin();
  assert.deepEqual(ids(await completo.pedir('GET', `${BASE}?q=ana`, { token })), ['2']);
  assert.deepEqual(ids(await completo.pedir('GET', `${BASE}?q=%25`, { token })), ['4']);
  assert.deepEqual(ids(await completo.pedir('GET', `${BASE}?q=_`, { token })), ['3', '4']);
  assert.deepEqual(ids(await completo.pedir('GET', `${BASE}?q=ANA%20LOPEZ`, { token })), ['2']);
  assert.deepEqual(ids(await completo.pedir('GET', `${BASE}?estado=inactivo`, { token })), ['3']);
  assert.deepEqual(ids(await completo.pedir('GET', `${BASE}?q=admin`, { token })), []);
  const p1 = await completo.pedir('GET', `${BASE}?limite=2&pagina=1`, { token });
  const p2 = await completo.pedir('GET', `${BASE}?limite=2&pagina=2`, { token });
  assert.deepEqual([ids(p1), ids(p2), p1.cuerpo.total, p2.cuerpo.pagina, p2.cuerpo.limite], [['2', '3'], ['4'], 3, 2, 2]);
  for (const consulta of ['estado=otro', 'pagina=0', 'pagina=x', 'limite=0', 'limite=101', 'q=', 'rol=Administrador', 'estado=activo&estado=inactivo', 'q=a%00b']) assert.deepEqual(resumen(await completo.pedir('GET', `${BASE}?${consulta}`, { token })), error(400, 'entrada_invalida'), consulta);
  const minimo = await montar(t, { quitar: [PERMISOS_CLIENTES.datosContacto] });
  const tokenMinimo = await minimo.sesionAdmin();
  assert.deepEqual(ids(await minimo.pedir('GET', `${BASE}?q=carlos%40example`, { token: tokenMinimo })), []);
  assert.deepEqual(ids(await minimo.pedir('GET', `${BASE}?q=beto`, { token: tokenMinimo })), ['3']);
});

test('detalle sin permiso de contacto ni de nota: perfil comercial, direcciones sin coordenadas, compras entregadas y sin sensibles', async (t) => {
  const { pedir, sesionAdmin, auditorias, hashes: h } = await montar(t, { quitar: [PERMISOS_CLIENTES.datosContacto, PERMISOS_CLIENTES.notaConsultar] });
  const r = await pedir('GET', `${BASE}/2`, { token: await sesionAdmin() });
  assert.equal(r.estado, 200);
  assert.deepEqual(Object.keys(r.cuerpo).sort(), ['actualizado_en', 'direcciones', 'estado', 'fecha_registro', 'id_usuario', 'monto_total_pedidos', 'nombre_completo', 'numero_pedidos', 'pedidos_recientes']);
  assert.deepEqual([r.cuerpo.nombre_completo, r.cuerpo.numero_pedidos, r.cuerpo.monto_total_pedidos], ['Ana Lopez', 4, '18.50']);
  assert.deepEqual(r.cuerpo.direcciones, [{ id_direccion: '10', direccion: 'Calle Secreta A', referencia: 'Casa azul', principal: true, tiene_ubicacion: true }, { id_direccion: '11', direccion: 'Calle B', referencia: null, principal: false, tiene_ubicacion: false }]);
  assert.deepEqual(r.cuerpo.pedidos_recientes.map((p) => [p.codigo, p.estado, p.total]), [['PED-7', 'entregado', '4.00'], ['PED-6', 'entregado', '3.00'], ['PED-4', 'entregado', '1.00'], ['PED-1', 'entregado', '10.50']]);
  assert.deepEqual(Object.keys(r.cuerpo.pedidos_recientes[0]).sort(), ['codigo', 'estado', 'fecha_pedido', 'id_pedido', 'modalidad_entrega', 'total']);
  for (const prohibido of ['-0.934', '-80.212', 'ana@example.test', '0990000002']) assert.equal(JSON.stringify(r.cuerpo).includes(prohibido), false, prohibido);
  sinSensibles([JSON.stringify(r.cuerpo)], h);
  assert.equal(auditorias.length, 0);
});

test('detalle con clientes.datos_contacto: añade contacto y coordenadas exactas y audita sin copiarlos', async (t) => {
  const { pedir, sesionAdmin, auditorias, registros, hashes: h } = await montar(t);
  const r = await pedir('GET', `${BASE}/2`, { token: await sesionAdmin() });
  assert.deepEqual([r.cuerpo.correo, r.cuerpo.telefono, r.cuerpo.direcciones[0].latitud, r.cuerpo.direcciones[0].longitud, r.cuerpo.direcciones[1].latitud], ['ana@example.test', '0990000002', '-0.93440000', '-80.21280000', null]);
  assert.deepEqual(auditorias.map((a) => [a.accion, a.entidad, a.id_registro, a.detalle]), [['consultar_datos_contacto', 'usuarios', '2', { resultado: 'exito', alcance: 'detalle' }]]);
  for (const prohibido of ['ana@example.test', '0990000002', '-0.934', 'Calle Secreta']) assert.equal(JSON.stringify(auditorias).includes(prohibido), false, prohibido);
  sinSensibles([JSON.stringify(r.cuerpo), JSON.stringify(auditorias), ...registros], h);
});

test('un Administrador, un id inexistente o ajeno a Usuarios responde 404 igual en detalle, pedidos y PATCH; los identificadores mal formados 400', async (t) => {
  const { pedir, sesionAdmin, auditorias, cuentas, direcciones } = await montar(t);
  const token = await sesionAdmin();
  for (const id of ['1', '5', '99']) {
    for (const [metodo, ruta, cuerpo] of [['GET', `${BASE}/${id}`], ['GET', `${BASE}/${id}/pedidos`], ['PATCH', `${BASE}/${id}`, { telefono: '0991111111' }]]) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(404, 'no_encontrado'), `${metodo} ${ruta}`);
  }
  for (const id of ['abc', '0', '02', '-1']) for (const [metodo, ruta, cuerpo] of [['GET', `${BASE}/${id}`], ['GET', `${BASE}/${id}/pedidos`], ['PATCH', `${BASE}/${id}`, { telefono: '0991111111' }]]) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(400, 'entrada_invalida'), `${metodo} ${ruta}`);
  assert.deepEqual([auditorias.length, cuentas[4].telefono, direcciones.length], [0, '0990000005', 3]);
  assert.equal(JSON.stringify((await pedir('GET', BASE, { token })).cuerpo).includes('Admin'), false);
});

test('historial de compras del cliente: solo pedidos entregados, paginado de más reciente a más antiguo, solo del cliente y con estado y total', async (t) => {
  const { pedir, sesionAdmin, auditorias } = await montar(t, { quitar: [PERMISOS_CLIENTES.datosContacto] });
  const token = await sesionAdmin();
  const p1 = await pedir('GET', `${BASE}/2/pedidos?limite=3`, { token });
  assert.deepEqual([p1.estado, p1.cuerpo.id_usuario, p1.cuerpo.total, p1.cuerpo.pagina, p1.cuerpo.limite, p1.cuerpo.pedidos.map((p) => p.codigo)], [200, '2', 4, 1, 3, ['PED-7', 'PED-6', 'PED-4']]);
  assert.deepEqual((await pedir('GET', `${BASE}/2/pedidos?limite=3&pagina=2`, { token })).cuerpo.pedidos.map((p) => p.codigo), ['PED-1']);
  assert.deepEqual((await pedir('GET', `${BASE}/2/pedidos?estado=entregado`, { token })).cuerpo.pedidos.map((p) => [p.codigo, p.total]), [['PED-7', '4.00'], ['PED-6', '3.00'], ['PED-4', '1.00'], ['PED-1', '10.50']]);
  assert.deepEqual((await pedir('GET', `${BASE}/3/pedidos`, { token })).cuerpo.pedidos.map((p) => p.codigo), ['PED-8']);
  for (const consulta of ['estado=otro', 'estado=pendiente', 'estado=cancelado', 'pagina=0', 'limite=101', 'q=x', 'rol=Usuario']) assert.deepEqual(resumen(await pedir('GET', `${BASE}/2/pedidos?${consulta}`, { token })), error(400, 'entrada_invalida'), consulta);
  assert.equal(auditorias.length, 0);
});

test('PATCH corrige solo nombre y teléfono: campos cerrados, validación, auditoría sin valores y sin tocar estado, correo ni hash', async (t) => {
  const { pedir, sesionAdmin, auditorias, cuentas, registros, hashes: h } = await montar(t);
  const token = await sesionAdmin();
  const r = await pedir('PATCH', `${BASE}/2`, { token, cuerpo: { nombre_completo: 'Ana María Nueva', telefono: '0991111111' } });
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [200, { id_usuario: '2', cambio: true, campos: ['nombre_completo', 'telefono'] }, 'no-store']);
  assert.deepEqual([cuentas[1].nombre_completo, cuentas[1].telefono, cuentas[1].correo, cuentas[1].estado, cuentas[1].password_hash, cuentas[1].updated_at.toISOString() !== '2026-01-01T00:00:00.000Z'], ['Ana María Nueva', '0991111111', 'ana@example.test', 'activo', h.usuario, true]);
  assert.deepEqual(auditorias.map((a) => [a.accion, a.entidad, a.id_usuario, a.id_registro, a.detalle]), [['actualizar_cliente', 'usuarios', '1', '2', { resultado: 'exito', campos: ['nombre_completo', 'telefono'] }]]);
  for (const prohibido of ['Ana María', '0991111111', '0990000002', 'ana@example.test']) for (const texto of [JSON.stringify(auditorias), JSON.stringify(r.cuerpo), ...registros]) assert.equal(texto.includes(prohibido), false, prohibido);
  const igual = await pedir('PATCH', `${BASE}/2`, { token, cuerpo: { telefono: '0991111111' } });
  assert.deepEqual([igual.estado, igual.cuerpo, auditorias.length], [200, { id_usuario: '2', cambio: false, campos: [] }, 1]);
  const soloNombre = await pedir('PATCH', `${BASE}/3`, { token, cuerpo: { nombre_completo: 'Beto Nuevo' } });
  assert.deepEqual([soloNombre.cuerpo.campos, cuentas[2].telefono], [['nombre_completo'], '0990000003']);
});

test('PATCH rechaza lo no permitido con 400: correo, estado, rol, contraseña, fecha de nacimiento, identificadores, textos inválidos o cuerpo vacío', async (t) => {
  const { pedir, sesionAdmin, auditorias, cuentas, almacen } = await montar(t);
  const token = await sesionAdmin();
  const invalidos = [undefined, [], 'x', {}, { correo: 'x@example.test' }, { estado: 'inactivo' }, { rol: 'Administrador' }, { id_rol: '1' }, { password_hash: 'x' }, { contrasena: 'x' }, { fecha_nacimiento: '2000-01-01' }, { id_usuario: '9' }, { nota: 'x' }, { telefono: 'x', correo: 'y@example.test' },
    { nombre_completo: '' }, { nombre_completo: '   ' }, { nombre_completo: null }, { nombre_completo: 5 }, { nombre_completo: 'a'.repeat(151) }, { nombre_completo: 'a\nb' }, { telefono: '' }, { telefono: null }, { telefono: 5 }, { telefono: '1'.repeat(21) }, { telefono: 'a\tb' }];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await pedir('PATCH', `${BASE}/2`, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await pedir('PATCH', `${BASE}/2`, { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('PATCH', `${BASE}/2`, { token, cuerpo: { nombre_completo: 'x', telefono: 'y'.repeat(5000) } })), error(413, 'entrada_invalida'));
  assert.deepEqual([almacen.contadores.bloqueos, almacen.contadores.escrituras, auditorias.length, cuentas[1].nombre_completo, cuentas[1].estado], [0, 0, 0, 'Ana Lopez', 'activo']);
});

test('concurrencia simulada, reintentos 1213 y 1205 y rollback total del PATCH ante fallos de auditoría o escritura', async (t) => {
  const concurrente = await montar(t);
  const tokenC = await concurrente.sesionAdmin();
  const respuestas = await Promise.all([{ nombre_completo: 'Nombre Nuevo' }, { telefono: '0992222222' }].map((cuerpo) => concurrente.pedir('PATCH', `${BASE}/2`, { token: tokenC, cuerpo })));
  assert.deepEqual([respuestas.map((r) => r.estado), concurrente.cuentas[1].nombre_completo, concurrente.cuentas[1].telefono, concurrente.auditorias.length], [[200, 200], 'Nombre Nuevo', '0992222222', 2]);

  const reintento = await montar(t, { fallos: { interbloqueos: 2 } });
  assert.equal((await reintento.pedir('PATCH', `${BASE}/2`, { token: await reintento.sesionAdmin(), cuerpo: { telefono: '0993333333' } })).estado, 200);
  assert.equal(reintento.almacen.contadores.bloqueos, 3);

  const agotado = await montar(t, { fallos: { interbloqueos: 3 } });
  assert.deepEqual(resumen(await agotado.pedir('PATCH', `${BASE}/2`, { token: await agotado.sesionAdmin(), cuerpo: { telefono: '0993333333' } })), error(503, 'conflicto_concurrencia'));
  assert.deepEqual([agotado.cuentas[1].telefono, agotado.auditorias.length], ['0990000002', 0]);

  const auditoria = await montar(t, { fallos: { auditar: (datos) => datos.accion === 'actualizar_cliente' } });
  assert.deepEqual(resumen(await auditoria.pedir('PATCH', `${BASE}/2`, { token: await auditoria.sesionAdmin(), cuerpo: { telefono: '0993333333' } })), error(503, 'no_disponible'));
  assert.deepEqual([auditoria.cuentas[1].telefono, auditoria.auditorias.length], ['0990000002', 0]);

  for (const fallo of [{ escritura: true }, { sinFilasAfectadas: true }, { lecturaClientes: true }]) {
    const montado = await montar(t, { fallos: fallo });
    const resultado = await montado.pedir('PATCH', `${BASE}/2`, { token: await montado.sesionAdmin(), cuerpo: { telefono: '0993333333' } });
    assert.deepEqual([resultado.estado, resultado.estado === 409 ? 'conflicto' : resultado.cuerpo.error, montado.cuentas[1].telefono], [resultado.estado, resultado.estado === 409 ? 'conflicto' : 'no_disponible', '0990000002'], JSON.stringify(fallo));
    assert.equal(montado.registros.some((linea) => linea.includes('SELECT') || linea.includes('UPDATE')), false);
  }
});

test('un fallo de lectura responde 503 sin detalles y un fallo de auditoría de la consulta con contacto no entrega datos', async (t) => {
  const lectura = await montar(t, { fallos: { lecturaClientes: true } });
  const token = await lectura.sesionAdmin();
  for (const [metodo, ruta] of [['GET', BASE], ['GET', `${BASE}/2`], ['GET', `${BASE}/2/pedidos`]]) assert.deepEqual(resumen(await lectura.pedir(metodo, ruta, { token })), error(503, 'no_disponible'), ruta);
  const sinAuditoria = await montar(t, { fallos: { auditar: (datos) => datos.accion === 'consultar_datos_contacto' } });
  const tokenA = await sinAuditoria.sesionAdmin();
  for (const ruta of [BASE, `${BASE}/2`]) assert.deepEqual(resumen(await sinAuditoria.pedir('GET', ruta, { token: tokenA })), error(503, 'no_disponible'), ruta);
});

test('servicio y repositorio: dependencias incompletas, consultas con bind sobre el rol Usuario y argumentos validados', async () => {
  assert.throws(() => crearClientesService({}), TypeError);
  assert.throws(() => crearClientesRepository({}), TypeError);
  const consultas = [];
  const sequelize = { query: async (sql, opciones) => { consultas.push([sql, opciones]); return sql.startsWith('SELECT COUNT') ? [{ total: 0 }] : []; } };
  const repositorio = crearClientesRepository({ sequelize });
  await repositorio.listarClientes({ q: '100%_', estado: 'activo', pagina: 2, limite: 10, contacto: true });
  assert.deepEqual([consultas[0][1].bind.rol, consultas[0][1].bind.q, consultas[0][1].bind.estado, consultas[0][0].includes('LIMIT 10 OFFSET 10'), consultas[0][0].includes('password_hash'), consultas[0][0].includes('fecha_nacimiento'), consultas[0][0].includes('u.correo')], ['Usuario', '%100\\%\\_%', 'activo', true, false, false, true]);
  await repositorio.listarClientes({ pagina: 1, limite: 5 });
  assert.equal(consultas[2][0].includes('u.correo'), false);
  assert.deepEqual([consultas[0][0].includes("p.estado = 'entregado') AS numero_pedidos"), consultas[2][0].includes("p.estado = 'entregado') AS numero_pedidos")], [true, true]);
  await assert.rejects(repositorio.listarClientes({ pagina: 0, limite: 5 }), { codigo: 'entrada_invalida' });
  await assert.rejects(repositorio.listarClientes({ pagina: 1, limite: 101 }), { codigo: 'entrada_invalida' });
  await assert.rejects(repositorio.listarClientes({ estado: 'x', pagina: 1, limite: 5 }), { codigo: 'entrada_invalida' });
  await assert.rejects(repositorio.leerCliente('02'), { codigo: 'entrada_invalida' });
  await assert.rejects(repositorio.leerClienteBloqueado('2'), { codigo: 'transaccion_requerida' });
  const t = {};
  for (const valores of [{}, { correo: 'x' }, { estado: 'inactivo' }, { telefono: '' }, { telefono: 5 }]) await assert.rejects(repositorio.actualizarCliente({ idUsuario: '2', valores, fecha: new Date() }, t), { codigo: 'entrada_invalida' });
  await repositorio.actualizarCliente({ idUsuario: '2', valores: { telefono: '0991111111' }, fecha: new Date() }, t);
  const ultima = consultas[consultas.length - 1];
  assert.deepEqual([ultima[0].includes('telefono = $telefono'), ultima[0].includes('id_rol = (SELECT id_rol FROM roles WHERE nombre = $rol)'), ultima[1].bind.rol], [true, true, 'Usuario']);
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo'], [1062, 'consulta_fallida']]) {
    const falla = crearClientesRepository({ sequelize: { query: async () => { throw { original: { errno } }; } } });
    await assert.rejects(falla.leerCliente('2'), (e) => e instanceof ErrorClientesRepository && e.codigo === codigo);
  }
});
