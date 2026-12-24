import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { crearVerificacionPagosRepository } from '../src/repositories/verificacionPagosRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { crearAlmacenComprobantes } from '../src/services/comprobanteAlmacenService.js';
import { MOTIVO_PAGO_APROBADO, MOTIVO_PAGO_RECHAZADO, PERMISOS_VERIFICACION_PAGOS, crearVerificacionPagosService } from '../src/services/verificacionPagosService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { CLAVE, CLAVE_PEDIDOS, INICIO, crearAlmacen } from './dobles/pedidoDobles.js';
import { NOMBRE_AUSENTE, NOMBRE_PDF, NOMBRE_PNG, crearAlmacenVerificacion, datosIniciales } from './dobles/verificacionPagosDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const BASE = '/api/admin/pagos';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('comprobante-ficticio-png')]);
const PDF = Buffer.from('%PDF-1.4\ncomprobante-ficticio-pdf\n%%EOF');
const CUENTA = { banco: 'Banco Ficticio', titular: 'Titular Ficticio Prueba', tipo_cuenta: 'ahorros', numero_cuenta: '1000000001' };
const TODOS = [...PERMISOS_CARGA, PERMISOS_VERIFICACION_PAGOS.consultar, PERMISOS_VERIFICACION_PAGOS.verificar, PERMISOS_VERIFICACION_PAGOS.datosCliente];
const COMPLETA = Object.freeze({ ingreso_verificado: true, importe_verificado: true, cuenta_destino_verificada: true, sin_duplicidad_verificada: true });

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));

async function montar(t, { permisos = TODOS, fallos = {}, datos, conVerificacion = true, datosBancarios = CUENTA, push, sinArchivos = false, archivos = true } = {}) {
  const h = await hashes();
  const carpeta = await mkdtemp(path.join(tmpdir(), 'verificacion-pagos-'));
  t.after(() => rm(carpeta, { recursive: true, force: true }));
  if (archivos) {
    await writeFile(path.join(carpeta, NOMBRE_PNG), PNG);
    await writeFile(path.join(carpeta, NOMBRE_PDF), PDF);
  }
  const base = { telefono: null, fecha_nacimiento: '1990-01-01', created_at: new Date('2026-01-01T00:00:00.000Z'), updated_at: new Date('2026-01-01T00:00:00.000Z') };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin@example.test', password_hash: h.admin },
    { ...base, id_usuario: '7', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Siete', correo: 'titular7@example.test', password_hash: h.usuario },
    { ...base, id_usuario: '8', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Ocho', correo: 'titular8@example.test', password_hash: h.usuario }
  ];
  const almacen = crearAlmacenVerificacion({ datos: datos ?? datosIniciales(), fallos });
  const registro = crearAlmacen();
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '99' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => permisos },
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    listados: {},
    configuracion: { leerConfiguracion: async () => null, leerConfiguracionBloqueada: async () => { throw new Error('no'); }, actualizarConfiguracion: async () => { throw new Error('no'); }, leerDatosBancarios: async () => (datosBancarios === null ? null : { datos: datosBancarios }) },
    ...(conVerificacion ? { verificacionPagos: almacen.repositorio } : {})
  };
  const configuracion = { clave: CLAVE, kid: 'k1', clavePedidos: CLAVE_PEDIDOS, duracionSegundos: 600, topeSegundos: 1800 };
  const avisos = [];
  const pedidos = { configuracion, repositorio: { ...registro.repositorio, ...almacen.repositorioPedidos }, ahoraSegundos: () => INICIO, esperar: async () => {}, notificarPush: push === undefined ? async (aviso) => { avisos.push(aviso); } : push, ...(sinArchivos ? {} : { comprobantes: crearAlmacenComprobantes({ directorio: carpeta }) }) };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, pedidos, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const base_url = `http://127.0.0.1:${servidor.address().port}`;
  const pedir = async (method, ruta, { cuerpo, token, crudo } = {}) => {
    const r = await fetch(`${base_url}${ruta}`, { method, headers: { ...(cuerpo !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const bytes = Buffer.from(await r.arrayBuffer());
    const texto = bytes.toString('utf8');
    let json = null;
    try { json = texto ? JSON.parse(texto) : null; } catch { json = null; }
    return { estado: r.status, cuerpo: json, bytes, cabeceras: r.headers };
  };
  const iniciar = async (ruta, correo, contrasena) => (await pedir('POST', ruta, { cuerpo: { correo, contrasena } })).cuerpo.token;
  return {
    pedir, almacen, carpeta, avisos, cuentas,
    sesionAdmin: () => iniciar('/api/admin/sesion', 'admin@example.test', CLAVE_ADMIN),
    sesionTitular: (id = '7') => iniciar('/api/usuarios/sesion', `titular${id}@example.test`, CLAVE_USUARIO)
  };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const esperarMicrotareas = () => new Promise((resolver) => { setTimeout(resolver, 10); });

test('sin repositorios.verificacionPagos las cinco rutas administrativas no existen', async (t) => {
  const { pedir, sesionAdmin } = await montar(t, { conVerificacion: false });
  const token = await sesionAdmin();
  for (const [metodo, ruta, cuerpo] of [['GET', `${BASE}/verificacion`], ['GET', `${BASE}/50`], ['GET', `${BASE}/50/comprobante`], ['POST', `${BASE}/50/aprobacion`, COMPLETA], ['POST', `${BASE}/50/rechazo`, { motivo: 'x' }]]) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(404, 'no_encontrado'), `${metodo} ${ruta}`);
});

test('401 sesion_no_valida sin credencial, con token inválido, con token de Usuario o de cuenta inactiva, sin tocar datos; el comprobante del titular solo admite sesión de Usuario', async (t) => {
  const { pedir, sesionAdmin, sesionTitular, cuentas, almacen } = await montar(t);
  const admin = await sesionAdmin();
  const titular = await sesionTitular();
  const antes = almacen.instantanea();
  const rutas = [['GET', `${BASE}/verificacion`], ['GET', `${BASE}/50`], ['GET', `${BASE}/50/comprobante`], ['POST', `${BASE}/50/aprobacion`, COMPLETA], ['POST', `${BASE}/50/rechazo`, { motivo: 'x' }]];
  for (const token of [undefined, 'a'.repeat(40), titular]) for (const [metodo, ruta, cuerpo] of rutas) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(401, 'sesion_no_valida'), `${metodo} ${ruta}`);
  for (const token of [undefined, 'a'.repeat(40), admin]) assert.deepEqual(resumen(await pedir('GET', '/api/pedidos/10/comprobante', { token })), error(401, 'sesion_no_valida'));
  cuentas[0].estado = 'inactivo';
  assert.deepEqual(resumen(await pedir('GET', `${BASE}/verificacion`, { token: admin })), error(401, 'sesion_no_valida'));
  assert.deepEqual([almacen.instantanea(), almacen.contadores.bloqueosPago], [antes, 0]);
});

test('403 sin_permiso: consultar exige pagos.consultar y decidir exige pagos.verificar; el cuerpo inválido da 400 antes que el permiso y nada se bloquea ni se escribe', async (t) => {
  for (const [faltante, rutas] of [[PERMISOS_VERIFICACION_PAGOS.consultar, [['GET', `${BASE}/verificacion`], ['GET', `${BASE}/50`], ['GET', `${BASE}/50/comprobante`]]], [PERMISOS_VERIFICACION_PAGOS.verificar, [['POST', `${BASE}/50/aprobacion`, COMPLETA], ['POST', `${BASE}/50/rechazo`, { motivo: 'x' }]]]]) {
    const { pedir, sesionAdmin, almacen } = await montar(t, { permisos: TODOS.filter((p) => p !== faltante) });
    const token = await sesionAdmin();
    const antes = almacen.instantanea();
    for (const [metodo, ruta, cuerpo] of rutas) assert.deepEqual(resumen(await pedir(metodo, ruta, { token, cuerpo })), error(403, 'sin_permiso'), `${metodo} ${ruta}`);
    assert.deepEqual([almacen.instantanea(), almacen.contadores.bloqueosPago], [antes, 0]);
  }
  const { pedir, sesionAdmin } = await montar(t, { permisos: [...PERMISOS_CARGA] });
  const token = await sesionAdmin();
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/50/rechazo`, { token, cuerpo: { motivo: '' } })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/50/aprobacion`, { token, cuerpo: { otro: true } })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('GET', `${BASE}/abc`, { token })), error(400, 'entrada_invalida'));
});

