import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ErrorClientesRepository, crearClientesRepository } from '../src/repositories/clientesRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { MAXIMO_NOTA, PERMISOS_CLIENTES } from '../src/services/clientesService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { catalogoPermisos } from './dobles/cuentasAdminDobles.js';
import { crearAlmacenClientes } from './dobles/clientesDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const BASE = '/api/admin/clientes';
const NOTA = `${BASE}/2/nota`;
const CODIGOS = [...PERMISOS_CARGA, PERMISOS_CLIENTES.consultar, PERMISOS_CLIENTES.datosContacto, PERMISOS_CLIENTES.modificar, PERMISOS_CLIENTES.notaConsultar, PERMISOS_CLIENTES.notaModificar];

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));

async function montar(t, { quitar = [], fallos = {}, nota = null } = {}) {
  const h = await hashes();
  const fecha = new Date('2026-01-01T00:00:00.000Z');
  const base = { fecha_nacimiento: '1990-01-01', created_at: fecha, updated_at: fecha };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin@example.test', telefono: null, password_hash: h.admin },
    { ...base, id_usuario: '2', rol: 'Usuario', estado: 'activo', nombre_completo: 'Ana Lopez', correo: 'ana@example.test', telefono: '0990000002', password_hash: h.usuario, nota_administrativa: nota },
    { ...base, id_usuario: '3', rol: 'Usuario', estado: 'inactivo', nombre_completo: 'Beto Perez', correo: 'beto@example.test', telefono: '0990000003', password_hash: h.usuario, nota_administrativa: 'Nota de Beto' },
    { ...base, id_usuario: '5', rol: 'Administrador', estado: 'activo', nombre_completo: 'Ana Admin', correo: 'ana-admin@example.test', telefono: '0990000005', password_hash: h.admin, nota_administrativa: 'Nota de administrador' }
  ];
  const pedido = (id, estado, dia, total) => ({ id_pedido: id, id_usuario: '2', codigo: `PED-${id}`, estado, modalidad_entrega: 'retiro', fecha_pedido: new Date(Date.UTC(2026, 1, dia)), total });
  const pedidos = [pedido('1', 'entregado', 1, '10.50'), pedido('2', 'pendiente', 2, '5.25'), pedido('3', 'cancelado', 3, '100.00')];
  const permisos = catalogoPermisos(CODIGOS);
  const rolPermisos = permisos.filter((p) => !quitar.includes(p.codigo)).map((p) => ({ id_rol: '1', id_permiso: p.id_permiso }));
  const auditorias = [];
  const almacen = crearAlmacenClientes({ cuentas, permisos, rolPermisos, auditorias, direcciones: [], pedidos, fallos });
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
    listados: {},
    clientes: almacen.repositorio
  };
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
  return { pedir, sesionAdmin, sesionUsuario, cuentas, auditorias, almacen, registros };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const guardar = (m, token, nota, id = '2') => m.pedir('PUT', `${BASE}/${id}/nota`, { token, cuerpo: { nota } });

test('PUT nota: 401 sin credencial, con token inválido, de Usuario o de cuenta inactiva, sin leer ni escribir', async (t) => {
  const m = await montar(t);
  const admin = await m.sesionAdmin();
  const usuario = await m.sesionUsuario();
  m.auditorias.length = 0;
  for (const token of [undefined, 'a'.repeat(40), usuario]) assert.deepEqual(resumen(await guardar(m, token, 'Nota')), error(401, 'sesion_no_valida'));
  assert.deepEqual(resumen(await m.pedir('PUT', NOTA, { crudo: '{no-json' })), error(401, 'sesion_no_valida'));
  m.cuentas[0].estado = 'inactivo';
  assert.deepEqual(resumen(await guardar(m, admin, 'Nota')), error(401, 'sesion_no_valida'));
  assert.deepEqual([m.almacen.contadores.bloqueos, m.almacen.contadores.escrituras, m.auditorias.length, m.cuentas[1].nota_administrativa], [0, 0, 0, null]);
});

