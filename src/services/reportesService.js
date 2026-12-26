import { ErrorAdministracion } from './administracionService.js';
import { ESTADOS_EXISTENCIA, ESTADOS_PAGO, ESTADOS_PEDIDO, MAXIMO_FILAS_EXPORTACION, METODOS_PAGO, TIPOS_MOVIMIENTO } from '../repositories/reportesRepository.js';
import { centimosATexto, textoACentimos } from '../utils/centimos.js';
import { generarCsv, nombreArchivoSeguro } from '../utils/csv.js';
import { esFechaCalendario, inicioDiaEcuador } from '../utils/fechaEcuador.js';
import { esIdentificadorValido } from '../utils/identificador.js';
import { leerMes, mesActualEcuador } from '../utils/mesCalendario.js';
import { diaEcuadorDe } from '../utils/iva.js';

export const PERMISOS_REPORTES = Object.freeze({ dashboard: 'dashboard.consultar', reportes: 'reportes.consultar', exportar: 'reportes.exportar' });
export const ZONA_REPORTES = 'America/Guayaquil';
export const MAXIMO_DIAS_PERIODO = 366;
export const PEDIDOS_RECIENTES = 10;
export const FECHA_REFERENCIA_PAGOS = 'pagos.created_at';
export const REPORTES_FINANCIEROS = Object.freeze(['ventas', 'productos-vendidos', 'utilidades', 'iva', 'perdidas', 'domicilios']);
export const REPORTES_EXPORTABLES = Object.freeze(['pedidos-por-estado', 'inventario', 'movimientos', 'pagos', ...REPORTES_FINANCIEROS]);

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
  movimientos: ['desde', 'hasta', 'producto', 'tipo', 'pagina', 'limite'],
  ventas: ['desde', 'hasta', 'agrupacion'],
  'productos-vendidos': ['desde', 'hasta', 'orden', 'limite'],
  utilidades: ['desde', 'hasta', 'agrupacion', 'limite'],
  iva: ['desde', 'hasta'],
  perdidas: ['desde', 'hasta'],
  domicilios: ['mes']
});
const AGRUPACIONES = Object.freeze(['dia', 'semana', 'mes']);
const ORDENES_PRODUCTOS = Object.freeze(['mas', 'menos']);
const CANALES = Object.freeze(['local', 'digital']);
const TIPOS_GASTO = Object.freeze(['combustible', 'transporte']);
const CAUSAS_PERDIDA = Object.freeze(['danado', 'roto', 'caducado']);
const FORMATO_LIMITE_TOP = /^[1-9][0-9]?$/;
const COLUMNAS_VENTAS = [{ clave: 'periodo', tipo: 'texto' }, { clave: 'cantidad_ventas', tipo: 'numero' }, { clave: 'total_vendido', tipo: 'numero' }, { clave: 'base', tipo: 'numero' }, { clave: 'iva', tipo: 'numero' }, { clave: 'base_valorada', tipo: 'numero' }, { clave: 'costo', tipo: 'numero' }, { clave: 'utilidad_bruta', tipo: 'numero' }, { clave: 'lineas_sin_costo', tipo: 'numero' }, { clave: 'lineas_sin_iva', tipo: 'numero' }];
const COLUMNAS_PRODUCTOS = [{ clave: 'id_producto', tipo: 'numero' }, { clave: 'nombre', tipo: 'texto' }, { clave: 'unidades', tipo: 'numero' }, { clave: 'total', tipo: 'numero' }, { clave: 'base', tipo: 'numero' }, { clave: 'costo', tipo: 'numero' }, { clave: 'utilidad_bruta', tipo: 'numero' }, { clave: 'utilidad_por_unidad', tipo: 'numero' }];
const COLUMNAS_FINANCIERAS = Object.freeze({
  ventas: COLUMNAS_VENTAS,
  'productos-vendidos': COLUMNAS_PRODUCTOS,
  utilidades: [{ clave: 'id_producto', tipo: 'numero' }, { clave: 'nombre', tipo: 'texto' }, { clave: 'unidades', tipo: 'numero' }, { clave: 'base', tipo: 'numero' }, { clave: 'costo', tipo: 'numero' }, { clave: 'utilidad_bruta', tipo: 'numero' }, { clave: 'utilidad_por_unidad', tipo: 'numero' }, { clave: 'lineas_sin_costo', tipo: 'numero' }, { clave: 'lineas_sin_iva', tipo: 'numero' }],
  iva: [{ clave: 'tarifa', tipo: 'numero' }, { clave: 'base', tipo: 'numero' }, { clave: 'iva', tipo: 'numero' }, { clave: 'total_vendido', tipo: 'numero' }],
  perdidas: [{ clave: 'causa', tipo: 'texto' }, { clave: 'id_producto', tipo: 'numero' }, { clave: 'nombre', tipo: 'texto' }, { clave: 'registros', tipo: 'numero' }, { clave: 'unidades', tipo: 'numero' }, { clave: 'valor_perdida', tipo: 'numero' }],
  domicilios: [{ clave: 'concepto', tipo: 'texto' }, { clave: 'cantidad', tipo: 'numero' }, { clave: 'monto', tipo: 'numero' }]
});
const OPERACIONES_FINANCIERAS = Object.freeze({
  ventas: ['agregarVentas'],
  'productos-vendidos': ['agregarVentasPorProducto'],
  utilidades: ['agregarVentas', 'agregarVentasPorProducto'],
  iva: ['agregarVentas'],
  perdidas: ['agregarPerdidas'],
  domicilios: ['resumirDomicilios', 'sumarGastos']
});

