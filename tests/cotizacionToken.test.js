// TSK-086 (E17). Pruebas del token de cotización de dos partes (contrato 4.1.3 Rev. 4: Q-01, Q-02, Q-03, Q-14 y Q-22). Sin base de datos.
// Todas las claves son ficticias y viven solo en esta carpeta de pruebas.

// Aserciones estrictas de Node, que comparan sin conversiones implícitas.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';
// HMAC para fabricar tokens manipulados que un atacante construiría por su cuenta.
import { createHmac } from 'node:crypto';

// Módulo bajo prueba: gestor del token, comprobación de vigencia y constantes públicas.
import { crearGestorToken, estaVigente, LONGITUD_MAXIMA_TOKEN, VERSION_TOKEN } from '../src/utils/cotizacionToken.js';

// Clave ficticia de 36 bytes, suficiente para el mínimo de 32.
const CLAVE = Buffer.from('clave-ficticia-de-cotizacion-0001-xx', 'utf8');
// Segunda clave ficticia, distinta de la primera.
const OTRA_CLAVE = Buffer.from('otra-clave-ficticia-cotizacion-0002!', 'utf8');
// Identificador de cotización con la forma emitida por el servidor (22 caracteres base64url).
const ID = 'AAAAAAAAAAAAAAAAAAAAAA';

// Carga mínima válida de retiro con una línea; la vigencia de 600 s son los 10 minutos PROVISIONALES de pruebas.
function carga(cambios = {}) {
  // Devuelve un objeto nuevo en cada llamada para que ninguna prueba comparta estado.
  return { id_cotizacion: ID, sub: '7', iat: 1000, exp: 1600, modalidad_entrega: 'retiro', lineas: [{ id_producto: '1', cantidad: 2, precio_unitario: '10.50' }], subtotal: '21.00', costo_entrega: '0.00', total: '21.00', ...cambios };
}

// Fabrica un token firmado a mano con la clave indicada, sin pasar por el gestor.
function forjar(contenido, clave = CLAVE) {
  // Codifica la carga como lo haría un atacante que conociera el formato.
  const parteCarga = Buffer.from(JSON.stringify(contenido), 'utf8').toString('base64url');
  // Firma la primera parte tal como viaja.
  const parteFirma = createHmac('sha256', clave).update(parteCarga, 'ascii').digest().toString('base64url');
  // Une las dos partes con un punto.
  return `${parteCarga}.${parteFirma}`;
}

// Crea el gestor de referencia con una sola clave activa.
const gestor = () => crearGestorToken({ claves: { k1: CLAVE }, kidActivo: 'k1' });

