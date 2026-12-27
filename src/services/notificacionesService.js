import { ErrorAdministracion } from './administracionService.js';
import { esIdentificadorValido } from '../utils/identificador.js';

export const LIMITE_MAXIMO_NOTIFICACIONES = 50;
export const LIMITE_PREDETERMINADO_NOTIFICACIONES = 20;

const INTENTOS = 3;
const FORMATO_PAGINA = /^[1-9][0-9]{0,5}$/;
const FORMATO_LIMITE = /^[1-9][0-9]{0,2}$/;
const PAGINA_MAXIMA = 100000;
const PARAMETROS = ['pagina', 'limite', 'leida'];
const OPERACIONES = ['listar', 'leerPropia', 'marcarLeida', 'marcarTodas', 'eliminarPropia'];

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');
const noEncontrada = () => new ErrorAdministracion(404, 'no_encontrado');
const reintentable = (error) => ['interbloqueo', 'espera_bloqueo'].includes(error?.codigo);

function leerConsulta(consulta) {
  if (consulta === undefined) return { pagina: 1, limite: LIMITE_PREDETERMINADO_NOTIFICACIONES, leida: undefined };
  if (consulta === null || typeof consulta !== 'object' || Array.isArray(consulta)) throw invalida();
  const claves = Reflect.ownKeys(consulta);
  if (!claves.every((clave) => PARAMETROS.includes(clave) && typeof consulta[clave] === 'string')) throw invalida();
  let pagina = 1;
  let limite = LIMITE_PREDETERMINADO_NOTIFICACIONES;
  let leida;
  if (claves.includes('pagina')) {
    if (!FORMATO_PAGINA.test(consulta.pagina) || Number(consulta.pagina) > PAGINA_MAXIMA) throw invalida();
    pagina = Number(consulta.pagina);
  }
  if (claves.includes('limite')) {
    if (!FORMATO_LIMITE.test(consulta.limite) || Number(consulta.limite) > LIMITE_MAXIMO_NOTIFICACIONES) throw invalida();
    limite = Number(consulta.limite);
  }
  if (claves.includes('leida')) {
    if (consulta.leida !== 'true' && consulta.leida !== 'false') throw invalida();
    leida = consulta.leida === 'true';
  }
  return { pagina, limite, leida };
}

export function crearNotificacionesService({ repositorio, ahora = () => new Date() } = {}) {
  if (!OPERACIONES.every((nombre) => typeof repositorio?.[nombre] === 'function') || typeof ahora !== 'function') throw new TypeError('Dependencias de notificaciones incompletas.');

  function exigirTitular(idUsuario) {
    if (!esIdentificadorValido(idUsuario)) throw new ErrorAdministracion(401, 'sesion_no_valida');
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

  async function operar(trabajo) {
    for (let intento = 1; ; intento += 1) {
      try {
        return await trabajo();
      } catch (error) {
        if (error instanceof ErrorAdministracion) throw error;
        if (!reintentable(error) || intento >= INTENTOS) throw noDisponible();
      }
    }
  }

  async function listar(idUsuario, consulta) {
    exigirTitular(idUsuario);
    const { pagina, limite, leida } = leerConsulta(consulta);
    const { filas, total, noLeidas } = await operar(() => repositorio.listar({ idUsuario, leida, pagina, limite }));
    return { datos: filas, paginacion: { pagina, limite, total }, no_leidas: noLeidas };
  }

  async function marcarLeida(idUsuario, idNotificacion) {
    exigirTitular(idUsuario);
    if (!esIdentificadorValido(idNotificacion)) throw invalida();
    const previa = await operar(() => repositorio.leerPropia({ idUsuario, idNotificacion }));
    if (previa === null) throw noEncontrada();
    if (previa.leida === true) return { notificacion: previa, idempotente: true };
    const fecha = instante();
    await operar(() => repositorio.marcarLeida({ idUsuario, idNotificacion, fecha }));
    const actual = await operar(() => repositorio.leerPropia({ idUsuario, idNotificacion }));
    if (actual === null) throw noEncontrada();
    return { notificacion: actual, idempotente: false };
  }

  async function marcarTodas(idUsuario) {
    exigirTitular(idUsuario);
    const fecha = instante();
    const actualizadas = await operar(() => repositorio.marcarTodas({ idUsuario, fecha }));
    if (!Number.isSafeInteger(actualizadas) || actualizadas < 0) throw noDisponible();
    return { actualizadas };
  }

  async function eliminar(idUsuario, idNotificacion) {
    exigirTitular(idUsuario);
    if (!esIdentificadorValido(idNotificacion)) throw invalida();
    const eliminadas = await operar(() => repositorio.eliminarPropia({ idUsuario, idNotificacion }));
    if (!Number.isSafeInteger(eliminadas) || eliminadas < 0) throw noDisponible();
    if (eliminadas === 0) throw noEncontrada();
    return { eliminada: true };
  }

  return Object.freeze({ listar, marcarLeida, marcarTodas, eliminar });
}
