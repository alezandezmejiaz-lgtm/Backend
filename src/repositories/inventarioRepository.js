import { esIdentificadorValido } from '../utils/identificador.js';
import { centimosATexto, textoACentimos } from '../utils/centimos.js';

const ERRNO_INTERBLOQUEO = 1213;
const ERRNO_ESPERA = 1205;
const MAXIMO_INT = 2147483647;
const TIPOS = Object.freeze(['entrada', 'salida', 'ajuste', 'venta', 'reversion']);
const FILTROS_ESTADO = Object.freeze({
  agotado: 'i.stock_actual = 0',
  bajo_minimo: 'i.stock_actual > 0 AND i.stock_actual <= i.stock_minimo',
  disponible: 'i.stock_actual > i.stock_minimo'
});
const ESTADO_SQL = "CASE WHEN i.stock_actual = 0 THEN 'agotado' WHEN i.stock_actual <= i.stock_minimo THEN 'bajo_minimo' ELSE 'disponible' END";

export class ErrorInventarioRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación de inventario.');
    this.name = 'ErrorInventarioRepository';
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
    if (error instanceof ErrorInventarioRepository) throw error;
    throw new ErrorInventarioRepository(clasificar(error, base));
  }
}

const exigirTransaccion = (transaction) => {
  if (transaction === null || typeof transaction !== 'object') throw new ErrorInventarioRepository('transaccion_requerida');
};
const exigirIdentificador = (valor) => {
  if (!esIdentificadorValido(valor)) throw new ErrorInventarioRepository('entrada_invalida');
};
const entero = (valor) => {
  const numero = Number(valor);
  if (!Number.isSafeInteger(numero)) throw new TypeError('Entero inconsistente.');
  return numero;
};
const aIso = (valor) => (valor instanceof Date ? (Number.isNaN(valor.getTime()) ? null : valor.toISOString()) : valor === null || valor === undefined ? null : String(valor));
const escaparLike = (texto) => texto.replace(/[\\%_]/g, (caracter) => `\\${caracter}`);
const paginaValida = (pagina, limite) => Number.isSafeInteger(pagina) && pagina >= 1 && Number.isSafeInteger(limite) && limite >= 1 && limite <= 100;

