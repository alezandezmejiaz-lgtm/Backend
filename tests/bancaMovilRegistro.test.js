import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { crearPedidoRepository } from '../src/repositories/pedidoRepository.js';
import { MAXIMO_BYTES_COMPROBANTE, crearAlmacenComprobantes, crearAlmacenDesdeEntorno, detectarTipoComprobante } from '../src/services/comprobanteAlmacenService.js';
import { crearDatosBancariosService } from '../src/services/datosBancariosService.js';
import { crearPedidoService } from '../src/services/pedidoService.js';
import { validarPedido } from '../src/validators/pedidoValidator.js';
import { CLAVE, CLAVE_PEDIDOS, CONFIGURACION, ID_COTIZACION, ID_COTIZACION_2, INICIO, configuracionAbierta, crearAlmacen, emitirCotizacion, errorMysql, errorRepo, sembrarPedido } from './dobles/pedidoDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const CUENTA = { banco: 'Banco Ficticio', titular: 'Titular Ficticio Prueba', tipo_cuenta: 'ahorros', numero_cuenta: '1000000001' };
const SOLICITUD = Object.freeze({ nombre_completo: 'Persona Ficticia', correo: 'ficticia@example.test', telefono: '0990000000', contrasena: 'clave-ficticia', fecha_nacimiento: '1990-01-01', acepta_terminos: true });
const CATALOGO = Object.freeze([{ id_producto: '1', nombre: 'Vino ficticio', precio: '10.50', disponible: true }, { id_producto: '2', nombre: 'Ron ficticio', precio: '5.00', disponible: true }]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('contenido-ficticio-png')]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('contenido-ficticio-jpeg')]);
const PDF = Buffer.from('%PDF-1.4\ncontenido-ficticio-pdf\n%%EOF');
const edadVerificada = async () => ({ resultado: 'verificada', metodo: 'doble_prueba' });
const configBanca = (cambios = {}) => configuracionAbierta({ metodos_pago_json: { efectivo: true, banca_movil: true }, ...cambios });

async function directorioTemporal(t) {
  const directorio = await mkdtemp(path.join(tmpdir(), 'comprobantes-prueba-'));
  t.after(() => rm(directorio, { recursive: true, force: true }));
  return directorio;
}

const archivosDe = async (directorio) => (await readdir(directorio)).sort();
const cuerpoBanca = (token, cambios = {}) => ({ cotizacion: token, total_cotizado: '26.00', metodo_pago: 'banca_movil', referencia: 'TRX-0001', ...cambios });

async function montarServicio(t, { almacen = crearAlmacen({ configuracion: configBanca() }), datosBancarios = { leer: async () => CUENTA }, conBanca = true, directorio, almacenArchivos, maximoIntentos } = {}) {
  const carpeta = directorio ?? await directorioTemporal(t);
  const archivos = almacenArchivos ?? crearAlmacenComprobantes({ directorio: carpeta });
  const servicio = crearPedidoService({ configuracion: CONFIGURACION, repositorio: almacen.repositorio, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => INICIO, verificarEdad: edadVerificada, esperar: async () => {}, aleatorio: () => 0, maximoIntentos, ...(conBanca ? { bancaMovil: { almacen: archivos, datosBancarios } } : {}) });
  const registrar = (cuerpo, archivo, titular = '7') => servicio.registrar(cuerpo, titular, { multipart: true, archivo });
  return { servicio, registrar, almacen, carpeta, archivos };
}

async function rechazo(promesa) {
  try {
    await promesa;
  } catch (error) {
    return error;
  }
  return assert.fail('Se esperaba un rechazo.');
}

const esperar = (error, estado, codigo) => assert.deepEqual([error.estado, error.codigo], [estado, codigo]);

test('banca móvil válida: pedido pendiente, pago en_verificacion con referencia, comprobante vinculado con referencia relativa y archivo privado de nombre aleatorio', async (t) => {
  const { registrar, almacen, carpeta } = await montarServicio(t);
  const resultado = await registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG });
  assert.deepEqual([resultado.idempotente, resultado.pedido.estado, resultado.pedido.pago], [false, 'pendiente', { metodo: 'banca_movil', estado: 'en_verificacion', monto: '26.00' }]);
  const { pedidos, pagos, comprobantes, auditorias, historial } = almacen.confirmado;
  assert.deepEqual([pedidos.length, pagos.length, comprobantes.length, historial.length], [1, 1, 1, 1]);
  assert.deepEqual([pagos[0].metodo, pagos[0].estado, pagos[0].monto, pagos[0].referencia, pagos[0].id_pedido], ['banca_movil', 'en_verificacion', '26.00', 'TRX-0001', pedidos[0].id_pedido]);
  assert.equal(comprobantes[0].id_pago, pagos[0].id_pago);
  assert.match(comprobantes[0].archivo_url, /^[a-f0-9]{48}\.png$/);
  assert.equal(comprobantes[0].tipo_archivo, 'image/png');
  assert.deepEqual(await archivosDe(carpeta), [comprobantes[0].archivo_url]);
  assert.deepEqual(await readFile(path.join(carpeta, comprobantes[0].archivo_url)), PNG);
  const registro = auditorias.find((fila) => fila.accion === 'registrar_pedido');
  assert.deepEqual([registro.detalle.metodo_pago, registro.detalle.comprobante_adjunto, registro.detalle.tipo_comprobante], ['banca_movil', true, 'image/png']);
  assert.equal(JSON.stringify([resultado, auditorias]).includes('TRX-0001'), false);
  assert.equal(JSON.stringify(resultado).includes(comprobantes[0].archivo_url), false);
  assert.deepEqual([...new Set(almacen.escriturasPorTransaccion.map((fila) => fila.transaccion))], [1]);
  assert.deepEqual(almacen.escriturasPorTransaccion.map((fila) => fila.operacion).filter((nombre) => ['crearPagoBancaMovil', 'crearComprobante'].includes(nombre)), ['crearPagoBancaMovil', 'crearComprobante']);
});

