// TSK-087 (E1). Humo HTTP de POST /api/pedidos sobre la aplicación compuesta, con repositorios en memoria y sin MySQL.
// Cubre 401/403/400/413/422/409/503, no-store, Retry-After, CORS acotado, ruta ausente sin composición, bloqueo sin verificador de edad,
// que el token no se registre y que E17 use el repositorio real de pedidos (cotizacion_anterior deja de responder 503). Datos y claves ficticios.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';
// Framework HTTP real para el humo en el bucle local.
import express from 'express';

// Composición real de la aplicación.
import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
// Dobles y constantes compartidas.
import { CLAVE, CLAVE_PEDIDOS, INICIO, configuracionAbierta, crearAlmacen, errorRepo } from './dobles/pedidoDobles.js';
// Apertura del servidor en un puerto efímero que fetch no bloquee.
import { abrirServidorLocal } from './dobles/servidorLocal.js';
// TSK-114: clave de revocación ficticia y dobles de la lectura del hash y de la consulta de cierres.
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

// Solicitud de registro con datos inventados.
const SOLICITUD = Object.freeze({ nombre_completo: 'Persona Ficticia', correo: 'ficticia@example.test', telefono: '0990000000', contrasena: 'clave-ficticia', fecha_nacimiento: '1990-01-01', acepta_terminos: true });
// Catálogo ficticio para la cotización.
const CATALOGO = Object.freeze([{ id_producto: '1', nombre: 'Vino ficticio', precio: '10.50', disponible: true }, { id_producto: '2', nombre: 'Ron ficticio', precio: '5.00', disponible: true }]);
// Verificador de edad doble, usado solo en pruebas.
const edadVerificada = async () => ({ resultado: 'verificada', metodo: 'doble_prueba' });
// Cuerpo de cotización de retiro.
const cuerpoCotizacion = () => ({ modalidad_entrega: 'retiro', detalles: [{ id_producto: '1', cantidad: 2 }, { id_producto: '2', cantidad: 1 }] });

// Monta la aplicación compuesta y un cliente HTTP.
async function montar(t, { pedidos, cotizaciones = true, almacen = crearAlmacen(), reloj = { ahora: INICIO } } = {}) {
  // Cuentas en memoria.
  const cuentas = [];
  // Repositorios dobles de cuentas y sesión.
  const repositorios = {
    // Alta de cuentas Usuario con identificador consecutivo.
    registro: { crearUsuario: async (datos) => { const id_usuario = String(cuentas.length + 1); cuentas.push({ ...datos, id_usuario, rol: 'Usuario', estado: 'activo' }); return { id_usuario }; } },
    // Lectura por correo.
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    // Lectura por identificador.
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    // Permisos sin uso.
    permisos: { codigosDeRol: async () => [] },
    // Auditoría de sesión sin uso; TSK-114: sin cierres persistidos.
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    // Listados sin uso.
    listados: {}
  };
  // Cotizaciones con reloj y catálogo dobles; no recibe buscarPedidoPorCodigo: lo conecta la composición de pedidos.
  const cotiz = cotizaciones ? { configuracion: { clave: CLAVE, kid: 'k1', clavePedidos: CLAVE_PEDIDOS, duracionSegundos: 600, topeSegundos: 1800 }, leerProductosPorIds: async (ids) => CATALOGO.filter((p) => ids.includes(p.id_producto)), ahoraSegundos: () => reloj.ahora, generarIdCotizacion: () => 'AAAAAAAAAAAAAAAAAAAAAA' } : undefined;
  // Composición de pedidos: sin verificarEdad salvo que la prueba lo entregue.
  const comp = pedidos === null ? undefined : { configuracion: { clave: CLAVE, kid: 'k1', clavePedidos: CLAVE_PEDIDOS, duracionSegundos: 600, topeSegundos: 1800 }, repositorio: almacen.repositorio, ahoraSegundos: () => reloj.ahora, esperar: async () => {}, ...pedidos };
  // Aplicación compuesta.
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, cotizaciones: cotiz, pedidos: comp, entorno: ENTORNO_REVOCACION });
  // Abre un puerto efímero permitido en el bucle local y lo cierra al terminar.
  const servidor = await abrirServidorLocal(app, t);
  // Envía una solicitud y devuelve estado, cuerpo y cabeceras.
  const pedir = async (method, ruta, { cuerpo, token, origen, crudo } = {}) => {
    // Hace la solicitud real.
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(origen ? { Origin: origen } : {}), ...(cuerpo || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo ? JSON.stringify(cuerpo) : undefined) });
    // Lee el texto de la respuesta.
    const texto = await r.text();
    // Resume la respuesta.
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  // Registra una cuenta e inicia sesión.
  const iniciarSesion = async () => {
    // Alta de la cuenta.
    assert.equal((await pedir('POST', '/api/usuarios/registro', { cuerpo: SOLICITUD })).estado, 201);
    // Inicio de sesión.
    const sesion = await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: SOLICITUD.correo, contrasena: SOLICITUD.contrasena } });
    // Debe ser correcto.
    assert.equal(sesion.estado, 200);
    // Entrega el JWT de sesión.
    return sesion.cuerpo.token;
  };
  // Cotiza y devuelve el token de la cotización.
  const cotizar = async (sesion) => (await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpoCotizacion(), token: sesion })).cuerpo.cotizacion;
  // Entrega el cliente y las ayudas.
  return { pedir, iniciarSesion, cotizar, cuentas, almacen, reloj };
}

