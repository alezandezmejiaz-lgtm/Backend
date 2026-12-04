// Pruebas HTTP de autenticación, RBAC y reglas de inventario con repositorios en memoria.
// No requieren MySQL. Todos los datos y secretos son ficticios.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';

import { loadAuthConfig } from '../src/config/auth.js';
import { createApp } from '../src/createApp.js';
import { createAuthService, isOfAge } from '../src/services/authService.js';
import { createCategoriaService } from '../src/services/categoriaService.js';
import { createInventarioService } from '../src/services/inventarioService.js';
import { createPermisoService } from '../src/services/permisoService.js';
import { createProductoService } from '../src/services/productoService.js';
import { createUsuarioService } from '../src/services/usuarioService.js';

const SECRET = 'secreto-ficticio-solo-para-pruebas-0123456789';
const PASSWORD = 'Clave-Ficticia-123';

const validRegistration = (changes = {}) => ({
  nombreCompleto: 'Persona De Prueba',
  correo: 'prueba@example.test',
  telefono: '0990000000',
  password: PASSWORD,
  fechaNacimiento: '1990-05-10',
  aceptaTerminos: true,
  ...changes
});

let users;
let audits;
let inventory;
let movements;
let searches;
let revoked;
let versions;
let userQueries;

const roles = { 1: 'Administrador', 2: 'Usuario' };
const withRole = (user) => user && { ...user, rol: { nombre: roles[user.idRol] } };

const repositories = {
  usuarios: {
    findRoleByName: async (nombre) => ({ id: nombre === 'Usuario' ? 2 : 1 }),
    findByEmail: async (correo) => withRole(users.find((u) => u.correo === correo)),
    findById: async (id) => withRole(users.find((u) => u.id === id)),
    create: async (data) => {
      const user = { id: users.length + 1, ...data };
      users.push(user);
      return user;
    },
    list: async (filters) => {
      userQueries.push(filters);
      return { rows: users.map(withRole), count: users.length };
    },
    lockById: async (id) => users.find((u) => u.id === id) ?? null,
    updateStatus: async (user, estado) => Object.assign(user, { estado })
  },
  auditorias: { create: async (entry) => audits.push(entry) },
  sesiones: {
    isRevoked: async (idUsuario, jti) => revoked.has(`${idUsuario}:${jti}`),
    revoke: async ({ idUsuario, jti }) => revoked.add(`${idUsuario}:${jti}`),
    version: async (idUsuario) => versions.get(idUsuario) ?? 0,
    invalidate: async (idUsuario) => versions.set(idUsuario, (versions.get(idUsuario) ?? 0) + 1)
  },
  categorias: {
    listActive: async () => [{ id: 1, nombre: 'Cervezas' }],
    listWithProductCount: async () => [],
    findById: async () => null
  },
  productos: {
    search: async (filters) => {
      searches.push(filters);
      return { rows: [], count: 0 };
    },
    findDetail: async () => null,
    findById: async () => null
  },
  inventarios: {
    list: async () => ({ rows: [], count: 0 }),
    listMovements: async () => ({ rows: [], count: 0 }),
    findByProduct: async (idProducto) => (idProducto === inventory.idProducto ? inventory : null),
    update: async (row, changes) => Object.assign(row, changes),
    createMovement: async (data) => {
      const movement = { id: movements.length + 1, fecha: new Date(), ...data };
      movements.push(movement);
      return movement;
    }
  }
};

const runInTransaction = (work) => work({});

// Entorno autorizado para la revocación provisional.
const LOCAL = Object.freeze({ NODE_ENV: 'test', DB_HOST: 'localhost' });

function buildApp(env = { ...LOCAL, JWT_SECRET: SECRET }, appOptions, overrides = {}) {
  const deps = { ...repositories, runInTransaction, ...overrides };
  return createApp(
    {
      authService: createAuthService({ ...deps, config: loadAuthConfig(env) }),
      categoriaService: createCategoriaService(deps),
      productoService: createProductoService(deps),
      inventarioService: createInventarioService(deps),
      usuarioService: createUsuarioService(deps),
      ...(deps.permisos ? { permisoService: createPermisoService(deps) } : {})
    },
    appOptions
  );
}

