// TSK-086 (E17). Humo HTTP de POST /api/cotizaciones sobre la aplicación compuesta, con repositorios en memoria y sin MySQL.
// Cubre autenticación y autorización (401/403), cabecera no-store, 400/413/422/503, CORS, herencia por HTTP, avisos de existencias y que el token no se registre (Q-05, Q-10, Q-15, Q-17).
// Claves y datos ficticios; la duración de 600 s es el valor PROVISIONAL de pruebas.

// Aserciones estrictas de Node, que comparan sin conversiones implícitas.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';
// Framework HTTP real para el humo en el bucle local (dependencia de desarrollo ya instalada).
import express from 'express';

// Composición real de la aplicación.
import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
// Gestor del token, para leer el contenido de la cotización emitida.
import { crearGestorToken } from '../src/utils/cotizacionToken.js';
// Derivación del código del pedido.
import { derivarCodigoPedido } from '../src/utils/codigoPedido.js';
// Apertura del servidor en un puerto efímero que fetch no bloquee.
import { abrirServidorLocal } from './dobles/servidorLocal.js';
// TSK-114: clave de revocación ficticia y dobles de la lectura del hash y de la consulta de cierres.
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

// Clave ficticia de firma de cotizaciones.
const CLAVE = Buffer.from('clave-ficticia-de-cotizacion-0001-xx', 'utf8');
// Clave ficticia del código de pedido.
const CLAVE_PEDIDOS = Buffer.from('clave-ficticia-del-codigo-pedido-001', 'utf8');
// Primer identificador de cotización ficticio.
const ID_1 = 'AAAAAAAAAAAAAAAAAAAAAA';
// Segundo identificador de cotización ficticio.
const ID_2 = 'BBBBBBBBBBBBBBBBBBBBBB';
// Instante fijo del reloj de la cotización, en segundos UTC.
const INICIO = 1_800_000_000;
// Solicitud de registro con datos inventados.
const SOLICITUD = Object.freeze({ nombre_completo: 'Persona Ficticia', correo: 'ficticia@example.test', telefono: '0990000000', contrasena: 'clave-ficticia', fecha_nacimiento: '1990-01-01', acepta_terminos: true });
// Catálogo ficticio del repositorio doble.
const CATALOGO = Object.freeze([
  // Producto de 10.50.
  { id_producto: '1', nombre: 'Vino ficticio', precio: '10.50', disponible: true },
  // Producto de 5.00.
  { id_producto: '2', nombre: 'Ron ficticio', precio: '5.00', disponible: true }
]);

// Monta la aplicación compuesta y un cliente HTTP; devuelve también las cuentas en memoria para cambiar el rol.
async function montar(t, { cotizaciones } = {}) {
  // Cuentas en memoria.
  const cuentas = [];
  // Repositorios dobles.
  const repositorios = {
    // Alta de cuentas Usuario: asigna un identificador consecutivo y las deja activas.
    registro: { crearUsuario: async (datos) => { const id_usuario = String(cuentas.length + 1); cuentas.push({ ...datos, id_usuario, rol: 'Usuario', estado: 'activo' }); return { id_usuario }; } },
    // Lectura por correo.
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    // Lectura por identificador.
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    // Permisos del Administrador (sin uso aquí).
    permisos: { codigosDeRol: async () => [] },
    // Auditoría en memoria (sin uso aquí); TSK-114: sin cierres persistidos.
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    // Listados no usados.
    listados: {}
  };
  // Aplicación compuesta; sin "cotizaciones" la ruta no se registra.
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, cotizaciones, entorno: ENTORNO_REVOCACION });
  // Abre un puerto efímero permitido en el bucle local y lo cierra al terminar la prueba.
  const servidor = await abrirServidorLocal(app, t);
  // Envía una solicitud y devuelve estado, cuerpo y cabeceras.
  const pedir = async (method, ruta, { cuerpo, token, origen } = {}) => {
    // Hace la solicitud real contra el puerto efímero.
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(origen ? { Origin: origen } : {}), ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    // Lee el texto de la respuesta, vacío en 204.
    const texto = await r.text();
    // Resume la respuesta en estado, cuerpo y cabeceras.
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  // Registra una cuenta Usuario e inicia sesión; devuelve el JWT de sesión.
  const iniciarSesion = async () => {
    // Da de alta la cuenta y comprueba el 201.
    assert.equal((await pedir('POST', '/api/usuarios/registro', { cuerpo: SOLICITUD })).estado, 201);
    // Inicia sesión con esa cuenta.
    const sesion = await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: SOLICITUD.correo, contrasena: SOLICITUD.contrasena } });
    // La sesión debe ser correcta.
    assert.equal(sesion.estado, 200);
    // Entrega el token de sesión.
    return sesion.cuerpo.token;
  };
  // Entrega el cliente HTTP, el inicio de sesión y las cuentas.
  return { pedir, iniciarSesion, cuentas };
}

