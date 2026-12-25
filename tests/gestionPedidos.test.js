import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ErrorPedidoGestionRepository, crearPedidoGestionRepository } from '../src/repositories/pedidoGestionRepository.js';
import { ErrorAdministracion } from '../src/services/administracionService.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { PERMISOS_GESTION_PEDIDO, crearGestionPedidoService } from '../src/services/pedidoGestionService.js';
import { ErrorPedido } from '../src/services/pedidoService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { pagoBase, pedidoBase } from './dobles/confirmacionDobles.js';
import { INICIO } from './dobles/pedidoDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const ACTOR = Object.freeze({ id_usuario: '1', rol: 'Administrador' });
const ENTREGA = Object.freeze({ identidad_verificada: true, edad_verificada: true });
const MOTIVO = 'Documento ilegible del receptor';

function crearAlmacen({ estado = 'confirmado', pago = pagoBase(), fallos = {}, pedido = pedidoBase() } = {}) {
  let bd = { pedido: pedido === null ? null : { ...pedido, estado }, pago: pago === null ? null : { ...pago }, historial: [], auditorias: [], notificaciones: [] };
  let copia = null;
  let actual = null;
  let contador = 0;
  let cola = Promise.resolve();
  const eventos = [];

  const pasar = (nombre) => {
    const pendientes = fallos[nombre];
    if (Array.isArray(pendientes) && pendientes.length > 0) {
      const siguiente = pendientes.shift();
      if (siguiente !== null) throw siguiente;
    }
  };
  const exigir = (t, nombre) => {
    if (t !== actual || copia === null) throw new Error(`fuera-de-transaccion:${nombre}`);
  };

  const repositorio = {
    async bloquearPedido(id, t) { exigir(t, 'bloquearPedido'); pasar('bloquearPedido'); return copia.pedido !== null && copia.pedido.id_pedido === id ? { ...copia.pedido } : null; },
    async leerPagoPedido(id, t, bloquear = false) { exigir(t, 'leerPagoPedido'); pasar('leerPagoPedido'); return copia.pago === null ? null : { ...copia.pago }; },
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
    async crearNotificaciones(filas, t) { exigir(t, 'crearNotificaciones'); pasar('crearNotificaciones'); copia.notificaciones.push(...filas); }
  };

  const repositorioPagos = {
    async confirmarPagoEfectivo({ idPedido, idVerificador, fecha }, t) {
      exigir(t, 'confirmarPagoEfectivo');
      pasar('confirmarPagoEfectivo');
      if (copia.pago === null || copia.pago.metodo !== 'efectivo' || copia.pago.estado !== 'pendiente') return 0;
      Object.assign(copia.pago, { estado: 'confirmado', id_verificador: idVerificador, fecha_pago: fecha });
      return 1;
    }
  };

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

  return { repositorio, repositorioPagos, enTransaccion, estado: () => bd, eventos };
}

function montarServicio(opciones = {}, dependencias = {}) {
  const almacen = crearAlmacen(opciones);
  const avisos = [];
  const autorizados = [];
  const permisos = dependencias.permisos ?? [PERMISOS_GESTION_PEDIDO.preparar, PERMISOS_GESTION_PEDIDO.entregar];
  const servicio = crearGestionPedidoService({
    repositorio: almacen.repositorio,
    repositorioPagos: almacen.repositorioPagos,
    autorizarPermisos: async (actor, requeridos) => {
      autorizados.push(requeridos);
      if (actor?.rol !== 'Administrador' || !requeridos.every((codigo) => permisos.includes(codigo))) throw new ErrorAdministracion(403, 'sin_permiso');
      return Object.freeze([...permisos]);
    },
    enTransaccion: almacen.enTransaccion,
    ahoraSegundos: () => INICIO,
    notificarPush: dependencias.notificarPush ?? (async (datos) => { avisos.push({ ...datos, estadoAlAvisar: almacen.estado().pedido.estado }); }),
    esperar: async () => {},
    aleatorio: () => 0,
    ...dependencias.extra
  });
  return { servicio, almacen, avisos, autorizados };
}

const resumenError = (error) => [error.estado, error.codigo];
const rechazo = async (promesa) => { try { await promesa; } catch (error) { return error; } return assert.fail('Se esperaba un rechazo.'); };
const sinEscrituras = (almacen, estadoInicial) => {
  const e = almacen.estado();
  assert.deepEqual([e.pedido.estado, e.historial.length, e.auditorias.length, e.notificaciones.length], [estadoInicial, 0, 0, 0]);
};

