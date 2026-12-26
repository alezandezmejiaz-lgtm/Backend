import { esIdentificadorValido } from '../utils/identificador.js';

const ERRNO_INTERBLOQUEO = 1213;
const ERRNO_ESPERA = 1205;
const FORMATO_ENTERO = /^[0-9]{1,18}$/;
const FORMATO_ID_RESERVA = /^[0-9a-f]{32}$/;
const MAXIMO_EVENTOS_VENTANA = 100;
const MAXIMO_RESERVAS_BARRIDO = 100;

export class ErrorPresupuestoAsistentesRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación de presupuesto de asistentes.');
    this.name = 'ErrorPresupuestoAsistentesRepository';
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
    if (error instanceof ErrorPresupuestoAsistentesRepository) throw error;
    throw new ErrorPresupuestoAsistentesRepository(clasificar(error, base));
  }
}

const exigirTransaccion = (transaction) => {
  if (transaction === null || typeof transaction !== 'object') throw new ErrorPresupuestoAsistentesRepository('transaccion_requerida');
};
const fechaValida = (fecha) => fecha instanceof Date && !Number.isNaN(fecha.getTime());
const aMicro = (valor) => {
  const texto = valor === null || valor === undefined ? '0' : String(valor);
  if (!FORMATO_ENTERO.test(texto)) throw new TypeError('Monto inconsistente.');
  return BigInt(texto);
};
const aEntero = (valor) => {
  const numero = Number(valor ?? 0);
  if (!Number.isSafeInteger(numero) || numero < 0) throw new TypeError('Entero inconsistente.');
  return numero;
};
const aObjeto = (detalle) => {
  const valor = typeof detalle === 'string' ? JSON.parse(detalle) : detalle;
  if (valor === null || typeof valor !== 'object') throw new TypeError('Detalle inconsistente.');
  return valor;
};

const MICRO_SQL = "CAST(JSON_UNQUOTE(JSON_EXTRACT(a.detalle, '$.micro')) AS UNSIGNED)";
const ID_RESERVA_SQL = (alias) => `JSON_UNQUOTE(JSON_EXTRACT(${alias}.detalle, '$.id_reserva'))`;

