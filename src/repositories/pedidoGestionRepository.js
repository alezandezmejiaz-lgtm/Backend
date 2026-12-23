import { esIdentificadorValido } from '../utils/identificador.js';

export class ErrorPedidoGestionRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación de gestión de pedidos.');
    this.name = 'ErrorPedidoGestionRepository';
    this.codigo = codigo;
  }
}

function clasificar(error, base) {
  const errno = error?.original?.errno ?? error?.parent?.errno ?? error?.errno;
  const codigo = error?.original?.code ?? error?.parent?.code ?? error?.code;
  if (errno === 1213 || codigo === 'ER_LOCK_DEADLOCK') return 'interbloqueo';
  if (errno === 1205 || codigo === 'ER_LOCK_WAIT_TIMEOUT') return 'espera_bloqueo';
  return base;
}

export function crearPedidoGestionRepository({ pagoModel } = {}) {
  if (typeof pagoModel?.update !== 'function') throw new TypeError('Modelo de pagos incompleto.');

  async function confirmarPagoEfectivo({ idPedido, idVerificador, fecha } = {}, transaction) {
    if (transaction === null || typeof transaction !== 'object') throw new ErrorPedidoGestionRepository('transaccion_requerida');
    if (!esIdentificadorValido(idPedido) || !esIdentificadorValido(idVerificador) || !(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new ErrorPedidoGestionRepository('entrada_invalida');
    try {
      const resultado = await pagoModel.update({ estado: 'confirmado', fecha_pago: fecha, id_verificador: idVerificador, updated_at: fecha }, { where: { id_pedido: idPedido, metodo: 'efectivo', estado: 'pendiente' }, transaction, logging: false });
      return Array.isArray(resultado) ? Number(resultado[0]) : Number(resultado);
    } catch (error) {
      throw new ErrorPedidoGestionRepository(clasificar(error, 'escritura_fallida'));
    }
  }

  return Object.freeze({ confirmarPagoEfectivo });
}
