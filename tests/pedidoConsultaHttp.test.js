// TSK-091 (consultas). Humo HTTP de GET /api/pedidos, GET /api/pedidos/:id, GET /api/admin/pedidos y GET /api/admin/pedidos/:id sobre la aplicación compuesta,
// con repositorios en memoria y sin MySQL. Cubre 401/403, titularidad, paginación, parámetros inválidos, forma de salida, no-store, CORS y ausencia de datos en los registros.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';
// Framework HTTP real para el humo en el bucle local.
import express from 'express';

// Composición real de la aplicación.
import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
// Hash Argon2id de las cuentas ficticias.
import { generarHash } from '../src/utils/hashContrasena.js';
// Permisos de carga que exige el inicio de sesión administrativo.
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
// Repositorio doble de consulta con datos de dos titulares.
import { crearRepositorioConsulta } from './dobles/consultaDobles.js';
// Almacén doble del registro de pedidos, para componer también E1 y comprobar el CORS conjunto.
import { crearAlmacen } from './dobles/pedidoDobles.js';
// Apertura del servidor en un puerto efímero que fetch no bloquee.
import { abrirServidorLocal } from './dobles/servidorLocal.js';
// TSK-114: clave de revocación ficticia y dobles de la lectura del hash y de la consulta de cierres.
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

// Contraseña ficticia de las cuentas de prueba.
const CLAVE = 'clave-ficticia-de-prueba';
// Permiso de lectura que el contrato propone para E6 y E7.
const PERMISO = 'pedidos.consultar';

// Monta la aplicación compuesta con un Administrador (1) y dos Usuarios (7 y 8).
async function montar(t, { consulta = true, registro = false, fallar = new Set(), permisos = [...PERMISOS_CARGA, PERMISO] } = {}) {
  // Hash compartido por las tres cuentas ficticias.
  const password_hash = await generarHash(CLAVE);
  // Cuentas en memoria.
  const cuentas = [
    // Administrador.
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: 'admin@example.test', password_hash },
    // Titular 7.
    { id_usuario: '7', rol: 'Usuario', estado: 'activo', correo: 'ana@example.test', password_hash },
    // Titular 8.
    { id_usuario: '8', rol: 'Usuario', estado: 'activo', correo: 'beto@example.test', password_hash }
  ];
  // Permisos del rol Administrador, modificables por la prueba.
  const asignados = { lista: permisos };
  // Repositorios dobles de cuentas y sesión.
  const repositorios = {
    // Alta de cuentas sin uso.
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    // Lectura por correo.
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    // Lectura por identificador.
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    // Permisos del Administrador.
    permisos: { codigosDeRol: async () => asignados.lista },
    // Auditoría de sesión sin uso; TSK-114: sin cierres persistidos.
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    // Listados sin uso.
    listados: {}
  };
  // Repositorio doble de consulta.
  const doble = crearRepositorioConsulta({ fallar });
  // Composición de consulta; ausente para comprobar que las rutas no existen.
  const pedidosConsulta = consulta ? { repositorio: doble.repositorio } : undefined;
  // Composición del registro de pedidos (E1) solo para el CORS conjunto; sin claves, E1 respondería 503.
  const pedidos = registro ? { configuracion: {}, repositorio: crearAlmacen().repositorio } : undefined;
  // Aplicación compuesta.
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, pedidos, pedidosConsulta, entorno: ENTORNO_REVOCACION });
  // Abre un puerto efímero permitido en el bucle local y lo cierra al terminar.
  const servidor = await abrirServidorLocal(app, t);
  // Envía una solicitud y devuelve estado, cuerpo y cabeceras.
  const pedir = async (method, ruta, { cuerpo, token, origen } = {}) => {
    // Hace la solicitud real contra el puerto efímero.
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(origen ? { Origin: origen } : {}), ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    // Lee el texto de la respuesta, vacío en 204.
    const texto = await r.text();
    // Resume la respuesta.
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  // Inicia sesión de Usuario con el correo dado y devuelve el JWT.
  const sesionUsuario = async (correo = 'ana@example.test') => (await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo, contrasena: CLAVE } })).cuerpo.token;
  // Inicia sesión administrativa y devuelve el JWT.
  const sesionAdmin = async () => (await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: CLAVE } })).cuerpo.token;
  // Entrega el cliente y las ayudas.
  return { pedir, sesionUsuario, sesionAdmin, cuentas, asignados, doble };
}

