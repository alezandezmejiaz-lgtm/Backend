import { esIdentificadorValido } from '../utils/identificador.js';
import { centimosATexto, textoACentimos } from '../utils/centimos.js';
import { esFechaCalendario } from '../utils/fechaEcuador.js';

export const ESTADOS_PEDIDO = Object.freeze(['pendiente', 'confirmado', 'en_preparacion', 'preparado', 'entregado', 'cancelado']);
export const ESTADOS_EXISTENCIA = Object.freeze(['agotado', 'bajo_minimo', 'disponible']);
export const TIPOS_MOVIMIENTO = Object.freeze(['entrada', 'salida', 'ajuste', 'venta', 'reversion']);
export const METODOS_PAGO = Object.freeze(['efectivo', 'banca_movil']);
export const ESTADOS_PAGO = Object.freeze(['pendiente', 'en_verificacion', 'confirmado', 'rechazado']);
export const MAXIMO_FILAS_EXPORTACION = 20000;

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
const maximoValido = (maximo) => Number.isSafeInteger(maximo) && maximo >= 1 && maximo <= MAXIMO_FILAS_EXPORTACION + 1;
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

const aInventario = (fila) => ({ id_producto: String(fila.id_producto), nombre: fila.nombre, activo: fila.activo === true || Number(fila.activo) === 1, stock_actual: aEntero(fila.stock_actual), stock_minimo: aEntero(fila.stock_minimo), estado: fila.estado });

function aMovimiento(fila) {
  const cantidad = Number(fila.cantidad_cambio);
  if (!Number.isSafeInteger(cantidad)) throw new TypeError('Cantidad inconsistente.');
  return { id_movimiento: String(fila.id_movimiento), id_producto: String(fila.id_producto), nombre: fila.nombre, tipo: fila.tipo, cantidad_cambio: cantidad, fecha: aFecha(fila.fecha), referencia_tipo: aTexto(fila.referencia_tipo), referencia_id: aTexto(fila.referencia_id) };
}

function armarInventario({ estado, producto }) {
  const condiciones = [];
  const bind = {};
  if (estado !== undefined) condiciones.push(`(${FILTROS_EXISTENCIA[estado]})`);
  if (producto !== undefined) {
    condiciones.push('i.id_producto = CAST($producto AS SIGNED)');
    bind.producto = producto;
  }
  return { donde: condiciones.length === 0 ? '' : ` WHERE ${condiciones.join(' AND ')}`, bind, desde: ' FROM inventarios i JOIN productos p ON p.id_producto = i.id_producto' };
}

function armarMovimientos({ inicio, fin, producto, tipo }) {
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
  return { donde: ` WHERE ${condiciones.join(' AND ')}`, bind, desde: ' FROM movimientos_inventario m JOIN productos p ON p.id_producto = m.id_producto' };
}

const MAXIMO_GRUPOS = 400;
const MAXIMO_PRODUCTOS = 5000;
const FECHA_LOCAL_SQL = 'DATE_SUB(v.fecha, INTERVAL 5 HOUR)';
const CLAVES_AGRUPACION_VENTAS = Object.freeze({
  dia: `DATE_FORMAT(${FECHA_LOCAL_SQL}, '%Y-%m-%d')`,
  semana: `DATE_FORMAT(DATE_SUB(DATE(${FECHA_LOCAL_SQL}), INTERVAL WEEKDAY(${FECHA_LOCAL_SQL}) DAY), '%Y-%m-%d')`,
  mes: `DATE_FORMAT(${FECHA_LOCAL_SQL}, '%Y-%m')`,
  canal: "CASE WHEN v.id_pedido IS NULL THEN 'local' ELSE 'digital' END",
  metodo: '(SELECT pg.metodo FROM pagos pg WHERE pg.id_venta = v.id_venta OR pg.id_pedido = v.id_pedido ORDER BY pg.id_pago DESC LIMIT 1)',
  tarifa: 'vd.iva_tarifa',
  total: "'total'"
});
const CON_IVA_Y_COSTO = 'vd.iva_monto IS NOT NULL AND vd.costo_unitario IS NOT NULL';
const AGREGADOS_VENTAS = [
  'COUNT(DISTINCT v.id_venta) AS ventas',
  'COALESCE(SUM(vd.subtotal), 0) AS total_vendido',
  'COALESCE(SUM(CASE WHEN vd.iva_monto IS NOT NULL THEN vd.subtotal - vd.iva_monto END), 0) AS base',
  'COALESCE(SUM(vd.iva_monto), 0) AS iva',
  `COALESCE(SUM(CASE WHEN ${CON_IVA_Y_COSTO} THEN vd.subtotal - vd.iva_monto END), 0) AS base_valorada`,
  `COALESCE(SUM(CASE WHEN ${CON_IVA_Y_COSTO} THEN vd.cantidad * vd.costo_unitario END), 0) AS costo`,
  `COALESCE(SUM(CASE WHEN ${CON_IVA_Y_COSTO} THEN vd.cantidad END), 0) AS unidades_valoradas`,
  'COALESCE(SUM(vd.cantidad), 0) AS unidades',
  'COALESCE(SUM(CASE WHEN vd.id_detalle_venta IS NOT NULL AND vd.costo_unitario IS NULL THEN 1 ELSE 0 END), 0) AS lineas_sin_costo',
  'COALESCE(SUM(CASE WHEN vd.id_detalle_venta IS NOT NULL AND vd.iva_monto IS NULL THEN 1 ELSE 0 END), 0) AS lineas_sin_iva'
].join(', ');
const DESDE_VENTAS = " FROM ventas v JOIN venta_detalles vd ON vd.id_venta = v.id_venta WHERE v.fecha >= $inicio AND v.fecha < $fin AND v.estado <> 'anulada'";

