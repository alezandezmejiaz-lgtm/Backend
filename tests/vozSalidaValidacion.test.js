import assert from 'node:assert/strict';
import test from 'node:test';

import { AJENO_AL_NEGOCIO, MAXIMO_RESPUESTA } from '../src/services/asistentesService.js';
import { UMBRAL_FUNDAMENTACION, UMBRAL_RETENCION_CARACTERES, evaluarFundamentacion, evaluarSalidaVoz } from '../src/services/vozSalidaValidacion.js';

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

const HORARIO = '¿Cuál es el horario de atención? Horarios de atención (zona America/Guayaquil): Lunes: 00:00 a 24:00; Martes: cerrado; Miércoles: cerrado; Domingo: cerrado.';
const PAGOS = '¿Qué formas de pago se aceptan? Efectivo o banca móvil por transferencia. No se aceptan abonos.';
const DOMICILIO = 'Pedidos: Retiro en el local o entrega a domicilio solo dentro del cantón Junín; domicilio con costo fijo de USD 5.00. La cobertura se valida en el Backend.';
const veredicto = (texto, contenidoAprobado) => evaluarFundamentacion({ texto, contenidoAprobado });
const motivoFundamentacion = (texto, contenidoAprobado) => veredicto(texto, contenidoAprobado).motivo;

test('fundamentación: el umbral es del 70 % y una respuesta copiada del contenido aprobado es conforme', () => {
  assert.equal(UMBRAL_FUNDAMENTACION, 0.7);
  assert.deepEqual(veredicto('Horarios de atención (zona America/Guayaquil): Lunes: 00:00 a 24:00; Martes: cerrado.', HORARIO), { conforme: true, motivo: null });
  assert.deepEqual(veredicto('Los domingos el negocio está cerrado.', 'Consulte los horarios publicados en Contacto y ubicación. Los domingos el negocio está cerrado.'), { conforme: true, motivo: null });
  assert.deepEqual(veredicto('Efectivo o banca móvil por transferencia; no se aceptan abonos.', PAGOS), { conforme: true, motivo: null });
});

test('fundamentación: contenido vacío, ausente o solo con espacios no fundamenta ninguna respuesta; el texto debe ser una cadena', () => {
  for (const contenido of ['', '   ', undefined, null, 5]) assert.deepEqual(veredicto('Los domingos están cerrados.', contenido), { conforme: false, motivo: 'contenido_vacio' });
  assert.deepEqual(veredicto('', ''), { conforme: false, motivo: 'contenido_vacio' });
  assert.equal(motivoFundamentacion(undefined, HORARIO), 'mal_formada');
  assert.equal(motivoFundamentacion(5, HORARIO), 'mal_formada');
  assert.equal(evaluarFundamentacion().conforme, false);
});

test('fundamentación: los números deben figurar en el contenido, con formatos distintos de importe y de hora', () => {
  assert.equal(motivoFundamentacion('Cuesta USD 5.00.', DOMICILIO), null);
  assert.equal(motivoFundamentacion('Cuesta USD 5,00.', DOMICILIO), null);
  assert.equal(motivoFundamentacion('Cuesta 5 dólares.', DOMICILIO), null);
  assert.equal(motivoFundamentacion('Cuesta cinco dólares.', DOMICILIO), null);
  assert.equal(motivoFundamentacion('Cuesta USD 05.0.', DOMICILIO), null);
  assert.equal(motivoFundamentacion('Cuesta USD 5.50.', DOMICILIO), 'numero_no_aprobado');
  assert.equal(motivoFundamentacion('Cuesta USD 5,50.', DOMICILIO), 'numero_no_aprobado');
  assert.equal(motivoFundamentacion('Cuesta USD 6.', DOMICILIO), 'numero_no_aprobado');
  assert.equal(motivoFundamentacion('Cuesta seis dólares.', DOMICILIO), 'numero_no_aprobado');
  assert.equal(motivoFundamentacion('Lunes de 00:00 a 24:00.', HORARIO), null);
  assert.equal(motivoFundamentacion('Lunes, 24 horas, martes cerrado.', HORARIO), null);
  assert.equal(motivoFundamentacion('Lunes de 08:00 a 18:00.', HORARIO), 'numero_no_aprobado');
  assert.equal(motivoFundamentacion('Lunes de 00:00 a 12:00.', HORARIO), 'numero_no_aprobado');
  assert.equal(motivoFundamentacion('Cuesta USD 1.000.', DOMICILIO), 'numero_no_aprobado');
});

