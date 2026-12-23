import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ErrorAdministracion } from '../src/services/administracionService.js';
import { MOTIVO_CANCELACION_TITULAR, crearCancelacionUsuarioService } from '../src/services/pedidoCancelacionUsuarioService.js';
import { ErrorPedido } from '../src/services/pedidoService.js';
import { pagoBase, pedidoBase } from './dobles/confirmacionDobles.js';
import { CLAVE, CLAVE_PEDIDOS, INICIO } from './dobles/pedidoDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const TITULAR = '7';
const MOTIVO = 'Me equivoqué de productos';
const OPERACIONES_REGISTRO = ['buscarPorCodigo', 'leerTelefonoUsuario', 'leerConfiguracionNegocio', 'listarAdministradoresActivos', 'bloquearProductoActivo', 'crearPedido', 'crearDetalles', 'crearPago', 'crearHistorial', 'crearAuditoria', 'crearNotificaciones'];

function crearAlmacen({ estado = 'pendiente', pago = pagoBase(), fallos = {}, pedido = pedidoBase(), titular = TITULAR, administradores = ['10', '11'] } = {}) {
  let bd = { pedido: pedido === null ? null : { ...pedido, estado, id_usuario: titular }, pago: pago === null ? null : { ...pago }, inventario: new Map([['1', 10], ['2', 3]]), historial: [], auditorias: [], notificaciones: [] };
  let copia = null;
  let actual = null;
  let contador = 0;
  let cola = Promise.resolve();
  const eventos = [];
  const accedidas = new Set();

  const pasar = (nombre) => {
    accedidas.add(nombre);
    const pendientes = fallos[nombre];
    if (Array.isArray(pendientes) && pendientes.length > 0) {
      const siguiente = pendientes.shift();
      if (siguiente !== null) throw siguiente;
    }
  };
  const exigir = (t, nombre) => {
    if (t !== actual || copia === null) throw new Error(`fuera-de-transaccion:${nombre}`);
  };

  const operaciones = {
    async bloquearPedido(id, t) { exigir(t, 'bloquearPedido'); pasar('bloquearPedido'); return copia.pedido !== null && copia.pedido.id_pedido === id ? { ...copia.pedido } : null; },
    async leerPagoPedido(id, t) { exigir(t, 'leerPagoPedido'); pasar('leerPagoPedido'); return copia.pago === null ? null : { ...copia.pago }; },
    async actualizarEstadoPedido(id, desde, hacia, fecha, t) {
      exigir(t, 'actualizarEstadoPedido');
      pasar('actualizarEstadoPedido');
      if (Array.isArray(fallos.filasEstado) && fallos.filasEstado.length > 0) return fallos.filasEstado.shift();
      if (copia.pedido.id_pedido !== id || copia.pedido.estado !== desde) return 0;
      copia.pedido.estado = hacia;
      return 1;
    },
    async crearHistorial(datos, t) { exigir(t, 'crearHistorial'); pasar('crearHistorial'); copia.historial.push(datos); },
    async crearAuditoria(datos, t) { exigir(t, 'crearAuditoria'); pasar('crearAuditoria'); copia.auditorias.push(datos); },
    async crearNotificaciones(filas, t) { exigir(t, 'crearNotificaciones'); pasar('crearNotificaciones'); copia.notificaciones.push(...filas); },
    async listarAdministradoresActivos(t) { exigir(t, 'listarAdministradoresActivos'); pasar('listarAdministradoresActivos'); return [...administradores]; }
  };
  const noUsadas = Object.fromEntries(OPERACIONES_REGISTRO.filter((nombre) => !Object.hasOwn(operaciones, nombre)).map((nombre) => [nombre, async () => { throw new Error(`no-usado:${nombre}`); }]));
  const repositorio = { ...noUsadas, ...operaciones };

  async function enTransaccion(trabajo) {
    const anterior = cola;
    let liberar;
    cola = new Promise((resolver) => { liberar = resolver; });
    await anterior;
    contador += 1;
    actual = { id: contador };
    copia = structuredClone(bd);
    eventos.push(`begin:${contador}`);
    try {
      const resultado = await trabajo(actual);
      bd = copia;
      eventos.push(`commit:${contador}`);
      return resultado;
    } catch (error) {
      eventos.push(`rollback:${contador}`);
      throw error;
    } finally {
      copia = null;
      actual = null;
      liberar();
    }
  }

  return { repositorio, enTransaccion, estado: () => bd, eventos, accedidas };
}

