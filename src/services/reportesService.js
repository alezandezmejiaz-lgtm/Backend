import { ErrorAdministracion } from './administracionService.js';
import { ESTADOS_EXISTENCIA, ESTADOS_PEDIDO, TIPOS_MOVIMIENTO } from '../repositories/reportesRepository.js';
import { esFechaCalendario, inicioDiaEcuador } from '../utils/fechaEcuador.js';
import { esIdentificadorValido } from '../utils/identificador.js';

export const PERMISOS_REPORTES = Object.freeze({ dashboard: 'dashboard.consultar', reportes: 'reportes.consultar' });
export const ZONA_REPORTES = 'America/Guayaquil';
export const MAXIMO_DIAS_PERIODO = 366;
export const PEDIDOS_RECIENTES = 10;

const DESPLAZAMIENTO_ECUADOR_MS = 5 * 3600000;
const MS_DIA = 86400000;
const FORMATO_PAGINA = /^[1-9][0-9]{0,5}$/;
const FORMATO_LIMITE = /^[1-9][0-9]{0,2}$/;
const PAGINA_MAXIMA = 100000;
const OPERACIONES_REPOSITORIO = ['contarPedidosPorEstado', 'contarPedidosPendientes', 'contarProductos', 'contarExistenciasBajas', 'listarPedidosRecientes', 'listarInventario', 'listarMovimientos'];

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');

function leerParametros(consulta, permitidos) {
  if (consulta === undefined) return {};
  if (consulta === null || typeof consulta !== 'object' || Array.isArray(consulta)) throw invalida();
  const claves = Reflect.ownKeys(consulta);
  if (!claves.every((clave) => permitidos.includes(clave) && typeof consulta[clave] === 'string')) throw invalida();
  return Object.fromEntries(claves.map((clave) => [clave, consulta[clave]]));
}

function periodoPorDefecto(ahora) {
  const local = new Date(ahora.getTime() - DESPLAZAMIENTO_ECUADOR_MS);
  const anio = local.getUTCFullYear();
  const mes = local.getUTCMonth();
  const dos = (numero) => String(numero).padStart(2, '0');
  return { desde: `${anio}-${dos(mes + 1)}-01`, hasta: mes === 11 ? `${anio + 1}-01-01` : `${anio}-${dos(mes + 2)}-01` };
}

function leerPeriodo(parametros, ahora) {
  const tieneDesde = Object.hasOwn(parametros, 'desde');
  const tieneHasta = Object.hasOwn(parametros, 'hasta');
  if (tieneDesde !== tieneHasta) throw invalida();
  const { desde, hasta } = tieneDesde ? parametros : periodoPorDefecto(ahora);
  if (!esFechaCalendario(desde) || !esFechaCalendario(hasta) || desde >= hasta) throw invalida();
  const inicio = inicioDiaEcuador(desde);
  const fin = inicioDiaEcuador(hasta);
  if ((fin.getTime() - inicio.getTime()) / MS_DIA > MAXIMO_DIAS_PERIODO) throw invalida();
  return { desde, hasta, inicio, fin };
}

function leerPaginacion(parametros) {
  let pagina = 1;
  let limite = 20;
  if (Object.hasOwn(parametros, 'pagina')) {
    if (!FORMATO_PAGINA.test(parametros.pagina) || Number(parametros.pagina) > PAGINA_MAXIMA) throw invalida();
    pagina = Number(parametros.pagina);
  }
  if (Object.hasOwn(parametros, 'limite')) {
    if (!FORMATO_LIMITE.test(parametros.limite) || Number(parametros.limite) > 100) throw invalida();
    limite = Number(parametros.limite);
  }
  return { pagina, limite };
}

function leerProducto(parametros) {
  if (!Object.hasOwn(parametros, 'producto')) return undefined;
  if (!esIdentificadorValido(parametros.producto)) throw invalida();
  return parametros.producto;
}

