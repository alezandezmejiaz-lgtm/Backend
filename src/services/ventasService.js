import { createHash, randomBytes } from 'node:crypto';
import { ErrorAdministracion } from './administracionService.js';
import { MAXIMO_CENTIMOS, centimosATexto, textoACentimos } from '../utils/centimos.js';
import { esIdentificadorValido } from '../utils/identificador.js';
import { estaAbierto, interpretarConfiguracionNegocio } from '../utils/horarioNegocio.js';
import { diaEcuadorDe, ivaDeLinea, tarifaACentesimas } from '../utils/iva.js';
import { leerMes, mesActualEcuador } from '../utils/mesCalendario.js';

export const PERMISOS_VENTAS = Object.freeze({ registrar: 'ventas.registrar', consultar: 'ventas.consultar', costos: 'ventas.costos.consultar', anular: 'ventas.anular' });

const ACCION_VENTA = 'registrar_venta';
const MAXIMO_LINEAS = 30;
const MAXIMO_CANTIDAD = 999;
const MAXIMO_INTENTOS = 3;
const ESPERA_REINTENTO_MS = 25;
const FORMATO_CLAVE = /^[A-Za-z0-9_-]{16,64}$/;
const FORMATO_PAGINA = /^[1-9][0-9]{0,8}$/;
const FORMATO_LIMITE = /^[0-9]{1,3}$/;
const ORIGENES = Object.freeze(['pedido', 'presencial']);
const ESTADOS = Object.freeze(['registrada', 'anulada']);
const OPERACIONES_VENTAS = ['leerConfiguracionNegocio', 'leerProductoParaVenta', 'crearVenta', 'crearDetalles', 'crearPago', 'leerVenta', 'listarVentas', 'bloquearVenta', 'leerLineasVenta', 'anularVenta'];
const ACCION_ANULACION = 'anular_venta';
const MAXIMO_MOTIVO = 255;
const CONTROL = /\p{Cc}/u;
const OPERACIONES_INVENTARIO = ['bloquearInventario', 'actualizarStock', 'crearMovimiento', 'buscarPorClave'];

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');
const huella = (valor) => createHash('sha256').update(valor, 'utf8').digest('hex');
const compararIds = (a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);

export function numeroVentaPresencial(fecha) {
  return `VP-${diaEcuadorDe(fecha).replaceAll('-', '')}-${randomBytes(5).toString('hex').toUpperCase()}`;
}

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

function leerLinea(linea) {
  const claves = clavesDe(linea);
  if (claves === null || claves.length !== 2 || !claves.includes('id_producto') || !claves.includes('cantidad')) throw invalida();
  if (!esIdentificadorValido(linea.id_producto) || !Number.isSafeInteger(linea.cantidad) || linea.cantidad < 1 || linea.cantidad > MAXIMO_CANTIDAD) throw invalida();
  return { id_producto: linea.id_producto, cantidad: linea.cantidad };
}

function leerCuerpoVenta(cuerpo) {
  const claves = clavesDe(cuerpo);
  if (claves === null || !claves.every((clave) => ['lineas', 'edad_verificada', 'metodo_pago'].includes(clave)) || !claves.includes('lineas') || !claves.includes('metodo_pago')) throw invalida();
  if (cuerpo.metodo_pago !== 'efectivo') throw invalida();
  if (cuerpo.edad_verificada !== undefined && typeof cuerpo.edad_verificada !== 'boolean') throw invalida();
  if (!Array.isArray(cuerpo.lineas) || cuerpo.lineas.length < 1 || cuerpo.lineas.length > MAXIMO_LINEAS) throw invalida();
  const lineas = cuerpo.lineas.map(leerLinea);
  if (new Set(lineas.map((l) => l.id_producto)).size !== lineas.length) throw invalida();
  return { lineas: lineas.sort((a, b) => compararIds(a.id_producto, b.id_producto)), edadVerificada: cuerpo.edad_verificada === true };
}

function leerMotivo(cuerpo) {
  const claves = clavesDe(cuerpo);
  if (claves === null || claves.length !== 1 || claves[0] !== 'motivo') throw invalida();
  const { motivo } = cuerpo;
  if (typeof motivo !== 'string' || !motivo.isWellFormed() || CONTROL.test(motivo) || motivo.trim() === '' || Array.from(motivo.trim()).length > MAXIMO_MOTIVO) throw invalida();
  return motivo.trim();
}