test('JPEG, PNG y PDF se aceptan por la firma de bytes; el Content-Type y el nombre declarados no deciden y el nombre guardado nunca es el original', async (t) => {
  const casos = [[JPEG, 'image/jpeg', 'jpg', ID_COTIZACION], [PNG, 'image/png', 'png', ID_COTIZACION_2], [PDF, 'application/pdf', 'pdf', 'CCCCCCCCCCCCCCCCCCCCCC']];
  for (const [buffer, tipo, extension, id] of casos) {
    const { registrar, almacen, carpeta } = await montarServicio(t);
    await registrar(cuerpoBanca(emitirCotizacion({ id_cotizacion: id }).token), { buffer, originalname: '../../etc/pasarela.exe', mimetype: 'text/plain', size: 99999999 });
    assert.deepEqual([almacen.confirmado.comprobantes[0].tipo_archivo, (await archivosDe(carpeta))[0].endsWith(`.${extension}`)], [tipo, true]);
    assert.equal((await archivosDe(carpeta)).length, 1);
    assert.equal(JSON.stringify(almacen.confirmado).includes('pasarela'), false);
  }
});

test('el archivo se rechaza antes de escribir: ausente 422 comprobante_requerido, firma no válida 415 tipo_archivo_no_permitido, exceso de tamaño 413; sin archivos ni filas', async (t) => {
  const { registrar, almacen, carpeta } = await montarServicio(t);
  const cuerpo = cuerpoBanca(emitirCotizacion().token);
  esperar(await rechazo(registrar(cuerpo, undefined)), 422, 'comprobante_requerido');
  esperar(await rechazo(registrar(cuerpo, null)), 422, 'comprobante_requerido');
  for (const buffer of [Buffer.from('MZ ejecutable disfrazado de imagen'), Buffer.from('<?php echo 1; ?>'), Buffer.from('GIF89a....'), Buffer.alloc(0), Buffer.from([0xff, 0xd8]), Buffer.from('%PDF'), Buffer.concat([Buffer.from('xx'), PNG])]) esperar(await rechazo(registrar(cuerpo, { buffer, mimetype: 'image/png', originalname: 'foto.png' })), 415, 'tipo_archivo_no_permitido');
  esperar(await rechazo(registrar(cuerpo, { buffer: Buffer.concat([PNG, Buffer.alloc(MAXIMO_BYTES_COMPROBANTE)]) })), 413, 'archivo_demasiado_grande');
  esperar(await rechazo(registrar(cuerpo, { buffer: 'texto' })), 400, 'entrada_invalida');
  assert.deepEqual([await archivosDe(carpeta), almacen.confirmado.pedidos.length, almacen.eventos.includes('begin')], [[], 0, false]);
});

test('un archivo de exactamente 5 MB válido se acepta', async (t) => {
  const { registrar, carpeta } = await montarServicio(t);
  const buffer = Buffer.concat([PDF, Buffer.alloc(MAXIMO_BYTES_COMPROBANTE - PDF.length)]);
  assert.equal(buffer.length, MAXIMO_BYTES_COMPROBANTE);
  assert.equal((await registrar(cuerpoBanca(emitirCotizacion().token), { buffer })).idempotente, false);
  assert.equal((await archivosDe(carpeta)).length, 1);
});

test('banca móvil no habilitada: sin dependencia, sin bandera en la configuración, sin datos bancarios interpretables o sin directorio responde 422 metodo_pago_no_habilitado sin escribir', async (t) => {
  const cuerpo = cuerpoBanca(emitirCotizacion().token);
  const casos = [
    ['sin composición de banca móvil', { conBanca: false }],
    ['bandera desactivada', { almacen: crearAlmacen({ configuracion: configuracionAbierta() }) }],
    ['sin fila de datos bancarios', { datosBancarios: { leer: async () => { throw Object.assign(new Error('x'), { estado: 404, codigo: 'no_encontrado' }); } } }],
    ['datos bancarios no interpretables', { datosBancarios: { leer: async () => { throw Object.assign(new Error('x'), { estado: 503, codigo: 'no_disponible' }); } } }],
    ['directorio inexistente', { almacenArchivos: crearAlmacenComprobantes({ directorio: path.join(tmpdir(), 'directorio-que-no-existe-0001') }) }]
  ];
  for (const [nombre, opciones] of casos) {
    const { registrar, almacen, carpeta } = await montarServicio(t, opciones);
    esperar(await rechazo(registrar(cuerpo, { buffer: PNG })), 422, 'metodo_pago_no_habilitado');
    assert.deepEqual([almacen.confirmado.pedidos.length, await archivosDe(carpeta)], [0, []], nombre);
  }
  const real = crearDatosBancariosService({ repositorio: { leerDatosBancarios: async () => ({ datos: { banco: 'B' } }) } });
  const { registrar } = await montarServicio(t, { datosBancarios: real });
  esperar(await rechazo(registrar(cuerpo, { buffer: PNG })), 422, 'metodo_pago_no_habilitado');
});