// Configuración de cotizaciones completa y ficticia con lectura de catálogo doble.
function cotizacionesCompletas(extra = {}) {
  // Cola de identificadores para el generador.
  const cola = [ID_1, ID_2];
  // Devuelve la composición que recibe la aplicación.
  return {
    // Clave, duración provisional de pruebas y tope.
    configuracion: { clave: CLAVE, kid: 'k1', clavePedidos: CLAVE_PEDIDOS, duracionSegundos: 600, topeSegundos: 1800 },
    // Lectura doble por identificadores.
    leerProductosPorIds: async (ids) => CATALOGO.filter((p) => ids.includes(p.id_producto)),
    // Reloj fijo.
    ahoraSegundos: () => INICIO,
    // Generador determinista de identificadores.
    generarIdCotizacion: () => cola.shift(),
    // Sustituciones de cada prueba.
    ...extra
  };
}

// Cuerpo válido de retiro.
const cuerpo = (cambios = {}) => ({ modalidad_entrega: 'retiro', detalles: [{ id_producto: '1', cantidad: 2 }, { id_producto: '2', cantidad: 1 }], ...cambios });

test('Q-05 sin sesión o con un token inválido responde 401 sesion_no_valida y sin caché', async (t) => {
  // Monta la aplicación con cotizaciones.
  const { pedir } = await montar(t, { cotizaciones: cotizacionesCompletas() });
  // Solicita sin cabecera Authorization.
  const sinToken = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo() });
  // Responde 401 con el código fijo.
  assert.deepEqual([sinToken.estado, sinToken.cuerpo], [401, { error: 'sesion_no_valida' }]);
  // La respuesta no se almacena en caché.
  assert.equal(sinToken.cabeceras.get('cache-control'), 'no-store');
  // Solicita con un token que no es un JWT de sesión.
  const falso = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo(), token: 'a'.repeat(40) });
  // También responde 401.
  assert.deepEqual([falso.estado, falso.cuerpo], [401, { error: 'sesion_no_valida' }]);
});

test('Q-05 un Usuario autenticado cotiza: 200, no-store, token de dos partes y titular firmado', async (t) => {
  // Monta la aplicación con cotizaciones.
  const { pedir, iniciarSesion } = await montar(t, { cotizaciones: cotizacionesCompletas() });
  // Inicia la sesión del Usuario.
  const token = await iniciarSesion();
  // Cotiza.
  const r = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo(), token });
  // Responde 200.
  assert.equal(r.estado, 200);
  // Nunca se almacena en caché.
  assert.equal(r.cabeceras.get('cache-control'), 'no-store');
  // El total cotizado es el esperado.
  assert.equal(r.cuerpo.cotizacion.total_cotizado, '26.00');
  // La identidad es la generada por el servidor.
  assert.equal(r.cuerpo.cotizacion.id_cotizacion, ID_1);
  // La vigencia es la configurada.
  assert.equal(r.cuerpo.cotizacion.vigencia_segundos, 600);
  // El token tiene dos partes.
  assert.equal(r.cuerpo.cotizacion.token.split('.').length, 2);
  // Verifica el token firmado; la primera cuenta registrada tiene el identificador 1.
  const verificado = crearGestorToken({ claves: { k1: CLAVE }, kidActivo: 'k1' }).verificar(r.cuerpo.cotizacion.token, { idUsuario: '1' });
  // El titular firmado es el de la sesión.
  assert.equal(verificado.valido, true);
});