// Rutas de consulta con un pedido existente del titular 7.
const RUTAS = ['/api/pedidos', '/api/pedidos/3', '/api/admin/pedidos', '/api/admin/pedidos/3'];

// Caso de prueba: sin sesión.
test('sin sesión o con token inválido las cuatro consultas responden 401 sesion_no_valida y sin caché', async (t) => {
  // Monta la aplicación.
  const { pedir } = await montar(t);
  // Recorre las cuatro rutas.
  for (const ruta of RUTAS) {
    // Sin cabecera Authorization.
    const sin = await pedir('GET', ruta);
    // Responde 401 con el código fijo y sin caché.
    assert.deepEqual([sin.estado, sin.cuerpo, sin.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store']);
    // Con un token que no es un JWT.
    const falso = await pedir('GET', ruta, { token: 'a'.repeat(40) });
    // También 401.
    assert.deepEqual([falso.estado, falso.cuerpo], [401, { error: 'sesion_no_valida' }]);
  }
});

// Caso de prueba: audiencias y permisos.
test('el JWT de Usuario no sirve en E6/E7 (401), el de Administrador no sirve en E2/E3 (401) y sin pedidos.consultar responde 403', async (t) => {
  // Monta la aplicación con permisos solo de carga.
  const { pedir, sesionUsuario, sesionAdmin, asignados } = await montar(t, { permisos: [...PERMISOS_CARGA] });
  // Tokens de cada audiencia.
  const usuario = await sesionUsuario();
  // Administrador.
  const admin = await sesionAdmin();
  // El Usuario no entra al panel.
  for (const ruta of ['/api/admin/pedidos', '/api/admin/pedidos/3']) assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('GET', ruta, { token: usuario })), [401, { error: 'sesion_no_valida' }]);
  // El Administrador no entra a las consultas del titular.
  for (const ruta of ['/api/pedidos', '/api/pedidos/3']) assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('GET', ruta, { token: admin })), [401, { error: 'sesion_no_valida' }]);
  // Sin el permiso de lectura el Administrador recibe 403 en E6 y E7.
  for (const ruta of ['/api/admin/pedidos', '/api/admin/pedidos/3']) {
    // Solicita con el permiso ausente.
    const r = await pedir('GET', ruta, { token: admin });
    // Responde 403 y sin caché.
    assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [403, { error: 'sin_permiso' }, 'no-store']);
  }
  // Al asignarse el permiso la misma sesión consulta.
  asignados.lista = [...PERMISOS_CARGA, PERMISO];
  // E6.
  assert.equal((await pedir('GET', '/api/admin/pedidos', { token: admin })).estado, 200);
  // E7.
  assert.equal((await pedir('GET', '/api/admin/pedidos/3', { token: admin })).estado, 200);
});

// Caso de prueba: rol cambiado y cuenta inactiva.
test('si el rol vigente cambia o la cuenta se desactiva, las consultas dejan de autorizarse', async (t) => {
  // Monta la aplicación.
  const { pedir, sesionUsuario, sesionAdmin, cuentas } = await montar(t);
  // Sesiones.
  const usuario = await sesionUsuario();
  // Administrador.
  const admin = await sesionAdmin();
  // El Usuario pasa a ser Administrador: ya no es Usuario.
  cuentas[1].rol = 'Administrador';
  // Responde 403.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('GET', '/api/pedidos', { token: usuario })), [403, { error: 'sin_permiso' }]);
  // El Administrador pasa a ser Usuario.
  cuentas[0].rol = 'Usuario';
  // Responde 403.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('GET', '/api/admin/pedidos', { token: admin })), [403, { error: 'sin_permiso' }]);
  // Cuentas inactivas.
  Object.assign(cuentas[0], { rol: 'Administrador', estado: 'inactivo' });
  // Responde 401.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('GET', '/api/admin/pedidos/3', { token: admin })), [401, { error: 'sesion_no_valida' }]);
});