test('listado: solo pagos de banca móvil en verificación con pedido, orden por antigüedad, datos mínimos y nombre del cliente solo con pagos.datos_cliente', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const r = await pedir('GET', `${BASE}/verificacion`, { token: await sesionAdmin() });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(r.cuerpo.paginacion, { pagina: 1, limite: 20, total: 3 });
  assert.deepEqual(r.cuerpo.datos.map((d) => [d.id_pago, d.codigo, d.referencia, d.monto, d.nombre_cliente]), [['50', 'PED-0010', 'TRX-1', '26.00', 'Titular Siete'], ['51', 'PED-0011', 'TRX-2', '31.50', 'Titular Ocho'], ['53', 'PED-0013', 'TRX-3', '12.00', 'Titular Siete']]);
  assert.deepEqual(Object.keys(r.cuerpo.datos[0]).sort(), ['codigo', 'fecha_pedido', 'fecha_registro_pago', 'id_pago', 'id_pedido', 'monto', 'nombre_cliente', 'referencia']);
  const sinCliente = await montar(t, { permisos: [...PERMISOS_CARGA, PERMISOS_VERIFICACION_PAGOS.consultar] });
  const m = await sinCliente.pedir('GET', `${BASE}/verificacion`, { token: await sinCliente.sesionAdmin() });
  assert.deepEqual([m.estado, m.cuerpo.datos.length, m.cuerpo.datos.some((d) => Object.hasOwn(d, 'nombre_cliente')), JSON.stringify(m.cuerpo).includes('Titular')], [200, 3, false, false]);
  const pagina = await pedir('GET', `${BASE}/verificacion?pagina=2&limite=2`, { token: await sesionAdmin() });
  assert.deepEqual([pagina.cuerpo.datos.map((d) => d.id_pago), pagina.cuerpo.paginacion], [['53'], { pagina: 2, limite: 2, total: 3 }]);
});

