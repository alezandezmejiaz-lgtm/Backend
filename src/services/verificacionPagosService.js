import { ErrorAdministracion } from './administracionService.js';
import { TIPOS_COMPROBANTE, detectarTipoComprobante } from './comprobanteAlmacenService.js';
import { esIdentificadorValido } from '../utils/identificador.js';

export const PERMISOS_VERIFICACION_PAGOS = Object.freeze({ consultar: 'pagos.consultar', verificar: 'pagos.verificar', datosCliente: 'pagos.datos_cliente' });
export const MOTIVO_PAGO_APROBADO = 'pago_banca_movil_aprobado';
export const MOTIVO_PAGO_RECHAZADO = 'pago_banca_movil_rechazado';

const INTENTOS_PROVISIONALES = 3;
const MAXIMO_MOTIVO = 255;
const CONTROL = /\p{Cc}/u;
const FORMATO_PAGINA = /^[1-9][0-9]{0,5}$/;
const FORMATO_LIMITE = /^[1-9][0-9]{0,2}$/;
const PAGINA_MAXIMA = 100000;
const VERIFICACIONES = Object.freeze(['ingreso_verificado', 'importe_verificado', 'cuenta_destino_verificada', 'sin_duplicidad_verificada']);
const OPERACIONES_REPOSITORIO = ['listarEnVerificacion', 'leerDetalle', 'leerComprobantePorPago', 'leerComprobanteDePedido', 'leerPago', 'bloquearPago', 'decidirPago'];
const OPERACIONES_PEDIDOS = ['bloquearPedido', 'crearHistorial', 'crearAuditoria', 'crearNotificaciones'];
const REGLAS = Object.freeze({
  aprobacion: { destino: 'confirmado', motivo: MOTIVO_PAGO_APROBADO, accion: 'aprobar_pago_banca_movil', titulo: 'Pago confirmado', tipo: 'pago_confirmado' },
  rechazo: { destino: 'rechazado', motivo: MOTIVO_PAGO_RECHAZADO, accion: 'rechazar_pago_banca_movil', titulo: 'Pago rechazado', tipo: 'pago_rechazado' }
});

const esperarReal = (milisegundos) => new Promise((resolver) => { setTimeout(resolver, milisegundos); });
const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');
const noEncontrado = () => new ErrorAdministracion(404, 'no_encontrado');
const clasificarReintento = (error) => ['interbloqueo', 'espera_bloqueo'].includes(error?.codigo) || [error?.original?.errno, error?.parent?.errno, error?.errno].some((errno) => errno === 1213 || errno === 1205);

function esObjetoPlano(valor) {
  if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) return false;
  const prototipo = Object.getPrototypeOf(valor);
  return prototipo === Object.prototype || prototipo === null;
}

function clavesDe(cuerpo) {
  try {
    return esObjetoPlano(cuerpo) ? Reflect.ownKeys(cuerpo) : null;
  } catch {
    return null;
  }
}

const motivoValido = (valor) => typeof valor === 'string' && valor.isWellFormed() && !CONTROL.test(valor) && valor.trim() !== '' && Array.from(valor).length <= MAXIMO_MOTIVO;

function leerPaginacion(consulta) {
  if (consulta === undefined) return { pagina: 1, limite: 20 };
  if (consulta === null || typeof consulta !== 'object' || Array.isArray(consulta)) throw invalida();
  const claves = Reflect.ownKeys(consulta);
  if (!claves.every((clave) => ['pagina', 'limite'].includes(clave) && typeof consulta[clave] === 'string')) throw invalida();
  let pagina = 1;
  let limite = 20;
  if (claves.includes('pagina')) {
    if (!FORMATO_PAGINA.test(consulta.pagina) || Number(consulta.pagina) > PAGINA_MAXIMA) throw invalida();
    pagina = Number(consulta.pagina);
  }
  if (claves.includes('limite')) {
    if (!FORMATO_LIMITE.test(consulta.limite) || Number(consulta.limite) > 100) throw invalida();
    limite = Number(consulta.limite);
  }
  return { pagina, limite };
}

