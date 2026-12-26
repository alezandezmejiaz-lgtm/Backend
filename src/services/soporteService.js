import { ErrorAdministracion } from './administracionService.js';
import { esIdentificadorValido } from '../utils/identificador.js';
import { leerMes } from '../utils/mesCalendario.js';

export const PERMISOS_SOPORTE = Object.freeze({ consultar: 'soporte.consultar', atender: 'soporte.atender', datosCliente: 'soporte.datos_cliente', asignar: 'soporte.asignar' });
export const ESTADOS_SOPORTE = Object.freeze(['pendiente', 'en_atencion', 'resuelta']);
export const MAXIMO_ASUNTO = 150;
export const MAXIMO_DESCRIPCION = 2000;
export const MAXIMO_MENSAJE = 2000;

const MAXIMO_INTENTOS = 3;
const ESPERA_REINTENTO_MS = 25;
const FORMATO_PAGINA = /^[1-9][0-9]{0,8}$/;
const FORMATO_LIMITE = /^[0-9]{1,3}$/;
const CONTROL = /\p{Cc}/u;
const TRANSICIONES = Object.freeze({ pendiente: ['en_atencion'], en_atencion: ['resuelta'], resuelta: [] });
const OPERACIONES = ['existePedidoPropio', 'listarAdministradoresActivos', 'crearSolicitud', 'bloquearSolicitud', 'actualizarSolicitud', 'crearRespuesta', 'crearNotificaciones', 'listarSolicitudesPropias', 'leerSolicitudPropia', 'leerSolicitudAdmin', 'listarRespuestas', 'listarSolicitudesAdmin', 'listarAsignables', 'leerAsignable', 'asignarSolicitud'];

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noEncontrado = () => new ErrorAdministracion(404, 'no_encontrado');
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

function leerTexto(valor, maximo, permitirSaltos) {
  if (typeof valor !== 'string' || !valor.isWellFormed()) throw invalida();
  const sinSaltos = permitirSaltos ? valor.replace(/[\n\r\t]/g, ' ') : valor;
  if (CONTROL.test(sinSaltos)) throw invalida();
  const limpio = valor.trim();
  if (limpio === '' || Array.from(limpio).length > maximo || valor.length > maximo * 2) throw invalida();
  return limpio;
}

function leerCuerpoCerrado(cuerpo, obligatorias, opcionales = []) {
  const claves = clavesDe(cuerpo);
  if (claves === null || !obligatorias.every((clave) => claves.includes(clave)) || !claves.every((clave) => obligatorias.includes(clave) || opcionales.includes(clave))) throw invalida();
  return cuerpo;
}

function leerSolicitud(cuerpo) {
  const { asunto, descripcion, id_pedido: idPedido } = leerCuerpoCerrado(cuerpo, ['asunto', 'descripcion'], ['id_pedido']);
  const datos = { asunto: leerTexto(asunto, MAXIMO_ASUNTO, false), descripcion: leerTexto(descripcion, MAXIMO_DESCRIPCION, true), idPedido: null };
  if (idPedido !== undefined && idPedido !== null) {
    if (!esIdentificadorValido(idPedido)) throw invalida();
    datos.idPedido = idPedido;
  }
  return datos;
}

const leerMensaje = (cuerpo) => leerTexto(leerCuerpoCerrado(cuerpo, ['mensaje']).mensaje, MAXIMO_MENSAJE, true);

function leerEstadoDestino(cuerpo) {
  const { estado } = leerCuerpoCerrado(cuerpo, ['estado']);
  if (typeof estado !== 'string' || !['en_atencion', 'resuelta'].includes(estado)) throw invalida();
  return estado;
}

const aAsignado = (id, nombre) => (id === null || id === undefined ? null : { id_usuario: id, nombre_completo: nombre ?? null });