test('con la configuración sin la bandera y el JSON de efectivo el registro de efectivo no cambia; banca por JSON sin archivo sigue 422 metodo_pago_no_habilitado cuando no está habilitada', async (t) => {
  const { servicio, almacen } = await montarServicio(t, { almacen: crearAlmacen({ configuracion: configuracionAbierta() }) });
  const efectivo = await servicio.registrar({ cotizacion: emitirCotizacion().token, total_cotizado: '26.00', metodo_pago: 'efectivo' }, '7');
  assert.deepEqual([efectivo.pedido.pago, almacen.confirmado.pagos[0].referencia, almacen.confirmado.comprobantes.length], [{ metodo: 'efectivo', estado: 'pendiente', monto: '26.00' }, undefined, 0]);
  const json = await rechazo(servicio.registrar({ cotizacion: emitirCotizacion({ id_cotizacion: ID_COTIZACION_2 }).token, total_cotizado: '26.00', metodo_pago: 'banca_movil' }, '7'));
  esperar(json, 422, 'metodo_pago_no_habilitado');
});

test('con banca habilitada, el JSON sin archivo responde 422 comprobante_requerido; la referencia por JSON o con efectivo y el archivo con efectivo son 400', async (t) => {
  const { servicio, registrar, carpeta } = await montarServicio(t);
  const token = emitirCotizacion().token;
  esperar(await rechazo(servicio.registrar({ cotizacion: token, total_cotizado: '26.00', metodo_pago: 'banca_movil' }, '7')), 422, 'comprobante_requerido');
  esperar(await rechazo(servicio.registrar({ cotizacion: token, total_cotizado: '26.00', metodo_pago: 'banca_movil', referencia: 'TRX-1' }, '7')), 400, 'entrada_invalida');
  esperar(await rechazo(registrar({ cotizacion: token, total_cotizado: '26.00', metodo_pago: 'efectivo', referencia: 'TRX-1' }, undefined)), 400, 'entrada_invalida');
  esperar(await rechazo(registrar({ cotizacion: token, total_cotizado: '26.00', metodo_pago: 'efectivo' }, { buffer: PNG })), 400, 'entrada_invalida');
  assert.deepEqual(await archivosDe(carpeta), []);
  const efectivo = await registrar({ cotizacion: token, total_cotizado: '26.00', metodo_pago: 'efectivo' }, undefined);
  assert.equal(efectivo.pedido.pago.metodo, 'efectivo');
});

test('validación de la referencia multipart: de 1 a 100 caracteres sin controles, obligatoria con banca móvil y prohibida con efectivo; el JSON no la admite', () => {
  const base = { cotizacion: 'x', total_cotizado: '26.00', metodo_pago: 'banca_movil' };
  const nulo = (campos) => Object.assign(Object.create(null), campos);
  assert.equal(validarPedido({ ...base, referencia: '  TRX-9  ' }, { multipart: true }).referencia, 'TRX-9');
  assert.equal(validarPedido(nulo({ ...base, referencia: 'a'.repeat(100) }), { multipart: true }).referencia.length, 100);
  for (const referencia of [undefined, '', '   ', 'a'.repeat(101), 'a\nb', 'a\u0000b', 5, ['x'], { a: 1 }, '\ud800']) assert.equal(validarPedido(referencia === undefined ? base : { ...base, referencia }, { multipart: true }), null, String(referencia));
  assert.equal(validarPedido({ ...base, metodo_pago: 'efectivo', referencia: 'x' }, { multipart: true }), null);
  assert.equal(validarPedido({ ...base, referencia: 'TRX' }), null);
  assert.equal(validarPedido({ ...base, metodo_pago: 'efectivo' }, { multipart: true }).referencia, undefined);
  assert.equal(validarPedido({ ...base, referencia: 'TRX', id_usuario: '1' }, { multipart: true }), null);
  assert.equal(validarPedido({ ...base, 'a[b]': 'x', referencia: 'TRX' }, { multipart: true }), null);
});