test('iniciar preparación: confirmado a en_preparacion con historial, auditoría, notificación y push solo tras el commit', async () => {
  const { servicio, almacen, avisos, autorizados } = montarServicio();
  const r = await servicio.iniciarPreparacion(ACTOR, '5', {});
  assert.deepEqual([r.idempotente, r.pedido.estado, r.pedido.codigo, r.pedido.pago.estado], [false, 'en_preparacion', 'PED-CODIGO-FICTICIO', 'pendiente']);
  const e = almacen.estado();
  assert.deepEqual([e.pedido.estado, e.historial.length, e.auditorias.length, e.notificaciones.length], ['en_preparacion', 1, 1, 1]);
  assert.deepEqual([e.historial[0].estado_anterior, e.historial[0].estado_nuevo, e.historial[0].id_usuario, e.historial[0].motivo], ['confirmado', 'en_preparacion', '1', null]);
  assert.deepEqual([e.auditorias[0].accion, e.auditorias[0].entidad, e.auditorias[0].id_registro, e.auditorias[0].id_usuario, e.auditorias[0].detalle], ['iniciar_preparacion', 'pedidos', '5', '1', { estado_anterior: 'confirmado', estado_nuevo: 'en_preparacion' }]);
  assert.deepEqual([e.notificaciones[0].id_usuario, e.notificaciones[0].tipo, e.notificaciones[0].mensaje, e.notificaciones[0].leida], ['7', 'pedido_en_preparacion', 'Pedido en preparación PED-CODIGO-FICTICIO', false]);
  await new Promise((resolver) => setImmediate(resolver));
  assert.deepEqual(avisos, [{ tipo: 'pedido_en_preparacion', codigo: 'PED-CODIGO-FICTICIO', destinatarios: ['7'], estadoAlAvisar: 'en_preparacion' }]);
  assert.deepEqual(autorizados, [['pedidos.preparar']]);
  assert.deepEqual(almacen.eventos, ['begin:1', 'commit:1']);
});

test('marcar listo: en_preparacion a preparado con el permiso de preparación', async () => {
  const { servicio, almacen, avisos, autorizados } = montarServicio({ estado: 'en_preparacion' });
  const r = await servicio.marcarListo(ACTOR, '5');
  assert.deepEqual([r.idempotente, r.pedido.estado, almacen.estado().notificaciones[0].tipo, almacen.estado().auditorias[0].accion, autorizados], [false, 'preparado', 'pedido_preparado', 'marcar_preparado', [['pedidos.preparar']]]);
  await new Promise((resolver) => setImmediate(resolver));
  assert.deepEqual(avisos.map((a) => a.tipo), ['pedido_preparado']);
});

test('entrega con pago confirmado: preparado a entregado, con permiso de entrega y sin tocar el pago', async () => {
  const { servicio, almacen, autorizados } = montarServicio({ estado: 'preparado', pago: { ...pagoBase(), estado: 'confirmado' } });
  const r = await servicio.entregar(ACTOR, '5', { ...ENTREGA, receptor_coincide: true });
  assert.deepEqual([r.idempotente, r.pedido.estado, r.pedido.pago.estado, autorizados], [false, 'entregado', 'confirmado', [['pedidos.entregar']]]);
  const e = almacen.estado();
  assert.deepEqual([e.historial[0].motivo, e.auditorias.map((a) => a.accion), e.pago.id_verificador, e.notificaciones[0].tipo], [null, ['entregar_pedido'], undefined, 'pedido_entregado']);
});

test('entrega en efectivo pendiente: con efectivo_recibido confirma el pago en la misma transacción con historial y auditoría; sin él responde 409 pago_no_confirmado', async () => {
  const sin = montarServicio({ estado: 'preparado' });
  assert.deepEqual(resumenError(await rechazo(sin.servicio.entregar(ACTOR, '5', ENTREGA))), [409, 'pago_no_confirmado']);
  assert.deepEqual(resumenError(await rechazo(sin.servicio.entregar(ACTOR, '5', { ...ENTREGA, efectivo_recibido: false }))), [409, 'pago_no_confirmado']);
  sinEscrituras(sin.almacen, 'preparado');
  assert.equal(sin.almacen.estado().pago.estado, 'pendiente');

  const { servicio, almacen } = montarServicio({ estado: 'preparado' });
  const r = await servicio.entregar(ACTOR, '5', { ...ENTREGA, efectivo_recibido: true });
  assert.deepEqual([r.pedido.estado, r.pedido.pago.estado], ['entregado', 'confirmado']);
  const e = almacen.estado();
  assert.deepEqual([e.pago.estado, e.pago.id_verificador, e.pago.fecha_pago instanceof Date, e.historial[0].motivo], ['confirmado', '1', true, 'pago_efectivo_confirmado']);
  assert.deepEqual(e.auditorias.map((a) => [a.accion, a.detalle]), [['entregar_pedido', { estado_anterior: 'preparado', estado_nuevo: 'entregado', pago_confirmado: true }], ['confirmar_pago_efectivo', { pago_anterior: 'pendiente', pago_nuevo: 'confirmado' }]]);
  assert.deepEqual(almacen.eventos, ['begin:1', 'commit:1']);
});

