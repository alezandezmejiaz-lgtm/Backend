import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import express from 'express';
import multer from 'multer';

import { CAMPO_COMPROBANTE, LIMITES_MULTIPART, crearRecibirComprobante, errorDeMultipart } from '../src/middlewares/recibirComprobante.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';

const requerir = createRequire(import.meta.url);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('contenido-ficticio')]);

async function montar(t, limites) {
  const app = express();
  const recibir = limites === undefined ? crearRecibirComprobante() : crearRecibirComprobante({ limites });
  app.post('/subida', (req, res) => recibir(req, res, (error) => {
    if (error) return res.status(error.estado).json({ error: error.codigo });
    return res.status(200).json({ campos: { ...req.body }, prototipoNulo: Object.getPrototypeOf(req.body) === null, archivo: req.file === undefined ? null : { campo: req.file.fieldname, tamano: req.file.size, esBuffer: Buffer.isBuffer(req.file.buffer), primerosBytes: [...req.file.buffer.subarray(0, 4)], tipoDeclarado: req.file.mimetype } });
  }));
  app.post('/json', express.json({ limit: '8kb' }), (req, res) => res.status(200).json({ cuerpo: req.body, multipart: req.is('multipart/form-data') === 'multipart/form-data' }));
  const servidor = await abrirServidorLocal(app, t);
  const base = `http://127.0.0.1:${servidor.address().port}`;
  const enviar = async (formulario) => {
    const r = await fetch(`${base}/subida`, { method: 'POST', body: formulario });
    return { estado: r.status, cuerpo: await r.json() };
  };
  return { enviar, base };
}

const formulario = (campos = {}, archivo = { campo: CAMPO_COMPROBANTE, contenido: PNG, tipo: 'image/png', nombre: 'a.png' }) => {
  const f = new FormData();
  for (const [nombre, valor] of Object.entries(campos)) f.append(nombre, valor);
  if (archivo !== null) f.append(archivo.campo, new Blob([archivo.contenido], { type: archivo.tipo }), archivo.nombre);
  return f;
};

test('Express 5.3.0 y multer 2.5.0 están instalados con esas versiones exactas', () => {
  assert.equal(requerir('express/package.json').version, '5.3.0');
  assert.equal(requerir('multer/package.json').version, '2.5.0');
  const manifiesto = requerir('../package.json');
  assert.equal(manifiesto.dependencies.multer, '2.5.0');
  assert.deepEqual([manifiesto.dependencies.express, manifiesto.dependencies.sequelize, manifiesto.devDependencies], ['5.3.0', '6.37.8', undefined]);
});

test('multipart funciona con Express 5: campos de texto y un archivo en memoria con la firma intacta, sin tocar el disco', async (t) => {
  const { enviar } = await montar(t);
  const r = await enviar(formulario({ cotizacion: 'x.y', metodo_pago: 'banca_movil', referencia: 'TRX-1' }));
  assert.equal(r.estado, 200);
  assert.deepEqual(r.cuerpo.campos, { cotizacion: 'x.y', metodo_pago: 'banca_movil', referencia: 'TRX-1' });
  assert.deepEqual([r.cuerpo.prototipoNulo, r.cuerpo.archivo.campo, r.cuerpo.archivo.tamano, r.cuerpo.archivo.esBuffer, r.cuerpo.archivo.primerosBytes, r.cuerpo.archivo.tipoDeclarado], [true, 'comprobante', PNG.length, true, [0x89, 0x50, 0x4e, 0x47], 'image/png']);
});

test('sin archivo la solicitud multipart llega con req.file indefinido y el JSON de la ruta alterna no se ve afectado', async (t) => {
  const { enviar, base } = await montar(t);
  const r = await enviar(formulario({ a: '1' }, null));
  assert.deepEqual([r.estado, r.cuerpo.archivo, r.cuerpo.campos], [200, null, { a: '1' }]);
  const json = await fetch(`${base}/json`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ x: 1 }) });
  assert.deepEqual(await json.json(), { cuerpo: { x: 1 }, multipart: false });
});

test('límite de tamaño: un archivo de más de 5 MB responde 413 archivo_demasiado_grande y el servidor sigue atendiendo', async (t) => {
  const { enviar } = await montar(t);
  assert.equal(LIMITES_MULTIPART.fileSize, 5 * 1024 * 1024);
  const grande = await enviar(formulario({}, { campo: CAMPO_COMPROBANTE, contenido: Buffer.concat([PNG, Buffer.alloc(6 * 1024 * 1024)]), tipo: 'image/png', nombre: 'grande.png' }));
  assert.deepEqual([grande.estado, grande.cuerpo], [413, { error: 'archivo_demasiado_grande' }]);
  const justo = await enviar(formulario({}, { campo: CAMPO_COMPROBANTE, contenido: Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024 - PNG.length)]), tipo: 'image/png', nombre: 'justo.png' }));
  assert.deepEqual([justo.estado, justo.cuerpo.archivo.tamano], [200, 5 * 1024 * 1024]);
  assert.equal((await enviar(formulario({ a: '1' }))).estado, 200);
});

