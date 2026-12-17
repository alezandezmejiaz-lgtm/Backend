// TSK-086 (4.2.2, incremento 1). Derivación de pedidos.codigo desde el titular y la cotización (DP-37 = U1, contrato 4.1.3 §5.1).
// Una cotización origina como máximo un pedido: el código es determinista y opaco. Lo reutilizará E1 en el incremento 2.
// No lee configuración, no consulta la base y no registra la clave.

// Primitiva HMAC de Node.
import { createHmac } from 'node:crypto';
// Validación del identificador BIGINT en texto.
import { esIdentificadorValido } from './identificador.js';

// Longitud mínima de la clave: 32 bytes, igual que el resto de claves del Backend.
const BYTES_MINIMOS_CLAVE = 32;
// Forma del identificador de cotización: 16 bytes aleatorios en base64url, es decir 22 caracteres.
export const FORMATO_ID_COTIZACION = /^[A-Za-z0-9_-]{22}$/;

// Devuelve "PED-" seguido de 36 caracteres hexadecimales: 40 en total, el máximo de pedidos.codigo (VARCHAR(40)).
export function derivarCodigoPedido({ clave, idUsuario, idCotizacion } = {}) {
  // La clave debe ser binaria y de al menos 256 bits; no existe valor por defecto.
  if (!(clave instanceof Uint8Array) || clave.byteLength < BYTES_MINIMOS_CLAVE) throw new TypeError('Clave de código de pedido no válida.');
  // El titular debe ser un identificador canónico para que dos titulares nunca compartan mensaje.
  if (!esIdentificadorValido(idUsuario)) throw new TypeError('Titular no válido.');
  // El identificador de cotización debe tener la forma emitida por el servidor.
  if (typeof idCotizacion !== 'string' || !FORMATO_ID_COTIZACION.test(idCotizacion)) throw new TypeError('Cotización no válida.');
  // Calcula el HMAC-SHA-256 del titular y la cotización separados por dos puntos, y lo expresa en hexadecimal.
  const hexadecimal = createHmac('sha256', clave).update(`${idUsuario}:${idCotizacion}`, 'utf8').digest('hex');
  // Trunca a 36 caracteres (144 bits) para que el código completo quepa en 40.
  return `PED-${hexadecimal.slice(0, 36)}`;
}