function montarServicio(opciones = {}, extra = {}) {
  const almacen = crearAlmacen(opciones);
  const servicio = crearCancelacionUsuarioService({ repositorio: almacen.repositorio, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => INICIO, esperar: async () => {}, aleatorio: () => 0, ...extra });
  return { servicio, almacen };
}

const resumenError = (error) => [error.estado, error.codigo];
const rechazo = async (promesa) => { try { await promesa; } catch (error) { return error; } return assert.fail('Se esperaba un rechazo.'); };
const sinEscrituras = (almacen, estado, pago = 'pendiente') => {
  const e = almacen.estado();
  assert.deepEqual([e.pedido.estado, e.pago.estado, e.historial.length, e.auditorias.length, e.notificaciones.length], [estado, pago, 0, 0, 0]);
};

test('el titular cancela su pedido pendiente: historial, auditoría con origen titular, notificación y pago intacto; sin tocar el inventario', async () => {
  const { servicio, almacen } = montarServicio();
  const r = await servicio.cancelar(TITULAR, '5', {});
  assert.deepEqual([r.idempotente, r.pedido.estado, r.pedido.codigo, r.pedido.pago], [false, 'cancelado', 'PED-CODIGO-FICTICIO', { metodo: 'efectivo', estado: 'pendiente', monto: '26.00' }]);
  const e = almacen.estado();
  assert.deepEqual([e.pedido.estado, e.pago.estado, [...e.inventario]], ['cancelado', 'pendiente', [['1', 10], ['2', 3]]]);
  assert.deepEqual([e.historial[0].estado_anterior, e.historial[0].estado_nuevo, e.historial[0].id_usuario, e.historial[0].motivo], ['pendiente', 'cancelado', TITULAR, MOTIVO_CANCELACION_TITULAR]);
  assert.deepEqual([e.auditorias[0].accion, e.auditorias[0].entidad, e.auditorias[0].id_registro, e.auditorias[0].id_usuario, e.auditorias[0].detalle], ['cancelar_pedido', 'pedidos', '5', TITULAR, { estado_anterior: 'pendiente', estado_nuevo: 'cancelado', origen: 'titular' }]);
  assert.deepEqual([e.notificaciones[0].id_usuario, e.notificaciones[0].tipo, e.notificaciones[0].mensaje, e.notificaciones[0].leida], [TITULAR, 'pedido_cancelado', 'Pedido cancelado PED-CODIGO-FICTICIO', false]);
  assert.deepEqual(almacen.eventos, ['begin:1', 'commit:1']);
  assert.deepEqual([...almacen.accedidas].sort(), ['actualizarEstadoPedido', 'bloquearPedido', 'crearAuditoria', 'crearHistorial', 'crearNotificaciones', 'leerPagoPedido', 'listarAdministradoresActivos']);
});

test('el titular y los Administradores activos reciben una notificación interna con solo el tipo y el código del pedido, sin motivo ni datos personales ni push', async () => {
  const avisos = [];
  const { servicio, almacen } = montarServicio({}, { notificarPush: async (datos) => { avisos.push(datos); } });
  await servicio.cancelar(TITULAR, '5', { motivo: MOTIVO });
  const e = almacen.estado();
  assert.deepEqual(e.notificaciones.map((n) => [n.id_usuario, n.titulo, n.mensaje, n.tipo, n.leida]), [[TITULAR, 'Pedido cancelado', 'Pedido cancelado PED-CODIGO-FICTICIO', 'pedido_cancelado', false], ['10', 'Pedido cancelado', 'Pedido cancelado PED-CODIGO-FICTICIO', 'pedido_cancelado', false], ['11', 'Pedido cancelado', 'Pedido cancelado PED-CODIGO-FICTICIO', 'pedido_cancelado', false]]);
  assert.deepEqual(Object.keys(e.notificaciones[1]).sort(), ['created_at', 'fecha', 'id_usuario', 'leida', 'mensaje', 'tipo', 'titulo', 'updated_at']);
  assert.equal(JSON.stringify(e.notificaciones).includes(MOTIVO), false);
  assert.equal(JSON.stringify(e.notificaciones).includes('Persona'), false);
  assert.deepEqual(avisos, []);
  const sinAdministradores = montarServicio({ administradores: [] });
  await sinAdministradores.servicio.cancelar(TITULAR, '5', {});
  assert.deepEqual(sinAdministradores.almacen.estado().notificaciones.map((n) => n.id_usuario), [TITULAR]);
});

