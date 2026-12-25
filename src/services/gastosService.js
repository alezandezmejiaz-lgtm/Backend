import { ErrorAdministracion } from './administracionService.js';
import { centimosATexto, textoACentimos } from '../utils/centimos.js';
import { esIdentificadorValido } from '../utils/identificador.js';
import { leerMes, mesActualEcuador } from '../utils/mesCalendario.js';

export const PERMISOS_GASTOS = Object.freeze({ consultar: 'gastos.consultar', gestionar: 'gastos.gestionar' });
export const TIPOS_GASTO = Object.freeze(['combustible', 'transporte']);

const MAXIMO_DESCRIPCION = 255;
const MAXIMO_INTENTOS = 3;
const ESPERA_REINTENTO_MS = 25;
const FORMATO_PAGINA = /^[1-9][0-9]{0,8}$/;
const FORMATO_LIMITE = /^[0-9]{1,3}$/;
const CONTROL = /\p{Cc}/u;
const OPERACIONES = ['crearGasto', 'listarGastos'];

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');

function clavesDe(objeto) {
  try {
    if (objeto === null || typeof objeto !== 'object' || Array.isArray(objeto)) return null;
    const prototipo = Object.getPrototypeOf(objeto);
    if (prototipo !== Object.prototype && prototipo !== null) return null;
    return Reflect.ownKeys(objeto);
  } catch {
    return null;
  }
}

function leerCuerpoGasto(cuerpo) {
  const claves = clavesDe(cuerpo);
  if (claves === null || !claves.every((clave) => ['tipo', 'mes', 'monto', 'descripcion'].includes(clave)) || !['tipo', 'mes', 'monto'].every((clave) => claves.includes(clave))) throw invalida();
  const { tipo, mes, monto, descripcion } = cuerpo;
  if (typeof tipo !== 'string' || !TIPOS_GASTO.includes(tipo)) throw invalida();
  const periodo = leerMes(mes);
  if (periodo === null) throw invalida();
  const centimos = textoACentimos(monto);
  if (centimos === null || centimos <= 0n) throw invalida();
  if (descripcion !== undefined && descripcion !== null) {
    if (typeof descripcion !== 'string' || !descripcion.isWellFormed() || CONTROL.test(descripcion) || descripcion.trim() === '' || Array.from(descripcion.trim()).length > MAXIMO_DESCRIPCION) throw invalida();
  }
  return { tipo, periodo, monto: centimosATexto(centimos), descripcion: descripcion === undefined || descripcion === null ? null : descripcion.trim() };
}

function leerConsultaGastos(consulta) {
  if (consulta === null || typeof consulta !== 'object') throw invalida();
  const claves = Object.keys(consulta);
  if (!claves.every((clave) => ['mes', 'tipo', 'pagina', 'limite'].includes(clave) && typeof consulta[clave] === 'string')) throw invalida();
  const { mes, tipo, pagina, limite } = consulta;
  if (mes !== undefined && leerMes(mes) === null) throw invalida();
  if (tipo !== undefined && !TIPOS_GASTO.includes(tipo)) throw invalida();
  if (pagina !== undefined && !FORMATO_PAGINA.test(pagina)) throw invalida();
  if (limite !== undefined && (!FORMATO_LIMITE.test(limite) || Number(limite) < 1 || Number(limite) > 50)) throw invalida();
  return { mes, tipo, pagina: pagina === undefined ? 1 : Number(pagina), limite: limite === undefined ? 20 : Number(limite) };
}

export function crearGastosService({ repositorio, autorizarPermisos, enTransaccion, crearAuditoria, ahora = () => new Date(), esperar = (ms) => new Promise((resolver) => { setTimeout(resolver, ms); }) } = {}) {
  if (!OPERACIONES.every((nombre) => typeof repositorio?.[nombre] === 'function') || ![autorizarPermisos, enTransaccion, crearAuditoria, ahora, esperar].every((operacion) => typeof operacion === 'function')) throw new TypeError('Dependencias de gastos incompletas.');

  const reintentable = (error) => ['interbloqueo', 'espera_bloqueo'].includes(error?.codigo) || [error?.original?.errno, error?.parent?.errno, error?.errno].some((errno) => errno === 1213 || errno === 1205);

  function exigirActor(actor) {
    if (!esIdentificadorValido(actor?.id_usuario)) throw new ErrorAdministracion(401, 'sesion_no_valida');
  }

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

  async function listarGastos(actor, consulta) {
    exigirActor(actor);
    const filtros = leerConsultaGastos(consulta);
    await autorizarPermisos(actor, [PERMISOS_GASTOS.consultar]);
    const periodo = leerMes(filtros.mes ?? mesActualEcuador(instante()));
    if (periodo === null) throw invalida();
    let resultado;
    try {
      resultado = await repositorio.listarGastos({ periodoInicio: periodo.periodo_inicio, tipo: filtros.tipo, pagina: filtros.pagina, limite: filtros.limite });
    } catch {
      throw noDisponible();
    }
    const porTipo = new Map(resultado.totales.map((fila) => [fila.tipo, fila]));
    const totales = TIPOS_GASTO.map((tipo) => ({ tipo, registros: porTipo.get(tipo)?.registros ?? 0, monto_total: porTipo.get(tipo)?.monto_total ?? '0.00' }));
    const suma = totales.reduce((acumulado, fila) => acumulado + textoACentimos(fila.monto_total), 0n);
    return { mes: periodo.mes, periodo_inicio: periodo.periodo_inicio, periodo_fin: periodo.periodo_fin, datos: resultado.filas, paginacion: { pagina: filtros.pagina, limite: filtros.limite, total: resultado.total }, totales_por_tipo: totales, total_mes: centimosATexto(suma) };
  }

  async function registrarGasto(actor, cuerpo) {
    exigirActor(actor);
    const datos = leerCuerpoGasto(cuerpo);
    await autorizarPermisos(actor, [PERMISOS_GASTOS.gestionar]);
    return transaccionar(async (t) => {
      const fecha = instante();
      const { id_gasto: idGasto } = await repositorio.crearGasto({ tipo: datos.tipo, periodoInicio: datos.periodo.periodo_inicio, periodoFin: datos.periodo.periodo_fin, monto: datos.monto, descripcion: datos.descripcion, idUsuario: actor.id_usuario, fecha }, t);
      await crearAuditoria({ id_usuario: actor.id_usuario, accion: 'registrar_gasto', entidad: 'gastos_operativos', id_registro: idGasto, fecha, detalle: { tipo: datos.tipo, mes: datos.periodo.mes, monto: datos.monto }, created_at: fecha, updated_at: fecha }, t);
      return { gasto: { id_gasto: idGasto, tipo: datos.tipo, mes: datos.periodo.mes, periodo_inicio: datos.periodo.periodo_inicio, periodo_fin: datos.periodo.periodo_fin, monto: datos.monto, descripcion: datos.descripcion, fecha_registro: fecha.toISOString() } };
    });
  }

  return Object.freeze({ listarGastos, registrarGasto });
}
