// TSK-088 (E8). Humo HTTP de POST /api/admin/pedidos/:id/confirmacion sobre la aplicación compuesta, con repositorios en memoria y sin MySQL.
// Cubre 401/403 (sin sesión, token de Usuario, sin permiso pedidos.confirmar, rol cambiado), 400/404/409/413/422/503, no-store, Retry-After,
// ruta ausente sin composición y que el cuerpo y las credenciales no se registren. Datos y claves ficticios.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';
// Framework HTTP real para el humo en el bucle local.
import express from 'express';

// Composición real de la aplicación.
import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
// Hash Argon2id de la cuenta administradora ficticia.
import { generarHash } from '../src/utils/hashContrasena.js';
// Permisos de carga que exige el inicio de sesión administrativo.
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
// Dobles de la confirmación: almacén transaccional y pedido ficticio.
import { crearAlmacenConfirmacion, pedidoBase } from './dobles/confirmacionDobles.js';
// Dobles del registro de pedidos: instante inicial del reloj y error de repositorio con código fijo.
import { INICIO, errorRepo } from './dobles/pedidoDobles.js';
// Apertura del servidor en un puerto efímero que fetch no bloquee.
import { abrirServidorLocal } from './dobles/servidorLocal.js';
// TSK-114: clave de revocación ficticia y dobles de la lectura del hash y de la consulta de cierres.
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

// Contraseña ficticia del administrador.
const CLAVE_ADMIN = 'clave-admin-ficticia';
// Contraseña ficticia del Usuario.
const CLAVE_USUARIO = 'clave-usuario-ficticia';
// Verificador de edad doble, usado solo en pruebas.
const edadVerificada = async () => ({ resultado: 'verificada', metodo: 'doble_prueba' });

// Monta la aplicación compuesta y un cliente HTTP con una cuenta Administrador (id 1) y una cuenta Usuario (id 2).
async function montar(t, { pedidosAdmin = {}, almacen = crearAlmacenConfirmacion(), permisos = [...PERMISOS_CARGA, 'pedidos.confirmar'] } = {}) {
  // Cuentas en memoria con hashes reales de contraseñas ficticias.
  const cuentas = [
    // Administrador sembrado.
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: 'admin@example.test', password_hash: await generarHash(CLAVE_ADMIN) },
    // Usuario sembrado.
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', correo: 'usuario@example.test', password_hash: await generarHash(CLAVE_USUARIO) }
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
  // Composición de confirmación; sin verificarEdad salvo que la prueba lo entregue.
  const comp = pedidosAdmin === null ? undefined : { repositorio: almacen.repositorio, ahoraSegundos: () => INICIO, esperar: async () => {}, ...pedidosAdmin };
  // Aplicación compuesta con la transacción del almacén doble.
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, pedidosAdmin: comp, entorno: ENTORNO_REVOCACION });
  // Abre un puerto efímero permitido en el bucle local y lo cierra al terminar.
  const servidor = await abrirServidorLocal(app, t);
  // Envía una solicitud y devuelve estado, cuerpo y cabeceras.
  const pedir = async (method, ruta, { cuerpo, token } = {}) => {
    // Hace la solicitud real contra el puerto efímero.
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    // Lee el texto de la respuesta.
    const texto = await r.text();
    // Resume la respuesta.
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  // Inicia sesión administrativa y devuelve el JWT.
  const sesionAdmin = async () => {
    // Inicio de sesión del Administrador.
    const r = await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: CLAVE_ADMIN } });
    // Debe ser correcto.
    assert.equal(r.estado, 200);
    // Entrega el JWT.
    return r.cuerpo.token;
  };
  // Inicia sesión de Usuario y devuelve el JWT.
  const sesionUsuario = async () => {
    // Inicio de sesión del Usuario.
    const r = await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: 'usuario@example.test', contrasena: CLAVE_USUARIO } });
    // Debe ser correcto.
    assert.equal(r.estado, 200);
    // Entrega el JWT.
    return r.cuerpo.token;
  };
  // Expone la URL base del puerto efímero para pruebas que necesitan cabeceras propias.
  pedir.base = `http://127.0.0.1:${servidor.address().port}`;
  // Entrega el cliente y las ayudas.
  return { pedir, sesionAdmin, sesionUsuario, cuentas, asignados, almacen };
}

