import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { definirDireccionModel } from '../src/models/direccionModel.js';
import { ErrorDireccionUsuarioRepository, crearDireccionUsuarioRepository } from '../src/repositories/direccionUsuarioRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { ATRIBUCION_OSM, crearCoberturaValidacionService } from '../src/services/coberturaValidacionService.js';
import { crearCoberturaService } from '../src/services/coberturaService.js';
import { LIMITE_DIRECCIONES, crearDireccionesService } from '../src/services/direccionesService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { leerCoordenada, leerPunto } from '../src/utils/coordenadas.js';
import { crearAlmacenDirecciones } from './dobles/direccionesDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-titular-ficticia';
const BASE = '/api/usuarios/direcciones';
const DENTRO = { latitud: '-0.93440000', longitud: '-80.21280000' };
const CALCETA = { latitud: '-0.84500000', longitud: '-80.16000000' };

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));

const fila = (id, idUsuario, extra = {}) => ({ id_direccion: id, id_usuario: idUsuario, direccion: `Calle ficticia ${id}`, referencia: null, latitud: null, longitud: null, principal: false, ...extra });

async function montar(t, { conServicio = true, conCobertura = false, fallos = {}, entorno = ENTORNO_REVOCACION, direcciones: iniciales, pedidos = [] } = {}) {
  const h = await hashes();
  const cuentas = [
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', telefono: null, correo: 'admin@example.test', password_hash: h.admin },
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Dos', telefono: '0990000002', correo: 'titular@example.test', password_hash: h.usuario },
    { id_usuario: '4', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Cuatro', telefono: '0990000004', correo: 'otro@example.test', password_hash: h.usuario }
  ];
  const direcciones = iniciales ?? [fila('50', '4', { principal: true, direccion: 'Calle ajena secreta' })];
  const auditorias = [];
  const almacen = crearAlmacenDirecciones({ cuentas, direcciones, pedidos, auditorias, fallos });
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
  if (conServicio) repositorios.direcciones = almacen.repositorio;
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno, ...(conCobertura ? { coberturaValidacion: {} } : {}) });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo, token, crudo, origen } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(origen ? { Origin: origen } : {}), ...(cuerpo !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const sesionUsuario = async (correo = 'titular@example.test') => {
    const { cuerpo } = await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo, contrasena: CLAVE_USUARIO } });
    auditorias.length = 0;
    return cuerpo.token;
  };
  const sesionAdmin = async () => (await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: CLAVE_ADMIN } })).cuerpo.token;
  return { pedir, sesionUsuario, sesionAdmin, cuentas, direcciones, auditorias, almacen, registros, fallos };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const propias = (direcciones, id = '2') => direcciones.filter((d) => d.id_usuario === id);
const OPERACIONES = [['GET', BASE], ['POST', BASE, { direccion: 'Calle ficticia' }], ['PATCH', `${BASE}/50`, { direccion: 'Otra calle' }], ['DELETE', `${BASE}/50`]];

test('sin repositorios.direcciones las cuatro rutas no existen y el CORS conserva los métodos anteriores', async (t) => {
  const { pedir, sesionUsuario } = await montar(t, { conServicio: false });
  const token = await sesionUsuario();
  for (const [metodo, ruta, cuerpo] of OPERACIONES) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(404, 'no_encontrado'), `${metodo} ${ruta}`);
  assert.equal((await pedir('OPTIONS', BASE, { origen: 'https://localhost' })).cabeceras.get('access-control-allow-methods'), 'GET,POST,DELETE');
  assert.deepEqual(resumen(await pedir('POST', '/api/cobertura/validacion', { cuerpo: DENTRO })), error(404, 'no_encontrado'));
});

test('con repositorios.direcciones el CORS de Usuario admite PATCH y PUT y la preflight no exige sesión', async (t) => {
  const { pedir } = await montar(t);
  const r = await pedir('OPTIONS', BASE, { origen: 'https://localhost' });
  assert.deepEqual([r.estado, r.cabeceras.get('access-control-allow-origin'), r.cabeceras.get('access-control-allow-methods')], [204, 'https://localhost', 'GET,POST,PUT,PATCH,DELETE']);
});

