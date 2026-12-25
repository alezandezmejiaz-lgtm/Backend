import { createHash } from 'node:crypto';
import { ErrorAdministracion } from './administracionService.js';
import { esIdentificadorValido } from '../utils/identificador.js';
import { MAXIMO_CENTIMOS, centimosATexto, textoACentimos } from '../utils/centimos.js';
import { leerMes, mesActualEcuador } from '../utils/mesCalendario.js';

export const PERMISOS_INVENTARIO = Object.freeze({
  consultar: 'inventario.consultar',
  entrada: 'inventario.entrada',
  salida: 'inventario.salida',
  ajustar: 'inventario.ajustar',
  minimo: 'inventario.minimo',
  perdidas: 'inventario.perdidas'
});

export const CAUSAS_PERDIDA = Object.freeze(['danado', 'roto', 'caducado']);
const MAXIMO_OBSERVACION = 200;
const ACCION_PERDIDA = 'registrar_perdida';
const REFERENCIA_PERDIDA = 'perdida';

const MAXIMO_OPERACION = 1000000;
const MAXIMO_INT = 2147483647;
const MAXIMO_INTENTOS = 3;
const ESPERA_REINTENTO_MS = 25;
const ESTADOS = Object.freeze(['agotado', 'bajo_minimo', 'disponible']);
const TIPOS_MOVIMIENTO = Object.freeze(['entrada', 'salida', 'ajuste', 'venta', 'reversion']);
const FORMATO_PAGINA = /^[1-9][0-9]{0,8}$/;
const FORMATO_LIMITE = /^[0-9]{1,3}$/;
const FORMATO_CLAVE = /^[A-Za-z0-9_-]{16,64}$/;
const CONTROL = /\p{Cc}/u;
const OPERACIONES_REPOSITORIO = ['listarExistencias', 'leerInventario', 'listarMovimientos', 'bloquearInventario', 'actualizarStock', 'actualizarMinimo', 'crearMovimiento', 'buscarPorClave'];
const ERRNO_REINTENTABLES = [1213, 1205];

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noEncontrado = () => new ErrorAdministracion(404, 'no_encontrado');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');
const huella = (valor) => createHash('sha256').update(valor, 'utf8').digest('hex');

export const estadoDe = (stock, minimo) => (stock === 0 ? 'agotado' : stock <= minimo ? 'bajo_minimo' : 'disponible');
const gravedad = (estado) => 2 - ESTADOS.indexOf(estado);

function leerCuerpo(entrada, obligatorios, opcionales = []) {
  try {
    if (entrada === null || typeof entrada !== 'object' || Array.isArray(entrada)) return null;
    const claves = Reflect.ownKeys(entrada);
    if (!obligatorios.every((campo) => claves.includes(campo))) return null;
    if (!claves.every((clave) => obligatorios.includes(clave) || opcionales.includes(clave))) return null;
    return Object.fromEntries(claves.map((clave) => [clave, entrada[clave]]));
  } catch {
    return null;
  }
}

const enteroEnRango = (valor, minimo, maximo) => Number.isSafeInteger(valor) && valor >= minimo && valor <= maximo;
const motivoValido = (valor) => typeof valor === 'string' && valor.isWellFormed() && !CONTROL.test(valor) && valor.trim() !== '' && Array.from(valor).length <= 255;
const identificadorOInvalido = (valor) => { if (!esIdentificadorValido(valor)) throw invalida(); return valor; };

function leerConsulta(consulta, permitidas) {
  if (consulta === null || typeof consulta !== 'object') throw invalida();
  const claves = Object.keys(consulta);
  if (!claves.every((clave) => permitidas.includes(clave) && typeof consulta[clave] === 'string')) throw invalida();
  const { estado, tipo, pagina, limite, q } = consulta;
  if (estado !== undefined && !ESTADOS.includes(estado)) throw invalida();
  if (tipo !== undefined && !TIPOS_MOVIMIENTO.includes(tipo)) throw invalida();
  if (pagina !== undefined && !FORMATO_PAGINA.test(pagina)) throw invalida();
  if (limite !== undefined && (!FORMATO_LIMITE.test(limite) || Number(limite) < 1 || Number(limite) > 100)) throw invalida();
  if (q !== undefined && (!q.isWellFormed() || CONTROL.test(q) || Array.from(q).length < 1 || Array.from(q).length > 100)) throw invalida();
  return { estado, tipo, q, pagina: pagina === undefined ? 1 : Number(pagina), limite: limite === undefined ? 20 : Number(limite) };
}