function leerConsultaVentas(consulta) {
  if (consulta === null || typeof consulta !== 'object') throw invalida();
  const claves = Object.keys(consulta);
  if (!claves.every((clave) => ['mes', 'origen', 'estado', 'pagina', 'limite'].includes(clave) && typeof consulta[clave] === 'string')) throw invalida();
  const { mes, origen, estado, pagina, limite } = consulta;
  if (mes !== undefined && leerMes(mes) === null) throw invalida();
  if (origen !== undefined && !ORIGENES.includes(origen)) throw invalida();
  if (estado !== undefined && !ESTADOS.includes(estado)) throw invalida();
  if (pagina !== undefined && !FORMATO_PAGINA.test(pagina)) throw invalida();
  if (limite !== undefined && (!FORMATO_LIMITE.test(limite) || Number(limite) < 1 || Number(limite) > 50)) throw invalida();
  return { mes, origen, estado, pagina: pagina === undefined ? 1 : Number(pagina), limite: limite === undefined ? 20 : Number(limite) };
}

export function crearVentasService({ repositorio, inventario, leerTarifaIva, autorizarPermisos, enTransaccion, crearAuditoria, ahora = () => new Date(), esperar = (ms) => new Promise((resolver) => { setTimeout(resolver, ms); }), generarNumero = numeroVentaPresencial } = {}) {
  const completo = OPERACIONES_VENTAS.every((nombre) => typeof repositorio?.[nombre] === 'function')
    && OPERACIONES_INVENTARIO.every((nombre) => typeof inventario?.[nombre] === 'function')
    && [autorizarPermisos, enTransaccion, crearAuditoria, ahora, esperar, generarNumero].every((operacion) => typeof operacion === 'function')
    && (leerTarifaIva === undefined || typeof leerTarifaIva === 'function');
  if (!completo) throw new TypeError('Dependencias de ventas incompletas.');

  const reintentable = (error) => ['interbloqueo', 'espera_bloqueo', 'duplicado'].includes(error?.codigo) || [error?.original?.errno, error?.parent?.errno, error?.errno].some((errno) => errno === 1213 || errno === 1205);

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

  async function leer(trabajo) {
    try {
      return await trabajo();
    } catch (error) {
      if (error instanceof ErrorAdministracion) throw error;
      throw noDisponible();
    }
  }

  async function leerTarifa(fecha, t) {
    if (leerTarifaIva === undefined) return null;
    const tarifa = await leerTarifaIva(diaEcuadorDe(fecha), t);
    if (tarifa === null || tarifa === undefined) return null;
    if (typeof tarifa !== 'object' || tarifaACentesimas(tarifa.tarifa) === null) throw noDisponible();
    return tarifa;
  }

  const comprobante = (venta, repetida) => ({
    id_venta: venta.id_venta,
    numero_venta: venta.numero_venta,
    fecha: venta.fecha,
    lineas: venta.lineas.map(({ id_producto, cantidad, precio_unitario, subtotal }) => ({ id_producto, cantidad, precio_unitario, subtotal })),
    total: venta.total,
    repetida
  });

  async function exigirNegocioAbierto(segundos) {
    const negocio = interpretarConfiguracionNegocio(await leer(() => repositorio.leerConfiguracionNegocio()));
    if (negocio === null || !estaAbierto(negocio.horario, segundos)) throw new ErrorAdministracion(409, 'fuera_de_horario');
  }

  async function registrarVenta(actor, cuerpo, claveIdempotencia) {
    exigirActor(actor);
    const datos = leerCuerpoVenta(cuerpo);
    if (claveIdempotencia !== undefined && !(typeof claveIdempotencia === 'string' && FORMATO_CLAVE.test(claveIdempotencia))) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_VENTAS.registrar]);
    if (!datos.edadVerificada) throw new ErrorAdministracion(422, 'edad_no_verificada');
    const segundos = Math.floor(instante().getTime() / 1000);
    await exigirNegocioAbierto(segundos);
    const claveHuella = claveIdempotencia === undefined ? undefined : huella(claveIdempotencia);
    const cuerpoHuella = huella(JSON.stringify(datos.lineas.map((l) => [l.id_producto, l.cantidad])));
    return transaccionar(async (t) => {
      const fecha = new Date(segundos * 1000);
      const existencias = new Map();
      for (const { id_producto: idProducto } of datos.lineas) {
        const stock = await inventario.bloquearInventario(idProducto, t);
        if (stock === null) throw new ErrorAdministracion(409, 'producto_no_disponible');
        existencias.set(idProducto, stock.stock_actual);
      }
      if (claveHuella !== undefined) {
        const previo = await inventario.buscarPorClave({ idUsuario: actor.id_usuario, accion: ACCION_VENTA, huella: claveHuella }, t);
        if (previo !== null) {
          if (previo.cuerpo_huella !== cuerpoHuella) throw new ErrorAdministracion(409, 'clave_idempotencia_reutilizada');
          if (!esIdentificadorValido(previo.id_venta)) throw new TypeError('Auditoría inconsistente.');
          const guardada = await repositorio.leerVenta({ idVenta: previo.id_venta }, t);
          if (guardada === null) throw new TypeError('Venta inconsistente.');
          return comprobante(guardada, true);
        }
      }
      const tarifa = await leerTarifa(fecha, t);
      const lineas = [];
      let total = 0n;
      for (const { id_producto: idProducto, cantidad } of datos.lineas) {
        const producto = await repositorio.leerProductoParaVenta(idProducto, t);
        if (producto === null) throw new ErrorAdministracion(409, 'producto_no_disponible');
        if (existencias.get(idProducto) < cantidad) throw new ErrorAdministracion(409, 'stock_insuficiente');
        const subtotal = BigInt(cantidad) * textoACentimos(producto.precio);
        if (subtotal > MAXIMO_CENTIMOS) throw new ErrorAdministracion(409, 'total_no_valido');
        total += subtotal;
        const subtotalTexto = centimosATexto(subtotal);
        const iva = ivaDeLinea(subtotalTexto, tarifa);
        lineas.push({ id_producto: idProducto, cantidad, precio_unitario: producto.precio, subtotal: subtotalTexto, costo_unitario: producto.costo_adquisicion ?? null, iva_tarifa: iva.iva_tarifa ?? null, iva_monto: iva.iva_monto ?? null });
      }
      if (total <= 0n || total > MAXIMO_CENTIMOS) throw new ErrorAdministracion(409, 'total_no_valido');
      for (const { id_producto: idProducto, cantidad } of datos.lineas) {
        if ((await inventario.actualizarStock({ idProducto, cambio: -cantidad, fecha }, t)) !== 1) throw new ErrorAdministracion(409, 'stock_insuficiente');
      }
      const numeroVenta = generarNumero(fecha);
      const totalTexto = centimosATexto(total);
      const { id_venta: idVenta } = await repositorio.crearVenta({ idPedido: null, idUsuarioRegistro: actor.id_usuario, numeroVenta, fecha, total: totalTexto }, t);
      await repositorio.crearDetalles({ idVenta, lineas, fecha }, t);
      for (const { id_producto: idProducto, cantidad } of datos.lineas) {
        await inventario.crearMovimiento({ id_producto: idProducto, id_usuario: actor.id_usuario, tipo: 'venta', cantidad_cambio: -cantidad, motivo: 'venta_presencial', referencia_tipo: 'venta', referencia_id: idVenta, fecha }, t);
      }
      await repositorio.crearPago({ idVenta, monto: totalTexto, fecha, idVerificador: actor.id_usuario }, t);
      const detalle = { resultado: 'exito', id_venta: idVenta, numero_venta: numeroVenta, total: totalTexto, productos: datos.lineas.map(({ id_producto, cantidad }) => ({ id_producto, cantidad })) };
      if (claveHuella !== undefined) Object.assign(detalle, { clave_huella: claveHuella, cuerpo_huella: cuerpoHuella });
      await crearAuditoria({ id_usuario: actor.id_usuario, accion: ACCION_VENTA, entidad: 'ventas', id_registro: idVenta, fecha, detalle, created_at: fecha, updated_at: fecha }, t);
      return comprobante({ id_venta: idVenta, numero_venta: numeroVenta, fecha: fecha.toISOString(), lineas, total: totalTexto }, false);
    });
  }

  async function listarVentas(actor, consulta) {
    exigirActor(actor);
    const filtros = leerConsultaVentas(consulta);
    await autorizarPermisos(actor, [PERMISOS_VENTAS.consultar]);
    const mes = leerMes(filtros.mes ?? mesActualEcuador(instante()));
    if (mes === null) throw invalida();
    const { filas, total, valorTotal } = await leer(() => repositorio.listarVentas({ inicio: mes.inicio, fin: mes.fin, origen: filtros.origen, estado: filtros.estado, pagina: filtros.pagina, limite: filtros.limite }));
    return { mes: mes.mes, datos: filas, paginacion: { pagina: filtros.pagina, limite: filtros.limite, total }, total_mes: { registros: total, total: valorTotal } };
  }

  async function tieneCostos(actor) {
    try {
      await autorizarPermisos(actor, [PERMISOS_VENTAS.costos]);
      return true;
    } catch (error) {
      if (error?.estado === 403) return false;
      throw error;
    }
  }

  async function obtenerVenta(actor, idVenta) {
    exigirActor(actor);
    if (!esIdentificadorValido(idVenta)) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_VENTAS.consultar]);
    const conCosto = await tieneCostos(actor);
    const venta = await leer(() => repositorio.leerVenta({ idVenta, conCosto }));
    if (venta === null) throw new ErrorAdministracion(404, 'no_encontrado');
    return { venta };
  }

  async function anularVenta(actor, idVenta, cuerpo, claveIdempotencia) {
    exigirActor(actor);
    if (!esIdentificadorValido(idVenta)) throw invalida();
    const motivo = leerMotivo(cuerpo);
    if (claveIdempotencia !== undefined && !(typeof claveIdempotencia === 'string' && FORMATO_CLAVE.test(claveIdempotencia))) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_VENTAS.anular]);
    const claveHuella = claveIdempotencia === undefined ? undefined : huella(claveIdempotencia);
    const cuerpoHuella = huella(JSON.stringify([idVenta, motivo]));
    return transaccionar(async (t) => {
      const fecha = instante();
      const venta = await repositorio.bloquearVenta(idVenta, t);
      if (venta === null) throw new ErrorAdministracion(404, 'no_encontrado');
      const presencial = venta.id_pedido === null;
      const respuesta = (idempotente, stockDevuelto) => ({ id_venta: venta.id_venta, numero_venta: venta.numero_venta, estado: 'anulada', origen: presencial ? 'presencial' : 'pedido', stock_devuelto: stockDevuelto, idempotente });
      if (claveHuella !== undefined) {
        const previo = await inventario.buscarPorClave({ idUsuario: actor.id_usuario, accion: ACCION_ANULACION, huella: claveHuella }, t);
        if (previo !== null && previo.cuerpo_huella !== cuerpoHuella) throw new ErrorAdministracion(409, 'clave_idempotencia_reutilizada');
      }
      if (venta.estado === 'anulada') return respuesta(true, presencial);
      if (venta.estado !== 'registrada') throw new ErrorAdministracion(409, 'venta_no_anulable');
      const cantidades = new Map();
      if (presencial) {
        for (const linea of await repositorio.leerLineasVenta(idVenta, t)) cantidades.set(linea.id_producto, (cantidades.get(linea.id_producto) ?? 0) + linea.cantidad);
      }
      const productos = [...cantidades].sort(([a], [b]) => compararIds(a, b));
      for (const [idProducto] of productos) {
        if ((await inventario.bloquearInventario(idProducto, t)) === null) throw noDisponible();
      }
      if ((await repositorio.anularVenta({ idVenta, fecha }, t)) !== 1) throw new ErrorAdministracion(409, 'estado_cambiado');
      for (const [idProducto, cantidad] of productos) {
        if ((await inventario.actualizarStock({ idProducto, cambio: cantidad, fecha }, t)) !== 1) throw new ErrorAdministracion(409, 'stock_maximo_excedido');
      }
      for (const [idProducto, cantidad] of productos) {
        await inventario.crearMovimiento({ id_producto: idProducto, id_usuario: actor.id_usuario, tipo: 'reversion', cantidad_cambio: cantidad, motivo: 'anulacion', referencia_tipo: 'venta', referencia_id: idVenta, fecha }, t);
      }
      const detalle = { resultado: 'exito', id_venta: idVenta, numero_venta: venta.numero_venta, origen: presencial ? 'presencial' : 'pedido', stock_devuelto: presencial, con_motivo: true, productos: productos.map(([id_producto, cantidad]) => ({ id_producto, cantidad })) };
      if (claveHuella !== undefined) Object.assign(detalle, { clave_huella: claveHuella, cuerpo_huella: cuerpoHuella });
      await crearAuditoria({ id_usuario: actor.id_usuario, accion: ACCION_ANULACION, entidad: 'ventas', id_registro: idVenta, fecha, detalle, created_at: fecha, updated_at: fecha }, t);
      return respuesta(false, presencial);
    });
  }

  return Object.freeze({ registrarVenta, listarVentas, obtenerVenta, anularVenta });
}