test('fundamentación: los acentos y las mayúsculas no alteran la comparación', () => {
  assert.equal(motivoFundamentacion('MIÉRCOLES: CERRADO', HORARIO), null);
  assert.equal(motivoFundamentacion('Miercoles: cerrado', HORARIO), null);
  assert.equal(motivoFundamentacion('Cantón Junín: domicilio con costo fijo.', DOMICILIO), null);
  assert.equal(motivoFundamentacion('Canton Junin: domicilio con costo fijo.', DOMICILIO), null);
  assert.equal(motivoFundamentacion('Bienvenido a Licorería Junín Currinchero. Los domingos están cerrados.', HORARIO), null);
});

test('fundamentación: un método de pago, horario, costo o zona que no figura en el contenido se rechaza con su motivo', () => {
  assert.equal(motivoFundamentacion('Aceptamos tarjeta de crédito.', PAGOS), 'pago_no_aprobado');
  assert.equal(motivoFundamentacion('Puede pagar con PayPal o efectivo.', PAGOS), 'pago_no_aprobado');
  assert.equal(motivoFundamentacion('Atendemos también los feriados.', HORARIO), 'horario_no_aprobado');
  assert.equal(motivoFundamentacion('Atendemos los jueves.', HORARIO), 'horario_no_aprobado');
  assert.equal(motivoFundamentacion('La entrega a domicilio es gratis.', DOMICILIO), 'costo_no_aprobado');
  assert.equal(motivoFundamentacion('Hay descuento en la entrega a domicilio.', DOMICILIO), 'costo_no_aprobado');
  assert.equal(motivoFundamentacion('Entregamos a domicilio en Portoviejo.', DOMICILIO), 'zona_no_aprobada');
  assert.equal(motivoFundamentacion('Entregamos en el sector Los Ángeles.', DOMICILIO), 'zona_no_aprobada');
  assert.equal(motivoFundamentacion('Entregamos a domicilio dentro del cantón Junín.', DOMICILIO), null);
  assert.equal(motivoFundamentacion('Atendemos los lunes.', DOMICILIO), 'horario_no_aprobado');
});

test('fundamentación: menos del 70 % de palabras significativas dentro del contenido se rechaza y la cortesía breve se acepta', () => {
  assert.equal(motivoFundamentacion('Disponemos de un amplio surtido importado con licores premium internacionales.', HORARIO), 'palabras_fuera_del_contenido');
  assert.equal(motivoFundamentacion('Claro, con gusto. Gracias por su consulta.', HORARIO), null);
  assert.equal(motivoFundamentacion('Hola, con gusto le ayudo.', HORARIO), null);
  assert.equal(motivoFundamentacion('', HORARIO), null);
  assert.equal(motivoFundamentacion('Lunes cerrado vendemos computadoras.', HORARIO), 'palabras_fuera_del_contenido');
  assert.equal(motivoFundamentacion('Lunes cerrado martes cerrado vendemos.', HORARIO), null);
});

test('fundamentación: las formas en plural y singular coinciden entre la respuesta y el contenido', () => {
  assert.equal(motivoFundamentacion('Los horarios y los domingos cerrados.', 'Horario publicado. Domingo cerrado.'), null);
  assert.equal(motivoFundamentacion('Horario del domingo cerrado.', 'Horarios publicados. Domingos cerrados.'), null);
});