// Cuerpo válido de E1 a partir de una cotización emitida por E17.
const cuerpoPedido = (cotizacion, cambios = {}) => ({ cotizacion: cotizacion.token, total_cotizado: cotizacion.total_cotizado, metodo_pago: 'efectivo', ...cambios });

// Caso de prueba: sin sesión o con token inválido responde 401 sesion_no_valida y sin caché.
test('sin sesión o con token inválido responde 401 sesion_no_valida y sin caché', async (t) => {
  // Monta la aplicación con edad verificada.
  const { pedir } = await montar(t, { pedidos: { verificarEdad: edadVerificada } });
  // Sin cabecera Authorization.
  const sin = await pedir('POST', '/api/pedidos', { cuerpo: { x: 1 } });
  // Responde 401.
  assert.deepEqual([sin.estado, sin.cuerpo], [401, { error: 'sesion_no_valida' }]);
  // No se almacena en caché.
  assert.equal(sin.cabeceras.get('cache-control'), 'no-store');
  // Con un token que no es un JWT.
  const falso = await pedir('POST', '/api/pedidos', { cuerpo: { x: 1 }, token: 'a'.repeat(40) });
  // También 401.
  assert.deepEqual([falso.estado, falso.cuerpo], [401, { error: 'sesion_no_valida' }]);
});

// Caso de prueba: si el rol vigente deja de ser Usuario responde 403 sin_permiso y la cuenta inactiva 401.
test('si el rol vigente deja de ser Usuario responde 403 sin_permiso y la cuenta inactiva 401', async (t) => {
  // Monta la aplicación.
  const { pedir, iniciarSesion, cuentas } = await montar(t, { pedidos: { verificarEdad: edadVerificada } });
  // Inicia la sesión.
  const token = await iniciarSesion();
  // El rol actual manda sobre el token emitido.
  cuentas[0].rol = 'Administrador';
  // Solicita.
  const r = await pedir('POST', '/api/pedidos', { cuerpo: { x: 1 }, token });
  // Responde 403.
  assert.deepEqual([r.estado, r.cuerpo], [403, { error: 'sin_permiso' }]);
  // Restaura el rol y desactiva la cuenta.
  Object.assign(cuentas[0], { rol: 'Usuario', estado: 'inactivo' });
  // Solicita de nuevo.
  const inactiva = await pedir('POST', '/api/pedidos', { cuerpo: { x: 1 }, token });
  // Una cuenta inactiva no tiene sesión válida.
  assert.deepEqual([inactiva.estado, inactiva.cuerpo], [401, { error: 'sesion_no_valida' }]);
});

