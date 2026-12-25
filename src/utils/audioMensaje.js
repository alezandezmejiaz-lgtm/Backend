export const MAXIMO_BYTES_AUDIO = 5 * 1024 * 1024;
export const MAXIMO_DURACION_MS = 60000;

const FORMATO_DURACION = /^[1-9][0-9]{0,8}$/;

const ascii = (buffer, desde, hasta) => buffer.subarray(desde, hasta).toString('latin1');

export function detectarTipoAudio(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) return 'webm';
  if (ascii(buffer, 0, 4) === 'OggS') return 'ogg';
  if (ascii(buffer, 4, 8) === 'ftyp') return 'mp4';
  if (ascii(buffer, 0, 4) === 'RIFF' && ascii(buffer, 8, 12) === 'WAVE') return 'wav';
  if (ascii(buffer, 0, 3) === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0 && (buffer[1] & 0x18) !== 0x08 && (buffer[1] & 0x06) !== 0x00)) return 'mpeg';
  return null;
}

export function leerDuracionMs(valor) {
  if (typeof valor !== 'string' || !FORMATO_DURACION.test(valor)) return null;
  return Number(valor);
}