test('entrega con pago no confirmable: banca móvil pendiente, en verificación o rechazado dan 409 pago_no_confirmado aunque se declare efectivo recibido; sin pago 503', async () => {
  for (const pago of [{ ...pagoBase(), metodo: 'banca_movil' }, { ...pagoBase(), estado: 'en_verificacion' }, { ...pagoBase(), estado: 'rechazado' }]) {
    const { servicio, almacen } = montarServicio({ estado: 'preparado', pago });
    assert.deepEqual(resumenError(await rechazo(servicio.entregar(ACTOR, '5', { ...ENTREGA, efectivo_recibido: true }))), [409, 'pago_no_confirmado'], JSON.stringify(pago));
    sinEscrituras(almacen, 'preparado');
  }
  const sinPago = montarServicio({ estado: 'preparado', pago: null });
  assert.deepEqual(resumenError(await rechazo(sinPago.servicio.entregar(ACTOR, '5', { ...ENTREGA, efectivo_recibido: true }))), [503, 'no_disponible']);
});

test('la entrega exige declarar identidad y edad del receptor: sin la declaración responde 422 entrega_no_verificada, no entrega ni abre transacción', async () => {
  const { servicio, almacen } = montarServicio({ estado: 'preparado', pago: { ...pagoBase(), estado: 'confirmado' } });
  for (const cuerpo of [{}, { identidad_verificada: true }, { edad_verificada: true }, { identidad_verificada: false, edad_verificada: true }, { identidad_verificada: true, edad_verificada: false }, { ...ENTREGA, receptor_coincide: false }, { efectivo_recibido: true }]) {
    assert.deepEqual(resumenError(await rechazo(servicio.entregar(ACTOR, '5', cuerpo))), [422, 'entrega_no_verificada'], JSON.stringify(cuerpo));
  }
  assert.deepEqual(almacen.eventos, []);
  sinEscrituras(almacen, 'preparado');
});

test('cuerpos de entrega inválidos dan 400 y nunca se persisten datos de documentos ni imágenes', async () => {
  const { servicio, almacen } = montarServicio({ estado: 'preparado', pago: { ...pagoBase(), estado: 'confirmado' } });
  for (const cuerpo of [undefined, null, [], 'x', { ...ENTREGA, numero_documento: '0123456789' }, { ...ENTREGA, tipo_documento: 'cedula' }, { ...ENTREGA, imagen: 'data:image/png;base64,AAAA' }, { ...ENTREGA, documento: {} }, { identidad_verificada: 'si', edad_verificada: true }, { identidad_verificada: 1, edad_verificada: 1 }, { ...ENTREGA, efectivo_recibido: 'si' }, { ...ENTREGA, receptor_coincide: null }]) {
    assert.deepEqual(resumenError(await rechazo(servicio.entregar(ACTOR, '5', cuerpo))), [400, 'entrada_invalida'], JSON.stringify(cuerpo));
  }
  assert.deepEqual(almacen.eventos, []);
  sinEscrituras(almacen, 'preparado');
  const ok = await servicio.entregar(ACTOR, '5', { ...ENTREGA, receptor_coincide: true });
  assert.equal(ok.pedido.estado, 'entregado');
  const guardado = JSON.stringify(almacen.estado());
  for (const prohibido of ['0123456789', 'cedula', 'data:image', 'documento']) assert.equal(guardado.includes(prohibido), false, prohibido);
});

test('idempotencia: repetir la transición ya aplicada responde 200 idempotente sin escrituras, notificación ni push', async () => {
  for (const [estado, metodo, cuerpo] of [['en_preparacion', 'iniciarPreparacion', {}], ['preparado', 'marcarListo', {}], ['entregado', 'entregar', ENTREGA]]) {
    const { servicio, almacen, avisos } = montarServicio({ estado, pago: { ...pagoBase(), estado: 'confirmado' } });
    const r = await servicio[metodo](ACTOR, '5', cuerpo);
    assert.deepEqual([r.idempotente, r.pedido.estado], [true, estado], metodo);
    await new Promise((resolver) => setImmediate(resolver));
    assert.deepEqual([almacen.estado().historial.length, almacen.estado().auditorias.length, almacen.estado().notificaciones.length, avisos.length], [0, 0, 0, 0], metodo);
  }
  const { servicio, almacen, avisos } = montarServicio();
  const primera = await servicio.iniciarPreparacion(ACTOR, '5');
  const segunda = await servicio.iniciarPreparacion(ACTOR, '5');
  await new Promise((resolver) => setImmediate(resolver));
  assert.deepEqual([primera.idempotente, segunda.idempotente, almacen.estado().historial.length, avisos.length], [false, true, 1, 1]);
});