test('listado: parámetros de paginación inválidos, repetidos o ajenos dan 400 y un fallo de lectura 503 sin detalles', async (t) => {
  const { pedir, sesionAdmin } = await montar(t, { fallos: { lectura: [null, new Error('SELECT secreto')] } });
  const token = await sesionAdmin();
  for (const consulta of ['pagina=0', 'pagina=x', 'limite=0', 'limite=101', 'limite=1.5', 'pagina=1&pagina=2', 'estado=confirmado', 'pagina=1000000']) assert.deepEqual(resumen(await pedir('GET', `${BASE}/verificacion?${consulta}`, { token })), error(400, 'entrada_invalida'), consulta);
  assert.equal((await pedir('GET', `${BASE}/verificacion`, { token })).estado, 200);
  const caido = await pedir('GET', `${BASE}/verificacion`, { token });
  assert.deepEqual([caido.estado, caido.cuerpo, JSON.stringify(caido.cuerpo).includes('secreto')], [503, { error: 'no_disponible' }, false]);
});

test('detalle: importe, referencia, estado, pedido mínimo, cuenta receptora de la configuración y metadatos del comprobante sin ruta interna; posible_duplicado sin datos del otro pedido', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  const r = await pedir('GET', `${BASE}/50`, { token });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(r.cuerpo, {
    id_pago: '50', metodo: 'banca_movil', estado: 'en_verificacion', monto: '26.00', referencia: 'TRX-1', fecha_pago: null, fecha_registro_pago: '2027-01-15T15:00:00.000Z', posible_duplicado: true,
    pedido: { id_pedido: '10', codigo: 'PED-0010', estado: 'pendiente', modalidad_entrega: 'retiro', total: '26.00', fecha_pedido: '2027-01-15T14:00:00.000Z', nombre_cliente: 'Titular Siete' },
    comprobante: { tipo_archivo: 'image/png', fecha_carga: '2027-01-15T15:00:00.000Z' },
    cuenta_receptora: CUENTA
  });
  const texto = JSON.stringify(r.cuerpo);
  for (const prohibido of [NOMBRE_PNG, 'archivo_url', 'Titular Ocho', 'PED-0014', 'id_verificador', '54']) assert.equal(texto.includes(prohibido), false, prohibido);
  const unico = await pedir('GET', `${BASE}/51`, { token });
  assert.deepEqual([unico.cuerpo.posible_duplicado, unico.cuerpo.comprobante.tipo_archivo], [false, 'application/pdf']);
  const sinCliente = await montar(t, { permisos: [...PERMISOS_CARGA, PERMISOS_VERIFICACION_PAGOS.consultar] });
  const m = await sinCliente.pedir('GET', `${BASE}/50`, { token: await sinCliente.sesionAdmin() });
  assert.equal(Object.hasOwn(m.cuerpo.pedido, 'nombre_cliente'), false);
});

test('detalle: 404 para pagos inexistentes, de efectivo o sin pedido; cuenta receptora null si no hay datos bancarios interpretables; 503 ante fallo de lectura', async (t) => {
  const { pedir, sesionAdmin } = await montar(t, { datosBancarios: { banco: 'solo banco' } });
  const token = await sesionAdmin();
  for (const id of ['999', '52', '55']) assert.deepEqual(resumen(await pedir('GET', `${BASE}/${id}`, { token })), error(404, 'no_encontrado'), id);
  assert.equal((await pedir('GET', `${BASE}/50`, { token })).cuerpo.cuenta_receptora, null);
  const sin = await montar(t, { datosBancarios: null });
  assert.equal((await sin.pedir('GET', `${BASE}/50`, { token: await sin.sesionAdmin() })).cuerpo.cuenta_receptora, null);
  const falla = await montar(t, { fallos: { lectura: [new Error('SELECT secreto')] } });
  assert.deepEqual(resumen(await falla.pedir('GET', `${BASE}/50`, { token: await falla.sesionAdmin() })), error(503, 'no_disponible'));
});

test('comprobante administrativo: archivo original con Content-Type, nosniff, no-store, inline y nombre genérico; 404 si el pago o el archivo no existen', async (t) => {
  const { pedir, sesionAdmin } = await montar(t);
  const token = await sesionAdmin();
  const png = await pedir('GET', `${BASE}/50/comprobante`, { token });
  assert.deepEqual([png.estado, png.cabeceras.get('content-type'), png.cabeceras.get('x-content-type-options'), png.cabeceras.get('cache-control'), png.cabeceras.get('content-disposition')], [200, 'image/png', 'nosniff', 'no-store', 'inline; filename="comprobante.png"']);
  assert.deepEqual(png.bytes, PNG);
  const pdf = await pedir('GET', `${BASE}/51/comprobante`, { token });
  assert.deepEqual([pdf.cabeceras.get('content-type'), pdf.cabeceras.get('content-disposition'), pdf.bytes.equals(PDF)], ['application/pdf', 'inline; filename="comprobante.pdf"', true]);
  for (const id of ['999', '52', '55', '53']) {
    const r = await pedir('GET', `${BASE}/${id}/comprobante`, { token });
    assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [404, { error: 'no_encontrado' }, 'no-store'], id);
    assert.equal(r.cabeceras.get('content-disposition'), null);
  }
  assert.equal(JSON.stringify((await pedir('GET', `${BASE}/53/comprobante`, { token })).cuerpo).includes(NOMBRE_AUSENTE), false);
});

