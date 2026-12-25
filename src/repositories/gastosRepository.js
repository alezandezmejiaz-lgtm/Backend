import { esIdentificadorValido } from '../utils/identificador.js';
import { esFechaCalendario } from '../utils/fechaEcuador.js';
import { centimosATexto, textoACentimos } from '../utils/centimos.js';

const ERRNO_INTERBLOQUEO = 1213;
const ERRNO_ESPERA = 1205;
const TIPOS = Object.freeze(['combustible', 'transporte']);

export class ErrorGastosRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación de gastos.');
    this.name = 'ErrorGastosRepository';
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
    if (error instanceof ErrorGastosRepository) throw error;
    throw new ErrorGastosRepository(clasificar(error, base));
  }
}

const exigirTransaccion = (transaction) => {
  if (transaction === null || typeof transaction !== 'object') throw new ErrorGastosRepository('transaccion_requerida');
};
const fechaValida = (fecha) => fecha instanceof Date && !Number.isNaN(fecha.getTime());
const aIso = (valor) => (valor instanceof Date ? (Number.isNaN(valor.getTime()) ? null : valor.toISOString()) : valor === null || valor === undefined ? null : String(valor));
const aImporte = (valor) => {
  const centimos = textoACentimos(String(valor ?? '0'));
  if (centimos === null) throw new TypeError('Importe inconsistente.');
  return centimosATexto(centimos);
};
const entero = (valor) => {
  const numero = Number(valor);
  if (!Number.isSafeInteger(numero)) throw new TypeError('Entero inconsistente.');
  return numero;
};

export function crearGastosRepository({ sequelize } = {}) {
  if (typeof sequelize?.query !== 'function') throw new TypeError('Dependencias de gastos incompletas.');

  const consultar = (sql, bind, transaction, tipo = 'SELECT') => sequelize.query(sql, { bind, type: tipo, transaction, logging: false });

  async function crearGasto({ tipo, periodoInicio, periodoFin, monto, descripcion = null, idUsuario, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    if (!TIPOS.includes(tipo) || !esFechaCalendario(periodoInicio) || !esFechaCalendario(periodoFin) || textoACentimos(monto) === null || (descripcion !== null && typeof descripcion !== 'string') || !esIdentificadorValido(idUsuario) || !fechaValida(fecha)) throw new ErrorGastosRepository('entrada_invalida');
    return ejecutar(async () => {
      const resultado = await consultar('INSERT INTO gastos_operativos (tipo, periodo_inicio, periodo_fin, monto, descripcion, id_usuario, fecha_registro, created_at, updated_at) VALUES ($tipo, $periodoInicio, $periodoFin, $monto, $descripcion, CAST($idUsuario AS SIGNED), $fecha, $fecha, $fecha)', { tipo, periodoInicio, periodoFin, monto, descripcion, idUsuario, fecha }, transaction, 'INSERT');
      const id = String(Array.isArray(resultado) ? resultado[0] : resultado);
      if (!esIdentificadorValido(id)) throw new ErrorGastosRepository('identificador_no_disponible');
      return { id_gasto: id };
    }, 'escritura_fallida');
  }

  async function listarGastos({ periodoInicio, tipo, pagina, limite } = {}) {
    if (!esFechaCalendario(periodoInicio) || (tipo !== undefined && !TIPOS.includes(tipo)) || !Number.isSafeInteger(pagina) || pagina < 1 || !Number.isSafeInteger(limite) || limite < 1 || limite > 50) throw new ErrorGastosRepository('entrada_invalida');
    return ejecutar(async () => {
      const bind = { periodoInicio };
      let donde = ' WHERE g.periodo_inicio = $periodoInicio';
      if (tipo !== undefined) {
        donde += ' AND g.tipo = $tipo';
        bind.tipo = tipo;
      }
      const filas = await consultar(`SELECT g.id_gasto, g.tipo, DATE_FORMAT(g.periodo_inicio, '%Y-%m-%d') AS periodo_inicio, DATE_FORMAT(g.periodo_fin, '%Y-%m-%d') AS periodo_fin, g.monto, g.descripcion, g.fecha_registro FROM gastos_operativos g${donde} ORDER BY g.fecha_registro DESC, g.id_gasto DESC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total FROM gastos_operativos g${donde}`, bind);
      const totales = await consultar('SELECT g.tipo, COUNT(*) AS registros, COALESCE(SUM(g.monto), 0) AS monto_total FROM gastos_operativos g WHERE g.periodo_inicio = $periodoInicio GROUP BY g.tipo ORDER BY g.tipo ASC', { periodoInicio });
      return {
        total: entero(conteo[0]?.total ?? 0),
        totales: totales.map((fila) => ({ tipo: String(fila.tipo), registros: entero(fila.registros), monto_total: aImporte(fila.monto_total) })),
        filas: filas.map((fila) => ({ id_gasto: String(fila.id_gasto), tipo: String(fila.tipo), periodo_inicio: String(fila.periodo_inicio), periodo_fin: String(fila.periodo_fin), monto: aImporte(fila.monto), descripcion: fila.descripcion === null || fila.descripcion === undefined ? null : String(fila.descripcion), fecha_registro: aIso(fila.fecha_registro) }))
      };
    }, 'consulta_fallida');
  }

  return Object.freeze({ crearGasto, listarGastos });
}