// Caso de prueba: flujo completo: cotiza, registra con 201 y el reintento responde 200 idempotente; ambos sin caché.
test('flujo completo: cotiza, registra con 201 y el reintento responde 200 idempotente; ambos sin caché', async (t) => {
  // Monta la aplicación con edad verificada y un push que anota.
  const avisos = [];
  // Montaje.
  const { pedir, iniciarSesion, cotizar, almacen } = await montar(t, { pedidos: { verificarEdad: edadVerificada, notificarPush: async (d) => { avisos.push(d); } } });
  // Sesión y cotización.
  const sesion = await iniciarSesion();
  // Cotización firmada por E17.
  const cotizacion = await cotizar(sesion);
  // Registro del pedido.
  const nuevo = await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion, { observaciones: 'sin hielo' }), token: sesion });
  // Responde 201 y no se almacena en caché.
  assert.deepEqual([nuevo.estado, nuevo.cabeceras.get('cache-control'), nuevo.cuerpo.idempotente], [201, 'no-store', false]);
  // El pedido es del titular, pendiente y con pago en efectivo pendiente.
  assert.deepEqual([nuevo.cuerpo.pedido.estado, nuevo.cuerpo.pedido.total, nuevo.cuerpo.pedido.pago, nuevo.cuerpo.pedido.observaciones], ['pendiente', '26.00', { metodo: 'efectivo', estado: 'pendiente', monto: '26.00' }, 'sin hielo']);
  // El pedido persistido pertenece a la cuenta 1 aunque el cuerpo no trae titular.
  assert.equal(almacen.confirmado.pedidos[0].id_usuario, '1');
  // Reintento del mismo cuerpo.
  const repetido = await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion, { observaciones: 'sin hielo' }), token: sesion });
  // Responde 200 idempotente con el mismo pedido.
  assert.deepEqual([repetido.estado, repetido.cuerpo.idempotente, repetido.cuerpo.pedido.id_pedido, repetido.cabeceras.get('cache-control')], [200, true, nuevo.cuerpo.pedido.id_pedido, 'no-store']);
  // Otro contenido con la misma cotización responde 409 conflicto_idempotencia.
  const conflicto = await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion, { observaciones: 'otra' }), token: sesion });
  // Código fijo del contrato.
  assert.deepEqual([conflicto.estado, conflicto.cuerpo], [409, { error: 'conflicto_idempotencia' }]);
  // Solo hubo un pedido y un aviso push tras el COMMIT.
  await new Promise((resolver) => setImmediate(resolver));
  // Un pedido y un push.
  assert.deepEqual([almacen.confirmado.pedidos.length, avisos.length], [1, 1]);
});

// Caso de prueba: E17 deja de responder 503 en cotizacion_anterior: el repositorio real de pedidos queda conectado.
test('E17 deja de responder 503 en cotizacion_anterior: el repositorio real de pedidos queda conectado', async (t) => {
  // Monta la aplicación con edad verificada.
  const { pedir, iniciarSesion, cotizar } = await montar(t, { pedidos: { verificarEdad: edadVerificada } });
  // Sesión y primera cotización.
  const sesion = await iniciarSesion();
  // Cotización firmada.
  const cotizacion = await cotizar(sesion);
  // Antes de registrar, re-cotizar con la anterior no encuentra pedido y hereda la identidad.
  const antes = await pedir('POST', '/api/cotizaciones', { cuerpo: { ...cuerpoCotizacion(), cotizacion_anterior: cotizacion.token }, token: sesion });
  // Responde 200 con la identidad heredada y no 503.
  assert.deepEqual([antes.estado, antes.cuerpo.cotizacion.identidad_compra], [200, 'heredada']);
  // Registra el pedido.
  assert.equal((await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion), token: sesion })).estado, 201);
  // Ahora la re-cotización informa el pedido existente.
  const despues = await pedir('POST', '/api/cotizaciones', { cuerpo: { ...cuerpoCotizacion(), cotizacion_anterior: cotizacion.token }, token: sesion });
  // Responde 200 con el resumen del pedido.
  assert.deepEqual([despues.estado, Object.keys(despues.cuerpo), despues.cuerpo.pedido_existente.estado, despues.cuerpo.pedido_existente.total], [200, ['pedido_existente'], 'pendiente', '26.00']);
});

