import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ErrorConfiguracionRepository, crearConfiguracionRepository } from '../src/repositories/configuracionRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { DATOS_REDACTADOS, PERMISOS_CONFIGURACION, crearConfiguracionService } from '../src/services/configuracionService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { estaAbierto, interpretarConfiguracionNegocio } from '../src/utils/horarioNegocio.js';
import { catalogoPermisos } from './dobles/cuentasAdminDobles.js';
import { crearAlmacenConfiguracion } from './dobles/configuracionDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const CODIGOS = [...PERMISOS_CARGA, PERMISOS_CONFIGURACION.consultar, PERMISOS_CONFIGURACION.modificar];
const CUENTA_FICTICIA = 'IBAN-FICTICIO-0123456789';
const RUTAS = [['GET', '/api/admin/configuracion'], ['PATCH', '/api/admin/configuracion', { nombre_comercial: 'Nuevo nombre' }]];

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));

const filaBase = () => ({
  id_configuracion: '1',
  nombre_comercial: 'Licorería Junín Currinchero',
  direccion: 'Calle ficticia 123',
  telefono: '0990000001',
  horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 2, abre: '14:00', cierra: '24:00' }, { dia: 1, abre: '14:00', cierra: '24:00' }] },
  modalidades_json: { retiro: true },
  metodos_pago_json: { efectivo: true, banca_movil: true },
  datos_bancarios_json: { cuenta: CUENTA_FICTICIA },
  stock_minimo_default: 5,
  updated_at: null
});

async function montar(t, { conServicio = true, quitar = [], fallos = {}, filas = [filaBase()] } = {}) {
  const h = await hashes();
  const fecha = new Date('2026-01-01T00:00:00.000Z');
  const base = { telefono: null, fecha_nacimiento: '1990-01-01', created_at: fecha, updated_at: fecha };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin@example.test', password_hash: h.admin },
    { ...base, id_usuario: '2', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Dos', correo: 'titular@example.test', password_hash: h.usuario }
  ];
  const permisos = catalogoPermisos(CODIGOS);
  const rolPermisos = permisos.filter((p) => !quitar.includes(p.codigo)).map((p) => ({ id_rol: '1', id_permiso: p.id_permiso }));
  const auditorias = [];
  const almacen = crearAlmacenConfiguracion({ cuentas, permisos, rolPermisos, auditorias, filas, fallos });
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
  if (conServicio) repositorios.configuracion = almacen.repositorio;
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo, token, crudo, origen } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(origen ? { Origin: origen } : {}), ...(cuerpo !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const sesionAdmin = async () => {
    const { cuerpo } = await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: CLAVE_ADMIN } });
    auditorias.length = 0;
    return cuerpo.token;
  };
  const sesionUsuario = async () => (await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: 'titular@example.test', contrasena: CLAVE_USUARIO } })).cuerpo.token;
  return { pedir, sesionAdmin, sesionUsuario, cuentas, auditorias, almacen, registros, filas, servidor };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const sinDatosBancarios = (...textos) => { for (const texto of textos) assert.equal(String(texto).includes(CUENTA_FICTICIA), false); };

test('sin repositorios.configuracion las tres rutas no existen', async (t) => {
  const { pedir, sesionAdmin } = await montar(t, { conServicio: false });
  const token = await sesionAdmin();
  assert.deepEqual(resumen(await pedir('GET', '/api/negocio')), error(404, 'no_encontrado'));
  for (const [metodo, ruta, cuerpo] of RUTAS) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(404, 'no_encontrado'), `${metodo} ${ruta}`);
});

