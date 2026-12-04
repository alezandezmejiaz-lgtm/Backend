// CORS con lista cerrada de orígenes. No requiere ni contacta MySQL.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { LOCAL_ORIGINS, loadCorsOptions } from '../src/config/cors.js';
import { createApp } from '../src/createApp.js';

const LOCAL = Object.freeze({ NODE_ENV: 'development', DB_HOST: 'localhost' });

describe('CORS (integración local de Frontend y AdminWeb)', () => {
  let server;
  let url;

  before(async () => {
    const authService = {
      login: async () => ({}),
      authenticate: async () => ({ id: 1, rol: 'Usuario' })
    };
    server = createApp({ authService }, { corsOptions: loadCorsOptions(LOCAL) }).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    url = `http://127.0.0.1:${server.address().port}/api`;
  });

  after(() => server?.close());

  const preflight = (origin, path = '/admin/productos/1', method = 'PATCH') =>
    fetch(url + path, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': 'authorization,content-type'
      }
    });

  it('responde la consulta previa de cada origen local sin exigir sesión', async () => {
    for (const origin of LOCAL_ORIGINS) {
      const res = await preflight(origin);
      assert.equal(res.status, 204, origin);
      assert.equal(res.headers.get('access-control-allow-origin'), origin);
      assert.equal(res.headers.get('access-control-allow-methods'), 'GET,POST,PATCH,DELETE');
      assert.equal(res.headers.get('access-control-allow-headers'), 'Authorization,Content-Type');
      assert.equal(res.headers.get('access-control-allow-credentials'), null);
    }
  });

  it('no autoriza otros orígenes', async () => {
    for (const origin of [
      'https://sitio.example.test',
      'http://localhost:9999',
      'http://localhost:4200.example.test',
      'http://localhost',
      'null'
    ]) {
      assert.equal((await preflight(origin)).headers.get('access-control-allow-origin'), null, origin);
      const res = await fetch(`${url}/health`, { headers: { Origin: origin } });
      assert.equal(res.headers.get('access-control-allow-origin'), null, origin);
    }
  });

  it('permite leer los errores y Retry-After desde un origen autorizado', async () => {
    const origin = 'http://localhost:4200';
    const res = await fetch(`${url}/auth/yo`, { headers: { Origin: origin } });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get('access-control-allow-origin'), origin);
    assert.equal(res.headers.get('access-control-expose-headers'), 'Retry-After');
    assert.match(res.headers.get('vary'), /Origin/);
  });

  it('sin entorno local autorizado ni CORS_ORIGINS no permite ningún origen', () => {
    for (const env of [{}, { NODE_ENV: 'production', DB_HOST: 'localhost' }, { NODE_ENV: 'development' }]) {
      assert.deepEqual(loadCorsOptions(env).origin, []);
    }
  });

  it('CORS_ORIGINS reemplaza la lista y descarta comodines y valores mal formados', () => {
    const CORS_ORIGINS =
      ' https://app.example.test , *, null, http://localhost:4300/, https://a.example.test/ruta, ftp://x.test,';
    assert.deepEqual(loadCorsOptions({ ...LOCAL, CORS_ORIGINS }).origin, ['https://app.example.test']);
    assert.deepEqual(loadCorsOptions({ ...LOCAL, CORS_ORIGINS: '*' }).origin, []);
  });
});