test('comprobante: la fila nunca saca del directorio privado; nombres con recorrido, rutas absolutas, enlaces o contenido de otro tipo no se entregan', async (t) => {
  const datos = datosIniciales();
  const { carpeta, pedir, sesionAdmin, almacen } = await montar(t, { datos });
  const externo = path.join(path.dirname(carpeta), `${'e'.repeat(48)}.png`);
  await writeFile(externo, PNG);
  t.after(() => rm(externo, { force: true }));
  const token = await sesionAdmin();
  const maliciosos = [`..${path.sep}${'e'.repeat(48)}.png`, `../${'e'.repeat(48)}.png`, externo, `${'e'.repeat(48)}.png/..`, `sub/${NOMBRE_PNG}`, `${NOMBRE_PNG}\0`, 'archivo.png', `${NOMBRE_PNG.toUpperCase()}`, `${'b'.repeat(47)}.png`];
  for (const archivo_url of maliciosos) {
    almacen.estado().comprobantes.push({ id_pago: '50', archivo_url, tipo_archivo: 'image/png', fecha_carga: new Date('2027-01-16T00:00:00.000Z') });
    const r = await pedir('GET', `${BASE}/50/comprobante`, { token });
    assert.deepEqual([r.estado, r.bytes.equals(PNG)], [404, false], archivo_url);
  }
  const falso = `${'f'.repeat(48)}.png`;
  await writeFile(path.join(carpeta, falso), 'MZ no es una imagen');
  almacen.estado().comprobantes.push({ id_pago: '50', archivo_url: falso, tipo_archivo: 'image/png', fecha_carga: new Date('2027-01-17T00:00:00.000Z') });
  assert.equal((await pedir('GET', `${BASE}/50/comprobante`, { token })).estado, 404);
  const enlace = `${'a'.repeat(48)}.png`;
  const enlazado = await symlink(externo, path.join(carpeta, enlace)).then(() => true, () => false);
  if (enlazado) {
    almacen.estado().comprobantes.push({ id_pago: '50', archivo_url: enlace, tipo_archivo: 'image/png', fecha_carga: new Date('2027-01-18T00:00:00.000Z') });
    assert.equal((await pedir('GET', `${BASE}/50/comprobante`, { token })).estado, 404);
  }
  const directorio = `${'9'.repeat(48)}.png`;
  await mkdir(path.join(carpeta, directorio));
  almacen.estado().comprobantes.push({ id_pago: '50', archivo_url: directorio, tipo_archivo: 'image/png', fecha_carga: new Date('2027-01-19T00:00:00.000Z') });
  assert.equal((await pedir('GET', `${BASE}/50/comprobante`, { token })).estado, 404);
});

test('comprobante: el tipo se valida contra los bytes (gana la firma) y sin almacén configurado responde 404', async (t) => {
  const datos = datosIniciales();
  datos.comprobantes[0].tipo_archivo = 'application/pdf';
  const { pedir, sesionAdmin } = await montar(t, { datos });
  const r = await pedir('GET', `${BASE}/50/comprobante`, { token: await sesionAdmin() });
  assert.deepEqual([r.cabeceras.get('content-type'), r.cabeceras.get('content-disposition'), r.bytes.equals(PNG)], ['image/png', 'inline; filename="comprobante.png"', true]);
  const sin = await montar(t, { sinArchivos: true });
  assert.deepEqual(resumen(await sin.pedir('GET', `${BASE}/50/comprobante`, { token: await sin.sesionAdmin() })), error(404, 'no_encontrado'));
});