test('GET /api/negocio es público y mínimo: sin datos bancarios, banca móvil nunca disponible, horarios normalizados y revalidación con no-cache y ETag', async (t) => {
  const { pedir, registros, servidor } = await montar(t);
  const r = await pedir('GET', '/api/negocio');
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cabeceras.get('x-content-type-options')], [200, 'no-cache', 'nosniff']);
  assert.match(r.cabeceras.get('etag'), /^W\/"/);
  const condicional = await fetch(`http://127.0.0.1:${servidor.address().port}/api/negocio`, { headers: { 'If-None-Match': r.cabeceras.get('etag') } });
  assert.equal(condicional.status, 304);
  assert.deepEqual(r.cuerpo, {
    nombre_comercial: 'Licorería Junín Currinchero',
    direccion: 'Calle ficticia 123',
    telefono: '0990000001',
    horarios: { zona: 'America/Guayaquil', dias: [{ dia: 1, abre: '14:00', cierra: '24:00' }, { dia: 2, abre: '14:00', cierra: '24:00' }] },
    modalidades: { retiro: true, domicilio: true },
    metodos_pago: { efectivo: true, banca_movil: false }
  });
  sinDatosBancarios(JSON.stringify(r.cuerpo), ...registros);
  assert.equal(Object.keys(r.cuerpo).some((clave) => /bancari|id_|stock|updated/.test(clave)), false);
});

test('GET /api/negocio: domicilio=false explícito se informa cerrado, 404 sin fila, 503 sin detalles ante fallo o configuración inválida y CORS de solo lectura', async (t) => {
  const cerrado = await montar(t, { filas: [{ ...filaBase(), modalidades_json: '{"retiro":true,"domicilio":false}', metodos_pago_json: { efectivo: false, banca_movil: false } }] });
  assert.deepEqual([(await cerrado.pedir('GET', '/api/negocio')).cuerpo.modalidades, (await cerrado.pedir('GET', '/api/negocio')).cuerpo.metodos_pago], [{ retiro: true, domicilio: false }, { efectivo: false, banca_movil: false }]);
  const sin = await montar(t, { filas: [] });
  const r404 = await sin.pedir('GET', '/api/negocio');
  assert.deepEqual([...resumen(r404), r404.cabeceras.get('cache-control')], [404, { error: 'no_encontrado' }, 'no-store']);
  const falla = await montar(t, { fallos: { lecturaConfiguracion: true } });
  const r503 = await falla.pedir('GET', '/api/negocio');
  assert.deepEqual([...resumen(r503), r503.cabeceras.get('cache-control')], [503, { error: 'no_disponible' }, 'no-store']);
  const invalida = await montar(t, { filas: [{ ...filaBase(), horarios_json: { zona: 'otra', dias: [] } }] });
  assert.deepEqual(resumen(await invalida.pedir('GET', '/api/negocio')), error(503, 'no_disponible'));
  const cors = await cerrado.pedir('OPTIONS', '/api/negocio', { origen: 'https://localhost' });
  assert.deepEqual([cors.estado, cors.cabeceras.get('access-control-allow-origin'), cors.cabeceras.get('access-control-allow-methods')], [204, 'https://localhost', 'GET']);
});

test('401 sesion_no_valida en las rutas administrativas sin credencial, con token inválido, de Usuario o de cuenta inactiva, sin tocar datos', async (t) => {
  const { pedir, sesionAdmin, sesionUsuario, cuentas, almacen } = await montar(t);
  const admin = await sesionAdmin();
  const usuario = await sesionUsuario();
  for (const [metodo, ruta, cuerpo] of RUTAS) {
    for (const token of [undefined, 'a'.repeat(40), usuario]) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(401, 'sesion_no_valida'), `${metodo} ${ruta}`);
    if (cuerpo !== undefined) assert.deepEqual(resumen(await pedir(metodo, ruta, { crudo: '{no-json' })), error(401, 'sesion_no_valida'));
  }
  cuentas[0].estado = 'inactivo';
  for (const [metodo, ruta, cuerpo] of RUTAS) assert.deepEqual(resumen(await pedir(metodo, ruta, { token: admin, cuerpo })), error(401, 'sesion_no_valida'));
  assert.deepEqual([almacen.contadores.lecturas, almacen.contadores.bloqueos, almacen.contadores.escrituras], [0, 0, 0]);
});

