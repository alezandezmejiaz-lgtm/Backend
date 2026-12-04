// Pruebas contra el Backend real (`src/server.js`) configurado con `.env`. No imprimen credenciales
// ni tokens.
// - RUN_LIVE_TEST=1: arranque, CORS, login y consultas. No escribe en la base.
// - RUN_RESTART_TEST=1: revocación tras reiniciar. CONFIRMA dos filas `sesion_cerrada` en
//   `auditorias` por ejecución, que no deben borrarse.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';

const DATABASE = 'licoreria_junin_currinchero_v32';
const root = fileURLToPath(new URL('..', import.meta.url));
const ENV_FILE = new URL('../.env', import.meta.url);
const CREDENTIALS = new URL('../.env.admin-prueba', import.meta.url);

const skipUnless = (flag) =>
  process.env[flag] !== '1'
    ? `defina ${flag}=1`
    : !existsSync(CREDENTIALS) && 'ejecute npm run provision:prueba';

let backend;

const freePort = () =>
  new Promise((resolve) => {
    const probe = createServer().listen(0, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

// La configuración se toma de `.env`: se retiran las variables heredadas que pudieran sustituirla.
async function start() {
  assert.ok(parse(readFileSync(ENV_FILE)).DB_NAME === DATABASE, `.env debe apuntar a ${DATABASE}`);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(DB_|JWT_|CORS_|PORT$|NODE_ENV$)/.test(name))
  );
  const port = await freePort();
  const child = spawn(process.execPath, ['src/server.js'], { cwd: root, env: { ...env, PORT: String(port) } });
  backend = { child, url: `http://127.0.0.1:${port}/api`, output: '' };

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('El Backend no inició a tiempo')), 30000);
    const read = (chunk) => {
      backend.output += chunk;
      if (backend.output.includes('Servidor ejecutandose')) {
        clearTimeout(timeout);
        resolve();
      }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('exit', () => {
      clearTimeout(timeout);
      reject(new Error('El Backend terminó durante el arranque'));
    });
  });
  return backend;
}

async function stop() {
  const { child, output } = backend;
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
  }
  assert.ok(!/Error|deshabilitada/.test(output), 'el Backend registró errores o avisos');
}

const call = async (method, path, { token, body, headers = {} } = {}) => {
  const response = await fetch(backend.url + path, {
    method,
    headers: {
      ...headers,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
};

async function loginAdmin(headers) {
  const stored = parse(readFileSync(CREDENTIALS));
  const res = await call('POST', '/auth/login', {
    headers,
    body: { correo: stored.ADMIN_PRUEBA_CORREO, password: stored.ADMIN_PRUEBA_PASSWORD }
  });
  assert.equal(res.status, 200);
  return res.body.token;
}

after(() => backend?.child.kill());

describe('Backend real de solo lectura', { skip: skipUnless('RUN_LIVE_TEST') }, () => {
  it('arranca con .env y atiende a los orígenes locales', async () => {
    await start();
    const headers = { Origin: 'http://localhost:4200' };
    assert.equal((await call('GET', '/health', { headers })).status, 200);

    const preflight = (origin) =>
      call('OPTIONS', '/auth/login', {
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' }
      });
    for (const origin of ['http://localhost:4200', 'http://localhost:4201', 'https://localhost']) {
      assert.equal((await preflight(origin)).headers.get('access-control-allow-origin'), origin);
    }
    assert.equal((await preflight('https://sitio.example.test')).headers.get('access-control-allow-origin'), null);

    const token = await loginAdmin(headers);
    for (const path of [
      '/auth/yo',
      '/catalogo/categorias',
      '/catalogo/productos',
      '/admin/usuarios',
      '/admin/categorias',
      '/admin/productos',
      '/admin/inventario'
    ]) {
      const res = await call('GET', path, { token, headers });
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('access-control-allow-origin'), headers.Origin, path);
    }
    await stop();
  });
});

describe('revocación tras reiniciar el Backend (RF-011)', { skip: skipUnless('RUN_RESTART_TEST') }, () => {
  it('un token cerrado sigue revocado en un proceso nuevo y el otro sigue vigente', async () => {
    const first = await start();
    const closed = await loginAdmin();
    const open = await loginAdmin();
    assert.equal((await call('POST', '/auth/logout', { token: closed })).status, 204);
    assert.equal((await call('GET', '/auth/yo', { token: closed })).status, 401);
    await stop();

    const second = await start();
    assert.notEqual(second.child.pid, first.child.pid);
    assert.equal((await call('GET', '/auth/yo', { token: closed })).status, 401);
    assert.equal((await call('GET', '/admin/usuarios', { token: closed })).status, 401);
    assert.equal((await call('GET', '/admin/usuarios', { token: open })).status, 200);

    // No queda ningún token de prueba vigente.
    assert.equal((await call('POST', '/auth/logout', { token: open })).status, 204);
    assert.equal((await call('GET', '/auth/yo', { token: open })).status, 401);
    await stop();
  });
});
