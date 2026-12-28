// TSK-118 (11.1.3 sección 4.2, DEC02). Código de restablecimiento asistido: sin estado, firmado con HMAC-SHA256 y ligado al password_hash vigente.
// El código no se guarda en ninguna parte: el verificador lo recalcula con la clave de restablecimiento, el nonce recibido y el hash actual de la cuenta.
// Formato (alfabeto [A-Za-z0-9._-], máximo 512 caracteres): r1.<id_usuario>.<exp>.<nonce>.<mac>

// Primitivas de Node: HMAC, SHA-256, aleatoriedad criptográfica y comparación de tiempo constante.
import { createHash, createHmac, createSecretKey, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
// Validación del identificador BIGINT expresado como texto.
import { esIdentificadorValido } from './identificador.js';

// Vigencia aprobada por el propietario (DEC02): 15 minutos.
export const VIGENCIA_SEGUNDOS = 900;
// Propósito fijo que entra al MAC: impide usar este código para otra finalidad.
const PROPOSITO = 'restablecimiento';
// Versión del formato del código.
const VERSION = 'r1';
// Máximo de caracteres que admite un código (11.1.3 sección 4.2, punto 6).
export const MAXIMO_CARACTERES_CODIGO = 512;
// Forma exacta del código: versión, identificador, expiración, nonce de 128 bits (22 caracteres base64url) y MAC de 256 bits (43 caracteres base64url).
const FORMATO_CODIGO = /^r1\.([1-9][0-9]{0,18})\.([0-9]{1,12})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;
// Bytes del nonce aleatorio: 128 bits.
const BYTES_NONCE = 16;
// Longitud mínima de la clave en bytes: 256 bits.
const BYTES_MINIMOS_CLAVE = 32;

const ALFABETO_CORTO = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LONGITUD_CORTO = 8;
const FORMATO_CORTO = /^[0-9A-HJKMNP-TV-Z]{8}$/;
const ENTRADA_CORTA = /^[0-9A-Za-z\s-]{1,64}$/;
const FORMATO_ID_EMISION = /^[0-9a-f]{32}$/;
const FORMATO_HUELLA = /^[0-9a-f]{64}$/;
const VERSION_CORTO = 'c1';
const PROPOSITO_CORTO = 'recuperacion-corta';

const generarSimbolosCortos = () => Array.from({ length: LONGITUD_CORTO }, () => ALFABETO_CORTO[randomInt(0, ALFABETO_CORTO.length)]).join('');

export function normalizarCodigoCorto(valor) {
  if (typeof valor !== 'string' || !ENTRADA_CORTA.test(valor)) return null;
  const limpio = valor.toUpperCase().replace(/[\s-]/gu, '').replace(/O/gu, '0').replace(/[IL]/gu, '1');
  return FORMATO_CORTO.test(limpio) ? limpio : null;
}

// Crea el emisor y verificador de códigos; la clave y el reloj se inyectan y la clave queda encapsulada.
export function crearCodigoRestablecimiento({ clave, ahoraSegundos, generarNonce = () => randomBytes(BYTES_NONCE), generarCodigoCorto = generarSimbolosCortos, generarIdEmision = () => randomBytes(16).toString('hex') } = {}) {
  // Exige una clave binaria de al menos 256 bits y un reloj; sin ellos no se compone (falla cerrada).
  if (!(clave instanceof Uint8Array) || clave.byteLength < BYTES_MINIMOS_CLAVE || typeof ahoraSegundos !== 'function' || typeof generarNonce !== 'function' || typeof generarCodigoCorto !== 'function' || typeof generarIdEmision !== 'function') {
    // Mensaje fijo que no revela la clave.
    throw new TypeError('Configuración de restablecimiento no válida.');
  }
  // Copia la clave en un objeto opaco, que no se ve afectado si el llamante modifica su arreglo.
  const llave = createSecretKey(clave);

  // Lee la hora de época en segundos y rechaza valores que no sean enteros seguros no negativos.
  function leerEpoca() {
    // Consulta el reloj inyectado.
    const segundos = ahoraSegundos();
    // Un reloj inválido impide emitir y verificar.
    if (!Number.isSafeInteger(segundos) || segundos < 0) throw new TypeError('Hora de época no válida.');
    // Entrega la hora validada.
    return segundos;
  }

  // Calcula el MAC del código sobre propósito, identificador, expiración, nonce y huella del password_hash vigente.
  function calcularMac(idUsuario, exp, nonce, passwordHash) {
    // La huella del hash se deriva con la misma clave y separación de dominio; el hash en claro no entra al código ni se conserva.
    const huellaHash = createHmac('sha256', llave).update(`hash\n${passwordHash}`, 'utf8').digest('hex');
    // El MAC cubre todos los componentes separados por saltos de línea, que no pueden aparecer en ninguno de ellos.
    return createHmac('sha256', llave).update([PROPOSITO, idUsuario, String(exp), nonce, huellaHash].join('\n'), 'utf8').digest();
  }

  // Emite un código nuevo para una cuenta; devuelve el texto, la expiración y la huella SHA-256 del nonce (que es lo único que se audita).
  function emitir({ idUsuario, passwordHash } = {}) {
    // Exige un identificador válido y un hash utilizable; nunca se firma un valor vacío.
    if (!esIdentificadorValido(idUsuario) || typeof passwordHash !== 'string' || passwordHash === '') throw new TypeError('Datos no válidos para emitir.');
    // Genera un nonce de 128 bits con un generador criptográficamente seguro en cada emisión.
    const bytesNonce = generarNonce();
    // El nonce debe ser binario y de exactamente 128 bits.
    if (!(bytesNonce instanceof Uint8Array) || bytesNonce.byteLength !== BYTES_NONCE) throw new TypeError('Nonce no válido.');
    // Instante de expiración: emisión más 900 segundos, con el reloj del servidor.
    const exp = leerEpoca() + VIGENCIA_SEGUNDOS;
    // Texto del nonce para el código.
    const nonce = Buffer.from(bytesNonce).toString('base64url');
    // MAC del código recién formado.
    const mac = calcularMac(idUsuario, exp, nonce, passwordHash).toString('base64url');
    // Entrega el código, la expiración y la huella del nonce; el nonce y el MAC no se devuelven por separado.
    return { codigo: `${VERSION}.${idUsuario}.${exp}.${nonce}.${mac}`, exp, nonceHuella: huellaNonce(nonce) };
  }

  // Descompone un código sin verificarlo; devuelve null ante cualquier forma inválida (alfabeto, longitud, partes, identificador).
  function analizar(codigo) {
    // Solo un texto no vacío de hasta 512 caracteres puede ser un código; la comparación de forma es acotada.
    if (typeof codigo !== 'string' || codigo.length === 0 || codigo.length > MAXIMO_CARACTERES_CODIGO) return null;
    // Aplica la forma exacta.
    const partes = FORMATO_CODIGO.exec(codigo);
    // Un texto con otra forma, truncado o con caracteres ajenos al alfabeto se rechaza.
    if (partes === null) return null;
    // Toma los componentes ya acotados por la expresión.
    const [, idUsuario, exp, nonce, mac] = partes;
    // El identificador debe caber en un BIGINT y la expiración debe ser un entero seguro.
    if (!esIdentificadorValido(idUsuario) || !Number.isSafeInteger(Number(exp))) return null;
    // El nonce (16 bytes) y el MAC (32 bytes) deben estar en su codificación canónica: los bits sobrantes del último carácter base64url no pueden alterarse.
    if (Buffer.from(nonce, 'base64url').toString('base64url') !== nonce || Buffer.from(mac, 'base64url').toString('base64url') !== mac) return null;
    // Entrega los componentes; la expiración se convierte a número.
    return Object.freeze({ idUsuario, exp: Number(exp), nonce, mac });
  }

  // Verifica MAC y vigencia de un código ya analizado frente al password_hash vigente de la cuenta.
  function verificar({ datos, passwordHash } = {}) {
    // Sin componentes o sin hash utilizable no hay nada que verificar.
    if (datos === null || typeof datos !== 'object' || typeof passwordHash !== 'string' || passwordHash === '') return false;
    // Calcula siempre el MAC esperado con el hash vigente, de modo que el trabajo no dependa de la causa del fallo.
    const esperado = calcularMac(datos.idUsuario, datos.exp, datos.nonce, passwordHash);
    // Decodifica el MAC recibido; la expresión ya garantiza 43 caracteres base64url, es decir 32 bytes.
    const recibido = Buffer.from(datos.mac, 'base64url');
    // Compara en tiempo constante; una longitud distinta nunca coincide.
    const macCorrecto = recibido.byteLength === esperado.byteLength && timingSafeEqual(recibido, esperado);
    // Lee la hora una sola vez para toda la decisión.
    const ahora = leerEpoca();
    // Vigente: no alcanzó la expiración y la expiración no excede 900 s desde ahora (rechaza expiraciones manipuladas).
    const vigente = ahora < datos.exp && datos.exp - ahora <= VIGENCIA_SEGUNDOS;
    // Solo un MAC correcto y una vigencia válida aceptan el código.
    return macCorrecto && vigente;
  }

  function calcularHuellaCorta(idUsuario, idEmision, exp, passwordHash, codigoNormalizado) {
    const huellaHash = createHmac('sha256', llave).update(`hash\n${passwordHash}`, 'utf8').digest('hex');
    return createHmac('sha256', llave).update([PROPOSITO_CORTO, VERSION_CORTO, idUsuario, idEmision, String(exp), huellaHash, codigoNormalizado].join('\n'), 'utf8').digest();
  }

  function emitirCorto({ idUsuario, passwordHash } = {}) {
    if (!esIdentificadorValido(idUsuario) || typeof passwordHash !== 'string' || passwordHash === '') throw new TypeError('Datos no válidos para emitir.');
    const codigo = generarCodigoCorto();
    if (normalizarCodigoCorto(codigo) !== codigo) throw new TypeError('Código no válido.');
    const idEmision = generarIdEmision();
    if (typeof idEmision !== 'string' || !FORMATO_ID_EMISION.test(idEmision)) throw new TypeError('Identificador de emisión no válido.');
    const bytesNonce = generarNonce();
    if (!(bytesNonce instanceof Uint8Array) || bytesNonce.byteLength !== BYTES_NONCE) throw new TypeError('Nonce no válido.');
    const exp = leerEpoca() + VIGENCIA_SEGUNDOS;
    const codigoHuella = calcularHuellaCorta(idUsuario, idEmision, exp, passwordHash, codigo).toString('hex');
    return { codigo, codigoVisible: `${codigo.slice(0, 4)}-${codigo.slice(4)}`, idEmision, exp, codigoHuella, nonceHuella: huellaNonce(Buffer.from(bytesNonce).toString('base64url')) };
  }

  function verificarCorto({ idUsuario, idEmision, exp, passwordHash, codigo, huella } = {}) {
    const normalizado = normalizarCodigoCorto(codigo);
    const forma = esIdentificadorValido(idUsuario) && typeof idEmision === 'string' && FORMATO_ID_EMISION.test(idEmision) && Number.isSafeInteger(exp) && typeof passwordHash === 'string' && passwordHash !== '' && normalizado !== null && typeof huella === 'string' && FORMATO_HUELLA.test(huella);
    if (!forma) return false;
    const esperado = calcularHuellaCorta(idUsuario, idEmision, exp, passwordHash, normalizado);
    const recibido = Buffer.from(huella, 'hex');
    const coincide = recibido.byteLength === esperado.byteLength && timingSafeEqual(recibido, esperado);
    const ahora = leerEpoca();
    const vigente = ahora < exp && exp - ahora <= VIGENCIA_SEGUNDOS;
    return coincide && vigente;
  }

  // Expone las tres operaciones; la clave queda encapsulada y el objeto no admite cambios.
  return Object.freeze({ emitir, analizar, verificar, emitirCorto, verificarCorto });
}

// SHA-256 en hexadecimal del nonce recibido como texto base64url; es lo único del nonce que puede auditarse (nunca el nonce ni el código).
export function huellaNonce(nonce) {
  // Un nonce que no sea texto no tiene huella.
  if (typeof nonce !== 'string') throw new TypeError('Nonce no válido.');
  // Resume los bytes decodificados del nonce.
  return createHash('sha256').update(Buffer.from(nonce, 'base64url')).digest('hex');
}

// Compara dos huellas de nonce en tiempo constante; cualquier valor con otra forma no coincide.
export function huellasNonceIguales(a, b) {
  // Ambas deben ser 64 caracteres hexadecimales en minúsculas.
  if (typeof a !== 'string' || typeof b !== 'string' || !/^[0-9a-f]{64}$/.test(a) || !/^[0-9a-f]{64}$/.test(b)) return false;
  // Compara los bytes, que tienen la misma longitud por el formato exigido.
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}
