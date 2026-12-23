import { esIdentificadorValido } from '../utils/identificador.js';
import { centimosATexto, textoACentimos } from '../utils/centimos.js';

export const ESTADOS_PEDIDO = Object.freeze(['pendiente', 'confirmado', 'en_preparacion', 'preparado', 'entregado', 'cancelado']);
export const ESTADOS_EXISTENCIA = Object.freeze(['agotado', 'bajo_minimo', 'disponible']);
export const TIPOS_MOVIMIENTO = Object.freeze(['entrada', 'salida', 'ajuste', 'venta', 'reversion']);

const FILTROS_EXISTENCIA = Object.freeze({
  agotado: 'i.stock_actual = 0',
  bajo_minimo: 'i.stock_actual > 0 AND i.stock_actual <= i.stock_minimo',
  disponible: 'i.stock_actual > i.stock_minimo'
});
const ESTADO_SQL = "CASE WHEN i.stock_actual = 0 THEN 'agotado' WHEN i.stock_actual <= i.stock_minimo THEN 'bajo_minimo' ELSE 'disponible' END";

export class ErrorReportesRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la consulta de reportes.');
    this.name = 'ErrorReportesRepository';
    this.codigo = codigo;
  }
}

async function ejecutar(operacion) {
  try {
    return await operacion();
  } catch (error) {
    if (error instanceof ErrorReportesRepository) throw error;
    throw new ErrorReportesRepository('consulta_fallida');
  }
}

const paginaValida = (pagina, limite) => Number.isSafeInteger(pagina) && pagina >= 1 && Number.isSafeInteger(limite) && limite >= 1 && limite <= 100;
const fechaValida = (fecha) => fecha instanceof Date && !Number.isNaN(fecha.getTime());
const aEntero = (valor) => {
  const numero = Number(valor ?? 0);
  if (!Number.isSafeInteger(numero) || numero < 0) throw new TypeError('Entero inconsistente.');
  return numero;
};
const aImporte = (valor) => {
  const centimos = textoACentimos(valor === null || valor === undefined ? '0' : String(valor));
  if (centimos === null) throw new TypeError('Importe inconsistente.');
  return centimosATexto(centimos);
};
const aFecha = (valor) => {
  if (valor instanceof Date && !Number.isNaN(valor.getTime())) return valor.toISOString();
  if (typeof valor === 'string' && valor !== '') return valor;
  throw new TypeError('Fecha inconsistente.');
};
const aTexto = (valor) => (valor === null || valor === undefined ? null : String(valor));