const aCentimos = (texto) => {
  const valor = textoACentimos(texto);
  if (valor === null) throw new TypeError('Importe inconsistente.');
  return valor;
};
const aImporteFirmado = (centimos) => (centimos < 0n ? `-${centimosATexto(-centimos)}` : centimosATexto(centimos));
const divisionRedondeada = (numerador, denominador) => {
  const signo = numerador < 0n ? -1n : 1n;
  const absoluto = numerador < 0n ? -numerador : numerador;
  return signo * ((2n * absoluto + denominador) / (2n * denominador));
};
const utilidadPorUnidad = (utilidad, unidades) => (unidades > 0 ? aImporteFirmado(divisionRedondeada(utilidad, BigInt(unidades))) : null);
const ordenarIds = (a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);

function acumularAgregados(filas) {
  const suma = { ventas: 0, total_vendido: 0n, base: 0n, iva: 0n, base_valorada: 0n, costo: 0n, unidades_valoradas: 0, unidades: 0, lineas_sin_costo: 0, lineas_sin_iva: 0 };
  for (const fila of filas) {
    suma.ventas += fila.ventas;
    suma.unidades_valoradas += fila.unidades_valoradas;
    suma.unidades += fila.unidades;
    suma.lineas_sin_costo += fila.lineas_sin_costo;
    suma.lineas_sin_iva += fila.lineas_sin_iva;
    for (const clave of ['total_vendido', 'base', 'iva', 'base_valorada', 'costo']) suma[clave] += aCentimos(fila[clave]);
  }
  return suma;
}

function describirAgregado(fila) {
  const suma = acumularAgregados([fila]);
  const utilidad = suma.base_valorada - suma.costo;
  return {
    cantidad_ventas: suma.ventas,
    total_vendido: centimosATexto(suma.total_vendido),
    base: centimosATexto(suma.base),
    iva: centimosATexto(suma.iva),
    base_valorada: centimosATexto(suma.base_valorada),
    costo: centimosATexto(suma.costo),
    utilidad_bruta: aImporteFirmado(utilidad),
    lineas_sin_costo: suma.lineas_sin_costo,
    lineas_sin_iva: suma.lineas_sin_iva
  };
}

const AGREGADO_VACIO = Object.freeze({ clave: null, ventas: 0, total_vendido: '0.00', base: '0.00', iva: '0.00', base_valorada: '0.00', costo: '0.00', unidades_valoradas: 0, unidades: 0, lineas_sin_costo: 0, lineas_sin_iva: 0 });

function describirProducto(fila) {
  const utilidad = aCentimos(fila.base_valorada) - aCentimos(fila.costo);
  return { id_producto: fila.clave, nombre: fila.nombre, unidades: fila.unidades, total: fila.total_vendido, base: fila.base, costo: fila.costo, utilidad_bruta: aImporteFirmado(utilidad), utilidad_por_unidad: utilidadPorUnidad(utilidad, fila.unidades_valoradas) };
}