test('403 sin_permiso por cada permiso antes de leer o escribir; el cuerpo inválido sin permiso da 400', async (t) => {
  for (const [metodo, ruta, cuerpo] of RUTAS) {
    const permiso = metodo === 'GET' ? PERMISOS_CONFIGURACION.consultar : PERMISOS_CONFIGURACION.modificar;
    const { pedir, sesionAdmin, almacen, auditorias, filas } = await montar(t, { quitar: [permiso] });
    const token = await sesionAdmin();
    assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(403, 'sin_permiso'), `${metodo} ${ruta}`);
    if (cuerpo !== undefined) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo: { datos_bancarios_json: {} } })), error(400, 'entrada_invalida'));
    assert.deepEqual([almacen.contadores.lecturas, almacen.contadores.bloqueos, auditorias.length, filas[0].nombre_comercial], [0, 0, 0, 'Licorería Junín Currinchero']);
  }
  const solo = await montar(t, { quitar: [PERMISOS_CONFIGURACION.modificar] });
  assert.equal((await solo.pedir('GET', '/api/admin/configuracion', { token: await solo.sesionAdmin() })).estado, 200);
});

test('GET administrativo: configuración completa con los datos bancarios redactados y sin su contenido', async (t) => {
  const { pedir, sesionAdmin, registros } = await montar(t, { filas: [{ ...filaBase(), updated_at: new Date('2026-02-01T00:00:00.000Z') }] });
  const token = await sesionAdmin();
  const r = await pedir('GET', '/api/admin/configuracion', { token });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(r.cuerpo, { nombre_comercial: 'Licorería Junín Currinchero', direccion: 'Calle ficticia 123', telefono: '0990000001', horarios: filaBase().horarios_json, modalidades: { retiro: true }, metodos_pago: { efectivo: true, banca_movil: true }, datos_bancarios: DATOS_REDACTADOS, stock_minimo_default: 5, actualizada_en: '2026-02-01T00:00:00.000Z' });
  sinDatosBancarios(JSON.stringify(r.cuerpo), ...registros);
  const vacia = await montar(t, { filas: [{ ...filaBase(), datos_bancarios_json: null }] });
  assert.equal((await vacia.pedir('GET', '/api/admin/configuracion', { token: await vacia.sesionAdmin() })).cuerpo.datos_bancarios, null);
  const sin = await montar(t, { filas: [] });
  assert.deepEqual(resumen(await sin.pedir('GET', '/api/admin/configuracion', { token: await sin.sesionAdmin() })), error(404, 'no_encontrado'));
});

test('PATCH valida con campos cerrados y las mismas reglas del intérprete de pedidos: nada se escribe ni se audita', async (t) => {
  const { pedir, sesionAdmin, filas, auditorias, almacen } = await montar(t);
  const token = await sesionAdmin();
  const dia = { dia: 2, abre: '15:00', cierra: '20:00' };
  const invalidos = [
    undefined, [], 'x', {}, { desconocido: 1 }, { id_configuracion: '2' }, { datos_bancarios: { cuenta: 'x' } }, { datos_bancarios_json: {} }, { horarios_json: {} }, { costo_entrega: '9.00' }, { max_direcciones: 9 },
    { nombre_comercial: '' }, { nombre_comercial: '   ' }, { nombre_comercial: null }, { nombre_comercial: 5 }, { nombre_comercial: 'a'.repeat(151) }, { nombre_comercial: 'a\nb' },
    { direccion: '' }, { direccion: 5 }, { direccion: 'a'.repeat(256) }, { direccion: 'a\tb' },
    { telefono: '' }, { telefono: 'abc' }, { telefono: '123' }, { telefono: '1'.repeat(21) }, { telefono: '+593 99 000 0001 ext' }, { telefono: 990000001 }, { telefono: '1234567890123456' },
    { horarios: null }, { horarios: [] }, { horarios: 'texto' }, { horarios: JSON.stringify({ zona: 'America/Guayaquil', dias: [dia] }) }, { horarios: { zona: 'UTC', dias: [dia] } }, { horarios: { zona: 'America/Guayaquil', dias: [] } },
    { horarios: { zona: 'America/Guayaquil', dias: [{ ...dia, dia: 7 }] } }, { horarios: { zona: 'America/Guayaquil', dias: [{ ...dia, abre: '20:00', cierra: '08:00' }] } }, { horarios: { zona: 'America/Guayaquil', dias: [{ ...dia, cierra: '24:30' }] } },
    { horarios: { zona: 'America/Guayaquil', dias: [dia, dia] } }, { horarios: { zona: 'America/Guayaquil', dias: [dia], extra: true } }, { horarios: { zona: 'America/Guayaquil', dias: [{ ...dia, extra: 1 }] } },
    { modalidades: null }, { modalidades: {} }, { modalidades: { domicilio: true } }, { modalidades: { retiro: 'si' } }, { modalidades: { retiro: true, domicilio: 'si' } }, { modalidades: { retiro: true, domicilio: null } }, { modalidades: { retiro: true, otra: true } }, { modalidades: '{"retiro":true}' },
    { metodos_pago: null }, { metodos_pago: { efectivo: true } }, { metodos_pago: { efectivo: 'si', banca_movil: false } }, { metodos_pago: { efectivo: true, banca_movil: false, otro: true } }, { metodos_pago: '{"efectivo":true,"banca_movil":false}' },
    { stock_minimo_default: -1 }, { stock_minimo_default: 1.5 }, { stock_minimo_default: '5' }, { stock_minimo_default: 2147483648 }, { stock_minimo_default: true }
  ];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/configuracion', { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { nombre_comercial: 'x', direccion: 'y'.repeat(5000) } })), error(413, 'entrada_invalida'));
  assert.deepEqual([almacen.contadores.bloqueos, almacen.contadores.escrituras, auditorias.length, filas[0].nombre_comercial], [0, 0, 0, 'Licorería Junín Currinchero']);
});