export function crearInventarioRepository({ sequelize, inventarioModel, movimientoModel } = {}) {
  if (typeof sequelize?.query !== 'function' || typeof inventarioModel?.findOne !== 'function' || typeof movimientoModel?.create !== 'function') {
    throw new TypeError('Dependencias de inventario incompletas.');
  }

  const consultar = (sql, bind, transaction, tipo = 'SELECT') => sequelize.query(sql, { bind, type: tipo, transaction, logging: false });

  async function listarExistencias({ estado, q, pagina, limite } = {}) {
    if (!paginaValida(pagina, limite) || (estado !== undefined && !Object.hasOwn(FILTROS_ESTADO, estado)) || (q !== undefined && typeof q !== 'string')) throw new ErrorInventarioRepository('entrada_invalida');
    return ejecutar(async () => {
      const condiciones = [];
      const bind = {};
      if (estado !== undefined) condiciones.push(`(${FILTROS_ESTADO[estado]})`);
      if (q !== undefined) {
        condiciones.push("p.nombre LIKE $q ESCAPE '\\\\'");
        bind.q = `%${escaparLike(q)}%`;
      }
      const donde = condiciones.length === 0 ? '' : ` WHERE ${condiciones.join(' AND ')}`;
      const desde = ' FROM inventarios i JOIN productos p ON p.id_producto = i.id_producto';
      const filas = await consultar(`SELECT i.id_producto, p.nombre, i.stock_actual, i.stock_minimo, ${ESTADO_SQL} AS estado${desde}${donde} ORDER BY i.id_producto ASC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total${desde}${donde}`, bind);
      return {
        total: Number(conteo[0]?.total ?? 0),
        filas: filas.map((fila) => ({ id_producto: String(fila.id_producto), nombre: fila.nombre, stock_actual: entero(fila.stock_actual), stock_minimo: entero(fila.stock_minimo), estado: fila.estado }))
      };
    }, 'consulta_fallida');
  }

  async function leerInventario(idProducto) {
    exigirIdentificador(idProducto);
    return ejecutar(async () => {
      const filas = await consultar('SELECT i.stock_actual, i.stock_minimo FROM inventarios i WHERE i.id_producto = CAST($idProducto AS SIGNED)', { idProducto });
      return filas[0] === undefined ? null : { stock_actual: entero(filas[0].stock_actual), stock_minimo: entero(filas[0].stock_minimo) };
    }, 'consulta_fallida');
  }

  async function listarMovimientos({ idProducto, tipo, pagina, limite } = {}) {
    exigirIdentificador(idProducto);
    if (!paginaValida(pagina, limite) || (tipo !== undefined && !TIPOS.includes(tipo))) throw new ErrorInventarioRepository('entrada_invalida');
    return ejecutar(async () => {
      const bind = { idProducto };
      let donde = ' WHERE m.id_producto = CAST($idProducto AS SIGNED)';
      if (tipo !== undefined) {
        donde += ' AND m.tipo = $tipo';
        bind.tipo = tipo;
      }
      const filas = await consultar(`SELECT m.id_movimiento, m.tipo, m.cantidad_cambio, m.motivo, m.referencia_tipo, m.referencia_id, m.fecha, m.id_usuario FROM movimientos_inventario m${donde} ORDER BY m.fecha DESC, m.id_movimiento DESC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total FROM movimientos_inventario m${donde}`, bind);
      return {
        total: Number(conteo[0]?.total ?? 0),
        filas: filas.map((fila) => ({
          id_movimiento: String(fila.id_movimiento),
          tipo: fila.tipo,
          cantidad_cambio: entero(fila.cantidad_cambio),
          motivo: fila.motivo ?? null,
          referencia_tipo: fila.referencia_tipo ?? null,
          referencia_id: fila.referencia_id === null || fila.referencia_id === undefined ? null : String(fila.referencia_id),
          fecha: aIso(fila.fecha),
          id_usuario: fila.id_usuario === null || fila.id_usuario === undefined ? null : String(fila.id_usuario)
        }))
      };
    }, 'consulta_fallida');
  }

  async function bloquearInventario(idProducto, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idProducto);
    return ejecutar(async () => {
      const filas = await consultar('SELECT i.stock_actual, i.stock_minimo FROM inventarios i WHERE i.id_producto = CAST($idProducto AS SIGNED) FOR UPDATE', { idProducto }, transaction);
      if (filas[0] === undefined) return null;
      const stock_actual = entero(filas[0].stock_actual);
      const stock_minimo = entero(filas[0].stock_minimo);
      if (stock_actual < 0 || stock_minimo < 0) throw new TypeError('Fila inconsistente.');
      return { stock_actual, stock_minimo };
    }, 'consulta_fallida');
  }

  async function actualizarStock({ idProducto, cambio, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idProducto);
    if (!Number.isSafeInteger(cambio) || cambio === 0 || !(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new ErrorInventarioRepository('entrada_invalida');
    return ejecutar(async () => {
      const afectadas = await consultar('UPDATE inventarios SET stock_actual = stock_actual + $cambio, updated_at = $fecha WHERE id_producto = CAST($idProducto AS SIGNED) AND stock_actual + $cambio BETWEEN 0 AND 2147483647', { idProducto, cambio, fecha }, transaction, 'BULKUPDATE');
      return Number(afectadas);
    }, 'escritura_fallida');
  }

  async function actualizarMinimo({ idProducto, minimo, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idProducto);
    if (!Number.isSafeInteger(minimo) || minimo < 0 || minimo > MAXIMO_INT || !(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new ErrorInventarioRepository('entrada_invalida');
    return ejecutar(async () => {
      const afectadas = await consultar('UPDATE inventarios SET stock_minimo = $minimo, updated_at = $fecha WHERE id_producto = CAST($idProducto AS SIGNED)', { idProducto, minimo, fecha }, transaction, 'BULKUPDATE');
      return Number(afectadas);
    }, 'escritura_fallida');
  }

  async function crearMovimiento({ id_producto, id_usuario = null, tipo, cantidad_cambio, motivo = null, referencia_tipo = null, referencia_id = null, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(id_producto);
    if (!TIPOS.includes(tipo) || !Number.isSafeInteger(cantidad_cambio) || cantidad_cambio === 0 || !(fecha instanceof Date) || Number.isNaN(fecha.getTime()) || (motivo !== null && typeof motivo !== 'string')) throw new ErrorInventarioRepository('entrada_invalida');
    return ejecutar(async () => {
      const creado = await movimientoModel.create({ id_producto, id_usuario, tipo, cantidad_cambio, motivo, referencia_tipo, referencia_id, fecha, created_at: fecha, updated_at: fecha }, { fields: ['id_producto', 'id_usuario', 'tipo', 'cantidad_cambio', 'motivo', 'referencia_tipo', 'referencia_id', 'fecha', 'created_at', 'updated_at'], transaction, logging: false });
      const generado = creado?.id_movimiento;
      const id_movimiento = Number.isSafeInteger(generado) ? String(generado) : generado;
      if (!esIdentificadorValido(id_movimiento)) throw new ErrorInventarioRepository('identificador_no_disponible');
      return { id_movimiento };
    }, 'escritura_fallida');
  }

  async function buscarPorClave({ idUsuario, accion, huella } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idUsuario);
    if (typeof accion !== 'string' || typeof huella !== 'string' || !/^[0-9a-f]{64}$/.test(huella)) throw new ErrorInventarioRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar("SELECT a.detalle FROM auditorias a WHERE a.id_usuario = CAST($idUsuario AS SIGNED) AND a.accion = $accion AND JSON_UNQUOTE(JSON_EXTRACT(a.detalle, '$.clave_huella')) = $huella ORDER BY a.id_auditoria DESC LIMIT 1", { idUsuario, accion, huella }, transaction);
      if (filas[0] === undefined) return null;
      const detalle = typeof filas[0].detalle === 'string' ? JSON.parse(filas[0].detalle) : filas[0].detalle;
      if (detalle === null || typeof detalle !== 'object') throw new TypeError('Detalle inconsistente.');
      return detalle;
    }, 'consulta_fallida');
  }

  async function leerNetoPorPedido(idPedido, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idPedido);
    return ejecutar(async () => {
      const filas = await consultar("SELECT m.id_producto, SUM(m.cantidad_cambio) AS neto FROM movimientos_inventario m WHERE m.referencia_tipo = 'pedido' AND m.referencia_id = CAST($idPedido AS SIGNED) AND m.tipo IN ('venta', 'reversion') GROUP BY m.id_producto ORDER BY m.id_producto ASC", { idPedido }, transaction);
      return filas.map((fila) => ({ id_producto: String(fila.id_producto), neto: entero(fila.neto) }));
    }, 'consulta_fallida');
  }

  async function leerCostoProducto(idProducto, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idProducto);
    return ejecutar(async () => {
      const filas = await consultar('SELECT p.costo_adquisicion FROM productos p WHERE p.id_producto = CAST($idProducto AS SIGNED) FOR SHARE', { idProducto }, transaction);
      const bruto = filas[0]?.costo_adquisicion;
      if (bruto === null || bruto === undefined) return null;
      const centimos = textoACentimos(String(bruto));
      if (centimos === null) throw new TypeError('Costo inconsistente.');
      return centimosATexto(centimos);
    }, 'consulta_fallida');
  }

  async function crearPerdidaValorada({ idMovimiento, idProducto, idUsuario, causa, cantidad, costoUnitario, valorPerdida, observacion = null, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idMovimiento);
    exigirIdentificador(idProducto);
    exigirIdentificador(idUsuario);
    if (!['danado', 'roto', 'caducado'].includes(causa) || !Number.isSafeInteger(cantidad) || cantidad < 1 || textoACentimos(costoUnitario) === null || textoACentimos(valorPerdida) === null || (observacion !== null && typeof observacion !== 'string') || !(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new ErrorInventarioRepository('entrada_invalida');
    return ejecutar(async () => {
      const resultado = await consultar('INSERT INTO perdidas_inventario (id_movimiento, id_producto, id_usuario, causa, cantidad, costo_unitario, valor_perdida, observacion, fecha, created_at, updated_at) VALUES (CAST($idMovimiento AS SIGNED), CAST($idProducto AS SIGNED), CAST($idUsuario AS SIGNED), $causa, $cantidad, $costoUnitario, $valorPerdida, $observacion, $fecha, $fecha, $fecha)', { idMovimiento, idProducto, idUsuario, causa, cantidad, costoUnitario, valorPerdida, observacion, fecha }, transaction, 'INSERT');
      const id = String(Array.isArray(resultado) ? resultado[0] : resultado);
      if (!esIdentificadorValido(id)) throw new ErrorInventarioRepository('identificador_no_disponible');
      return { id_perdida: id };
    }, 'escritura_fallida');
  }

  async function listarPerdidas({ inicio, fin, idProducto, pagina, limite } = {}) {
    if (!(inicio instanceof Date) || !(fin instanceof Date) || Number.isNaN(inicio.getTime()) || Number.isNaN(fin.getTime()) || !paginaValida(pagina, limite) || (idProducto !== undefined && !esIdentificadorValido(idProducto))) throw new ErrorInventarioRepository('entrada_invalida');
    return ejecutar(async () => {
      const bind = { inicio, fin };
      let donde = ' WHERE pi.fecha >= $inicio AND pi.fecha < $fin';
      if (idProducto !== undefined) {
        donde += ' AND pi.id_producto = CAST($idProducto AS SIGNED)';
        bind.idProducto = idProducto;
      }
      const desde = ' FROM perdidas_inventario pi JOIN productos p ON p.id_producto = pi.id_producto';
      const filas = await consultar(`SELECT pi.id_perdida, pi.fecha, p.nombre, pi.causa, pi.cantidad, pi.costo_unitario, pi.valor_perdida${desde}${donde} ORDER BY pi.fecha DESC, pi.id_perdida DESC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const resumen = await consultar(`SELECT COUNT(*) AS total, COALESCE(SUM(pi.valor_perdida), 0) AS valor_total${desde}${donde}`, bind);
      const valor = textoACentimos(String(resumen[0]?.valor_total ?? '0'));
      if (valor === null) throw new TypeError('Total inconsistente.');
      return {
        total: Number(resumen[0]?.total ?? 0),
        valorTotal: centimosATexto(valor),
        filas: filas.map((fila) => {
          const costo = textoACentimos(String(fila.costo_unitario));
          const perdida = textoACentimos(String(fila.valor_perdida));
          if (costo === null || perdida === null) throw new TypeError('Importe inconsistente.');
          return { id_perdida: String(fila.id_perdida), fecha: aIso(fila.fecha), producto: String(fila.nombre), causa: fila.causa, cantidad: entero(fila.cantidad), costo_unitario: centimosATexto(costo), valor_perdida: centimosATexto(perdida) };
        })
      };
    }, 'consulta_fallida');
  }

  return Object.freeze({ listarExistencias, leerInventario, listarMovimientos, bloquearInventario, actualizarStock, actualizarMinimo, crearMovimiento, buscarPorClave, leerNetoPorPedido, leerCostoProducto, crearPerdidaValorada, listarPerdidas });
}