test('idempotencia por cotización: el reenvío responde 200 con el pedido original, no escribe otro archivo ni otro comprobante y no compara la referencia', async (t) => {
  const { registrar, almacen, carpeta } = await montarServicio(t);
  const cuerpo = cuerpoBanca(emitirCotizacion().token);
  const primero = await registrar(cuerpo, { buffer: PNG });
  const archivosAntes = await archivosDe(carpeta);
  const segundo = await registrar({ ...cuerpo, referencia: 'OTRA-REF' }, { buffer: JPEG });
  assert.deepEqual([segundo.idempotente, segundo.pedido.id_pedido, segundo.pedido.pago.estado], [true, primero.pedido.id_pedido, 'en_verificacion']);
  assert.deepEqual([await archivosDe(carpeta), almacen.confirmado.pedidos.length, almacen.confirmado.comprobantes.length, almacen.confirmado.pagos[0].referencia], [archivosAntes, 1, 1, 'TRX-0001']);
  const efectivo = await rechazo(registrar({ cotizacion: cuerpo.cotizacion, total_cotizado: '26.00', metodo_pago: 'efectivo' }, undefined));
  esperar(efectivo, 409, 'conflicto_idempotencia');
  assert.deepEqual(await archivosDe(carpeta), archivosAntes);
});

test('si la transacción falla antes del commit el archivo preparado se elimina y no queda ninguna fila: escritura, comprobante, auditoría, producto no disponible y concurrencia agotada', async (t) => {
  const casos = [
    ['pago', { crearPagoBancaMovil: [errorRepo('escritura_fallida')] }, 503, 'no_disponible'],
    ['comprobante', { crearComprobante: [errorRepo('escritura_fallida')] }, 503, 'no_disponible'],
    ['auditoría', { crearAuditoria: [errorRepo('escritura_fallida')] }, 503, 'no_disponible'],
    ['concurrencia', { crearPedido: [errorRepo('interbloqueo'), errorRepo('interbloqueo'), errorRepo('espera_bloqueo')] }, 503, 'conflicto_concurrencia'],
    ['cierre', {}, 503, 'no_disponible', [errorMysql(9999)]]
  ];
  for (const [nombre, fallos, estado, codigo, fallosCierre] of casos) {
    const { registrar, almacen, carpeta } = await montarServicio(t, { almacen: crearAlmacen({ configuracion: configBanca(), fallos, ...(fallosCierre ? { fallosCierre } : {}) }) });
    esperar(await rechazo(registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG })), estado, codigo);
    assert.deepEqual([await archivosDe(carpeta), Object.values(almacen.confirmado).map((filas) => filas.length)], [[], [0, 0, 0, 0, 0, 0, 0]], nombre);
  }
  const inactivo = await montarServicio(t, { almacen: crearAlmacen({ configuracion: configBanca(), productos: new Map([['1', true], ['2', false]]) }) });
  esperar(await rechazo(inactivo.registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG })), 409, 'producto_no_disponible');
  assert.deepEqual(await archivosDe(inactivo.carpeta), []);
});

test('un interbloqueo reintenta la transacción completa reutilizando el mismo archivo: un solo archivo y un solo comprobante', async (t) => {
  const { registrar, almacen, carpeta } = await montarServicio(t, { almacen: crearAlmacen({ configuracion: configBanca(), fallos: { crearComprobante: [errorRepo('interbloqueo'), null] } }) });
  const resultado = await registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PDF });
  assert.equal(resultado.idempotente, false);
  assert.deepEqual([(await archivosDe(carpeta)).length, almacen.confirmado.comprobantes.length, almacen.eventos.filter((e) => e === 'begin').length], [1, 1, 2]);
  assert.equal((await archivosDe(carpeta))[0], almacen.confirmado.comprobantes[0].archivo_url);
});

test('resultado incierto: si el pedido ya existe o no se puede comprobar, el archivo se conserva; si no existe, se elimina', async (t) => {
  const codigo = (await import('../src/utils/codigoPedido.js')).derivarCodigoPedido({ clave: CLAVE_PEDIDOS, idUsuario: '7', idCotizacion: ID_COTIZACION });
  const almacenA = crearAlmacen({ configuracion: configBanca(), fallosCierre: [errorMysql(9999)] });
  almacenA.repositorio.crearComprobante = ((original) => async (datos, t2) => { await original(datos, t2); sembrarPedido(almacenA, { codigo, metodo: 'banca_movil' }); })(almacenA.repositorio.crearComprobante);
  const conPedido = await montarServicio(t, { almacen: almacenA });
  esperar(await rechazo(conPedido.registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG })), 503, 'no_disponible');
  assert.equal((await archivosDe(conPedido.carpeta)).length, 1);
  const sinLectura = await montarServicio(t, { almacen: crearAlmacen({ configuracion: configBanca(), fallosCierre: [errorMysql(9999)], fallos: { buscarPorCodigo: [null, errorRepo('lectura_fallida')] } }) });
  esperar(await rechazo(sinLectura.registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG })), 503, 'no_disponible');
  assert.equal((await archivosDe(sinLectura.carpeta)).length, 1);
  assert.equal(sinLectura.almacen.confirmado.comprobantes.length, 0);
});

