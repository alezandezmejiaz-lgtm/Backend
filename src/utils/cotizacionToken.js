// TSK-086 (4.2.2, incremento 1). Token de cotización de DOS partes: base64url(carga).base64url(firma), sin cabecera (DP-34 = A).
// La firma es HMAC-SHA-256 sobre la primera parte tal como se transmite; el algoritmo lo fija la versión "v" de la carga, no el cliente.
// Módulo propio y reutilizable: E17 lo usa para emitir y para leer la cotización anterior; E1 (incremento 2) lo usará para verificar.
// No lee configuración, no consulta la base, no escribe registros y no guarda la clave ni el token.

// Primitivas criptográficas de Node: HMAC y comparación en tiempo constante.
import { createHmac, timingSafeEqual } from 'node:crypto';
// Validación del identificador BIGINT expresado como texto.
import { esIdentificadorValido } from './identificador.js';
// Conversión exacta entre importes y céntimos.
import { MAXIMO_CENTIMOS, textoACentimos } from './centimos.js';
// Forma del identificador de cotización emitido por el servidor.
import { FORMATO_ID_COTIZACION } from './codigoPedido.js';

// Versión vigente del formato; a cada versión corresponde un único algoritmo (v1: HMAC-SHA-256).
export const VERSION_TOKEN = 1;
// Longitud máxima del token en caracteres. Es un tope de seguridad PROVISIONAL: el máximo definitivo queda pendiente en DP-39.
export const LONGITUD_MAXIMA_TOKEN = 8192;
// Longitud mínima de cada clave de firma: 32 bytes, es decir 256 bits.
const BYTES_MINIMOS_CLAVE = 32;
// Tamaño de una firma HMAC-SHA-256 en bytes.
const BYTES_FIRMA = 32;
// Alfabeto de base64url sin relleno: letras, cifras, guion y guion bajo.
const BASE64URL = /^[A-Za-z0-9_-]+$/;
// Forma del identificador de clave de firma.
const FORMATO_KID = /^[A-Za-z0-9_-]{1,32}$/;
// Importe de la carga: texto con exactamente dos decimales, como lo entrega un DECIMAL(12,2).
const FORMATO_IMPORTE_CARGA = /^[0-9]{1,10}\.[0-9]{2}$/;
// Modalidades de entrega aprobadas en el esquema.
const MODALIDADES = new Set(['retiro', 'domicilio']);
// Número máximo de líneas por cotización (contrato 4.1.3, DP-21 propuesto).
export const MAXIMO_LINEAS = 50;
// Cantidad máxima por línea (contrato 4.1.3, DP-21 propuesto).
export const MAXIMO_CANTIDAD = 999;
// Claves exactas de la carga; una clave adicional invalida el token.
const CLAVES_CARGA = ['v', 'kid', 'id_cotizacion', 'sub', 'iat', 'exp', 'modalidad_entrega', 'lineas', 'subtotal', 'costo_entrega', 'total'];
// Clave opcional de la carga: solo existe en una cotización de domicilio.
const CLAVE_DIRECCION = 'id_direccion';
// Claves exactas de cada línea de la carga.
const CLAVES_LINEA = ['id_producto', 'cantidad', 'precio_unitario'];
const CLAVE_PUNTO_ENTREGA = 'punto_entrega';
const FORMATO_COORDENADA = /^-?[0-9]{1,3}(\.[0-9]{1,8})?$/;
// Decodificador UTF-8 estricto: rechaza secuencias inválidas en lugar de sustituirlas.
const DECODIFICADOR = new TextDecoder('utf-8', { fatal: true });

// Indica si un valor es un objeto literal (de JSON.parse) y no una lista, null u otra instancia.
function esObjetoPlano(valor) {
  // Descarta null, tipos primitivos y listas.
  if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) return false;
  // Un objeto de JSON.parse tiene como prototipo Object.prototype.
  return Object.getPrototypeOf(valor) === Object.prototype;
}

// Indica si las claves propias de un objeto son exactamente las obligatorias más, como mucho, las opcionales.
function clavesExactas(objeto, obligatorias, opcionales = []) {
  // Obtiene las claves propias enumerables.
  const claves = Object.keys(objeto);
  // Todas las obligatorias deben existir.
  if (!obligatorias.every((clave) => Object.hasOwn(objeto, clave))) return false;
  // Ninguna clave puede quedar fuera de las permitidas.
  return claves.every((clave) => obligatorias.includes(clave) || opcionales.includes(clave));
}