test('aprobación: pago confirmado con fecha_pago e id_verificador, pedido sin cambios, historial con el motivo fijo, auditoría sin referencia ni motivo y aviso al titular', async (t) => {
  const { pedir, sesionAdmin, almacen, avisos } = await montar(t);
  const token = await sesionAdmin();
  const r = await pedir('POST', `${BASE}/50/aprobacion`, { token, cuerpo: COMPLETA });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(r.cuerpo, { pago: { id_pago: '50', metodo: 'banca_movil', estado: 'confirmado', monto: '26.00', pedido: { id_pedido: '10', codigo: 'PED-0010', estado: 'pendiente' } }, idempotente: false });
  const bd = almacen.estado();
  const pago = bd.pagos.find((p) => p.id_pago === '50');
  assert.deepEqual([pago.estado, pago.id_verificador, pago.fecha_pago.toISOString()], ['confirmado', '1', new Date(INICIO * 1000).toISOString()]);
  assert.equal(bd.pedidos.find((p) => p.id_pedido === '10').estado, 'pendiente');
  assert.deepEqual(bd.historial.map((h) => [h.id_pedido, h.estado_anterior, h.estado_nuevo, h.motivo, h.id_usuario]), [['10', 'pendiente', 'pendiente', MOTIVO_PAGO_APROBADO, '1']]);
  assert.equal(bd.auditorias.length, 1);
  assert.deepEqual([bd.auditorias[0].accion, bd.auditorias[0].entidad, bd.auditorias[0].id_registro, bd.auditorias[0].id_usuario], ['aprobar_pago_banca_movil', 'pagos', '50', '1']);
  assert.deepEqual(bd.auditorias[0].detalle, { pago_anterior: 'en_verificacion', pago_nuevo: 'confirmado', id_pedido: '10', verificaciones: { ingreso_verificado: true, importe_verificado: true, cuenta_destino_verificada: true, sin_duplicidad_verificada: true } });
  assert.equal(JSON.stringify(bd.auditorias).includes('TRX-1'), false);
  assert.deepEqual(bd.notificaciones.map((n) => [n.id_usuario, n.tipo, n.titulo, n.mensaje, n.leida]), [['7', 'pago_confirmado', 'Pago confirmado', 'Pago confirmado PED-0010', false]]);
  assert.equal(JSON.stringify(bd.notificaciones).includes('TRX-1'), false);
  await esperarMicrotareas();
  assert.deepEqual(avisos, [{ tipo: 'pago_confirmado', codigo: 'PED-0010', destinatarios: ['7'] }]);
  assert.deepEqual([almacen.contadores.bloqueosPedido, almacen.contadores.bloqueosPago], [1, 1]);
});

test('aprobación incompleta: cualquier verificación ausente o distinta de true da 422 verificacion_incompleta sin escribir; campos ajenos o cuerpo no objeto dan 400', async (t) => {
  const { pedir, sesionAdmin, almacen } = await montar(t);
  const token = await sesionAdmin();
  const antes = almacen.instantanea();
  const casos = [undefined, {}];
  for (const clave of Object.keys(COMPLETA)) {
    const sin = { ...COMPLETA };
    delete sin[clave];
    casos.push(sin);
    for (const valor of [false, 'true', 1, null, [true], {}]) casos.push({ ...COMPLETA, [clave]: valor });
  }
  for (const cuerpo of casos) assert.deepEqual(resumen(await pedir('POST', `${BASE}/50/aprobacion`, { token, cuerpo })), error(422, 'verificacion_incompleta'), JSON.stringify(cuerpo));
  for (const cuerpo of [{ ...COMPLETA, extra: true }, { ...COMPLETA, motivo: 'x' }, [true], 'texto', null]) assert.deepEqual(resumen(await pedir('POST', `${BASE}/50/aprobacion`, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/50/aprobacion`, { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.equal((await pedir('POST', `${BASE}/50/aprobacion`, { token, cuerpo: { ...COMPLETA, relleno: 'x'.repeat(5000) } })).estado, 413);
  assert.deepEqual([almacen.instantanea(), almacen.contadores.bloqueosPago], [antes, 0]);
});

test('rechazo: pago rechazado con id_verificador, sin fecha_pago, el pedido NO se cancela, historial con motivo fijo y aviso sin el texto del motivo', async (t) => {
  const { pedir, sesionAdmin, almacen, avisos } = await montar(t);
  const token = await sesionAdmin();
  const motivo = 'La transferencia no aparece en la cuenta';
  const r = await pedir('POST', `${BASE}/50/rechazo`, { token, cuerpo: { motivo } });
  assert.deepEqual([r.estado, r.cuerpo.idempotente, r.cuerpo.pago.estado, r.cuerpo.pago.pedido.estado], [200, false, 'rechazado', 'pendiente']);
  const bd = almacen.estado();
  const pago = bd.pagos.find((p) => p.id_pago === '50');
  assert.deepEqual([pago.estado, pago.id_verificador, pago.fecha_pago], ['rechazado', '1', null]);
  assert.equal(bd.pedidos.find((p) => p.id_pedido === '10').estado, 'pendiente');
  assert.deepEqual(bd.historial.map((h) => [h.estado_anterior, h.estado_nuevo, h.motivo]), [['pendiente', 'pendiente', MOTIVO_PAGO_RECHAZADO]]);
  assert.deepEqual([bd.auditorias[0].accion, bd.auditorias[0].detalle], ['rechazar_pago_banca_movil', { pago_anterior: 'en_verificacion', pago_nuevo: 'rechazado', id_pedido: '10' }]);
  assert.deepEqual(bd.notificaciones.map((n) => [n.tipo, n.mensaje]), [['pago_rechazado', 'Pago rechazado PED-0010']]);
  assert.equal(JSON.stringify([bd.historial, bd.auditorias, bd.notificaciones, r.cuerpo]).includes('transferencia'), false);
  await esperarMicrotareas();
  assert.deepEqual(avisos, [{ tipo: 'pago_rechazado', codigo: 'PED-0010', destinatarios: ['7'] }]);
});

test('rechazo: el motivo es obligatorio de 1 a 255 caracteres sin controles y el cuerpo es cerrado', async (t) => {
  const { pedir, sesionAdmin, almacen } = await montar(t);
  const token = await sesionAdmin();
  const antes = almacen.instantanea();
  for (const cuerpo of [undefined, {}, { motivo: '' }, { motivo: '   ' }, { motivo: 'a'.repeat(256) }, { motivo: 'a\nb' }, { motivo: 5 }, { motivo: null }, { motivo: ['x'] }, { motivo: 'x', otro: 1 }, { observacion: 'x' }, [], 'x']) assert.deepEqual(resumen(await pedir('POST', `${BASE}/50/rechazo`, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.equal(almacen.instantanea(), antes);
  assert.equal((await pedir('POST', `${BASE}/50/rechazo`, { token, cuerpo: { motivo: 'a'.repeat(255) } })).estado, 200);
});

test('idempotencia: repetir la MISMA decisión responde 200 idempotente sin escrituras ni avisos; la contraria o un estado distinto de en_verificacion da 409 transicion_no_permitida', async (t) => {
  const { pedir, sesionAdmin, almacen, avisos } = await montar(t);
  const token = await sesionAdmin();
  assert.equal((await pedir('POST', `${BASE}/50/aprobacion`, { token, cuerpo: COMPLETA })).cuerpo.idempotente, false);
  const despues = almacen.instantanea();
  const escrituras = almacen.contadores.escrituras;
  const repetida = await pedir('POST', `${BASE}/50/aprobacion`, { token, cuerpo: COMPLETA });
  assert.deepEqual([repetida.estado, repetida.cuerpo.idempotente, repetida.cuerpo.pago.estado, almacen.instantanea(), almacen.contadores.escrituras], [200, true, 'confirmado', despues, escrituras]);
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/50/rechazo`, { token, cuerpo: { motivo: 'cambio de idea' } })), error(409, 'transicion_no_permitida'));
  assert.equal(almacen.estado().pagos.find((p) => p.id_pago === '50').estado, 'confirmado');
  assert.equal((await pedir('POST', `${BASE}/51/rechazo`, { token, cuerpo: { motivo: 'sin ingreso' } })).cuerpo.idempotente, false);
  const rechazado = almacen.instantanea();
  const otra = await pedir('POST', `${BASE}/51/rechazo`, { token, cuerpo: { motivo: 'otro texto distinto' } });
  assert.deepEqual([otra.estado, otra.cuerpo.idempotente, almacen.instantanea()], [200, true, rechazado]);
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/51/aprobacion`, { token, cuerpo: COMPLETA })), error(409, 'transicion_no_permitida'));
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/54/rechazo`, { token, cuerpo: { motivo: 'ya confirmado' } })), error(409, 'transicion_no_permitida'));
  await esperarMicrotareas();
  assert.equal(avisos.length, 2);
});

