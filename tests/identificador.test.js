// TSK-045 (M1). Pruebas de la validación de identificadores BIGINT (criterio A-09), sin red ni base de datos.

// Aserciones en modo estricto incluidas en Node.
import assert from 'node:assert/strict';
// Probador incluido en Node, que ejecuta cada caso de este archivo.
import test from 'node:test';
// Función y límite sometidos a prueba.
import { esIdentificadorValido, MAXIMO_BIGINT_CON_SIGNO } from '../src/utils/identificador.js';

// Comprueba el rango válido, incluidos valores que Number no representa con exactitud.
test('A-09: acepta identificadores canónicos hasta el máximo BIGINT con signo', () => {
  // Fija el límite esperado para detectar cualquier alteración accidental de la constante.
  assert.equal(MAXIMO_BIGINT_CON_SIGNO, '9223372036854775807');
  // Recorre el mínimo, un valor común, uno que supera la precisión segura y los dos últimos del rango.
  for (const valor of ['1', '101', '9007199254740993', '9223372036854775806', '9223372036854775807']) {
    // Cada valor debe aceptarse; el mensaje identifica el que falle.
    assert.equal(esIdentificadorValido(valor), true, valor);
  }
});

// Comprueba que se rechacen desbordamientos y escrituras no canónicas.
test('A-09: rechaza valores fuera de rango o con forma no canónica', () => {
  // Reúne los textos que no deben identificar ninguna fila.
  const invalidos = [
    // Primer valor que desborda, máximo de 19 cifras y un texto de 20 cifras.
    '9223372036854775808', '9999999999999999999', '10000000000000000000',
    // Cero, signos y cero inicial.
    '0', '-1', '+1', '0101',
    // Notaciones decimal, exponencial y hexadecimal.
    '1.0', '1e3', '0x1',
    // Texto vacío, espacios, salto de línea final y una cifra no ASCII.
    '', ' 1', '1 ', '1\n', '١'
  ];
  // Evalúa cada texto por separado.
  for (const valor of invalidos) {
    // Debe rechazarse; el mensaje muestra el texto escapado que falló.
    assert.equal(esIdentificadorValido(valor), false, JSON.stringify(valor));
  }
});

// Comprueba que no exista conversión implícita desde otros tipos.
test('A-09: rechaza cualquier valor que no sea texto', () => {
  // Incluye número, BigInt, ausencias, booleano, objeto, y un arreglo y un objeto String que al convertirse parecerían válidos.
  for (const valor of [101, 101n, null, undefined, true, {}, ['101'], new String('101')]) {
    // Solo los textos primitivos pueden ser identificadores.
    assert.equal(esIdentificadorValido(valor), false);
  }
});