test('transiciones fuera de la secuencia responden 409 transicion_no_permitida sin efectos', async () => {
  const casos = [['pendiente', 'iniciarPreparacion'], ['en_preparacion', 'entregar'], ['confirmado', 'marcarListo'], ['confirmado', 'entregar'], ['preparado', 'iniciarPreparacion'], ['entregado', 'iniciarPreparacion'], ['entregado', 'marcarListo'], ['cancelado', 'iniciarPreparacion'], ['cancelado', 'marcarListo'], ['cancelado', 'entregar'], ['pendiente', 'marcarListo'], ['en_preparacion', 'iniciarPreparacion']];
  for (const [estado, metodo] of casos) {
    if (estado === 'en_preparacion' && metodo === 'iniciarPreparacion') continue;
    const { servicio, almacen } = montarServicio({ estado, pago: { ...pagoBase(), estado: 'confirmado' } });
    assert.deepEqual(resumenError(await rechazo(servicio[metodo](ACTOR, '5', metodo === 'entregar' ? ENTREGA : {}))), [409, 'transicion_no_permitida'], `${estado} ${metodo}`);
    sinEscrituras(almacen, estado);
  }
});

test('si otro actor cambió el estado entre la lectura y el UPDATE condicionado responde 409 estado_cambiado y revierte todo, incluido el pago', async () => {
  const { servicio, almacen } = montarServicio({ estado: 'preparado', fallos: { filasEstado: [0] } });
  assert.deepEqual(resumenError(await rechazo(servicio.entregar(ACTOR, '5', { ...ENTREGA, efectivo_recibido: true }))), [409, 'estado_cambiado']);
  assert.deepEqual([almacen.estado().pedido.estado, almacen.estado().pago.estado, almacen.estado().historial.length, almacen.eventos], ['preparado', 'pendiente', 0, ['begin:1', 'rollback:1']]);
});

test('incidencia de entrega: deja el estado preparado, registra historial con el mismo estado y el motivo, audita sin motivo y notifica internamente; se puede repetir', async () => {
  const { servicio, almacen, avisos, autorizados } = montarServicio({ estado: 'preparado' });
  const r = await servicio.registrarIncidencia(ACTOR, '5', { motivo: MOTIVO });
  assert.deepEqual([r.idempotente, r.pedido.estado, autorizados], [false, 'preparado', [['pedidos.entregar']]]);
  const e = almacen.estado();
  assert.deepEqual([e.pedido.estado, e.historial[0].estado_anterior, e.historial[0].estado_nuevo, e.historial[0].motivo, e.historial[0].id_usuario], ['preparado', 'preparado', 'preparado', MOTIVO, '1']);
  assert.deepEqual([e.auditorias[0].accion, e.auditorias[0].entidad, e.auditorias[0].id_registro, e.auditorias[0].detalle], ['incidencia_entrega', 'pedidos', '5', { estado: 'preparado' }]);
  assert.equal(JSON.stringify(e.auditorias).includes(MOTIVO), false);
  assert.deepEqual([e.notificaciones[0].tipo, e.notificaciones[0].mensaje.includes(MOTIVO)], ['incidencia_entrega', false]);
  await new Promise((resolver) => setImmediate(resolver));
  assert.equal(avisos.length, 0);
  await servicio.registrarIncidencia(ACTOR, '5', { motivo: 'Segunda incidencia' });
  assert.deepEqual([almacen.estado().historial.length, almacen.estado().pedido.estado], [2, 'preparado']);
  assert.equal((await servicio.entregar(ACTOR, '5', { ...ENTREGA, efectivo_recibido: true })).pedido.estado, 'entregado');
});

test('incidencia: solo con el pedido preparado y con motivo válido de 1 a 255 caracteres', async () => {
  for (const estado of ['pendiente', 'confirmado', 'en_preparacion', 'entregado', 'cancelado']) {
    const { servicio, almacen } = montarServicio({ estado });
    assert.deepEqual(resumenError(await rechazo(servicio.registrarIncidencia(ACTOR, '5', { motivo: MOTIVO }))), [409, 'transicion_no_permitida'], estado);
    sinEscrituras(almacen, estado);
  }
  const { servicio, almacen } = montarServicio({ estado: 'preparado' });
  for (const cuerpo of [undefined, null, {}, [], { motivo: '' }, { motivo: '   ' }, { motivo: 5 }, { motivo: 'a\nb' }, { motivo: 'a'.repeat(256) }, { motivo: MOTIVO, estado: 'entregado' }, { motivo: MOTIVO, extra: 1 }]) {
    assert.deepEqual(resumenError(await rechazo(servicio.registrarIncidencia(ACTOR, '5', cuerpo))), [400, 'entrada_invalida'], JSON.stringify(cuerpo));
  }
  assert.equal((await servicio.registrarIncidencia(ACTOR, '5', { motivo: 'a'.repeat(255) })).pedido.estado, 'preparado');
  assert.equal(almacen.estado().historial.length, 1);
});