test('un fallo al listar o notificar a los Administradores revierte toda la cancelación, igual que el aviso de pedido nuevo', async () => {
  for (const fallos of [{ listarAdministradoresActivos: [new Error('SELECT secreto-interno')] }, { crearNotificaciones: [null, new Error('INSERT secreto-interno')] }]) {
    const { servicio, almacen } = montarServicio({ fallos });
    const error = await rechazo(servicio.cancelar(TITULAR, '5', {}));
    assert.deepEqual([...resumenError(error), JSON.stringify(error).includes('secreto')], [503, 'no_disponible', false], JSON.stringify(Object.keys(fallos)));
    sinEscrituras(almacen, 'pendiente');
    assert.deepEqual(almacen.eventos, ['begin:1', 'rollback:1']);
  }
});

test('el motivo opcional queda en el historial y no en la auditoría ni en la notificación', async () => {
  const { servicio, almacen } = montarServicio();
  await servicio.cancelar(TITULAR, '5', { motivo: MOTIVO });
  const e = almacen.estado();
  assert.equal(e.historial[0].motivo, MOTIVO);
  assert.equal(JSON.stringify([e.auditorias, e.notificaciones]).includes(MOTIVO), false);
  const sinCuerpo = montarServicio();
  assert.equal((await sinCuerpo.servicio.cancelar(TITULAR, '5')).pedido.estado, 'cancelado');
});

test('un pedido ajeno o inexistente responde 404 igual, sin revelar al titular real y sin cambios', async () => {
  const { servicio, almacen } = montarServicio();
  for (const [titular, id] of [['8', '5'], [TITULAR, '99'], ['8', '99']]) assert.deepEqual(resumenError(await rechazo(servicio.cancelar(titular, id, {}))), [404, 'no_encontrado'], `${titular} ${id}`);
  sinEscrituras(almacen, 'pendiente');
  const cancelado = montarServicio({ estado: 'cancelado' });
  assert.deepEqual(resumenError(await rechazo(cancelado.servicio.cancelar('8', '5', {}))), [404, 'no_encontrado']);
});

test('solo se cancela en estado pendiente y con el pago pendiente: cualquier otro estado o pago responde 409 transicion_no_permitida sin efectos', async () => {
  for (const estado of ['confirmado', 'en_preparacion', 'preparado', 'entregado']) {
    const { servicio, almacen } = montarServicio({ estado });
    assert.deepEqual(resumenError(await rechazo(servicio.cancelar(TITULAR, '5', {}))), [409, 'transicion_no_permitida'], estado);
    sinEscrituras(almacen, estado);
  }
  for (const pago of ['confirmado', 'en_verificacion', 'rechazado']) {
    const { servicio, almacen } = montarServicio({ pago: { ...pagoBase(), estado: pago } });
    assert.deepEqual(resumenError(await rechazo(servicio.cancelar(TITULAR, '5', {}))), [409, 'transicion_no_permitida'], pago);
    sinEscrituras(almacen, 'pendiente', pago);
  }
});

