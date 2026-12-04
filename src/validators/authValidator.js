// RF-002, RF-003 y RF-005.
import { validationError } from '../utils/errors.js';
import { BCRYPT_MAX_BYTES, isHashablePassword } from '../utils/passwordHash.js';
import { objectWith, text } from './common.js';

export const PASSWORD_MIN_LENGTH = 8;

function email(value) {
  const clean = text(value, 'correo', { max: 150 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) throw validationError('correo', 'Formato de correo no válido.');
  return clean;
}

function phone(value) {
  const clean = text(value, 'telefono', { max: 20 });
  if (!/^\+?[\d -]+$/.test(clean) || clean.replace(/\D/g, '').length < 7) {
    throw validationError('telefono', 'Formato de teléfono no válido.');
  }
  return clean;
}

function birthDate(value) {
  const valid =
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().startsWith(value) &&
    value >= '1900-01-01';
  if (!valid) throw validationError('fechaNacimiento', 'Use una fecha válida con formato AAAA-MM-DD.');
  return value;
}

export function registration(body) {
  const input = objectWith(body, [
    'nombreCompleto',
    'correo',
    'telefono',
    'password',
    'fechaNacimiento',
    'aceptaTerminos'
  ]);

  const data = {
    nombreCompleto: text(input.nombreCompleto, 'nombreCompleto', { min: 3, max: 150 }),
    correo: email(input.correo),
    telefono: phone(input.telefono),
    fechaNacimiento: birthDate(input.fechaNacimiento)
  };

  if (!isHashablePassword(input.password) || input.password.length < PASSWORD_MIN_LENGTH) {
    throw validationError(
      'password',
      `Debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres y no superar ${BCRYPT_MAX_BYTES} bytes.`
    );
  }
  if (input.aceptaTerminos !== true) {
    throw validationError('aceptaTerminos', 'Debe aceptar los términos y condiciones.');
  }

  return { ...data, password: input.password };
}

export function credentials(body) {
  const input = objectWith(body, ['correo', 'password']);
  const correo = email(input.correo);
  if (typeof input.password !== 'string' || input.password.length === 0) {
    throw validationError('password', 'La contraseña es obligatoria.');
  }
  return { correo, password: input.password };
}