test('permisos: cada operación exige su permiso antes de abrir transacción; sin rol Administrador, sin permiso, identificador inválido, actor inválido y pedido inexistente', async () => {
  const sinPermisos = montarServicio({ estado: 'confirmado' }, { permisos: [] });
  for (const [metodo, cuerpo] of [['iniciarPreparacion', {}], ['marcarListo', {}], ['entregar', ENTREGA], ['registrarIncidencia', { motivo: MOTIVO }]]) assert.deepEqual(resumenError(await rechazo(sinPermisos.servicio[metodo](ACTOR, '5', cuerpo))), [403, 'sin_permiso'], metodo);
  assert.deepEqual(sinPermisos.almacen.eventos, []);
  const soloPreparar = montarServicio({ estado: 'preparado' }, { permisos: ['pedidos.preparar'] });
  assert.deepEqual(resumenError(await rechazo(soloPreparar.servicio.entregar(ACTOR, '5', ENTREGA))), [403, 'sin_permiso']);
  assert.deepEqual(resumenError(await rechazo(soloPreparar.servicio.registrarIncidencia(ACTOR, '5', { motivo: MOTIVO }))), [403, 'sin_permiso']);
  assert.deepEqual(resumenError(await rechazo(soloPreparar.servicio.entregar({ id_usuario: '2', rol: 'Usuario' }, '5', ENTREGA))), [403, 'sin_permiso']);
  const soloEntregar = montarServicio({ estado: 'confirmado' }, { permisos: ['pedidos.entregar'] });
  assert.deepEqual(resumenError(await rechazo(soloEntregar.servicio.iniciarPreparacion(ACTOR, '5', {}))), [403, 'sin_permiso']);
  const { servicio } = montarServicio();
  for (const id of ['abc', '0', '05', '-1', '', undefined, 5]) assert.deepEqual(resumenError(await rechazo(servicio.iniciarPreparacion(ACTOR, id, {}))), [400, 'entrada_invalida'], String(id));
  assert.deepEqual(resumenError(await rechazo(servicio.iniciarPreparacion(ACTOR, '5', { motivo: 'x' }))), [400, 'entrada_invalida']);
  for (const actor of [undefined, null, {}, { id_usuario: '05', rol: 'Administrador' }]) assert.deepEqual(resumenError(await rechazo(servicio.iniciarPreparacion(actor, '5', {}))), [401, 'sesion_no_valida']);
  assert.deepEqual(resumenError(await rechazo(servicio.iniciarPreparacion(ACTOR, '99', {}))), [404, 'no_encontrado']);
  assert.deepEqual(resumenError(await rechazo(servicio.registrarIncidencia(ACTOR, '99', { motivo: MOTIVO }))), [404, 'no_encontrado']);
});

test('concurrencia simulada: dos preparaciones simultáneas escriben una vez y la otra responde idempotente; dos entregas en efectivo confirman el pago una vez', async () => {
  const { servicio, almacen, avisos } = montarServicio();
  const [a, b] = await Promise.all([servicio.iniciarPreparacion(ACTOR, '5'), servicio.iniciarPreparacion(ACTOR, '5')]);
  await new Promise((resolver) => setImmediate(resolver));
  assert.deepEqual([[a.idempotente, b.idempotente].sort(), almacen.estado().historial.length, almacen.estado().auditorias.length, avisos.length], [[false, true], 1, 1, 1]);
  const entrega = montarServicio({ estado: 'preparado' });
  const resultados = await Promise.all([1, 2].map(() => entrega.servicio.entregar(ACTOR, '5', { ...ENTREGA, efectivo_recibido: true })));
  assert.deepEqual([resultados.map((r) => r.idempotente).sort(), entrega.almacen.estado().auditorias.filter((x) => x.accion === 'confirmar_pago_efectivo').length, entrega.almacen.estado().historial.length], [[false, true], 1, 1]);
});

