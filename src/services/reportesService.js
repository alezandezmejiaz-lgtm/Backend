import { ErrorAdministracion } from './administracionService.js';
import { ESTADOS_EXISTENCIA, ESTADOS_PAGO, ESTADOS_PEDIDO, MAXIMO_FILAS_EXPORTACION, METODOS_PAGO, TIPOS_MOVIMIENTO } from '../repositories/reportesRepository.js';
import { centimosATexto, textoACentimos } from '../utils/centimos.js';
import { generarCsv, nombreArchivoSeguro } from '../utils/csv.js';
import { esFechaCalendario, inicioDiaEcuador } from '../utils/fechaEcuador.js';
import { esIdentificadorValido } from '../utils/identificador.js';

export const PERMISOS_REPORTES = Object.freeze({ dashboard: 'dashboard.consultar', reportes: 'reportes.consultar', exportar: 'reportes.exportar' });
export const ZONA_REPORTES = 'America/Guayaquil';
export const MAXIMO_DIAS_PERIODO = 366;
export const PEDIDOS_RECIENTES = 10;
export const FECHA_REFERENCIA_PAGOS = 'pagos.created_at';
export const REPORTES_EXPORTABLES = Object.freeze(['pedidos-por-estado', 'inventario', 'movimientos', 'pagos']);

const DESPLAZAMIENTO_ECUADOR_MS = 5 * 3600000;
const MS_DIA = 86400000;
const FORMATO_PAGINA = /^[1-9][0-9]{0,5}$/;
const FORMATO_LIMITE = /^[1-9][0-9]{0,2}$/;
const PAGINA_MAXIMA = 100000;
const OPERACIONES_REPOSITORIO = ['contarPedidosPorEstado', 'contarPagosPorMetodoEstado', 'contarPedidosPendientes', 'contarProductos', 'contarExistenciasBajas', 'listarPedidosRecientes', 'listarInventario', 'exportarInventario', 'listarMovimientos', 'exportarMovimientos'];
const PARAMETROS = Object.freeze({
  dashboard: ['desde', 'hasta'],
  'pedidos-por-estado': ['desde', 'hasta'],
  pagos: ['desde', 'hasta'],
  inventario: ['estado', 'producto', 'pagina', 'limite'],
  movimientos: ['desde', 'hasta', 'producto', 'tipo', 'pagina', 'limite']
});
const COLUMNAS = Object.freeze({
  'pedidos-por-estado': [{ clave: 'estado', tipo: 'texto' }, { clave: 'cantidad', tipo: 'numero' }],
  inventario: [{ clave: 'id_producto', tipo: 'numero' }, { clave: 'nombre', tipo: 'texto' }, { clave: 'activo', tipo: 'numero' }, { clave: 'stock_actual', tipo: 'numero' }, { clave: 'stock_minimo', tipo: 'numero' }, { clave: 'estado', tipo: 'texto' }],
  movimientos: [{ clave: 'id_movimiento', tipo: 'numero' }, { clave: 'id_producto', tipo: 'numero' }, { clave: 'nombre', tipo: 'texto' }, { clave: 'tipo', tipo: 'texto' }, { clave: 'cantidad_cambio', tipo: 'numero' }, { clave: 'fecha', tipo: 'numero' }, { clave: 'referencia_tipo', tipo: 'texto' }, { clave: 'referencia_id', tipo: 'numero' }],
  pagos: [{ clave: 'metodo', tipo: 'texto' }, { clave: 'estado', tipo: 'texto' }, { clave: 'cantidad', tipo: 'numero' }, { clave: 'monto_total', tipo: 'numero' }]
});

export class ErrorExportacionReporte extends ErrorAdministracion {
  constructor(limite) {
    super(422, 'exportacion_excede_limite');
    this.detalle = { limite };
  }
}

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');
const noEncontrado = () => new ErrorAdministracion(404, 'no_encontrado');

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

function leerInventario(parametros) {
  if (Object.hasOwn(parametros, 'estado') && !ESTADOS_EXISTENCIA.includes(parametros.estado)) throw invalida();
  return { estado: parametros.estado, producto: leerProducto(parametros), ...leerPaginacion(parametros) };
}

function leerMovimientos(parametros, ahora) {
  const periodo = leerPeriodo(parametros, ahora);
  if (Object.hasOwn(parametros, 'tipo') && !TIPOS_MOVIMIENTO.includes(parametros.tipo)) throw invalida();
  return { periodo, tipo: parametros.tipo, producto: leerProducto(parametros), ...leerPaginacion(parametros) };
}

