// TSK-086 (E17). Pruebas de las utilidades de cotización: derivación del código de pedido (Q-04), céntimos y configuración (Q-22).
// Sin base de datos y con claves ficticias.

// Aserciones estrictas de Node, que comparan sin conversiones implícitas.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Derivación del código del pedido.
import { derivarCodigoPedido } from '../src/utils/codigoPedido.js';
// Conversión de importes entre texto y céntimos.
import { centimosATexto, MAXIMO_CENTIMOS, textoACentimos } from '../src/utils/centimos.js';
// Lectura de la configuración, sin valores por defecto.
import { leerConfiguracionCotizacion } from '../src/config/cotizacionConfiguracion.js';

// Clave ficticia de 36 bytes para derivar códigos.
const CLAVE_CODIGO = Buffer.from('clave-ficticia-del-codigo-pedido-001', 'utf8');
// Otra clave ficticia, distinta de la anterior.
const OTRA_CLAVE = Buffer.from('otra-clave-ficticia-del-codigo-00002', 'utf8');
// Primer identificador de cotización con la forma del servidor.
const ID_A = 'AAAAAAAAAAAAAAAAAAAAAA';
// Segundo identificador de cotización con la forma del servidor.
const ID_B = 'BBBBBBBBBBBBBBBBBBBBBB';

test('Q-04 el código del pedido es determinista, opaco y cabe en VARCHAR(40)', () => {
  // Deriva una primera vez con los datos de referencia.
  const primero = derivarCodigoPedido({ clave: CLAVE_CODIGO, idUsuario: '7', idCotizacion: ID_A });
  // Deriva una segunda vez con los mismos datos.
  const segundo = derivarCodigoPedido({ clave: CLAVE_CODIGO, idUsuario: '7', idCotizacion: ID_A });
  // Es determinista.
  assert.equal(primero, segundo);
  // Mide exactamente 40 caracteres.
  assert.equal(primero.length, 40);
  // Empieza por PED- y sigue con 36 caracteres hexadecimales en minúsculas.
  assert.match(primero, /^PED-[0-9a-f]{36}$/);
  // No contiene el identificador de cotización.
  assert.equal(primero.includes(ID_A), false);
});

test('Q-04 otro titular, otra cotización u otra clave producen otro código', () => {
  // Código de referencia.
  const base = derivarCodigoPedido({ clave: CLAVE_CODIGO, idUsuario: '7', idCotizacion: ID_A });
  // Otro titular con la misma cotización produce otro código.
  assert.notEqual(derivarCodigoPedido({ clave: CLAVE_CODIGO, idUsuario: '8', idCotizacion: ID_A }), base);
  // Otra cotización del mismo titular produce otro código.
  assert.notEqual(derivarCodigoPedido({ clave: CLAVE_CODIGO, idUsuario: '7', idCotizacion: ID_B }), base);
  // Otra clave produce otro código.
  assert.notEqual(derivarCodigoPedido({ clave: OTRA_CLAVE, idUsuario: '7', idCotizacion: ID_A }), base);
});

test('Q-04 la derivación rechaza entradas inválidas y claves débiles', () => {
  // Una clave corta se rechaza.
  assert.throws(() => derivarCodigoPedido({ clave: Buffer.from('corta'), idUsuario: '7', idCotizacion: ID_A }), TypeError);
  // Una clave que es texto se rechaza.
  assert.throws(() => derivarCodigoPedido({ clave: 'clave-en-texto-de-mas-de-treinta-y-dos-bytes', idUsuario: '7', idCotizacion: ID_A }), TypeError);
  // Un titular no canónico se rechaza.
  assert.throws(() => derivarCodigoPedido({ clave: CLAVE_CODIGO, idUsuario: '07', idCotizacion: ID_A }), TypeError);
  // Una cotización con forma incorrecta se rechaza.
  assert.throws(() => derivarCodigoPedido({ clave: CLAVE_CODIGO, idUsuario: '7', idCotizacion: 'corto' }), TypeError);
  // La llamada sin argumentos se rechaza.
  assert.throws(() => derivarCodigoPedido(), TypeError);
});