test('PATCH rechaza activar la banca móvil con 409 metodo_pago_no_habilitado y permite desactivarla, mientras M5 siga abierto', async (t) => {
  const { pedir, sesionAdmin, filas, auditorias } = await montar(t, { filas: [{ ...filaBase(), metodos_pago_json: { efectivo: true, banca_movil: false } }] });
  const token = await sesionAdmin();
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { metodos_pago: { efectivo: true, banca_movil: true } } })), error(409, 'metodo_pago_no_habilitado'));
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { nombre_comercial: 'Otro', metodos_pago: { efectivo: false, banca_movil: true } } })), error(409, 'metodo_pago_no_habilitado'));
  assert.deepEqual([filas[0].metodos_pago_json, filas[0].nombre_comercial, auditorias.length], [{ efectivo: true, banca_movil: false }, 'Licorería Junín Currinchero', 0]);
  const r = await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { metodos_pago: { efectivo: false, banca_movil: false } } });
  assert.deepEqual([r.estado, r.cuerpo.cambio, r.cuerpo.configuracion.metodos_pago], [200, true, { efectivo: false, banca_movil: false }]);
  const conBanca = await montar(t);
  const retira = await conBanca.pedir('PATCH', '/api/admin/configuracion', { token: await conBanca.sesionAdmin(), cuerpo: { metodos_pago: { efectivo: true, banca_movil: false } } });
  assert.deepEqual([retira.estado, retira.cuerpo.configuracion.metodos_pago], [200, { efectivo: true, banca_movil: false }]);
});

test('PATCH sin fila de configuración responde 404 y no crea ninguna', async (t) => {
  const { pedir, sesionAdmin, filas, auditorias } = await montar(t, { filas: [] });
  assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/configuracion', { token: await sesionAdmin(), cuerpo: { nombre_comercial: 'Nuevo' } })), error(404, 'no_encontrado'));
  assert.deepEqual([filas.length, auditorias.length], [0, 0]);
});