test('Q-05 un campo desconocido (id_usuario) responde 400 y un cuerpo mayor de 8 kb responde 413', async (t) => {
  // Monta la aplicación con cotizaciones.
  const { pedir, iniciarSesion } = await montar(t, { cotizaciones: cotizacionesCompletas() });
  // Inicia la sesión.
  const token = await iniciarSesion();
  // El cliente intenta aportar su identificador.
  const ajeno = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo({ id_usuario: '99' }), token });
  // Se rechaza con 400.
  assert.deepEqual([ajeno.estado, ajeno.cuerpo], [400, { error: 'entrada_invalida' }]);
  // Envía una solicitud sin cuerpo.
  const vacio = await pedir('POST', '/api/cotizaciones', { token });
  // Se rechaza con 400.
  assert.deepEqual([vacio.estado, vacio.cuerpo], [400, { error: 'entrada_invalida' }]);
  // Envía una cotización anterior que no es cadena.
  const noCadena = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo({ cotizacion_anterior: 5 }), token });
  // Un cuerpo mal formado responde 400.
  assert.deepEqual([noCadena.estado, noCadena.cuerpo], [400, { error: 'entrada_invalida' }]);
  // Envía un cuerpo que supera los 8 kb.
  const grande = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo({ cotizacion_anterior: 'a'.repeat(9000) }), token });
  // El límite HTTP existente responde 413.
  assert.equal(grande.estado, 413);
});

test('Q-17 una cotización anterior vacía o inválida dentro del límite HTTP responde 422 y no 400', async (t) => {
  // Monta la aplicación con cotizaciones.
  const { pedir, iniciarSesion } = await montar(t, { cotizaciones: cotizacionesCompletas({ buscarPedidoPorCodigo: async () => null }) });
  // Inicia la sesión.
  const token = await iniciarSesion();
  // Recorre cadenas que no pueden ser un token: vacía, corta, larga sin punto y con muchos puntos.
  for (const anterior of ['', 'x', 'a'.repeat(7000), `${'a'.repeat(100)}.${'b'.repeat(100)}.${'c'.repeat(100)}`]) {
    // Envía la cotización anterior inválida.
    const r = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo({ cotizacion_anterior: anterior }), token });
    // Responde 422 con el código fijo, sin pista sobre la causa.
    assert.deepEqual([r.estado, r.cuerpo], [422, { error: 'cotizacion_invalida' }]);
    // La respuesta tampoco se almacena en caché.
    assert.equal(r.cabeceras.get('cache-control'), 'no-store');
  }
});

test('Q-05 si el rol vigente deja de ser Usuario responde 403 sin_permiso', async (t) => {
  // Monta la aplicación con cotizaciones.
  const { pedir, iniciarSesion, cuentas } = await montar(t, { cotizaciones: cotizacionesCompletas() });
  // Inicia la sesión de la cuenta Usuario.
  const token = await iniciarSesion();
  // El rol actual manda sobre el token ya emitido.
  cuentas[0].rol = 'Administrador';
  // Solicita con la cuenta que ya no es Usuario.
  const r = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo(), token });
  // La cuenta existe y está activa, pero responde 403.
  assert.deepEqual([r.estado, r.cuerpo], [403, { error: 'sin_permiso' }]);
  // Restaura el rol.
  cuentas[0].rol = 'Usuario';
  // Desactiva la cuenta.
  cuentas[0].estado = 'inactivo';
  // Solicita con la cuenta desactivada.
  const inactiva = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo(), token });
  // Una cuenta desactivada es una sesión no válida.
  assert.deepEqual([inactiva.estado, inactiva.cuerpo], [401, { error: 'sesion_no_valida' }]);
});

test('Q-22 sin clave ni duración configuradas responde 503 no_disponible', async (t) => {
  // La composición recibe una configuración vacía: nada tiene valor por defecto.
  const { pedir, iniciarSesion } = await montar(t, { cotizaciones: cotizacionesCompletas({ configuracion: {} }) });
  // Inicia la sesión.
  const token = await iniciarSesion();
  // Una solicitud válida no emite cotización.
  const r = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo(), token });
  // Responde 503 con el código fijo.
  assert.deepEqual([r.estado, r.cuerpo], [503, { error: 'no_disponible' }]);
  // También sin caché.
  assert.equal(r.cabeceras.get('cache-control'), 'no-store');
});

test('sin la composición de cotizaciones la ruta no existe', async (t) => {
  // Monta la aplicación sin "cotizaciones".
  const { pedir, iniciarSesion } = await montar(t);
  // Inicia la sesión.
  const token = await iniciarSesion();
  // Solicita la ruta, que no se registró.
  const r = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo(), token });
  // Responde 404 de ruta desconocida.
  assert.deepEqual([r.estado, r.cuerpo], [404, { error: 'no_encontrado' }]);
});

