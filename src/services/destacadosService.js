import { ErrorAdministracion } from './administracionService.js';
import { PERMISOS_CONFIGURACION } from './configuracionService.js';
import { MAXIMO_DESTACADOS, destacadosValidos } from '../utils/horarioNegocio.js';
import { esIdentificadorValido } from '../utils/identificador.js';

export const ACCION_DESTACADOS = 'actualizar_destacados';

const MAXIMO_INTENTOS = 3;
const ESPERA_REINTENTO_MS = 25;

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');
const noEncontrado = () => new ErrorAdministracion(404, 'no_encontrado');

const esObjetoPlano = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor) && Object.getPrototypeOf(valor) === Object.prototype;

function comoObjeto(valor) {
  if (typeof valor !== 'string') return valor ?? null;
  try {
    return JSON.parse(valor);
  } catch {
    return null;
  }
}

function idsConfigurados(fila) {
  const modalidades = comoObjeto(fila?.modalidades_json);
  const ids = esObjetoPlano(modalidades) && Array.isArray(modalidades.destacados) ? modalidades.destacados : [];
  const vistos = new Set();
  const limpios = [];
  for (const id of ids) {
    if (esIdentificadorValido(id) && !vistos.has(id)) {
      vistos.add(id);
      limpios.push(id);
    }
  }
  return limpios.slice(0, MAXIMO_DESTACADOS);
}

function leerCuerpo(entrada) {
  try {
    if (!esObjetoPlano(entrada)) throw invalida();
    const claves = Reflect.ownKeys(entrada);
    if (claves.length !== 1 || claves[0] !== 'ids') throw invalida();
    const ids = entrada.ids;
    if (!destacadosValidos(ids)) throw invalida();
    return [...ids];
  } catch (error) {
    if (error instanceof ErrorAdministracion) throw error;
    throw invalida();
  }
}

export function crearDestacadosService({ repositorioConfiguracion, repositorioProductos, autorizarPermisos, enTransaccion, crearAuditoria, ahora = () => new Date(), esperar = (ms) => new Promise((resolver) => setTimeout(resolver, ms)) } = {}) {
  const completo = ['leerConfiguracion', 'leerConfiguracionBloqueada', 'actualizarConfiguracion'].every((nombre) => typeof repositorioConfiguracion?.[nombre] === 'function')
    && ['listarProductosPorIds', 'leerEstadosProductos'].every((nombre) => typeof repositorioProductos?.[nombre] === 'function')
    && [autorizarPermisos, enTransaccion, crearAuditoria, ahora, esperar].every((operacion) => typeof operacion === 'function');
  if (!completo) throw new TypeError('Dependencias de destacados incompletas.');

  const esReintentable = (error) => ['interbloqueo', 'espera_bloqueo'].includes(error?.codigo) || [error?.original?.errno, error?.parent?.errno, error?.errno].some((errno) => errno === 1213 || errno === 1205);

  async function transaccionar(trabajo) {
    for (let intento = 1; ; intento += 1) {
      try {
        return await enTransaccion(trabajo);
      } catch (error) {
        if (error instanceof ErrorAdministracion) throw error;
        if (!esReintentable(error)) throw noDisponible();
        if (intento >= MAXIMO_INTENTOS) throw new ErrorAdministracion(503, 'conflicto_concurrencia');
        await esperar(ESPERA_REINTENTO_MS * intento);
      }
    }
  }

  async function leerFila() {
    try {
      return await repositorioConfiguracion.leerConfiguracion();
    } catch {
      throw noDisponible();
    }
  }

  async function listarPublicos() {
    const fila = await leerFila();
    const ids = idsConfigurados(fila);
    if (ids.length === 0) return { datos: [] };
    let productos;
    try {
      productos = await repositorioProductos.listarProductosPorIds(ids);
    } catch {
      throw noDisponible();
    }
    if (!Array.isArray(productos)) throw noDisponible();
    const porId = new Map(productos.map((producto) => [producto.id_producto, producto]));
    return { datos: ids.filter((id) => porId.has(id)).map((id) => porId.get(id)) };
  }

  async function leerAdministrativos(actor) {
    await autorizarPermisos(actor, [PERMISOS_CONFIGURACION.consultar]);
    return { ids: idsConfigurados(await leerFila()) };
  }

  async function reemplazar(actor, entrada) {
    const ids = leerCuerpo(entrada);
    await autorizarPermisos(actor, [PERMISOS_CONFIGURACION.modificar]);
    return transaccionar(async (t) => {
      const actual = await repositorioConfiguracion.leerConfiguracionBloqueada(t);
      if (actual === null) throw noEncontrado();
      const modalidades = comoObjeto(actual.modalidades_json);
      if (!esObjetoPlano(modalidades)) throw noDisponible();
      const anterior = idsConfigurados(actual);
      const estados = await repositorioProductos.leerEstadosProductos(ids, t);
      if (!Array.isArray(estados)) throw noDisponible();
      const porId = new Map(estados.map((estado) => [estado.id_producto, estado]));
      if (ids.some((id) => !porId.has(id))) throw noEncontrado();
      if (ids.some((id) => porId.get(id).activo !== true)) throw invalida();
      if (anterior.length === ids.length && anterior.every((id, indice) => id === ids[indice])) return { ids };
      const fecha = ahora();
      const valores = { modalidades_json: { ...modalidades, destacados: ids } };
      if ((await repositorioConfiguracion.actualizarConfiguracion({ idConfiguracion: actual.id_configuracion, valores, fecha }, t)) !== 1) throw noDisponible();
      await crearAuditoria({ id_usuario: actor.id_usuario, accion: ACCION_DESTACADOS, entidad: 'configuracion_negocio', id_registro: actual.id_configuracion, fecha, detalle: { resultado: 'exito', ids_anterior: anterior, ids_nuevo: ids }, created_at: fecha }, t);
      return { ids };
    });
  }

  return Object.freeze({ listarPublicos, leerAdministrativos, reemplazar });
}