export function crearReportesService({ repositorio, autorizarPermisos, ahora = () => new Date() } = {}) {
  const completo = OPERACIONES_REPOSITORIO.every((nombre) => typeof repositorio?.[nombre] === 'function') && [autorizarPermisos, ahora].every((operacion) => typeof operacion === 'function');
  if (!completo) throw new TypeError('Dependencias de reportes incompletas.');

  async function leer(trabajo) {
    try {
      return await trabajo();
    } catch (error) {
      if (error instanceof ErrorAdministracion) throw error;
      throw noDisponible();
    }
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

  const cabecera = (periodo, generado) => ({ periodo: { desde: periodo.desde, hasta: periodo.hasta }, zona: ZONA_REPORTES, actualizado_en: generado.toISOString() });

  async function dashboard(actor, consulta) {
    const generado = instante();
    const periodo = leerPeriodo(leerParametros(consulta, ['desde', 'hasta']), generado);
    await autorizarPermisos(actor, [PERMISOS_REPORTES.dashboard]);
    const porEstado = await leer(() => repositorio.contarPedidosPorEstado({ inicio: periodo.inicio, fin: periodo.fin }));
    const pedidosPendientes = await leer(() => repositorio.contarPedidosPendientes());
    const productosRegistrados = await leer(() => repositorio.contarProductos());
    const existenciasBajas = await leer(() => repositorio.contarExistenciasBajas());
    const recientes = await leer(() => repositorio.listarPedidosRecientes({ limite: PEDIDOS_RECIENTES }));
    const recibidos = ESTADOS_PEDIDO.reduce((suma, estado) => suma + porEstado[estado], 0);
    return {
      productos_registrados: productosRegistrados,
      pedidos_recibidos: recibidos,
      pedidos_operativos: recibidos - porEstado.cancelado,
      pedidos_pendientes: pedidosPendientes,
      existencias_bajas: { agotados: existenciasBajas.agotados, bajo_minimo: existenciasBajas.bajo_minimo },
      pedidos_recientes: recientes,
      ...cabecera(periodo, generado)
    };
  }

  async function pedidosPorEstado(actor, consulta) {
    const generado = instante();
    const periodo = leerPeriodo(leerParametros(consulta, ['desde', 'hasta']), generado);
    await autorizarPermisos(actor, [PERMISOS_REPORTES.reportes]);
    const porEstado = await leer(() => repositorio.contarPedidosPorEstado({ inicio: periodo.inicio, fin: periodo.fin }));
    return { datos: ESTADOS_PEDIDO.map((estado) => ({ estado, cantidad: porEstado[estado] })), total: ESTADOS_PEDIDO.reduce((suma, estado) => suma + porEstado[estado], 0), ...cabecera(periodo, generado) };
  }

  async function inventario(actor, consulta) {
    const generado = instante();
    const parametros = leerParametros(consulta, ['estado', 'producto', 'pagina', 'limite']);
    if (Object.hasOwn(parametros, 'estado') && !ESTADOS_EXISTENCIA.includes(parametros.estado)) throw invalida();
    const producto = leerProducto(parametros);
    const { pagina, limite } = leerPaginacion(parametros);
    await autorizarPermisos(actor, [PERMISOS_REPORTES.reportes]);
    const { filas, total } = await leer(() => repositorio.listarInventario({ estado: parametros.estado, producto, pagina, limite }));
    return { datos: filas, paginacion: { pagina, limite, total }, zona: ZONA_REPORTES, actualizado_en: generado.toISOString() };
  }

  async function movimientos(actor, consulta) {
    const generado = instante();
    const parametros = leerParametros(consulta, ['desde', 'hasta', 'producto', 'tipo', 'pagina', 'limite']);
    const periodo = leerPeriodo(parametros, generado);
    if (Object.hasOwn(parametros, 'tipo') && !TIPOS_MOVIMIENTO.includes(parametros.tipo)) throw invalida();
    const producto = leerProducto(parametros);
    const { pagina, limite } = leerPaginacion(parametros);
    await autorizarPermisos(actor, [PERMISOS_REPORTES.reportes]);
    const { filas, total } = await leer(() => repositorio.listarMovimientos({ inicio: periodo.inicio, fin: periodo.fin, producto, tipo: parametros.tipo, pagina, limite }));
    return { datos: filas, paginacion: { pagina, limite, total }, ...cabecera(periodo, generado) };
  }

  return Object.freeze({ dashboard, pedidosPorEstado, inventario, movimientos });
}