test('PATCH actualiza solo lo cambiado, audita nombres y valores anteriores y nuevos sin datos bancarios, y la fila sigue siendo interpretable por el pedido', async (t) => {
  const { pedir, sesionAdmin, filas, auditorias, registros } = await montar(t);
  const token = await sesionAdmin();
  const horarios = { zona: 'America/Guayaquil', dias: [{ dia: 2, abre: '15:00', cierra: '20:00' }] };
  const r = await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { nombre_comercial: 'Licorería Nueva', direccion: null, telefono: '+593 99 000 0002', horarios, modalidades: { retiro: true, domicilio: true }, metodos_pago: { efectivo: true, banca_movil: false }, stock_minimo_default: null } });
  assert.deepEqual([r.estado, r.cuerpo.cambio, r.cabeceras.get('cache-control')], [200, true, 'no-store']);
  assert.deepEqual([r.cuerpo.configuracion.nombre_comercial, r.cuerpo.configuracion.direccion, r.cuerpo.configuracion.telefono, r.cuerpo.configuracion.horarios, r.cuerpo.configuracion.modalidades, r.cuerpo.configuracion.stock_minimo_default, r.cuerpo.configuracion.datos_bancarios], ['Licorería Nueva', null, '+593 99 000 0002', horarios, { retiro: true, domicilio: true }, null, DATOS_REDACTADOS]);
  assert.deepEqual([filas[0].nombre_comercial, filas[0].direccion, filas[0].horarios_json, filas[0].stock_minimo_default, filas[0].datos_bancarios_json, filas[0].updated_at instanceof Date], ['Licorería Nueva', null, horarios, null, { cuenta: CUENTA_FICTICIA }, true]);
  assert.equal(auditorias.length, 1);
  assert.deepEqual([auditorias[0].accion, auditorias[0].entidad, auditorias[0].id_registro, auditorias[0].id_usuario], ['actualizar_configuracion', 'configuracion_negocio', '1', '1']);
  assert.deepEqual(auditorias[0].detalle.campos, ['nombre_comercial', 'direccion', 'telefono', 'horarios', 'modalidades', 'metodos_pago', 'stock_minimo_default']);
  assert.deepEqual(auditorias[0].detalle.cambios.nombre_comercial, { anterior: 'Licorería Junín Currinchero', nuevo: 'Licorería Nueva' });
  assert.deepEqual(auditorias[0].detalle.cambios.metodos_pago, { anterior: { efectivo: true, banca_movil: true }, nuevo: { efectivo: true, banca_movil: false } });
  assert.deepEqual(auditorias[0].detalle.cambios.stock_minimo_default, { anterior: 5, nuevo: null });
  sinDatosBancarios(JSON.stringify(auditorias), ...registros);
  const negocio = interpretarConfiguracionNegocio(filas[0]);
  assert.notEqual(negocio, null);
  assert.deepEqual([negocio.modalidades, negocio.metodos, estaAbierto(negocio.horario, Date.UTC(2027, 0, 5, 21, 0, 0) / 1000), estaAbierto(negocio.horario, Date.UTC(2027, 0, 6, 18, 0, 0) / 1000)], [{ retiro: true, domicilio: true }, { efectivo: true, banca_movil: false }, true, false]);
  const publica = await pedir('GET', '/api/negocio');
  assert.deepEqual([publica.cuerpo.nombre_comercial, publica.cuerpo.horarios.dias, publica.cuerpo.modalidades], ['Licorería Nueva', [{ dia: 2, abre: '15:00', cierra: '20:00' }], { retiro: true, domicilio: true }]);
});

test('PATCH sin cambios reales (incluido el mismo JSON con otro orden de claves) responde cambio:false sin escribir ni auditar', async (t) => {
  const { pedir, sesionAdmin, auditorias, almacen, filas } = await montar(t);
  const token = await sesionAdmin();
  const r = await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { nombre_comercial: 'Licorería Junín Currinchero', modalidades: { retiro: true }, horarios: { dias: [{ cierra: '24:00', abre: '14:00', dia: 2 }, { cierra: '24:00', abre: '14:00', dia: 1 }], zona: 'America/Guayaquil' } } });
  assert.deepEqual([r.estado, r.cuerpo.cambio, r.cuerpo.configuracion.nombre_comercial], [200, false, 'Licorería Junín Currinchero']);
  assert.deepEqual([almacen.contadores.escrituras, auditorias.length, filas[0].updated_at], [0, 0, null]);
});

test('concurrencia simulada: dos PATCH simultáneos sobre campos distintos se serializan y se conservan ambos', async (t) => {
  const { pedir, sesionAdmin, filas, auditorias } = await montar(t);
  const token = await sesionAdmin();
  const respuestas = await Promise.all([{ nombre_comercial: 'Primero' }, { telefono: '0991111111' }, { stock_minimo_default: 9 }].map((cuerpo) => pedir('PATCH', '/api/admin/configuracion', { token, cuerpo })));
  assert.deepEqual(respuestas.map((r) => r.estado), [200, 200, 200]);
  assert.deepEqual([filas[0].nombre_comercial, filas[0].telefono, filas[0].stock_minimo_default, auditorias.length], ['Primero', '0991111111', 9, 3]);
});

