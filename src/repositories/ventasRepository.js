import { esIdentificadorValido } from '../utils/identificador.js';
import { centimosATexto, textoACentimos } from '../utils/centimos.js';

const ERRNO_INTERBLOQUEO = 1213;
const ERRNO_ESPERA = 1205;
const ERRNO_DUPLICADO = 1062;
const ORIGENES = Object.freeze(['pedido', 'presencial']);
const ESTADOS = Object.freeze(['registrada', 'anulada']);
const MAXIMO_LINEAS = 30;

export class ErrorVentasRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación de ventas.');
    this.name = 'ErrorVentasRepository';
    this.codigo = codigo;
  }
}

function clasificar(error, base, admiteDuplicado) {
  const errno = error?.original?.errno ?? error?.parent?.errno ?? error?.errno;
  const codigo = error?.original?.code ?? error?.parent?.code ?? error?.code;
  if (errno === ERRNO_INTERBLOQUEO || codigo === 'ER_LOCK_DEADLOCK') return 'interbloqueo';
  if (errno === ERRNO_ESPERA || codigo === 'ER_LOCK_WAIT_TIMEOUT') return 'espera_bloqueo';
  if (admiteDuplicado && (errno === ERRNO_DUPLICADO || codigo === 'ER_DUP_ENTRY')) return 'duplicado';
  return base;
}

async function ejecutar(operacion, base, admiteDuplicado = false) {
  try {
    return await operacion();
  } catch (error) {
    if (error instanceof ErrorVentasRepository) throw error;
    throw new ErrorVentasRepository(clasificar(error, base, admiteDuplicado));
  }
}

const exigirTransaccion = (transaction) => {
  if (transaction === null || typeof transaction !== 'object') throw new ErrorVentasRepository('transaccion_requerida');
};
const exigirIdentificador = (valor) => {
  if (!esIdentificadorValido(valor)) throw new ErrorVentasRepository('entrada_invalida');
};
const fechaValida = (fecha) => fecha instanceof Date && !Number.isNaN(fecha.getTime());
const aIso = (valor) => (valor instanceof Date ? (Number.isNaN(valor.getTime()) ? null : valor.toISOString()) : valor === null || valor === undefined ? null : String(valor));
const aImporte = (valor) => {
  const centimos = textoACentimos(String(valor));
  if (centimos === null) throw new TypeError('Importe inconsistente.');
  return centimosATexto(centimos);
};
const aImporteONulo = (valor) => (valor === null || valor === undefined ? null : aImporte(valor));
const entero = (valor) => {
  const numero = Number(valor);
  if (!Number.isSafeInteger(numero)) throw new TypeError('Entero inconsistente.');
  return numero;
};
const importeOpcionalValido = (valor) => valor === null || textoACentimos(valor) !== null;