test('guardas: pago de efectivo 409, pago o pedido inexistente o pago sin pedido 404, aprobar el pago de un pedido cancelado 409; nada cambia', async (t) => {
  const { pedir, sesionAdmin, almacen } = await montar(t);
  const token = await sesionAdmin();
  const antes = almacen.instantanea();
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/52/aprobacion`, { token, cuerpo: COMPLETA })), error(409, 'transicion_no_permitida'));
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/52/rechazo`, { token, cuerpo: { motivo: 'x' } })), error(409, 'transicion_no_permitida'));
  for (const id of ['999', '55']) {
    assert.deepEqual(resumen(await pedir('POST', `${BASE}/${id}/aprobacion`, { token, cuerpo: COMPLETA })), error(404, 'no_encontrado'), id);
    assert.deepEqual(resumen(await pedir('POST', `${BASE}/${id}/rechazo`, { token, cuerpo: { motivo: 'x' } })), error(404, 'no_encontrado'), id);
  }
  assert.deepEqual(resumen(await pedir('POST', `${BASE}/53/aprobacion`, { token, cuerpo: COMPLETA })), error(409, 'transicion_no_permitida'));
  assert.equal(almacen.instantanea(), antes);
  assert.equal((await pedir('POST', `${BASE}/53/rechazo`, { token, cuerpo: { motivo: 'pedido cancelado' } })).estado, 200);
});

test('concurrencia simulada: dos aprobaciones simultáneas dejan una sola escritura y la otra idempotente; aprobar y rechazar a la vez deja una sola decisión y 409 en la otra', async (t) => {
  const { pedir, sesionAdmin, almacen } = await montar(t);
  const token = await sesionAdmin();
  const dos = await Promise.all([1, 2].map(() => pedir('POST', `${BASE}/50/aprobacion`, { token, cuerpo: COMPLETA })));
  assert.deepEqual(dos.map((r) => [r.estado, r.cuerpo.idempotente]).sort(), [[200, false], [200, true]]);
  assert.deepEqual([almacen.estado().historial.length, almacen.estado().auditorias.length, almacen.estado().notificaciones.length], [1, 1, 1]);
  const mixtas = await Promise.all([pedir('POST', `${BASE}/51/aprobacion`, { token, cuerpo: COMPLETA }), pedir('POST', `${BASE}/51/rechazo`, { token, cuerpo: { motivo: 'sin ingreso' } })]);
  assert.deepEqual(mixtas.map((r) => r.estado).sort(), [200, 409]);
  assert.equal(almacen.estado().historial.length, 2);
});