test('reintentos 1213 y 1205 hasta 3 intentos, 503 conflicto_concurrencia al agotarlos y rollback total ante fallo de auditoría o escritura', async (t) => {
  const reintento = await montar(t, { fallos: { interbloqueos: 2 } });
  assert.equal((await reintento.pedir('PATCH', '/api/admin/configuracion', { token: await reintento.sesionAdmin(), cuerpo: { nombre_comercial: 'Tras reintentos' } })).estado, 200);
  assert.equal(reintento.almacen.contadores.bloqueos, 3);

  const agotado = await montar(t, { fallos: { interbloqueos: 3 } });
  assert.deepEqual(resumen(await agotado.pedir('PATCH', '/api/admin/configuracion', { token: await agotado.sesionAdmin(), cuerpo: { nombre_comercial: 'Nunca' } })), error(503, 'conflicto_concurrencia'));
  assert.deepEqual([agotado.filas[0].nombre_comercial, agotado.auditorias.length], ['Licorería Junín Currinchero', 0]);

  const auditoria = await montar(t, { fallos: { auditar: (datos) => datos.accion === 'actualizar_configuracion' } });
  assert.deepEqual(resumen(await auditoria.pedir('PATCH', '/api/admin/configuracion', { token: await auditoria.sesionAdmin(), cuerpo: { nombre_comercial: 'Sin auditoría' } })), error(503, 'no_disponible'));
  assert.deepEqual([auditoria.filas[0].nombre_comercial, auditoria.filas[0].updated_at, auditoria.auditorias.length], ['Licorería Junín Currinchero', null, 0]);

  for (const fallo of [{ escritura: true }, { sinFilasAfectadas: true }, { lecturaConfiguracion: true }]) {
    const montado = await montar(t, { fallos: fallo });
    const token = await montado.sesionAdmin();
    assert.deepEqual(resumen(await montado.pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { nombre_comercial: 'Falla' } })), error(503, 'no_disponible'), JSON.stringify(fallo));
    assert.equal(montado.filas[0].nombre_comercial, 'Licorería Junín Currinchero');
    assert.equal(montado.registros.some((linea) => linea.includes('SELECT') || linea.includes('INSERT') || linea.includes('UPDATE')), false);
  }
  const lectura = await montar(t, { fallos: { lecturaConfiguracion: true } });
  assert.deepEqual(resumen(await lectura.pedir('GET', '/api/admin/configuracion', { token: await lectura.sesionAdmin() })), error(503, 'no_disponible'));
});

test('servicio y repositorio: dependencias incompletas, lectura con lock, columnas editables y errores clasificados', async () => {
  assert.throws(() => crearConfiguracionService({}), TypeError);
  assert.throws(() => crearConfiguracionRepository({}), TypeError);
  const llamadas = [];
  const sequelize = { literal: (texto) => ({ literal: texto }) };
  const modelo = { sequelize, findOne: async (opciones) => { llamadas.push(['findOne', opciones]); return { id_configuracion: 3, nombre_comercial: 'N', direccion: null, telefono: null, horarios_json: null, modalidades_json: null, metodos_pago_json: null, stock_minimo_default: '4', datos_bancarios_configurado: 1, updated_at: null }; }, update: async (valores, opciones) => { llamadas.push(['update', valores, opciones]); return [1]; } };
  const repositorio = crearConfiguracionRepository({ configuracionModel: modelo });
  const t = { LOCK: { UPDATE: 'UPDATE' } };
  const fila = await repositorio.leerConfiguracionBloqueada(t);
  assert.deepEqual([fila.id_configuracion, fila.stock_minimo_default, fila.datos_bancarios_configurado, Object.keys(fila).includes('datos_bancarios_json')], ['3', 4, true, false]);
  assert.deepEqual([llamadas[0][1].lock, llamadas[0][1].order, llamadas[0][1].attributes.includes('datos_bancarios_json')], ['UPDATE', [['id_configuracion', 'ASC']], false]);
  await repositorio.actualizarConfiguracion({ idConfiguracion: '3', valores: { nombre_comercial: 'X' }, fecha: new Date() }, t);
  assert.deepEqual([llamadas[1][2].where, llamadas[1][2].transaction === t], [{ id_configuracion: '3' }, true]);
  await assert.rejects(repositorio.leerConfiguracionBloqueada(), { codigo: 'transaccion_requerida' });
  for (const valores of [{}, { datos_bancarios_json: {} }, { id_configuracion: '9' }]) await assert.rejects(repositorio.actualizarConfiguracion({ idConfiguracion: '3', valores, fecha: new Date() }, t), { codigo: 'entrada_invalida' });
  await assert.rejects(repositorio.actualizarConfiguracion({ idConfiguracion: '03', valores: { nombre_comercial: 'X' }, fecha: new Date() }, t), { codigo: 'entrada_invalida' });
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo'], [1062, 'consulta_fallida']]) {
    const falla = crearConfiguracionRepository({ configuracionModel: { sequelize, findOne: async () => { throw { original: { errno } }; }, update: async () => [1] } });
    await assert.rejects(falla.leerConfiguracion(), (e) => e instanceof ErrorConfiguracionRepository && e.codigo === codigo);
  }
});