test('carrera por la misma cotización: quien pierde elimina su archivo y responde el pedido ganador como idempotente', async (t) => {
  const codigo = (await import('../src/utils/codigoPedido.js')).derivarCodigoPedido({ clave: CLAVE_PEDIDOS, idUsuario: '7', idCotizacion: ID_COTIZACION });
  const almacen = crearAlmacen({ configuracion: configBanca() });
  let sembrado = false;
  const original = almacen.repositorio.bloquearProductoActivo;
  almacen.repositorio.bloquearProductoActivo = async (id, t2) => { if (!sembrado) { sembrado = true; sembrarPedido(almacen, { codigo, metodo: 'banca_movil' }); } return original(id, t2); };
  const { registrar, carpeta } = await montarServicio(t, { almacen });
  const resultado = await registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG });
  assert.deepEqual([resultado.idempotente, almacen.confirmado.comprobantes.length, await archivosDe(carpeta)], [true, 0, []]);
});

test('la limpieza solo toca el archivo recién preparado: los comprobantes ya guardados y cualquier otro archivo del directorio permanecen', async (t) => {
  const carpeta = await directorioTemporal(t);
  const aprobado = `${'a'.repeat(48)}.pdf`;
  await writeFile(path.join(carpeta, aprobado), PDF);
  await writeFile(path.join(carpeta, 'notas.txt'), 'ajeno');
  const { registrar } = await montarServicio(t, { directorio: carpeta, almacen: crearAlmacen({ configuracion: configBanca(), fallos: { crearComprobante: [errorRepo('escritura_fallida')] } }) });
  esperar(await rechazo(registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG })), 503, 'no_disponible');
  assert.deepEqual(await archivosDe(carpeta), [aprobado, 'notas.txt']);
  const almacenArchivos = crearAlmacenComprobantes({ directorio: carpeta });
  for (const nombre of ['notas.txt', '../notas.txt', `..\\${aprobado}`, 'a'.repeat(48), `${'A'.repeat(48)}.pdf`, undefined, 5]) assert.equal(await almacenArchivos.descartarPreparado(nombre), false);
  assert.deepEqual(await archivosDe(carpeta), [aprobado, 'notas.txt']);
});

test('un fallo al escribir el archivo responde 503 sin tocar la base de datos', async (t) => {
  const falso = { disponible: async () => true, guardar: async () => { throw new Error('disco lleno'); }, descartarPreparado: async () => false };
  const { registrar, almacen } = await montarServicio(t, { almacenArchivos: falso });
  esperar(await rechazo(registrar(cuerpoBanca(emitirCotizacion().token), { buffer: PNG })), 503, 'no_disponible');
  assert.equal(almacen.eventos.includes('begin'), false);
});

test('almacén: firmas, nombres aleatorios sin repetición, contenido íntegro, directorio inexistente o relativo y creación solo con COMPROBANTES_DIR absoluto', async (t) => {
  assert.deepEqual([PNG, JPEG, PDF].map((b) => detectarTipoComprobante(b).mime), ['image/png', 'image/jpeg', 'application/pdf']);
  for (const invalido of [Buffer.alloc(0), Buffer.from('GIF89a'), Buffer.from('RIFF....WEBP'), 'texto', null, undefined, 5]) assert.equal(detectarTipoComprobante(invalido), null);
  const carpeta = await directorioTemporal(t);
  const almacen = crearAlmacenComprobantes({ directorio: carpeta });
  assert.equal(await almacen.disponible(), true);
  const nombres = new Set();
  for (let i = 0; i < 20; i += 1) nombres.add((await almacen.guardar(PNG)).referencia);
  assert.equal(nombres.size, 20);
  for (const nombre of nombres) assert.match(nombre, /^[a-f0-9]{48}\.png$/);
  await assert.rejects(almacen.guardar(Buffer.from('nada')), { codigo: 'tipo_no_permitido' });
  await assert.rejects(almacen.guardar(Buffer.concat([PNG, Buffer.alloc(MAXIMO_BYTES_COMPROBANTE)])), { codigo: 'archivo_demasiado_grande' });
  assert.equal((await archivosDe(carpeta)).length, 20);
  const fijo = crearAlmacenComprobantes({ directorio: carpeta, generarBytes: () => Buffer.alloc(24, 1) });
  await fijo.guardar(JPEG);
  await assert.rejects(fijo.guardar(JPEG), { codigo: 'escritura_fallida' });
  assert.deepEqual(await readFile(path.join(carpeta, `${'01'.repeat(24)}.jpg`)), JPEG);
  assert.equal(await crearAlmacenComprobantes({ directorio: path.join(carpeta, 'no-existe') }).disponible(), false);
  assert.equal(await crearAlmacenComprobantes({ directorio: path.join(carpeta, `${'a'.repeat(48)}.png`) }).disponible(), false);
  for (const directorio of [undefined, '', '   ', 'relativo/comprobantes', './comprobantes', 5, 'a\0b']) assert.throws(() => crearAlmacenComprobantes({ directorio }), TypeError);
  assert.throws(() => crearAlmacenComprobantes({ directorio: carpeta, generarBytes: 5 }), TypeError);
  assert.equal(crearAlmacenDesdeEntorno({}), undefined);
  assert.equal(crearAlmacenDesdeEntorno({ COMPROBANTES_DIR: '' }), undefined);
  assert.equal(crearAlmacenDesdeEntorno({ COMPROBANTES_DIR: 'relativo' }), undefined);
  assert.equal(typeof crearAlmacenDesdeEntorno({ COMPROBANTES_DIR: carpeta }).guardar, 'function');
});

