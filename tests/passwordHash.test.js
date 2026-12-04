// Pruebas aisladas de RNF-008. No requieren MySQL ni variables de entorno.
// Todas las contraseñas son ficticias.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import bcrypt from 'bcrypt';

import {
  BCRYPT_COST,
  BCRYPT_MAX_BYTES,
  hashPassword,
  isHashablePassword,
  verifyPassword
} from '../src/utils/passwordHash.js';

const PASSWORD = 'Clave-Ficticia-123';

describe('passwordHash (RNF-008)', () => {
  it('genera un hash bcrypt con el costo configurado y sin texto plano', async () => {
    const hash = await hashPassword(PASSWORD);

    assert.equal(hash.length, 60);
    assert.ok(hash.startsWith('$2b$12$'));
    assert.equal(bcrypt.getRounds(hash), BCRYPT_COST);
    assert.ok(!hash.includes(PASSWORD));
  });

  it('produce hashes distintos para la misma contraseña y ambos verifican', async () => {
    const first = await hashPassword(PASSWORD);
    const second = await hashPassword(PASSWORD);

    assert.notEqual(first, second);
    assert.equal(await verifyPassword(PASSWORD, first), true);
    assert.equal(await verifyPassword(PASSWORD, second), true);
  });

  it('rechaza una contraseña incorrecta', async () => {
    const hash = await hashPassword(PASSWORD);

    assert.equal(await verifyPassword('Clave-Incorrecta-123', hash), false);
    assert.equal(await verifyPassword(PASSWORD.toLowerCase(), hash), false);
  });

  it('acepta exactamente 72 bytes y rechaza 73', async () => {
    const limit = 'a'.repeat(BCRYPT_MAX_BYTES);
    const hash = await hashPassword(limit);

    assert.equal(await verifyPassword(limit, hash), true);
    await assert.rejects(hashPassword(`${limit}b`), RangeError);
    // Sin la validación, bcrypt truncaría y esta entrada coincidiría.
    assert.equal(await verifyPassword(`${limit}b`, hash), false);
  });

  it('mide el límite en bytes UTF-8 y no en caracteres', async () => {
    assert.equal(isHashablePassword('ñ'.repeat(36)), true);
    assert.equal(isHashablePassword('ñ'.repeat(37)), false);
    await assert.rejects(hashPassword('ñ'.repeat(37)), RangeError);
  });

  it('rechaza entradas vacías o que no son texto', async () => {
    const hash = await hashPassword(PASSWORD);

    for (const value of ['', undefined, null, 12345678, {}, Buffer.from(PASSWORD)]) {
      await assert.rejects(hashPassword(value), RangeError);
      assert.equal(await verifyPassword(value, hash), false);
    }
  });

  it('devuelve false ante un hash ausente, mal formado o en texto plano', async () => {
    for (const stored of [undefined, null, '', PASSWORD, '$2b$12$incompleto']) {
      assert.equal(await verifyPassword(PASSWORD, stored), false);
    }
  });

  it('no incluye la contraseña en el mensaje de error', async () => {
    const tooLong = 'SecretoFicticio'.repeat(6);

    await assert.rejects(hashPassword(tooLong), (error) => {
      assert.ok(!error.message.includes('SecretoFicticio'));
      return true;
    });
  });
});
