import { esIdentificadorValido } from '../utils/identificador.js';
import { centimosATexto, textoACentimos } from '../utils/centimos.js';

const ERRNO_INTERBLOQUEO = 1213;
const ERRNO_ESPERA = 1205;
const ESTADOS_DESTINO = Object.freeze(['confirmado', 'rechazado']);

export class ErrorVerificacionPagosRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación de verificación de pagos.');
    this.name = 'ErrorVerificacionPagosRepository';
    this.codigo = codigo;
  }
}

function clasificar(error, base) {
  const errno = error?.original?.errno ?? error?.parent?.errno ?? error?.errno;
  const codigo = error?.original?.code ?? error?.parent?.code ?? error?.code;
  if (errno === ERRNO_INTERBLOQUEO || codigo === 'ER_LOCK_DEADLOCK') return 'interbloqueo';
  if (errno === ERRNO_ESPERA || codigo === 'ER_LOCK_WAIT_TIMEOUT') return 'espera_bloqueo';
  return base;
}

async function ejecutar(operacion, base) {
  try {
    return await operacion();
  } catch (error) {
    if (error instanceof ErrorVerificacionPagosRepository) throw error;
    throw new ErrorVerificacionPagosRepository(clasificar(error, base));
  }
}

const exigirTransaccion = (transaction) => {
  if (transaction === null || typeof transaction !== 'object') throw new ErrorVerificacionPagosRepository('transaccion_requerida');
};
const exigirIdentificador = (valor) => {
  if (!esIdentificadorValido(valor)) throw new ErrorVerificacionPagosRepository('entrada_invalida');
};
const paginaValida = (pagina, limite) => Number.isSafeInteger(pagina) && pagina >= 1 && Number.isSafeInteger(limite) && limite >= 1 && limite <= 100;
const aTexto = (valor) => (valor === null || valor === undefined ? null : String(valor));
const aFecha = (valor) => {
  if (valor === null || valor === undefined) return null;
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? null : valor.toISOString();
  return String(valor);
};
const aEntero = (valor) => {
  const numero = Number(valor ?? 0);
  if (!Number.isSafeInteger(numero) || numero < 0) throw new TypeError('Entero inconsistente.');
  return numero;
};
const aImporte = (valor) => {
  const centimos = textoACentimos(valor === null || valor === undefined ? '' : String(valor));
  if (centimos === null) throw new TypeError('Importe inconsistente.');
  return centimosATexto(centimos);
};
const aBooleano = (valor) => valor === true || Number(valor) === 1;