test('PUT nota: 403 sin clientes.nota.modificar, aunque tenga clientes.modificar o clientes.nota.consultar, y un cuerpo inválido sin permiso responde 400', async (t) => {
  const m = await montar(t, { quitar: [PERMISOS_CLIENTES.notaModificar] });
  const token = await m.sesionAdmin();
  assert.deepEqual(resumen(await guardar(m, token, 'Nota')), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await m.pedir('PUT', NOTA, { token, cuerpo: { otra: 'x' } })), error(400, 'entrada_invalida'));
  assert.deepEqual([m.almacen.contadores.bloqueos, m.almacen.contadores.escrituras, m.auditorias.length, m.cuentas[1].nota_administrativa], [0, 0, 0, null]);
});

test('PUT nota guarda la nota recortada, audita solo longitud y cambio, no devuelve el texto y no toca otros campos', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const r = await guardar(m, token, '  Cliente prefiere retiro por la tarde\nLlamar antes  ');
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo], [200, 'no-store', { id_usuario: '2', cambio: true, longitud: 49 }]);
  assert.equal(m.cuentas[1].nota_administrativa, 'Cliente prefiere retiro por la tarde\nLlamar antes');
  assert.deepEqual([m.cuentas[1].nombre_completo, m.cuentas[1].telefono, m.cuentas[1].correo, m.cuentas[1].estado], ['Ana Lopez', '0990000002', 'ana@example.test', 'activo']);
  assert.deepEqual(m.auditorias.map((a) => [a.accion, a.entidad, a.id_usuario, a.id_registro, a.detalle]), [['nota_cliente', 'usuarios', '1', '2', { resultado: 'exito', longitud: 49, cambio: true }]]);
  for (const texto of [JSON.stringify(m.auditorias), JSON.stringify(r.cuerpo), ...m.registros]) assert.equal(/Cliente prefiere|Llamar antes/.test(texto), false);
});

test('PUT nota: la misma nota no cambia datos pero se audita, y la nota vacía borra', async (t) => {
  const m = await montar(t, { nota: 'Nota previa' });
  const token = await m.sesionAdmin();
  const igual = await guardar(m, token, 'Nota previa');
  assert.deepEqual([igual.estado, igual.cuerpo, m.almacen.contadores.escrituras], [200, { id_usuario: '2', cambio: false, longitud: 11 }, 0]);
  assert.deepEqual(m.auditorias.map((a) => a.detalle), [{ resultado: 'exito', longitud: 11, cambio: false }]);
  const borra = await guardar(m, token, '   ');
  assert.deepEqual([borra.estado, borra.cuerpo, m.cuentas[1].nota_administrativa], [200, { id_usuario: '2', cambio: true, longitud: 0 }, null]);
  const vacia = await guardar(m, token, '');
  assert.deepEqual([vacia.estado, vacia.cuerpo, m.almacen.contadores.escrituras, m.auditorias.length], [200, { id_usuario: '2', cambio: false, longitud: 0 }, 1, 3]);
});

test('PUT nota: acepta hasta 1000 caracteres, incluidos los de dos unidades, y rechaza 1001', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  assert.equal(MAXIMO_NOTA, 1000);
  assert.deepEqual([(await guardar(m, token, 'a'.repeat(1000))).cuerpo.longitud, m.cuentas[1].nota_administrativa.length], [1000, 1000]);
  assert.deepEqual([(await guardar(m, token, '😀'.repeat(1000))).cuerpo.longitud, Array.from(m.cuentas[1].nota_administrativa).length], [1000, 1000]);
  assert.deepEqual([(await guardar(m, token, `  ${'b'.repeat(1000)}  `)).cuerpo.longitud, m.cuentas[1].nota_administrativa], [1000, 'b'.repeat(1000)]);
  const antes = m.cuentas[1].nota_administrativa;
  for (const nota of ['a'.repeat(1001), '😀'.repeat(1001)]) assert.deepEqual(resumen(await guardar(m, token, nota)), error(400, 'entrada_invalida'));
  assert.deepEqual([m.cuentas[1].nota_administrativa, m.auditorias.length], [antes, 3]);
});

