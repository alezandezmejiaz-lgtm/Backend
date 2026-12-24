import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, open, readFile, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

export const MAXIMO_BYTES_COMPROBANTE = 5 * 1024 * 1024;
export const TIPOS_COMPROBANTE = Object.freeze({
  jpeg: Object.freeze({ mime: 'image/jpeg', extension: 'jpg' }),
  png: Object.freeze({ mime: 'image/png', extension: 'png' }),
  pdf: Object.freeze({ mime: 'application/pdf', extension: 'pdf' })
});

const FIRMA_JPEG = [0xff, 0xd8, 0xff];
const FIRMA_PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const FIRMA_PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];
const NOMBRE_ARCHIVO = /^[a-f0-9]{48}\.(jpg|png|pdf)$/;

const empieza = (contenido, firma) => contenido.length >= firma.length && firma.every((byte, indice) => contenido[indice] === byte);

export function detectarTipoComprobante(contenido) {
  if (!Buffer.isBuffer(contenido) && !(contenido instanceof Uint8Array)) return null;
  if (empieza(contenido, FIRMA_JPEG)) return TIPOS_COMPROBANTE.jpeg;
  if (empieza(contenido, FIRMA_PNG)) return TIPOS_COMPROBANTE.png;
  if (empieza(contenido, FIRMA_PDF)) return TIPOS_COMPROBANTE.pdf;
  return null;
}

export class ErrorAlmacenComprobante extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación del almacén de comprobantes.');
    this.name = 'ErrorAlmacenComprobante';
    this.codigo = codigo;
  }
}

export function crearAlmacenComprobantes({ directorio, generarBytes = randomBytes } = {}) {
  if (typeof directorio !== 'string' || directorio.trim() === '' || directorio.includes('\0') || !path.isAbsolute(directorio) || typeof generarBytes !== 'function') throw new TypeError('Dependencias del almacén de comprobantes incompletas.');
  const base = path.resolve(directorio);

  async function disponible() {
    try {
      const informacion = await stat(base);
      if (!informacion.isDirectory()) return false;
      await access(base, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  async function guardar(contenido) {
    const tipo = detectarTipoComprobante(contenido);
    if (tipo === null) throw new ErrorAlmacenComprobante('tipo_no_permitido');
    if (contenido.length > MAXIMO_BYTES_COMPROBANTE) throw new ErrorAlmacenComprobante('archivo_demasiado_grande');
    const referencia = `${Buffer.from(generarBytes(24)).toString('hex')}.${tipo.extension}`;
    if (!NOMBRE_ARCHIVO.test(referencia)) throw new ErrorAlmacenComprobante('nombre_invalido');
    const ruta = path.join(base, referencia);
    let manejador = null;
    try {
      manejador = await open(ruta, 'wx', 0o600);
    } catch {
      throw new ErrorAlmacenComprobante('escritura_fallida');
    }
    try {
      await manejador.writeFile(contenido);
      await manejador.sync();
      await manejador.close();
      manejador = null;
      return { referencia, tipo: tipo.mime };
    } catch {
      if (manejador !== null) await manejador.close().catch(() => {});
      await unlink(ruta).catch(() => {});
      throw new ErrorAlmacenComprobante('escritura_fallida');
    }
  }

  async function descartarPreparado(referencia) {
    if (typeof referencia !== 'string' || !NOMBRE_ARCHIVO.test(referencia)) return false;
    try {
      await unlink(path.join(base, referencia));
      return true;
    } catch {
      return false;
    }
  }

  async function leer(referencia) {
    if (typeof referencia !== 'string' || !NOMBRE_ARCHIVO.test(referencia)) return null;
    const ruta = path.join(base, referencia);
    if (path.dirname(ruta) !== base) return null;
    try {
      const informacion = await lstat(ruta);
      if (!informacion.isFile() || informacion.size === 0 || informacion.size > MAXIMO_BYTES_COMPROBANTE) return null;
      return await readFile(ruta);
    } catch {
      return null;
    }
  }

  return Object.freeze({ disponible, guardar, descartarPreparado, leer });
}

export function crearAlmacenDesdeEntorno(entorno = process.env) {
  const directorio = entorno?.COMPROBANTES_DIR;
  if (typeof directorio !== 'string' || directorio.trim() === '') return undefined;
  try {
    return crearAlmacenComprobantes({ directorio });
  } catch {
    return undefined;
  }
}