test('los importes se convierten a céntimos exactos sin coma flotante', () => {
  // Un entero sin decimales equivale a cientos de céntimos.
  assert.equal(textoACentimos('12'), 1200n);
  // Un decimal se completa a dos cifras.
  assert.equal(textoACentimos('12.5'), 1250n);
  // Dos decimales se respetan.
  assert.equal(textoACentimos('12.50'), 1250n);
  // Un céntimo es 1n.
  assert.equal(textoACentimos('0.01'), 1n);
  // Un caso clásico de error de coma flotante se mantiene exacto.
  assert.equal(textoACentimos('0.10') + textoACentimos('0.20'), textoACentimos('0.30'));
  // El máximo de DECIMAL(12,2) coincide con la constante.
  assert.equal(textoACentimos('9999999999.99'), MAXIMO_CENTIMOS);
  // Recorre las formas que deben rechazarse.
  for (const invalido of ['', '-1.00', '1.234', '1,50', 'abc', '12345678901.00', ' 1.00', undefined, null, 10.5]) {
    // Cada forma inválida devuelve null.
    assert.equal(textoACentimos(invalido), null);
  }
  // El formato de salida es canónico con dos decimales.
  assert.equal(centimosATexto(1250n), '12.50');
  // Un valor menor que un euro conserva el cero entero.
  assert.equal(centimosATexto(5n), '0.05');
  // El cero se formatea con dos decimales.
  assert.equal(centimosATexto(0n), '0.00');
  // Un número que no es BigInt se rechaza.
  assert.throws(() => centimosATexto(12), TypeError);
  // Un BigInt negativo se rechaza.
  assert.throws(() => centimosATexto(-1n), TypeError);
});

test('Q-22 la configuración no tiene valores por defecto y descarta lo débil o inválido', () => {
  // Sin variables, ningún valor existe.
  assert.deepEqual(leerConfiguracionCotizacion({}), { clave: undefined, kid: undefined, clavePedidos: undefined, duracionSegundos: undefined, topeSegundos: undefined });
  // Sin argumento tampoco.
  assert.deepEqual(leerConfiguracionCotizacion(), { clave: undefined, kid: undefined, clavePedidos: undefined, duracionSegundos: undefined, topeSegundos: undefined });
  // Variables de prueba, todas ficticias; la duración de 600 s es el valor PROVISIONAL solo para pruebas.
  const completa = leerConfiguracionCotizacion({ COTIZACION_CLAVE_FIRMA: 'clave-ficticia-de-firma-0000000000000', COTIZACION_KID: 'k1', PEDIDOS_CLAVE_CODIGO: 'clave-ficticia-de-codigo-000000000000', COTIZACION_DURACION_SEGUNDOS: '600', COTIZACION_TOPE_SEGUNDOS: '1800' });
  // La clave de firma es binaria.
  assert.equal(completa.clave instanceof Uint8Array, true);
  // La clave del código de pedido es binaria.
  assert.equal(completa.clavePedidos instanceof Uint8Array, true);
  // El identificador de clave se lee tal cual.
  assert.equal(completa.kid, 'k1');
  // La duración se lee como entero.
  assert.equal(completa.duracionSegundos, 600);
  // El tope se lee como entero.
  assert.equal(completa.topeSegundos, 1800);
  // Una clave corta se descarta.
  assert.equal(leerConfiguracionCotizacion({ COTIZACION_CLAVE_FIRMA: 'corta' }).clave, undefined);
  // Recorre los enteros inválidos: cero, negativos, decimales, texto, ceros iniciales, vacío, espacios y exceso de cifras.
  for (const texto of ['0', '-5', '6.5', 'diez', '0600', '', ' 600', '9999999']) {
    // Cada entero inválido se descarta.
    assert.equal(leerConfiguracionCotizacion({ COTIZACION_DURACION_SEGUNDOS: texto }).duracionSegundos, undefined);
  }
  // Un identificador de clave con caracteres no permitidos se descarta.
  assert.equal(leerConfiguracionCotizacion({ COTIZACION_KID: 'k 1' }).kid, undefined);
  // Los valores que no son texto se descartan.
  assert.equal(leerConfiguracionCotizacion({ COTIZACION_DURACION_SEGUNDOS: 600 }).duracionSegundos, undefined);
});