const aAgregado = (fila) => ({
  clave: fila.clave === null || fila.clave === undefined ? null : String(fila.clave),
  ventas: aEntero(fila.ventas),
  total_vendido: aImporte(fila.total_vendido),
  base: aImporte(fila.base),
  iva: aImporte(fila.iva),
  base_valorada: aImporte(fila.base_valorada),
  costo: aImporte(fila.costo),
  unidades_valoradas: aEntero(fila.unidades_valoradas),
  unidades: aEntero(fila.unidades),
  lineas_sin_costo: aEntero(fila.lineas_sin_costo),
  lineas_sin_iva: aEntero(fila.lineas_sin_iva)
});

const COLUMNAS_INVENTARIO = `i.id_producto, p.nombre, p.activo, i.stock_actual, i.stock_minimo, ${ESTADO_SQL} AS estado`;
const COLUMNAS_MOVIMIENTOS = 'm.id_movimiento, m.id_producto, p.nombre, m.tipo, m.cantidad_cambio, m.fecha, m.referencia_tipo, m.referencia_id';
const ORDEN_MOVIMIENTOS = ' ORDER BY m.fecha DESC, m.id_movimiento DESC';
const ORDEN_INVENTARIO = ' ORDER BY i.id_producto ASC';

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

  async function contarPagosPorMetodoEstado({ inicio, fin } = {}) {
    if (!fechaValida(inicio) || !fechaValida(fin)) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar('SELECT pg.metodo, pg.estado, COUNT(*) AS cantidad, COALESCE(SUM(pg.monto), 0) AS monto FROM pagos pg WHERE pg.created_at >= $inicio AND pg.created_at < $fin GROUP BY pg.metodo, pg.estado', { inicio, fin });
      return filas.map((fila) => {
        if (!METODOS_PAGO.includes(fila.metodo) || !ESTADOS_PAGO.includes(fila.estado)) throw new TypeError('Pago inconsistente.');
        return { metodo: fila.metodo, estado: fila.estado, cantidad: aEntero(fila.cantidad), monto: aImporte(fila.monto) };
      });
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

  function validarInventario({ estado, producto }) {
    if ((estado !== undefined && !Object.hasOwn(FILTROS_EXISTENCIA, estado)) || (producto !== undefined && !esIdentificadorValido(producto))) throw new ErrorReportesRepository('entrada_invalida');
  }

  function validarMovimientos({ inicio, fin, producto, tipo }) {
    if (!fechaValida(inicio) || !fechaValida(fin) || (tipo !== undefined && !TIPOS_MOVIMIENTO.includes(tipo)) || (producto !== undefined && !esIdentificadorValido(producto))) throw new ErrorReportesRepository('entrada_invalida');
  }

  async function listarInventario({ estado, producto, pagina, limite } = {}) {
    validarInventario({ estado, producto });
    if (!paginaValida(pagina, limite)) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const { donde, bind, desde } = armarInventario({ estado, producto });
      const filas = await consultar(`SELECT ${COLUMNAS_INVENTARIO}${desde}${donde}${ORDEN_INVENTARIO} LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total${desde}${donde}`, bind);
      return { total: aEntero(conteo[0]?.total), filas: filas.map(aInventario) };
    });
  }

  async function exportarInventario({ estado, producto, maximo } = {}) {
    validarInventario({ estado, producto });
    if (!maximoValido(maximo)) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const { donde, bind, desde } = armarInventario({ estado, producto });
      const filas = await consultar(`SELECT ${COLUMNAS_INVENTARIO}${desde}${donde}${ORDEN_INVENTARIO} LIMIT ${maximo}`, bind);
      return filas.map(aInventario);
    });
  }

  async function listarMovimientos({ inicio, fin, producto, tipo, pagina, limite } = {}) {
    validarMovimientos({ inicio, fin, producto, tipo });
    if (!paginaValida(pagina, limite)) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const { donde, bind, desde } = armarMovimientos({ inicio, fin, producto, tipo });
      const filas = await consultar(`SELECT ${COLUMNAS_MOVIMIENTOS}${desde}${donde}${ORDEN_MOVIMIENTOS} LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total${desde}${donde}`, bind);
      return { total: aEntero(conteo[0]?.total), filas: filas.map(aMovimiento) };
    });
  }

  async function exportarMovimientos({ inicio, fin, producto, tipo, maximo } = {}) {
    validarMovimientos({ inicio, fin, producto, tipo });
    if (!maximoValido(maximo)) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const { donde, bind, desde } = armarMovimientos({ inicio, fin, producto, tipo });
      const filas = await consultar(`SELECT ${COLUMNAS_MOVIMIENTOS}${desde}${donde}${ORDEN_MOVIMIENTOS} LIMIT ${maximo}`, bind);
      return filas.map(aMovimiento);
    });
  }

  async function agregarVentas({ inicio, fin, agrupar } = {}) {
    if (!fechaValida(inicio) || !fechaValida(fin) || !Object.hasOwn(CLAVES_AGRUPACION_VENTAS, agrupar)) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar(`SELECT ${CLAVES_AGRUPACION_VENTAS[agrupar]} AS clave, ${AGREGADOS_VENTAS}${DESDE_VENTAS} GROUP BY clave ORDER BY clave ASC LIMIT ${MAXIMO_GRUPOS}`, { inicio, fin });
      return filas.map(aAgregado);
    });
  }

  async function agregarVentasPorProducto({ inicio, fin } = {}) {
    if (!fechaValida(inicio) || !fechaValida(fin)) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar(`SELECT p.id_producto AS clave, p.nombre, p.activo, ${AGREGADOS_VENTAS} FROM productos p LEFT JOIN (SELECT vd.* FROM venta_detalles vd JOIN ventas v ON v.id_venta = vd.id_venta WHERE v.fecha >= $inicio AND v.fecha < $fin AND v.estado <> 'anulada') vd ON vd.id_producto = p.id_producto LEFT JOIN ventas v ON v.id_venta = vd.id_venta GROUP BY p.id_producto, p.nombre, p.activo HAVING unidades > 0 OR p.activo = TRUE ORDER BY p.id_producto ASC LIMIT ${MAXIMO_PRODUCTOS}`, { inicio, fin });
      return filas.map((fila) => ({ ...aAgregado(fila), nombre: String(fila.nombre), activo: fila.activo === true || Number(fila.activo) === 1 }));
    });
  }

  async function agregarPerdidas({ inicio, fin } = {}) {
    if (!fechaValida(inicio) || !fechaValida(fin)) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar(`SELECT pi.causa, pi.id_producto, p.nombre, COUNT(*) AS registros, COALESCE(SUM(pi.cantidad), 0) AS unidades, COALESCE(SUM(pi.valor_perdida), 0) AS valor FROM perdidas_inventario pi JOIN productos p ON p.id_producto = pi.id_producto WHERE pi.fecha >= $inicio AND pi.fecha < $fin GROUP BY pi.causa, pi.id_producto, p.nombre ORDER BY pi.causa ASC, pi.id_producto ASC LIMIT ${MAXIMO_PRODUCTOS}`, { inicio, fin });
      return filas.map((fila) => ({ causa: String(fila.causa), id_producto: String(fila.id_producto), nombre: String(fila.nombre), registros: aEntero(fila.registros), unidades: aEntero(fila.unidades), valor: aImporte(fila.valor) }));
    });
  }

  async function resumirDomicilios({ inicio, fin } = {}) {
    if (!fechaValida(inicio) || !fechaValida(fin)) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar("SELECT COUNT(*) AS pedidos, COALESCE(SUM(pe.costo_entrega), 0) AS ingresos FROM ventas v JOIN pedidos pe ON pe.id_pedido = v.id_pedido WHERE v.fecha >= $inicio AND v.fecha < $fin AND v.estado <> 'anulada' AND pe.modalidad_entrega = 'domicilio'", { inicio, fin });
      return { pedidos: aEntero(filas[0]?.pedidos), ingresos: aImporte(filas[0]?.ingresos) };
    });
  }

  async function sumarGastos({ desde, hasta } = {}) {
    if (!esFechaCalendario(desde) || !esFechaCalendario(hasta)) throw new ErrorReportesRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar('SELECT g.tipo, COUNT(*) AS registros, COALESCE(SUM(g.monto), 0) AS monto FROM gastos_operativos g WHERE g.periodo_inicio >= $desde AND g.periodo_inicio < $hasta GROUP BY g.tipo ORDER BY g.tipo ASC', { desde, hasta });
      return filas.map((fila) => ({ tipo: String(fila.tipo), registros: aEntero(fila.registros), monto: aImporte(fila.monto) }));
    });
  }

  return Object.freeze({ contarPedidosPorEstado, contarPagosPorMetodoEstado, contarPedidosPendientes, contarProductos, contarExistenciasBajas, listarPedidosRecientes, listarInventario, exportarInventario, listarMovimientos, exportarMovimientos, agregarVentas, agregarVentasPorProducto, agregarPerdidas, resumirDomicilios, sumarGastos });
}
