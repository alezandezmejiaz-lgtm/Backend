import { esIdentificadorValido } from '../utils/identificador.js';

const ERRNO_INTERBLOQUEO = 1213;
const ERRNO_ESPERA = 1205;
const ESTADOS = Object.freeze(['pendiente', 'en_atencion', 'resuelta']);
const MAXIMO_RESPUESTAS = 500;
const MAXIMO_NOTIFICACIONES = 100;
const COLUMNAS_SOLICITUD = 's.id_solicitud, s.id_usuario, s.id_pedido, s.asunto, s.descripcion, s.estado, s.id_asignado, s.created_at, s.updated_at';

export class ErrorSoporteRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación de soporte.');
    this.name = 'ErrorSoporteRepository';
    this.codigo = codigo;
  }
}

function clasificar(error, base) {
  const errno = error?.original?.errno ?? error?.parent?.errno ?? error?.errno;
  const codigo = error?.original?.code ?? error?.parent?.code ?? error?.code;
  if (errno === ERRNO_INTERBLOQUEO || codigo === 'ER_LOCK_DEADLOCK') return 'interbloqueo';
  if (errno === ERRNO_ESPERA || codigo === 'ER_LOCK_WAIT_TIMEOUT') return 'espera_bloqueo';
  return base;
}

async function ejecutar(operacion, base) {
  try {
    return await operacion();
  } catch (error) {
    if (error instanceof ErrorSoporteRepository) throw error;
    throw new ErrorSoporteRepository(clasificar(error, base));
  }
}

const exigirTransaccion = (transaction) => {
  if (transaction === null || typeof transaction !== 'object') throw new ErrorSoporteRepository('transaccion_requerida');
};
const exigirIdentificador = (valor) => {
  if (!esIdentificadorValido(valor)) throw new ErrorSoporteRepository('entrada_invalida');
};
const fechaValida = (fecha) => fecha instanceof Date && !Number.isNaN(fecha.getTime());
const paginaValida = (pagina, limite) => Number.isSafeInteger(pagina) && pagina >= 1 && Number.isSafeInteger(limite) && limite >= 1 && limite <= 50;
const aIso = (valor) => (valor instanceof Date ? (Number.isNaN(valor.getTime()) ? null : valor.toISOString()) : valor === null || valor === undefined ? null : String(valor));
const aIdOpcional = (valor) => (valor === null || valor === undefined ? null : String(valor));
const entero = (valor) => {
  const numero = Number(valor);
  if (!Number.isSafeInteger(numero) || numero < 0) throw new TypeError('Entero inconsistente.');
  return numero;
};
const aSolicitud = (fila) => {
  if (!ESTADOS.includes(fila.estado)) throw new TypeError('Estado inconsistente.');
  return { id_solicitud: String(fila.id_solicitud), id_usuario: String(fila.id_usuario), id_pedido: aIdOpcional(fila.id_pedido), asunto: String(fila.asunto), descripcion: String(fila.descripcion), estado: fila.estado, id_asignado: aIdOpcional(fila.id_asignado), created_at: aIso(fila.created_at), updated_at: aIso(fila.updated_at), ...(fila.cliente === undefined ? {} : { cliente: fila.cliente === null ? null : String(fila.cliente) }), ...(fila.asignado_nombre === undefined ? {} : { asignado_nombre: fila.asignado_nombre === null ? null : String(fila.asignado_nombre) }) };
};