// Caso de prueba: E2 por HTTP.
test('E2: lista solo los pedidos del titular de la sesión con la forma {datos, paginacion} y sin caché', async (t) => {
  // Monta la aplicación.
  const { pedir, sesionUsuario, doble } = await montar(t);
  // Titular 7.
  const ana = await pedir('GET', '/api/pedidos?pagina=2&limite=10', { token: await sesionUsuario('ana@example.test') });
  // Responde 200 sin caché.
  assert.deepEqual([ana.estado, ana.cabeceras.get('cache-control'), Object.keys(ana.cuerpo)], [200, 'no-store', ['datos', 'paginacion']]);
  // Página 2 de 10: pedidos 15 a 6 del titular 7.
  assert.deepEqual([ana.cuerpo.paginacion, ana.cuerpo.datos.map((p) => p.id_pedido)], [{ pagina: 2, limite: 10, total: 25 }, ['15', '14', '13', '12', '11', '10', '9', '8', '7', '6']]);
  // Titular 8: solo ve los suyos.
  const beto = await pedir('GET', '/api/pedidos', { token: await sesionUsuario('beto@example.test') });
  // Dos pedidos: 27 y 26.
  assert.deepEqual([beto.cuerpo.datos.map((p) => p.id_pedido), beto.cuerpo.paginacion.total], [['27', '26'], 2]);
  // El repositorio recibió siempre el titular de la sesión.
  assert.deepEqual(doble.llamadas.filter((l) => l.nombre === 'listarPedidos').map((l) => l.argumentos[0].idUsuario), ['7', '8']);
  // Filtro por estado.
  assert.deepEqual((await pedir('GET', '/api/pedidos?estado=cancelado', { token: await sesionUsuario() })).cuerpo.datos.map((p) => p.id_pedido), ['4']);
});

// Caso de prueba: E2 parámetros inválidos por HTTP.
test('E2 y E6: parámetros inválidos, repetidos o no documentados responden 400 entrada_invalida sin eco', async (t) => {
  // Monta la aplicación.
  const { pedir, sesionUsuario, sesionAdmin } = await montar(t);
  // Sesiones.
  const usuario = await sesionUsuario();
  // Administrador.
  const admin = await sesionAdmin();
  // Consultas inválidas del titular, incluidas las que intentan aportar el titular o la búsqueda.
  for (const consulta of ['limite=101', 'limite=0', 'pagina=0', 'pagina=abc', 'estado=otro', 'estado=a&estado=b', 'id_usuario=8', 'busqueda=Ana', 'estado[x]=1', 'orden=asc']) {
    // Solicita.
    const r = await pedir('GET', `/api/pedidos?${consulta}`, { token: usuario });
    // Responde 400, sin caché y sin eco del valor.
    assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [400, { error: 'entrada_invalida' }, 'no-store']);
  }
  // Consultas inválidas del Administrador.
  for (const consulta of ['busqueda=ab', `busqueda=${'a'.repeat(101)}`, 'busqueda=abc&busqueda=def', 'limite=101', 'id_usuario=7']) assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('GET', `/api/admin/pedidos?${consulta}`, { token: admin })), [400, { error: 'entrada_invalida' }]);
  // Identificadores de ruta inválidos.
  for (const ruta of ['/api/pedidos/abc', '/api/pedidos/0', '/api/pedidos/05', '/api/admin/pedidos/abc', '/api/admin/pedidos/05']) assert.equal((await pedir('GET', ruta, { token: ruta.includes('/admin/') ? admin : usuario })).estado, 400);
});