test('repositorio: el pago de banca móvil devuelve su identificador con la columna de referencia y el comprobante se inserta con columnas explícitas, ambos exigen la transacción', async () => {
  const llamadas = [];
  const modelo = (nombre, extra = {}) => ({ findOne: async () => null, findAll: async () => [], create: async (datos, opciones) => { llamadas.push([nombre, datos, opciones.fields, opciones.transaction]); return { id_pago: 41, ...extra }; } });
  const modelos = { pedidoModel: modelo('pedido'), pedidoDetalleModel: modelo('detalle'), pagoModel: modelo('pago'), historialEstadoPedidoModel: modelo('historial'), notificacionModel: modelo('notificacion'), configuracionNegocioModel: modelo('configuracion'), auditoriaModel: modelo('auditoria'), usuarioModel: modelo('usuario'), rolModel: {}, productoModel: modelo('producto'), categoriaModel: modelo('categoria') };
  const sinComprobante = crearPedidoRepository(modelos);
  await assert.rejects(sinComprobante.crearComprobante({}, {}), { codigo: 'no_configurado' });
  const repo = crearPedidoRepository({ ...modelos, comprobantePagoModel: modelo('comprobante') });
  const transaccion = { id: 1 };
  assert.equal(await repo.crearPagoBancaMovil({ id_pedido: '3', metodo: 'banca_movil', monto: '26.00', estado: 'en_verificacion', referencia: 'TRX', created_at: 1, updated_at: 1 }, transaccion), '41');
  await repo.crearComprobante({ id_pago: '41', archivo_url: 'a.png', tipo_archivo: 'image/png', fecha_carga: 1, created_at: 1, updated_at: 1 }, transaccion);
  assert.deepEqual(llamadas.map(([nombre, , fields, t]) => [nombre, fields, t]), [['pago', ['id_pedido', 'metodo', 'monto', 'estado', 'referencia', 'created_at', 'updated_at'], transaccion], ['comprobante', ['id_pago', 'archivo_url', 'tipo_archivo', 'fecha_carga', 'created_at', 'updated_at'], transaccion]]);
  await assert.rejects(repo.crearPagoBancaMovil({}, undefined), { codigo: 'transaccion_requerida' });
  await assert.rejects(repo.crearComprobante({}, null), { codigo: 'transaccion_requerida' });
  const roto = crearPedidoRepository({ ...modelos, pagoModel: { ...modelo('pago'), create: async () => { throw Object.assign(new Error('INSERT secreto'), { original: { errno: 1213 } }); } }, comprobantePagoModel: modelo('comprobante') });
  await assert.rejects(roto.crearPagoBancaMovil({}, transaccion), (e) => e.codigo === 'interbloqueo' && !e.message.includes('secreto'));
  const sinId = crearPedidoRepository({ ...modelos, pagoModel: { ...modelo('pago'), create: async () => ({ id_pago: undefined }) }, comprobantePagoModel: modelo('comprobante') });
  await assert.rejects(sinId.crearPagoBancaMovil({}, transaccion), { codigo: 'fila_inconsistente' });
});

test('el servicio exige las operaciones de banca móvil del repositorio cuando se compone con banca móvil', () => {
  const almacen = crearAlmacen();
  const bancaMovil = { almacen: { disponible: async () => true, guardar: async () => ({}), descartarPreparado: async () => true }, datosBancarios: { leer: async () => CUENTA } };
  const base = { configuracion: CONFIGURACION, repositorio: almacen.repositorio, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => INICIO };
  assert.doesNotThrow(() => crearPedidoService({ ...base, bancaMovil }));
  assert.doesNotThrow(() => crearPedidoService(base));
  assert.throws(() => crearPedidoService({ ...base, repositorio: { ...almacen.repositorio, crearComprobante: undefined }, bancaMovil }), TypeError);
  assert.throws(() => crearPedidoService({ ...base, bancaMovil: { ...bancaMovil, datosBancarios: {} } }), TypeError);
  assert.throws(() => crearPedidoService({ ...base, bancaMovil: { ...bancaMovil, almacen: { disponible: async () => true } } }), TypeError);
  assert.throws(() => crearPedidoService({ ...base, bancaMovil: {} }), TypeError);
});

