import multer from 'multer';

import { MAXIMO_BYTES_COMPROBANTE } from '../services/comprobanteAlmacenService.js';

export const CAMPO_COMPROBANTE = 'comprobante';
export const LIMITES_MULTIPART = Object.freeze({
  fileSize: MAXIMO_BYTES_COMPROBANTE,
  files: 1,
  fields: 6,
  parts: 7,
  fieldSize: 8192,
  fieldNameSize: 50,
  headerPairs: 20
});

export function errorDeMultipart(error) {
  if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') return { estado: 413, codigo: 'archivo_demasiado_grande' };
  return { estado: 400, codigo: 'entrada_invalida' };
}

export function crearRecibirComprobante({ limites = LIMITES_MULTIPART } = {}) {
  const subir = multer({ storage: multer.memoryStorage(), limits: limites }).single(CAMPO_COMPROBANTE);
  return (req, res, next) => {
    subir(req, res, (error) => {
      if (error) return next(errorDeMultipart(error));
      return next();
    });
  };
}