test('reintentos 1213 y 1205 hasta 3 intentos con el mismo T0; agotados dan 503 conflicto_concurrencia con espera sugerida y sin efectos', async () => {
  const errno = (n) => Object.assign(new Error('fallo ficticio'), { original: { errno: n } });
  const { servicio, almacen } = montarServicio({ fallos: { bloquearPedido: [errno(1213), errno(1205), null] } });
  assert.equal((await servicio.iniciarPreparacion(ACTOR, '5')).pedido.estado, 'en_preparacion');
  assert.deepEqual(almacen.eventos, ['begin:1', 'rollback:1', 'begin:2', 'rollback:2', 'begin:3', 'commit:3']);
  const agotado = montarServicio({ fallos: { bloquearPedido: [errno(1213), errno(1213), errno(1213)] } });
  const error = await rechazo(agotado.servicio.iniciarPreparacion(ACTOR, '5'));
  assert.deepEqual([...resumenError(error), error.retryAfter, error instanceof ErrorPedido], [503, 'conflicto_concurrencia', 1, true]);
  sinEscrituras(agotado.almacen, 'confirmado');
});

test('rollback total ante cualquier fallo de escritura y 503 no_disponible sin detalles; el pago no queda confirmado a medias', async () => {
  for (const operacion of ['actualizarEstadoPedido', 'crearHistorial', 'crearAuditoria', 'crearNotificaciones', 'confirmarPagoEfectivo', 'leerPagoPedido', 'bloquearPedido']) {
    const { servicio, almacen } = montarServicio({ estado: 'preparado', fallos: { [operacion]: [new Error('INSERT secreto-interno')] } });
    const error = await rechazo(servicio.entregar(ACTOR, '5', { ...ENTREGA, efectivo_recibido: true }));
    assert.deepEqual([...resumenError(error), JSON.stringify(error).includes('secreto')], [503, 'no_disponible', false], operacion);
    assert.deepEqual([almacen.estado().pedido.estado, almacen.estado().pago.estado, almacen.estado().historial.length, almacen.estado().auditorias.length, almacen.estado().notificaciones.length], ['preparado', 'pendiente', 0, 0, 0], operacion);
  }
  const lectura = montarServicio({ estado: 'preparado', fallos: { crearHistorial: [new Error('x')] } });
  await rechazo(lectura.servicio.registrarIncidencia(ACTOR, '5', { motivo: MOTIVO }));
  sinEscrituras(lectura.almacen, 'preparado');
});

test('un push que falla o que no existe no revierte ni cambia la respuesta', async () => {
  const falla = montarServicio({}, { notificarPush: async () => { throw new Error('proveedor-caido'); } });
  assert.equal((await falla.servicio.iniciarPreparacion(ACTOR, '5')).pedido.estado, 'en_preparacion');
  await new Promise((resolver) => setImmediate(resolver));
  assert.equal(falla.almacen.estado().pedido.estado, 'en_preparacion');
  const sincrono = montarServicio({}, { notificarPush: () => { throw new Error('sincrono'); } });
  assert.equal((await sincrono.servicio.iniciarPreparacion(ACTOR, '5')).pedido.estado, 'en_preparacion');
  const base = montarServicio();
  const sinPush = crearGestionPedidoService({ repositorio: base.almacen.repositorio, repositorioPagos: base.almacen.repositorioPagos, autorizarPermisos: async () => ['pedidos.preparar'], enTransaccion: base.almacen.enTransaccion, ahoraSegundos: () => INICIO, esperar: async () => {}, aleatorio: () => 0 });
  assert.equal((await sinPush.iniciarPreparacion(ACTOR, '5')).pedido.estado, 'en_preparacion');
});

test('con puerto de ventas solo la entrega crea la venta del pedido; preparación y listo no lo invocan', async () => {
  const llamadas = [];
  const repositorioVentas = {
    existeVentaDePedido: async () => { llamadas.push('existe'); return null; },
    leerLineasPedido: async () => [{ id_producto: '1', cantidad: 1, precio_unitario: '1.00', subtotal: '1.00', costo_unitario: null, iva_tarifa: null, iva_monto: null }],
    crearVenta: async (datos) => { llamadas.push(['venta', datos.idPedido, datos.idUsuarioRegistro, datos.total]); return { id_venta: '1' }; },
    crearDetalles: async () => { llamadas.push('detalles'); return 1; }
  };
  const preparacion = montarServicio({ estado: 'confirmado' }, { extra: { repositorioVentas } });
  await preparacion.servicio.iniciarPreparacion(ACTOR, '5', undefined);
  assert.deepEqual(llamadas, []);
  const entrega = montarServicio({ estado: 'preparado', pago: { ...pagoBase(), estado: 'confirmado' } }, { extra: { repositorioVentas } });
  await entrega.servicio.entregar(ACTOR, '5', ENTREGA);
  assert.deepEqual(llamadas, ['existe', ['venta', '5', '1', '26.00'], 'detalles']);
});