test('PUT nota: cuerpo cerrado y sin caracteres de control salvo saltos de línea', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const invalidos = [undefined, null, [], 'x', {}, { nota: undefined }, { nota: null }, { nota: 5 }, { nota: ['x'] }, { nota: { a: 1 } }, { nota: 'a\tb' }, { nota: 'a\u0000b' }, { nota: 'a\u001fb' }, { nota: 'a\u007fb' }, { nota: 'a\ud800' }, { nota: 'x', extra: 1 }, { nota: 'x', id_usuario: '3' }, { texto: 'x' }, { telefono: '0991111111' }];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await m.pedir('PUT', NOTA, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await m.pedir('PUT', NOTA, { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await m.pedir('PUT', NOTA, { token, cuerpo: { nota: 'x'.repeat(9000) } })), error(413, 'entrada_invalida'));
  assert.deepEqual([m.almacen.contadores.bloqueos, m.almacen.contadores.escrituras, m.auditorias.length, m.cuentas[1].nota_administrativa], [0, 0, 0, null]);
  assert.equal((await guardar(m, token, 'Línea uno\r\nLínea dos\nLínea tres')).estado, 200);
});

test('PUT nota: un Administrador, un id inexistente o ajeno a Usuarios responde 404 y los identificadores mal formados 400, sin escribir', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  for (const id of ['1', '5', '99']) assert.deepEqual(resumen(await guardar(m, token, 'Nota', id)), error(404, 'no_encontrado'), id);
  for (const id of ['abc', '0', '02', '-1']) assert.deepEqual(resumen(await guardar(m, token, 'Nota', id)), error(400, 'entrada_invalida'), id);
  assert.deepEqual([m.cuentas[3].nota_administrativa, m.auditorias.length, m.almacen.contadores.escrituras], ['Nota de administrador', 0, 0]);
});

test('PUT nota: concurrencia simulada, reintentos 1213 y 1205, agotamiento y rollback total ante fallos de auditoría o escritura', async (t) => {
  const concurrente = await montar(t);
  const tokenC = await concurrente.sesionAdmin();
  const respuestas = await Promise.all(['Primera nota', 'Segunda nota'].map((nota) => guardar(concurrente, tokenC, nota)));
  assert.deepEqual([respuestas.map((r) => r.estado), ['Primera nota', 'Segunda nota'].includes(concurrente.cuentas[1].nota_administrativa), concurrente.auditorias.length], [[200, 200], true, 2]);

  const reintento = await montar(t, { fallos: { interbloqueos: 2 } });
  assert.equal((await guardar(reintento, await reintento.sesionAdmin(), 'Nota')).estado, 200);
  assert.equal(reintento.almacen.contadores.bloqueos, 3);

  const agotado = await montar(t, { fallos: { interbloqueos: 3 } });
  assert.deepEqual(resumen(await guardar(agotado, await agotado.sesionAdmin(), 'Nota')), error(503, 'conflicto_concurrencia'));
  assert.deepEqual([agotado.cuentas[1].nota_administrativa, agotado.auditorias.length], [null, 0]);

  const auditoria = await montar(t, { fallos: { auditar: (datos) => datos.accion === 'nota_cliente' } });
  assert.deepEqual(resumen(await guardar(auditoria, await auditoria.sesionAdmin(), 'Nota')), error(503, 'no_disponible'));
  assert.deepEqual([auditoria.cuentas[1].nota_administrativa, auditoria.auditorias.length], [null, 0]);

  for (const fallo of [{ escritura: true }, { sinFilasAfectadas: true }, { sinColumnaNota: true }]) {
    const montado = await montar(t, { fallos: fallo });
    const resultado = await guardar(montado, await montado.sesionAdmin(), 'Nota');
    assert.deepEqual([resultado.estado, resultado.estado === 409 ? 'conflicto' : resultado.cuerpo.error, montado.cuentas[1].nota_administrativa, montado.auditorias.length], [resultado.estado, resultado.estado === 409 ? 'conflicto' : 'no_disponible', null, 0], JSON.stringify(fallo));
    assert.equal(montado.registros.some((linea) => linea.includes('SELECT') || linea.includes('UPDATE') || linea.includes('nota_administrativa')), false);
  }
});