test('idempotencia: repetir la cancelación de un pedido ya cancelado responde 200 sin escrituras ni notificación nueva', async () => {
  const { servicio, almacen } = montarServicio();
  const primera = await servicio.cancelar(TITULAR, '5', {});
  const segunda = await servicio.cancelar(TITULAR, '5', {});
  assert.deepEqual([primera.idempotente, segunda.idempotente, segunda.pedido.estado, almacen.estado().historial.length, almacen.estado().auditorias.length, almacen.estado().notificaciones.length], [false, true, 'cancelado', 1, 1, 3]);
  const yaCancelado = montarServicio({ estado: 'cancelado' });
  const r = await yaCancelado.servicio.cancelar(TITULAR, '5', {});
  assert.deepEqual([r.idempotente, yaCancelado.almacen.estado().historial.length], [true, 0]);
});

test('validación: identificador, cuerpo cerrado y motivo de 1 a 255 caracteres; titular inválido responde 401', async () => {
  const { servicio, almacen } = montarServicio();
  for (const id of ['abc', '0', '05', '-1', '', undefined, 5]) assert.deepEqual(resumenError(await rechazo(servicio.cancelar(TITULAR, id, {}))), [400, 'entrada_invalida'], String(id));
  for (const cuerpo of [null, [], 'x', { motivo: '' }, { motivo: '   ' }, { motivo: 5 }, { motivo: 'a\nb' }, { motivo: 'a'.repeat(256) }, { motivo: MOTIVO, estado: 'confirmado' }, { id_usuario: '8' }, { estado: 'cancelado' }]) assert.deepEqual(resumenError(await rechazo(servicio.cancelar(TITULAR, '5', cuerpo))), [400, 'entrada_invalida'], JSON.stringify(cuerpo));
  for (const titular of [undefined, null, '', '07', 7]) assert.deepEqual(resumenError(await rechazo(servicio.cancelar(titular, '5', {}))), [401, 'sesion_no_valida'], String(titular));
  assert.equal((await servicio.cancelar(TITULAR, '5', { motivo: 'a'.repeat(255) })).pedido.estado, 'cancelado');
  assert.deepEqual(almacen.eventos.length, 2);
});

test('concurrencia simulada: dos cancelaciones simultáneas escriben una sola vez y la otra responde idempotente; una cancelación tras otra con el estado cambiado responde 409 estado_cambiado y revierte', async () => {
  const { servicio, almacen } = montarServicio();
  const [a, b] = await Promise.all([servicio.cancelar(TITULAR, '5', {}), servicio.cancelar(TITULAR, '5', {})]);
  assert.deepEqual([[a.idempotente, b.idempotente].sort(), almacen.estado().historial.length, almacen.estado().auditorias.length, almacen.estado().notificaciones.length], [[false, true], 1, 1, 3]);
  const carrera = montarServicio({ fallos: { filasEstado: [0] } });
  assert.deepEqual(resumenError(await rechazo(carrera.servicio.cancelar(TITULAR, '5', {}))), [409, 'estado_cambiado']);
  sinEscrituras(carrera.almacen, 'pendiente');
  assert.deepEqual(carrera.almacen.eventos, ['begin:1', 'rollback:1']);
});

test('reintentos 1213 y 1205 hasta 3 intentos; agotados dan 503 conflicto_concurrencia con espera sugerida y sin efectos', async () => {
  const errno = (n) => Object.assign(new Error('fallo ficticio'), { original: { errno: n } });
  const { servicio, almacen } = montarServicio({ fallos: { bloquearPedido: [errno(1213), errno(1205), null] } });
  assert.equal((await servicio.cancelar(TITULAR, '5', {})).pedido.estado, 'cancelado');
  assert.deepEqual(almacen.eventos, ['begin:1', 'rollback:1', 'begin:2', 'rollback:2', 'begin:3', 'commit:3']);
  const agotado = montarServicio({ fallos: { bloquearPedido: [errno(1213), errno(1213), errno(1213)] } });
  const error = await rechazo(agotado.servicio.cancelar(TITULAR, '5', {}));
  assert.deepEqual([...resumenError(error), error.retryAfter, error instanceof ErrorPedido], [503, 'conflicto_concurrencia', 1, true]);
  sinEscrituras(agotado.almacen, 'pendiente');
});