// Caso de prueba: los detalles E3 y E7 no admiten parámetros de consulta.
test('E3 y E7: cualquier parámetro de consulta (desconocido, repetido o anidado) responde 400 no-store, después de autenticar y sin leer la base', async (t) => {
  // Monta la aplicación con permisos de carga y de lectura.
  const { pedir, sesionUsuario, sesionAdmin, doble } = await montar(t);
  // Sesiones de cada rol.
  const usuario = await sesionUsuario();
  // Administrador con permiso pedidos.consultar.
  const admin = await sesionAdmin();
  // Parámetros desconocidos (incluido el intento de aportar el titular), repetidos, anidados, de listado y vacíos de valor.
  const invalidas = ['id_usuario=8', 'x=1', 'estado=a&estado=b', 'x[y]=1', 'pagina=1', 'limite=5', 'busqueda=abc', 'id_usuario'];
  // Cada consulta inválida responde igual en E3 y en E7.
  for (const [ruta, token] of [['/api/pedidos/3', usuario], ['/api/admin/pedidos/3', admin]]) {
    // Recorre las consultas inválidas.
    for (const consulta of invalidas) {
      // Solicita con el parámetro.
      const r = await pedir('GET', `${ruta}?${consulta}`, { token });
      // Responde 400 con el código fijo, sin eco del valor y sin caché.
      assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [400, { error: 'entrada_invalida' }, 'no-store']);
    }
  }
  // Ninguna de esas solicitudes llegó a leer pedidos.
  assert.equal(doble.llamadas.length, 0);
  // Con titular ajeno en el parámetro el detalle propio sigue sin procesarse: el pedido 26 es del titular 8.
  assert.equal((await pedir('GET', '/api/pedidos/26?id_usuario=8', { token: usuario })).estado, 400);
  // Sin parámetros, o con un signo de interrogación sin claves, la consulta sigue siendo válida.
  assert.equal((await pedir('GET', '/api/pedidos/3', { token: usuario })).estado, 200);
  // Signo de interrogación vacío.
  assert.equal((await pedir('GET', '/api/admin/pedidos/3?', { token: admin })).estado, 200);
});

// Caso de prueba: orden de errores 401/403 antes de 400 en los detalles.
test('E3 y E7: la autenticación y el permiso se evalúan antes que los parámetros (401 y 403 preceden a 400)', async (t) => {
  // Monta la aplicación sin el permiso de lectura para el Administrador.
  const { pedir, sesionUsuario, sesionAdmin } = await montar(t, { permisos: [...PERMISOS_CARGA] });
  // Sin sesión y con parámetro inválido: 401.
  for (const ruta of ['/api/pedidos/3?id_usuario=8', '/api/admin/pedidos/3?id_usuario=8']) assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('GET', ruta)), [401, { error: 'sesion_no_valida' }]);
  // Administrador sin permiso y con parámetro inválido: 403.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('GET', '/api/admin/pedidos/3?id_usuario=8', { token: await sesionAdmin() })), [403, { error: 'sin_permiso' }]);
  // Token de Administrador en el detalle del titular, con parámetro inválido: 401 por audiencia.
  assert.equal((await pedir('GET', '/api/pedidos/3?x=1', { token: await sesionAdmin() })).estado, 401);
  // Usuario autenticado con parámetro inválido: ahora sí 400.
  assert.equal((await pedir('GET', '/api/pedidos/3?x=1', { token: await sesionUsuario() })).estado, 400);
});

