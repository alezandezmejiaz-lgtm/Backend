// RNF-008: las contraseñas se almacenan solo como hash bcrypt (usuarios.password_hash).
// Este componente no registra, no persiste ni incluye contraseñas o hashes en errores.
import bcrypt from 'bcrypt';

export const BCRYPT_COST = 12;
export const BCRYPT_MAX_BYTES = 72;

const BCRYPT_HASH_PATTERN = /^\$2[ab]\$(?:0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/;

// bcrypt ignora en silencio lo que exceda de 72 bytes: se mide en UTF-8, no en caracteres.
export function isHashablePassword(password) {
  return (
    typeof password === 'string' &&
    password.length > 0 &&
    Buffer.byteLength(password, 'utf8') <= BCRYPT_MAX_BYTES
  );
}

export async function hashPassword(password) {
  if (!isHashablePassword(password)) {
    throw new RangeError(
      `La contraseña debe ser un texto no vacío de máximo ${BCRYPT_MAX_BYTES} bytes en UTF-8.`
    );
  }

  return bcrypt.hash(password, BCRYPT_COST);
}

export async function verifyPassword(password, passwordHash) {
  // Rechazar antes de comparar evita que una entrada larga coincida por truncamiento.
  if (
    !isHashablePassword(password) ||
    typeof passwordHash !== 'string' ||
    !BCRYPT_HASH_PATTERN.test(passwordHash)
  ) {
    return false;
  }

  return bcrypt.compare(password, passwordHash);
}