test('dependencias incompletas o mal tipadas lanzan TypeError y el repositorio de pagos valida sus argumentos', async () => {
  const base = montarServicio();
  const completo = { repositorio: base.almacen.repositorio, repositorioPagos: base.almacen.repositorioPagos, autorizarPermisos: async () => [], enTransaccion: base.almacen.enTransaccion, ahoraSegundos: () => 1 };
  assert.throws(() => crearGestionPedidoService({}), TypeError);
  assert.throws(() => crearGestionPedidoService({ ...completo, repositorioPagos: {} }), TypeError);
  assert.throws(() => crearGestionPedidoService({ ...completo, maximoIntentos: 0 }), TypeError);
  assert.throws(() => crearGestionPedidoService({ ...completo, notificarPush: 'x' }), TypeError);
  assert.throws(() => crearGestionPedidoService({ ...completo, repositorioVentas: {} }), TypeError);
  assert.throws(() => crearPedidoGestionRepository({}), TypeError);
  const llamadas = [];
  const repositorio = crearPedidoGestionRepository({ pagoModel: { update: async (valores, opciones) => { llamadas.push([valores, opciones]); return [1]; } } });
  const t = { id: 1 };
  assert.equal(await repositorio.confirmarPagoEfectivo({ idPedido: '5', idVerificador: '1', fecha: new Date() }, t), 1);
  assert.deepEqual([llamadas[0][1].where, llamadas[0][1].transaction === t, llamadas[0][0].estado], [{ id_pedido: '5', metodo: 'efectivo', estado: 'pendiente' }, true, 'confirmado']);
  await assert.rejects(repositorio.confirmarPagoEfectivo({ idPedido: '5', idVerificador: '1', fecha: new Date() }), { codigo: 'transaccion_requerida' });
  await assert.rejects(repositorio.confirmarPagoEfectivo({ idPedido: '05', idVerificador: '1', fecha: new Date() }, t), { codigo: 'entrada_invalida' });
  for (const [numero, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo'], [1062, 'escritura_fallida']]) {
    const falla = crearPedidoGestionRepository({ pagoModel: { update: async () => { throw { original: { errno: numero } }; } } });
    await assert.rejects(falla.confirmarPagoEfectivo({ idPedido: '5', idVerificador: '1', fecha: new Date() }, t), (e) => e instanceof ErrorPedidoGestionRepository && e.codigo === codigo);
  }
});

async function montarHttp(t, { permisos = [...PERMISOS_CARGA, 'pedidos.preparar', 'pedidos.entregar'], conPagos = true, opcionesAlmacen = {} } = {}) {
  const almacen = crearAlmacen({ estado: 'confirmado', ...opcionesAlmacen });
  const cuentas = [
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: 'admin@example.test', password_hash: await generarHash(CLAVE_ADMIN) },
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', correo: 'usuario@example.test', password_hash: await generarHash(CLAVE_USUARIO) }
  ];
  const asignados = { lista: permisos };
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => asignados.lista },
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    listados: {}
  };
  const noUsado = Object.fromEntries(['leerDetallesPedido', 'leerConfiguracionNegocio', 'leerProductoActivo', 'bloquearInventario', 'descontarStock', 'crearMovimientos'].map((nombre) => [nombre, async () => { throw new Error(`no-usado:${nombre}`); }]));
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, pedidosAdmin: { repositorio: { ...noUsado, ...almacen.repositorio }, ...(conPagos ? { repositorioPagos: almacen.repositorioPagos } : {}), ahoraSegundos: () => INICIO, esperar: async () => {} }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo, token, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(cuerpo !== undefined || crudo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo === undefined ? undefined : JSON.stringify(cuerpo)) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const sesion = async (ruta, correo, contrasena) => {
    const r = await pedir('POST', ruta, { cuerpo: { correo, contrasena } });
    assert.equal(r.estado, 200);
    return r.cuerpo.token;
  };
  return { pedir, almacen, asignados, sesionAdmin: () => sesion('/api/admin/sesion', 'admin@example.test', CLAVE_ADMIN), sesionUsuario: () => sesion('/api/usuarios/sesion', 'usuario@example.test', CLAVE_USUARIO) };
}

const RUTAS = [['preparacion', undefined], ['listo', undefined], ['entrega', ENTREGA], ['incidencia', { motivo: MOTIVO }]];
const ruta = (accion) => `/api/admin/pedidos/5/${accion}`;

test('HTTP: sin repositorioPagos las cuatro rutas no existen', async (t) => {
  const { pedir, sesionAdmin } = await montarHttp(t, { conPagos: false });
  const token = await sesionAdmin();
  for (const [accion, cuerpo] of RUTAS) assert.deepEqual([(await pedir('POST', ruta(accion), { token, cuerpo })).estado], [404], accion);
});