// Doble de pruebas: simula un permiso concedido para ejercitar las reglas posteriores.
// La aplicación real no pasa ninguna política y deniega toda la administración.
const grantForTests = { authorizeAdmin: () => true };

let server;
let baseUrl;

async function listen(app) {
  const instance = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => instance.once('listening', resolve));
  return { instance, url: `http://127.0.0.1:${instance.address().port}` };
}

async function call(method, path, { body, token, url = baseUrl, raw } = {}) {
  const response = await fetch(url + path, {
    method,
    headers: {
      ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
}

async function tokenFor(idRol) {
  const correo = `rol${idRol}@example.test`;
  await call('POST', '/api/auth/registro', { body: validRegistration({ correo }) });
  users.find((u) => u.correo === correo).idRol = idRol;
  const login = await call('POST', '/api/auth/login', { body: { correo, password: PASSWORD } });
  return login.body.token;
}

beforeEach(async () => {
  users = [];
  audits = [];
  movements = [];
  searches = [];
  revoked = new Set();
  versions = new Map();
  userQueries = [];
  inventory = { id: 1, idProducto: 7, stockActual: 5, stockMinimo: 2 };
  server?.close();
  ({ instance: server, url: baseUrl } = await listen(buildApp(undefined, grantForTests)));
});

after(() => server?.close());

describe('mayoría de edad (RF-006, DERCAS 3.5.3)', () => {
  const now = new Date('2026-06-15T12:00:00Z');

  it('acepta desde el día del cumpleaños 18 y rechaza un día antes', () => {
    assert.equal(isOfAge('2008-06-15', now), true);
    assert.equal(isOfAge('2008-06-16', now), false);
  });

  it('usa la fecha de Ecuador y no la UTC', () => {
    // 03:00 UTC del día 15 todavía es día 14 en Ecuador.
    assert.equal(isOfAge('2008-06-15', new Date('2026-06-15T03:00:00Z')), false);
  });
});

describe('registro público (RF-001 a RF-005, RF-014)', () => {
  it('crea siempre un Usuario, guarda solo el hash y audita la edad', async () => {
    const res = await call('POST', '/api/auth/registro', {
      body: validRegistration({ correo: '  Prueba@Example.TEST ' })
    });

    assert.equal(res.status, 201);
    assert.equal(res.body.usuario.rol, 'Usuario');
    assert.equal(res.body.usuario.correo, 'prueba@example.test');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(!JSON.stringify(res.body).includes('password'));
    assert.equal(users[0].idRol, 2);
    assert.ok(users[0].passwordHash.startsWith('$2b$12$'));
    assert.equal(audits[0].detalle.resultado, 'aprobado');
    assert.equal(audits[0].detalle.aceptaTerminos, true);
    assert.ok(!JSON.stringify(audits).includes(PASSWORD));
  });

  it('rechaza intentos de autoasignar rol o estado', async () => {
    for (const extra of [{ rol: 'Administrador' }, { idRol: 1 }, { estado: 'activo' }]) {
      const res = await call('POST', '/api/auth/registro', { body: validRegistration(extra) });
      assert.equal(res.status, 400);
    }
    assert.equal(users.length, 0);
  });

  it('rechaza menores, términos no aceptados y datos inválidos', async () => {
    const minor = await call('POST', '/api/auth/registro', {
      body: validRegistration({ fechaNacimiento: `${new Date().getFullYear() - 10}-01-01` })
    });
    assert.equal(minor.status, 422);
    assert.equal(audits[0].detalle.resultado, 'rechazado');

    for (const change of [
      { aceptaTerminos: false },
      { aceptaTerminos: 'true' },
      { password: 'corta' },
      { password: 'a'.repeat(73) },
      { correo: 'sin-arroba' },
      { fechaNacimiento: '1990-02-30' }
    ]) {
      const res = await call('POST', '/api/auth/registro', { body: validRegistration(change) });
      assert.equal(res.status, 400, JSON.stringify(change));
    }
    assert.equal(users.length, 0);
  });

  it('impide correos duplicados (RF-004)', async () => {
    await call('POST', '/api/auth/registro', { body: validRegistration() });
    const res = await call('POST', '/api/auth/registro', { body: validRegistration() });
    assert.equal(res.status, 409);
    assert.equal(users.length, 1);
  });

  it('responde 400 controlado ante JSON mal formado', async () => {
    const res = await call('POST', '/api/auth/registro', { raw: '{"correo":' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.codigo, 'SOLICITUD_NO_VALIDA');
  });
});

describe('inicio de sesión y JWT (RF-007, RF-008, RF-012, RNF-010, RNF-014)', () => {
  beforeEach(async () => {
    await call('POST', '/api/auth/registro', { body: validRegistration() });
  });

  const login = (password = PASSWORD, correo = 'prueba@example.test') =>
    call('POST', '/api/auth/login', { body: { correo, password } });

  it('entrega un token con expiración y permite consultar el perfil', async () => {
    const res = await login();
    assert.equal(res.status, 200);
    const payload = jwt.decode(res.body.token);
    assert.equal(payload.exp - payload.iat, 3600);

    const me = await call('GET', '/api/auth/yo', { token: res.body.token });
    assert.equal(me.status, 200);
    assert.equal(me.body.usuario.rol, 'Usuario');
  });

  it('no distingue correo inexistente de contraseña errónea', async () => {
    const wrong = await login('Otra-Clave-999');
    const missing = await login(PASSWORD, 'nadie@example.test');
    assert.equal(wrong.status, 401);
    assert.deepEqual(missing.body, wrong.body);
  });

  it('bloquea cuentas inactivas, incluso con un token ya emitido', async () => {
    const { body } = await login();
    for (const estado of ['inactivo', 'bloqueado']) {
      users[0].estado = estado;
      assert.equal((await call('GET', '/api/auth/yo', { token: body.token })).status, 403);
      assert.equal((await login()).status, 403);
    }
  });

  it('rechaza tokens ausentes, ajenos, vencidos, sin expiración o sin firma', async () => {
    const options = { subject: '1', issuer: 'licoreria-junin-backend', audience: 'licoreria-junin-clientes' };
    const forged = [
      undefined,
      'no-es-un-token',
      jwt.sign({}, 'otro-secreto-ficticio-0123456789-abcdefgh', { ...options, expiresIn: 60 }),
      jwt.sign({ exp: Math.floor(Date.now() / 1000) - 10 }, SECRET, options),
      jwt.sign({}, SECRET, options),
      jwt.sign({}, null, { ...options, algorithm: 'none', expiresIn: 60 }),
      jwt.sign({}, SECRET, { ...options, audience: 'otra', expiresIn: 60 })
    ];
    for (const token of forged) {
      assert.equal((await call('GET', '/api/auth/yo', { token })).status, 401);
    }
  });

  it('responde 400 si el correo no es texto', async () => {
    const res = await call('POST', '/api/auth/login', {
      raw: '{"correo":{"toString":1,"valueOf":1},"password":"x"}'
    });
    assert.equal(res.status, 400);
  });

  it('limita los intentos repetidos', async () => {
    for (let i = 0; i < 5; i += 1) assert.equal((await login('Mala-Clave-000')).status, 401);
    const blocked = await login();
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  });

  it('queda deshabilitado sin un JWT_SECRET suficiente', async () => {
    for (const env of [LOCAL, { ...LOCAL, JWT_SECRET: 'corto' }]) {
      const { instance, url } = await listen(buildApp(env));
      const res = await call('POST', '/api/auth/login', {
        url,
        body: { correo: 'prueba@example.test', password: PASSWORD }
      });
      instance.close();
      assert.equal(res.status, 503);
    }
  });
});

describe('cierre de sesión con revocación (RF-011, RF-089)', () => {
  const login = async () =>
    (await call('POST', '/api/auth/login', { body: { correo: 'prueba@example.test', password: PASSWORD } })).body.token;
  const me = async (token, url) => (await call('GET', '/api/auth/yo', { token, url })).status;

  beforeEach(async () => {
    await call('POST', '/api/auth/registro', { body: validRegistration() });
  });

  it('revoca solo el token usado, también en otra instancia de la aplicación', async () => {
    const closed = await login();
    const open = await login();
    assert.notEqual(jwt.decode(closed).jti, jwt.decode(open).jti);

    assert.equal((await call('POST', '/api/auth/logout', { token: closed })).status, 204);
    assert.equal(await me(closed), 401);
    assert.equal(await me(open), 200);
    assert.equal((await call('GET', '/api/catalogo/categorias', { token: closed })).status, 401);
    assert.equal((await call('POST', '/api/auth/logout', { token: closed })).status, 401);

    const { instance, url } = await listen(buildApp());
    assert.equal(await me(closed, url), 401);
    instance.close();
  });

  it('exige sesión', async () => {
    assert.equal((await call('POST', '/api/auth/logout')).status, 401);
    assert.equal(revoked.size, 0);
  });

  it('rechaza tokens sin identificador revocable', async () => {
    const token = jwt.sign({}, SECRET, {
      subject: '1',
      issuer: 'licoreria-junin-backend',
      audience: 'licoreria-junin-clientes',
      expiresIn: 60
    });
    assert.equal(await me(token), 401);
  });

  it('no concede acceso ni confirma el cierre si la revocación falla', async (t) => {
    t.mock.method(console, 'error', () => {});
    const token = await login();
    const unavailable = async () => {
      throw new Error('base no disponible');
    };

    for (const sesiones of [
      { isRevoked: unavailable, revoke: unavailable },
      { isRevoked: async () => false, revoke: unavailable }
    ]) {
      const { instance, url } = await listen(buildApp(undefined, undefined, { sesiones }));
      assert.equal((await call('POST', '/api/auth/logout', { token, url })).status, 500);
      instance.close();
    }
  });
});

describe('revocación provisional solo en entorno local de prueba (RNF-010)', () => {
  const credentials = { correo: 'prueba@example.test', password: PASSWORD };
  const secretFor = (env) => loadAuthConfig({ JWT_SECRET: SECRET, ...env }).secret;

  it('habilita únicamente test o development con una base de datos local', () => {
    for (const NODE_ENV of ['test', 'development']) {
      for (const DB_HOST of ['localhost', '127.0.0.1', '::1']) {
        assert.equal(secretFor({ NODE_ENV, DB_HOST }), SECRET, `${NODE_ENV} ${DB_HOST}`);
      }
    }
  });

  it('deniega por defecto un entorno omitido o distinto', () => {
    assert.equal(secretFor({}), null);
    for (const NODE_ENV of [undefined, '', 'production', 'staging', 'demo', 'prod', 'Development', 'TEST', ' test']) {
      assert.equal(secretFor({ NODE_ENV, DB_HOST: 'localhost' }), null, String(NODE_ENV));
    }
  });

  it('deniega una base de datos omitida o no local', () => {
    for (const DB_HOST of [
      undefined,
      '',
      'db.example.test',
      '192.168.1.10',
      '0.0.0.0',
      '127.0.0.2',
      'localhost.example.test',
      '127.0.0.1.example.test',
      'LOCALHOST',
      ' localhost'
    ]) {
      assert.equal(secretFor({ NODE_ENV: 'development', DB_HOST }), null, String(DB_HOST));
    }
  });

  it('no inicia sesión ni autentica, y no consulta ni escribe revocaciones', async () => {
    await call('POST', '/api/auth/registro', { body: validRegistration() });
    const { token } = (await call('POST', '/api/auth/login', { body: credentials })).body;
    assert.equal((await call('GET', '/api/auth/yo', { token })).status, 200);

    const used = [];
    const track = (name) => async () => used.push(name);
    const sesiones = Object.fromEntries(['isRevoked', 'revoke', 'version', 'invalidate'].map((n) => [n, track(n)]));
    for (const env of [
      { DB_HOST: 'localhost' },
      { NODE_ENV: 'staging', DB_HOST: 'localhost' },
      { NODE_ENV: 'production', DB_HOST: 'localhost' },
      { NODE_ENV: 'development', DB_HOST: 'db.example.test' }
    ]) {
      const { instance, url } = await listen(buildApp({ ...env, JWT_SECRET: SECRET }, grantForTests, { sesiones }));

      for (const [method, path, options] of [
        ['POST', '/api/auth/login', { body: credentials }],
        ['GET', '/api/auth/yo', { token }],
        ['POST', '/api/auth/logout', { token }],
        ['GET', '/api/catalogo/categorias', { token }],
        ['GET', '/api/admin/usuarios', { token }]
      ]) {
        const res = await call(method, path, { ...options, url });
        assert.equal(res.status, 503, `${JSON.stringify(env)} ${method} ${path}`);
        assert.equal(res.body.error.codigo, 'AUTENTICACION_NO_CONFIGURADA');
      }
      instance.close();
    }
    assert.deepEqual(used, []);
  });
});

describe('cambio de estado de la cuenta y sesiones previas (RF-012, RF-189, RF-190)', () => {
  const login = () => call('POST', '/api/auth/login', { body: { correo: 'prueba@example.test', password: PASSWORD } });
  const me = async (token) => (await call('GET', '/api/auth/yo', { token })).status;
  const accounts = () => createUsuarioService({ ...repositories, runInTransaction });

  beforeEach(async () => {
    await call('POST', '/api/auth/registro', { body: validRegistration() });
  });

  it('reactivar no revive tokens anteriores, aunque no se usaran mientras estuvo desactivada', async () => {
    for (const estado of ['inactivo', 'bloqueado']) {
      const { token } = (await login()).body;
      await accounts().changeStatus(99, 1, estado);
      await accounts().changeStatus(99, 1, 'activo');
      assert.equal(await me(token), 401, estado);

      const fresh = (await login()).body.token;
      assert.equal(await me(fresh), 200);
    }
    assert.equal(audits.filter((a) => a.accion === 'estado_cuenta_actualizado').length, 4);
  });

  it('un token presentado durante una desactivación directa tampoco revive', async () => {
    const { token } = (await login()).body;
    users[0].estado = 'inactivo';
    assert.equal(await me(token), 403);
    users[0].estado = 'activo';
    assert.equal(await me(token), 401);
  });

  it('un intento de inicio de sesión durante una desactivación directa invalida los tokens previos', async () => {
    const { token } = (await login()).body;
    users[0].estado = 'bloqueado';
    assert.equal((await login()).status, 403);
    users[0].estado = 'activo';
    assert.equal(await me(token), 401);
  });

  // Limitación conocida: sin tabla de sesiones ni disparadores no queda ningún rastro que detectar.
  it(
    'un cambio directo de ida y vuelta, sin ninguna petición intermedia, no se detecta',
    { todo: 'requiere decisión de diseño; hoy el token anterior sigue vigente' },
    async () => {
      const { token } = (await login()).body;
      users[0].estado = 'inactivo';
      users[0].estado = 'activo';
      assert.equal(await me(token), 401);
    }
  );

  it('rechaza tokens sin versión de sesión', async () => {
    const token = jwt.sign({}, SECRET, {
      subject: '1',
      jwtid: '00000000-0000-4000-8000-000000000000',
      issuer: 'licoreria-junin-backend',
      audience: 'licoreria-junin-clientes',
      expiresIn: 60
    });
    assert.equal(await me(token), 401);
  });
});

describe('consulta de usuarios (RF-183, RF-185)', () => {
  const grantUsers = { roleHasCode: async (rol, codigo) => rol === 'Administrador' && codigo === 'usuarios.consultar' };
  let token;

  beforeEach(async () => {
    server.close();
    ({ instance: server, url: baseUrl } = await listen(buildApp(undefined, undefined, { permisos: grantUsers })));
    token = await tokenFor(1);
  });

  it('devuelve solo datos necesarios, paginados y sin caché', async () => {
    const res = await call('GET', '/api/admin/usuarios?pagina=2&limite=5', { token });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(userQueries, [{ pagina: 2, limite: 5 }]);
    assert.deepEqual(res.body.paginacion, { pagina: 2, limite: 5, total: 1 });
    assert.deepEqual(Object.keys(res.body.datos[0]).sort(), [
      'correo',
      'estado',
      'id',
      'nombreCompleto',
      'rol',
      'telefono'
    ]);
  });

  it('rechaza filtros no previstos', async () => {
    for (const query of ['limite=1000', 'pagina=0', 'rol=Administrador']) {
      assert.equal((await call('GET', `/api/admin/usuarios?${query}`, { token })).status, 400, query);
    }
    assert.equal(userQueries.length, 0);
  });

  it('niega la consulta sin sesión y al rol Usuario', async () => {
    assert.equal((await call('GET', '/api/admin/usuarios')).status, 401);
    const user = await tokenFor(2);
    assert.equal((await call('GET', '/api/admin/usuarios', { token: user })).status, 403);
    assert.equal(userQueries.length, 0);
  });
});

describe('autorización y catálogo (RF-013, RF-228, RNF-012)', () => {
  it('exige sesión para catálogo y administración', async () => {
    assert.equal((await call('GET', '/api/catalogo/productos')).status, 401);
    assert.equal((await call('GET', '/api/admin/productos')).status, 401);
  });

  it('niega la administración a un Usuario', async () => {
    const token = await tokenFor(2);
    assert.equal((await call('GET', '/api/admin/inventario', { token })).status, 403);
    const write = await call('POST', '/api/admin/inventario/7/movimientos', {
      token,
      body: { tipo: 'entrada', cantidad: 1 }
    });
    assert.equal(write.status, 403);
    assert.equal(inventory.stockActual, 5);
  });

  it('muestra al Usuario solo productos y categorías activos', async () => {
    const token = await tokenFor(2);
    const res = await call(
      'GET',
      '/api/catalogo/productos?busqueda=club%20verde&disponible=true&orden=precio_desc',
      { token }
    );
    assert.equal(res.status, 200);
    assert.equal(searches[0].activo, true);
    assert.equal(searches[0].onlyActiveCategory, true);
    assert.deepEqual(searches[0].palabras, ['club', 'verde']);
    assert.equal((await call('GET', '/api/catalogo/productos/99', { token })).status, 404);
  });

  it('rechaza filtros no previstos o inválidos', async () => {
    const token = await tokenFor(2);
    for (const query of ['estado=inactivo', 'orden=sql', 'limite=1000', 'categoria=1%20OR%201', 'busqueda=a&busqueda=b']) {
      const res = await call('GET', `/api/catalogo/productos?${query}`, { token });
      assert.equal(res.status, 400, query);
    }
  });
});

describe('permisos administrativos por operación (RF-187, RNF-012)', () => {
  const adminRoutes = [
    ['GET', '/categorias', 'categorias.consultar'],
    ['POST', '/categorias', 'categorias.gestionar'],
    ['PATCH', '/categorias/1', 'categorias.gestionar'],
    ['DELETE', '/categorias/1', 'categorias.gestionar'],
    ['GET', '/productos', 'productos.consultar'],
    ['GET', '/productos/1', 'productos.consultar'],
    ['POST', '/productos', 'productos.gestionar'],
    ['PATCH', '/productos/1', 'productos.gestionar'],
    ['DELETE', '/productos/1', 'productos.gestionar'],
    ['GET', '/inventario', 'inventario.consultar'],
    ['PATCH', '/inventario/7', 'inventario.gestionar'],
    ['GET', '/inventario/7/movimientos', 'inventario.consultar'],
    ['POST', '/inventario/7/movimientos', 'inventario.gestionar'],
    ['GET', '/usuarios', 'usuarios.consultar']
  ];

  // Sustituye el servidor por uno con la política indicada y devuelve un token de Administrador.
  async function adminSession(appOptions, overrides) {
    server.close();
    ({ instance: server, url: baseUrl } = await listen(buildApp(undefined, appOptions, overrides)));
    return tokenFor(1);
  }

  // `null` deja pasar la autorización: se comprueba solo que no responda 403.
  const allowedRoutes = async (token) => {
    const allowed = [];
    for (const [method, path, permission] of adminRoutes) {
      const res = await call(method, `/api/admin${path}`, { token, body: method === 'GET' ? undefined : [] });
      assert.ok(res.status < 500, `${method} ${path} respondió ${res.status}`);
      if (res.status !== 403) allowed.push([method, path, permission]);
    }
    return allowed;
  };

  it('cada permiso registrado habilita únicamente sus operaciones', async (t) => {
    const logged = t.mock.method(console, 'error', () => {});
    for (const code of new Set(adminRoutes.map((route) => route[2]))) {
      const permisos = { roleHasCode: async (rol, codigo) => rol === 'Administrador' && codigo === code };
      const token = await adminSession(undefined, { permisos });
      assert.deepEqual(
        await allowedRoutes(token),
        adminRoutes.filter((route) => route[2] === code),
        code
      );
    }
    assert.equal(logged.mock.callCount(), 0);
  });

  it('un fallo al consultar permisos deniega la operación', async (t) => {
    t.mock.method(console, 'error', () => {});
    const permisos = {
      roleHasCode: async () => {
        throw new Error('base no disponible');
      }
    };
    const token = await adminSession(undefined, { permisos });
    const res = await call('POST', '/api/admin/inventario/7/movimientos', {
      token,
      body: { tipo: 'entrada', cantidad: 1 }
    });
    assert.equal(res.status, 500);
    assert.equal(movements.length, 0);
  });

  it('deniega por defecto todas las rutas, incluso al rol Administrador', async () => {
    const token = await adminSession();
    const auditsBefore = audits.length;

    for (const [method, path] of adminRoutes) {
      const body = method === 'GET' ? undefined : { tipo: 'entrada', cantidad: 1 };
      const res = await call(method, `/api/admin${path}`, { token, body });
      assert.equal(res.status, 403, `${method} ${path}`);
      assert.equal(res.body.error.codigo, 'SIN_PERMISO');
    }

    assert.equal(inventory.stockActual, 5);
    assert.equal(movements.length, 0);
    assert.equal(audits.length, auditsBefore);
  });

  it('solo concede con un true explícito de la política', async () => {
    for (const answer of [false, undefined, 'true', 1, {}, Promise.resolve(false)]) {
      const token = await adminSession({ authorizeAdmin: () => answer });
      const res = await call('POST', '/api/admin/inventario/7/movimientos', {
        token,
        body: { tipo: 'entrada', cantidad: 1 }
      });
      assert.equal(res.status, 403);
    }
    assert.equal(movements.length, 0);
  });

  it('una política permisiva no sustituye la comprobación del rol', async () => {
    const token = await tokenFor(2);
    assert.equal((await call('GET', '/api/admin/inventario', { token })).status, 403);
  });
});

describe('inventario (RF-131 a RF-139)', () => {
  let token;
  beforeEach(async () => {
    token = await tokenFor(1);
  });

  const move = (body) => call('POST', '/api/admin/inventario/7/movimientos', { token, body });

  it('registra entradas, salidas y ajustes con su signo', async () => {
    assert.equal((await move({ tipo: 'entrada', cantidad: 3 })).status, 201);
    assert.equal((await move({ tipo: 'salida', cantidad: 8 })).status, 201);
    assert.equal((await move({ tipo: 'ajuste', cantidad: 4, motivo: 'Conteo' })).status, 201);
    assert.equal(inventory.stockActual, 4);
    assert.deepEqual(movements.map((m) => m.cantidadCambio), [3, -8, 4]);
  });

  it('impide existencias negativas sin registrar el movimiento', async () => {
    const res = await move({ tipo: 'salida', cantidad: 6 });
    assert.equal(res.status, 409);
    assert.equal(inventory.stockActual, 5);
    assert.equal(movements.length, 0);
  });

  it('valida tipo, cantidad y motivo', async () => {
    for (const body of [
      { tipo: 'venta', cantidad: 1 },
      { tipo: 'entrada', cantidad: 0 },
      { tipo: 'entrada', cantidad: -1 },
      { tipo: 'entrada', cantidad: 1.5 },
      { tipo: 'entrada', cantidad: '1' },
      { tipo: 'ajuste', cantidad: 1 }
    ]) {
      assert.equal((await move(body)).status, 400, JSON.stringify(body));
    }
    assert.equal(movements.length, 0);
  });
});
