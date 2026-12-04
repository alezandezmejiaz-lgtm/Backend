export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const validationError = (field, message) =>
  new AppError(400, 'VALIDACION', 'Los datos enviados no son válidos.', [{ campo: field, mensaje: message }]);

export const notFound = (message) => new AppError(404, 'NO_ENCONTRADO', message);