function leerConsultaPerdidas(consulta) {
  if (consulta === null || typeof consulta !== 'object') throw invalida();
  const claves = Object.keys(consulta);
  if (!claves.every((clave) => ['mes', 'producto', 'pagina', 'limite'].includes(clave) && typeof consulta[clave] === 'string')) throw invalida();
  const { mes, producto, pagina, limite } = consulta;
  if (mes !== undefined && leerMes(mes) === null) throw invalida();
  if (producto !== undefined && !esIdentificadorValido(producto)) throw invalida();
  if (pagina !== undefined && !FORMATO_PAGINA.test(pagina)) throw invalida();
  if (limite !== undefined && (!FORMATO_LIMITE.test(limite) || Number(limite) < 1 || Number(limite) > 50)) throw invalida();
  return { mes, producto, pagina: pagina === undefined ? 1 : Number(pagina), limite: limite === undefined ? 20 : Number(limite) };
}

function leerMovimiento(entrada, tipo) {
  const ajuste = tipo === 'ajuste';
  const campo = ajuste ? 'cambio' : 'cantidad';
  const cuerpo = leerCuerpo(entrada, ajuste ? ['cambio', 'motivo'] : ['cantidad'], ajuste ? ['clave_idempotencia'] : ['motivo', 'clave_idempotencia']);
  if (cuerpo === null) throw invalida();
  const valor = cuerpo[campo];
  const valido = ajuste ? Number.isSafeInteger(valor) && valor !== 0 && Math.abs(valor) <= MAXIMO_OPERACION : enteroEnRango(valor, 1, MAXIMO_OPERACION);
  if (!valido) throw invalida();
  if (cuerpo.motivo !== undefined && !motivoValido(cuerpo.motivo)) throw invalida();
  if (cuerpo.clave_idempotencia !== undefined && !(typeof cuerpo.clave_idempotencia === 'string' && FORMATO_CLAVE.test(cuerpo.clave_idempotencia))) throw invalida();
  return { cambio: tipo === 'salida' ? -valor : valor, motivo: cuerpo.motivo, clave: cuerpo.clave_idempotencia };
}