test('GET detalle: la nota solo se entrega con clientes.nota.consultar y nunca en el listado ni en las rutas de otros permisos', async (t) => {
  const con = await montar(t, { nota: 'Nota interna ficticia' });
  const tokenCon = await con.sesionAdmin();
  const detalle = await con.pedir('GET', `${BASE}/2`, { token: tokenCon });
  assert.deepEqual([detalle.estado, detalle.cuerpo.nota_administrativa, Object.hasOwn(detalle.cuerpo, 'nota_administrativa_disponible')], [200, 'Nota interna ficticia', false]);
  const vacio = await montar(t);
  assert.equal((await vacio.pedir('GET', `${BASE}/2`, { token: await vacio.sesionAdmin() })).cuerpo.nota_administrativa, null);
  assert.equal(JSON.stringify((await con.pedir('GET', BASE, { token: tokenCon })).cuerpo).includes('nota'), false);
  assert.equal(JSON.stringify((await con.pedir('GET', `${BASE}/2/pedidos`, { token: tokenCon })).cuerpo).includes('Nota interna'), false);

  const sin = await montar(t, { nota: 'Nota interna ficticia', quitar: [PERMISOS_CLIENTES.notaConsultar] });
  const tokenSin = await sin.sesionAdmin();
  const oculto = await sin.pedir('GET', `${BASE}/2`, { token: tokenSin });
  assert.deepEqual([oculto.estado, Object.hasOwn(oculto.cuerpo, 'nota_administrativa'), JSON.stringify(oculto.cuerpo).includes('Nota interna')], [200, false, false]);
  assert.equal(sin.almacen.contadores.lecturasNota, 0);
  const solo = await montar(t, { nota: 'Nota interna ficticia', quitar: [PERMISOS_CLIENTES.notaModificar] });
  assert.equal((await solo.pedir('GET', `${BASE}/2`, { token: await solo.sesionAdmin() })).cuerpo.nota_administrativa, 'Nota interna ficticia');
});

test('GET detalle: sin la columna de la nota responde 200 sin la nota y avisa que no está disponible; el resto de rutas no se rompe', async (t) => {
  const m = await montar(t, { fallos: { sinColumnaNota: true } });
  const token = await m.sesionAdmin();
  const detalle = await m.pedir('GET', `${BASE}/2`, { token });
  assert.deepEqual([detalle.estado, Object.hasOwn(detalle.cuerpo, 'nota_administrativa'), detalle.cuerpo.nota_administrativa_disponible, detalle.cuerpo.nombre_completo], [200, false, false, 'Ana Lopez']);
  assert.equal((await m.pedir('GET', BASE, { token })).estado, 200);
  assert.equal((await m.pedir('GET', `${BASE}/2/pedidos`, { token })).estado, 200);
  assert.equal((await m.pedir('PATCH', `${BASE}/2`, { token, cuerpo: { telefono: '0991111111' } })).estado, 200);
  assert.deepEqual(resumen(await guardar(m, token, 'Nota')), error(503, 'no_disponible'));
});

test('privacidad: el detalle sin clientes.datos_contacto no muestra correo ni teléfono ni los copia en la auditoría de la nota, con o sin permisos de nota', async (t) => {
  const m = await montar(t, { nota: 'Nota ficticia', quitar: [PERMISOS_CLIENTES.datosContacto] });
  const token = await m.sesionAdmin();
  const detalle = await m.pedir('GET', `${BASE}/2`, { token });
  assert.deepEqual([detalle.estado, detalle.cuerpo.nota_administrativa, Object.hasOwn(detalle.cuerpo, 'correo'), Object.hasOwn(detalle.cuerpo, 'telefono')], [200, 'Nota ficticia', false, false]);
  for (const prohibido of ['ana@example.test', '0990000002', 'password_hash', '1990-01-01']) assert.equal(JSON.stringify(detalle.cuerpo).includes(prohibido), false, prohibido);
  assert.equal((await guardar(m, token, 'Otra nota')).estado, 200);
  assert.deepEqual(m.auditorias.map((a) => a.accion), ['nota_cliente']);
  for (const prohibido of ['ana@example.test', '0990000002']) assert.equal(JSON.stringify(m.auditorias).includes(prohibido), false, prohibido);
});