test('HTTP: 401 sin credencial, con token inválido o de Usuario, antes de leer el cuerpo; 403 sin permiso y sin tocar el pedido', async (t) => {
  const { pedir, almacen, sesionAdmin, sesionUsuario, asignados } = await montarHttp(t);
  const usuario = await sesionUsuario();
  for (const [accion, cuerpo] of RUTAS) {
    for (const token of [undefined, 'a'.repeat(40), usuario]) {
      const r = await pedir('POST', ruta(accion), { token, cuerpo });
      assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store'], accion);
    }
    assert.deepEqual((await pedir('POST', ruta(accion), { crudo: '{no-json' })).estado, 401);
  }
  const admin = await sesionAdmin();
  asignados.lista = [...PERMISOS_CARGA];
  for (const [accion, cuerpo] of RUTAS) assert.deepEqual([(await pedir('POST', ruta(accion), { token: admin, cuerpo })).cuerpo], [{ error: 'sin_permiso' }], accion);
  assert.deepEqual([almacen.estado().pedido.estado, almacen.estado().historial.length, almacen.estado().auditorias.length, almacen.eventos.length], ['confirmado', 0, 0, 4]);
});

test('HTTP: recorrido completo preparación, listo y entrega en efectivo con respuesta sin caché y repetición idempotente', async (t) => {
  const { pedir, almacen, sesionAdmin } = await montarHttp(t);
  const token = await sesionAdmin();
  const p = await pedir('POST', ruta('preparacion'), { token });
  assert.deepEqual([p.estado, p.cuerpo.idempotente, p.cuerpo.pedido.estado, p.cabeceras.get('cache-control')], [200, false, 'en_preparacion', 'no-store']);
  const l = await pedir('POST', ruta('listo'), { token, cuerpo: {} });
  assert.deepEqual([l.estado, l.cuerpo.pedido.estado], [200, 'preparado']);
  const sinDeclaracion = await pedir('POST', ruta('entrega'), { token, cuerpo: { efectivo_recibido: true } });
  assert.deepEqual([sinDeclaracion.estado, sinDeclaracion.cuerpo, almacen.estado().pedido.estado], [422, { error: 'entrega_no_verificada' }, 'preparado']);
  const sinEfectivo = await pedir('POST', ruta('entrega'), { token, cuerpo: ENTREGA });
  assert.deepEqual([sinEfectivo.estado, sinEfectivo.cuerpo], [409, { error: 'pago_no_confirmado' }]);
  const inc = await pedir('POST', ruta('incidencia'), { token, cuerpo: { motivo: MOTIVO } });
  assert.deepEqual([inc.estado, inc.cuerpo.pedido.estado], [200, 'preparado']);
  const e = await pedir('POST', ruta('entrega'), { token, cuerpo: { ...ENTREGA, efectivo_recibido: true } });
  assert.deepEqual([e.estado, e.cuerpo.pedido.estado, e.cuerpo.pedido.pago.estado, e.cuerpo.idempotente], [200, 'entregado', 'confirmado', false]);
  const repetida = await pedir('POST', ruta('entrega'), { token, cuerpo: ENTREGA });
  assert.deepEqual([repetida.estado, repetida.cuerpo.idempotente, almacen.estado().historial.length], [200, true, 4]);
  assert.deepEqual((await pedir('POST', ruta('preparacion'), { token })).cuerpo, { error: 'transicion_no_permitida' });
});

test('HTTP: 400 por cuerpo inválido, 404 por pedido inexistente, 413 por cuerpo grande y 503 sin detalles ni datos internos', async (t) => {
  const { pedir, sesionAdmin } = await montarHttp(t);
  const token = await sesionAdmin();
  assert.deepEqual((await pedir('POST', ruta('incidencia'), { token, cuerpo: { motivo: '' } })).cuerpo, { error: 'entrada_invalida' });
  assert.deepEqual((await pedir('POST', ruta('entrega'), { token, cuerpo: { ...ENTREGA, numero_documento: '0123456789' } })).cuerpo, { error: 'entrada_invalida' });
  assert.deepEqual((await pedir('POST', '/api/admin/pedidos/abc/preparacion', { token })).cuerpo, { error: 'entrada_invalida' });
  assert.deepEqual((await pedir('POST', '/api/admin/pedidos/99/preparacion', { token })).cuerpo, { error: 'no_encontrado' });
  assert.equal((await pedir('POST', ruta('incidencia'), { token, cuerpo: { motivo: 'x'.repeat(5000) } })).estado, 413);
  const falla = await montarHttp(t, { opcionesAlmacen: { fallos: { crearAuditoria: [new Error('INSERT secreto-interno')] } } });
  const r = await falla.pedir('POST', ruta('preparacion'), { token: await falla.sesionAdmin() });
  assert.deepEqual([r.estado, r.cuerpo, falla.almacen.estado().pedido.estado], [503, { error: 'no_disponible' }, 'confirmado']);
  assert.equal(JSON.stringify(r.cuerpo).includes('secreto'), false);
});