export function crearVerificacionPagosRepository({ sequelize } = {}) {
  if (typeof sequelize?.query !== 'function') throw new TypeError('Dependencias de verificación de pagos incompletas.');

  const consultar = (sql, bind, transaction, tipo = 'SELECT') => sequelize.query(sql, { bind, type: tipo, transaction, logging: false });
  const DESDE_VERIFICACION = " FROM pagos pg JOIN pedidos pe ON pe.id_pedido = pg.id_pedido JOIN usuarios u ON u.id_usuario = pe.id_usuario WHERE pg.metodo = 'banca_movil' AND pg.estado = 'en_verificacion'";

  async function listarEnVerificacion({ pagina, limite, conCliente = false } = {}) {
    if (!paginaValida(pagina, limite)) throw new ErrorVerificacionPagosRepository('entrada_invalida');
    return ejecutar(async () => {
      const cliente = conCliente ? ', u.nombre_completo' : '';
      const filas = await consultar(`SELECT pg.id_pago, pg.id_pedido, pg.monto, pg.referencia, pg.created_at, pe.codigo, pe.fecha_pedido${cliente}${DESDE_VERIFICACION} ORDER BY pg.created_at ASC, pg.id_pago ASC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, {});
      const conteo = await consultar(`SELECT COUNT(*) AS total${DESDE_VERIFICACION}`, {});
      return {
        total: aEntero(conteo[0]?.total),
        filas: filas.map((fila) => ({
          id_pago: String(fila.id_pago),
          id_pedido: String(fila.id_pedido),
          codigo: fila.codigo,
          fecha_pedido: aFecha(fila.fecha_pedido),
          referencia: aTexto(fila.referencia),
          monto: aImporte(fila.monto),
          fecha_registro_pago: aFecha(fila.created_at),
          ...(conCliente ? { nombre_cliente: aTexto(fila.nombre_completo) } : {})
        }))
      };
    }, 'consulta_fallida');
  }

  async function leerDetalle(idPago, { conCliente = false } = {}) {
    exigirIdentificador(idPago);
    return ejecutar(async () => {
      const cliente = conCliente ? ', u.nombre_completo' : '';
      const filas = await consultar(`SELECT pg.id_pago, pg.metodo, pg.estado, pg.monto, pg.referencia, pg.fecha_pago, pg.created_at, pe.id_pedido, pe.codigo, pe.estado AS estado_pedido, pe.modalidad_entrega, pe.total, pe.fecha_pedido, EXISTS (SELECT 1 FROM pagos o WHERE o.metodo = 'banca_movil' AND o.referencia = pg.referencia AND o.id_pago <> pg.id_pago) AS posible_duplicado${cliente} FROM pagos pg JOIN pedidos pe ON pe.id_pedido = pg.id_pedido JOIN usuarios u ON u.id_usuario = pe.id_usuario WHERE pg.id_pago = CAST($idPago AS SIGNED)`, { idPago });
      const fila = filas[0];
      if (fila === undefined) return null;
      const comprobantes = await consultar('SELECT c.tipo_archivo, c.fecha_carga FROM comprobantes_pago c WHERE c.id_pago = CAST($idPago AS SIGNED) ORDER BY c.id_comprobante DESC LIMIT 1', { idPago });
      const comprobante = comprobantes[0];
      return {
        id_pago: String(fila.id_pago),
        metodo: fila.metodo,
        estado: fila.estado,
        monto: aImporte(fila.monto),
        referencia: aTexto(fila.referencia),
        fecha_pago: aFecha(fila.fecha_pago),
        fecha_registro_pago: aFecha(fila.created_at),
        posible_duplicado: aBooleano(fila.posible_duplicado),
        pedido: { id_pedido: String(fila.id_pedido), codigo: fila.codigo, estado: fila.estado_pedido, modalidad_entrega: fila.modalidad_entrega, total: aImporte(fila.total), fecha_pedido: aFecha(fila.fecha_pedido), ...(conCliente ? { nombre_cliente: aTexto(fila.nombre_completo) } : {}) },
        comprobante: comprobante === undefined ? null : { tipo_archivo: aTexto(comprobante.tipo_archivo), fecha_carga: aFecha(comprobante.fecha_carga) }
      };
    }, 'consulta_fallida');
  }

  async function leerComprobantePorPago(idPago) {
    exigirIdentificador(idPago);
    return ejecutar(async () => {
      const filas = await consultar("SELECT c.archivo_url, c.tipo_archivo FROM comprobantes_pago c JOIN pagos pg ON pg.id_pago = c.id_pago WHERE pg.id_pago = CAST($idPago AS SIGNED) AND pg.metodo = 'banca_movil' AND pg.id_pedido IS NOT NULL ORDER BY c.id_comprobante DESC LIMIT 1", { idPago });
      const fila = filas[0];
      return fila === undefined ? null : { archivo_url: String(fila.archivo_url), tipo_archivo: aTexto(fila.tipo_archivo) };
    }, 'consulta_fallida');
  }

  async function leerComprobanteDePedido({ idPedido, idUsuario } = {}) {
    exigirIdentificador(idPedido);
    exigirIdentificador(idUsuario);
    return ejecutar(async () => {
      const filas = await consultar("SELECT c.archivo_url, c.tipo_archivo FROM comprobantes_pago c JOIN pagos pg ON pg.id_pago = c.id_pago JOIN pedidos pe ON pe.id_pedido = pg.id_pedido WHERE pe.id_pedido = CAST($idPedido AS SIGNED) AND pe.id_usuario = CAST($idUsuario AS SIGNED) AND pg.metodo = 'banca_movil' ORDER BY c.id_comprobante DESC LIMIT 1", { idPedido, idUsuario });
      const fila = filas[0];
      return fila === undefined ? null : { archivo_url: String(fila.archivo_url), tipo_archivo: aTexto(fila.tipo_archivo) };
    }, 'consulta_fallida');
  }

  async function leerPago(idPago) {
    exigirIdentificador(idPago);
    return ejecutar(async () => {
      const filas = await consultar('SELECT pg.id_pago, pg.id_pedido, pg.metodo, pg.estado FROM pagos pg WHERE pg.id_pago = CAST($idPago AS SIGNED)', { idPago });
      const fila = filas[0];
      if (fila === undefined || fila.id_pedido === null || fila.id_pedido === undefined) return null;
      return { id_pago: String(fila.id_pago), id_pedido: String(fila.id_pedido), metodo: fila.metodo, estado: fila.estado };
    }, 'consulta_fallida');
  }

  async function bloquearPago(idPago, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idPago);
    return ejecutar(async () => {
      const filas = await consultar('SELECT pg.id_pago, pg.id_pedido, pg.metodo, pg.estado, pg.monto FROM pagos pg WHERE pg.id_pago = CAST($idPago AS SIGNED) FOR UPDATE', { idPago }, transaction);
      const fila = filas[0];
      if (fila === undefined || fila.id_pedido === null || fila.id_pedido === undefined) return null;
      return { id_pago: String(fila.id_pago), id_pedido: String(fila.id_pedido), metodo: fila.metodo, estado: fila.estado, monto: aImporte(fila.monto) };
    }, 'consulta_fallida');
  }

  async function decidirPago({ idPago, hacia, idVerificador, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idPago);
    exigirIdentificador(idVerificador);
    if (!ESTADOS_DESTINO.includes(hacia) || !(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new ErrorVerificacionPagosRepository('entrada_invalida');
    return ejecutar(async () => {
      const asignacion = hacia === 'confirmado' ? 'estado = $hacia, fecha_pago = $fecha, id_verificador = CAST($idVerificador AS SIGNED), updated_at = $fecha' : 'estado = $hacia, id_verificador = CAST($idVerificador AS SIGNED), updated_at = $fecha';
      const afectadas = await consultar(`UPDATE pagos SET ${asignacion} WHERE id_pago = CAST($idPago AS SIGNED) AND metodo = 'banca_movil' AND estado = 'en_verificacion'`, { hacia, fecha, idVerificador, idPago }, transaction, 'BULKUPDATE');
      return Number(afectadas);
    }, 'escritura_fallida');
  }

  return Object.freeze({ listarEnVerificacion, leerDetalle, leerComprobantePorPago, leerComprobanteDePedido, leerPago, bloquearPago, decidirPago });
}