test('compras: el detalle y el historial cuentan solo pedidos entregados', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const detalle = (await m.pedir('GET', `${BASE}/2`, { token })).cuerpo;
  assert.deepEqual([detalle.numero_pedidos, detalle.monto_total_pedidos, detalle.pedidos_recientes.map((p) => p.codigo)], [1, '10.50', ['PED-1']]);
  const historial = (await m.pedir('GET', `${BASE}/2/pedidos`, { token })).cuerpo;
  assert.deepEqual([historial.total, historial.pedidos.map((p) => p.estado)], [1, ['entregado']]);
  assert.deepEqual(resumen(await m.pedir('GET', `${BASE}/2/pedidos?estado=cancelado`, { token })), error(400, 'entrada_invalida'));
});

test('repositorio: la nota usa bind y filtra por rol Usuario, ninguna otra consulta selecciona la columna y las entradas se validan', async () => {
  const consultas = [];
  const sequelize = { query: async (sql, opciones) => { consultas.push([sql, opciones]); return sql.startsWith('SELECT COUNT') ? [{ total: 0 }] : []; } };
  const repositorio = crearClientesRepository({ sequelize });
  assert.deepEqual(Object.keys(repositorio).filter((n) => /Nota/.test(n)).sort(), ['actualizarNota', 'leerNota', 'leerNotaBloqueada']);
  await repositorio.listarClientes({ pagina: 1, limite: 5, contacto: true });
  await repositorio.leerCliente('2', { contacto: true });
  await repositorio.listarDirecciones('2');
  await repositorio.listarPedidos({ idUsuario: '2', pagina: 1, limite: 5 });
  await repositorio.leerClienteBloqueado('2', {});
  assert.equal(consultas.some(([sql]) => sql.includes('nota_administrativa')), false);
  assert.equal(consultas.some(([sql]) => sql.includes("p.estado = 'entregado'")), true);
  consultas.length = 0;
  await assert.rejects(repositorio.leerNota('02'), { codigo: 'entrada_invalida' });
  await repositorio.leerNota('2');
  assert.deepEqual([consultas[0][0].includes('u.nota_administrativa'), consultas[0][0].includes('$idUsuario'), consultas[0][0].includes('$rol'), consultas[0][1].bind.rol, consultas[0][0].includes('password_hash'), consultas[0][0].includes('u.correo')], [true, true, true, 'Usuario', false, false]);
  await assert.rejects(repositorio.leerNotaBloqueada('2'), { codigo: 'transaccion_requerida' });
  await repositorio.leerNotaBloqueada('2', {});
  assert.equal(consultas[1][0].includes('FOR UPDATE'), true);
  const t = {};
  const fecha = new Date();
  for (const nota of ['', 5, 'x'.repeat(4001), undefined]) await assert.rejects(repositorio.actualizarNota({ idUsuario: '2', nota, fecha }, t), { codigo: 'entrada_invalida' });
  await assert.rejects(repositorio.actualizarNota({ idUsuario: '2', nota: 'x', fecha: 'ayer' }, t), { codigo: 'entrada_invalida' });
  await assert.rejects(repositorio.actualizarNota({ idUsuario: '2', nota: 'x', fecha }), { codigo: 'transaccion_requerida' });
  await repositorio.actualizarNota({ idUsuario: '2', nota: null, fecha }, t);
  await repositorio.actualizarNota({ idUsuario: '2', nota: 'Texto', fecha }, t);
  const ultima = consultas[consultas.length - 1];
  assert.deepEqual([ultima[0].includes('SET nota_administrativa = $nota'), ultima[0].includes('id_rol = (SELECT id_rol FROM roles WHERE nombre = $rol)'), ultima[1].bind.rol, ultima[1].bind.nota, ultima[0].includes('Texto')], [true, true, 'Usuario', 'Texto', false]);
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo'], [1054, 'consulta_fallida']]) {
    const falla = crearClientesRepository({ sequelize: { query: async () => { throw { original: { errno } }; } } });
    await assert.rejects(falla.leerNota('2'), (e) => e instanceof ErrorClientesRepository && e.codigo === codigo);
  }
});