export function crearSoporteRepository({ sequelize } = {}) {
  if (typeof sequelize?.query !== 'function') throw new TypeError('Dependencias de soporte incompletas.');

  const consultar = (sql, bind, transaction, tipo = 'SELECT') => sequelize.query(sql, { bind, type: tipo, transaction, logging: false });

  async function existePedidoPropio({ idPedido, idUsuario } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idPedido);
    exigirIdentificador(idUsuario);
    return ejecutar(async () => {
      const filas = await consultar('SELECT p.id_pedido FROM pedidos p WHERE p.id_pedido = CAST($idPedido AS SIGNED) AND p.id_usuario = CAST($idUsuario AS SIGNED)', { idPedido, idUsuario }, transaction);
      return filas[0] !== undefined;
    }, 'consulta_fallida');
  }

  async function listarAdministradoresActivos(transaction) {
    exigirTransaccion(transaction);
    return ejecutar(async () => {
      const filas = await consultar("SELECT u.id_usuario FROM usuarios u JOIN roles r ON r.id_rol = u.id_rol WHERE u.estado = 'activo' AND r.nombre = 'Administrador' ORDER BY u.id_usuario ASC LIMIT 100", {}, transaction);
      return filas.map((fila) => String(fila.id_usuario));
    }, 'consulta_fallida');
  }

  async function crearSolicitud({ idUsuario, idPedido = null, asunto, descripcion, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idUsuario);
    if ((idPedido !== null && !esIdentificadorValido(idPedido)) || typeof asunto !== 'string' || asunto === '' || asunto.length > 600 || typeof descripcion !== 'string' || descripcion === '' || !fechaValida(fecha)) throw new ErrorSoporteRepository('entrada_invalida');
    return ejecutar(async () => {
      const resultado = await consultar("INSERT INTO solicitudes_soporte (id_usuario, id_pedido, asunto, descripcion, estado, id_asignado, created_at, updated_at) VALUES (CAST($idUsuario AS SIGNED), CAST($idPedido AS SIGNED), $asunto, $descripcion, 'pendiente', NULL, $fecha, $fecha)", { idUsuario, idPedido, asunto, descripcion, fecha }, transaction, 'INSERT');
      const id = String(Array.isArray(resultado) ? resultado[0] : resultado);
      if (!esIdentificadorValido(id)) throw new ErrorSoporteRepository('identificador_no_disponible');
      return { id_solicitud: id };
    }, 'escritura_fallida');
  }

  async function bloquearSolicitud(idSolicitud, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idSolicitud);
    return ejecutar(async () => {
      const filas = await consultar(`SELECT ${COLUMNAS_SOLICITUD} FROM solicitudes_soporte s WHERE s.id_solicitud = CAST($idSolicitud AS SIGNED) FOR UPDATE`, { idSolicitud }, transaction);
      return filas[0] === undefined ? null : aSolicitud(filas[0]);
    }, 'consulta_fallida');
  }

  async function actualizarSolicitud({ idSolicitud, desde, hacia, idAsignado = null, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idSolicitud);
    if (!ESTADOS.includes(desde) || !ESTADOS.includes(hacia) || (idAsignado !== null && !esIdentificadorValido(idAsignado)) || !fechaValida(fecha)) throw new ErrorSoporteRepository('entrada_invalida');
    return ejecutar(async () => {
      const afectadas = await consultar('UPDATE solicitudes_soporte SET estado = $hacia, id_asignado = COALESCE(id_asignado, CAST($idAsignado AS SIGNED)), updated_at = $fecha WHERE id_solicitud = CAST($idSolicitud AS SIGNED) AND estado = $desde', { idSolicitud, desde, hacia, idAsignado, fecha }, transaction, 'BULKUPDATE');
      if (Number(afectadas) > 0 || desde !== hacia) return Number(afectadas);
      const coincidentes = await consultar('SELECT s.id_solicitud FROM solicitudes_soporte s WHERE s.id_solicitud = CAST($idSolicitud AS SIGNED) AND s.estado = $desde', { idSolicitud, desde }, transaction);
      return Array.isArray(coincidentes) ? coincidentes.length : 0;
    }, 'escritura_fallida');
  }

  const ASIGNABLE = "FROM usuarios u JOIN roles r ON r.id_rol = u.id_rol WHERE u.estado = 'activo' AND r.nombre = 'Administrador' AND EXISTS (SELECT 1 FROM rol_permisos rp JOIN permisos p ON p.id_permiso = rp.id_permiso WHERE rp.id_rol = u.id_rol AND p.codigo = 'soporte.atender')";

  async function listarAsignables(transaction) {
    return ejecutar(async () => {
      const filas = await consultar(`SELECT u.id_usuario, u.nombre_completo ${ASIGNABLE} ORDER BY u.nombre_completo ASC, u.id_usuario ASC LIMIT 100`, {}, transaction);
      return filas.map((fila) => ({ id_usuario: String(fila.id_usuario), nombre_completo: String(fila.nombre_completo) }));
    }, 'consulta_fallida');
  }

  async function leerAsignable(idUsuario, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idUsuario);
    return ejecutar(async () => {
      const filas = await consultar(`SELECT u.id_usuario ${ASIGNABLE} AND u.id_usuario = CAST($idUsuario AS SIGNED)`, { idUsuario }, transaction);
      return filas[0] !== undefined;
    }, 'consulta_fallida');
  }

  async function asignarSolicitud({ idSolicitud, idAsignado, estado, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idSolicitud);
    exigirIdentificador(idAsignado);
    if (!ESTADOS.includes(estado) || estado === 'resuelta' || !fechaValida(fecha)) throw new ErrorSoporteRepository('entrada_invalida');
    return ejecutar(async () => {
      const afectadas = await consultar('UPDATE solicitudes_soporte SET id_asignado = CAST($idAsignado AS SIGNED), updated_at = $fecha WHERE id_solicitud = CAST($idSolicitud AS SIGNED) AND estado = $estado AND NOT (id_asignado <=> CAST($idAsignado AS SIGNED))', { idSolicitud, idAsignado, estado, fecha }, transaction, 'BULKUPDATE');
      return Number(afectadas);
    }, 'escritura_fallida');
  }

  async function crearRespuesta({ idSolicitud, idUsuario, mensaje, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idSolicitud);
    exigirIdentificador(idUsuario);
    if (typeof mensaje !== 'string' || mensaje === '' || !fechaValida(fecha)) throw new ErrorSoporteRepository('entrada_invalida');
    return ejecutar(async () => {
      const resultado = await consultar('INSERT INTO respuestas_soporte (id_solicitud, id_usuario, mensaje, fecha, created_at, updated_at) VALUES (CAST($idSolicitud AS SIGNED), CAST($idUsuario AS SIGNED), $mensaje, $fecha, $fecha, $fecha)', { idSolicitud, idUsuario, mensaje, fecha }, transaction, 'INSERT');
      const id = String(Array.isArray(resultado) ? resultado[0] : resultado);
      if (!esIdentificadorValido(id)) throw new ErrorSoporteRepository('identificador_no_disponible');
      return { id_respuesta: id };
    }, 'escritura_fallida');
  }

  async function crearNotificaciones(filas, transaction) {
    exigirTransaccion(transaction);
    if (!Array.isArray(filas) || filas.length < 1 || filas.length > MAXIMO_NOTIFICACIONES) throw new ErrorSoporteRepository('entrada_invalida');
    for (const fila of filas) if (!esIdentificadorValido(fila?.id_usuario) || typeof fila.titulo !== 'string' || typeof fila.mensaje !== 'string' || typeof fila.tipo !== 'string' || !fechaValida(fila.fecha)) throw new ErrorSoporteRepository('entrada_invalida');
    return ejecutar(async () => {
      const bind = {};
      const valores = filas.map((fila, i) => {
        Object.assign(bind, { [`u${i}`]: fila.id_usuario, [`t${i}`]: fila.titulo, [`m${i}`]: fila.mensaje, [`k${i}`]: fila.tipo, [`f${i}`]: fila.fecha });
        return `(CAST($u${i} AS SIGNED), $t${i}, $m${i}, $k${i}, FALSE, $f${i}, $f${i}, $f${i})`;
      });
      await consultar(`INSERT INTO notificaciones (id_usuario, titulo, mensaje, tipo, leida, fecha, created_at, updated_at) VALUES ${valores.join(', ')}`, bind, transaction, 'INSERT');
      return filas.length;
    }, 'escritura_fallida');
  }

  async function listarSolicitudesPropias({ idUsuario, estado, pagina, limite } = {}) {
    exigirIdentificador(idUsuario);
    if (!paginaValida(pagina, limite) || (estado !== undefined && !ESTADOS.includes(estado))) throw new ErrorSoporteRepository('entrada_invalida');
    return ejecutar(async () => {
      const bind = { idUsuario };
      let donde = ' WHERE s.id_usuario = CAST($idUsuario AS SIGNED)';
      if (estado !== undefined) {
        donde += ' AND s.estado = $estado';
        bind.estado = estado;
      }
      const filas = await consultar(`SELECT s.id_solicitud, s.id_pedido, s.asunto, s.estado, s.created_at, s.updated_at FROM solicitudes_soporte s${donde} ORDER BY s.updated_at DESC, s.id_solicitud DESC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total FROM solicitudes_soporte s${donde}`, bind);
      return { total: entero(conteo[0]?.total ?? 0), filas: filas.map((fila) => ({ id_solicitud: String(fila.id_solicitud), id_pedido: aIdOpcional(fila.id_pedido), asunto: String(fila.asunto), estado: fila.estado, created_at: aIso(fila.created_at), updated_at: aIso(fila.updated_at) })) };
    }, 'consulta_fallida');
  }

  async function leerSolicitudPropia({ idSolicitud, idUsuario } = {}) {
    exigirIdentificador(idSolicitud);
    exigirIdentificador(idUsuario);
    return ejecutar(async () => {
      const filas = await consultar(`SELECT ${COLUMNAS_SOLICITUD} FROM solicitudes_soporte s WHERE s.id_solicitud = CAST($idSolicitud AS SIGNED) AND s.id_usuario = CAST($idUsuario AS SIGNED)`, { idSolicitud, idUsuario });
      return filas[0] === undefined ? null : aSolicitud(filas[0]);
    }, 'consulta_fallida');
  }

  async function leerSolicitudAdmin({ idSolicitud, conCliente = false } = {}) {
    exigirIdentificador(idSolicitud);
    return ejecutar(async () => {
      const cliente = conCliente === true ? ', u.nombre_completo AS cliente' : '';
      const filas = await consultar(`SELECT ${COLUMNAS_SOLICITUD}, a.nombre_completo AS asignado_nombre${cliente} FROM solicitudes_soporte s LEFT JOIN usuarios u ON u.id_usuario = s.id_usuario LEFT JOIN usuarios a ON a.id_usuario = s.id_asignado WHERE s.id_solicitud = CAST($idSolicitud AS SIGNED)`, { idSolicitud });
      return filas[0] === undefined ? null : aSolicitud(filas[0]);
    }, 'consulta_fallida');
  }

  async function listarRespuestas({ idSolicitud } = {}) {
    exigirIdentificador(idSolicitud);
    return ejecutar(async () => {
      const filas = await consultar(`SELECT r.id_respuesta, r.id_usuario, r.mensaje, r.fecha FROM respuestas_soporte r WHERE r.id_solicitud = CAST($idSolicitud AS SIGNED) ORDER BY r.fecha ASC, r.id_respuesta ASC LIMIT ${MAXIMO_RESPUESTAS}`, { idSolicitud });
      return filas.map((fila) => ({ id_respuesta: String(fila.id_respuesta), id_usuario: String(fila.id_usuario), mensaje: String(fila.mensaje), fecha: aIso(fila.fecha) }));
    }, 'consulta_fallida');
  }

  async function listarSolicitudesAdmin({ estado, idAsignado, inicio, fin, pagina, limite, conCliente = false } = {}) {
    if (!paginaValida(pagina, limite) || (estado !== undefined && !ESTADOS.includes(estado)) || (idAsignado !== undefined && !esIdentificadorValido(idAsignado)) || (inicio !== undefined && !fechaValida(inicio)) || (fin !== undefined && !fechaValida(fin)) || (inicio === undefined) !== (fin === undefined)) throw new ErrorSoporteRepository('entrada_invalida');
    return ejecutar(async () => {
      const bind = {};
      const condiciones = [];
      if (estado !== undefined) {
        condiciones.push('s.estado = $estado');
        bind.estado = estado;
      }
      if (idAsignado !== undefined) {
        condiciones.push('s.id_asignado = CAST($idAsignado AS SIGNED)');
        bind.idAsignado = idAsignado;
      }
      if (inicio !== undefined) {
        condiciones.push('s.created_at >= $inicio AND s.created_at < $fin');
        Object.assign(bind, { inicio, fin });
      }
      const donde = condiciones.length === 0 ? '' : ` WHERE ${condiciones.join(' AND ')}`;
      const cliente = conCliente === true ? ', u.nombre_completo AS cliente' : '';
      const filas = await consultar(`SELECT s.id_solicitud, s.id_pedido, s.asunto, s.estado, s.id_asignado, s.created_at, s.updated_at, a.nombre_completo AS asignado_nombre${cliente} FROM solicitudes_soporte s LEFT JOIN usuarios u ON u.id_usuario = s.id_usuario LEFT JOIN usuarios a ON a.id_usuario = s.id_asignado${donde} ORDER BY s.updated_at DESC, s.id_solicitud DESC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total FROM solicitudes_soporte s${donde}`, bind);
      return { total: entero(conteo[0]?.total ?? 0), filas: filas.map((fila) => ({ id_solicitud: String(fila.id_solicitud), id_pedido: aIdOpcional(fila.id_pedido), asunto: String(fila.asunto), estado: fila.estado, id_asignado: aIdOpcional(fila.id_asignado), asignado_nombre: fila.asignado_nombre === null || fila.asignado_nombre === undefined ? null : String(fila.asignado_nombre), created_at: aIso(fila.created_at), updated_at: aIso(fila.updated_at), ...(conCliente === true ? { cliente: fila.cliente === null || fila.cliente === undefined ? null : String(fila.cliente) } : {}) })) };
    }, 'consulta_fallida');
  }

  return Object.freeze({ existePedidoPropio, listarAdministradoresActivos, crearSolicitud, bloquearSolicitud, actualizarSolicitud, crearRespuesta, crearNotificaciones, listarSolicitudesPropias, leerSolicitudPropia, leerSolicitudAdmin, listarRespuestas, listarSolicitudesAdmin, listarAsignables, leerAsignable, asignarSolicitud });
}
