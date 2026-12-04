import { AppError } from '../utils/errors.js';
import { describeError } from '../utils/safeError.js';

export function routeNotFound(req, res) {
  res.status(404).json({ error: { codigo: 'NO_ENCONTRADO', mensaje: 'Recurso no encontrado.' } });
}

// RNF-018: no se registran cuerpos, tokens ni mensajes de la base (pueden contener datos personales).
export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);

  if (error instanceof AppError) {
    return res.status(error.status).json({
      error: { codigo: error.code, mensaje: error.message, detalles: error.details }
    });
  }

  if (error.type && error.status >= 400 && error.status < 500) {
    return res.status(error.status).json({
      error: { codigo: 'SOLICITUD_NO_VALIDA', mensaje: 'No se pudo leer la solicitud.' }
    });
  }

  console.error('Error interno:', describeError(error));
  return res.status(500).json({ error: { codigo: 'ERROR_INTERNO', mensaje: 'Ocurrió un error interno.' } });
}
