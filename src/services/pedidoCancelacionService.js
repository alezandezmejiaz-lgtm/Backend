import { ErrorPedido } from './pedidoService.js';
import { ErrorAdministracion } from './administracionService.js';
import { restituirPorPedido } from './inventarioPedidoService.js';
import { esIdentificadorValido } from '../utils/identificador.js';

export const PERMISO_CANCELAR_PEDIDO = 'pedidos.cancelar';

const INTENTOS_PROVISIONALES = 3;
const ESTADOS_CANCELABLES = Object.freeze(['pendiente', 'confirmado', 'en_preparacion', 'preparado']);
const ESTADOS_CON_DESCUENTO = Object.freeze(['confirmado', 'en_preparacion', 'preparado']);
const MAXIMO_MOTIVO = 255;
const CONTROL = /\p{Cc}/u;
const OPERACIONES_PEDIDOS = ['bloquearPedido', 'leerPagoPedido', 'actualizarEstadoPedido', 'crearHistorial', 'crearAuditoria', 'crearNotificaciones'];
const OPERACIONES_INVENTARIO = ['leerNetoPorPedido', 'bloquearInventario', 'actualizarStock', 'crearMovimiento'];
const ERRNO_REINTENTABLES = [1213, 1205];

const esperarReal = (milisegundos) => new Promise((resolver) => { setTimeout(resolver, milisegundos); });
const indisponible = () => new ErrorPedido(503, 'no_disponible');
const entradaInvalida = () => new ErrorPedido(400, 'entrada_invalida');

function esObjetoPlano(valor) {
  if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) return false;
  const prototipo = Object.getPrototypeOf(valor);
  return prototipo === Object.prototype || prototipo === null;
}

function motivoValido(valor) {
  return typeof valor === 'string' && valor.isWellFormed() && !CONTROL.test(valor) && valor.trim() !== '' && Array.from(valor).length <= MAXIMO_MOTIVO;
}

function validarCancelacion(idPedido, cuerpo) {
  try {
    if (!esIdentificadorValido(idPedido)) return null;
    if (!esObjetoPlano(cuerpo)) return null;
    const claves = Reflect.ownKeys(cuerpo);
    if (claves.length !== 1 || claves[0] !== 'motivo') return null;
    if (!motivoValido(cuerpo.motivo)) return null;
    return { idPedido, motivo: cuerpo.motivo };
  } catch {
    return null;
  }
}

function clasificarReintento(error) {
  if (['interbloqueo', 'espera_bloqueo'].includes(error?.codigo)) return true;
  return [error?.original?.errno, error?.parent?.errno, error?.errno].some((errno) => ERRNO_REINTENTABLES.includes(errno));
}

export function crearCancelacionPedidoService({ repositorio, repositorioInventario, autorizarPermisos, enTransaccion, ahoraSegundos, notificarPush, maximoIntentos = INTENTOS_PROVISIONALES, esperar = esperarReal, aleatorio = Math.random } = {}) {
  const completo = OPERACIONES_PEDIDOS.every((nombre) => typeof repositorio?.[nombre] === 'function')
    && OPERACIONES_INVENTARIO.every((nombre) => typeof repositorioInventario?.[nombre] === 'function')
    && [autorizarPermisos, enTransaccion, ahoraSegundos, esperar, aleatorio].every((operacion) => typeof operacion === 'function')
    && Number.isSafeInteger(maximoIntentos) && maximoIntentos >= 1 && maximoIntentos <= 10
    && (notificarPush === undefined || typeof notificarPush === 'function');
  if (!completo) throw new TypeError('Dependencias de cancelación incompletas.');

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

  async function cancelarEnTransaccion(t, tiempo, datos, idAdministrador) {
    const pedido = await repositorio.bloquearPedido(datos.idPedido, t);
    if (pedido === null) throw new ErrorPedido(404, 'no_encontrado');
    const pago = await repositorio.leerPagoPedido(datos.idPedido, t, false);
    if (pago === null) throw indisponible();
    if (pedido.estado === 'cancelado') return { idempotente: true, pedido: aRespuesta(pedido, 'cancelado', pago), requiereDevolucionManual: pago.estado === 'confirmado' };
    if (!ESTADOS_CANCELABLES.includes(pedido.estado)) throw new ErrorPedido(409, 'transicion_no_permitida');
    if (tiempo.T0 === null) tiempo.T0 = leerReloj();
    const fecha = new Date(tiempo.T0 * 1000);
    if (ESTADOS_CON_DESCUENTO.includes(pedido.estado)) {
      await restituirPorPedido({ repositorio: repositorioInventario, idPedido: datos.idPedido, idActor: idAdministrador, fecha }, t);
    }
    if ((await repositorio.actualizarEstadoPedido(datos.idPedido, pedido.estado, 'cancelado', fecha, t)) !== 1) throw new ErrorPedido(409, 'estado_cambiado');
    await repositorio.crearHistorial({ id_pedido: datos.idPedido, id_usuario: idAdministrador, estado_anterior: pedido.estado, estado_nuevo: 'cancelado', motivo: datos.motivo, fecha_cambio: fecha, created_at: fecha, updated_at: fecha }, t);
    await repositorio.crearAuditoria({ id_usuario: idAdministrador, accion: 'cancelar_pedido', entidad: 'pedidos', id_registro: datos.idPedido, fecha, detalle: { estado_anterior: pedido.estado, estado_nuevo: 'cancelado' }, created_at: fecha, updated_at: fecha }, t);
    await repositorio.crearNotificaciones([{ id_usuario: pedido.id_usuario, titulo: 'Pedido cancelado', mensaje: `Pedido cancelado ${pedido.codigo}`, tipo: 'pedido_cancelado', leida: false, fecha, created_at: fecha, updated_at: fecha }], t);
    return { idempotente: false, pedido: aRespuesta(pedido, 'cancelado', pago), requiereDevolucionManual: pago.estado === 'confirmado', titular: pedido.id_usuario };
  }

  async function ejecutar(datos, idAdministrador) {
    const tiempo = { T0: null };
    for (let intento = 1; ; intento += 1) {
      try {
        return await enTransaccion((t) => cancelarEnTransaccion(t, tiempo, datos, idAdministrador));
      } catch (error) {
        if (error instanceof ErrorAdministracion) throw error;
        if (!clasificarReintento(error)) throw indisponible();
        if (intento >= maximoIntentos) throw new ErrorPedido(503, 'conflicto_concurrencia', { retryAfter: 1 });
        await esperar(50 * intento + Math.floor(aleatorio() * 51));
      }
    }
  }

  function avisarPush(codigo, titular) {
    if (notificarPush === undefined) return;
    Promise.resolve().then(() => notificarPush({ tipo: 'pedido_cancelado', codigo, destinatarios: [titular] })).catch(() => {});
  }

  async function cancelar(actor, idPedidoEntrada, cuerpo) {
    if (!esIdentificadorValido(actor?.id_usuario)) throw new ErrorPedido(401, 'sesion_no_valida');
    const datos = validarCancelacion(idPedidoEntrada, cuerpo);
    if (datos === null) throw entradaInvalida();
    await autorizarPermisos(actor, [PERMISO_CANCELAR_PEDIDO]);
    const resultado = await ejecutar(datos, actor.id_usuario);
    if (!resultado.idempotente) avisarPush(resultado.pedido.codigo, resultado.titular);
    return { idempotente: resultado.idempotente, pedido: resultado.pedido, requiere_devolucion_manual: resultado.requiereDevolucionManual };
  }

  return Object.freeze({ cancelar });
}