export function crearReportesRepository({ sequelize } = {}) {
  if (typeof sequelize?.query !== 'function') throw new TypeError('Dependencias de reportes incompletas.');

  const consultar = (sql, bind) => sequelize.query(sql, { bind, type: 'SELECT', logging: false });

  async function contarPedidosPorEstado({ inicio, fin } = {}) {
    if (!fechaValida(inicio) || !fechaValida(fin)) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar('SELECT p.estado, COUNT(*) AS cantidad FROM pedidos p WHERE p.fecha_pedido >= $inicio AND p.fecha_pedido < $fin GROUP BY p.estado', { inicio, fin });
      const conteo = Object.fromEntries(ESTADOS_PEDIDO.map((estado) => [estado, 0]));
      for (const fila of filas) {
        if (!ESTADOS_PEDIDO.includes(fila.estado)) throw new TypeError('Estado inconsistente.');
        conteo[fila.estado] = aEntero(fila.cantidad);
      }
      return conteo;
    });
  }

  async function contarPedidosPendientes() {
    return ejecutar(async () => {
      const filas = await consultar("SELECT COUNT(*) AS total FROM pedidos p WHERE p.estado = 'pendiente'", {});
      return aEntero(filas[0]?.total);
    });
  }

  async function contarProductos() {
    return ejecutar(async () => {
      const filas = await consultar('SELECT COUNT(*) AS total FROM productos p', {});
      return aEntero(filas[0]?.total);
    });
  }

  async function contarExistenciasBajas() {
    return ejecutar(async () => {
      const filas = await consultar('SELECT COALESCE(SUM(CASE WHEN i.stock_actual = 0 THEN 1 ELSE 0 END), 0) AS agotados, COALESCE(SUM(CASE WHEN i.stock_actual > 0 AND i.stock_actual <= i.stock_minimo THEN 1 ELSE 0 END), 0) AS bajo_minimo FROM inventarios i', {});
      return { agotados: aEntero(filas[0]?.agotados), bajo_minimo: aEntero(filas[0]?.bajo_minimo) };
    });
  }

  async function listarPedidosRecientes({ limite } = {}) {
    if (!Number.isSafeInteger(limite) || limite < 1 || limite > 100) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar(`SELECT p.id_pedido, p.codigo, p.estado, p.fecha_pedido, p.total FROM pedidos p ORDER BY p.fecha_pedido DESC, p.id_pedido DESC LIMIT ${limite}`, {});
      return filas.map((fila) => ({ id_pedido: String(fila.id_pedido), codigo: fila.codigo, estado: fila.estado, fecha_pedido: aFecha(fila.fecha_pedido), total: aImporte(fila.total) }));
    });
  }

  async function listarInventario({ estado, producto, pagina, limite } = {}) {
    if (!paginaValida(pagina, limite) || (estado !== undefined && !Object.hasOwn(FILTROS_EXISTENCIA, estado)) || (producto !== undefined && !esIdentificadorValido(producto))) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const condiciones = [];
      const bind = {};
      if (estado !== undefined) condiciones.push(`(${FILTROS_EXISTENCIA[estado]})`);
      if (producto !== undefined) {
        condiciones.push('i.id_producto = CAST($producto AS SIGNED)');
        bind.producto = producto;
      }
      const donde = condiciones.length === 0 ? '' : ` WHERE ${condiciones.join(' AND ')}`;
      const desde = ' FROM inventarios i JOIN productos p ON p.id_producto = i.id_producto';
      const filas = await consultar(`SELECT i.id_producto, p.nombre, p.activo, i.stock_actual, i.stock_minimo, ${ESTADO_SQL} AS estado${desde}${donde} ORDER BY i.id_producto ASC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total${desde}${donde}`, bind);
      return {
        total: aEntero(conteo[0]?.total),
        filas: filas.map((fila) => ({ id_producto: String(fila.id_producto), nombre: fila.nombre, activo: fila.activo === true || Number(fila.activo) === 1, stock_actual: aEntero(fila.stock_actual), stock_minimo: aEntero(fila.stock_minimo), estado: fila.estado }))
      };
    });
  }

  async function listarMovimientos({ inicio, fin, producto, tipo, pagina, limite } = {}) {
    if (!fechaValida(inicio) || !fechaValida(fin) || !paginaValida(pagina, limite) || (tipo !== undefined && !TIPOS_MOVIMIENTO.includes(tipo)) || (producto !== undefined && !esIdentificadorValido(producto))) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const condiciones = ['m.fecha >= $inicio', 'm.fecha < $fin'];
      const bind = { inicio, fin };
      if (producto !== undefined) {
        condiciones.push('m.id_producto = CAST($producto AS SIGNED)');
        bind.producto = producto;
      }
      if (tipo !== undefined) {
        condiciones.push('m.tipo = $tipo');
        bind.tipo = tipo;
      }
      const donde = ` WHERE ${condiciones.join(' AND ')}`;
      const desde = ' FROM movimientos_inventario m JOIN productos p ON p.id_producto = m.id_producto';
      const filas = await consultar(`SELECT m.id_movimiento, m.id_producto, p.nombre, m.tipo, m.cantidad_cambio, m.fecha, m.referencia_tipo, m.referencia_id${desde}${donde} ORDER BY m.fecha DESC, m.id_movimiento DESC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total${desde}${donde}`, bind);
      return {
        total: aEntero(conteo[0]?.total),
        filas: filas.map((fila) => {
          const cantidad = Number(fila.cantidad_cambio);
          if (!Number.isSafeInteger(cantidad)) throw new TypeError('Cantidad inconsistente.');
          return { id_movimiento: String(fila.id_movimiento), id_producto: String(fila.id_producto), nombre: fila.nombre, tipo: fila.tipo, cantidad_cambio: cantidad, fecha: aFecha(fila.fecha), referencia_tipo: aTexto(fila.referencia_tipo), referencia_id: aTexto(fila.referencia_id) };
        })
      };
    });
  }

  return Object.freeze({ contarPedidosPorEstado, contarPedidosPendientes, contarProductos, contarExistenciasBajas, listarPedidosRecientes, listarInventario, listarMovimientos });
}