test('401 sesion_no_valida en las cuatro rutas sin credencial, con token inválido, de Administrador o con cuenta inactiva, también con cuerpo mal formado', async (t) => {
  const { pedir, sesionUsuario, sesionAdmin, cuentas, almacen } = await montar(t);
  const usuario = await sesionUsuario();
  const admin = await sesionAdmin();
  for (const [metodo, ruta, cuerpo] of OPERACIONES) {
    for (const token of [undefined, 'a'.repeat(40), admin]) {
      const r = await pedir(metodo, ruta, { token, cuerpo });
      assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store'], `${metodo} ${ruta}`);
    }
    if (cuerpo !== undefined) assert.deepEqual(resumen(await pedir(metodo, ruta, { crudo: '{no-json' })), error(401, 'sesion_no_valida'));
  }
  cuentas[1].estado = 'inactivo';
  for (const [metodo, ruta, cuerpo] of OPERACIONES) assert.deepEqual(resumen(await pedir(metodo, ruta, { token: usuario, cuerpo })), error(401, 'sesion_no_valida'), `${metodo} ${ruta}`);
  assert.deepEqual([almacen.contadores.bloqueos, almacen.contadores.lecturas], [0, 0]);
});

test('titularidad por token: la lista solo trae las propias y una dirección ajena responde igual que una inexistente, sin cambios', async (t) => {
  const { pedir, sesionUsuario, direcciones, auditorias } = await montar(t);
  const token = await sesionUsuario();
  assert.deepEqual((await pedir('GET', BASE, { token })).cuerpo, { direcciones: [], total: 0 });
  assert.deepEqual(resumen(await pedir('PATCH', `${BASE}/50`, { token, cuerpo: { direccion: 'Intento' } })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await pedir('PATCH', `${BASE}/999`, { token, cuerpo: { direccion: 'Intento' } })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await pedir('DELETE', `${BASE}/50`, { token })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await pedir('DELETE', `${BASE}/999`, { token })), error(404, 'no_encontrado'));
  for (const campo of ['id_usuario', 'id_direccion']) assert.deepEqual(resumen(await pedir('POST', BASE, { token, cuerpo: { direccion: 'Calle', [campo]: '4' } })), error(400, 'entrada_invalida'));
  assert.deepEqual([direcciones.length, direcciones[0].direccion, direcciones[0].principal, auditorias.length], [1, 'Calle ajena secreta', true, 0]);
  const otro = await montar(t);
  const tokenOtro = await otro.sesionUsuario('otro@example.test');
  assert.deepEqual((await otro.pedir('GET', BASE, { token: tokenOtro })).cuerpo.direcciones.map((d) => d.id_direccion), ['50']);
});

test('alta: 201 con la primera como principal, coordenadas en texto de 8 decimales, aceptadas aunque estén fuera de Junín, y auditoría sin coordenadas ni texto', async (t) => {
  const { pedir, sesionUsuario, direcciones, auditorias, registros } = await montar(t);
  const token = await sesionUsuario();
  const primera = await pedir('POST', BASE, { token, cuerpo: { direccion: 'Calle Secreta 123', referencia: 'Casa azul', ...CALCETA } });
  assert.deepEqual([primera.estado, primera.cabeceras.get('cache-control')], [201, 'no-store']);
  assert.deepEqual(primera.cuerpo, { id_direccion: primera.cuerpo.id_direccion, direccion: 'Calle Secreta 123', referencia: 'Casa azul', latitud: '-0.84500000', longitud: '-80.16000000', principal: true });
  const segunda = await pedir('POST', BASE, { token, cuerpo: { direccion: 'Avenida 2', latitud: -0.9344, longitud: -80.2128 } });
  assert.deepEqual([segunda.estado, segunda.cuerpo.latitud, segunda.cuerpo.longitud, segunda.cuerpo.referencia, segunda.cuerpo.principal], [201, '-0.93440000', '-80.21280000', null, false]);
  const sinUbicacion = await pedir('POST', BASE, { token, cuerpo: { direccion: 'Sin mapa', latitud: null, longitud: null } });
  assert.deepEqual([sinUbicacion.estado, sinUbicacion.cuerpo.latitud, sinUbicacion.cuerpo.longitud], [201, null, null]);
  const lista = await pedir('GET', BASE, { token });
  assert.deepEqual([lista.estado, lista.cuerpo.total, lista.cuerpo.direcciones.map((d) => d.principal)], [200, 3, [true, false, false]]);
  assert.deepEqual(propias(direcciones).map((d) => d.id_usuario), ['2', '2', '2']);
  assert.deepEqual(auditorias.map((a) => [a.accion, a.entidad, a.id_usuario, a.id_registro]), [primera, segunda, sinUbicacion].map((r) => ['crear_direccion', 'direcciones', '2', r.cuerpo.id_direccion]));
  assert.deepEqual(auditorias[0].detalle, { resultado: 'exito', con_ubicacion: true });
  for (const secreto of ['Calle Secreta', 'Casa azul', '-0.845', '-80.16', 'Avenida 2']) for (const texto of [JSON.stringify(auditorias), ...registros]) assert.equal(texto.includes(secreto), false, secreto);
});