function puntoEntregaValido(punto) {
  if (!esObjetoPlano(punto) || !clavesExactas(punto, ['latitud', 'longitud'])) return false;
  const { latitud, longitud } = punto;
  if (typeof latitud !== 'string' || typeof longitud !== 'string' || !FORMATO_COORDENADA.test(latitud) || !FORMATO_COORDENADA.test(longitud)) return false;
  return Math.abs(Number(latitud)) <= 90 && Math.abs(Number(longitud)) <= 180;
}

// Comprueba la coherencia interna de una carga ya interpretada; devuelve un motivo fijo o null si es coherente.
export function comprobarCoherenciaCarga(carga) {
  // La carga debe ser un objeto literal.
  if (!esObjetoPlano(carga)) return 'carga_no_objeto';
  // Solo se admiten las claves previstas, para que ningún dato ajeno viaje firmado sin revisión.
  if (!clavesExactas(carga, CLAVES_CARGA, [CLAVE_DIRECCION, CLAVE_PUNTO_ENTREGA])) return 'claves_no_admitidas';
  // La versión debe ser la vigente, porque define el algoritmo.
  if (carga.v !== VERSION_TOKEN) return 'version_desconocida';
  // El identificador de clave debe tener la forma esperada.
  if (typeof carga.kid !== 'string' || !FORMATO_KID.test(carga.kid)) return 'kid_no_valido';
  // El identificador de cotización debe ser el emitido por el servidor.
  if (typeof carga.id_cotizacion !== 'string' || !FORMATO_ID_COTIZACION.test(carga.id_cotizacion)) return 'id_cotizacion_no_valido';
  // El titular debe ser un identificador canónico en texto.
  if (!esIdentificadorValido(carga.sub)) return 'titular_no_valido';
  // Los instantes son segundos UTC enteros y no negativos.
  if (!Number.isSafeInteger(carga.iat) || !Number.isSafeInteger(carga.exp) || carga.iat < 0) return 'instantes_no_validos';
  // La vigencia debe tener duración positiva.
  if (carga.exp <= carga.iat) return 'vigencia_no_positiva';
  // La modalidad debe ser una de las aprobadas.
  if (typeof carga.modalidad_entrega !== 'string' || !MODALIDADES.has(carga.modalidad_entrega)) return 'modalidad_no_valida';
  // Una dirección solo existe en domicilio y es obligatoria en él.
  if (carga.modalidad_entrega === 'domicilio' ? !esIdentificadorValido(carga.id_direccion) : Object.hasOwn(carga, CLAVE_DIRECCION)) return 'direccion_incoherente';
  if (Object.hasOwn(carga, CLAVE_PUNTO_ENTREGA) && (carga.modalidad_entrega !== 'domicilio' || !puntoEntregaValido(carga[CLAVE_PUNTO_ENTREGA]))) return 'punto_entrega_incoherente';
  // Las líneas deben ser una lista de 1 a 50 elementos.
  if (!Array.isArray(carga.lineas) || carga.lineas.length < 1 || carga.lineas.length > MAXIMO_LINEAS) return 'lineas_no_validas';
  // Acumula la suma de las líneas en céntimos BigInt.
  let sumaLineas = 0n;
  // Conjunto de productos ya vistos, para detectar repetidos.
  const vistos = new Set();
  // Revisa cada línea.
  for (const linea of carga.lineas) {
    // Cada línea debe ser un objeto con las tres claves exactas.
    if (!esObjetoPlano(linea) || !clavesExactas(linea, CLAVES_LINEA)) return 'linea_no_valida';
    // El producto debe ser un identificador canónico.
    if (!esIdentificadorValido(linea.id_producto)) return 'producto_no_valido';
    // El producto no puede repetirse.
    if (vistos.has(linea.id_producto)) return 'producto_repetido';
    // Registra el producto como visto.
    vistos.add(linea.id_producto);
    // La cantidad es un entero de 1 a 999.
    if (!Number.isSafeInteger(linea.cantidad) || linea.cantidad < 1 || linea.cantidad > MAXIMO_CANTIDAD) return 'cantidad_no_valida';
    // El precio es un importe con dos decimales.
    if (typeof linea.precio_unitario !== 'string' || !FORMATO_IMPORTE_CARGA.test(linea.precio_unitario)) return 'precio_no_valido';
    // Suma cantidad por precio en céntimos exactos.
    sumaLineas += BigInt(linea.cantidad) * textoACentimos(linea.precio_unitario);
  }
  // Los tres importes totales deben ser textos con dos decimales.
  if ([carga.subtotal, carga.costo_entrega, carga.total].some((importe) => typeof importe !== 'string' || !FORMATO_IMPORTE_CARGA.test(importe))) return 'importes_no_validos';
  // Convierte los importes a céntimos.
  const subtotal = textoACentimos(carga.subtotal);
  // Convierte el costo de entrega.
  const costo = textoACentimos(carga.costo_entrega);
  // Convierte el total.
  const total = textoACentimos(carga.total);
  // El subtotal debe ser la suma exacta de las líneas.
  if (subtotal !== sumaLineas) return 'subtotal_incoherente';
  // El total debe ser subtotal más costo de entrega.
  if (total !== subtotal + costo) return 'total_incoherente';
  // El total debe ser positivo (pagos.monto > 0) y caber en DECIMAL(12,2).
  if (total <= 0n || total > MAXIMO_CENTIMOS) return 'total_fuera_de_rango';
  // Sin hallazgos: la carga es coherente.
  return null;
}