test('rollback total ante cualquier fallo y 503 no_disponible sin detalles internos', async () => {
  for (const operacion of ['bloquearPedido', 'leerPagoPedido', 'actualizarEstadoPedido', 'crearHistorial', 'crearAuditoria', 'crearNotificaciones', 'listarAdministradoresActivos']) {
    const { servicio, almacen } = montarServicio({ fallos: { [operacion]: [new Error('INSERT secreto-interno')] } });
    const error = await rechazo(servicio.cancelar(TITULAR, '5', {}));
    assert.deepEqual([...resumenError(error), JSON.stringify(error).includes('secreto')], [503, 'no_disponible', false], operacion);
    sinEscrituras(almacen, 'pendiente');
  }
  assert.deepEqual(resumenError(await rechazo(montarServicio({ pago: null }).servicio.cancelar(TITULAR, '5', {}))), [503, 'no_disponible']);
});

test('dependencias incompletas o mal tipadas lanzan TypeError y los errores del servicio son ErrorPedido', async () => {
  const base = crearAlmacen();
  assert.throws(() => crearCancelacionUsuarioService({}), TypeError);
  assert.throws(() => crearCancelacionUsuarioService({ repositorio: base.repositorio, enTransaccion: base.enTransaccion }), TypeError);
  assert.throws(() => crearCancelacionUsuarioService({ repositorio: base.repositorio, enTransaccion: base.enTransaccion, ahoraSegundos: () => 1, maximoIntentos: 0 }), TypeError);
  const reloj = crearCancelacionUsuarioService({ repositorio: base.repositorio, enTransaccion: base.enTransaccion, ahoraSegundos: () => 'hoy', esperar: async () => {} });
  const error = await rechazo(reloj.cancelar(TITULAR, '5', {}));
  assert.deepEqual([error instanceof ErrorAdministracion, ...resumenError(error)], [true, 503, 'no_disponible']);
});

const CLAVE_USUARIO = 'clave-ficticia-usuario';
const solicitud = (correo) => ({ nombre_completo: 'Persona Ficticia', correo, telefono: '0990000000', contrasena: CLAVE_USUARIO, fecha_nacimiento: '1990-01-01', acepta_terminos: true });

async function montarHttp(t, { cancelacionUsuario = true, opciones = {} } = {}) {
  const almacen = crearAlmacen({ titular: '1', ...opciones });
  const cuentas = [];
  const repositorios = {
    registro: { crearUsuario: async (datos) => { const id_usuario = String(cuentas.length + 1); cuentas.push({ ...datos, id_usuario, rol: 'Usuario', estado: 'activo' }); return { id_usuario }; } },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => [] },
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    listados: {}
  };
  const pedidos = { configuracion: { clave: CLAVE, kid: 'k1', clavePedidos: CLAVE_PEDIDOS, duracionSegundos: 600, topeSegundos: 1800 }, repositorio: almacen.repositorio, ahoraSegundos: () => INICIO, esperar: async () => {}, ...(cancelacionUsuario ? { cancelacionUsuario: true } : {}) };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, pedidos, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo, token, crudo, origen } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(origen ? { Origin: origen } : {}), ...(cuerpo !== undefined || crudo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo === undefined ? undefined : JSON.stringify(cuerpo)) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciarSesion = async (correo) => {
    assert.equal((await pedir('POST', '/api/usuarios/registro', { cuerpo: solicitud(correo) })).estado, 201);
    const sesion = await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo, contrasena: CLAVE_USUARIO } });
    assert.equal(sesion.estado, 200);
    return sesion.cuerpo.token;
  };
  return { pedir, almacen, iniciarSesion };
}

test('HTTP: sin la composición de cancelación la ruta no existe', async (t) => {
  const { pedir, iniciarSesion } = await montarHttp(t, { cancelacionUsuario: false });
  const token = await iniciarSesion('a@example.test');
  assert.deepEqual([(await pedir('POST', '/api/pedidos/5/cancelacion', { token })).estado], [404]);
});

test('HTTP: 401 sin credencial o con token inválido antes de leer el cuerpo y sin tocar el pedido', async (t) => {
  const { pedir, almacen } = await montarHttp(t);
  for (const token of [undefined, 'a'.repeat(40)]) {
    const r = await pedir('POST', '/api/pedidos/5/cancelacion', { token, cuerpo: {} });
    assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store']);
  }
  assert.equal((await pedir('POST', '/api/pedidos/5/cancelacion', { crudo: '{no-json' })).estado, 401);
  assert.deepEqual(almacen.eventos, []);
});