test('Q-01 emite un token de exactamente dos partes base64url y lo verifica', () => {
  // Firma una carga coherente.
  const token = gestor().firmar(carga());
  // Debe tener dos partes separadas por un punto.
  assert.equal(token.split('.').length, 2);
  // Ambas partes usan el alfabeto base64url sin relleno.
  assert.match(token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  // La firma HMAC-SHA-256 ocupa 43 caracteres base64url.
  assert.equal(token.split('.')[1].length, 43);
  // El token no contiene la clave de firma en ninguna forma legible.
  assert.equal(token.includes(CLAVE.toString('utf8')), false);
  // Verifica el token recién emitido.
  const resultado = gestor().verificar(token);
  // Debe ser válido.
  assert.equal(resultado.valido, true);
  // La carga lleva la versión que fija el gestor.
  assert.equal(resultado.carga.v, VERSION_TOKEN);
  // La carga lleva el identificador de la clave activa.
  assert.equal(resultado.carga.kid, 'k1');
  // La carga verificada no se puede modificar.
  assert.equal(Object.isFrozen(resultado.carga), true);
  // Tampoco las líneas de la carga.
  assert.equal(Object.isFrozen(resultado.carga.lineas[0]), true);
});

test('Q-01 la carga recibida no puede imponer v ni kid', () => {
  // Intenta colar una versión y un identificador de clave propios.
  const token = gestor().firmar(carga({ v: 99, kid: 'otro' }));
  // Verifica y extrae la carga resultante.
  const { carga: verificada } = gestor().verificar(token);
  // El gestor sobrescribe la versión con la suya.
  assert.equal(verificada.v, VERSION_TOKEN);
  // El gestor sobrescribe el identificador con el de su clave activa.
  assert.equal(verificada.kid, 'k1');
});

test('Q-01 rechaza token alterado, firma alterada, truncado y valores que no son texto', () => {
  // Token legítimo de partida.
  const token = gestor().firmar(carga());
  // Separa ambas partes.
  const [parteCarga, parteFirma] = token.split('.');
  // Decodifica la carga para alterarla.
  const alterada = JSON.parse(Buffer.from(parteCarga, 'base64url').toString('utf8'));
  // Un atacante rebaja el precio de la línea.
  alterada.lineas[0].precio_unitario = '0.01';
  // Reconstruye el token con la carga alterada y la firma vieja.
  const conCargaAlterada = `${Buffer.from(JSON.stringify(alterada), 'utf8').toString('base64url')}.${parteFirma}`;
  // La firma ya no corresponde a la carga.
  assert.deepEqual(gestor().verificar(conCargaAlterada), { valido: false, motivo: 'firma_invalida' });
  // Elige un último carácter distinto del actual para alterar la firma.
  const ultimo = parteFirma.endsWith('A') ? 'B' : 'A';
  // Reconstruye el token con la firma alterada.
  const conFirmaAlterada = `${parteCarga}.${parteFirma.slice(0, -1)}${ultimo}`;
  // El token con la firma alterada se rechaza.
  assert.equal(gestor().verificar(conFirmaAlterada).valido, false);
  // Un token truncado a la mitad se rechaza.
  assert.equal(gestor().verificar(token.slice(0, Math.floor(token.length / 2))).valido, false);
  // Un token sin su último carácter se rechaza.
  assert.equal(gestor().verificar(token.slice(0, -1)).valido, false);
  // Los valores que no son texto se rechazan.
  for (const valor of [undefined, null, 5, {}, [], true]) {
    // Cada valor que no es cadena produce un resultado inválido.
    assert.equal(gestor().verificar(valor).valido, false);
  }
  // Las cadenas vacías o con espacios se rechazan.
  for (const valor of ['', '.', ' ', `${parteCarga} .${parteFirma}`]) {
    // Cada cadena defectuosa produce un resultado inválido.
    assert.equal(gestor().verificar(valor).valido, false);
  }
});

test('Q-01 rechaza tokens con más o menos de dos partes, también los de tres partes con cabecera', () => {
  // Token legítimo.
  const token = gestor().firmar(carga());
  // Una sola parte se rechaza por el número de partes.
  assert.deepEqual(gestor().verificar(token.split('.')[0]), { valido: false, motivo: 'numero_de_partes' });
  // Construye una cabecera falsa, como la de un JWS compacto.
  const cabecera = Buffer.from('{"alg":"HS256","typ":"JWT"}', 'utf8').toString('base64url');
  // Tres partes con la forma de un JWS compacto se rechazan.
  assert.deepEqual(gestor().verificar(`${cabecera}.${token}`), { valido: false, motivo: 'numero_de_partes' });
  // Cuatro partes se rechazan.
  assert.deepEqual(gestor().verificar(`${token}.x.y`), { valido: false, motivo: 'numero_de_partes' });
  // Dos partes con la segunda vacía se rechazan.
  assert.equal(gestor().verificar(`${token.split('.')[0]}.`).valido, false);
});

test('Q-01 rechaza una versión desconocida aunque la firma sea correcta', () => {
  // Un atacante que tuviera la clave firma una carga con la versión 2.
  const token = forjar({ ...carga(), v: 2, kid: 'k1' });
  // La versión fija el algoritmo; una desconocida no se acepta.
  assert.deepEqual(gestor().verificar(token), { valido: false, motivo: 'version_desconocida' });
});

test('Q-01 rechaza un token firmado con otra clave y un kid incoherente', () => {
  // Token firmado por el gestor de referencia.
  const token = gestor().firmar(carga());
  // Gestor con una clave distinta.
  const otro = crearGestorToken({ claves: { k1: OTRA_CLAVE }, kidActivo: 'k1' });
  // La firma no valida con la clave equivocada.
  assert.deepEqual(otro.verificar(token), { valido: false, motivo: 'firma_invalida' });
  // Gestor que conoce la misma clave bajo otro identificador.
  const renombrado = crearGestorToken({ claves: { k2: CLAVE }, kidActivo: 'k2' });
  // La firma valida, pero la carga declara k1: es incoherente.
  assert.deepEqual(renombrado.verificar(token), { valido: false, motivo: 'kid_incoherente' });
});

test('Q-14 la rotación acepta tokens de la clave anterior mientras se conserve y rechaza los de una clave retirada', () => {
  // Token emitido con la clave k1.
  const viejo = gestor().firmar(carga());
  // Gestor rotado: firma con k2 pero aún conoce k1.
  const rotado = crearGestorToken({ claves: { k1: CLAVE, k2: OTRA_CLAVE }, kidActivo: 'k2' });
  // El token anterior sigue siendo válido durante el solapamiento.
  assert.equal(rotado.verificar(viejo).valido, true);
  // Emite un token nuevo con la clave activa k2.
  const nuevo = rotado.firmar(carga());
  // Su carga declara la clave activa.
  assert.equal(rotado.verificar(nuevo).carga.kid, 'k2');
  // El gestor antiguo no conoce k2 y lo rechaza.
  assert.equal(gestor().verificar(nuevo).valido, false);
  // Gestor que ya retiró k1.
  const soloNueva = crearGestorToken({ claves: { k2: OTRA_CLAVE }, kidActivo: 'k2' });
  // Tras retirar k1, el token viejo deja de servir.
  assert.equal(soloNueva.verificar(viejo).valido, false);
});

test('Q-02 verifica el titular, la emisión futura y el tope de duración', () => {
  // Token de la persona 7 emitido en iat 1000 con duración de 600 s.
  const token = gestor().firmar(carga());
  // El titular correcto pasa.
  assert.equal(gestor().verificar(token, { idUsuario: '7' }).valido, true);
  // Otro titular se rechaza.
  assert.deepEqual(gestor().verificar(token, { idUsuario: '8' }), { valido: false, motivo: 'titular_distinto' });
  // Emitido en el futuro respecto del reloj del servidor se rechaza.
  assert.deepEqual(gestor().verificar(token, { ahoraSegundos: 999 }), { valido: false, motivo: 'emision_futura' });
  // Emitido justo ahora es válido.
  assert.equal(gestor().verificar(token, { ahoraSegundos: 1000 }).valido, true);
  // Una duración de 600 s no supera un tope de 600.
  assert.equal(gestor().verificar(token, { topeSegundos: 600 }).valido, true);
  // Con un tope menor se rechaza aunque la firma sea correcta.
  assert.deepEqual(gestor().verificar(token, { topeSegundos: 599 }), { valido: false, motivo: 'duracion_sobre_el_tope' });
});

test('Q-02 la verificación no evalúa la caducidad: es una condición mutable que decide el servicio', () => {
  // Token cuya vigencia terminó hace mucho.
  const token = gestor().firmar(carga({ iat: 1, exp: 2 }));
  // Sigue siendo íntegro y coherente.
  assert.equal(gestor().verificar(token, { idUsuario: '7' }).valido, true);
});

test('Q-02 firmar rechaza cargas incoherentes y verificar rechaza las incoherentes firmadas a mano', () => {
  // Casos incoherentes con el motivo esperado.
  const casos = [
    // Línea repetida.
    [{ lineas: [{ id_producto: '1', cantidad: 1, precio_unitario: '10.50' }, { id_producto: '1', cantidad: 1, precio_unitario: '10.50' }], subtotal: '21.00' }, 'producto_repetido'],
    // Subtotal que no es la suma de las líneas.
    [{ subtotal: '20.99', total: '20.99' }, 'subtotal_incoherente'],
    // Total que no es subtotal más costo de entrega.
    [{ total: '22.00' }, 'total_incoherente'],
    // Total cero (pagos.monto exige mayor que cero).
    [{ lineas: [{ id_producto: '1', cantidad: 1, precio_unitario: '0.00' }], subtotal: '0.00', total: '0.00' }, 'total_fuera_de_rango'],
    // Cantidad cero.
    [{ lineas: [{ id_producto: '1', cantidad: 0, precio_unitario: '10.50' }], subtotal: '0.00', total: '0.00' }, 'cantidad_no_valida'],
    // Cantidad sobre el máximo de 999.
    [{ lineas: [{ id_producto: '1', cantidad: 1000, precio_unitario: '10.50' }], subtotal: '10500.00', total: '10500.00' }, 'cantidad_no_valida'],
    // Precio con un solo decimal.
    [{ lineas: [{ id_producto: '1', cantidad: 2, precio_unitario: '10.5' }] }, 'precio_no_valido'],
    // Titular no canónico.
    [{ sub: '07' }, 'titular_no_valido'],
    // Vigencia no positiva.
    [{ exp: 1000 }, 'vigencia_no_positiva'],
    // Instantes no enteros.
    [{ iat: 1000.5 }, 'instantes_no_validos'],
    // Modalidad desconocida.
    [{ modalidad_entrega: 'envio' }, 'modalidad_no_valida'],
    // Domicilio sin dirección.
    [{ modalidad_entrega: 'domicilio' }, 'direccion_incoherente'],
    // Retiro con dirección.
    [{ id_direccion: '5' }, 'direccion_incoherente'],
    // Clave adicional no admitida.
    [{ metodo_pago: 'efectivo' }, 'claves_no_admitidas'],
    // Identificador de cotización con forma incorrecta.
    [{ id_cotizacion: 'corto' }, 'id_cotizacion_no_valido'],
    // Sin líneas.
    [{ lineas: [], subtotal: '0.00', total: '0.00' }, 'lineas_no_validas']
  ];
  // Recorre los casos.
  for (const [cambios, motivo] of casos) {
    // El gestor se niega a emitir una carga incoherente.
    assert.throws(() => gestor().firmar(carga(cambios)), TypeError, motivo);
    // Un atacante con la clave la firma a mano con la versión y el kid correctos.
    const resultado = gestor().verificar(forjar({ ...carga(cambios), v: VERSION_TOKEN, kid: 'k1' }));
    // La verificación la rechaza con el mismo motivo.
    assert.deepEqual(resultado, { valido: false, motivo });
  }
});

test('Q-02 más de 50 líneas y un total sobre DECIMAL(12,2) se rechazan', () => {
  // Construye 51 líneas distintas de 1.00.
  const lineas = Array.from({ length: 51 }, (_, i) => ({ id_producto: String(i + 1), cantidad: 1, precio_unitario: '1.00' }));
  // El gestor se niega a firmar 51 líneas.
  assert.throws(() => gestor().firmar(carga({ lineas, subtotal: '51.00', total: '51.00' })), TypeError);
  // Una línea cuyo total supera diez cifras enteras.
  const grandes = [{ id_producto: '1', cantidad: 999, precio_unitario: '9999999999.99' }];
  // El total no cabe en DECIMAL(12,2) y el gestor se niega a firmarlo.
  assert.throws(() => gestor().firmar(carga({ lineas: grandes, subtotal: '9989999999990.01', total: '9989999999990.01' })), TypeError);
});

test('Q-03 caducidad con la vigencia provisional de 10 minutos: en exp ya está caducada', () => {
  // Carga con iat 1000 y exp 1600 (600 s).
  const c = carga();
  // Un segundo antes del fin sigue vigente.
  assert.equal(estaVigente(c, 1599), true);
  // En el instante exp ya no es vigente (intervalo semiabierto).
  assert.equal(estaVigente(c, 1600), false);
  // Un segundo después sigue caducada.
  assert.equal(estaVigente(c, 1601), false);
  // El instante de emisión es vigente.
  assert.equal(estaVigente(c, 1000), true);
  // Un instante NaN se trata como caducada.
  assert.equal(estaVigente(c, Number.NaN), false);
  // Un instante no entero se trata como caducada.
  assert.equal(estaVigente(c, 1599.5), false);
  // Un instante indefinido se trata como caducada.
  assert.equal(estaVigente(c, undefined), false);
});

test('Q-03 los instantes del token son segundos UTC independientes de la zona horaria', () => {
  // Guarda la zona del proceso para restaurarla después.
  const anterior = process.env.TZ;
  // Fija America/Guayaquil (UTC-5) durante la prueba.
  process.env.TZ = 'America/Guayaquil';
  // Restaura la zona al terminar, falle o no la prueba.
  try {
    // Emite y verifica un token con la zona cambiada.
    const token = gestor().firmar(carga());
    // Verifica una sola vez.
    const { carga: verificada } = gestor().verificar(token);
    // La duración conserva los 600 segundos enteros.
    assert.equal(verificada.exp - verificada.iat, 600);
    // La vigencia solo depende del instante numérico.
    assert.equal(estaVigente(verificada, 1599), true);
  } finally {
    // Si no había zona definida, elimina la variable.
    if (anterior === undefined) delete process.env.TZ;
    // Si la había, la devuelve.
    else process.env.TZ = anterior;
  }
});

test('Q-22 un token demasiado largo se rechaza sin examinarlo', () => {
  // Un texto que excede el tope provisional de longitud no se examina.
  assert.deepEqual(gestor().verificar('a'.repeat(LONGITUD_MAXIMA_TOKEN + 1)), { valido: false, motivo: 'formato' });
});

test('el gestor exige una configuración completa y sin valores por defecto', () => {
  // Sin argumentos se rechaza.
  assert.throws(() => crearGestorToken(), TypeError);
  // Una clave demasiado corta se rechaza.
  assert.throws(() => crearGestorToken({ claves: { k1: Buffer.from('corta') }, kidActivo: 'k1' }), TypeError);
  // Una clave que no es binaria se rechaza.
  assert.throws(() => crearGestorToken({ claves: { k1: 'texto-largo-que-no-es-binario-aunque-mide-mas-de-32' }, kidActivo: 'k1' }), TypeError);
  // Un identificador activo inexistente se rechaza.
  assert.throws(() => crearGestorToken({ claves: { k1: CLAVE }, kidActivo: 'k2' }), TypeError);
  // Un identificador activo ausente se rechaza.
  assert.throws(() => crearGestorToken({ claves: { k1: CLAVE } }), TypeError);
  // Un identificador con caracteres no permitidos se rechaza.
  assert.throws(() => crearGestorToken({ claves: { 'k 1': CLAVE }, kidActivo: 'k 1' }), TypeError);
});

test('el gestor copia las claves: modificar el arreglo original no cambia la firma', () => {
  // Copia mutable de la clave.
  const clave = Uint8Array.from(CLAVE);
  // Gestor construido con esa copia.
  const g = crearGestorToken({ claves: { k1: clave }, kidActivo: 'k1' });
  // Token emitido antes de alterar el arreglo.
  const token = g.firmar(carga());
  // El llamante corrompe su arreglo.
  clave.fill(0);
  // El gestor sigue verificando con su copia interna.
  assert.equal(g.verificar(token).valido, true);
});
