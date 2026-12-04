// RNF-018: los registros no deben revelar detalles sensibles. No requiere ni contacta MySQL.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { errorHandler } from '../src/middlewares/errorHandler.js';
import { describeError } from '../src/utils/safeError.js';

const SENSITIVE = 'dato-sensible-ficticio';

function sensitiveError() {
  const error = new Error(`Access denied for user '${SENSITIVE}'`);
  error.name = 'SequelizeAccessDeniedError';
  error.parent = { code: 'ER_ACCESS_DENIED_ERROR', sql: SENSITIVE };
  return error;
}

describe('registro seguro de errores', () => {
  it('conserva solo el tipo y el código técnico', () => {
    assert.equal(describeError(sensitiveError()), 'SequelizeAccessDeniedError (ER_ACCESS_DENIED_ERROR)');
    assert.equal(describeError(Object.assign(new Error(SENSITIVE), { code: 'EADDRINUSE' })), 'Error (EADDRINUSE)');
  });

  it('descarta nombres y códigos con formato inesperado', () => {
    const error = { name: `Error ${SENSITIVE}`, code: SENSITIVE, parent: { code: `ER ${SENSITIVE}` } };
    assert.equal(describeError(error), 'Error');
    for (const value of [undefined, null, SENSITIVE, 42]) assert.equal(describeError(value), 'Error');
  });

  it('el manejador HTTP no registra ni responde el mensaje del error', (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    let payload;
    const res = {
      headersSent: false,
      status() {
        return this;
      },
      json(body) {
        payload = body;
      }
    };

    errorHandler(sensitiveError(), {}, res, () => {});

    assert.equal(logged.mock.callCount(), 1);
    assert.ok(!logged.mock.calls[0].arguments.join(' ').includes(SENSITIVE));
    assert.ok(!JSON.stringify(payload).includes(SENSITIVE));
  });

  it('server.js no imprime detalles cuando falla la conexión', async () => {
    // Puerto 1 local: la conexión se rechaza sin llegar a ningún servidor MySQL.
    const env = {
      ...process.env,
      DB_HOST: '127.0.0.1',
      DB_PORT: '1',
      DB_NAME: `${SENSITIVE}-base`,
      DB_USER: `${SENSITIVE}-usuario`,
      DB_PASSWORD: `${SENSITIVE}-clave`
    };
    const server = fileURLToPath(new URL('../src/server.js', import.meta.url));

    const { code, output } = await new Promise((resolve) => {
      execFile(process.execPath, [server], { env, timeout: 30000 }, (error, stdout, stderr) => {
        resolve({ code: error?.code, output: stdout + stderr });
      });
    });

    assert.equal(code, 1);
    assert.match(output, /Error al iniciar el servidor: SequelizeConnectionRefusedError \(ECONNREFUSED\)/);
    assert.ok(!output.includes(SENSITIVE));
    assert.ok(!output.includes('127.0.0.1'));
  });
});