// Ruta de confirmación del pedido 5.
const RUTA = '/api/admin/pedidos/5/confirmacion';

// Caso de prueba: E8 no declara CORS porque AdminWeb usa el mismo origen mediante proxy, igual que las demás rutas /api/admin/*.
test('E8 no declara CORS: AdminWeb llama a /api/admin con ruta relativa por proxy de desarrollo (mismo origen), sin comodín ni credenciales', async (t) => {
  // Monta la aplicación con la confirmación registrada.
  const { pedir, sesionAdmin } = await montar(t, { pedidosAdmin: { verificarEdad: edadVerificada } });
  // Origen del servidor de desarrollo de AdminWeb, de la app Android y uno ajeno.
  for (const origen of ['http://localhost:4200', 'https://localhost', 'https://ajeno.test']) {
    // Envía una preflight con Authorization hacia la ruta de E8.
    const r = await fetch(`${pedir.base}${RUTA}`, { method: 'OPTIONS', headers: { Origin: origen, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' } });
    // Ninguna cabecera de CORS se concede: no hay comodín, ni origen reflejado, ni credenciales.
    assert.deepEqual(['origin', 'methods', 'headers', 'credentials'].map((n) => r.headers.get(`access-control-allow-${n}`)), [null, null, null, null]);
    // Las cabeceras comunes de la aplicación se mantienen: la respuesta no se almacena en caché.
    assert.equal(r.headers.get('cache-control'), 'no-store');
  }
  // La solicitud real con Origin ajeno tampoco recibe cabeceras de CORS (el navegador la bloquearía).
  const real = await fetch(`${pedir.base}${RUTA}`, { method: 'POST', headers: { Origin: 'http://localhost:4200', Authorization: `Bearer ${await sesionAdmin()}` } });
  // Responde por la lógica normal, sin CORS.
  assert.deepEqual([real.status, real.headers.get('access-control-allow-origin')], [200, null]);
});

// Caso de prueba: sin sesión o con token inválido.
test('sin sesión o con token inválido responde 401 sesion_no_valida y sin caché', async (t) => {
  // Monta la aplicación con edad verificada.
  const { pedir } = await montar(t, { pedidosAdmin: { verificarEdad: edadVerificada } });
  // Sin cabecera Authorization.
  const sin = await pedir('POST', RUTA);
  // Responde 401.
  assert.deepEqual([sin.estado, sin.cuerpo], [401, { error: 'sesion_no_valida' }]);
  // No se almacena en caché.
  assert.equal(sin.cabeceras.get('cache-control'), 'no-store');
  // Con un token que no es un JWT.
  const falso = await pedir('POST', RUTA, { token: 'a'.repeat(40) });
  // También 401.
  assert.deepEqual([falso.estado, falso.cuerpo], [401, { error: 'sesion_no_valida' }]);
});

// Caso de prueba: usuario sin rol de administrador.
test('un token de Usuario no entra a la confirmación: 401, y si el rol del Administrador cambia a Usuario, 403', async (t) => {
  // Monta la aplicación.
  const { pedir, sesionAdmin, sesionUsuario, cuentas } = await montar(t, { pedidosAdmin: { verificarEdad: edadVerificada } });
  // El JWT de Usuario tiene otra audiencia y no sirve en el panel.
  const usuario = await pedir('POST', RUTA, { token: await sesionUsuario() });
  // Responde 401.
  assert.deepEqual([usuario.estado, usuario.cuerpo], [401, { error: 'sesion_no_valida' }]);
  // Token administrativo válido.
  const admin = await sesionAdmin();
  // El rol actual manda sobre el token ya emitido.
  cuentas[0].rol = 'Usuario';
  // Solicita con la cuenta que dejó de ser Administrador.
  const r = await pedir('POST', RUTA, { token: admin });
  // Responde 403.
  assert.deepEqual([r.estado, r.cuerpo], [403, { error: 'sin_permiso' }]);
  // Restaura el rol y desactiva la cuenta.
  Object.assign(cuentas[0], { rol: 'Administrador', estado: 'inactivo' });
  // Una cuenta inactiva no tiene sesión válida.
  const inactiva = await pedir('POST', RUTA, { token: admin });
  // Responde 401.
  assert.deepEqual([inactiva.estado, inactiva.cuerpo], [401, { error: 'sesion_no_valida' }]);
});

// Caso de prueba: permiso pedidos.confirmar.
test('un Administrador sin el permiso pedidos.confirmar recibe 403 sin_permiso y no se toca el inventario', async (t) => {
  // El rol solo tiene los permisos de carga.
  const { pedir, sesionAdmin, almacen, asignados } = await montar(t, { pedidosAdmin: { verificarEdad: edadVerificada }, permisos: [...PERMISOS_CARGA] });
  // Inicia sesión administrativa.
  const token = await sesionAdmin();
  // Intenta confirmar.
  const r = await pedir('POST', RUTA, { token });
  // Responde 403 y sin caché.
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [403, { error: 'sin_permiso' }, 'no-store']);
  // No se leyó el pedido ni se tocó el stock.
  assert.deepEqual([almacen.llamadas.bloquearPedido, [...almacen.estado().inventarios.entries()]], [undefined, [['1', 10], ['2', 3]]]);
  // Al asignarse el permiso la misma sesión confirma.
  asignados.lista = [...PERMISOS_CARGA, 'pedidos.confirmar'];
  // Confirma.
  assert.equal((await pedir('POST', RUTA, { token })).estado, 200);
});

// Caso de prueba: confirmación feliz e idempotente por HTTP.
test('confirmación: 200 con descuento único y la repetición responde 200 idempotente sin segundo descuento; ambas sin caché', async (t) => {
  // Monta la aplicación con edad verificada y un push que anota.
  const avisos = [];
  // Montaje.
  const { pedir, sesionAdmin, almacen } = await montar(t, { pedidosAdmin: { verificarEdad: edadVerificada, notificarPush: async (d) => { avisos.push(d); } } });
  // Sesión administrativa.
  const token = await sesionAdmin();
  // Primera confirmación.
  const nuevo = await pedir('POST', RUTA, { token });
  // Responde 200 y no se almacena en caché.
  assert.deepEqual([nuevo.estado, nuevo.cabeceras.get('cache-control'), nuevo.cuerpo.idempotente, nuevo.cuerpo.pedido.estado], [200, 'no-store', false, 'confirmado']);
  // El stock se descontó una vez.
  assert.deepEqual([...almacen.estado().inventarios.entries()], [['1', 8], ['2', 2]]);
  // El movimiento se atribuye al administrador de la sesión.
  assert.equal(almacen.estado().movimientos[0].id_usuario, '1');
  // Repetición.
  const repetido = await pedir('POST', RUTA, { token });
  // Responde 200 idempotente con el mismo pedido.
  assert.deepEqual([repetido.estado, repetido.cuerpo.idempotente, repetido.cuerpo.pedido.id_pedido, repetido.cabeceras.get('cache-control')], [200, true, '5', 'no-store']);
  // El stock sigue igual y no hay filas nuevas.
  assert.deepEqual([[...almacen.estado().inventarios.entries()], almacen.estado().movimientos.length, almacen.estado().historial.length], [[['1', 8], ['2', 2]], 2, 1]);
  // Un único aviso push, tras el COMMIT.
  await new Promise((resolver) => setImmediate(resolver));
  // Un solo push al titular.
  assert.deepEqual(avisos, [{ tipo: 'pedido_confirmado', codigo: 'PED-CODIGO-FICTICIO', destinatarios: ['7'] }]);
});

// Caso de prueba: errores de entrada, existencia y estado.
test('400 por campos o identificador inválidos, 413 por cuerpo grande, 404 inexistente y 409 por estado o stock', async (t) => {
  // Monta la aplicación.
  const { pedir, sesionAdmin } = await montar(t, { pedidosAdmin: { verificarEdad: edadVerificada } });
  // Sesión administrativa.
  const token = await sesionAdmin();
  // Cuerpos con campos que el contrato no admite.
  for (const cuerpo of [{ id_usuario: '9' }, { estado: 'confirmado' }, { motivo: 'x' }]) {
    // Envía el cuerpo con el campo extra.
    const r = await pedir('POST', RUTA, { cuerpo, token });
    // Responde 400 sin eco de valores.
    assert.deepEqual([r.estado, r.cuerpo], [400, { error: 'entrada_invalida' }]);
  }
  // Identificadores inválidos en la ruta.
  for (const id of ['abc', '0', '05']) assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('POST', `/api/admin/pedidos/${id}/confirmacion`, { token })), [400, { error: 'entrada_invalida' }]);
  // Cuerpo mayor de 4 kb.
  assert.equal((await pedir('POST', RUTA, { cuerpo: { x: 'a'.repeat(5000) }, token })).estado, 413);
  // Pedido inexistente.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await pedir('POST', '/api/admin/pedidos/999/confirmacion', { token })), [404, { error: 'no_encontrado' }]);
  // Pedido cancelado.
  const cancelado = await montar(t, { pedidosAdmin: { verificarEdad: edadVerificada }, almacen: crearAlmacenConfirmacion({ pedido: { ...pedidoBase(), estado: 'cancelado' } }) });
  // Se rechaza con el error de contrato.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await cancelado.pedir('POST', RUTA, { token: await cancelado.sesionAdmin() })), [409, { error: 'transicion_no_permitida' }]);
  // Stock insuficiente.
  const sinStock = await montar(t, { pedidosAdmin: { verificarEdad: edadVerificada }, almacen: crearAlmacenConfirmacion({ inventarios: new Map([['1', 1], ['2', 3]]) }) });
  // Se rechaza con el error de contrato y el pedido sigue pendiente.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await sinStock.pedir('POST', RUTA, { token: await sinStock.sesionAdmin() })), [409, { error: 'stock_insuficiente' }]);
  // Nada cambió en el almacén.
  assert.deepEqual([sinStock.almacen.estado().pedido.estado, [...sinStock.almacen.estado().inventarios.entries()]], ['pendiente', [['1', 1], ['2', 3]]]);
});