export function crearInventarioService({ repositorio, autorizarPermisos, enTransaccion, crearAuditoria, ahora = () => new Date(), esperar = (ms) => new Promise((resolver) => setTimeout(resolver, ms)) } = {}) {
  const completo = OPERACIONES_REPOSITORIO.every((nombre) => typeof repositorio?.[nombre] === 'function')
    && [autorizarPermisos, enTransaccion, crearAuditoria, ahora, esperar].every((operacion) => typeof operacion === 'function');
  if (!completo) throw new TypeError('Dependencias de inventario incompletas.');

  const esReintentable = (error) => ['interbloqueo', 'espera_bloqueo'].includes(error?.codigo)
    || [error?.original?.errno, error?.parent?.errno, error?.errno].some((errno) => ERRNO_REINTENTABLES.includes(errno));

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

  async function leer(trabajo) {
    try {
      return await trabajo();
    } catch (error) {
      if (error instanceof ErrorAdministracion) throw error;
      throw noDisponible();
    }
  }

  const auditoria = (actor, accion, idProducto, detalle, fecha, t) => crearAuditoria({ id_usuario: actor.id_usuario, accion, entidad: 'inventarios', id_registro: idProducto, fecha, detalle, created_at: fecha }, t);

  async function listarExistencias(actor, consulta) {
    const filtros = leerConsulta(consulta, ['estado', 'q', 'pagina', 'limite']);
    await autorizarPermisos(actor, [PERMISOS_INVENTARIO.consultar]);
    const { filas, total } = await leer(() => repositorio.listarExistencias({ estado: filtros.estado, q: filtros.q, pagina: filtros.pagina, limite: filtros.limite }));
    return { existencias: filas, pagina: filtros.pagina, limite: filtros.limite, total };
  }

  async function listarMovimientos(actor, idProducto, consulta) {
    identificadorOInvalido(idProducto);
    const filtros = leerConsulta(consulta, ['tipo', 'pagina', 'limite']);
    await autorizarPermisos(actor, [PERMISOS_INVENTARIO.consultar]);
    const inventario = await leer(() => repositorio.leerInventario(idProducto));
    if (inventario === null) throw noEncontrado();
    const { filas, total } = await leer(() => repositorio.listarMovimientos({ idProducto, tipo: filtros.tipo, pagina: filtros.pagina, limite: filtros.limite }));
    return { id_producto: idProducto, movimientos: filas, pagina: filtros.pagina, limite: filtros.limite, total };
  }

  async function registrarMovimiento(actor, idProducto, entrada, tipo) {
    identificadorOInvalido(idProducto);
    const { cambio, motivo, clave } = leerMovimiento(entrada, tipo);
    await autorizarPermisos(actor, [PERMISOS_INVENTARIO[tipo === 'ajuste' ? 'ajustar' : tipo]]);
    const accion = `inventario_${tipo}`;
    const claveHuella = clave === undefined ? undefined : huella(clave);
    const cuerpoHuella = huella(JSON.stringify([idProducto, tipo, cambio, motivo ?? null]));
    return transaccionar(async (t) => {
      const inventario = await repositorio.bloquearInventario(idProducto, t);
      if (inventario === null) throw noEncontrado();
      if (claveHuella !== undefined) {
        const previo = await repositorio.buscarPorClave({ idUsuario: actor.id_usuario, accion, huella: claveHuella }, t);
        if (previo !== null) {
          if (previo.cuerpo_huella !== cuerpoHuella) throw new ErrorAdministracion(409, 'clave_idempotencia_reutilizada');
          if (![previo.cantidad_cambio, previo.stock_anterior, previo.stock_nuevo].every(Number.isSafeInteger) || !esIdentificadorValido(previo.id_movimiento)) throw new TypeError('Auditoría inconsistente.');
          return { id_movimiento: previo.id_movimiento, id_producto: idProducto, tipo, cantidad_cambio: previo.cantidad_cambio, stock_anterior: previo.stock_anterior, stock_actual: previo.stock_nuevo, stock_minimo: inventario.stock_minimo, estado: estadoDe(previo.stock_nuevo, inventario.stock_minimo), repetida: true };
        }
      }
      const nuevo = inventario.stock_actual + cambio;
      if (nuevo > MAXIMO_INT) throw new ErrorAdministracion(409, 'stock_maximo_excedido');
      if (nuevo < 0) throw new ErrorAdministracion(409, 'stock_insuficiente');
      const fecha = ahora();
      if ((await repositorio.actualizarStock({ idProducto, cambio, fecha }, t)) !== 1) throw new ErrorAdministracion(409, cambio < 0 ? 'stock_insuficiente' : 'stock_maximo_excedido');
      const { id_movimiento } = await repositorio.crearMovimiento({ id_producto: idProducto, id_usuario: actor.id_usuario, tipo, cantidad_cambio: cambio, motivo: motivo ?? null, referencia_tipo: null, referencia_id: null, fecha }, t);
      const detalle = { resultado: 'exito', id_movimiento, cantidad_cambio: cambio, stock_anterior: inventario.stock_actual, stock_nuevo: nuevo };
      if (claveHuella !== undefined) Object.assign(detalle, { clave_huella: claveHuella, cuerpo_huella: cuerpoHuella });
      await auditoria(actor, accion, idProducto, detalle, fecha, t);
      return { id_movimiento, id_producto: idProducto, tipo, cantidad_cambio: cambio, stock_anterior: inventario.stock_actual, stock_actual: nuevo, stock_minimo: inventario.stock_minimo, estado: estadoDe(nuevo, inventario.stock_minimo), repetida: false };
    });
  }

  async function registrarPerdida(actor, entrada, claveIdempotencia) {
    const cuerpo = leerCuerpo(entrada, ['id_producto', 'causa', 'cantidad'], ['observacion']);
    if (cuerpo === null || !esIdentificadorValido(cuerpo.id_producto) || !CAUSAS_PERDIDA.includes(cuerpo.causa) || !enteroEnRango(cuerpo.cantidad, 1, MAXIMO_OPERACION)) throw invalida();
    if (cuerpo.observacion !== undefined && !(typeof cuerpo.observacion === 'string' && cuerpo.observacion.isWellFormed() && !CONTROL.test(cuerpo.observacion) && cuerpo.observacion.trim() !== '' && Array.from(cuerpo.observacion).length <= MAXIMO_OBSERVACION)) throw invalida();
    if (claveIdempotencia !== undefined && !(typeof claveIdempotencia === 'string' && FORMATO_CLAVE.test(claveIdempotencia))) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_INVENTARIO.perdidas]);
    const { id_producto: idProducto, causa, cantidad, observacion } = cuerpo;
    const claveHuella = claveIdempotencia === undefined ? undefined : huella(claveIdempotencia);
    const cuerpoHuella = huella(JSON.stringify([idProducto, 'perdida', causa, cantidad, observacion ?? null]));
    return transaccionar(async (t) => {
      const inventario = await repositorio.bloquearInventario(idProducto, t);
      if (inventario === null) throw noEncontrado();
      if (claveHuella !== undefined) {
        const previo = await repositorio.buscarPorClave({ idUsuario: actor.id_usuario, accion: ACCION_PERDIDA, huella: claveHuella }, t);
        if (previo !== null) {
          if (previo.cuerpo_huella !== cuerpoHuella) throw new ErrorAdministracion(409, 'clave_idempotencia_reutilizada');
          if (![previo.cantidad_cambio, previo.stock_anterior, previo.stock_nuevo].every(Number.isSafeInteger) || !esIdentificadorValido(previo.id_movimiento)) throw new TypeError('Auditoría inconsistente.');
          return { id_movimiento: previo.id_movimiento, id_producto: idProducto, tipo: 'salida', causa, cantidad, cantidad_cambio: previo.cantidad_cambio, stock_anterior: previo.stock_anterior, stock_actual: previo.stock_nuevo, stock_minimo: inventario.stock_minimo, estado: estadoDe(previo.stock_nuevo, inventario.stock_minimo), repetida: true, valorada: previo.valorada === true, ...(previo.valorada === true ? { costo_unitario: previo.costo_unitario, valor_perdida: previo.valor_perdida } : {}) };
        }
      }
      let valoracion = null;
      if (typeof repositorio.leerCostoProducto === 'function' && typeof repositorio.crearPerdidaValorada === 'function') {
        const costo = await repositorio.leerCostoProducto(idProducto, t);
        if (costo !== null && costo !== undefined) {
          const centimos = textoACentimos(costo);
          if (centimos === null) throw new TypeError('Costo inconsistente.');
          const valor = BigInt(cantidad) * centimos;
          if (valor > MAXIMO_CENTIMOS) throw new ErrorAdministracion(409, 'valor_perdida_excedido');
          valoracion = { costo_unitario: centimosATexto(centimos), valor_perdida: centimosATexto(valor) };
        }
      }
      const cambio = -cantidad;
      const nuevo = inventario.stock_actual + cambio;
      if (nuevo < 0) throw new ErrorAdministracion(409, 'stock_insuficiente');
      const fecha = ahora();
      if ((await repositorio.actualizarStock({ idProducto, cambio, fecha }, t)) !== 1) throw new ErrorAdministracion(409, 'stock_insuficiente');
      const { id_movimiento } = await repositorio.crearMovimiento({ id_producto: idProducto, id_usuario: actor.id_usuario, tipo: 'salida', cantidad_cambio: cambio, motivo: `perdida:${causa}`, referencia_tipo: REFERENCIA_PERDIDA, referencia_id: null, fecha }, t);
      if (valoracion !== null) await repositorio.crearPerdidaValorada({ idMovimiento: id_movimiento, idProducto, idUsuario: actor.id_usuario, causa, cantidad, costoUnitario: valoracion.costo_unitario, valorPerdida: valoracion.valor_perdida, observacion: observacion ?? null, fecha }, t);
      const detalle = { resultado: 'exito', id_movimiento, id_producto: idProducto, causa, cantidad, cantidad_cambio: cambio, stock_anterior: inventario.stock_actual, stock_nuevo: nuevo };
      if (observacion !== undefined) detalle.observacion = observacion;
      Object.assign(detalle, valoracion === null ? { valorada: false } : { valorada: true, ...valoracion });
      if (claveHuella !== undefined) Object.assign(detalle, { clave_huella: claveHuella, cuerpo_huella: cuerpoHuella });
      await auditoria(actor, ACCION_PERDIDA, idProducto, detalle, fecha, t);
      return { id_movimiento, id_producto: idProducto, tipo: 'salida', causa, cantidad, cantidad_cambio: cambio, stock_anterior: inventario.stock_actual, stock_actual: nuevo, stock_minimo: inventario.stock_minimo, estado: estadoDe(nuevo, inventario.stock_minimo), repetida: false, valorada: valoracion !== null, ...(valoracion ?? {}) };
    });
  }

  async function listarPerdidas(actor, consulta) {
    const filtros = leerConsultaPerdidas(consulta);
    await autorizarPermisos(actor, [PERMISOS_INVENTARIO.perdidas]);
    if (typeof repositorio.listarPerdidas !== 'function') throw noDisponible();
    const mes = leerMes(filtros.mes ?? mesActualEcuador(ahora()));
    if (mes === null) throw invalida();
    const { filas, total, valorTotal } = await leer(() => repositorio.listarPerdidas({ inicio: mes.inicio, fin: mes.fin, idProducto: filtros.producto, pagina: filtros.pagina, limite: filtros.limite }));
    return { mes: mes.mes, datos: filas, paginacion: { pagina: filtros.pagina, limite: filtros.limite, total }, total_mes: { registros: total, valor_perdida: valorTotal } };
  }

  async function definirMinimo(actor, idProducto, entrada) {
    identificadorOInvalido(idProducto);
    const cuerpo = leerCuerpo(entrada, ['stock_minimo']);
    if (cuerpo === null || !enteroEnRango(cuerpo.stock_minimo, 0, MAXIMO_OPERACION)) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_INVENTARIO.minimo]);
    return transaccionar(async (t) => {
      const inventario = await repositorio.bloquearInventario(idProducto, t);
      if (inventario === null) throw noEncontrado();
      const minimo = cuerpo.stock_minimo;
      const antes = estadoDe(inventario.stock_actual, inventario.stock_minimo);
      const despues = estadoDe(inventario.stock_actual, minimo);
      if (minimo === inventario.stock_minimo) return { id_producto: idProducto, stock_minimo: minimo, stock_actual: inventario.stock_actual, estado: despues, cambio: false, alerta: false };
      const fecha = ahora();
      if ((await repositorio.actualizarMinimo({ idProducto, minimo, fecha }, t)) !== 1) throw noDisponible();
      await auditoria(actor, 'inventario_minimo_definido', idProducto, { resultado: 'exito', minimo_anterior: inventario.stock_minimo, minimo_nuevo: minimo }, fecha, t);
      return { id_producto: idProducto, stock_minimo: minimo, stock_actual: inventario.stock_actual, estado: despues, cambio: true, alerta: gravedad(despues) > gravedad(antes) };
    });
  }

  return Object.freeze({
    listarExistencias,
    listarMovimientos,
    registrarEntrada: (actor, idProducto, entrada) => registrarMovimiento(actor, idProducto, entrada, 'entrada'),
    registrarSalida: (actor, idProducto, entrada) => registrarMovimiento(actor, idProducto, entrada, 'salida'),
    registrarAjuste: (actor, idProducto, entrada) => registrarMovimiento(actor, idProducto, entrada, 'ajuste'),
    registrarPerdida,
    listarPerdidas,
    definirMinimo
  });
}
