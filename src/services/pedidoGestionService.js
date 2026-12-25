import { ErrorPedido } from './pedidoService.js';
import { ErrorAdministracion } from './administracionService.js';
import { esIdentificadorValido } from '../utils/identificador.js';

export const PERMISOS_GESTION_PEDIDO = Object.freeze({ preparar: 'pedidos.preparar', entregar: 'pedidos.entregar' });

const INTENTOS_PROVISIONALES = 3;
const MAXIMO_MOTIVO = 255;
const CONTROL = /\p{Cc}/u;
const OPERACIONES_PEDIDOS = ['bloquearPedido', 'leerPagoPedido', 'actualizarEstadoPedido', 'crearHistorial', 'crearAuditoria', 'crearNotificaciones'];
const OPERACIONES_VENTAS = ['existeVentaDePedido', 'leerLineasPedido', 'crearVenta', 'crearDetalles'];
const ERRNO_REINTENTABLES = [1213, 1205];
const TRANSICIONES = Object.freeze({
  preparacion: { origen: 'confirmado', destino: 'en_preparacion', permiso: PERMISOS_GESTION_PEDIDO.preparar, accion: 'iniciar_preparacion', titulo: 'Pedido en preparación', tipo: 'pedido_en_preparacion' },
  listo: { origen: 'en_preparacion', destino: 'preparado', permiso: PERMISOS_GESTION_PEDIDO.preparar, accion: 'marcar_preparado', titulo: 'Pedido preparado', tipo: 'pedido_preparado' },
  entrega: { origen: 'preparado', destino: 'entregado', permiso: PERMISOS_GESTION_PEDIDO.entregar, accion: 'entregar_pedido', titulo: 'Pedido entregado', tipo: 'pedido_entregado' }
});

const esperarReal = (milisegundos) => new Promise((resolver) => { setTimeout(resolver, milisegundos); });
const indisponible = () => new ErrorPedido(503, 'no_disponible');
const entradaInvalida = () => new ErrorPedido(400, 'entrada_invalida');

function esObjetoPlano(valor) {
  if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) return false;
  const prototipo = Object.getPrototypeOf(valor);
  return prototipo === Object.prototype || prototipo === null;
}

function clavesDe(cuerpo) {
  try {
    return esObjetoPlano(cuerpo) ? Reflect.ownKeys(cuerpo) : null;
  } catch {
    return null;
  }
}

const motivoValido = (valor) => typeof valor === 'string' && valor.isWellFormed() && !CONTROL.test(valor) && valor.trim() !== '' && Array.from(valor).length <= MAXIMO_MOTIVO;

function validarSinCuerpo(idPedido, cuerpo) {
  if (!esIdentificadorValido(idPedido)) return null;
  if (cuerpo === undefined) return { idPedido };
  const claves = clavesDe(cuerpo);
  return claves !== null && claves.length === 0 ? { idPedido } : null;
}

function validarEntrega(idPedido, cuerpo) {
  if (!esIdentificadorValido(idPedido)) return null;
  const claves = clavesDe(cuerpo);
  const permitidas = ['identidad_verificada', 'edad_verificada', 'receptor_coincide', 'efectivo_recibido'];
  if (claves === null || !claves.every((clave) => permitidas.includes(clave)) || !claves.every((clave) => typeof cuerpo[clave] === 'boolean')) return null;
  return {
    idPedido,
    declaracionCompleta: cuerpo.identidad_verificada === true && cuerpo.edad_verificada === true && cuerpo.receptor_coincide !== false,
    efectivoRecibido: cuerpo.efectivo_recibido === true
  };
}

function validarIncidencia(idPedido, cuerpo) {
  if (!esIdentificadorValido(idPedido)) return null;
  const claves = clavesDe(cuerpo);
  if (claves === null || claves.length !== 1 || claves[0] !== 'motivo' || !motivoValido(cuerpo.motivo)) return null;
  return { idPedido, motivo: cuerpo.motivo };
}

const clasificarReintento = (error) => ['interbloqueo', 'espera_bloqueo'].includes(error?.codigo) || [error?.original?.errno, error?.parent?.errno, error?.errno].some((errno) => ERRNO_REINTENTABLES.includes(errno));

