import { randomBytes } from 'node:crypto';
import { ErrorAdministracion } from './administracionService.js';
import { esIdentificadorValido } from '../utils/identificador.js';
import { leerMes, mesActualEcuador } from '../utils/mesCalendario.js';

export const PRESUPUESTO_ALERTA_MICRO = 4000000n;
export const PRESUPUESTO_BLOQUEO_MICRO = 5000000n;
export const LIMITE_CONSULTAS_POR_HORA = 20;
export const VENTANA_LIMITE_MS = 3600000;
export const MODALIDADES_PRESUPUESTO = Object.freeze(['texto', 'transcripcion']);
export const PERMISO_CONSUMO_ASISTENTES = 'asistentes.consumo.consultar';

const ASISTENTES_REGISTRADOS = Object.freeze(['aac-001', 'aac-002', 'aac-003']);
const MAXIMO_INTENTOS = 3;
const ESPERA_REINTENTO_MS = 25;
const FORMATO_ID_RESERVA = /^[0-9a-f]{32}$/;
const OPERACIONES = ['bloquearConfiguracion', 'resumirMes', 'existeAlerta', 'leerReserva', 'contarConsultasPorAsistente'];

const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');
const noConfigurado = () => new ErrorAdministracion(503, 'asistente_no_configurado');

export const microATexto = (micro) => `${micro / 1000000n}.${String(micro % 1000000n).padStart(6, '0')}`;
const generarIdReserva = () => randomBytes(16).toString('hex');

export function crearPresupuestoAsistentesService({ repositorio, enTransaccion, crearAuditoria, estimarCosto, ahora = () => new Date(), generarId = generarIdReserva, esperar = (ms) => new Promise((resolver) => { setTimeout(resolver, ms); }) } = {}) {
  const completo = OPERACIONES.every((nombre) => typeof repositorio?.[nombre] === 'function')
    && [enTransaccion, crearAuditoria, ahora, generarId, esperar].every((operacion) => typeof operacion === 'function')
    && (estimarCosto === undefined || typeof estimarCosto === 'function');
  if (!completo) throw new TypeError('Dependencias de presupuesto de asistentes incompletas.');

  const reintentable = (error) => ['interbloqueo', 'espera_bloqueo'].includes(error?.codigo) || [error?.original?.errno, error?.parent?.errno, error?.errno].some((errno) => errno === 1213 || errno === 1205);

  function instante() {
    let valor;
    try {
      valor = ahora();
    } catch {
      throw noDisponible();
    }
    if (!(valor instanceof Date) || Number.isNaN(valor.getTime())) throw noDisponible();
    return valor;
  }

  async function transaccionar(trabajo) {
    for (let intento = 1; ; intento += 1) {
      try {
        return await enTransaccion(trabajo);
      } catch (error) {
        if (error instanceof ErrorAdministracion) throw error;
        if (!reintentable(error)) throw noDisponible();
        if (intento >= MAXIMO_INTENTOS) throw new ErrorAdministracion(503, 'conflicto_concurrencia');
        await esperar(ESPERA_REINTENTO_MS * intento);
      }
    }
  }

  async function leer(trabajo) {
    try {
      return await trabajo();
    } catch (error) {
      if (error instanceof ErrorAdministracion) throw error;
      throw noDisponible();
    }
  }

  function calcularCosto(modalidad, tamano) {
    let valor;
    try {
      valor = estimarCosto(modalidad, tamano);
    } catch {
      throw noDisponible();
    }
    const micro = typeof valor === 'bigint' ? valor : Number.isSafeInteger(valor) ? BigInt(valor) : null;
    if (micro === null || micro < 0n) throw noDisponible();
    return micro;
  }

  const mesDe = (fecha) => leerMes(mesActualEcuador(fecha));

  async function reservar({ idUsuario, asistente, modalidad, estimado } = {}) {
    if (estimarCosto === undefined) throw noConfigurado();
    if (!esIdentificadorValido(idUsuario) || !ASISTENTES_REGISTRADOS.includes(asistente) || !MODALIDADES_PRESUPUESTO.includes(modalidad) || !Number.isSafeInteger(estimado) || estimado < 1) throw noDisponible();
    const costo = calcularCosto(modalidad, estimado);
    const fecha = instante();
    const mes = mesDe(fecha);
    return transaccionar(async (t) => {
      if ((await repositorio.bloquearConfiguracion(t)) === null) throw noDisponible();
      const { consumido, reservado } = await repositorio.resumirMes({ inicio: mes.inicio, fin: mes.fin }, t);
      const despues = consumido + reservado + costo;
      if (despues > PRESUPUESTO_BLOQUEO_MICRO) return { reservado: false };
      const id = generarId();
      await crearAuditoria({ id_usuario: idUsuario, accion: 'ia_reserva', entidad: 'ia', id_registro: null, fecha, detalle: { id_reserva: id, modalidad, asistente, micro: Number(costo) }, created_at: fecha, updated_at: fecha }, t);
      if (despues >= PRESUPUESTO_ALERTA_MICRO && !(await repositorio.existeAlerta({ inicio: mes.inicio, fin: mes.fin }, t))) {
        await crearAuditoria({ id_usuario: null, accion: 'ia_alerta_presupuesto', entidad: 'ia', id_registro: null, fecha, detalle: { mes: mes.mes, umbral_micro: Number(PRESUPUESTO_ALERTA_MICRO), total_micro: Number(despues) }, created_at: fecha, updated_at: fecha }, t);
      }
      return { reservado: true, id };
    });
  }

  async function cerrar(id, accion, calcular) {
    if (typeof id !== 'string' || !FORMATO_ID_RESERVA.test(id)) throw noDisponible();
    const fecha = instante();
    return transaccionar(async (t) => {
      if ((await repositorio.bloquearConfiguracion(t)) === null) throw noDisponible();
      const reserva = await repositorio.leerReserva({ idReserva: id }, t);
      if (reserva === null) throw noDisponible();
      if (reserva.cerrada) return { aplicada: false };
      const detalle = calcular(reserva);
      await crearAuditoria({ id_usuario: reserva.idUsuario, accion, entidad: 'ia', id_registro: null, fecha, detalle: { id_reserva: id, modalidad: reserva.modalidad, asistente: reserva.asistente, ...detalle }, created_at: fecha, updated_at: fecha }, t);
      return { aplicada: true };
    });
  }

  async function conciliar({ id, real } = {}) {
    return cerrar(id, 'ia_consumo', (reserva) => {
      const consumo = estimarCosto !== undefined && Number.isSafeInteger(real) && real >= 0 ? calcularCosto(reserva.modalidad, real) : reserva.micro;
      return { micro: Number(consumo), reservado_micro: Number(reserva.micro), liberado_micro: Number(reserva.micro > consumo ? reserva.micro - consumo : 0n) };
    });
  }

  async function liberar({ id } = {}) {
    return cerrar(id, 'ia_liberacion', (reserva) => ({ liberado_micro: Number(reserva.micro) }));
  }

  async function consultarConsumo() {
    const fecha = instante();
    const mes = mesDe(fecha);
    const rango = { inicio: mes.inicio, fin: mes.fin };
    const { consumido, reservado } = await leer(() => repositorio.resumirMes(rango));
    const filas = await leer(() => repositorio.contarConsultasPorAsistente(rango));
    const total = consumido + reservado;
    return {
      mes: mes.mes,
      consumido_usd: microATexto(consumido),
      reservado_usd: microATexto(reservado),
      limite_alerta_usd: '4.00',
      limite_bloqueo_usd: '5.00',
      estado: total >= PRESUPUESTO_BLOQUEO_MICRO ? 'bloqueado' : total >= PRESUPUESTO_ALERTA_MICRO ? 'alerta' : 'normal',
      consultas_por_asistente: ASISTENTES_REGISTRADOS.map((asistente) => ({ asistente, consultas: filas.find((fila) => fila.asistente === asistente)?.consultas ?? 0 }))
    };
  }

  return Object.freeze({ reservar, conciliar, liberar, consultarConsumo });
}