// Caso de prueba: E3 por HTTP.
test('E3: el detalle propio tiene la forma del contrato y un pedido ajeno responde igual que uno inexistente', async (t) => {
  // Monta la aplicación.
  const { pedir, sesionUsuario } = await montar(t);
  // Titular 7.
  const token = await sesionUsuario();
  // Detalle del pedido 3.
  const r = await pedir('GET', '/api/pedidos/3', { token });
  // Responde 200 sin caché con la clave pedido.
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), Object.keys(r.cuerpo)], [200, 'no-store', ['pedido']]);
  // Claves exactas del pedido.
  assert.deepEqual(Object.keys(r.cuerpo.pedido), ['id_pedido', 'codigo', 'estado', 'modalidad_entrega', 'subtotal', 'costo_entrega', 'total', 'observaciones', 'fecha_pedido', 'detalles', 'pago', 'historial']);
  // Líneas con precio histórico y pago efectivo pendiente.
  assert.deepEqual([r.cuerpo.pedido.detalles[0], r.cuerpo.pedido.pago], [{ id_producto: '1', nombre: 'Vino ficticio', cantidad: 2, precio_unitario: '10.50', subtotal: '21.00' }, { metodo: 'efectivo', estado: 'pendiente', monto: '26.00' }]);
  // El historial no expone motivo ni actor.
  assert.equal(r.cuerpo.pedido.historial.every((h) => Object.keys(h).join() === 'estado_anterior,estado_nuevo,fecha_cambio'), true);
  // Pedido ajeno (26 es del titular 8) e inexistente: respuestas idénticas.
  const ajeno = await pedir('GET', '/api/pedidos/26', { token });
  // Pedido que no existe.
  const inexistente = await pedir('GET', '/api/pedidos/999', { token });
  // Ambos 404 con el mismo cuerpo.
  assert.deepEqual([ajeno.estado, ajeno.cuerpo, inexistente.estado, inexistente.cuerpo], [404, { error: 'no_encontrado' }, 404, { error: 'no_encontrado' }]);
  // Y sin caché.
  assert.deepEqual([ajeno.cabeceras.get('cache-control'), inexistente.cabeceras.get('cache-control')], ['no-store', 'no-store']);
});

// Caso de prueba: E6 y E7 por HTTP.
test('E6 y E7: el Administrador con permiso lista, busca y consulta el detalle con contacto e historial completo', async (t) => {
  // Monta la aplicación.
  const { pedir, sesionAdmin } = await montar(t);
  // Administrador con permiso pedidos.consultar.
  const token = await sesionAdmin();
  // Lista general.
  const lista = await pedir('GET', '/api/admin/pedidos', { token });
  // Responde 200 sin caché con datos personales mínimos.
  assert.deepEqual([lista.estado, lista.cabeceras.get('cache-control'), lista.cuerpo.paginacion, lista.cuerpo.datos[0].usuario], [200, 'no-store', { pagina: 1, limite: 20, total: 27 }, { id_usuario: '8', nombre_completo: 'Beto Ficticio' }]);
  // La lista no incluye teléfono ni correo.
  assert.equal(/telefono|correo/.test(JSON.stringify(lista.cuerpo)), false);
  // Búsqueda por código exacto y por nombre.
  assert.deepEqual((await pedir('GET', '/api/admin/pedidos?busqueda=PED-0007', { token })).cuerpo.datos.map((p) => p.id_pedido), ['7']);
  // Por nombre.
  assert.equal((await pedir('GET', '/api/admin/pedidos?busqueda=beto', { token })).cuerpo.paginacion.total, 2);
  // Detalle del pedido 3.
  const detalle = await pedir('GET', '/api/admin/pedidos/3', { token });
  // Contacto del titular y historial con motivo y actor.
  assert.deepEqual([detalle.estado, detalle.cuerpo.pedido.usuario, detalle.cuerpo.pedido.historial[1].motivo, detalle.cuerpo.pedido.historial[1].id_usuario], [200, { id_usuario: '7', nombre_completo: 'Ana Ficticia', telefono: '0991234567' }, 'motivo interno del personal', '1']);
  // Un pedido de otro titular también es visible para el Administrador.
  assert.equal((await pedir('GET', '/api/admin/pedidos/26', { token })).estado, 200);
  // Inexistente.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('GET', '/api/admin/pedidos/999', { token })), [404, { error: 'no_encontrado' }]);
});

