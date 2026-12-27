import assert from 'node:assert/strict';
import test from 'node:test';

import { AJENO_AL_NEGOCIO, MAXIMO_RESPUESTA } from '../src/services/asistentesService.js';
import { UMBRAL_RETENCION_CARACTERES, evaluarSalidaVoz } from '../src/services/vozSalidaValidacion.js';

const motivo = (texto, pedidosAutorizados) => evaluarSalidaVoz({ texto, pedidosAutorizados }).motivo;

test('el umbral de retención es de 120 caracteres y se exporta la lista de temas ajenos del clasificador', () => {
  assert.equal(UMBRAL_RETENCION_CARACTERES, 120);
  assert.equal(AJENO_AL_NEGOCIO.test('luis delgado'), true);
  assert.equal(MAXIMO_RESPUESTA, 1200);
});

test('respuestas conformes: precios, fechas ISO, códigos autorizados y texto con saltos de línea', () => {
  for (const texto of ['', 'El vino tinto cuesta 12.50 dólares.', 'Hay 3 botellas de ron de 750 ml por 18.90.', 'Tu pedido PED-20261226-000123 fue creado el 2026-12-26.', 'Línea uno.\nLínea dos.\tFin.']) {
    assert.deepEqual(evaluarSalidaVoz({ texto, pedidosAutorizados: ['ped-20261226-000123'] }), { conforme: true, motivo: null }, texto);
  }
  assert.equal(evaluarSalidaVoz({ texto: 'x'.repeat(MAXIMO_RESPUESTA) }).conforme, true);
});

test('respuestas no conformes por longitud, caracteres, formación, URL, correo, teléfono, tema ajeno y pedido no autorizado', () => {
  assert.equal(motivo('x'.repeat(MAXIMO_RESPUESTA + 1)), 'excede_maximo');
  assert.equal(motivo('hola\u0000'), 'caracteres_invalidos');
  assert.equal(motivo('hola\ud800'), 'caracteres_invalidos');
  assert.equal(motivo(5), 'mal_formada');
  assert.equal(motivo(undefined), 'mal_formada');
  for (const texto of ['mira http://sitio.test', 'mira HTTPS://sitio.test', 'entra a www.sitio.test', 'entra a sitio.com ya']) assert.equal(motivo(texto), 'url', texto);
  for (const texto of ['escribe a a@b.co', 'escribe a persona arroba dominio']) assert.equal(motivo(texto), 'correo', texto);
  for (const texto of ['llama al 0991234567', 'llama al 099 123 4567', 'llama al (02) 345-6789', 'llama al +593 99 123 4567']) assert.equal(motivo(texto), 'telefono', texto);
  for (const texto of ['Luis Delgado', 'tiene un canal de YouTube', 'las noticias de hoy', 'quien fue el presidente']) assert.equal(motivo(texto), 'fuera_de_dominio', texto);
  assert.equal(motivo('Tu pedido PED-9999 está listo'), 'pedido_no_autorizado');
  assert.equal(motivo('Tu pedido PED-0001 está listo', ['ped-0002']), 'pedido_no_autorizado');
  assert.equal(motivo('Tu pedido PED-0001 está listo', ['ped-0001']), null);
  assert.equal(motivo('Tu pedido PED-0001 y PED-0003', ['ped-0001']), 'pedido_no_autorizado');
});