// Caso de prueba: sin verificador la confirmación real queda bloqueada.
test('sin verificador de edad en la composición real toda confirmación queda bloqueada con 422 edad_no_verificada', async (t) => {
  // Monta la aplicación sin verificador, como el launcher real.
  const { pedir, sesionAdmin, almacen } = await montar(t, { pedidosAdmin: {} });
  // Intenta confirmar.
  const r = await pedir('POST', RUTA, { token: await sesionAdmin() });
  // Código del contrato y sin caché.
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [422, { error: 'edad_no_verificada' }, 'no-store']);
  // No se descontó nada.
  assert.deepEqual([...almacen.estado().inventarios.entries()], [['1', 10], ['2', 3]]);
});

// Caso de prueba: reintentos agotados.
test('agotados los reintentos 1213/1205: 503 conflicto_concurrencia con cabecera Retry-After', async (t) => {
  // Tres interbloqueos seguidos.
  const almacen = crearAlmacenConfirmacion({ fallos: { crearHistorial: [errorRepo('interbloqueo'), errorRepo('espera_bloqueo'), errorRepo('interbloqueo')] } });
  // Monta la aplicación.
  const { pedir, sesionAdmin } = await montar(t, { pedidosAdmin: { verificarEdad: edadVerificada }, almacen });
  // Intenta confirmar.
  const r = await pedir('POST', RUTA, { token: await sesionAdmin() });
  // Responde 503 con el código del contrato y sin caché.
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [503, { error: 'conflicto_concurrencia' }, 'no-store']);
  // Indica esperar un segundo.
  assert.equal(r.cabeceras.get('retry-after'), '1');
  // No quedó ningún efecto.
  assert.deepEqual([almacen.estado().pedido.estado, [...almacen.estado().inventarios.entries()], almacen.estado().movimientos.length], ['pendiente', [['1', 10], ['2', 3]], 0]);
});