// Caso de prueba: CORS de las consultas.
test('CORS: /api/pedidos permite GET al origen de Capacitor (y GET,POST si E1 está registrado); /api/admin/* no declara CORS', async (t) => {
  // Solo consultas.
  const soloConsulta = await montar(t);
  // Preflight del origen permitido.
  const previa = await soloConsulta.pedir('OPTIONS', '/api/pedidos', { origen: 'https://localhost' });
  // Termina sin cuerpo con GET y cabeceras acordadas.
  assert.deepEqual([previa.estado, ...['origin', 'methods', 'headers'].map((n) => previa.cabeceras.get(`access-control-allow-${n}`))], [204, 'https://localhost', 'GET', 'Content-Type, Authorization']);
  // El detalle propio también la recibe.
  assert.equal((await soloConsulta.pedir('OPTIONS', '/api/pedidos/3', { origen: 'https://localhost' })).cabeceras.get('access-control-allow-methods'), 'GET');
  // Un origen ajeno no recibe permiso.
  assert.equal((await soloConsulta.pedir('OPTIONS', '/api/pedidos', { origen: 'https://ajeno.test' })).cabeceras.get('access-control-allow-origin'), null);
  // Las rutas administrativas no declaran CORS (mismo origen por proxy de AdminWeb): la preflight no recibe cabeceras.
  const admin = await soloConsulta.pedir('OPTIONS', '/api/admin/pedidos', { origen: 'http://localhost:4200' });
  // Sin permiso de origen, métodos ni credenciales.
  assert.deepEqual(['origin', 'methods', 'credentials'].map((n) => admin.cabeceras.get(`access-control-allow-${n}`)), [null, null, null]);
  // Con E1 registrado la lista de métodos incluye ambos.
  const conRegistro = await montar(t, { registro: true });
  // Preflight.
  assert.equal((await conRegistro.pedir('OPTIONS', '/api/pedidos', { origen: 'https://localhost' })).cabeceras.get('access-control-allow-methods'), 'GET,POST');
});

// Caso de prueba: rutas ausentes sin composición.
test('sin la composición de consulta las rutas GET no existen', async (t) => {
  // Monta la aplicación sin consulta.
  const { pedir, sesionUsuario, sesionAdmin } = await montar(t, { consulta: false });
  // Sesiones.
  const usuario = await sesionUsuario();
  // Administrador.
  const admin = await sesionAdmin();
  // Las cuatro rutas responden 404 de ruta desconocida.
  for (const [ruta, token] of [['/api/pedidos', usuario], ['/api/pedidos/3', usuario], ['/api/admin/pedidos', admin], ['/api/admin/pedidos/3', admin]]) assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('GET', ruta, { token })), [404, { error: 'no_encontrado' }]);
});

// Caso de prueba: fallos de la base.
test('un fallo de lectura responde 503 no_disponible sin detalles ni SQL y sin caché', async (t) => {
  // Falla la lectura de pedidos.
  const { pedir, sesionUsuario, sesionAdmin } = await montar(t, { fallar: new Set(['listarPedidos', 'leerPedido']) });
  // Recorre las cuatro rutas.
  for (const [ruta, token] of [['/api/pedidos', await sesionUsuario()], ['/api/pedidos/3', await sesionUsuario()], ['/api/admin/pedidos', await sesionAdmin()], ['/api/admin/pedidos/3', await sesionAdmin()]]) {
    // Solicita.
    const r = await pedir('GET', ruta, { token });
    // Respuesta controlada, sin caché y sin el mensaje interno.
    assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [503, { error: 'no_disponible' }, 'no-store']);
  }
});