// Caso de prueba: sin verificador de edad en la composición real todo pedido queda bloqueado con 422 edad_no_verificada.
test('sin verificador de edad en la composición real todo pedido queda bloqueado con 422 edad_no_verificada', async (t) => {
  // Monta la aplicación sin verificador, como el launcher real.
  const { pedir, iniciarSesion, cotizar, almacen } = await montar(t, { pedidos: {} });
  // Sesión y cotización.
  const sesion = await iniciarSesion();
  // Cotización firmada.
  const cotizacion = await cotizar(sesion);
  // Cualquier intento de registrar se rechaza.
  const r = await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion), token: sesion });
  // Código del contrato y sin caché.
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [422, { error: 'edad_no_verificada' }, 'no-store']);
  // No existe una ruta alternativa que lo evite: ni un campo del cuerpo ni otra ruta.
  const alterna = await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion, { edad_verificada: true }), token: sesion });
  // El campo desconocido responde 400.
  assert.deepEqual([alterna.estado, alterna.cuerpo], [400, { error: 'entrada_invalida' }]);
  // Nada se escribió.
  assert.equal(almacen.confirmado.pedidos.length, 0);
});

// Caso de prueba: campos desconocidos (id_usuario, clave_idempotencia), cuerpo vacío y cuerpo grande: 400 y 413.
test('campos desconocidos (id_usuario, clave_idempotencia), cuerpo vacío y cuerpo grande: 400 y 413', async (t) => {
  // Monta la aplicación.
  const { pedir, iniciarSesion, cotizar } = await montar(t, { pedidos: { verificarEdad: edadVerificada } });
  // Sesión y cotización.
  const sesion = await iniciarSesion();
  // Cotización firmada.
  const cotizacion = await cotizar(sesion);
  // Campos que el cliente nunca debe aportar.
  for (const extra of [{ id_usuario: '99' }, { clave_idempotencia: 'abc' }, { detalles: [] }]) {
    // Envía el cuerpo con el campo extra.
    const r = await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion, extra), token: sesion });
    // Responde 400 sin eco de valores.
    assert.deepEqual([r.estado, r.cuerpo], [400, { error: 'entrada_invalida' }]);
  }
  // Sin cuerpo.
  const vacio = await pedir('POST', '/api/pedidos', { token: sesion });
  // Responde 400.
  assert.deepEqual([vacio.estado, vacio.cuerpo], [400, { error: 'entrada_invalida' }]);
  // JSON mal formado.
  const malo = await pedir('POST', '/api/pedidos', { crudo: '{no-json', token: sesion });
  // Responde 400.
  assert.deepEqual([malo.estado, malo.cuerpo], [400, { error: 'entrada_invalida' }]);
  // Cuerpo mayor de 8 kb.
  const grande = await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion, { observaciones: 'a'.repeat(9000) }), token: sesion });
  // Responde 413 por el límite HTTP.
  assert.equal(grande.estado, 413);
});

// Caso de prueba: token de cotización inválido: 422 cotizacion_invalida; total distinto: 409 precio_cambiado con el total firmado.
test('token de cotización inválido: 422 cotizacion_invalida; total distinto: 409 precio_cambiado con el total firmado', async (t) => {
  // Monta la aplicación.
  const { pedir, iniciarSesion, cotizar } = await montar(t, { pedidos: { verificarEdad: edadVerificada } });
  // Sesión y cotización.
  const sesion = await iniciarSesion();
  // Cotización firmada.
  const cotizacion = await cotizar(sesion);
  // Token manipulado.
  const manipulado = await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion, { cotizacion: `${cotizacion.token}x` }), token: sesion });
  // Responde 422.
  assert.deepEqual([manipulado.estado, manipulado.cuerpo], [422, { error: 'cotizacion_invalida' }]);
  // Total distinto del firmado.
  const caro = await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion, { total_cotizado: '25.00' }), token: sesion });
  // Responde 409 con detalle.
  assert.deepEqual([caro.estado, caro.cuerpo], [409, { error: 'precio_cambiado', detalle: { total_cotizado: '26.00' } }]);
});

// Caso de prueba: cotización caducada: 409 con detalle de vigencia y hora del servidor.
test('cotización caducada: 409 con detalle de vigencia y hora del servidor', async (t) => {
  // Monta la aplicación con reloj controlable.
  const { pedir, iniciarSesion, cotizar, reloj } = await montar(t, { pedidos: { verificarEdad: edadVerificada } });
  // Sesión y cotización en el instante inicial.
  const sesion = await iniciarSesion();
  // Cotización firmada.
  const cotizacion = await cotizar(sesion);
  // Pasan 700 segundos.
  reloj.ahora = INICIO + 700;
  // Intenta registrar.
  const r = await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion), token: sesion });
  // Responde 409 con ambos instantes en ISO-8601.
  assert.deepEqual([r.estado, r.cuerpo], [409, { error: 'cotizacion_caducada', detalle: { vigente_hasta: new Date((INICIO + 600) * 1000).toISOString(), hora_servidor: new Date((INICIO + 700) * 1000).toISOString() } }]);
});