export function crearVentasRepository({ sequelize } = {}) {
  if (typeof sequelize?.query !== 'function') throw new TypeError('Dependencias de ventas incompletas.');

  const consultar = (sql, bind, transaction, tipo = 'SELECT') => sequelize.query(sql, { bind, type: tipo, transaction, logging: false });

  async function leerConfiguracionNegocio(transaction) {
    return ejecutar(async () => {
      const filas = await consultar('SELECT horarios_json, modalidades_json, metodos_pago_json FROM configuracion_negocio ORDER BY id_configuracion ASC LIMIT 1', {}, transaction);
      if (filas[0] === undefined) return null;
      return { horarios_json: filas[0].horarios_json, modalidades_json: filas[0].modalidades_json, metodos_pago_json: filas[0].metodos_pago_json };
    }, 'consulta_fallida');
  }

  async function leerProductoParaVenta(idProducto, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idProducto);
    return ejecutar(async () => {
      const filas = await consultar('SELECT p.precio, p.costo_adquisicion FROM productos p JOIN categorias c ON c.id_categoria = p.id_categoria WHERE p.id_producto = CAST($idProducto AS SIGNED) AND p.activo = TRUE AND c.activo = TRUE FOR SHARE', { idProducto }, transaction);
      if (filas[0] === undefined) return null;
      return { precio: aImporte(filas[0].precio), costo_adquisicion: aImporteONulo(filas[0].costo_adquisicion) };
    }, 'consulta_fallida');
  }

  async function existeVentaDePedido(idPedido, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idPedido);
    return ejecutar(async () => {
      const filas = await consultar('SELECT v.id_venta FROM ventas v WHERE v.id_pedido = CAST($idPedido AS SIGNED) FOR UPDATE', { idPedido }, transaction);
      return filas[0] === undefined ? null : String(filas[0].id_venta);
    }, 'consulta_fallida');
  }

  async function leerLineasPedido(idPedido, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idPedido);
    return ejecutar(async () => {
      const filas = await consultar('SELECT pd.id_producto, pd.cantidad, pd.precio_unitario, pd.subtotal, pd.costo_unitario, pd.iva_tarifa, pd.iva_monto FROM pedido_detalles pd WHERE pd.id_pedido = CAST($idPedido AS SIGNED) ORDER BY pd.id_detalle_pedido ASC', { idPedido }, transaction);
      return filas.map((fila) => ({ id_producto: String(fila.id_producto), cantidad: entero(fila.cantidad), precio_unitario: aImporte(fila.precio_unitario), subtotal: aImporte(fila.subtotal), costo_unitario: aImporteONulo(fila.costo_unitario), iva_tarifa: aImporteONulo(fila.iva_tarifa), iva_monto: aImporteONulo(fila.iva_monto) }));
    }, 'consulta_fallida');
  }

  async function crearVenta({ idPedido = null, idUsuarioRegistro, numeroVenta, fecha, total } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idUsuarioRegistro);
    if ((idPedido !== null && !esIdentificadorValido(idPedido)) || typeof numeroVenta !== 'string' || numeroVenta.length < 1 || numeroVenta.length > 40 || !fechaValida(fecha) || textoACentimos(total) === null) throw new ErrorVentasRepository('entrada_invalida');
    return ejecutar(async () => {
      const resultado = await consultar("INSERT INTO ventas (id_pedido, id_usuario_registro, numero_venta, fecha, total, estado, created_at, updated_at) VALUES (CAST($idPedido AS SIGNED), CAST($idUsuarioRegistro AS SIGNED), $numeroVenta, $fecha, $total, 'registrada', $fecha, $fecha)", { idPedido, idUsuarioRegistro, numeroVenta, fecha, total }, transaction, 'INSERT');
      const id = String(Array.isArray(resultado) ? resultado[0] : resultado);
      if (!esIdentificadorValido(id)) throw new ErrorVentasRepository('identificador_no_disponible');
      return { id_venta: id };
    }, 'escritura_fallida', true);
  }

  async function crearDetalles({ idVenta, lineas, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idVenta);
    if (!Array.isArray(lineas) || lineas.length < 1 || lineas.length > MAXIMO_LINEAS || !fechaValida(fecha)) throw new ErrorVentasRepository('entrada_invalida');
    for (const linea of lineas) {
      if (!esIdentificadorValido(linea?.id_producto) || !Number.isSafeInteger(linea.cantidad) || linea.cantidad < 1 || textoACentimos(linea.precio_unitario) === null || textoACentimos(linea.subtotal) === null || !importeOpcionalValido(linea.costo_unitario ?? null) || !importeOpcionalValido(linea.iva_tarifa ?? null) || !importeOpcionalValido(linea.iva_monto ?? null) || ((linea.iva_tarifa ?? null) === null) !== ((linea.iva_monto ?? null) === null)) throw new ErrorVentasRepository('entrada_invalida');
    }
    return ejecutar(async () => {
      const bind = { idVenta, fecha };
      const filas = lineas.map((linea, i) => {
        Object.assign(bind, { [`p${i}`]: linea.id_producto, [`c${i}`]: linea.cantidad, [`u${i}`]: linea.precio_unitario, [`s${i}`]: linea.subtotal, [`k${i}`]: linea.costo_unitario ?? null, [`t${i}`]: linea.iva_tarifa ?? null, [`m${i}`]: linea.iva_monto ?? null });
        return `(CAST($idVenta AS SIGNED), CAST($p${i} AS SIGNED), $c${i}, $u${i}, $s${i}, $k${i}, $t${i}, $m${i}, $fecha, $fecha)`;
      });
      await consultar(`INSERT INTO venta_detalles (id_venta, id_producto, cantidad, precio_unitario, subtotal, costo_unitario, iva_tarifa, iva_monto, created_at, updated_at) VALUES ${filas.join(', ')}`, bind, transaction, 'INSERT');
      return lineas.length;
    }, 'escritura_fallida');
  }

  async function crearPago({ idVenta, monto, fecha, idVerificador } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idVenta);
    exigirIdentificador(idVerificador);
    if (textoACentimos(monto) === null || !fechaValida(fecha)) throw new ErrorVentasRepository('entrada_invalida');
    return ejecutar(async () => {
      const resultado = await consultar("INSERT INTO pagos (id_pedido, id_venta, metodo, monto, estado, fecha_pago, id_verificador, created_at, updated_at) VALUES (NULL, CAST($idVenta AS SIGNED), 'efectivo', $monto, 'confirmado', $fecha, CAST($idVerificador AS SIGNED), $fecha, $fecha)", { idVenta, monto, fecha, idVerificador }, transaction, 'INSERT');
      const id = String(Array.isArray(resultado) ? resultado[0] : resultado);
      if (!esIdentificadorValido(id)) throw new ErrorVentasRepository('identificador_no_disponible');
      return { id_pago: id };
    }, 'escritura_fallida');
  }

  async function leerVenta({ idVenta, conCosto = false } = {}, transaction) {
    exigirIdentificador(idVenta);
    return ejecutar(async () => {
      const cabecera = await consultar("SELECT v.id_venta, v.numero_venta, v.fecha, v.total, v.estado, CASE WHEN v.id_pedido IS NULL THEN 'presencial' ELSE 'pedido' END AS origen FROM ventas v WHERE v.id_venta = CAST($idVenta AS SIGNED)", { idVenta }, transaction);
      if (cabecera[0] === undefined) return null;
      const columnaCosto = conCosto === true ? ', vd.costo_unitario' : '';
      const lineas = await consultar(`SELECT vd.id_producto, vd.cantidad, vd.precio_unitario, vd.subtotal, vd.iva_monto${columnaCosto} FROM venta_detalles vd WHERE vd.id_venta = CAST($idVenta AS SIGNED) ORDER BY vd.id_detalle_venta ASC`, { idVenta }, transaction);
      const fila = cabecera[0];
      return {
        id_venta: String(fila.id_venta),
        numero_venta: String(fila.numero_venta),
        fecha: aIso(fila.fecha),
        origen: String(fila.origen),
        estado: String(fila.estado),
        total: aImporte(fila.total),
        lineas: lineas.map((l) => ({ id_producto: String(l.id_producto), cantidad: entero(l.cantidad), precio_unitario: aImporte(l.precio_unitario), subtotal: aImporte(l.subtotal), iva_monto: aImporteONulo(l.iva_monto), ...(conCosto === true ? { costo_unitario: aImporteONulo(l.costo_unitario) } : {}) }))
      };
    }, 'consulta_fallida');
  }

  async function listarVentas({ inicio, fin, origen, estado, pagina, limite } = {}) {
    if (!fechaValida(inicio) || !fechaValida(fin) || !Number.isSafeInteger(pagina) || pagina < 1 || !Number.isSafeInteger(limite) || limite < 1 || limite > 50 || (origen !== undefined && !ORIGENES.includes(origen)) || (estado !== undefined && !ESTADOS.includes(estado))) throw new ErrorVentasRepository('entrada_invalida');
    return ejecutar(async () => {
      const bind = { inicio, fin };
      let donde = ' WHERE v.fecha >= $inicio AND v.fecha < $fin';
      if (origen !== undefined) donde += origen === 'pedido' ? ' AND v.id_pedido IS NOT NULL' : ' AND v.id_pedido IS NULL';
      if (estado !== undefined) {
        donde += ' AND v.estado = $estado';
        bind.estado = estado;
      }
      const filas = await consultar(`SELECT v.id_venta, v.numero_venta, v.fecha, v.estado, v.total, CASE WHEN v.id_pedido IS NULL THEN 'presencial' ELSE 'pedido' END AS origen FROM ventas v${donde} ORDER BY v.fecha DESC, v.id_venta DESC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const resumen = await consultar(`SELECT COUNT(*) AS total, COALESCE(SUM(v.total), 0) AS valor_total FROM ventas v${donde}`, bind);
      return {
        total: entero(resumen[0]?.total ?? 0),
        valorTotal: aImporte(resumen[0]?.valor_total ?? '0'),
        filas: filas.map((fila) => ({ id_venta: String(fila.id_venta), numero_venta: String(fila.numero_venta), fecha: aIso(fila.fecha), origen: String(fila.origen), estado: String(fila.estado), total: aImporte(fila.total) }))
      };
    }, 'consulta_fallida');
  }

  async function bloquearVenta(idVenta, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idVenta);
    return ejecutar(async () => {
      const filas = await consultar('SELECT v.id_venta, v.id_pedido, v.numero_venta, v.estado, v.total FROM ventas v WHERE v.id_venta = CAST($idVenta AS SIGNED) FOR UPDATE', { idVenta }, transaction);
      if (filas[0] === undefined) return null;
      if (!ESTADOS.includes(filas[0].estado)) throw new TypeError('Estado inconsistente.');
      return { id_venta: String(filas[0].id_venta), id_pedido: filas[0].id_pedido === null || filas[0].id_pedido === undefined ? null : String(filas[0].id_pedido), numero_venta: String(filas[0].numero_venta), estado: filas[0].estado, total: aImporte(filas[0].total) };
    }, 'consulta_fallida');
  }

  async function leerLineasVenta(idVenta, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idVenta);
    return ejecutar(async () => {
      const filas = await consultar('SELECT vd.id_producto, vd.cantidad FROM venta_detalles vd WHERE vd.id_venta = CAST($idVenta AS SIGNED) ORDER BY vd.id_producto ASC', { idVenta }, transaction);
      return filas.map((fila) => ({ id_producto: String(fila.id_producto), cantidad: entero(fila.cantidad) }));
    }, 'consulta_fallida');
  }

  async function anularVenta({ idVenta, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idVenta);
    if (!fechaValida(fecha)) throw new ErrorVentasRepository('entrada_invalida');
    return ejecutar(async () => {
      const afectadas = await consultar("UPDATE ventas SET estado = 'anulada', updated_at = $fecha WHERE id_venta = CAST($idVenta AS SIGNED) AND estado = 'registrada'", { idVenta, fecha }, transaction, 'BULKUPDATE');
      return Number(afectadas);
    }, 'escritura_fallida');
  }

  return Object.freeze({ leerConfiguracionNegocio, leerProductoParaVenta, existeVentaDePedido, leerLineasPedido, crearVenta, crearDetalles, crearPago, leerVenta, listarVentas, bloquearVenta, leerLineasVenta, anularVenta });
}