async function montarHttp(t, { conBanca = true, almacen = crearAlmacen({ configuracion: configBanca() }), datos = CUENTA, directorio } = {}) {
  const cuentas = [];
  const carpeta = directorio ?? await directorioTemporal(t);
  const reloj = { ahora: INICIO };
  const escritura = async () => { throw new Error('escritura-no-permitida'); };
  const repositorios = {
    registro: { crearUsuario: async (d) => { const id_usuario = String(cuentas.length + 1); cuentas.push({ ...d, id_usuario, rol: 'Usuario', estado: 'activo' }); return { id_usuario }; } },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => [] },
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    listados: {},
    configuracion: { leerConfiguracion: async () => null, leerConfiguracionBloqueada: escritura, actualizarConfiguracion: escritura, leerDatosBancarios: async () => ({ datos }) }
  };
  const configuracion = { clave: CLAVE, kid: 'k1', clavePedidos: CLAVE_PEDIDOS, duracionSegundos: 600, topeSegundos: 1800 };
  const cotizaciones = { configuracion, leerProductosPorIds: async (ids) => CATALOGO.filter((p) => ids.includes(p.id_producto)), ahoraSegundos: () => reloj.ahora, generarIdCotizacion: () => 'AAAAAAAAAAAAAAAAAAAAAA' };
  const pedidos = { configuracion, repositorio: almacen.repositorio, ahoraSegundos: () => reloj.ahora, esperar: async () => {}, verificarEdad: edadVerificada, ...(conBanca ? { comprobantes: crearAlmacenComprobantes({ directorio: carpeta }) } : {}) };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, cotizaciones, pedidos, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const base = `http://127.0.0.1:${servidor.address().port}`;
  const json = async (method, ruta, { cuerpo, token } = {}) => {
    const r = await fetch(`${base}${ruta}`, { method, headers: { ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciarSesion = async () => {
    assert.equal((await json('POST', '/api/usuarios/registro', { cuerpo: SOLICITUD })).estado, 201);
    return (await json('POST', '/api/usuarios/sesion', { cuerpo: { correo: SOLICITUD.correo, contrasena: SOLICITUD.contrasena } })).cuerpo.token;
  };
  const cotizar = async (sesion) => (await json('POST', '/api/cotizaciones', { token: sesion, cuerpo: { modalidad_entrega: 'retiro', detalles: [{ id_producto: '1', cantidad: 2 }, { id_producto: '2', cantidad: 1 }] } })).cuerpo.cotizacion;
  const multipart = async (token, campos, archivo = { contenido: PNG, tipo: 'image/png', nombre: 'comprobante.png', campo: 'comprobante' }, extras = []) => {
    const formulario = new FormData();
    for (const [nombre, valor] of Object.entries(campos)) formulario.append(nombre, valor);
    if (archivo !== null) formulario.append(archivo.campo, new Blob([archivo.contenido], { type: archivo.tipo }), archivo.nombre);
    for (const [nombre, valor, tipo, nombreArchivo] of extras) formulario.append(nombre, tipo ? new Blob([valor], { type: tipo }) : valor, ...(nombreArchivo ? [nombreArchivo] : []));
    const r = await fetch(`${base}/api/pedidos`, { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, body: formulario });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const camposDe = (cotizacion, cambios = {}) => ({ cotizacion: cotizacion.token, total_cotizado: cotizacion.total_cotizado, metodo_pago: 'banca_movil', referencia: 'TRX-0001', ...cambios });
  return { json, multipart, iniciarSesion, cotizar, camposDe, almacen, carpeta, cuentas };
}

test('HTTP: una solicitud multipart única registra pedido, pago y comprobante, responde 201 sin caché y el archivo queda privado', async (t) => {
  const { multipart, iniciarSesion, cotizar, camposDe, almacen, carpeta } = await montarHttp(t);
  const token = await iniciarSesion();
  const cotizacion = await cotizar(token);
  const r = await multipart(token, camposDe(cotizacion, { observaciones: 'Sin hielo' }));
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo.idempotente, r.cuerpo.pedido.estado, r.cuerpo.pedido.pago, r.cuerpo.pedido.observaciones], [201, 'no-store', false, 'pendiente', { metodo: 'banca_movil', estado: 'en_verificacion', monto: '26.00' }, 'Sin hielo']);
  assert.equal(JSON.stringify(r.cuerpo).includes('TRX-0001'), false);
  assert.deepEqual([almacen.confirmado.pedidos.length, almacen.confirmado.comprobantes.length, almacen.confirmado.pagos[0].referencia, almacen.confirmado.pagos[0].id_pedido], [1, 1, 'TRX-0001', almacen.confirmado.pedidos[0].id_pedido]);
  assert.deepEqual(await archivosDe(carpeta), [almacen.confirmado.comprobantes[0].archivo_url]);
  const repetido = await multipart(token, camposDe(cotizacion, { observaciones: 'Sin hielo' }), { contenido: JPEG, tipo: 'image/jpeg', nombre: 'otra.jpg', campo: 'comprobante' });
  assert.deepEqual([repetido.estado, repetido.cuerpo.idempotente, repetido.cuerpo.pedido.id_pedido, (await archivosDe(carpeta)).length], [200, true, r.cuerpo.pedido.id_pedido, 1]);
});

test('HTTP: la autenticación va primero; sin sesión o con token inválido responde 401 sin leer el archivo ni escribir', async (t) => {
  const { multipart, iniciarSesion, cotizar, camposDe, carpeta, almacen } = await montarHttp(t);
  const token = await iniciarSesion();
  const cotizacion = await cotizar(token);
  for (const credencial of [undefined, 'a'.repeat(40)]) {
    const r = await multipart(credencial, camposDe(cotizacion));
    assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store']);
  }
  assert.deepEqual([await archivosDe(carpeta), almacen.confirmado.pedidos.length], [[], 0]);
});

test('HTTP: errores de multipart con códigos estables: 413 por tamaño, 415 por firma, 422 sin archivo y 400 por campo inesperado, segundo archivo, campo anidado o campo ajeno', async (t) => {
  const { multipart, iniciarSesion, cotizar, camposDe, carpeta, almacen } = await montarHttp(t);
  const token = await iniciarSesion();
  const cotizacion = await cotizar(token);
  const grande = await multipart(token, camposDe(cotizacion), { contenido: Buffer.concat([PNG, Buffer.alloc(MAXIMO_BYTES_COMPROBANTE)]), tipo: 'image/png', nombre: 'grande.png', campo: 'comprobante' });
  assert.deepEqual([grande.estado, grande.cuerpo, grande.cabeceras.get('cache-control')], [413, { error: 'archivo_demasiado_grande' }, 'no-store']);
  const falso = await multipart(token, camposDe(cotizacion), { contenido: Buffer.from('MZ no es una imagen'), tipo: 'image/png', nombre: 'foto.png', campo: 'comprobante' });
  assert.deepEqual([falso.estado, falso.cuerpo], [415, { error: 'tipo_archivo_no_permitido' }]);
  const sin = await multipart(token, camposDe(cotizacion), null);
  assert.deepEqual([sin.estado, sin.cuerpo], [422, { error: 'comprobante_requerido' }]);
  const otroCampo = await multipart(token, camposDe(cotizacion), { contenido: PNG, tipo: 'image/png', nombre: 'a.png', campo: 'archivo' });
  assert.deepEqual([otroCampo.estado, otroCampo.cuerpo], [400, { error: 'entrada_invalida' }]);
  const dos = await multipart(token, camposDe(cotizacion), undefined, [['comprobante', PNG, 'image/png', 'b.png']]);
  assert.deepEqual([dos.estado, dos.cuerpo], [400, { error: 'entrada_invalida' }]);
  for (const campos of [{ 'a[b]': 'x' }, { 'cotizacion[x]': 'y' }, { id_usuario: '1' }, { __proto__x: '1' }, { total_esperado: '1' }]) {
    const r = await multipart(token, camposDe(cotizacion, campos));
    assert.deepEqual([r.estado, r.cuerpo], [400, { error: 'entrada_invalida' }], JSON.stringify(campos));
  }
  const demasiados = await multipart(token, { ...camposDe(cotizacion), observaciones: 'x', id_direccion: '1', extra1: 'a', extra2: 'b' });
  assert.deepEqual([demasiados.estado, demasiados.cuerpo], [400, { error: 'entrada_invalida' }]);
  const largo = await multipart(token, camposDe(cotizacion, { observaciones: 'x'.repeat(9000) }));
  assert.deepEqual([largo.estado, largo.cuerpo], [400, { error: 'entrada_invalida' }]);
  const sinReferencia = await multipart(token, { cotizacion: cotizacion.token, total_cotizado: cotizacion.total_cotizado, metodo_pago: 'banca_movil' });
  assert.deepEqual([sinReferencia.estado, sinReferencia.cuerpo], [400, { error: 'entrada_invalida' }]);
  assert.deepEqual([await archivosDe(carpeta), almacen.confirmado.pedidos.length], [[], 0]);
  const bien = await multipart(token, camposDe(cotizacion));
  assert.equal(bien.estado, 201);
});

test('HTTP: la banca móvil sin COMPROBANTES_DIR queda no habilitada con 422 y el efectivo por JSON sigue igual', async (t) => {
  const { multipart, json, iniciarSesion, cotizar, camposDe, carpeta, almacen } = await montarHttp(t, { conBanca: false });
  const token = await iniciarSesion();
  const cotizacion = await cotizar(token);
  const banca = await multipart(token, camposDe(cotizacion));
  assert.deepEqual([banca.estado, banca.cuerpo], [422, { error: 'metodo_pago_no_habilitado' }]);
  const efectivo = await json('POST', '/api/pedidos', { token, cuerpo: { cotizacion: cotizacion.token, total_cotizado: cotizacion.total_cotizado, metodo_pago: 'efectivo' } });
  assert.deepEqual([efectivo.estado, efectivo.cuerpo.pedido.pago], [201, { metodo: 'efectivo', estado: 'pendiente', monto: '26.00' }]);
  assert.deepEqual([await archivosDe(carpeta), almacen.confirmado.comprobantes.length], [[], 0]);
});

test('HTTP: sin datos bancarios interpretables la banca móvil responde 422 y no se escribe nada; el JSON de efectivo no cambia con la banca habilitada', async (t) => {
  const { multipart, json, iniciarSesion, cotizar, camposDe, carpeta } = await montarHttp(t, { datos: { banco: 'solo banco' } });
  const token = await iniciarSesion();
  const cotizacion = await cotizar(token);
  const banca = await multipart(token, camposDe(cotizacion));
  assert.deepEqual([banca.estado, banca.cuerpo, await archivosDe(carpeta)], [422, { error: 'metodo_pago_no_habilitado' }, []]);
  const efectivo = await json('POST', '/api/pedidos', { token, cuerpo: { cotizacion: cotizacion.token, total_cotizado: cotizacion.total_cotizado, metodo_pago: 'efectivo' } });
  assert.equal(efectivo.estado, 201);
});