function leerAsignado(cuerpo) {
  const { id_asignado: idAsignado } = leerCuerpoCerrado(cuerpo, ['id_asignado']);
  if (!esIdentificadorValido(idAsignado)) throw invalida();
  return idAsignado;
}

function leerConsulta(consulta, permitidas) {
  if (consulta === null || typeof consulta !== 'object' || Array.isArray(consulta)) throw invalida();
  const claves = Object.keys(consulta);
  if (!claves.every((clave) => permitidas.includes(clave) && typeof consulta[clave] === 'string')) throw invalida();
  const { estado, pagina, limite, asignada, mes } = consulta;
  if (estado !== undefined && !ESTADOS_SOPORTE.includes(estado)) throw invalida();
  if (pagina !== undefined && !FORMATO_PAGINA.test(pagina)) throw invalida();
  if (limite !== undefined && (!FORMATO_LIMITE.test(limite) || Number(limite) < 1 || Number(limite) > 50)) throw invalida();
  if (asignada !== undefined && asignada !== 'mi') throw invalida();
  const periodo = mes === undefined ? undefined : leerMes(mes);
  if (periodo === null) throw invalida();
  return { estado, asignada: asignada === 'mi', periodo, pagina: pagina === undefined ? 1 : Number(pagina), limite: limite === undefined ? 20 : Number(limite) };
}