test('estado_cambiado: si el UPDATE condicionado no afecta una fila responde 409 y revierte; los interbloqueos 1213 y 1205 reintentan hasta 3 intentos y luego 503 conflicto_concurrencia con Retry-After', async (t) => {
  const cambiado = await montar(t, { fallos: { filas: [0] } });
  const antes = cambiado.almacen.instantanea();
  assert.deepEqual(resumen(await cambiado.pedir('POST', `${BASE}/50/aprobacion`, { token: await cambiado.sesionAdmin(), cuerpo: COMPLETA })), error(409, 'estado_cambiado'));
  assert.equal(cambiado.almacen.instantanea(), antes);
  const reintento = await montar(t, { fallos: { interbloqueos: [1213, 1205] } });
  const ok = await reintento.pedir('POST', `${BASE}/50/aprobacion`, { token: await reintento.sesionAdmin(), cuerpo: COMPLETA });
  assert.deepEqual([ok.estado, ok.cuerpo.idempotente, reintento.almacen.contadores.transacciones], [200, false, 4]);
  assert.equal(reintento.almacen.estado().historial.length, 1);
  const agotado = await montar(t, { fallos: { interbloqueos: [1213, 1205, 1213] } });
  const r = await agotado.pedir('POST', `${BASE}/50/rechazo`, { token: await agotado.sesionAdmin(), cuerpo: { motivo: 'x' } });
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('retry-after')], [503, { error: 'conflicto_concurrencia' }, '1']);
  assert.equal(agotado.almacen.estado().pagos.find((p) => p.id_pago === '50').estado, 'en_verificacion');
});

test('atomicidad: un fallo del historial, la auditoría o la notificación revierte la decisión completa y responde 503 sin detalles ni aviso', async (t) => {
  for (const operacion of ['historial', 'auditoria', 'notificaciones']) {
    const { pedir, sesionAdmin, almacen, avisos } = await montar(t, { fallos: { [operacion]: [new Error('INSERT secreto')] } });
    const antes = almacen.instantanea();
    const r = await pedir('POST', `${BASE}/50/aprobacion`, { token: await sesionAdmin(), cuerpo: COMPLETA });
    assert.deepEqual([r.estado, r.cuerpo, almacen.instantanea() === antes, avisos.length], [503, { error: 'no_disponible' }, true, 0], operacion);
  }
});

test('un fallo del puerto de aviso no afecta la decisión confirmada', async (t) => {
  const { pedir, sesionAdmin, almacen } = await montar(t, { push: async () => { throw new Error('push caído'); } });
  const r = await pedir('POST', `${BASE}/50/aprobacion`, { token: await sesionAdmin(), cuerpo: COMPLETA });
  assert.deepEqual([r.estado, almacen.estado().pagos.find((p) => p.id_pago === '50').estado], [200, 'confirmado']);
});

test('comprobante del titular: solo el titular del pedido recibe el archivo con cabeceras seguras; los ajenos, los pedidos sin comprobante o inexistentes dan 404 y un id inválido 400', async (t) => {
  const { pedir, sesionTitular } = await montar(t);
  const titular = await sesionTitular('7');
  const r = await pedir('GET', '/api/pedidos/10/comprobante', { token: titular });
  assert.deepEqual([r.estado, r.cabeceras.get('content-type'), r.cabeceras.get('x-content-type-options'), r.cabeceras.get('cache-control'), r.cabeceras.get('content-disposition'), r.bytes.equals(PNG)], [200, 'image/png', 'nosniff', 'no-store', 'inline; filename="comprobante.png"', true]);
  assert.deepEqual(resumen(await pedir('GET', '/api/pedidos/11/comprobante', { token: titular })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await pedir('GET', '/api/pedidos/12/comprobante', { token: titular })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await pedir('GET', '/api/pedidos/999/comprobante', { token: titular })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await pedir('GET', '/api/pedidos/13/comprobante', { token: titular })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await pedir('GET', '/api/pedidos/abc/comprobante', { token: titular })), error(400, 'entrada_invalida'));
  const otro = await sesionTitular('8');
  assert.deepEqual(resumen(await pedir('GET', '/api/pedidos/10/comprobante', { token: otro })), error(404, 'no_encontrado'));
  const pdf = await pedir('GET', '/api/pedidos/11/comprobante', { token: otro });
  assert.deepEqual([pdf.estado, pdf.cabeceras.get('content-type')], [200, 'application/pdf']);
});