test('alta con principal:true mueve la marca de principal y solo queda una', async (t) => {
  const { pedir, sesionUsuario, direcciones } = await montar(t);
  const token = await sesionUsuario();
  await pedir('POST', BASE, { token, cuerpo: { direccion: 'Uno' } });
  const dos = await pedir('POST', BASE, { token, cuerpo: { direccion: 'Dos', principal: true } });
  assert.equal(dos.cuerpo.principal, true);
  assert.deepEqual(propias(direcciones).map((d) => [d.direccion, d.principal]), [['Uno', false], ['Dos', true]]);
  const tres = await pedir('POST', BASE, { token, cuerpo: { direccion: 'Tres', principal: false } });
  assert.equal(tres.cuerpo.principal, false);
  assert.equal(propias(direcciones).filter((d) => d.principal).length, 1);
});

test('validaciones del alta: lista cerrada, textos acotados, coordenadas en pareja, finitas, en rango y con hasta 8 decimales; nada se escribe', async (t) => {
  const { pedir, sesionUsuario, direcciones, auditorias, almacen } = await montar(t);
  const token = await sesionUsuario();
  const invalidos = [
    undefined, [], 'texto', {}, { direccion: '' }, { direccion: '   ' }, { direccion: 5 }, { direccion: null }, { direccion: 'a'.repeat(256) }, { direccion: 'a\nb' },
    { direccion: 'Calle', referencia: '' }, { direccion: 'Calle', referencia: 'r'.repeat(256) }, { direccion: 'Calle', referencia: 5 },
    { direccion: 'Calle', alias: 'casa' }, { direccion: 'Calle', etiqueta: 'casa' }, { direccion: 'Calle', principal: 'si' }, { direccion: 'Calle', principal: 1 },
    { direccion: 'Calle', latitud: '-0.93' }, { direccion: 'Calle', longitud: '-80.2' }, { direccion: 'Calle', latitud: null, longitud: '-80.2' },
    { direccion: 'Calle', latitud: 'abc', longitud: '1' }, { direccion: 'Calle', latitud: '91', longitud: '0' }, { direccion: 'Calle', latitud: '-91', longitud: '0' },
    { direccion: 'Calle', latitud: '0', longitud: '181' }, { direccion: 'Calle', latitud: '0', longitud: '-181' }, { direccion: 'Calle', latitud: '0.123456789', longitud: '0' },
    { direccion: 'Calle', latitud: '1e2', longitud: '0' }, { direccion: 'Calle', latitud: ' 1', longitud: '0' }, { direccion: 'Calle', latitud: NaN, longitud: 0 },
    { direccion: 'Calle', latitud: [], longitud: {} }, { direccion: 'Calle', latitud: true, longitud: false }, { direccion: 'Calle', latitud: 1e-7, longitud: 0 }, { direccion: 'Calle', latitud: 0.123456789, longitud: 0 }
  ];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await pedir('POST', BASE, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await pedir('POST', BASE, { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('POST', BASE, { token, cuerpo: { direccion: 'a'.repeat(5000) } })), error(413, 'entrada_invalida'));
  assert.deepEqual([propias(direcciones).length, auditorias.length, almacen.contadores.bloqueos], [0, 0, 0]);
  for (const [latitud, longitud] of [['90', '180'], ['-90', '-180'], ['0', '0'], ['-0.12345678', '-80.12345678'], [-0.5, -80.5]]) assert.equal((await pedir('POST', BASE, { token, cuerpo: { direccion: 'Ext', latitud, longitud } })).estado, 201, `${latitud},${longitud}`);
});

test('PATCH parcial: actualiza solo lo enviado, ignora lo igual sin auditar, borra la ubicación en pareja y mueve la marca de principal', async (t) => {
  const { pedir, sesionUsuario, direcciones, auditorias, registros } = await montar(t, { direcciones: [fila('7', '2', { principal: true, direccion: 'Calle original', referencia: 'Ref original', latitud: '-0.93440000', longitud: '-80.21280000' }), fila('8', '2', { direccion: 'Segunda' })] });
  const token = await sesionUsuario();
  const cambio = await pedir('PATCH', `${BASE}/7`, { token, cuerpo: { direccion: 'Calle nueva secreta' } });
  assert.deepEqual([cambio.estado, cambio.cuerpo.direccion, cambio.cuerpo.referencia, cambio.cuerpo.latitud, cambio.cuerpo.principal], [200, 'Calle nueva secreta', 'Ref original', '-0.93440000', true]);
  assert.deepEqual([auditorias.length, auditorias[0].accion, auditorias[0].entidad, auditorias[0].id_registro, auditorias[0].detalle], [1, 'actualizar_direccion', 'direcciones', '7', { resultado: 'exito', campos: ['direccion'] }]);
  const igual = await pedir('PATCH', `${BASE}/7`, { token, cuerpo: { direccion: 'Calle nueva secreta', latitud: '-0.9344', longitud: -80.2128 } });
  assert.deepEqual([igual.estado, igual.cuerpo.direccion, auditorias.length], [200, 'Calle nueva secreta', 1]);
  const ubicacion = await pedir('PATCH', `${BASE}/7`, { token, cuerpo: { latitud: '-0.84500000', longitud: '-80.16000000', referencia: null } });
  assert.deepEqual([ubicacion.cuerpo.latitud, ubicacion.cuerpo.referencia, auditorias[1].detalle.campos], ['-0.84500000', null, ['referencia', 'ubicacion']]);
  const borrar = await pedir('PATCH', `${BASE}/7`, { token, cuerpo: { latitud: null, longitud: null } });
  assert.deepEqual([borrar.cuerpo.latitud, borrar.cuerpo.longitud, direcciones[0].latitud, direcciones[0].longitud], [null, null, null, null]);
  const principal = await pedir('PATCH', `${BASE}/8`, { token, cuerpo: { principal: true } });
  assert.deepEqual([principal.cuerpo.principal, direcciones.map((d) => d.principal)], [true, [false, true]]);
  for (const secreto of ['Calle nueva secreta', 'Ref original', '-0.845', '-80.16']) for (const texto of [JSON.stringify(auditorias), ...registros]) assert.equal(texto.includes(secreto), false, secreto);
});

test('PATCH inválido: cuerpo vacío, campos ajenos, coordenadas sueltas o fuera de rango, texto no válido o id mal formado dan 400 sin escribir', async (t) => {
  const { pedir, sesionUsuario, direcciones, auditorias } = await montar(t, { direcciones: [fila('7', '2', { principal: true })] });
  const token = await sesionUsuario();
  for (const cuerpo of [{}, [], 'x', { id_usuario: '4' }, { direccion: '' }, { direccion: null }, { direccion: 'x'.repeat(256) }, { referencia: 5 }, { principal: 'si' }, { latitud: '-0.9' }, { longitud: '-80' }, { latitud: null, longitud: '-80' }, { latitud: '95', longitud: '0' }, { latitud: 'a', longitud: 'b' }]) assert.deepEqual(resumen(await pedir('PATCH', `${BASE}/7`, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  for (const id of ['abc', '0', '07', '-1', '1.5']) assert.deepEqual(resumen(await pedir('PATCH', `${BASE}/${id}`, { token, cuerpo: { direccion: 'x' } })), error(400, 'entrada_invalida'), id);
  for (const id of ['abc', '0', '07']) assert.deepEqual(resumen(await pedir('DELETE', `${BASE}/${id}`, { token })), error(400, 'entrada_invalida'), id);
  assert.deepEqual([direcciones[0].direccion, auditorias.length], ['Calle ficticia 7', 0]);
});

test('DELETE: 204 sin cuerpo, audita sin datos, y una dirección usada por pedidos responde 409 direccion_en_uso sin borrar', async (t) => {
  const { pedir, sesionUsuario, direcciones, auditorias } = await montar(t, { direcciones: [fila('7', '2', { principal: true }), fila('8', '2'), fila('9', '2')], pedidos: [{ id_pedido: '1', id_direccion: '8' }] });
  const token = await sesionUsuario();
  const borrada = await pedir('DELETE', `${BASE}/7`, { token });
  assert.deepEqual([borrada.estado, borrada.cuerpo, borrada.cabeceras.get('cache-control')], [204, null, 'no-store']);
  assert.deepEqual([direcciones.map((d) => d.id_direccion), auditorias.map((a) => [a.accion, a.id_registro, a.detalle])], [['8', '9'], [['eliminar_direccion', '7', { resultado: 'exito' }]]]);
  assert.deepEqual(resumen(await pedir('DELETE', `${BASE}/8`, { token })), error(409, 'direccion_en_uso'));
  assert.deepEqual([direcciones.map((d) => d.id_direccion), auditorias.length], [['8', '9'], 1]);
  assert.deepEqual(resumen(await pedir('DELETE', `${BASE}/7`, { token })), error(404, 'no_encontrado'));
});

test('DELETE: si la base rechaza el borrado por la clave foránea (1451) responde 409 direccion_en_uso y revierte', async (t) => {
  const { pedir, sesionUsuario, direcciones, auditorias } = await montar(t, { direcciones: [fila('7', '2')], fallos: { eliminarEnUso: true } });
  const token = await sesionUsuario();
  assert.deepEqual(resumen(await pedir('DELETE', `${BASE}/7`, { token })), error(409, 'direccion_en_uso'));
  assert.deepEqual([direcciones.length, auditorias.length], [1, 0]);
});

test('límite de cinco direcciones por Usuario: la sexta responde 409 limite_direcciones y dos altas concurrentes no superan el tope', async (t) => {
  assert.equal(LIMITE_DIRECCIONES, 5);
  const cuatro = Array.from({ length: 4 }, (_, i) => fila(String(i + 10), '2'));
  const { pedir, sesionUsuario, direcciones } = await montar(t, { direcciones: cuatro });
  const token = await sesionUsuario();
  const carrera = await Promise.all([1, 2].map((n) => pedir('POST', BASE, { token, cuerpo: { direccion: `Concurrente ${n}` } })));
  assert.deepEqual(carrera.map((r) => r.estado).sort(), [201, 409]);
  assert.deepEqual(carrera.filter((r) => r.estado === 409).map((r) => r.cuerpo), [{ error: 'limite_direcciones' }]);
  assert.equal(propias(direcciones).length, 5);
  assert.deepEqual(resumen(await pedir('POST', BASE, { token, cuerpo: { direccion: 'Sexta' } })), error(409, 'limite_direcciones'));
  await pedir('DELETE', `${BASE}/10`, { token });
  assert.equal((await pedir('POST', BASE, { token, cuerpo: { direccion: 'Cabe de nuevo' } })).estado, 201);
});

test('reintentos 1213 y 1205 hasta 3 intentos, 503 conflicto_concurrencia al agotarlos y 503 no_disponible sin detalles ni efectos ante fallos de lectura, escritura o auditoría', async (t) => {
  const reintento = await montar(t, { fallos: { interbloqueos: 2 } });
  const tokenR = await reintento.sesionUsuario();
  assert.equal((await reintento.pedir('POST', BASE, { token: tokenR, cuerpo: { direccion: 'Tras reintentos' } })).estado, 201);
  assert.equal(reintento.almacen.contadores.bloqueos, 3);

  const agotado = await montar(t, { fallos: { interbloqueos: 3 } });
  const tokenA = await agotado.sesionUsuario();
  assert.deepEqual(resumen(await agotado.pedir('POST', BASE, { token: tokenA, cuerpo: { direccion: 'Nunca' } })), error(503, 'conflicto_concurrencia'));
  assert.deepEqual([propias(agotado.direcciones).length, agotado.auditorias.length], [0, 0]);

  const auditoria = await montar(t, { fallos: { auditar: (datos) => datos.accion === 'crear_direccion' } });
  const tokenU = await auditoria.sesionUsuario();
  assert.deepEqual(resumen(await auditoria.pedir('POST', BASE, { token: tokenU, cuerpo: { direccion: 'Sin auditoría' } })), error(503, 'no_disponible'));
  assert.deepEqual([propias(auditoria.direcciones).length, auditoria.auditorias.length], [0, 0]);

  const escritura = await montar(t, { fallos: { escritura: true } });
  const tokenE = await escritura.sesionUsuario();
  assert.deepEqual(resumen(await escritura.pedir('POST', BASE, { token: tokenE, cuerpo: { direccion: 'Falla' } })), error(503, 'no_disponible'));
  assert.equal(propias(escritura.direcciones).length, 0);

  const lectura = await montar(t, { fallos: { lectura: true } });
  const tokenL = await lectura.sesionUsuario();
  for (const [metodo, ruta, cuerpo] of [['GET', BASE], ['POST', BASE, { direccion: 'x' }], ['PATCH', `${BASE}/50`, { direccion: 'x' }], ['DELETE', `${BASE}/50`]]) assert.deepEqual(resumen(await lectura.pedir(metodo, ruta, { token: tokenL, cuerpo })), error(503, 'no_disponible'), `${metodo} ${ruta}`);
  assert.equal(lectura.registros.some((linea) => linea.includes('SELECT') || linea.includes('INSERT')), false);
});

test('E15: dentro y fuera de Junín con atribución, sin sesión, sin caché y sin eco de valores', async (t) => {
  const { pedir } = await montar(t, { conCobertura: true });
  const dentro = await pedir('POST', '/api/cobertura/validacion', { cuerpo: DENTRO });
  assert.deepEqual([dentro.estado, dentro.cuerpo, dentro.cabeceras.get('cache-control')], [200, { dentro: true, atribucion: 'OpenStreetMap contributors' }, 'no-store']);
  assert.deepEqual((await pedir('POST', '/api/cobertura/validacion', { cuerpo: CALCETA })).cuerpo, { dentro: false, atribucion: ATRIBUCION_OSM });
  assert.deepEqual((await pedir('POST', '/api/cobertura/validacion', { cuerpo: { latitud: -0.9344, longitud: -80.2128 } })).cuerpo.dentro, true);
  assert.deepEqual((await pedir('POST', '/api/cobertura/validacion', { cuerpo: { latitud: '-0.87', longitud: '-80.10' } })).cuerpo.dentro, false);
  for (const cuerpo of [undefined, [], 'x', {}, { latitud: '0' }, { longitud: '0' }, { ...DENTRO, extra: 1 }, { latitud: 'secreto-xyz', longitud: '0' }, { latitud: '91', longitud: '0' }, { latitud: '0', longitud: '181' }, { latitud: '0.123456789', longitud: '0' }, { latitud: null, longitud: null }, { latitud: NaN, longitud: 0 }, { latitud: [], longitud: {} }]) {
    const r = await pedir('POST', '/api/cobertura/validacion', { cuerpo });
    assert.deepEqual(resumen(r), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
    assert.equal(JSON.stringify(r.cuerpo).includes('secreto'), false);
  }
  assert.deepEqual(resumen(await pedir('POST', '/api/cobertura/validacion', { crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('POST', '/api/cobertura/validacion', { cuerpo: { ...DENTRO, relleno: 'x'.repeat(3000) } })), error(413, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('GET', '/api/cobertura/validacion')), error(404, 'no_encontrado'));
});

test('E15 falla cerrada: sin polígono (archivo faltante o corrupto) responde 409 cobertura_no_configurada y la coordenada inválida sigue siendo 400', async (t) => {
  for (const ruta of ['no-existe-cobertura.geojson', 'package.json']) {
    const { pedir } = await montar(t, { conCobertura: true, entorno: { ...ENTORNO_REVOCACION, COBERTURA_GEOJSON: ruta } });
    assert.deepEqual(resumen(await pedir('POST', '/api/cobertura/validacion', { cuerpo: DENTRO })), error(409, 'cobertura_no_configurada'), ruta);
    assert.deepEqual(resumen(await pedir('POST', '/api/cobertura/validacion', { cuerpo: { latitud: 'x', longitud: '0' } })), error(400, 'entrada_invalida'));
  }
});

test('E15 declara su CORS para el origen de la app, solo POST, sin credenciales', async (t) => {
  const { pedir } = await montar(t, { conCobertura: true });
  const r = await pedir('OPTIONS', '/api/cobertura/validacion', { origen: 'https://localhost' });
  assert.deepEqual([r.estado, r.cabeceras.get('access-control-allow-origin'), r.cabeceras.get('access-control-allow-methods'), r.cabeceras.get('access-control-allow-credentials')], [204, 'https://localhost', 'POST', null]);
  const ajeno = await pedir('OPTIONS', '/api/cobertura/validacion', { origen: 'https://otro.example.test' });
  assert.equal(ajeno.cabeceras.get('access-control-allow-origin'), null);
});

test('utilidades de coordenadas y servicio E15 aislados', () => {
  assert.equal(leerCoordenada('-0.9', 90), '-0.90000000');
  assert.equal(leerCoordenada(-0.9344, 90), '-0.93440000');
  for (const valor of ['', 'a', '1e2', ' 1', '1.123456789', 91, Infinity, null, undefined, {}, '1,5']) assert.equal(leerCoordenada(valor, 90), null, String(valor));
  assert.deepEqual(leerPunto('1', '2'), { latitud: '1.00000000', longitud: '2.00000000' });
  assert.equal(leerPunto('1', '181'), null);
  assert.throws(() => crearCoberturaValidacionService({}), TypeError);
  const sin = crearCoberturaValidacionService({ cobertura: crearCoberturaService({}) });
  assert.throws(() => sin.validar(DENTRO), { estado: 409, codigo: 'cobertura_no_configurada' });
  assert.throws(() => sin.validar({ latitud: 'x', longitud: 'y' }), { estado: 400, codigo: 'entrada_invalida' });
  assert.throws(() => crearDireccionesService({}), TypeError);
});

test('modelo y repositorio de direcciones: columnas del SQL aprobado, errores clasificados y argumentos validados', async () => {
  let definicion;
  const sequelizeFalso = { define: (nombre, columnas, opciones) => { definicion = { nombre, columnas, opciones }; return {}; } };
  const tipos = { BIGINT: 'BIGINT', STRING: (n) => `VARCHAR(${n})`, DECIMAL: (p, s) => `DECIMAL(${p},${s})`, BOOLEAN: 'BOOLEAN', DATE: 'DATETIME' };
  definirDireccionModel(sequelizeFalso, tipos);
  assert.deepEqual([definicion.opciones.tableName, definicion.opciones.timestamps, Object.keys(definicion.columnas)], ['direcciones', false, ['id_direccion', 'id_usuario', 'direccion', 'referencia', 'latitud', 'longitud', 'principal', 'created_at', 'updated_at']]);
  assert.deepEqual([definicion.columnas.latitud.type, definicion.columnas.longitud.type, definicion.columnas.direccion.type, definicion.columnas.referencia.allowNull, definicion.columnas.direccion.allowNull], ['DECIMAL(10,8)', 'DECIMAL(11,8)', 'VARCHAR(255)', true, false]);

  assert.throws(() => crearDireccionUsuarioRepository({}), TypeError);
  const fallar = (error) => ({ sequelize: { query: async () => { throw error; } }, findAll: async () => { throw error; }, findOne: async () => { throw error; }, create: async () => { throw error; }, update: async () => { throw error; }, destroy: async () => { throw error; }, count: async () => { throw error; } });
  const t = { LOCK: { UPDATE: 'UPDATE' } };
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo'], [1451, 'en_uso'], [1062, 'escritura_fallida']]) {
    const repositorio = crearDireccionUsuarioRepository({ direccionModel: fallar({ original: { errno } }) });
    await assert.rejects(repositorio.eliminar({ idDireccion: '1', idUsuario: '2' }, t), (e) => e instanceof ErrorDireccionUsuarioRepository && e.codigo === codigo && !e.message.includes('errno'));
  }
  const repositorio = crearDireccionUsuarioRepository({ direccionModel: fallar(new Error('SELECT secreto')) });
  await assert.rejects(repositorio.listar('2'), (e) => e.codigo === 'consulta_fallida' && !e.message.includes('secreto'));
  await assert.rejects(repositorio.listar('02'), { codigo: 'entrada_invalida' });
  await assert.rejects(repositorio.leerBloqueada('1', '2'), { codigo: 'transaccion_requerida' });
  await assert.rejects(repositorio.crear({ idUsuario: '2', direccion: 'x', latitud: '1', longitud: null, fecha: new Date() }, t), { codigo: 'entrada_invalida' });
  await assert.rejects(repositorio.actualizar({ idDireccion: '1', idUsuario: '2', valores: { id_usuario: '9' }, fecha: new Date() }, t), { codigo: 'entrada_invalida' });
});