// Caso de prueba: configuración de negocio ausente o fuera de horario cierra el registro con 409.
test('configuración de negocio ausente o fuera de horario cierra el registro con 409', async (t) => {
  // Sin fila de configuración.
  const sinConfig = await montar(t, { pedidos: { verificarEdad: edadVerificada }, almacen: crearAlmacen({ configuracion: null }) });
  // Sesión y cotización.
  const sesionA = await sinConfig.iniciarSesion();
  // Cotización firmada.
  const cotizacionA = await sinConfig.cotizar(sesionA);
  // Registro rechazado.
  const a = await sinConfig.pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacionA), token: sesionA });
  // Cierre por defecto.
  assert.deepEqual([a.estado, a.cuerpo], [409, { error: 'horario_no_configurado' }]);
  // Horario solo de lunes: el viernes está cerrado.
  const cerrado = await montar(t, { pedidos: { verificarEdad: edadVerificada }, almacen: crearAlmacen({ configuracion: configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 1, abre: '14:00', cierra: '24:00' }] } }) }) });
  // Sesión y cotización.
  const sesionB = await cerrado.iniciarSesion();
  // Cotización firmada.
  const cotizacionB = await cerrado.cotizar(sesionB);
  // Registro rechazado.
  const b = await cerrado.pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacionB), token: sesionB });
  // Fuera de horario.
  assert.deepEqual([b.estado, b.cuerpo], [409, { error: 'fuera_de_horario' }]);
});

// Caso de prueba: agotados los reintentos 1213/1205: 503 conflicto_concurrencia con cabecera Retry-After.
test('agotados los reintentos 1213/1205: 503 conflicto_concurrencia con cabecera Retry-After', async (t) => {
  // Tres interbloqueos seguidos.
  const almacen = crearAlmacen({ fallos: { crearPago: [errorRepo('interbloqueo'), errorRepo('espera_bloqueo'), errorRepo('interbloqueo')] } });
  // Monta la aplicación.
  const { pedir, iniciarSesion, cotizar } = await montar(t, { pedidos: { verificarEdad: edadVerificada }, almacen });
  // Sesión y cotización.
  const sesion = await iniciarSesion();
  // Cotización firmada.
  const cotizacion = await cotizar(sesion);
  // Intenta registrar.
  const r = await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion), token: sesion });
  // Responde 503 con el código del contrato y sin caché.
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [503, { error: 'conflicto_concurrencia' }, 'no-store']);
  // Indica esperar un segundo.
  assert.equal(r.cabeceras.get('retry-after'), '1');
  // No quedó ninguna fila.
  assert.equal(almacen.confirmado.pedidos.length, 0);
});

// Caso de prueba: un fallo interno responde 503 no_disponible sin detalles; sin claves configuradas también.
test('un fallo interno responde 503 no_disponible sin detalles; sin claves configuradas también', async (t) => {
  // Falla la escritura del pedido con un error con SQL.
  const almacen = crearAlmacen({ fallos: { crearPedido: [new Error('INSERT INTO secreto')] } });
  // Monta la aplicación.
  const { pedir, iniciarSesion, cotizar } = await montar(t, { pedidos: { verificarEdad: edadVerificada }, almacen });
  // Sesión y cotización.
  const sesion = await iniciarSesion();
  // Cotización firmada.
  const cotizacion = await cotizar(sesion);
  // Intenta registrar.
  const r = await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion), token: sesion });
  // Respuesta controlada.
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('retry-after')], [503, { error: 'no_disponible' }, null]);
  // Sin configuración de claves, el servicio no registra.
  const sinClaves = await montar(t, { pedidos: { configuracion: {}, verificarEdad: edadVerificada } });
  // Sesión.
  const sesion2 = await sinClaves.iniciarSesion();
  // Cuerpo estructuralmente válido con un token cualquiera.
  const vacio = await sinClaves.pedir('POST', '/api/pedidos', { cuerpo: { cotizacion: 'a.b', total_cotizado: '1.00', metodo_pago: 'efectivo' }, token: sesion2 });
  // Responde 503.
  assert.deepEqual([vacio.estado, vacio.cuerpo], [503, { error: 'no_disponible' }]);
});