export function crearSoporteService({ repositorio, autorizarPermisos, enTransaccion, crearAuditoria, notificarPush, ahora = () => new Date(), esperar = (ms) => new Promise((resolver) => { setTimeout(resolver, ms); }) } = {}) {
  const completo = OPERACIONES.every((nombre) => typeof repositorio?.[nombre] === 'function')
    && [autorizarPermisos, enTransaccion, crearAuditoria, ahora, esperar].every((operacion) => typeof operacion === 'function')
    && (notificarPush === undefined || typeof notificarPush === 'function');
  if (!completo) throw new TypeError('Dependencias de soporte incompletas.');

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

  async function leer(trabajo) {
    try {
      return await trabajo();
    } catch (error) {
      if (error instanceof ErrorAdministracion) throw error;
      throw noDisponible();
    }
  }

  async function tienePermiso(actor, codigo) {
    try {
      await autorizarPermisos(actor, [codigo]);
      return true;
    } catch (error) {
      if (error?.estado === 403) return false;
      throw error;
    }
  }

  function avisarPush(tipo, destinatarios) {
    if (notificarPush === undefined || destinatarios.length === 0) return;
    Promise.resolve().then(() => notificarPush({ tipo, destinatarios })).catch(() => {});
  }

  const auditar = (actor, accion, idSolicitud, detalle, fecha, t) => crearAuditoria({ id_usuario: actor.id_usuario, accion, entidad: 'solicitudes_soporte', id_registro: idSolicitud, fecha, detalle, created_at: fecha, updated_at: fecha }, t);
  const aviso = (idUsuario, titulo, mensaje, tipo, fecha) => ({ id_usuario: idUsuario, titulo, mensaje, tipo, fecha });

  async function crearSolicitud(actor, cuerpo) {
    exigirActor(actor);
    const datos = leerSolicitud(cuerpo);
    const resultado = await transaccionar(async (t) => {
      const fecha = instante();
      if (datos.idPedido !== null && !(await repositorio.existePedidoPropio({ idPedido: datos.idPedido, idUsuario: actor.id_usuario }, t))) throw noEncontrado();
      const { id_solicitud: idSolicitud } = await repositorio.crearSolicitud({ idUsuario: actor.id_usuario, idPedido: datos.idPedido, asunto: datos.asunto, descripcion: datos.descripcion, fecha }, t);
      const administradores = await repositorio.listarAdministradoresActivos(t);
      if (administradores.length > 0) await repositorio.crearNotificaciones(administradores.map((id) => aviso(id, 'Solicitud de soporte nueva', `Nueva solicitud de soporte ${idSolicitud}`, 'soporte_nueva', fecha)), t);
      await auditar(actor, 'crear_solicitud_soporte', idSolicitud, { estado: 'pendiente', con_pedido: datos.idPedido !== null }, fecha, t);
      return { idSolicitud, fecha, administradores };
    });
    avisarPush('soporte_nueva', resultado.administradores);
    return { id_solicitud: resultado.idSolicitud, estado: 'pendiente', fecha: resultado.fecha.toISOString() };
  }

  async function listarPropias(actor, consulta) {
    exigirActor(actor);
    const filtros = leerConsulta(consulta, ['estado', 'pagina', 'limite']);
    const { filas, total } = await leer(() => repositorio.listarSolicitudesPropias({ idUsuario: actor.id_usuario, estado: filtros.estado, pagina: filtros.pagina, limite: filtros.limite }));
    return { datos: filas.map((f) => ({ id_solicitud: f.id_solicitud, asunto: f.asunto, estado: f.estado, id_pedido: f.id_pedido, fecha: f.created_at, actualizada_en: f.updated_at })), paginacion: { pagina: filtros.pagina, limite: filtros.limite, total } };
  }

  async function detallePropia(actor, idSolicitud) {
    exigirActor(actor);
    if (!esIdentificadorValido(idSolicitud)) throw invalida();
    const solicitud = await leer(() => repositorio.leerSolicitudPropia({ idSolicitud, idUsuario: actor.id_usuario }));
    if (solicitud === null) throw noEncontrado();
    const respuestas = await leer(() => repositorio.listarRespuestas({ idSolicitud }));
    return { solicitud: { id_solicitud: solicitud.id_solicitud, asunto: solicitud.asunto, descripcion: solicitud.descripcion, estado: solicitud.estado, id_pedido: solicitud.id_pedido, fecha: solicitud.created_at, actualizada_en: solicitud.updated_at, respuestas: respuestas.map((r) => ({ autor: r.id_usuario === solicitud.id_usuario ? 'Tú' : 'Atención', mensaje: r.mensaje, fecha: r.fecha })) } };
  }

  async function responderPropia(actor, idSolicitud, cuerpo) {
    exigirActor(actor);
    if (!esIdentificadorValido(idSolicitud)) throw invalida();
    const mensaje = leerMensaje(cuerpo);
    return transaccionar(async (t) => {
      const fecha = instante();
      const solicitud = await repositorio.bloquearSolicitud(idSolicitud, t);
      if (solicitud === null || solicitud.id_usuario !== actor.id_usuario) throw noEncontrado();
      if (solicitud.estado === 'resuelta') throw new ErrorAdministracion(409, 'solicitud_resuelta');
      const { id_respuesta: idRespuesta } = await repositorio.crearRespuesta({ idSolicitud, idUsuario: actor.id_usuario, mensaje, fecha }, t);
      if ((await repositorio.actualizarSolicitud({ idSolicitud, desde: solicitud.estado, hacia: solicitud.estado, fecha }, t)) !== 1) throw new ErrorAdministracion(409, 'estado_cambiado');
      await auditar(actor, 'responder_solicitud_soporte', idSolicitud, { autor: 'titular', estado: solicitud.estado }, fecha, t);
      return { id_respuesta: idRespuesta, estado: solicitud.estado, fecha: fecha.toISOString() };
    });
  }

  async function listarAdmin(actor, consulta) {
    exigirActor(actor);
    const filtros = leerConsulta(consulta, ['estado', 'asignada', 'mes', 'pagina', 'limite']);
    await autorizarPermisos(actor, [PERMISOS_SOPORTE.consultar]);
    const conCliente = await tienePermiso(actor, PERMISOS_SOPORTE.datosCliente);
    const { filas, total } = await leer(() => repositorio.listarSolicitudesAdmin({ estado: filtros.estado, ...(filtros.asignada ? { idAsignado: actor.id_usuario } : {}), ...(filtros.periodo === undefined ? {} : { inicio: filtros.periodo.inicio, fin: filtros.periodo.fin }), pagina: filtros.pagina, limite: filtros.limite, conCliente }));
    return { datos: filas.map((f) => ({ id_solicitud: f.id_solicitud, asunto: f.asunto, estado: f.estado, fecha: f.created_at, id_pedido: f.id_pedido, asignado: aAsignado(f.id_asignado, f.asignado_nombre), ...(conCliente ? { cliente: f.cliente ?? null } : {}) })), paginacion: { pagina: filtros.pagina, limite: filtros.limite, total } };
  }

  async function detalleAdmin(actor, idSolicitud) {
    exigirActor(actor);
    if (!esIdentificadorValido(idSolicitud)) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_SOPORTE.consultar]);
    const conCliente = await tienePermiso(actor, PERMISOS_SOPORTE.datosCliente);
    const solicitud = await leer(() => repositorio.leerSolicitudAdmin({ idSolicitud, conCliente }));
    if (solicitud === null) throw noEncontrado();
    const respuestas = await leer(() => repositorio.listarRespuestas({ idSolicitud }));
    return { solicitud: { id_solicitud: solicitud.id_solicitud, asunto: solicitud.asunto, descripcion: solicitud.descripcion, estado: solicitud.estado, id_pedido: solicitud.id_pedido, fecha: solicitud.created_at, actualizada_en: solicitud.updated_at, asignada_a_mi: solicitud.id_asignado === actor.id_usuario, asignado: aAsignado(solicitud.id_asignado, solicitud.asignado_nombre), ...(conCliente ? { cliente: solicitud.cliente ?? null } : {}), respuestas: respuestas.map((r) => ({ autor: r.id_usuario === solicitud.id_usuario ? 'Cliente' : 'Atención', mensaje: r.mensaje, fecha: r.fecha })) } };
  }

  async function responderAdmin(actor, idSolicitud, cuerpo) {
    exigirActor(actor);
    if (!esIdentificadorValido(idSolicitud)) throw invalida();
    const mensaje = leerMensaje(cuerpo);
    await autorizarPermisos(actor, [PERMISOS_SOPORTE.atender]);
    const resultado = await transaccionar(async (t) => {
      const fecha = instante();
      const solicitud = await repositorio.bloquearSolicitud(idSolicitud, t);
      if (solicitud === null) throw noEncontrado();
      if (solicitud.estado === 'resuelta') throw new ErrorAdministracion(409, 'solicitud_resuelta');
      const { id_respuesta: idRespuesta } = await repositorio.crearRespuesta({ idSolicitud, idUsuario: actor.id_usuario, mensaje, fecha }, t);
      if ((await repositorio.actualizarSolicitud({ idSolicitud, desde: solicitud.estado, hacia: 'en_atencion', idAsignado: actor.id_usuario, fecha }, t)) !== 1) throw new ErrorAdministracion(409, 'estado_cambiado');
      await repositorio.crearNotificaciones([aviso(solicitud.id_usuario, 'Respuesta de soporte', `Hay una respuesta a tu solicitud de soporte ${idSolicitud}`, 'soporte_respuesta', fecha)], t);
      await auditar(actor, 'responder_solicitud_soporte', idSolicitud, { autor: 'administrador', estado_anterior: solicitud.estado, estado_nuevo: 'en_atencion' }, fecha, t);
      return { idRespuesta, titular: solicitud.id_usuario, fecha };
    });
    avisarPush('soporte_respuesta', [resultado.titular]);
    return { id_respuesta: resultado.idRespuesta, estado: 'en_atencion', fecha: resultado.fecha.toISOString() };
  }

  async function cambiarEstado(actor, idSolicitud, cuerpo) {
    exigirActor(actor);
    if (!esIdentificadorValido(idSolicitud)) throw invalida();
    const destino = leerEstadoDestino(cuerpo);
    await autorizarPermisos(actor, [PERMISOS_SOPORTE.atender]);
    const resultado = await transaccionar(async (t) => {
      const fecha = instante();
      const solicitud = await repositorio.bloquearSolicitud(idSolicitud, t);
      if (solicitud === null) throw noEncontrado();
      if (solicitud.estado === destino) return { idempotente: true, titular: solicitud.id_usuario };
      if (!TRANSICIONES[solicitud.estado].includes(destino)) throw new ErrorAdministracion(409, 'transicion_no_permitida');
      if ((await repositorio.actualizarSolicitud({ idSolicitud, desde: solicitud.estado, hacia: destino, idAsignado: actor.id_usuario, fecha }, t)) !== 1) throw new ErrorAdministracion(409, 'estado_cambiado');
      if (destino === 'resuelta') await repositorio.crearNotificaciones([aviso(solicitud.id_usuario, 'Solicitud de soporte resuelta', `Tu solicitud de soporte ${idSolicitud} fue resuelta`, 'soporte_resuelta', fecha)], t);
      await auditar(actor, 'cambiar_estado_soporte', idSolicitud, { estado_anterior: solicitud.estado, estado_nuevo: destino }, fecha, t);
      return { idempotente: false, titular: solicitud.id_usuario };
    });
    if (!resultado.idempotente && destino === 'resuelta') avisarPush('soporte_resuelta', [resultado.titular]);
    return { solicitud: { id_solicitud: idSolicitud, estado: destino }, idempotente: resultado.idempotente };
  }

  async function asignar(actor, idSolicitud, cuerpo) {
    exigirActor(actor);
    if (!esIdentificadorValido(idSolicitud)) throw invalida();
    const destino = leerAsignado(cuerpo);
    await autorizarPermisos(actor, [PERMISOS_SOPORTE.asignar]);
    const resultado = await transaccionar(async (t) => {
      const fecha = instante();
      const solicitud = await repositorio.bloquearSolicitud(idSolicitud, t);
      if (solicitud === null) throw noEncontrado();
      if (solicitud.estado === 'resuelta') throw new ErrorAdministracion(409, 'solicitud_resuelta');
      if ((await repositorio.leerAsignable(destino, t)) !== true) throw new ErrorAdministracion(422, 'asignado_no_autorizado');
      if (solicitud.id_asignado === destino) return { idempotente: true, destino };
      if ((await repositorio.asignarSolicitud({ idSolicitud, idAsignado: destino, estado: solicitud.estado, fecha }, t)) !== 1) throw new ErrorAdministracion(409, 'estado_cambiado');
      await repositorio.crearNotificaciones([aviso(destino, 'Solicitud de soporte asignada', `Se te asignó la solicitud de soporte ${idSolicitud}`, 'soporte_asignada', fecha)], t);
      await auditar(actor, 'asignar_solicitud', idSolicitud, { id_asignado_anterior: solicitud.id_asignado, id_asignado_nuevo: destino, estado: solicitud.estado }, fecha, t);
      return { idempotente: false, destino };
    });
    if (!resultado.idempotente) avisarPush('soporte_asignada', [resultado.destino]);
    return { solicitud: { id_solicitud: idSolicitud, id_asignado: resultado.destino }, idempotente: resultado.idempotente };
  }

  async function listarAsignables(actor) {
    exigirActor(actor);
    await autorizarPermisos(actor, [PERMISOS_SOPORTE.asignar]);
    const filas = await leer(() => repositorio.listarAsignables());
    return { datos: filas.map((f) => ({ id_usuario: f.id_usuario, nombre_completo: f.nombre_completo })) };
  }

  return Object.freeze({ crearSolicitud, listarPropias, detallePropia, responderPropia, listarAdmin, detalleAdmin, responderAdmin, cambiarEstado, asignar, listarAsignables });
}