// Caso de prueba: registros sin datos.
test('los parámetros, los nombres, los códigos y las credenciales no aparecen en los registros del servidor', async (t) => {
  // Acumula todo lo que se escriba en los registros del proceso.
  const registros = [];
  // Guarda las funciones originales.
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  // Sustituye cada función por un colector.
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  // Restaura al terminar la prueba.
  t.after(() => Object.assign(console, originales));
  // Monta la aplicación con un fallo de lectura en el detalle.
  const { pedir, sesionUsuario, sesionAdmin } = await montar(t, { fallar: new Set(['leerContactoUsuario']) });
  // Sesiones.
  const usuario = await sesionUsuario();
  // Administrador.
  const admin = await sesionAdmin();
  // Consultas con parámetros sensibles.
  await pedir('GET', '/api/pedidos?estado=pendiente&pagina=1', { token: usuario });
  // Búsqueda por nombre y por código.
  await pedir('GET', '/api/admin/pedidos?busqueda=Ana%20Ficticia', { token: admin });
  // Detalle que falla con un mensaje interno.
  await pedir('GET', '/api/admin/pedidos/3', { token: admin });
  // Cede un turno para el cierre de las respuestas.
  await new Promise((resolver) => setImmediate(resolver));
  // Hubo registros de acceso con método, ruta y estado.
  assert.equal(registros.some((linea) => linea.includes('GET /api/pedidos -> 200')), true);
  // Ningún registro contiene secretos ni datos personales.
  for (const linea of registros) for (const secreto of [usuario, admin, CLAVE, 'Ana Ficticia', 'PED-0003', '0991234567', 'secreto-interno', 'busqueda=']) assert.equal(linea.includes(secreto), false);
});

test('GET /api/pedidos con desde y hasta: rango inclusivo, combinación con estado, titularidad y 400 sin eco; el panel no admite fechas', async (t) => {
  const { pedir, sesionUsuario, sesionAdmin } = await montar(t);
  const token = await sesionUsuario();
  const dia = await pedir('GET', '/api/pedidos?desde=2027-01-01&hasta=2027-01-01&limite=100', { token });
  assert.deepEqual([dia.estado, dia.cuerpo.paginacion, dia.cabeceras.get('cache-control')], [200, { pagina: 1, limite: 100, total: 25 }, 'no-store']);
  assert.equal(dia.cuerpo.datos.every((p) => Number(p.id_pedido) <= 25), true);
  assert.deepEqual((await pedir('GET', '/api/pedidos?desde=2027-01-01&hasta=2027-01-01&estado=confirmado', { token })).cuerpo.datos.map((p) => p.id_pedido), ['3']);
  assert.deepEqual((await pedir('GET', '/api/pedidos?desde=2027-01-02', { token })).cuerpo, { datos: [], paginacion: { pagina: 1, limite: 20, total: 0 } });
  assert.deepEqual((await pedir('GET', '/api/pedidos?hasta=2026-12-31', { token })).cuerpo.paginacion.total, 0);
  const ajeno = await pedir('GET', '/api/pedidos?desde=2027-01-01&hasta=2027-01-01', { token: await sesionUsuario('beto@example.test') });
  assert.deepEqual(ajeno.cuerpo.datos.map((p) => p.id_pedido), ['27', '26']);
  for (const consulta of ['desde=2027-02-30', 'desde=ayer', 'hasta=2027-1-1', 'desde=2027-01-02&hasta=2027-01-01', 'desde=2027-01-01&desde=2027-01-02', 'desde=', 'desde[a]=1']) {
    const r = await pedir('GET', `/api/pedidos?${consulta}`, { token });
    assert.deepEqual([r.estado, r.cuerpo], [400, { error: 'entrada_invalida' }], consulta);
  }
  const admin = await sesionAdmin();
  assert.deepEqual((await pedir('GET', '/api/admin/pedidos?desde=2027-01-01', { token: admin })).cuerpo, { error: 'entrada_invalida' });
});