function leerAgrupacion(parametros, porDefecto) {
  if (!Object.hasOwn(parametros, 'agrupacion')) return porDefecto;
  if (!AGRUPACIONES.includes(parametros.agrupacion)) throw invalida();
  return parametros.agrupacion;
}

function leerLimiteTop(parametros, porDefecto) {
  if (!Object.hasOwn(parametros, 'limite')) return porDefecto;
  if (!FORMATO_LIMITE_TOP.test(parametros.limite) || Number(parametros.limite) > 50) throw invalida();
  return Number(parametros.limite);
}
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

export function crearReportesService({ repositorio, autorizarPermisos, ahora = () => new Date(), registrarExportacion } = {}) {
  const completo = OPERACIONES_REPOSITORIO.every((nombre) => typeof repositorio?.[nombre] === 'function') && [autorizarPermisos, ahora].every((operacion) => typeof operacion === 'function') && (registrarExportacion === undefined || typeof registrarExportacion === 'function');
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

  async function resumenFinanciero(periodo) {
    const operaciones = ['agregarVentas', 'agregarPerdidas', 'resumirDomicilios', 'sumarGastos'];
    if (!operaciones.every((nombre) => typeof repositorio[nombre] === 'function')) return {};
    try {
      const rango = limitesDe(periodo);
      const ventas = describirAgregado((await repositorio.agregarVentas({ ...rango, agrupar: 'total' }))[0] ?? AGREGADO_VACIO);
      const perdidas = (await repositorio.agregarPerdidas(rango)).reduce((suma, fila) => suma + aCentimos(fila.valor), 0n);
      const domicilios = await calcularSaldoDomicilios(periodo.desde, periodo.hasta, periodo.inicio, periodo.fin);
      return {
        ventas: { cantidad: ventas.cantidad_ventas, total_vendido: ventas.total_vendido },
        utilidad_bruta: ventas.utilidad_bruta,
        iva: ventas.iva,
        perdidas: { valor: centimosATexto(perdidas) },
        saldo_domicilios: aImporteFirmado(domicilios.saldo),
        finanzas_disponible: true
      };
    } catch {
      return { finanzas_disponible: false };
    }
  }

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
    const finanzas = await resumenFinanciero(periodo);
    return {
      ...finanzas,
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

  const exigirOperaciones = (reporte) => {
    if (!OPERACIONES_FINANCIERAS[reporte].every((nombre) => typeof repositorio[nombre] === 'function')) throw noDisponible();
  };

  function leerFinanciero(reporte, parametros, generado, conLimite) {
    if (reporte === 'domicilios') {
      const mes = leerMes(Object.hasOwn(parametros, 'mes') ? parametros.mes : mesActualEcuador(generado));
      if (mes === null) throw invalida();
      return { mes };
    }
    const periodo = leerPeriodo(parametros, generado);
    if (reporte === 'ventas') return { periodo, agrupacion: leerAgrupacion(parametros, 'dia') };
    if (reporte === 'productos-vendidos') {
      if (Object.hasOwn(parametros, 'orden') && !ORDENES_PRODUCTOS.includes(parametros.orden)) throw invalida();
      return { periodo, orden: parametros.orden ?? 'mas', limite: conLimite ? leerLimiteTop(parametros, 10) : undefined };
    }
    if (reporte === 'utilidades') return { periodo, agrupacion: leerAgrupacion(parametros, 'mes'), limite: conLimite ? leerLimiteTop(parametros, 20) : undefined };
    return { periodo };
  }

  const limitesDe = (periodo) => ({ inicio: periodo.inicio, fin: periodo.fin });

  async function datosVentas({ periodo, agrupacion }) {
    const rango = limitesDe(periodo);
    const buckets = await leer(() => repositorio.agregarVentas({ ...rango, agrupar: agrupacion }));
    const total = await leer(() => repositorio.agregarVentas({ ...rango, agrupar: 'total' }));
    const canales = await leer(() => repositorio.agregarVentas({ ...rango, agrupar: 'canal' }));
    const metodos = await leer(() => repositorio.agregarVentas({ ...rango, agrupar: 'metodo' }));
    return leer(async () => ({
      agrupacion,
      datos: buckets.map((fila) => ({ periodo: fila.clave, ...describirAgregado(fila) })),
      totales: describirAgregado(total[0] ?? AGREGADO_VACIO),
      por_canal: CANALES.map((canal) => ({ canal, ...describirAgregado(canales.find((fila) => fila.clave === canal) ?? AGREGADO_VACIO) })),
      por_metodo_pago: METODOS_PAGO.map((metodo) => ({ metodo, ...describirAgregado(metodos.find((fila) => fila.clave === metodo) ?? AGREGADO_VACIO) }))
    }));
  }

  async function datosProductos({ periodo, orden, limite }) {
    const filas = await leer(() => repositorio.agregarVentasPorProducto(limitesDe(periodo)));
    return leer(async () => {
      const productos = filas.map(describirProducto);
      productos.sort((a, b) => (orden === 'mas' ? b.unidades - a.unidades : a.unidades - b.unidades) || ordenarIds(a.id_producto, b.id_producto));
      return { orden, datos: productos.slice(0, limite) };
    });
  }

  async function datosUtilidades({ periodo, agrupacion, limite }) {
    const rango = limitesDe(periodo);
    const buckets = await leer(() => repositorio.agregarVentas({ ...rango, agrupar: agrupacion }));
    const productos = await leer(() => repositorio.agregarVentasPorProducto(rango));
    const totalFilas = await leer(() => repositorio.agregarVentas({ ...rango, agrupar: 'total' }));
    return leer(async () => {
      const conUtilidad = (fila) => {
        const suma = acumularAgregados([fila]);
        const utilidad = suma.base_valorada - suma.costo;
        return { unidades: suma.unidades_valoradas, base: centimosATexto(suma.base_valorada), costo: centimosATexto(suma.costo), utilidad_bruta: aImporteFirmado(utilidad), utilidad_por_unidad: utilidadPorUnidad(utilidad, suma.unidades_valoradas), lineas_sin_costo: suma.lineas_sin_costo, lineas_sin_iva: suma.lineas_sin_iva, centimos: utilidad };
      };
      const sinCentimos = ({ centimos, ...resto }) => resto;
      const total = conUtilidad(totalFilas[0] ?? AGREGADO_VACIO);
      const porProducto = productos.filter((fila) => fila.unidades_valoradas > 0 || fila.lineas_sin_costo > 0 || fila.lineas_sin_iva > 0).map((fila) => ({ id_producto: fila.clave, nombre: fila.nombre, ...conUtilidad(fila) }));
      porProducto.sort((a, b) => (b.centimos > a.centimos ? 1 : b.centimos < a.centimos ? -1 : 0) || ordenarIds(a.id_producto, b.id_producto));
      return {
        agrupacion,
        por_periodo: buckets.map((fila) => ({ periodo: fila.clave, ...sinCentimos(conUtilidad(fila)) })),
        por_producto: porProducto.slice(0, limite).map(sinCentimos),
        totales: sinCentimos(total)
      };
    });
  }

  async function datosIva({ periodo }) {
    const filas = await leer(() => repositorio.agregarVentas({ ...limitesDe(periodo), agrupar: 'tarifa' }));
    return leer(async () => {
      const conTarifa = filas.filter((fila) => fila.clave !== null).sort((a, b) => (aCentimos(a.clave) < aCentimos(b.clave) ? -1 : aCentimos(a.clave) > aCentimos(b.clave) ? 1 : 0));
      const sinIva = filas.find((fila) => fila.clave === null) ?? AGREGADO_VACIO;
      const suma = acumularAgregados(conTarifa);
      return {
        datos: conTarifa.map((fila) => ({ tarifa: centimosATexto(aCentimos(fila.clave)), base: fila.base, iva: fila.iva, total_vendido: fila.total_vendido })),
        totales: { base: centimosATexto(suma.base), iva: centimosATexto(suma.iva), total_vendido: centimosATexto(suma.total_vendido) },
        sin_iva: { lineas: sinIva.lineas_sin_iva, total_vendido: sinIva.total_vendido }
      };
    });
  }

  async function datosPerdidas({ periodo }) {
    const filas = await leer(() => repositorio.agregarPerdidas(limitesDe(periodo)));
    return leer(async () => {
      const porCausa = new Map(CAUSAS_PERDIDA.map((causa) => [causa, { causa, registros: 0, unidades: 0, valor: 0n }]));
      const porProducto = new Map();
      for (const fila of filas) {
        const valor = aCentimos(fila.valor);
        const causa = porCausa.get(fila.causa) ?? porCausa.set(fila.causa, { causa: fila.causa, registros: 0, unidades: 0, valor: 0n }).get(fila.causa);
        Object.assign(causa, { registros: causa.registros + fila.registros, unidades: causa.unidades + fila.unidades, valor: causa.valor + valor });
        const previo = porProducto.get(fila.id_producto) ?? { id_producto: fila.id_producto, nombre: fila.nombre, registros: 0, unidades: 0, valor: 0n };
        Object.assign(previo, { registros: previo.registros + fila.registros, unidades: previo.unidades + fila.unidades, valor: previo.valor + valor });
        porProducto.set(fila.id_producto, previo);
      }
      const formatear = ({ valor, ...resto }) => ({ ...resto, valor_perdida: centimosATexto(valor) });
      const productos = [...porProducto.values()].sort((a, b) => (b.valor > a.valor ? 1 : b.valor < a.valor ? -1 : 0) || ordenarIds(a.id_producto, b.id_producto));
      const causas = [...porCausa.values()];
      return {
        por_causa: causas.map(formatear),
        por_producto: productos.map(formatear),
        por_causa_producto: filas.map((fila) => ({ causa: fila.causa, id_producto: fila.id_producto, nombre: fila.nombre, registros: fila.registros, unidades: fila.unidades, valor_perdida: centimosATexto(aCentimos(fila.valor)) })),
        totales: formatear({ registros: causas.reduce((s, c) => s + c.registros, 0), unidades: causas.reduce((s, c) => s + c.unidades, 0), valor: causas.reduce((s, c) => s + c.valor, 0n) })
      };
    });
  }

  async function calcularSaldoDomicilios(desde, hasta, inicio, fin) {
    const ingresos = await leer(() => repositorio.resumirDomicilios({ inicio, fin }));
    const gastos = await leer(() => repositorio.sumarGastos({ desde, hasta }));
    return leer(async () => {
      const porTipo = TIPOS_GASTO.map((tipo) => {
        const fila = gastos.find((g) => g.tipo === tipo);
        return { tipo, registros: fila?.registros ?? 0, monto: aCentimos(fila?.monto ?? '0.00') };
      });
      const totalGastos = porTipo.reduce((s, g) => s + g.monto, 0n);
      const ingreso = aCentimos(ingresos.ingresos);
      return { pedidos: ingresos.pedidos, ingreso, porTipo, totalGastos, saldo: ingreso - totalGastos };
    });
  }

  async function datosDomicilios({ mes }) {
    const calculo = await calcularSaldoDomicilios(mes.periodo_inicio, diaEcuadorDe(mes.fin), mes.inicio, mes.fin);
    return {
      mes: mes.mes,
      periodo_inicio: mes.periodo_inicio,
      periodo_fin: mes.periodo_fin,
      ingresos_domicilio: centimosATexto(calculo.ingreso),
      pedidos_domicilio_entregados: calculo.pedidos,
      gastos: calculo.porTipo.map((g) => ({ tipo: g.tipo, registros: g.registros, monto: centimosATexto(g.monto) })),
      total_gastos: centimosATexto(calculo.totalGastos),
      saldo_servicio: aImporteFirmado(calculo.saldo)
    };
  }

  const CALCULOS = { ventas: datosVentas, 'productos-vendidos': datosProductos, utilidades: datosUtilidades, iva: datosIva, perdidas: datosPerdidas, domicilios: datosDomicilios };

  async function consultarFinanciero(reporte, actor, consulta) {
    const generado = instante();
    const opciones = leerFinanciero(reporte, leerParametros(consulta, PARAMETROS[reporte]), generado, true);
    await autorizarPermisos(actor, [PERMISOS_REPORTES.reportes]);
    exigirOperaciones(reporte);
    const datos = await CALCULOS[reporte](opciones);
    const encabezado = reporte === 'domicilios' ? { zona: ZONA_REPORTES, actualizado_en: generado.toISOString() } : cabecera(opciones.periodo, generado);
    return { ...datos, ...encabezado };
  }

  function filasCsvFinanciero(reporte, datos) {
    if (reporte === 'ventas') return datos.datos.map(({ periodo, cantidad_ventas, total_vendido, base, iva, base_valorada, costo, utilidad_bruta, lineas_sin_costo, lineas_sin_iva }) => ({ periodo, cantidad_ventas, total_vendido, base, iva, base_valorada, costo, utilidad_bruta, lineas_sin_costo, lineas_sin_iva }));
    if (reporte === 'productos-vendidos' || reporte === 'utilidades') return reporte === 'utilidades' ? datos.por_producto : datos.datos;
    if (reporte === 'iva') return datos.datos;
    if (reporte === 'perdidas') return datos.por_causa_producto;
    return [
      { concepto: 'ingresos_domicilio', cantidad: datos.pedidos_domicilio_entregados, monto: datos.ingresos_domicilio },
      ...datos.gastos.map((g) => ({ concepto: `gastos_${g.tipo}`, cantidad: g.registros, monto: g.monto })),
      { concepto: 'saldo_servicio', cantidad: null, monto: datos.saldo_servicio }
    ];
  }

  async function exportarFinanciero(actor, reporte, parametros, generado) {
    const opciones = leerFinanciero(reporte, parametros, generado, false);
    await autorizarPermisos(actor, [PERMISOS_REPORTES.reportes, PERMISOS_REPORTES.exportar]);
    exigirOperaciones(reporte);
    const datos = await CALCULOS[reporte](opciones);
    const filas = await leer(async () => filasCsvFinanciero(reporte, datos));
    if (filas.length > MAXIMO_FILAS_EXPORTACION) throw new ErrorExportacionReporte(MAXIMO_FILAS_EXPORTACION);
    const nombre = reporte === 'domicilios' ? nombreArchivoSeguro('reporte', reporte, opciones.mes.mes) : nombreArchivoSeguro('reporte', reporte, opciones.periodo.desde, opciones.periodo.hasta);
    const contenido = await leer(async () => generarCsv(COLUMNAS_FINANCIERAS[reporte], filas));
    return { nombre, contenido, filas: filas.length, auditoria: reporte === 'domicilios' ? { desde: null, hasta: null, mes: opciones.mes.mes } : { desde: opciones.periodo.desde, hasta: opciones.periodo.hasta } };
  }

  async function exportar(actor, reporte, consulta) {
    const { auditoria, ...archivo } = await generarExportacion(actor, reporte, consulta);
    if (registrarExportacion !== undefined) {
      const fecha = instante();
      await leer(() => registrarExportacion({ idUsuario: actor.id_usuario, fecha, detalle: { reporte, desde: auditoria.desde, hasta: auditoria.hasta, filas: archivo.filas, ...(auditoria.mes === undefined ? {} : { mes: auditoria.mes }) } }));
    }
    return archivo;
  }

  async function generarExportacion(actor, reporte, consulta) {
    if (!REPORTES_EXPORTABLES.includes(reporte)) throw noEncontrado();
    const generado = instante();
    const sinPaginacion = PARAMETROS[reporte].filter((clave) => clave !== 'pagina' && clave !== 'limite');
    const parametros = leerParametros(consulta, [...sinPaginacion, 'formato']);
    if (parametros.formato !== 'csv') throw invalida();
    delete parametros.formato;
    if (REPORTES_FINANCIEROS.includes(reporte)) return exportarFinanciero(actor, reporte, parametros, generado);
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
    return { nombre, contenido, filas: filas.length, auditoria: { desde: periodo?.desde ?? null, hasta: periodo?.hasta ?? null } };
  }

  return Object.freeze({ dashboard, pedidosPorEstado, pagos, inventario, movimientos, exportar, ventas: (actor, consulta) => consultarFinanciero('ventas', actor, consulta), productosVendidos: (actor, consulta) => consultarFinanciero('productos-vendidos', actor, consulta), utilidades: (actor, consulta) => consultarFinanciero('utilidades', actor, consulta), iva: (actor, consulta) => consultarFinanciero('iva', actor, consulta), perdidas: (actor, consulta) => consultarFinanciero('perdidas', actor, consulta), domicilios: (actor, consulta) => consultarFinanciero('domicilios', actor, consulta) });
}
