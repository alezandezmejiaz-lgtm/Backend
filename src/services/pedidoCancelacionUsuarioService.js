import { ErrorPedido } from './pedidoService.js';
import { ErrorAdministracion } from './administracionService.js';
import { esIdentificadorValido } from '../utils/identificador.js';

export const MOTIVO_CANCELACION_TITULAR = 'cancelacion_por_titular';

const INTENTOS_PROVISIONALES = 3;
const MAXIMO_MOTIVO = 255;
const CONTROL = /\p{Cc}/u;
const OPERACIONES_PEDIDOS = ['bloquearPedido', 'leerPagoPedido', 'actualizarEstadoPedido', 'crearHistorial', 'crearAuditoria', 'crearNotificaciones', 'listarAdministradoresActivos'];
const ERRNO_REINTENTABLES = [1213, 1205];

const esperarReal = (milisegundos) => new Promise((resolver) => { setTimeout(resolver, milisegundos); });
const indisponible = () => new ErrorPedido(503, 'no_disponible');
const noEncontrado = () => new ErrorPedido(404, 'no_encontrado');

function esObjetoPlano(valor) {
  if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) return false;
  const prototipo = Object.getPrototypeOf(valor);
  return prototipo === Object.prototype || prototipo === null;
}

const motivoValido = (valor) => typeof valor === 'string' && valor.isWellFormed() && !CONTROL.test(valor) && valor.trim() !== '' && Array.from(valor).length <= MAXIMO_MOTIVO;

function validar(idPedido, cuerpo) {
  try {
    if (!esIdentificadorValido(idPedido)) return null;
    if (cuerpo === undefined) return { idPedido, motivo: null };
    if (!esObjetoPlano(cuerpo)) return null;
    const claves = Reflect.ownKeys(cuerpo);
    if (claves.length === 0) return { idPedido, motivo: null };
    if (claves.length !== 1 || claves[0] !== 'motivo' || !motivoValido(cuerpo.motivo)) return null;
    return { idPedido, motivo: cuerpo.motivo };
  } catch {
    return null;
  }
}

const clasificarReintento = (error) => ['interbloqueo', 'espera_bloqueo'].includes(error?.codigo) || [error?.original?.errno, error?.parent?.errno, error?.errno].some((errno) => ERRNO_REINTENTABLES.includes(errno));

export function crearCancelacionUsuarioService({ repositorio, enTransaccion, ahoraSegundos, maximoIntentos = INTENTOS_PROVISIONALES, esperar = esperarReal, aleatorio = Math.random } = {}) {
  const completo = OPERACIONES_PEDIDOS.every((nombre) => typeof repositorio?.[nombre] === 'function')
    && [enTransaccion, ahoraSegundos, esperar, aleatorio].every((operacion) => typeof operacion === 'function')
    && Number.isSafeInteger(maximoIntentos) && maximoIntentos >= 1 && maximoIntentos <= 10;
  if (!completo) throw new TypeError('Dependencias de cancelación por el titular incompletas.');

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

  async function cancelarEnTransaccion(t, tiempo, datos, idTitular) {
    const pedido = await repositorio.bloquearPedido(datos.idPedido, t);
    if (pedido === null || pedido.id_usuario !== idTitular) throw noEncontrado();
    const pago = await repositorio.leerPagoPedido(datos.idPedido, t, true);
    if (pago === null) throw indisponible();
    if (pedido.estado === 'cancelado') return { idempotente: true, pedido: aRespuesta(pedido, 'cancelado', pago) };
    if (pedido.estado !== 'pendiente' || pago.estado !== 'pendiente') throw new ErrorPedido(409, 'transicion_no_permitida');
    if (tiempo.T0 === null) tiempo.T0 = leerReloj();
    const fecha = new Date(tiempo.T0 * 1000);
    if ((await repositorio.actualizarEstadoPedido(datos.idPedido, 'pendiente', 'cancelado', fecha, t)) !== 1) throw new ErrorPedido(409, 'estado_cambiado');
    await repositorio.crearHistorial({ id_pedido: datos.idPedido, id_usuario: idTitular, estado_anterior: 'pendiente', estado_nuevo: 'cancelado', motivo: datos.motivo ?? MOTIVO_CANCELACION_TITULAR, fecha_cambio: fecha, created_at: fecha, updated_at: fecha }, t);
    await repositorio.crearAuditoria({ id_usuario: idTitular, accion: 'cancelar_pedido', entidad: 'pedidos', id_registro: datos.idPedido, fecha, detalle: { estado_anterior: 'pendiente', estado_nuevo: 'cancelado', origen: 'titular' }, created_at: fecha, updated_at: fecha }, t);
    await repositorio.crearNotificaciones([{ id_usuario: idTitular, titulo: 'Pedido cancelado', mensaje: `Pedido cancelado ${pedido.codigo}`, tipo: 'pedido_cancelado', leida: false, fecha, created_at: fecha, updated_at: fecha }], t);
    const administradores = await repositorio.listarAdministradoresActivos(t);
    if (administradores.length > 0) await repositorio.crearNotificaciones(administradores.map((destino) => ({ id_usuario: destino, titulo: 'Pedido cancelado', mensaje: `Pedido cancelado ${pedido.codigo}`, tipo: 'pedido_cancelado', leida: false, fecha, created_at: fecha, updated_at: fecha })), t);
    return { idempotente: false, pedido: aRespuesta(pedido, 'cancelado', pago) };
  }

  async function ejecutar(datos, idTitular) {
    const tiempo = { T0: null };
    for (let intento = 1; ; intento += 1) {
      try {
        return await enTransaccion((t) => cancelarEnTransaccion(t, tiempo, datos, idTitular));
      } catch (error) {
        if (error instanceof ErrorAdministracion) throw error;
        if (!clasificarReintento(error)) throw indisponible();
        if (intento >= maximoIntentos) throw new ErrorPedido(503, 'conflicto_concurrencia', { retryAfter: 1 });
        await esperar(50 * intento + Math.floor(aleatorio() * 51));
      }
    }
  }

  async function cancelar(idTitular, idPedido, cuerpo) {
    if (!esIdentificadorValido(idTitular)) throw new ErrorPedido(401, 'sesion_no_valida');
    const datos = validar(idPedido, cuerpo);
    if (datos === null) throw new ErrorPedido(400, 'entrada_invalida');
    const resultado = await ejecutar(datos, idTitular);
    return { idempotente: resultado.idempotente, pedido: resultado.pedido };
  }

  return Object.freeze({ cancelar });
}