export function crearGestionPedidoService({ repositorio, repositorioPagos, repositorioVentas, autorizarPermisos, enTransaccion, ahoraSegundos, notificarPush, maximoIntentos = INTENTOS_PROVISIONALES, esperar = esperarReal, aleatorio = Math.random } = {}) {
  const completo = OPERACIONES_PEDIDOS.every((nombre) => typeof repositorio?.[nombre] === 'function')
    && typeof repositorioPagos?.confirmarPagoEfectivo === 'function'
    && [autorizarPermisos, enTransaccion, ahoraSegundos, esperar, aleatorio].every((operacion) => typeof operacion === 'function')
    && Number.isSafeInteger(maximoIntentos) && maximoIntentos >= 1 && maximoIntentos <= 10
    && (notificarPush === undefined || typeof notificarPush === 'function')
    && (repositorioVentas === undefined || OPERACIONES_VENTAS.every((nombre) => typeof repositorioVentas[nombre] === 'function'));
  if (!completo) throw new TypeError('Dependencias de gestión de pedidos incompletas.');

  function leerReloj() {
    try {
      const ahora = ahoraSegundos();
      if (!Number.isSafeInteger(ahora) || ahora < 0) throw indisponible();
      return ahora;
    } catch {
      throw indisponible();
    }
  }

  function aRespuesta(pedido, estado, pago) {
    return {
      id_pedido: pedido.id_pedido,
      codigo: pedido.codigo,
      estado,
      modalidad_entrega: pedido.modalidad_entrega,
      subtotal: pedido.subtotal,
      costo_entrega: pedido.costo_entrega,
      total: pedido.total,
      observaciones: pedido.observaciones,
      fecha_pedido: (pedido.fecha_pedido instanceof Date ? pedido.fecha_pedido : new Date(pedido.fecha_pedido)).toISOString(),
      pago: { metodo: pago.metodo, estado: pago.estado, monto: pago.monto }
    };
  }

  async function leerPedidoYPago(t, idPedido) {
    const pedido = await repositorio.bloquearPedido(idPedido, t);
    if (pedido === null) throw new ErrorPedido(404, 'no_encontrado');
    const pago = await repositorio.leerPagoPedido(idPedido, t, true);
    if (pago === null) throw indisponible();
    return { pedido, pago };
  }

  async function crearVentaAsociada(t, pedido, idAdministrador, fecha) {
    if ((await repositorioVentas.existeVentaDePedido(pedido.id_pedido, t)) !== null) return;
    const lineas = await repositorioVentas.leerLineasPedido(pedido.id_pedido, t);
    if (lineas.length === 0) throw indisponible();
    const { id_venta: idVenta } = await repositorioVentas.crearVenta({ idPedido: pedido.id_pedido, idUsuarioRegistro: idAdministrador, numeroVenta: `VTA-${pedido.codigo}`.slice(0, 40), fecha, total: pedido.total }, t);
    await repositorioVentas.crearDetalles({ idVenta, lineas, fecha }, t);
  }

  async function transicionar(t, tiempo, nombre, datos, idAdministrador) {
    const regla = TRANSICIONES[nombre];
    const { pedido, pago } = await leerPedidoYPago(t, datos.idPedido);
    if (pedido.estado === regla.destino) return { idempotente: true, pedido: aRespuesta(pedido, regla.destino, pago) };
    if (pedido.estado !== regla.origen) throw new ErrorPedido(409, 'transicion_no_permitida');
    if (tiempo.T0 === null) tiempo.T0 = leerReloj();
    const fecha = new Date(tiempo.T0 * 1000);
    let pagoFinal = pago;
    let motivo = null;
    if (nombre === 'entrega' && pago.estado !== 'confirmado') {
      if (pago.metodo !== 'efectivo' || pago.estado !== 'pendiente' || datos.efectivoRecibido !== true) throw new ErrorPedido(409, 'pago_no_confirmado');
      if ((await repositorioPagos.confirmarPagoEfectivo({ idPedido: datos.idPedido, idVerificador: idAdministrador, fecha }, t)) !== 1) throw new ErrorPedido(409, 'estado_cambiado');
      pagoFinal = { ...pago, estado: 'confirmado' };
      motivo = 'pago_efectivo_confirmado';
    }
    if ((await repositorio.actualizarEstadoPedido(datos.idPedido, regla.origen, regla.destino, fecha, t)) !== 1) throw new ErrorPedido(409, 'estado_cambiado');
    if (nombre === 'entrega' && repositorioVentas !== undefined) await crearVentaAsociada(t, pedido, idAdministrador, fecha);
    await repositorio.crearHistorial({ id_pedido: datos.idPedido, id_usuario: idAdministrador, estado_anterior: regla.origen, estado_nuevo: regla.destino, motivo, fecha_cambio: fecha, created_at: fecha, updated_at: fecha }, t);
    const detalle = { estado_anterior: regla.origen, estado_nuevo: regla.destino, ...(motivo === null ? {} : { pago_confirmado: true }) };
    await repositorio.crearAuditoria({ id_usuario: idAdministrador, accion: regla.accion, entidad: 'pedidos', id_registro: datos.idPedido, fecha, detalle, created_at: fecha, updated_at: fecha }, t);
    if (motivo !== null) await repositorio.crearAuditoria({ id_usuario: idAdministrador, accion: 'confirmar_pago_efectivo', entidad: 'pedidos', id_registro: datos.idPedido, fecha, detalle: { pago_anterior: 'pendiente', pago_nuevo: 'confirmado' }, created_at: fecha, updated_at: fecha }, t);
    await repositorio.crearNotificaciones([{ id_usuario: pedido.id_usuario, titulo: regla.titulo, mensaje: `${regla.titulo} ${pedido.codigo}`, tipo: regla.tipo, leida: false, fecha, created_at: fecha, updated_at: fecha }], t);
    return { idempotente: false, pedido: aRespuesta(pedido, regla.destino, pagoFinal), titular: pedido.id_usuario, tipo: regla.tipo };
  }

  async function incidenciaEnTransaccion(t, tiempo, datos, idAdministrador) {
    const { pedido, pago } = await leerPedidoYPago(t, datos.idPedido);
    if (pedido.estado !== 'preparado') throw new ErrorPedido(409, 'transicion_no_permitida');
    if (tiempo.T0 === null) tiempo.T0 = leerReloj();
    const fecha = new Date(tiempo.T0 * 1000);
    await repositorio.crearHistorial({ id_pedido: datos.idPedido, id_usuario: idAdministrador, estado_anterior: 'preparado', estado_nuevo: 'preparado', motivo: datos.motivo, fecha_cambio: fecha, created_at: fecha, updated_at: fecha }, t);
    await repositorio.crearAuditoria({ id_usuario: idAdministrador, accion: 'incidencia_entrega', entidad: 'pedidos', id_registro: datos.idPedido, fecha, detalle: { estado: 'preparado' }, created_at: fecha, updated_at: fecha }, t);
    await repositorio.crearNotificaciones([{ id_usuario: pedido.id_usuario, titulo: 'Incidencia en la entrega', mensaje: `Incidencia en la entrega ${pedido.codigo}`, tipo: 'incidencia_entrega', leida: false, fecha, created_at: fecha, updated_at: fecha }], t);
    return { idempotente: false, pedido: aRespuesta(pedido, 'preparado', pago) };
  }

  async function ejecutar(trabajo) {
    const tiempo = { T0: null };
    for (let intento = 1; ; intento += 1) {
      try {
        return await enTransaccion((t) => trabajo(t, tiempo));
      } catch (error) {
        if (error instanceof ErrorAdministracion) throw error;
        if (!clasificarReintento(error)) throw indisponible();
        if (intento >= maximoIntentos) throw new ErrorPedido(503, 'conflicto_concurrencia', { retryAfter: 1 });
        await esperar(50 * intento + Math.floor(aleatorio() * 51));
      }
    }
  }

  function avisarPush(tipo, codigo, titular) {
    if (notificarPush === undefined) return;
    Promise.resolve().then(() => notificarPush({ tipo, codigo, destinatarios: [titular] })).catch(() => {});
  }

  function exigirActor(actor) {
    if (!esIdentificadorValido(actor?.id_usuario)) throw new ErrorPedido(401, 'sesion_no_valida');
  }

  async function cambiarEstado(nombre, actor, idPedido, cuerpo) {
    exigirActor(actor);
    const datos = nombre === 'entrega' ? validarEntrega(idPedido, cuerpo) : validarSinCuerpo(idPedido, cuerpo);
    if (datos === null) throw entradaInvalida();
    await autorizarPermisos(actor, [TRANSICIONES[nombre].permiso]);
    if (nombre === 'entrega' && !datos.declaracionCompleta) throw new ErrorPedido(422, 'entrega_no_verificada');
    const resultado = await ejecutar((t, tiempo) => transicionar(t, tiempo, nombre, datos, actor.id_usuario));
    if (!resultado.idempotente) avisarPush(resultado.tipo, resultado.pedido.codigo, resultado.titular);
    return { idempotente: resultado.idempotente, pedido: resultado.pedido };
  }

  async function registrarIncidencia(actor, idPedido, cuerpo) {
    exigirActor(actor);
    const datos = validarIncidencia(idPedido, cuerpo);
    if (datos === null) throw entradaInvalida();
    await autorizarPermisos(actor, [PERMISOS_GESTION_PEDIDO.entregar]);
    const resultado = await ejecutar((t, tiempo) => incidenciaEnTransaccion(t, tiempo, datos, actor.id_usuario));
    return { idempotente: resultado.idempotente, pedido: resultado.pedido };
  }

  return Object.freeze({
    iniciarPreparacion: (actor, idPedido, cuerpo) => cambiarEstado('preparacion', actor, idPedido, cuerpo),
    marcarListo: (actor, idPedido, cuerpo) => cambiarEstado('listo', actor, idPedido, cuerpo),
    entregar: (actor, idPedido, cuerpo) => cambiarEstado('entrega', actor, idPedido, cuerpo),
    registrarIncidencia
  });
}