test('HTTP: el titular cancela su pedido (200, sin caché), la repetición es idempotente, un pedido ajeno da 404 y un pedido confirmado 409', async (t) => {
  const { pedir, almacen, iniciarSesion } = await montarHttp(t);
  const titular = await iniciarSesion('a@example.test');
  const ajeno = await iniciarSesion('b@example.test');
  const ajena = await pedir('POST', '/api/pedidos/5/cancelacion', { token: ajeno, cuerpo: {} });
  assert.deepEqual([ajena.estado, ajena.cuerpo], [404, { error: 'no_encontrado' }]);
  assert.equal(almacen.estado().pedido.estado, 'pendiente');
  const r = await pedir('POST', '/api/pedidos/5/cancelacion', { token: titular, cuerpo: { motivo: MOTIVO } });
  assert.deepEqual([r.estado, r.cuerpo.idempotente, r.cuerpo.pedido.estado, r.cuerpo.pedido.codigo, r.cabeceras.get('cache-control')], [200, false, 'cancelado', 'PED-CODIGO-FICTICIO', 'no-store']);
  assert.deepEqual(Object.keys(r.cuerpo.pedido).sort(), ['codigo', 'costo_entrega', 'estado', 'fecha_pedido', 'id_pedido', 'modalidad_entrega', 'observaciones', 'pago', 'subtotal', 'total']);
  const repetida = await pedir('POST', '/api/pedidos/5/cancelacion', { token: titular });
  assert.deepEqual([repetida.estado, repetida.cuerpo.idempotente], [200, true]);
  assert.deepEqual([almacen.estado().historial.length, almacen.estado().inventario.get('1')], [1, 10]);
  const confirmado = await montarHttp(t, { opciones: { estado: 'confirmado' } });
  const token = await confirmado.iniciarSesion('c@example.test');
  const rechazada = await confirmado.pedir('POST', '/api/pedidos/5/cancelacion', { token, cuerpo: {} });
  assert.deepEqual([rechazada.estado, rechazada.cuerpo], [409, { error: 'transicion_no_permitida' }]);
});

test('HTTP: 400 por identificador o cuerpo inválido, 413 por cuerpo grande, 503 sin detalles y CORS del origen de la app', async (t) => {
  const { pedir, iniciarSesion } = await montarHttp(t);
  const token = await iniciarSesion('a@example.test');
  assert.deepEqual((await pedir('POST', '/api/pedidos/abc/cancelacion', { token })).cuerpo, { error: 'entrada_invalida' });
  assert.deepEqual((await pedir('POST', '/api/pedidos/5/cancelacion', { token, cuerpo: { motivo: '' } })).cuerpo, { error: 'entrada_invalida' });
  assert.deepEqual((await pedir('POST', '/api/pedidos/5/cancelacion', { token, cuerpo: { id_usuario: '9' } })).cuerpo, { error: 'entrada_invalida' });
  assert.equal((await pedir('POST', '/api/pedidos/5/cancelacion', { token, cuerpo: { motivo: 'x'.repeat(3000) } })).estado, 413);
  const cors = await pedir('OPTIONS', '/api/pedidos/5/cancelacion', { origen: 'https://localhost' });
  assert.deepEqual([cors.estado, cors.cabeceras.get('access-control-allow-origin'), cors.cabeceras.get('access-control-allow-methods')], [204, 'https://localhost', 'POST']);
  const falla = await montarHttp(t, { opciones: { fallos: { crearAuditoria: [new Error('INSERT secreto-interno')] } } });
  const tokenFalla = await falla.iniciarSesion('d@example.test');
  const r = await falla.pedir('POST', '/api/pedidos/5/cancelacion', { token: tokenFalla, cuerpo: {} });
  assert.deepEqual([r.estado, r.cuerpo, falla.almacen.estado().pedido.estado], [503, { error: 'no_disponible' }, 'pendiente']);
});