// Caso de prueba: sin la composición de pedidos la ruta no existe, ni su CORS.
test('sin la composición de pedidos la ruta no existe, ni su CORS', async (t) => {
  // Monta la aplicación sin pedidos.
  const { pedir, iniciarSesion } = await montar(t, { pedidos: null });
  // Sesión.
  const sesion = await iniciarSesion();
  // La ruta no se registró.
  const r = await pedir('POST', '/api/pedidos', { cuerpo: { x: 1 }, token: sesion });
  // Responde 404 de ruta desconocida.
  assert.deepEqual([r.estado, r.cuerpo], [404, { error: 'no_encontrado' }]);
  // La preflight tampoco recibe cabeceras de CORS.
  const previa = await pedir('OPTIONS', '/api/pedidos', { origen: 'https://localhost' });
  // Sin permiso de origen.
  assert.equal(previa.cabeceras.get('access-control-allow-origin'), null);
});

// Caso de prueba: CORS de pedidos: solo el origen de Capacitor, solo POST y la preflight termina sin cuerpo.
test('CORS de pedidos: solo el origen de Capacitor, solo POST y la preflight termina sin cuerpo', async (t) => {
  // Monta la aplicación con pedidos.
  const { pedir } = await montar(t, { pedidos: { verificarEdad: edadVerificada } });
  // Preflight del origen permitido.
  const previa = await pedir('OPTIONS', '/api/pedidos', { origen: 'https://localhost' });
  // Termina sin cuerpo.
  assert.equal(previa.estado, 204);
  // Origen, método y cabeceras acordados.
  assert.deepEqual(['origin', 'methods', 'headers'].map((n) => previa.cabeceras.get(`access-control-allow-${n}`)), ['https://localhost', 'POST', 'Content-Type, Authorization']);
  // Sin credenciales ni cookies.
  assert.equal(previa.cabeceras.get('access-control-allow-credentials'), null);
  // La respuesta varía por origen y no se guarda en caché.
  assert.deepEqual([previa.cabeceras.get('vary'), previa.cabeceras.get('cache-control')], ['Origin', 'no-store']);
  // Un origen ajeno no recibe permiso.
  assert.equal((await pedir('OPTIONS', '/api/pedidos', { origen: 'https://ajeno.test' })).cabeceras.get('access-control-allow-origin'), null);
});

// Caso de prueba: el token de cotización, el de sesión y las claves no aparecen en los registros del servidor.
test('el token de cotización, el de sesión y las claves no aparecen en los registros del servidor', async (t) => {
  // Acumula todo lo que se escriba en los registros del proceso.
  const registros = [];
  // Guarda las funciones originales.
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  // Sustituye cada función por un colector.
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  // Restaura al terminar la prueba.
  t.after(() => Object.assign(console, originales));
  // Falla la escritura con un mensaje interno y avisa con un push que rechaza.
  const almacen = crearAlmacen({ fallos: { crearPedido: [new Error('INSERT secreto-interno'), null] } });
  // Monta la aplicación.
  const { pedir, iniciarSesion, cotizar } = await montar(t, { pedidos: { verificarEdad: edadVerificada, notificarPush: async () => { throw new Error('push-secreto'); } }, almacen });
  // Sesión y cotización.
  const sesion = await iniciarSesion();
  // Cotización firmada.
  const cotizacion = await cotizar(sesion);
  // Primer intento: falla con 503.
  assert.equal((await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion), token: sesion })).estado, 503);
  // Segundo intento: 201 con el push que rechaza.
  assert.equal((await pedir('POST', '/api/pedidos', { cuerpo: cuerpoPedido(cotizacion), token: sesion })).estado, 201);
  // Cede un turno para el cierre de las respuestas y el aviso.
  await new Promise((resolver) => setImmediate(resolver));
  // Hubo un registro de acceso con método, ruta y estado.
  assert.equal(registros.some((linea) => linea.includes('POST /api/pedidos -> 201')), true);
  // Ningún registro contiene secretos.
  for (const linea of registros) for (const secreto of [cotizacion.token, sesion, CLAVE.toString('utf8'), CLAVE_PEDIDOS.toString('utf8'), 'secreto-interno', 'push-secreto']) assert.equal(linea.includes(secreto), false);
});