// Indica si una clave sirve como material de firma.
function esClaveValida(clave) {
  // Debe ser binaria y de al menos 256 bits.
  return clave instanceof Uint8Array && clave.byteLength >= BYTES_MINIMOS_CLAVE;
}

// Calcula el HMAC-SHA-256 de un texto base64url con una clave.
function calcularFirma(clave, parteCarga) {
  // El HMAC se calcula sobre los bytes ASCII de la primera parte tal como viaja.
  return createHmac('sha256', clave).update(parteCarga, 'ascii').digest();
}

// Crea el gestor de tokens; las claves se inyectan y no existe ningún valor por defecto.
export function crearGestorToken({ claves, kidActivo } = {}) {
  // Exige un objeto de claves y un identificador activo con la forma esperada.
  if (!esObjetoPlano(claves) || typeof kidActivo !== 'string' || !FORMATO_KID.test(kidActivo)) throw new TypeError('Configuración de token de cotización incompleta.');
  // Convierte las claves en una lista de pares, copiando cada una para que el llamante no pueda alterarla después.
  const lista = Object.entries(claves).map(([kid, clave]) => {
    // Cada identificador y cada clave deben ser válidos.
    if (!FORMATO_KID.test(kid) || !esClaveValida(clave)) throw new TypeError('Configuración de token de cotización incompleta.');
    // Conserva una copia propia de la clave.
    return [kid, Uint8Array.from(clave)];
  });
  // La clave activa debe estar entre las conocidas.
  const activa = lista.find(([kid]) => kid === kidActivo);
  // Sin clave activa no se puede firmar.
  if (activa === undefined) throw new TypeError('Configuración de token de cotización incompleta.');

  // Firma una carga coherente y devuelve el token de dos partes.
  function firmar(carga) {
    // Añade la versión y el identificador de clave al final, para que la carga recibida no pueda imponerlos.
    const completa = { ...carga, v: VERSION_TOKEN, kid: kidActivo };
    // Un token incoherente nunca se emite.
    if (comprobarCoherenciaCarga(completa) !== null) throw new TypeError('Carga de cotización no válida.');
    // Codifica la carga en JSON y luego en base64url.
    const parteCarga = Buffer.from(JSON.stringify(completa), 'utf8').toString('base64url');
    // Firma la primera parte con la clave activa.
    const parteFirma = calcularFirma(activa[1], parteCarga).toString('base64url');
    // Une las dos partes con un punto.
    const token = `${parteCarga}.${parteFirma}`;
    // Un token demasiado largo no puede viajar en el cuerpo permitido.
    if (token.length > LONGITUD_MAXIMA_TOKEN) throw new TypeError('Token de cotización demasiado largo.');
    // Entrega el token.
    return token;
  }

  // Verifica integridad y coherencia; opciones: idUsuario (titular esperado), ahoraSegundos (rechaza iat futuro) y topeSegundos.
  function verificar(token, { idUsuario, ahoraSegundos, topeSegundos } = {}) {
    // Un valor que no sea texto o exceda el tope no se examina más.
    if (typeof token !== 'string' || token.length < 3 || token.length > LONGITUD_MAXIMA_TOKEN) return { valido: false, motivo: 'formato' };
    // Separa por punto: deben resultar exactamente dos partes.
    const partes = token.split('.');
    // Más o menos de dos partes (por ejemplo un token con cabecera) se rechaza.
    if (partes.length !== 2) return { valido: false, motivo: 'numero_de_partes' };
    // Extrae ambas partes.
    const [parteCarga, parteFirma] = partes;
    // Ninguna parte puede estar vacía y ambas deben ser base64url sin relleno.
    if (!BASE64URL.test(parteCarga) || !BASE64URL.test(parteFirma)) return { valido: false, motivo: 'codificacion' };
    // Decodifica la firma recibida.
    const firma = Buffer.from(parteFirma, 'base64url');
    // La firma debe medir 32 bytes y ser la codificación canónica, para impedir variantes del mismo valor.
    if (firma.length !== BYTES_FIRMA || firma.toString('base64url') !== parteFirma) return { valido: false, motivo: 'firma_mal_formada' };
    // Recordará qué clave validó la firma.
    let kidCoincidente = null;
    // Prueba todas las claves sin cortar al primer acierto, para que el tiempo no dependa de cuál coincide.
    for (const [kid, clave] of lista) {
      // Compara en tiempo constante la firma esperada con la recibida.
      if (timingSafeEqual(calcularFirma(clave, parteCarga), firma)) kidCoincidente = kid;
    }
    // Ninguna clave validó la firma: el token está alterado o es de otra clave.
    if (kidCoincidente === null) return { valido: false, motivo: 'firma_invalida' };
    // Solo ahora, con la firma comprobada, se interpreta la carga.
    let carga;
    // Protege la decodificación y el análisis del JSON.
    try {
      // Decodifica los bytes de la carga.
      const bytes = Buffer.from(parteCarga, 'base64url');
      // Exige la codificación canónica de la carga.
      if (bytes.toString('base64url') !== parteCarga) return { valido: false, motivo: 'carga_mal_formada' };
      // Interpreta el texto UTF-8 como JSON.
      carga = JSON.parse(DECODIFICADOR.decode(bytes));
    } catch { // No conserva el error, que podría contener fragmentos de la carga.
      // Una carga ilegible invalida el token.
      return { valido: false, motivo: 'carga_mal_formada' };
    }
    // Comprueba la coherencia interna con un motivo fijo.
    const incoherencia = comprobarCoherenciaCarga(carga);
    // Cualquier incoherencia invalida el token.
    if (incoherencia !== null) return { valido: false, motivo: incoherencia };
    // La clave que validó la firma debe ser la declarada en la carga.
    if (carga.kid !== kidCoincidente) return { valido: false, motivo: 'kid_incoherente' };
    // Si se indica el titular esperado, debe coincidir con el sujeto firmado.
    if (idUsuario !== undefined && carga.sub !== idUsuario) return { valido: false, motivo: 'titular_distinto' };
    // Si se indica el instante actual, un token emitido en el futuro se rechaza (sin tolerancia).
    if (ahoraSegundos !== undefined && carga.iat > ahoraSegundos) return { valido: false, motivo: 'emision_futura' };
    // Si se indica el tope técnico, una vigencia mayor se rechaza aunque la firma sea correcta.
    if (topeSegundos !== undefined && carga.exp - carga.iat > topeSegundos) return { valido: false, motivo: 'duracion_sobre_el_tope' };
    // Entrega la carga congelada para que nadie la modifique después de verificarla.
    return { valido: true, carga: Object.freeze({ ...carga, lineas: Object.freeze(carga.lineas.map((linea) => Object.freeze({ ...linea }))) }) };
  }

  // Expone solo las dos operaciones.
  return Object.freeze({ firmar, verificar });
}

// Indica si una cotización sigue vigente: lo está mientras el instante sea menor que exp; en exp y después, está caducada.
export function estaVigente(carga, ahoraSegundos) {
  // Un instante que no sea entero no puede evaluarse y se trata como caducada (falla cerrado).
  if (!Number.isSafeInteger(ahoraSegundos)) return false;
  // Intervalo semiabierto: exp ya no es vigente.
  return ahoraSegundos < carga.exp;
}