function servicioConBanca({ filas, banca }) {
  const almacen = crearAlmacenConfiguracion({ cuentas: [], permisos: [], rolPermisos: [], auditorias: [], filas });
  const servicio = crearConfiguracionService({ repositorio: almacen.repositorio, autorizarPermisos: async () => [], enTransaccion: almacen.enTransaccion, crearAuditoria: almacen.crearAuditoria, ...(banca === undefined ? {} : { bancaMovil: banca }) });
  return { servicio, almacen, filas };
}
const bancaDisponible = ({ almacenOk = true, datos = async () => ({ banco: 'B' }) } = {}) => ({ almacen: { disponible: async () => almacenOk }, datosBancarios: { leer: datos } });
const sinBanca = () => [{ ...filaBase(), metodos_pago_json: { efectivo: true, banca_movil: false } }];

test('habilitación de la banca móvil: PATCH la activa solo con datos bancarios interpretables y almacén disponible; de lo contrario sigue 409 metodo_pago_no_habilitado', async () => {
  const activar = { metodos_pago: { efectivo: true, banca_movil: true } };
  const habilitada = servicioConBanca({ filas: sinBanca(), banca: bancaDisponible() });
  const ok = await habilitada.servicio.actualizar({ id_usuario: '1' }, activar);
  assert.deepEqual([ok.cambio, ok.configuracion.metodos_pago, habilitada.filas[0].metodos_pago_json], [true, { efectivo: true, banca_movil: true }, { efectivo: true, banca_movil: true }]);
  const casos = [
    ['sin composición de banca móvil', undefined],
    ['almacén no disponible', bancaDisponible({ almacenOk: false })],
    ['sin datos bancarios', bancaDisponible({ datos: async () => { throw Object.assign(new Error('x'), { estado: 404, codigo: 'no_encontrado' }); } })],
    ['datos bancarios no interpretables', bancaDisponible({ datos: async () => { throw Object.assign(new Error('x'), { estado: 503, codigo: 'no_disponible' }); } })],
    ['fallo del almacén', { almacen: { disponible: async () => { throw new Error('disco'); } }, datosBancarios: { leer: async () => ({}) } }]
  ];
  for (const [nombre, banca] of casos) {
    const { servicio, filas, almacen } = servicioConBanca({ filas: sinBanca(), banca });
    await assert.rejects(servicio.actualizar({ id_usuario: '1' }, activar), { estado: 409, codigo: 'metodo_pago_no_habilitado' }, nombre);
    assert.deepEqual([filas[0].metodos_pago_json, almacen.contadores.escrituras], [{ efectivo: true, banca_movil: false }, 0], nombre);
  }
  const retira = servicioConBanca({ filas: [filaBase()], banca: bancaDisponible({ almacenOk: false }) });
  assert.equal((await retira.servicio.actualizar({ id_usuario: '1' }, { metodos_pago: { efectivo: true, banca_movil: false } })).configuracion.metodos_pago.banca_movil, false);
});

