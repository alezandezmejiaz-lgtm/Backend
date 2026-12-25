import { esIdentificadorValido } from '../utils/identificador.js';
import { esFechaCalendario } from '../utils/fechaEcuador.js';
import { centimosATexto, textoACentimos } from '../utils/centimos.js';

const ERRNO_INTERBLOQUEO = 1213;
const ERRNO_ESPERA = 1205;
const ERRNO_DUPLICADO = 1062;
const MAXIMO_TARIFAS = 500;

export class ErrorIvaCostosRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación de IVA y costos.');
    this.name = 'ErrorIvaCostosRepository';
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
    if (error instanceof ErrorIvaCostosRepository) throw error;
    throw new ErrorIvaCostosRepository(clasificar(error, base, admiteDuplicado));
  }
}

const exigirTransaccion = (transaction) => {
  if (transaction === null || typeof transaction !== 'object') throw new ErrorIvaCostosRepository('transaccion_requerida');
};
const aTexto = (valor) => (valor === null || valor === undefined ? null : String(valor));
const aImporte = (valor) => {
  const centimos = textoACentimos(String(valor));
  if (centimos === null) throw new TypeError('Importe inconsistente.');
  return centimosATexto(centimos);
};
const aTarifa = (fila) => ({ id_tarifa_iva: String(fila.id_tarifa_iva), tarifa: aImporte(fila.tarifa), vigente_desde: String(fila.vigente_desde), descripcion: aTexto(fila.descripcion) });

export function crearIvaCostosRepository({ sequelize } = {}) {
  if (typeof sequelize?.query !== 'function') throw new TypeError('Dependencias de IVA y costos incompletas.');

  const consultar = (sql, bind, transaction, tipo = 'SELECT') => sequelize.query(sql, { bind, type: tipo, transaction, logging: false });
  const COLUMNAS_TARIFA = "id_tarifa_iva, tarifa, DATE_FORMAT(vigente_desde, '%Y-%m-%d') AS vigente_desde, descripcion";

  async function listarTarifas() {
    return ejecutar(async () => {
      const filas = await consultar(`SELECT ${COLUMNAS_TARIFA} FROM tarifas_iva ORDER BY vigente_desde DESC LIMIT ${MAXIMO_TARIFAS}`, {});
      return filas.map(aTarifa);
    }, 'consulta_fallida');
  }

  async function leerTarifaVigente(dia, transaction) {
    if (!esFechaCalendario(dia)) throw new ErrorIvaCostosRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar(`SELECT ${COLUMNAS_TARIFA} FROM tarifas_iva WHERE vigente_desde <= $dia ORDER BY vigente_desde DESC LIMIT 1`, { dia }, transaction);
      return filas[0] === undefined ? null : aTarifa(filas[0]);
    }, 'consulta_fallida');
  }

  async function crearTarifa({ tarifa, vigenteDesde, descripcion, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    if (textoACentimos(tarifa) === null || !esFechaCalendario(vigenteDesde) || !(fecha instanceof Date) || Number.isNaN(fecha.getTime()) || (descripcion !== null && typeof descripcion !== 'string')) throw new ErrorIvaCostosRepository('entrada_invalida');
    return ejecutar(async () => {
      const resultado = await consultar('INSERT INTO tarifas_iva (tarifa, vigente_desde, descripcion, created_at, updated_at) VALUES ($tarifa, $vigenteDesde, $descripcion, $fecha, $fecha)', { tarifa, vigenteDesde, descripcion, fecha }, transaction, 'INSERT');
      const id = String(Array.isArray(resultado) ? resultado[0] : resultado);
      if (!esIdentificadorValido(id)) throw new ErrorIvaCostosRepository('fila_inconsistente');
      return id;
    }, 'escritura_fallida', true);
  }

  async function bloquearProducto(idProducto, transaction) {
    exigirTransaccion(transaction);
    if (!esIdentificadorValido(idProducto)) throw new ErrorIvaCostosRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar('SELECT id_producto, costo_adquisicion, procedencia FROM productos WHERE id_producto = CAST($idProducto AS SIGNED) FOR UPDATE', { idProducto }, transaction);
      const fila = filas[0];
      return fila === undefined ? null : { id_producto: String(fila.id_producto), costo_adquisicion: fila.costo_adquisicion === null || fila.costo_adquisicion === undefined ? null : aImporte(fila.costo_adquisicion), procedencia: aTexto(fila.procedencia) };
    }, 'consulta_fallida');
  }

  async function actualizarCostoProducto({ idProducto, costo, procedencia, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    if (!esIdentificadorValido(idProducto) || textoACentimos(costo) === null || (procedencia !== null && typeof procedencia !== 'string') || !(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new ErrorIvaCostosRepository('entrada_invalida');
    return ejecutar(async () => Number(await consultar('UPDATE productos SET costo_adquisicion = $costo, procedencia = $procedencia, updated_at = $fecha WHERE id_producto = CAST($idProducto AS SIGNED)', { costo, procedencia, fecha, idProducto }, transaction, 'BULKUPDATE')), 'escritura_fallida');
  }

  return Object.freeze({ listarTarifas, leerTarifaVigente, crearTarifa, bloquearProducto, actualizarCostoProducto });
}