export function crearVerificacionPagosService({ repositorio, repositorioPedidos, autorizarPermisos, enTransaccion, ahoraSegundos, datosBancarios, comprobantes, notificarPush, maximoIntentos = INTENTOS_PROVISIONALES, esperar = esperarReal, aleatorio = Math.random } = {}) {
  const completo = OPERACIONES_REPOSITORIO.every((nombre) => typeof repositorio?.[nombre] === 'function')
    && OPERACIONES_PEDIDOS.every((nombre) => typeof repositorioPedidos?.[nombre] === 'function')
    && [autorizarPermisos, enTransaccion, ahoraSegundos, esperar, aleatorio].every((operacion) => typeof operacion === 'function')
    && Number.isSafeInteger(maximoIntentos) && maximoIntentos >= 1 && maximoIntentos <= 10
    && (notificarPush === undefined || typeof notificarPush === 'function')
    && (datosBancarios === undefined || typeof datosBancarios.leer === 'function')
    && (comprobantes === undefined || typeof comprobantes.leer === 'function');
  if (!completo) throw new TypeError('Dependencias de verificación de pagos incompletas.');

  function leerReloj() {
    try {
      const ahora = ahoraSegundos();
      if (!Number.isSafeInteger(ahora) || ahora < 0) throw noDisponible();
      return ahora;
    } catch {
      throw noDisponible();
    }
  }

  function exigirActor(actor) {
    if (!esIdentificadorValido(actor?.id_usuario)) throw new ErrorAdministracion(401, 'sesion_no_valida');
  }

  async function leer(trabajo) {
    try {
      return await trabajo();
    } catch (error) {
      if (error instanceof ErrorAdministracion) throw error;
      throw noDisponible();
    }
  }

  async function permitido(actor, permiso) {
    try {
      await autorizarPermisos(actor, [permiso]);
      return true;
    } catch (error) {
      if (error?.estado === 403) return false;
      throw error;
    }
  }

  async function ejecutar(trabajo) {
    const tiempo = { T0: null };
    for (let intento = 1; ; intento += 1) {
      try {
        return await enTransaccion((t) => trabajo(t, tiempo));
      } catch (error) {
        if (error instanceof ErrorAdministracion) throw error;
        if (!clasificarReintento(error)) throw noDisponible();
        if (intento >= maximoIntentos) {
          const agotado = new ErrorAdministracion(503, 'conflicto_concurrencia');
          agotado.retryAfter = 1;
          throw agotado;
        }
        await esperar(50 * intento + Math.floor(aleatorio() * 51));
      }
    }
  }

  async function listar(actor, consulta) {
    exigirActor(actor);
    const { pagina, limite } = leerPaginacion(consulta);
    await autorizarPermisos(actor, [PERMISOS_VERIFICACION_PAGOS.consultar]);
    const conCliente = await permitido(actor, PERMISOS_VERIFICACION_PAGOS.datosCliente);
    const { filas, total } = await leer(() => repositorio.listarEnVerificacion({ pagina, limite, conCliente }));
    return { datos: filas, paginacion: { pagina, limite, total } };
  }

  async function leerCuenta() {
    if (datosBancarios === undefined) return null;
    try {
      return await datosBancarios.leer();
    } catch {
      return null;
    }
  }

  async function detalle(actor, idPago) {
    exigirActor(actor);
    if (!esIdentificadorValido(idPago)) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_VERIFICACION_PAGOS.consultar]);
    const conCliente = await permitido(actor, PERMISOS_VERIFICACION_PAGOS.datosCliente);
    const fila = await leer(() => repositorio.leerDetalle(idPago, { conCliente }));
    if (fila === null || fila.metodo !== 'banca_movil') throw noEncontrado();
    return { ...fila, cuenta_receptora: await leerCuenta() };
  }

  async function abrirArchivo(fila) {
    if (fila === null || comprobantes === undefined) throw noEncontrado();
    const contenido = await leer(() => comprobantes.leer(fila.archivo_url));
    if (contenido === null || contenido === undefined) throw noEncontrado();
    const tipo = detectarTipoComprobante(contenido);
    if (tipo === null) throw noEncontrado();
    const declarado = Object.values(TIPOS_COMPROBANTE).find((candidato) => candidato.mime === fila.tipo_archivo);
    const efectivo = declarado !== undefined && declarado.mime === tipo.mime ? declarado : tipo;
    return { contenido, tipo: efectivo.mime, nombre: `comprobante.${efectivo.extension}` };
  }

  async function comprobante(actor, idPago) {
    exigirActor(actor);
    if (!esIdentificadorValido(idPago)) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_VERIFICACION_PAGOS.consultar]);
    return abrirArchivo(await leer(() => repositorio.leerComprobantePorPago(idPago)));
  }

  async function comprobanteDelTitular(idUsuario, idPedido) {
    if (!esIdentificadorValido(idUsuario)) throw new ErrorAdministracion(401, 'sesion_no_valida');
    if (!esIdentificadorValido(idPedido)) throw invalida();
    return abrirArchivo(await leer(() => repositorio.leerComprobanteDePedido({ idPedido, idUsuario })));
  }

  function avisarPush(tipo, codigo, titular) {
    if (notificarPush === undefined) return;
    Promise.resolve().then(() => notificarPush({ tipo, codigo, destinatarios: [titular] })).catch(() => {});
  }

  async function decidirEnTransaccion(t, tiempo, nombre, idPago, actor) {
    const regla = REGLAS[nombre];
    const previo = await repositorio.leerPago(idPago);
    if (previo === null) throw noEncontrado();
    const pedido = await repositorioPedidos.bloquearPedido(previo.id_pedido, t);
    if (pedido === null) throw noEncontrado();
    const pago = await repositorio.bloquearPago(idPago, t);
    if (pago === null || pago.id_pedido !== previo.id_pedido) throw noEncontrado();
    if (pago.metodo !== 'banca_movil') throw new ErrorAdministracion(409, 'transicion_no_permitida');
    const respuesta = (estado) => ({ id_pago: pago.id_pago, metodo: pago.metodo, estado, monto: pago.monto, pedido: { id_pedido: pedido.id_pedido, codigo: pedido.codigo, estado: pedido.estado } });
    if (pago.estado === regla.destino) return { idempotente: true, pago: respuesta(pago.estado) };
    if (pago.estado !== 'en_verificacion') throw new ErrorAdministracion(409, 'transicion_no_permitida');
    if (regla.destino === 'confirmado' && pedido.estado === 'cancelado') throw new ErrorAdministracion(409, 'transicion_no_permitida');
    if (tiempo.T0 === null) tiempo.T0 = leerReloj();
    const fecha = new Date(tiempo.T0 * 1000);
    if ((await repositorio.decidirPago({ idPago, hacia: regla.destino, idVerificador: actor.id_usuario, fecha }, t)) !== 1) throw new ErrorAdministracion(409, 'estado_cambiado');
    await repositorioPedidos.crearHistorial({ id_pedido: pedido.id_pedido, id_usuario: actor.id_usuario, estado_anterior: pedido.estado, estado_nuevo: pedido.estado, motivo: regla.motivo, fecha_cambio: fecha, created_at: fecha, updated_at: fecha }, t);
    const detalleAuditoria = { pago_anterior: 'en_verificacion', pago_nuevo: regla.destino, id_pedido: pedido.id_pedido, ...(nombre === 'aprobacion' ? { verificaciones: Object.fromEntries(VERIFICACIONES.map((clave) => [clave, true])) } : {}) };
    await repositorioPedidos.crearAuditoria({ id_usuario: actor.id_usuario, accion: regla.accion, entidad: 'pagos', id_registro: pago.id_pago, fecha, detalle: detalleAuditoria, created_at: fecha, updated_at: fecha }, t);
    await repositorioPedidos.crearNotificaciones([{ id_usuario: pedido.id_usuario, titulo: regla.titulo, mensaje: `${regla.titulo} ${pedido.codigo}`, tipo: regla.tipo, leida: false, fecha, created_at: fecha, updated_at: fecha }], t);
    return { idempotente: false, pago: respuesta(regla.destino), titular: pedido.id_usuario, tipo: regla.tipo, codigo: pedido.codigo };
  }

  async function aprobar(actor, idPago, cuerpo) {
    exigirActor(actor);
    if (!esIdentificadorValido(idPago)) throw invalida();
    const claves = cuerpo === undefined ? [] : clavesDe(cuerpo);
    if (claves === null || !claves.every((clave) => VERIFICACIONES.includes(clave))) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_VERIFICACION_PAGOS.verificar]);
    if (!VERIFICACIONES.every((clave) => claves.includes(clave) && cuerpo[clave] === true)) throw new ErrorAdministracion(422, 'verificacion_incompleta');
    const resultado = await ejecutar((t, tiempo) => decidirEnTransaccion(t, tiempo, 'aprobacion', idPago, actor));
    if (!resultado.idempotente) avisarPush(resultado.tipo, resultado.codigo, resultado.titular);
    return { idempotente: resultado.idempotente, pago: resultado.pago };
  }

  async function rechazar(actor, idPago, cuerpo) {
    exigirActor(actor);
    if (!esIdentificadorValido(idPago)) throw invalida();
    const claves = clavesDe(cuerpo);
    if (claves === null || claves.length !== 1 || claves[0] !== 'motivo' || !motivoValido(cuerpo.motivo)) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_VERIFICACION_PAGOS.verificar]);
    const resultado = await ejecutar((t, tiempo) => decidirEnTransaccion(t, tiempo, 'rechazo', idPago, actor));
    if (!resultado.idempotente) avisarPush(resultado.tipo, resultado.codigo, resultado.titular);
    return { idempotente: resultado.idempotente, pago: resultado.pago };
  }

  return Object.freeze({ listar, detalle, comprobante, comprobanteDelTitular, aprobar, rechazar });
}