test('CORS de cotizaciones: solo el origen de Capacitor, solo POST y la preflight termina sin cuerpo', async (t) => {
  // Monta la aplicación con cotizaciones.
  const { pedir } = await montar(t, { cotizaciones: cotizacionesCompletas() });
  // Envía la preflight del origen permitido.
  const previa = await pedir('OPTIONS', '/api/cotizaciones', { origen: 'https://localhost' });
  // Termina sin cuerpo.
  assert.equal(previa.estado, 204);
  // Las cabeceras acordadas son origen, método POST y cabeceras permitidas.
  assert.deepEqual(['origin', 'methods', 'headers'].map((n) => previa.cabeceras.get(`access-control-allow-${n}`)), ['https://localhost', 'POST', 'Content-Type, Authorization']);
  // Un origen ajeno no recibe permiso.
  assert.equal((await pedir('OPTIONS', '/api/cotizaciones', { origen: 'https://ajeno.test' })).cabeceras.get('access-control-allow-origin'), null);
});

test('Q-05 con existencias reales los avisos informan agotado y cantidad superior sin bloquear la cotización', async (t) => {
  // Existencias ficticias: el producto 1 tiene 1 unidad y el 2 ninguna.
  const existencias = new Map([['1', 1], ['2', 0]]);
  // Monta la aplicación con la lectura de existencias inyectada.
  const { pedir, iniciarSesion } = await montar(t, { cotizaciones: cotizacionesCompletas({ leerExistenciasPorIds: async () => existencias }) });
  // Inicia la sesión.
  const token = await iniciarSesion();
  // Pide 2 unidades del producto 1 y 1 del producto 2.
  const r = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo(), token });
  // La cotización se emite igual.
  assert.equal(r.estado, 200);
  // Los avisos informan las existencias reales.
  assert.deepEqual(r.cuerpo.cotizacion.avisos, [{ id_producto: '1', aviso: 'existencias_insuficientes', disponible: 1 }, { id_producto: '2', aviso: 'sin_existencias', disponible: 0 }]);
});

test('Q-16 y Q-17 por HTTP: re-cotizar con la anterior hereda la identidad y, si el pedido existe, responde pedido_existente', async (t) => {
  // Pedidos ficticios existentes por código; vacío al principio.
  const pedidos = new Map();
  // Monta la aplicación con una búsqueda de pedido doble.
  const { pedir, iniciarSesion } = await montar(t, { cotizaciones: cotizacionesCompletas({ buscarPedidoPorCodigo: async (codigo) => pedidos.get(codigo) ?? null }) });
  // Inicia la sesión.
  const token = await iniciarSesion();
  // Primera cotización.
  const primera = (await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo(), token })).cuerpo.cotizacion;
  // Re-cotiza la misma compra con la anterior.
  const segunda = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo({ cotizacion_anterior: primera.token }), token });
  // Responde 200.
  assert.equal(segunda.estado, 200);
  // Hereda la identidad de la compra.
  assert.equal(segunda.cuerpo.cotizacion.identidad_compra, 'heredada');
  // El identificador es el mismo.
  assert.equal(segunda.cuerpo.cotizacion.id_cotizacion, primera.id_cotizacion);
  // Deriva el código que tendrá el pedido de esa compra.
  const codigo = derivarCodigoPedido({ clave: CLAVE_PEDIDOS, idUsuario: '1', idCotizacion: primera.id_cotizacion });
  // Ahora «existe» el pedido de esa compra (lo creará E1 en el incremento 2).
  pedidos.set(codigo, { id_pedido: '9', id_usuario: '1', codigo, estado: 'pendiente', total: '26.00', fecha_pedido: new Date('2026-12-17T15:00:00.000Z') });
  // La re-cotización con la misma anterior consulta el pedido.
  const existente = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo({ cotizacion_anterior: primera.token }), token });
  // Responde 200 solo con el resumen del pedido existente.
  assert.deepEqual([existente.estado, existente.cuerpo], [200, { pedido_existente: { id_pedido: '9', codigo, estado: 'pendiente', total: '26.00', fecha_pedido: '2026-12-17T15:00:00.000Z' } }]);
  // Tampoco se almacena en caché.
  assert.equal(existente.cabeceras.get('cache-control'), 'no-store');
  // Una anterior manipulada se rechaza.
  const manipulada = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo({ cotizacion_anterior: `${primera.token}x` }), token });
  // Responde 422 con el código fijo.
  assert.deepEqual([manipulada.estado, manipulada.cuerpo], [422, { error: 'cotizacion_invalida' }]);
});