export function crearLimitePorUsuario({ repositorio, ahora = () => new Date(), maximo = LIMITE_CONSULTAS_POR_HORA, ventanaMs = VENTANA_LIMITE_MS } = {}) {
  if (typeof repositorio?.listarConsultasUsuario !== 'function' || typeof ahora !== 'function' || !Number.isSafeInteger(maximo) || maximo < 1 || maximo > 100 || !Number.isSafeInteger(ventanaMs) || ventanaMs < 1) throw new TypeError('Dependencias del límite de asistentes incompletas.');
  return async function limitar({ idUsuario } = {}) {
    const ahoraFecha = ahora();
    if (!(ahoraFecha instanceof Date) || Number.isNaN(ahoraFecha.getTime())) throw noDisponible();
    const desde = new Date(ahoraFecha.getTime() - ventanaMs);
    const fechas = await repositorio.listarConsultasUsuario({ idUsuario, desde, maximo });
    if (fechas.length < maximo) return { permitido: true };
    const liberacion = fechas[maximo - 1].getTime() + ventanaMs;
    return { permitido: false, reintentarEn: Math.max(1, Math.ceil((liberacion - ahoraFecha.getTime()) / 1000)) };
  };
}

export function crearConsumoAsistentesService({ presupuesto, autorizarPermisos } = {}) {
  if (typeof presupuesto?.consultarConsumo !== 'function' || typeof autorizarPermisos !== 'function') throw new TypeError('Dependencias de consumo de asistentes incompletas.');
  async function consultar(actor) {
    if (!esIdentificadorValido(actor?.id_usuario)) throw new ErrorAdministracion(401, 'sesion_no_valida');
    await autorizarPermisos(actor, [PERMISO_CONSUMO_ASISTENTES]);
    return presupuesto.consultarConsumo();
  }
  return Object.freeze({ consultar });
}