// Caso de prueba: fallo interno.
test('un fallo interno responde 503 no_disponible sin detalles ni Retry-After', async (t) => {
  // Falla la escritura de movimientos con un error con SQL.
  const almacen = crearAlmacenConfirmacion({ fallos: { crearMovimientos: [new Error('INSERT INTO secreto')] } });
  // Monta la aplicación.
  const { pedir, sesionAdmin } = await montar(t, { pedidosAdmin: { verificarEdad: edadVerificada }, almacen });
  // Intenta confirmar.
  const r = await pedir('POST', RUTA, { token: await sesionAdmin() });
  // Respuesta controlada.
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('retry-after')], [503, { error: 'no_disponible' }, null]);
});

// Caso de prueba: ruta ausente.
test('sin la composición de confirmación la ruta no existe', async (t) => {
  // Monta la aplicación sin pedidosAdmin.
  const { pedir, sesionAdmin } = await montar(t, { pedidosAdmin: null });
  // La ruta no se registró.
  const r = await pedir('POST', RUTA, { token: await sesionAdmin() });
  // Responde 404 de ruta desconocida.
  assert.deepEqual([r.estado, r.cuerpo], [404, { error: 'no_encontrado' }]);
});

// Caso de prueba: registros sin secretos.
test('las credenciales, el cuerpo y los mensajes internos no aparecen en los registros del servidor', async (t) => {
  // Acumula todo lo que se escriba en los registros del proceso.
  const registros = [];
  // Guarda las funciones originales.
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  // Sustituye cada función por un colector.
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  // Restaura al terminar la prueba.
  t.after(() => Object.assign(console, originales));
  // Falla la primera escritura con un mensaje interno; la segunda confirma.
  const almacen = crearAlmacenConfirmacion({ fallos: { crearMovimientos: [new Error('INSERT secreto-interno'), null] } });
  // Monta la aplicación con un push que rechaza.
  const { pedir, sesionAdmin } = await montar(t, { pedidosAdmin: { verificarEdad: edadVerificada, notificarPush: async () => { throw new Error('push-secreto'); } }, almacen });
  // Sesión administrativa.
  const token = await sesionAdmin();
  // Primer intento: falla con 503.
  assert.equal((await pedir('POST', RUTA, { token })).estado, 503);
  // Segundo intento: 200 con el push que rechaza.
  assert.equal((await pedir('POST', RUTA, { token })).estado, 200);
  // Un cuerpo con campo desconocido tampoco se refleja en los registros.
  assert.equal((await pedir('POST', RUTA, { cuerpo: { campo_privado: 'dato-privado' }, token })).estado, 400);
  // Cede un turno para el cierre de las respuestas y el aviso.
  await new Promise((resolver) => setImmediate(resolver));
  // Hubo un registro de acceso con método, ruta y estado; TSK-116-C1: el identificador numérico del pedido se registra como ':id'.
  assert.equal(registros.some((linea) => linea.includes('POST /api/admin/pedidos/:id/confirmacion -> 200')), true);
  // TSK-116-C1: ningún registro contiene la ruta con el identificador real del pedido.
  assert.equal(registros.some((linea) => linea.includes(RUTA)), false);
  // Ningún registro contiene secretos.
  for (const linea of registros) for (const secreto of [token, CLAVE_ADMIN, 'secreto-interno', 'push-secreto', 'dato-privado', 'campo_privado']) assert.equal(linea.includes(secreto), false);
});