test('el servicio exige sus dependencias y el repositorio de verificación usa parámetros enlazados, bloqueo FOR UPDATE y UPDATE condicionado', async () => {
  assert.throws(() => crearVerificacionPagosService({}), TypeError);
  assert.throws(() => crearVerificacionPagosRepository({}), TypeError);
  const almacen = crearAlmacenVerificacion();
  const base = { repositorio: almacen.repositorio, repositorioPedidos: almacen.repositorioPedidos, autorizarPermisos: async () => [], enTransaccion: almacen.enTransaccion, ahoraSegundos: () => INICIO };
  assert.doesNotThrow(() => crearVerificacionPagosService(base));
  for (const cambio of [{ repositorio: {} }, { repositorioPedidos: {} }, { autorizarPermisos: undefined }, { enTransaccion: undefined }, { ahoraSegundos: undefined }, { maximoIntentos: 0 }, { notificarPush: 5 }, { datosBancarios: {} }, { comprobantes: {} }]) assert.throws(() => crearVerificacionPagosService({ ...base, ...cambio }), TypeError, JSON.stringify(Object.keys(cambio)));
  const llamadas = [];
  const sequelize = { query: async (sql, opciones) => { llamadas.push([sql, opciones]); return sql.startsWith('UPDATE') ? 1 : []; } };
  const repo = crearVerificacionPagosRepository({ sequelize });
  const t = { id: 1 };
  const fecha = new Date('2027-01-15T20:00:00.000Z');
  await repo.bloquearPago('50', t);
  assert.match(llamadas[0][0], /FOR UPDATE$/);
  assert.deepEqual([llamadas[0][1].bind, llamadas[0][1].transaction === t], [{ idPago: '50' }, true]);
  assert.equal(await repo.decidirPago({ idPago: '50', hacia: 'confirmado', idVerificador: '1', fecha }, t), 1);
  assert.match(llamadas[1][0], /WHERE id_pago = CAST\(\$idPago AS SIGNED\) AND metodo = 'banca_movil' AND estado = 'en_verificacion'$/);
  assert.match(llamadas[1][0], /fecha_pago = \$fecha/);
  await repo.decidirPago({ idPago: '50', hacia: 'rechazado', idVerificador: '1', fecha }, t);
  assert.equal(llamadas[2][0].includes('fecha_pago'), false);
  for (const [sql, opciones] of llamadas) assert.equal(/'50'|'1'/.test(sql) || sql.includes('2027'), false, `${sql} ${opciones.bind ? '' : ''}`);
  await repo.leerDetalle('50', { conCliente: false });
  assert.equal(llamadas.at(-2)[0].includes('nombre_completo'), false);
  await repo.listarEnVerificacion({ pagina: 2, limite: 5, conCliente: true });
  assert.match(llamadas.at(-2)[0], /LIMIT 5 OFFSET 5$/);
  await assert.rejects(repo.bloquearPago('50'), { codigo: 'transaccion_requerida' });
  await assert.rejects(repo.decidirPago({ idPago: '50', hacia: 'pendiente', idVerificador: '1', fecha }, t), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.decidirPago({ idPago: '05', hacia: 'confirmado', idVerificador: '1', fecha }, t), { codigo: 'entrada_invalida' });
  for (const [pagina, limite] of [[0, 5], [1, 0], [1, 101], [1.5, 5]]) await assert.rejects(repo.listarEnVerificacion({ pagina, limite }), { codigo: 'entrada_invalida' });
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo'], [1062, 'escritura_fallida']]) {
    const roto = crearVerificacionPagosRepository({ sequelize: { query: async () => { throw Object.assign(new Error('UPDATE secreto'), { original: { errno } }); } } });
    await assert.rejects(roto.decidirPago({ idPago: '50', hacia: 'confirmado', idVerificador: '1', fecha }, t), (e) => e.codigo === codigo && !e.message.includes('secreto'));
  }
});

test('almacén: leer solo entrega archivos regulares con nombre del patrón dentro del directorio y nunca más de 5 MB', async (t) => {
  const carpeta = await mkdtemp(path.join(tmpdir(), 'almacen-leer-'));
  t.after(() => rm(carpeta, { recursive: true, force: true }));
  const almacen = crearAlmacenComprobantes({ directorio: carpeta });
  const { referencia } = await almacen.guardar(PNG);
  assert.deepEqual(await almacen.leer(referencia), PNG);
  for (const valor of [undefined, null, 5, '', 'x.png', `../${referencia}`, `${referencia}/`, path.join(carpeta, referencia), referencia.toUpperCase(), `${referencia}\0`, NOMBRE_AUSENTE]) assert.equal(await almacen.leer(valor), null, String(valor));
  const grande = `${'1'.repeat(48)}.png`;
  await writeFile(path.join(carpeta, grande), Buffer.alloc(5 * 1024 * 1024 + 1));
  assert.equal(await almacen.leer(grande), null);
  const vacio = `${'2'.repeat(48)}.png`;
  await writeFile(path.join(carpeta, vacio), '');
  assert.equal(await almacen.leer(vacio), null);
  assert.deepEqual(await readFile(path.join(carpeta, referencia)), PNG);
});