function armarPagos(filas) {
  const porClave = new Map(filas.map((fila) => [`${fila.metodo}|${fila.estado}`, fila]));
  let cantidadTotal = 0;
  let montoTotal = 0n;
  const datos = [];
  for (const metodo of METODOS_PAGO) {
    for (const estado of ESTADOS_PAGO) {
      const fila = porClave.get(`${metodo}|${estado}`);
      const cantidad = fila?.cantidad ?? 0;
      const monto = textoACentimos(fila?.monto ?? '0.00');
      if (monto === null) throw new TypeError('Importe inconsistente.');
      cantidadTotal += cantidad;
      montoTotal += monto;
      datos.push({ metodo, estado, cantidad, monto_total: centimosATexto(monto) });
    }
  }
  return { datos, totales: { cantidad: cantidadTotal, monto_total: centimosATexto(montoTotal) } };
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
    const periodo = leerPeriodo(leerParametros(consulta, PARAMETROS.dashboard), generado);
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
    const periodo = leerPeriodo(leerParametros(consulta, PARAMETROS['pedidos-por-estado']), generado);
    await autorizarPermisos(actor, [PERMISOS_REPORTES.reportes]);
    const porEstado = await leer(() => repositorio.contarPedidosPorEstado({ inicio: periodo.inicio, fin: periodo.fin }));
    return { datos: ESTADOS_PEDIDO.map((estado) => ({ estado, cantidad: porEstado[estado] })), total: ESTADOS_PEDIDO.reduce((suma, estado) => suma + porEstado[estado], 0), ...cabecera(periodo, generado) };
  }

  async function pagos(actor, consulta) {
    const generado = instante();
    const periodo = leerPeriodo(leerParametros(consulta, PARAMETROS.pagos), generado);
    await autorizarPermisos(actor, [PERMISOS_REPORTES.reportes]);
    const filas = await leer(() => repositorio.contarPagosPorMetodoEstado({ inicio: periodo.inicio, fin: periodo.fin }));
    const { datos, totales } = await leer(async () => armarPagos(filas));
    return { datos, totales, fecha_referencia: FECHA_REFERENCIA_PAGOS, ...cabecera(periodo, generado) };
  }

  async function inventario(actor, consulta) {
    const generado = instante();
    const { estado, producto, pagina, limite } = leerInventario(leerParametros(consulta, PARAMETROS.inventario));
    await autorizarPermisos(actor, [PERMISOS_REPORTES.reportes]);
    const { filas, total } = await leer(() => repositorio.listarInventario({ estado, producto, pagina, limite }));
    return { datos: filas, paginacion: { pagina, limite, total }, zona: ZONA_REPORTES, actualizado_en: generado.toISOString() };
  }

  async function movimientos(actor, consulta) {
    const generado = instante();
    const { periodo, tipo, producto, pagina, limite } = leerMovimientos(leerParametros(consulta, PARAMETROS.movimientos), generado);
    await autorizarPermisos(actor, [PERMISOS_REPORTES.reportes]);
    const { filas, total } = await leer(() => repositorio.listarMovimientos({ inicio: periodo.inicio, fin: periodo.fin, producto, tipo, pagina, limite }));
    return { datos: filas, paginacion: { pagina, limite, total }, ...cabecera(periodo, generado) };
  }

  async function exportar(actor, reporte, consulta) {
    if (!REPORTES_EXPORTABLES.includes(reporte)) throw noEncontrado();
    const generado = instante();
    const sinPaginacion = PARAMETROS[reporte].filter((clave) => clave !== 'pagina' && clave !== 'limite');
    const parametros = leerParametros(consulta, [...sinPaginacion, 'formato']);
    if (parametros.formato !== 'csv') throw invalida();
    delete parametros.formato;
    let periodo = null;
    let preparar;
    if (reporte === 'pedidos-por-estado' || reporte === 'pagos') {
      periodo = leerPeriodo(parametros, generado);
    } else if (reporte === 'inventario') {
      if (Object.hasOwn(parametros, 'estado') && !ESTADOS_EXISTENCIA.includes(parametros.estado)) throw invalida();
      preparar = { estado: parametros.estado, producto: leerProducto(parametros) };
    } else {
      const lectura = leerMovimientos(parametros, generado);
      periodo = lectura.periodo;
      preparar = { tipo: lectura.tipo, producto: lectura.producto };
    }
    await autorizarPermisos(actor, [PERMISOS_REPORTES.reportes, PERMISOS_REPORTES.exportar]);
    const maximo = MAXIMO_FILAS_EXPORTACION + 1;
    let filas;
    if (reporte === 'pedidos-por-estado') {
      const porEstado = await leer(() => repositorio.contarPedidosPorEstado({ inicio: periodo.inicio, fin: periodo.fin }));
      filas = ESTADOS_PEDIDO.map((estado) => ({ estado, cantidad: porEstado[estado] }));
    } else if (reporte === 'pagos') {
      const lectura = await leer(() => repositorio.contarPagosPorMetodoEstado({ inicio: periodo.inicio, fin: periodo.fin }));
      filas = (await leer(async () => armarPagos(lectura))).datos;
    } else if (reporte === 'inventario') {
      filas = await leer(() => repositorio.exportarInventario({ ...preparar, maximo }));
    } else {
      filas = await leer(() => repositorio.exportarMovimientos({ inicio: periodo.inicio, fin: periodo.fin, ...preparar, maximo }));
    }
    if (filas.length > MAXIMO_FILAS_EXPORTACION) throw new ErrorExportacionReporte(MAXIMO_FILAS_EXPORTACION);
    const fechaLocal = new Date(generado.getTime() - DESPLAZAMIENTO_ECUADOR_MS).toISOString().slice(0, 10);
    const nombre = periodo === null ? nombreArchivoSeguro('reporte', reporte, fechaLocal) : nombreArchivoSeguro('reporte', reporte, periodo.desde, periodo.hasta);
    const contenido = await leer(async () => generarCsv(COLUMNAS[reporte], filas));
    return { nombre, contenido, filas: filas.length };
  }

  return Object.freeze({ dashboard, pedidosPorEstado, pagos, inventario, movimientos, exportar });
}
