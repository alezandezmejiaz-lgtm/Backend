import { esIdentificadorValido } from '../utils/identificador.js';

export class ErrorNotificacionesRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación de notificaciones.');
    this.name = 'ErrorNotificacionesRepository';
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

async function ejecutar(operacion, base) {
  try {
    return await operacion();
  } catch (error) {
    if (error instanceof ErrorNotificacionesRepository) throw error;
    throw new ErrorNotificacionesRepository(clasificar(error, base));
  }
}

const exigirIdentificador = (valor) => {
  if (!esIdentificadorValido(valor)) throw new ErrorNotificacionesRepository('entrada_invalida');
};
const aBooleano = (valor) => valor === true || Number(valor) === 1;
const aEntero = (valor) => {
  const numero = Number(valor ?? 0);
  if (!Number.isSafeInteger(numero) || numero < 0) throw new TypeError('Entero inconsistente.');
  return numero;
};
const aFecha = (valor) => {
  if (valor instanceof Date && !Number.isNaN(valor.getTime())) return valor.toISOString();
  if (typeof valor === 'string' && valor !== '') return valor;
  throw new TypeError('Fecha inconsistente.');
};
const aNotificacion = (fila) => ({ id_notificacion: String(fila.id_notificacion), titulo: String(fila.titulo), mensaje: String(fila.mensaje), tipo: fila.tipo === null || fila.tipo === undefined ? null : String(fila.tipo), leida: aBooleano(fila.leida), fecha: aFecha(fila.fecha) });

export function crearNotificacionesRepository({ sequelize } = {}) {
  if (typeof sequelize?.query !== 'function') throw new TypeError('Dependencias de notificaciones incompletas.');

  const consultar = (sql, bind, tipo = 'SELECT') => sequelize.query(sql, { bind, type: tipo, logging: false });
  const COLUMNAS = 'n.id_notificacion, n.titulo, n.mensaje, n.tipo, n.leida, n.fecha';

  async function listar({ idUsuario, leida, pagina, limite } = {}) {
    exigirIdentificador(idUsuario);
    if (!Number.isSafeInteger(pagina) || pagina < 1 || !Number.isSafeInteger(limite) || limite < 1 || limite > 50 || (leida !== undefined && typeof leida !== 'boolean')) throw new ErrorNotificacionesRepository('entrada_invalida');
    return ejecutar(async () => {
      const bind = { idUsuario };
      let donde = ' WHERE n.id_usuario = CAST($idUsuario AS SIGNED)';
      if (leida !== undefined) {
        donde += ' AND n.leida = $leida';
        bind.leida = leida ? 1 : 0;
      }
      const filas = await consultar(`SELECT ${COLUMNAS} FROM notificaciones n${donde} ORDER BY n.fecha DESC, n.id_notificacion DESC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total FROM notificaciones n${donde}`, bind);
      const sinLeer = await consultar('SELECT COUNT(*) AS total FROM notificaciones n WHERE n.id_usuario = CAST($idUsuario AS SIGNED) AND n.leida = 0', { idUsuario });
      return { total: aEntero(conteo[0]?.total), noLeidas: aEntero(sinLeer[0]?.total), filas: filas.map(aNotificacion) };
    }, 'consulta_fallida');
  }

  async function leerPropia({ idUsuario, idNotificacion } = {}) {
    exigirIdentificador(idUsuario);
    exigirIdentificador(idNotificacion);
    return ejecutar(async () => {
      const filas = await consultar(`SELECT ${COLUMNAS} FROM notificaciones n WHERE n.id_notificacion = CAST($idNotificacion AS SIGNED) AND n.id_usuario = CAST($idUsuario AS SIGNED)`, { idUsuario, idNotificacion });
      return filas[0] === undefined ? null : aNotificacion(filas[0]);
    }, 'consulta_fallida');
  }

  async function marcarLeida({ idUsuario, idNotificacion, fecha } = {}) {
    exigirIdentificador(idUsuario);
    exigirIdentificador(idNotificacion);
    if (!(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new ErrorNotificacionesRepository('entrada_invalida');
    return ejecutar(async () => Number(await consultar('UPDATE notificaciones SET leida = 1, updated_at = $fecha WHERE id_notificacion = CAST($idNotificacion AS SIGNED) AND id_usuario = CAST($idUsuario AS SIGNED) AND leida = 0', { idUsuario, idNotificacion, fecha }, 'BULKUPDATE')), 'escritura_fallida');
  }

  async function marcarTodas({ idUsuario, fecha } = {}) {
    exigirIdentificador(idUsuario);
    if (!(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new ErrorNotificacionesRepository('entrada_invalida');
    return ejecutar(async () => Number(await consultar('UPDATE notificaciones SET leida = 1, updated_at = $fecha WHERE id_usuario = CAST($idUsuario AS SIGNED) AND leida = 0', { idUsuario, fecha }, 'BULKUPDATE')), 'escritura_fallida');
  }

  async function eliminarPropia({ idUsuario, idNotificacion } = {}) {
    exigirIdentificador(idUsuario);
    exigirIdentificador(idNotificacion);
    return ejecutar(async () => Number(await consultar('DELETE FROM notificaciones WHERE id_notificacion = CAST($idNotificacion AS SIGNED) AND id_usuario = CAST($idUsuario AS SIGNED)', { idUsuario, idNotificacion }, 'BULKDELETE')), 'escritura_fallida');
  }

  return Object.freeze({ listar, leerPropia, marcarLeida, marcarTodas, eliminarPropia });
}