export function crearPresupuestoAsistentesRepository({ sequelize } = {}) {
  if (typeof sequelize?.query !== 'function') throw new TypeError('Dependencias de presupuesto de asistentes incompletas.');

  const consultar = (sql, bind, transaction, tipo = 'SELECT') => sequelize.query(sql, { bind, type: tipo, transaction, logging: false });

  async function bloquearConfiguracion(transaction) {
    exigirTransaccion(transaction);
    return ejecutar(async () => {
      const filas = await consultar('SELECT c.id_configuracion FROM configuracion_negocio c ORDER BY c.id_configuracion ASC LIMIT 1 FOR UPDATE', {}, transaction);
      return filas[0] === undefined ? null : String(filas[0].id_configuracion);
    }, 'consulta_fallida');
  }

  async function resumirMes({ inicio, fin } = {}, transaction) {
    if (!fechaValida(inicio) || !fechaValida(fin)) throw new ErrorPresupuestoAsistentesRepository('entrada_invalida');
    return ejecutar(async () => {
      const sql = `SELECT COALESCE(SUM(CASE WHEN a.accion = 'ia_consumo' THEN ${MICRO_SQL} END), 0) AS consumido, COALESCE(SUM(CASE WHEN a.accion = 'ia_reserva' AND NOT EXISTS (SELECT 1 FROM auditorias c WHERE c.entidad = 'ia' AND c.accion IN ('ia_consumo', 'ia_liberacion') AND ${ID_RESERVA_SQL('c')} = ${ID_RESERVA_SQL('a')}) THEN ${MICRO_SQL} END), 0) AS reservado FROM auditorias a WHERE a.entidad = 'ia' AND a.accion IN ('ia_reserva', 'ia_consumo') AND a.fecha >= $inicio AND a.fecha < $fin`;
      const filas = await consultar(sql, { inicio, fin }, transaction);
      return { consumido: aMicro(filas[0]?.consumido), reservado: aMicro(filas[0]?.reservado) };
    }, 'consulta_fallida');
  }

  async function existeAlerta({ inicio, fin } = {}, transaction) {
    if (!fechaValida(inicio) || !fechaValida(fin)) throw new ErrorPresupuestoAsistentesRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar("SELECT COUNT(*) AS total FROM auditorias a WHERE a.entidad = 'ia' AND a.accion = 'ia_alerta_presupuesto' AND a.fecha >= $inicio AND a.fecha < $fin", { inicio, fin }, transaction);
      return aEntero(filas[0]?.total) > 0;
    }, 'consulta_fallida');
  }

  async function leerReserva({ idReserva } = {}, transaction) {
    exigirTransaccion(transaction);
    if (typeof idReserva !== 'string' || !FORMATO_ID_RESERVA.test(idReserva)) throw new ErrorPresupuestoAsistentesRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar(`SELECT a.accion, a.detalle, a.id_usuario FROM auditorias a WHERE a.entidad = 'ia' AND a.accion IN ('ia_reserva', 'ia_consumo', 'ia_liberacion') AND ${ID_RESERVA_SQL('a')} = $idReserva ORDER BY a.id_auditoria ASC LIMIT 5`, { idReserva }, transaction);
      const reserva = filas.find((fila) => fila.accion === 'ia_reserva');
      if (reserva === undefined) return null;
      const detalle = aObjeto(reserva.detalle);
      return { idUsuario: reserva.id_usuario === null || reserva.id_usuario === undefined ? null : String(reserva.id_usuario), micro: aMicro(detalle.micro), modalidad: String(detalle.modalidad), asistente: String(detalle.asistente), ttlMs: detalle.ttl_ms === undefined || detalle.ttl_ms === null ? null : Number(detalle.ttl_ms), cerrada: filas.some((fila) => fila.accion === 'ia_consumo' || fila.accion === 'ia_liberacion') };
    }, 'consulta_fallida');
  }

  async function listarReservasVencibles({ hasta, limite } = {}, transaction) {
    exigirTransaccion(transaction);
    if (!fechaValida(hasta) || !Number.isSafeInteger(limite) || limite < 1 || limite > MAXIMO_RESERVAS_BARRIDO) throw new ErrorPresupuestoAsistentesRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar(`SELECT a.id_usuario, a.fecha, a.detalle FROM auditorias a WHERE a.entidad = 'ia' AND a.accion = 'ia_reserva' AND a.fecha <= $hasta AND NOT EXISTS (SELECT 1 FROM auditorias c WHERE c.entidad = 'ia' AND c.accion IN ('ia_consumo', 'ia_liberacion') AND ${ID_RESERVA_SQL('c')} = ${ID_RESERVA_SQL('a')}) ORDER BY a.fecha ASC, a.id_auditoria ASC LIMIT ${limite}`, { hasta }, transaction);
      const reservas = [];
      for (const fila of filas) {
        try {
          const detalle = aObjeto(fila.detalle);
          const fecha = fila.fecha instanceof Date ? fila.fecha : new Date(fila.fecha);
          const ttl = detalle.ttl_ms === undefined || detalle.ttl_ms === null ? null : Number(detalle.ttl_ms);
          if (typeof detalle.id_reserva !== 'string' || !FORMATO_ID_RESERVA.test(detalle.id_reserva) || !fechaValida(fecha) || (ttl !== null && (!Number.isSafeInteger(ttl) || ttl < 1))) continue;
          reservas.push({ idReserva: detalle.id_reserva, idUsuario: fila.id_usuario === null || fila.id_usuario === undefined ? null : String(fila.id_usuario), fecha, micro: aMicro(detalle.micro), modalidad: String(detalle.modalidad), asistente: String(detalle.asistente), ttlMs: ttl });
        } catch {
          continue;
        }
      }
      return reservas;
    }, 'consulta_fallida');
  }

  async function contarConsultasPorAsistente({ inicio, fin } = {}) {
    if (!fechaValida(inicio) || !fechaValida(fin)) throw new ErrorPresupuestoAsistentesRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar("SELECT JSON_UNQUOTE(JSON_EXTRACT(a.detalle, '$.asistente')) AS asistente, COUNT(*) AS consultas FROM auditorias a WHERE a.entidad = 'ia' AND a.accion = 'consulta_asistente' AND a.fecha >= $inicio AND a.fecha < $fin GROUP BY asistente ORDER BY asistente ASC LIMIT 10", { inicio, fin });
      return filas.map((fila) => ({ asistente: String(fila.asistente), consultas: aEntero(fila.consultas) }));
    }, 'consulta_fallida');
  }

  async function listarConsultasUsuario({ idUsuario, desde, maximo } = {}) {
    if (!esIdentificadorValido(idUsuario) || !fechaValida(desde) || !Number.isSafeInteger(maximo) || maximo < 1 || maximo > MAXIMO_EVENTOS_VENTANA) throw new ErrorPresupuestoAsistentesRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar(`SELECT a.fecha FROM auditorias a WHERE a.entidad = 'ia' AND a.accion = 'consulta_asistente' AND a.id_usuario = CAST($idUsuario AS SIGNED) AND a.fecha > $desde ORDER BY a.fecha DESC LIMIT ${maximo}`, { idUsuario, desde });
      return filas.map((fila) => {
        const fecha = fila.fecha instanceof Date ? fila.fecha : new Date(fila.fecha);
        if (!fechaValida(fecha)) throw new TypeError('Fecha inconsistente.');
        return fecha;
      });
    }, 'consulta_fallida');
  }

  return Object.freeze({ bloquearConfiguracion, resumirMes, existeAlerta, leerReserva, listarReservasVencibles, contarConsultasPorAsistente, listarConsultasUsuario });
}
