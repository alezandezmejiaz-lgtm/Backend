// Integración opcional contra MySQL (RUN_DB_TESTS=1), solo en licoreria_junin_currinchero_v32.
// Todo ocurre dentro de una transacción que se revierte: no persiste filas.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { parse } from 'dotenv';

// Creado por `npm run provision:prueba`. Su contenido nunca se imprime ni se compara en aserciones.
const CREDENTIALS = new URL('../.env.admin-prueba', import.meta.url);

const enabled = process.env.RUN_DB_TESTS === '1';
const DATABASE = 'licoreria_junin_currinchero_v32';

describe('integración MySQL con el esquema 3.2', { skip: enabled ? false : 'defina RUN_DB_TESTS=1' }, () => {
  let sequelize;
  let models;
  let services;
  let outer;
  let originalQuery;
  const suffix = `${process.pid}-${Date.now()}`;

  before(async () => {
    process.env.DB_NAME = DATABASE;
    models = await import('../src/models/index.js');
    const { createServices } = await import('../src/services/index.js');
    sequelize = models.sequelize;
    assert.equal(sequelize.getDatabaseName(), DATABASE);

    outer = await sequelize.transaction();
    // Las lecturas hechas fuera de una transacción explícita deben ver los datos aún no confirmados.
    originalQuery = sequelize.query;
    sequelize.query = function query(sql, options = {}) {
      return originalQuery.call(this, sql, { ...options, transaction: options.transaction ?? outer });
    };

    services = createServices({
      config: {
        secret: 'secreto-ficticio-solo-para-pruebas-0123456789',
        expiresInSeconds: 60,
        issuer: 'prueba',
        audience: 'prueba'
      },
      runInTransaction: (work) => sequelize.transaction({ transaction: outer }, work)
    });
  });

  after(async () => {
    if (originalQuery) sequelize.query = originalQuery;
    if (outer) await outer.rollback();
    if (sequelize) await sequelize.close();
  });

  it('los atributos de cada modelo coinciden con las columnas reales', async () => {
    for (const model of Object.values(sequelize.models)) {
      const columns = await sequelize.getQueryInterface().describeTable(model.getTableName());
      const mapped = Object.values(model.getAttributes()).map((attribute) => attribute.field);
      assert.deepEqual(mapped.sort(), Object.keys(columns).sort(), model.name);
    }
  });

  it('registro, login, catálogo, inventario y eliminación funcionan sobre MySQL', async () => {
    const correo = `integracion-${suffix}@example.test`;
    const password = 'Clave-Ficticia-123';
    const registration = {
      nombreCompleto: 'Persona De Integracion',
      correo,
      telefono: '0990000000',
      password,
      fechaNacimiento: '1990-05-10'
    };

    const user = await services.authService.register(registration);
    assert.equal(user.rol, 'Usuario');
    await assert.rejects(services.authService.register(registration), { status: 409 });
    const session = await services.authService.login({ correo, password });
    assert.equal((await services.authService.authenticate(session.token)).id, user.id);

    const actor = user.id;
    const category = await services.categoriaService.create(actor, { nombre: `Categoria ${suffix}` });
    await assert.rejects(services.categoriaService.create(actor, { nombre: `Categoria ${suffix}` }), {
      status: 409
    });

    const product = await services.productoService.create(actor, {
      idCategoria: category.id,
      nombre: `Producto ${suffix} 100%`,
      precio: '2.50',
      stockMinimo: 2
    });
    assert.equal(product.precio, '2.50');
    assert.equal(product.stockActual, 0);

    await services.inventarioService.registerMovement(actor, product.id, {
      tipo: 'entrada',
      cantidad: 5,
      motivo: null
    });
    await assert.rejects(
      services.inventarioService.registerMovement(actor, product.id, { tipo: 'salida', cantidad: 6, motivo: null }),
      { status: 409 }
    );

    const filters = { pagina: 1, limite: 20, orden: 'precio_asc', idCategoria: category.id };
    const found = await services.productoService.searchPublic({ ...filters, palabras: [suffix, '100%'], disponible: true });
    assert.equal(found.paginacion.total, 1);
    assert.equal(found.datos[0].disponible, true);
    assert.equal('stockActual' in found.datos[0], false);
    const none = await services.productoService.searchPublic({ ...filters, disponible: false });
    assert.equal(none.paginacion.total, 0);

    const categories = await services.categoriaService.listAdmin();
    assert.equal(categories.find((c) => c.id === category.id).totalProductos, 1);

    await services.inventarioService.setMinimum(actor, product.id, 10);
    const low = await services.inventarioService.list({ estado: 'bajo', pagina: 1, limite: 100 });
    assert.ok(low.datos.some((row) => row.idProducto === product.id));
    const history = await services.inventarioService.listMovements(product.id, { pagina: 1, limite: 20 });
    assert.equal(history.paginacion.total, 1);

    const updated = await services.productoService.update(actor, product.id, { precio: '3.00' });
    assert.equal(updated.precio, '3.00');
    assert.equal(await models.Auditoria.count({ where: { idUsuario: actor, accion: 'precio_actualizado' } }), 1);

    await assert.rejects(services.categoriaService.remove(actor, category.id), { status: 409 });

    // Con movimientos se desactiva y conserva el inventario; sin historial se elimina.
    assert.deepEqual(await services.productoService.remove(actor, product.id), { resultado: 'desactivado' });
    assert.equal((await services.productoService.getAdmin(product.id)).stockActual, 5);
    await assert.rejects(services.productoService.getPublic(product.id), { status: 404 });

    const unused = await services.productoService.create(actor, {
      idCategoria: category.id,
      nombre: `Sin historial ${suffix}`,
      precio: '1.00'
    });
    assert.deepEqual(await services.productoService.remove(actor, unused.id), { resultado: 'eliminado' });
  });

  it('desactivar y reactivar una cuenta no revive sus tokens', async () => {
    const correo = `estado-${suffix}@example.test`;
    const password = 'Clave-Ficticia-123';
    const user = await services.authService.register({
      nombreCompleto: 'Persona De Estado',
      correo,
      telefono: '0990000000',
      password,
      fechaNacimiento: '1990-05-10'
    });
    const login = async () => (await services.authService.login({ correo, password })).token;
    const rejected = (token, status) => assert.rejects(services.authService.authenticate(token), { status });

    // Por el servicio, sin ninguna petición mientras está desactivada.
    const first = await login();
    await services.usuarioService.changeStatus(user.id, user.id, 'inactivo');
    await services.usuarioService.changeStatus(user.id, user.id, 'activo');
    await rejected(first, 401);

    // Directamente en la tabla, con una petición mientras está desactivada.
    const second = await login();
    assert.equal((await services.authService.authenticate(second)).id, user.id);
    await models.Usuario.update({ estado: 'bloqueado' }, { where: { id: user.id } });
    await rejected(second, 403);
    await models.Usuario.update({ estado: 'activo' }, { where: { id: user.id } });
    await rejected(second, 401);

    assert.equal((await services.authService.authenticate(await login())).id, user.id);
    assert.equal(
      await models.Auditoria.count({ where: { idRegistro: user.id, accion: 'estado_cuenta_actualizado' } }),
      2
    );
  });

  it(
    'HTTP: contratos de registro, catálogo, usuarios, permisos e inventario para los clientes',
    { skip: existsSync(CREDENTIALS) ? false : 'ejecute npm run provision:prueba' },
    async () => {
      const { createApp } = await import('../src/createApp.js');
      const { createServices } = await import('../src/services/index.js');
      const { loadAuthConfig } = await import('../src/config/auth.js');
      const runInTransaction = (work) => sequelize.transaction({ transaction: outer }, work);
      const server = createApp(createServices({ config: loadAuthConfig(), runInTransaction })).listen(0, '127.0.0.1');
      await new Promise((resolve) => server.once('listening', resolve));

      // Cada respuesta debe poder leerse desde el origen local y no almacenarse en caché.
      const origin = 'http://localhost:4200';
      let token;
      const expect = async (status, method, path, body) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
          method,
          headers: {
            Origin: origin,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          },
          body: body ? JSON.stringify(body) : undefined
        });
        const text = await response.text();
        const json = text ? JSON.parse(text) : null;
        assert.equal(response.status, status, `${method} ${path} -> ${json?.error?.codigo ?? ''}`);
        assert.equal(response.headers.get('access-control-allow-origin'), origin);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return json;
      };

      try {
        const correo = `contrato-${suffix}@example.test`;
        const password = 'Clave-Ficticia-123';
        const registration = {
          nombreCompleto: 'Persona Ñandú Pérez',
          correo,
          telefono: '0990000000',
          password,
          fechaNacimiento: '1990-05-10',
          aceptaTerminos: true
        };

        // Registro, sesión y perfil de Usuario.
        const created = await expect(201, 'POST', '/auth/registro', registration);
        assert.equal(created.usuario.nombreCompleto, registration.nombreCompleto);
        await expect(409, 'POST', '/auth/registro', registration);
        await expect(401, 'POST', '/auth/login', { correo, password: 'Otra-Clave-999' });
        const userToken = (await expect(200, 'POST', '/auth/login', { correo, password })).token;
        token = userToken;
        assert.equal((await expect(200, 'GET', '/auth/yo')).usuario.rol, 'Usuario');
        await expect(403, 'GET', '/admin/usuarios');
        await expect(403, 'POST', '/admin/categorias', { nombre: `Prohibida ${suffix}` });

        // Administración.
        const stored = parse(readFileSync(CREDENTIALS));
        token = undefined;
        const adminToken = (
          await expect(200, 'POST', '/auth/login', {
            correo: stored.ADMIN_PRUEBA_CORREO,
            password: stored.ADMIN_PRUEBA_PASSWORD
          })
        ).token;
        token = adminToken;

        const users = await expect(200, 'GET', '/admin/usuarios?pagina=1&limite=100');
        assert.ok(users.paginacion.total >= 2);

        const { categoria } = await expect(201, 'POST', '/admin/categorias', {
          nombre: `Añejos ${suffix}`,
          descripcion: 'Categoría de contrato',
          imagenUrl: 'https://example.test/c.png'
        });
        const changed = await expect(200, 'PATCH', `/admin/categorias/${categoria.id}`, { descripcion: null });
        assert.equal(changed.categoria.descripcion, null);
        const listed = await expect(200, 'GET', '/admin/categorias');
        assert.equal(listed.datos.find((c) => c.id === categoria.id).totalProductos, 0);

        const { producto } = await expect(201, 'POST', '/admin/productos', {
          idCategoria: categoria.id,
          nombre: `Ron añejo ${suffix}`,
          marca: 'Marca',
          presentacion: '750 ml',
          precio: 12.5,
          stockMinimo: 3
        });
        assert.equal(producto.precio, '12.50');
        const productPath = `/admin/productos/${producto.id}`;
        assert.equal((await expect(200, 'PATCH', productPath, { precio: '13.00' })).producto.precio, '13.00');
        assert.equal((await expect(200, 'GET', productPath)).producto.stockMinimo, 3);
        const search = `/admin/productos?categoria=${categoria.id}&estado=activo&orden=precio_asc&busqueda=ron`;
        assert.equal((await expect(200, 'GET', search)).paginacion.total, 1);
        await expect(409, 'DELETE', `/admin/categorias/${categoria.id}`);

        const stock = `/admin/inventario/${producto.id}`;
        await expect(201, 'POST', `${stock}/movimientos`, { tipo: 'entrada', cantidad: 5 });
        await expect(201, 'POST', `${stock}/movimientos`, { tipo: 'salida', cantidad: 2 });
        await expect(201, 'POST', `${stock}/movimientos`, { tipo: 'ajuste', cantidad: -1, motivo: 'Conteo' });
        await expect(409, 'POST', `${stock}/movimientos`, { tipo: 'salida', cantidad: 50 });
        assert.equal((await expect(200, 'PATCH', stock, { stockMinimo: 4 })).inventario.stockBajo, true);
        assert.equal((await expect(200, 'GET', `${stock}/movimientos?pagina=1&limite=10`)).paginacion.total, 3);
        for (const filter of ['', '?estado=bajo', '?estado=agotado']) {
          await expect(200, 'GET', `/admin/inventario${filter}`);
        }

        // Catálogo visto por el Usuario.
        token = userToken;
        assert.ok((await expect(200, 'GET', '/catalogo/categorias')).datos.some((c) => c.id === categoria.id));
        const query = `/catalogo/productos?categoria=${categoria.id}&disponible=true&busqueda=a%C3%B1ejo`;
        assert.equal((await expect(200, 'GET', query)).paginacion.total, 1);
        const detail = (await expect(200, 'GET', `/catalogo/productos/${producto.id}`)).producto;
        assert.equal(detail.disponible, true);
        assert.equal('stockActual' in detail, false);

        // Eliminaciones puntuales, solo de registros creados por esta prueba y revertidos al final.
        token = adminToken;
        assert.equal((await expect(200, 'DELETE', productPath)).resultado, 'desactivado');
        const { categoria: empty } = await expect(201, 'POST', '/admin/categorias', { nombre: `Vacía ${suffix}` });
        await expect(204, 'DELETE', `/admin/categorias/${empty.id}`);

        for (const session of [userToken, adminToken]) {
          token = session;
          await expect(204, 'POST', '/auth/logout');
          await expect(401, 'GET', '/auth/yo');
        }
      } finally {
        server.close();
      }
    }
  );

  it(
    'HTTP: el Administrador aprovisionado opera con sus permisos y el cierre de sesión revoca',
    { skip: existsSync(CREDENTIALS) ? false : 'ejecute npm run provision:prueba' },
    async () => {
      const { createApp } = await import('../src/createApp.js');
      const { createServices } = await import('../src/services/index.js');
      const { loadAuthConfig } = await import('../src/config/auth.js');
      const config = loadAuthConfig();
      assert.ok(config.secret !== null, 'JWT_SECRET local no válido');
      const runInTransaction = (work) => sequelize.transaction({ transaction: outer }, work);

      const servers = [];
      const start = async () => {
        const server = createApp(createServices({ config, runInTransaction })).listen(0, '127.0.0.1');
        await new Promise((resolve) => server.once('listening', resolve));
        servers.push(server);
        return `http://127.0.0.1:${server.address().port}/api`;
      };
      const base = await start();

      const call = async (method, path, { token, body, url = base } = {}) => {
        const response = await fetch(url + path, {
          method,
          headers: {
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          },
          body: body ? JSON.stringify(body) : undefined
        });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : null };
      };

      try {
        const stored = parse(readFileSync(CREDENTIALS));
        const login = async () => {
          const res = await call('POST', '/auth/login', {
            body: { correo: stored.ADMIN_PRUEBA_CORREO, password: stored.ADMIN_PRUEBA_PASSWORD }
          });
          assert.equal(res.status, 200);
          assert.equal(res.body.usuario.rol, 'Administrador');
          return res.body.token;
        };
        const token = await login();
        const otherToken = await login();

        const accounts = await call('GET', '/admin/usuarios?limite=100', { token });
        assert.equal(accounts.status, 200);
        assert.ok(accounts.body.datos.some((row) => row.rol === 'Administrador'));
        assert.ok(accounts.body.datos.every((row) => !('passwordHash' in row)));

        for (const path of ['/admin/categorias', '/admin/productos', '/admin/inventario']) {
          assert.equal((await call('GET', path, { token })).status, 200, path);
        }

        const category = await call('POST', '/admin/categorias', { token, body: { nombre: `HTTP ${suffix}` } });
        assert.equal(category.status, 201);
        const product = await call('POST', '/admin/productos', {
          token,
          body: { idCategoria: category.body.categoria.id, nombre: `HTTP ${suffix}`, precio: '1.50' }
        });
        assert.equal(product.status, 201);
        const movements = `/admin/inventario/${product.body.producto.id}/movimientos`;
        assert.equal((await call('POST', movements, { token, body: { tipo: 'entrada', cantidad: 2 } })).status, 201);
        assert.equal((await call('GET', movements, { token })).body.paginacion.total, 1);

        // Sin borrar asignaciones: ni otro rol ni un código no registrado obtienen permiso.
        const { permisoService } = createServices({ config, runInTransaction });
        const admin = { rol: 'Administrador' };
        assert.equal(await permisoService.authorize({ user: admin, permission: 'usuarios.consultar' }), true);
        assert.equal(await permisoService.authorize({ user: admin, permission: 'usuarios.gestionar' }), false);
        assert.equal(
          await permisoService.authorize({ user: { rol: 'Usuario' }, permission: 'usuarios.consultar' }),
          false
        );

        assert.equal((await call('POST', '/auth/logout', { token })).status, 204);
        const restarted = await start();
        for (const url of [base, restarted]) {
          assert.equal((await call('GET', '/auth/yo', { token, url })).status, 401);
          assert.equal((await call('GET', '/admin/categorias', { token, url })).status, 401);
          assert.equal((await call('GET', '/auth/yo', { token: otherToken, url })).status, 200);
        }
        assert.equal((await call('POST', '/auth/logout', { token })).status, 401);
      } finally {
        for (const server of servers) server.close();
      }
    }
  );
});