test('proyección pública: banca_movil es true solo si la bandera está activa y además hay datos bancarios interpretables y almacén disponible; nunca expone datos bancarios', async () => {
  const activa = [{ ...filaBase(), metodos_pago_json: { efectivo: true, banca_movil: true } }];
  assert.equal((await servicioConBanca({ filas: activa, banca: bancaDisponible() }).servicio.leerPublica()).metodos_pago.banca_movil, true);
  assert.equal((await servicioConBanca({ filas: sinBanca(), banca: bancaDisponible() }).servicio.leerPublica()).metodos_pago.banca_movil, false);
  for (const banca of [undefined, bancaDisponible({ almacenOk: false }), bancaDisponible({ datos: async () => { throw new Error('x'); } })]) assert.equal((await servicioConBanca({ filas: activa, banca }).servicio.leerPublica()).metodos_pago.banca_movil, false);
  const publica = await servicioConBanca({ filas: activa, banca: bancaDisponible() }).servicio.leerPublica();
  sinDatosBancarios(JSON.stringify(publica));
  assert.deepEqual(Object.keys(publica.metodos_pago), ['efectivo', 'banca_movil']);
});

test('la dependencia bancaMovil de la configuración se valida: sin almacén o sin lectura de datos lanza TypeError', () => {
  const almacen = crearAlmacenConfiguracion({ cuentas: [], permisos: [], rolPermisos: [], auditorias: [], filas: [] });
  const base = { repositorio: almacen.repositorio, autorizarPermisos: async () => [], enTransaccion: almacen.enTransaccion, crearAuditoria: almacen.crearAuditoria };
  assert.doesNotThrow(() => crearConfiguracionService({ ...base, bancaMovil: bancaDisponible() }));
  for (const bancaMovil of [{}, { almacen: { disponible: async () => true } }, { datosBancarios: { leer: async () => ({}) } }, { almacen: {}, datosBancarios: {} }]) assert.throws(() => crearConfiguracionService({ ...base, bancaMovil }), TypeError);
});

test('PATCH del horario respeta la ventana oficial: solo lunes a sábado de 00:00 a 24:00; el domingo, los días inexistentes y los cierres posteriores a las 24:00 dan 400', async (t) => {
  const { pedir, sesionAdmin, filas, auditorias } = await montar(t);
  const token = await sesionAdmin();
  const zona = 'America/Guayaquil';
  const invalidos = [[{ dia: 0, abre: '14:00', cierra: '24:00' }], [{ dia: 0, abre: '00:00', cierra: '24:00' }], [{ dia: 7, abre: '00:00', cierra: '24:00' }], [{ dia: 2, abre: '00:00', cierra: '24:01' }], [{ dia: 2, abre: '14:00', cierra: '24:01' }], [0, 1, 2, 3, 4, 5, 6].map((dia) => ({ dia, abre: '00:00', cierra: '24:00' }))];
  for (const dias of invalidos) assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { horarios: { zona, dias } } })), error(400, 'entrada_invalida'), JSON.stringify(dias));
  assert.deepEqual([auditorias.length, filas[0].horarios_json.dias.length], [0, 2]);
  const validos = [[{ dia: 1, abre: '00:00', cierra: '24:00' }], [1, 2, 3, 4, 5, 6].map((dia) => ({ dia, abre: '00:00', cierra: '24:00' })), [{ dia: 3, abre: '08:00', cierra: '20:00' }], [{ dia: 1, abre: '14:00', cierra: '24:00' }], [{ dia: 6, abre: '18:30', cierra: '23:00' }]];
  for (const dias of validos) assert.equal((await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { horarios: { zona, dias } } })).estado, 200, JSON.stringify(dias));
  const publica = await pedir('GET', '/api/negocio');
  assert.deepEqual(publica.cuerpo.horarios.dias, [{ dia: 6, abre: '18:30', cierra: '23:00' }]);
});

test('GET /api/negocio responde 503 si la configuración guardada abre el domingo o amplía la ventana de 00:00 a 24:00 (cierre por defecto)', async (t) => {
  for (const dias of [[{ dia: 0, abre: '14:00', cierra: '24:00' }], [{ dia: 0, abre: '00:00', cierra: '24:00' }], [{ dia: 1, abre: '00:00', cierra: '24:01' }]]) {
    const { pedir } = await montar(t, { filas: [{ ...filaBase(), horarios_json: { zona: 'America/Guayaquil', dias } }] });
    assert.deepEqual(resumen(await pedir('GET', '/api/negocio')), error(503, 'no_disponible'));
  }
});