test('Q-10 el token de cotización, el de sesión y las claves no aparecen en los registros del servidor', async (t) => {
  // Acumula todo lo que se escriba en los registros del proceso durante la prueba.
  const registros = [];
  // Guarda las funciones originales de registro.
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  // Sustituye cada función por un colector.
  for (const nombre of Object.keys(originales)) {
    // El colector une los argumentos en un texto.
    console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  }
  // Restaura los registros originales al terminar la prueba.
  t.after(() => Object.assign(console, originales));
  // Interruptor para provocar un error interno de lectura.
  let fallar = false;
  // Monta la aplicación con una lectura que falla cuando se activa el interruptor.
  const { pedir, iniciarSesion } = await montar(t, { cotizaciones: cotizacionesCompletas({ leerProductosPorIds: async (ids) => { if (fallar) throw new Error('SELECT secreto-interno'); return CATALOGO.filter((p) => ids.includes(p.id_producto)); } }) });
  // Inicia la sesión.
  const sesion = await iniciarSesion();
  // Cotización correcta.
  const ok = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo(), token: sesion });
  // Token emitido.
  const emitido = ok.cuerpo.cotizacion.token;
  // Solicitud con anterior (responde 503 porque la prueba no inyecta la búsqueda de pedidos).
  await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo({ cotizacion_anterior: emitido }), token: sesion });
  // Activa el fallo interno de lectura.
  fallar = true;
  // Repite la cotización con la lectura rota.
  const roto = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo(), token: sesion });
  // El error se traduce sin detalles.
  assert.deepEqual([roto.estado, roto.cuerpo], [503, { error: 'no_disponible' }]);
  // Cede un turno para que se escriban los registros de cierre de cada respuesta.
  await new Promise((resolver) => setImmediate(resolver));
  // Hubo al menos un registro de acceso con método, ruta y estado.
  assert.equal(registros.some((linea) => linea.includes('POST /api/cotizaciones -> 200')), true);
  // Revisa cada registro.
  for (const linea of registros) {
    // Ninguno contiene el token de cotización.
    assert.equal(linea.includes(emitido), false);
    // Ninguno contiene el token de sesión.
    assert.equal(linea.includes(sesion), false);
    // Ninguno contiene la clave de firma.
    assert.equal(linea.includes(CLAVE.toString('utf8')), false);
    // Ninguno contiene la clave del código de pedido.
    assert.equal(linea.includes(CLAVE_PEDIDOS.toString('utf8')), false);
    // Ninguno contiene el mensaje interno del fallo de lectura.
    assert.equal(linea.includes('secreto-interno'), false);
  }
});

test('Q-05 domicilio por HTTP: total con 5.00 de entrega dentro de Junín, 422 fuera, 409 sin lector y retiro sin costo', async (t) => {
  const direcciones = { 5: { latitud: '-0.93440000', longitud: '-80.21280000' }, 6: { latitud: '-0.84500000', longitud: '-80.16000000' } };
  const { pedir, iniciarSesion } = await montar(t, { cotizaciones: cotizacionesCompletas({ leerDireccion: async (id) => direcciones[id] ?? null }) });
  const token = await iniciarSesion();
  const dentro = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo({ modalidad_entrega: 'domicilio', id_direccion: '5' }), token });
  const datos = dentro.cuerpo.cotizacion ?? dentro.cuerpo;
  assert.deepEqual([dentro.estado, datos.subtotal, datos.costo_entrega, datos.total_cotizado], [200, '26.00', '5.00', '31.00']);
  const fuera = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo({ modalidad_entrega: 'domicilio', id_direccion: '6' }), token });
  assert.deepEqual([fuera.estado, fuera.cuerpo], [422, { error: 'fuera_de_cobertura' }]);
  const retiro = await pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo(), token });
  const datosRetiro = retiro.cuerpo.cotizacion ?? retiro.cuerpo;
  assert.deepEqual([retiro.estado, datosRetiro.costo_entrega, datosRetiro.total_cotizado], [200, '0.00', '26.00']);
  const sin = await montar(t, { cotizaciones: cotizacionesCompletas() });
  const tokenSin = await sin.iniciarSesion();
  const rechazo = await sin.pedir('POST', '/api/cotizaciones', { cuerpo: cuerpo({ modalidad_entrega: 'domicilio', id_direccion: '5' }), token: tokenSin });
  assert.deepEqual([rechazo.estado, rechazo.cuerpo], [409, { error: 'cobertura_no_configurada' }]);
});