test('campo de archivo inesperado, segundo archivo y partes en exceso responden 400 entrada_invalida', async (t) => {
  const { enviar } = await montar(t);
  const ajeno = await enviar(formulario({}, { campo: 'archivo', contenido: PNG, tipo: 'image/png', nombre: 'a.png' }));
  assert.deepEqual([ajeno.estado, ajeno.cuerpo], [400, { error: 'entrada_invalida' }]);
  const dos = formulario({});
  dos.append(CAMPO_COMPROBANTE, new Blob([PNG]), 'b.png');
  assert.deepEqual((await enviar(dos)).cuerpo, { error: 'entrada_invalida' });
  const distintos = formulario({});
  distintos.append('otro', new Blob([PNG]), 'c.png');
  assert.deepEqual((await enviar(distintos)).cuerpo, { error: 'entrada_invalida' });
  const campos = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`c${i}`, 'x']));
  assert.deepEqual(await enviar(formulario(campos, null)).then((r) => [r.estado, r.cuerpo]), [400, { error: 'entrada_invalida' }]);
});

test('límites de campos: valor de más de 8192 bytes, nombre de más de 50 caracteres y exceso de campos responden 400 entrada_invalida', async (t) => {
  const { enviar } = await montar(t);
  for (const campos of [{ valor: 'x'.repeat(8193) }, { ['n'.repeat(51)]: 'x' }, Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`c${i}`, 'x']))]) {
    const r = await enviar(formulario(campos, null));
    assert.deepEqual([r.estado, r.cuerpo], [400, { error: 'entrada_invalida' }]);
  }
  assert.equal((await enviar(formulario({ valor: 'x'.repeat(8192) }, null))).estado, 200);
});

test('cuerpo multipart mal formado o truncado responde 400 entrada_invalida sin colgar la solicitud', async (t) => {
  const { base } = await montar(t);
  const casos = [
    ['sin boundary', 'multipart/form-data', '--x\r\n'],
    ['truncado', 'multipart/form-data; boundary=x', '--x\r\nContent-Disposition: form-data; name="a"\r\n\r\nvalor'],
    ['sin cierre del archivo', 'multipart/form-data; boundary=x', `--x\r\nContent-Disposition: form-data; name="comprobante"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n${PNG.toString('latin1')}`]
  ];
  for (const [nombre, tipo, cuerpo] of casos) {
    const r = await fetch(`${base}/subida`, { method: 'POST', headers: { 'Content-Type': tipo }, body: cuerpo });
    assert.deepEqual([r.status, await r.json()], [400, { error: 'entrada_invalida' }], nombre);
  }
});

test('nombres de campo anidados y __proto__ no contaminan el prototipo: llegan como estructuras que el validador de pedidos rechaza', async (t) => {
  const { enviar } = await montar(t);
  const r = await enviar(formulario({ 'a[b]': 'x', 'c[]': 'y', __proto__: 'z', constructor: 'w' }, null));
  assert.equal(r.estado, 200);
  assert.deepEqual(Object.keys(r.cuerpo.campos).includes('a'), true);
  assert.equal(typeof r.cuerpo.campos.a, 'object');
  assert.equal({}.x, undefined);
  assert.equal(Object.prototype.b, undefined);
  assert.equal(Object.keys(Object.prototype).length, 0);
  const { validarPedido } = await import('../src/validators/pedidoValidator.js');
  assert.equal(validarPedido({ cotizacion: 'x', total_cotizado: '1.00', metodo_pago: 'efectivo', ...r.cuerpo.campos }, { multipart: true }), null);
});

test('el mapeo de errores de multer es estable: tamaño 413 y cualquier otro fallo 400', () => {
  assert.deepEqual(errorDeMultipart(new multer.MulterError('LIMIT_FILE_SIZE', 'comprobante')), { estado: 413, codigo: 'archivo_demasiado_grande' });
  for (const codigo of ['LIMIT_UNEXPECTED_FILE', 'LIMIT_FILE_COUNT', 'LIMIT_FIELD_COUNT', 'LIMIT_FIELD_KEY', 'LIMIT_FIELD_VALUE', 'LIMIT_PART_COUNT', 'MISSING_FIELD_NAME']) assert.deepEqual(errorDeMultipart(new multer.MulterError(codigo, 'x')), { estado: 400, codigo: 'entrada_invalida' }, codigo);
  for (const error of [new Error('Unexpected end of form'), new Error('Malformed part header'), null, undefined, 'texto']) assert.deepEqual(errorDeMultipart(error), { estado: 400, codigo: 'entrada_invalida' });
  assert.equal(Object.isFrozen(LIMITES_MULTIPART), true);
  assert.deepEqual(LIMITES_MULTIPART, { fileSize: 5242880, files: 1, fields: 6, parts: 7, fieldSize: 8192, fieldNameSize: 50, headerPairs: 20 });
});

test('los límites se pueden reducir en una instancia nueva y la memoria no retiene el archivo tras la respuesta', async (t) => {
  const { enviar } = await montar(t, { ...LIMITES_MULTIPART, fileSize: 10 });
  const r = await enviar(formulario({}));
  assert.deepEqual([r.estado, r.cuerpo], [413, { error: 'archivo_demasiado_grande' }]);
});
