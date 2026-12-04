// RF-003 y RF-234: validación estricta en el servidor.
import { validationError } from '../utils/errors.js';

export const MAX_INT = 2147483647;

// Rechaza cuerpos que no sean objetos y cualquier campo no previsto (p. ej. `rol` o `estado`).
export function objectWith(input, allowed) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw validationError('cuerpo', 'Se esperaba un objeto JSON.');
  }
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw validationError(key.slice(0, 50), 'Campo no permitido.');
  }
  return input;
}

export function text(value, field, { min = 1, max }) {
  if (typeof value !== 'string') throw validationError(field, 'Debe ser un texto.');
  const clean = value.trim();
  if (clean.length < min || clean.length > max) {
    throw validationError(field, `Debe tener entre ${min} y ${max} caracteres.`);
  }
  return clean;
}

export function optionalText(value, field, { max }) {
  if (value === null || value === '') return null;
  return text(value, field, { max });
}

export function integer(value, field, { min = 0, max = MAX_INT } = {}) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw validationError(field, `Debe ser un número entero entre ${min} y ${max}.`);
  }
  return value;
}

export function boolean(value, field) {
  if (typeof value !== 'boolean') throw validationError(field, 'Debe ser verdadero o falso.');
  return value;
}

export function id(value, field = 'id') {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value)) return Number(value);
  throw validationError(field, 'Identificador no válido.');
}

export function oneOf(value, field, options) {
  if (!options.includes(value)) throw validationError(field, `Valores permitidos: ${options.join(', ')}.`);
  return value;
}

export function httpsUrl(value, field) {
  if (value === null || value === '') return null;
  const clean = text(value, field, { max: 500 });
  if (!URL.canParse(clean) || new URL(clean).protocol !== 'https:') {
    throw validationError(field, 'Debe ser una URL https.');
  }
  return clean;
}

export function pagination(query) {
  const read = (value, field, fallback, max) => {
    if (value === undefined) return fallback;
    const number = id(value, field);
    if (number > max) throw validationError(field, `El máximo es ${max}.`);
    return number;
  };
  return {
    pagina: read(query.pagina, 'pagina', 1, 100000),
    limite: read(query.limite, 'limite', 20, 100)
  };
}
