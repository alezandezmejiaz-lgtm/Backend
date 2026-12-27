import { esIdentificadorValido } from '../utils/identificador.js';
import { HASH_ADMITIDO } from '../utils/hashContrasena.js';

const ERRNO_INTERBLOQUEO = 1213;
const ERRNO_ESPERA = 1205;

export class ErrorPerfilUsuarioRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación del perfil.');
    this.name = 'ErrorPerfilUsuarioRepository';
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

function esCorreoDuplicado(error) {
  try {
    return error?.name === 'SequelizeUniqueConstraintError' && Object.keys(error.fields ?? {}).some((campo) => /(^|\.)correo$/.test(campo));
  } catch {
    return false;
  }
}

const exigirTransaccion = (transaction) => {
  if (transaction === null || typeof transaction !== 'object') throw new ErrorPerfilUsuarioRepository('transaccion_requerida');
};

const fechaValida = (fecha) => fecha instanceof Date && !Number.isNaN(fecha.getTime());

export function crearPerfilUsuarioRepository({ usuarioModel, rolModel } = {}) {
  const sequelize = usuarioModel?.sequelize;
  const operadorIgual = sequelize?.constructor?.Op?.eq;
  if (typeof usuarioModel?.findOne !== 'function' || typeof usuarioModel?.update !== 'function' || !rolModel || typeof sequelize?.literal !== 'function' || typeof operadorIgual !== 'symbol') {
    throw new TypeError('Modelos de perfil incompletos.');
  }

  async function leerCuentaBloqueada(idUsuario, transaction) {
    exigirTransaccion(transaction);
    if (!esIdentificadorValido(idUsuario)) throw new ErrorPerfilUsuarioRepository('entrada_invalida');
    try {
      const fila = await usuarioModel.findOne({
        attributes: ['id_usuario', 'estado', 'nombre_completo', 'telefono', 'password_hash'],
        where: { id_usuario: { [operadorIgual]: sequelize.literal('CAST($idUsuario AS SIGNED)') } },
        bind: { idUsuario },
        include: [{ model: rolModel, as: 'rol', attributes: ['nombre'], required: false }],
        lock: transaction.LOCK?.UPDATE,
        transaction,
        raw: true,
        nest: true,
        logging: false
      });
      if (fila === null) return null;
      const { id_usuario, estado, nombre_completo, telefono, password_hash, rol } = fila;
      if (typeof estado !== 'string' || typeof nombre_completo !== 'string' || typeof password_hash !== 'string' || typeof rol?.nombre !== 'string' || (typeof id_usuario !== 'string' && typeof id_usuario !== 'number') || (telefono !== null && telefono !== undefined && typeof telefono !== 'string')) throw new TypeError('Fila inconsistente.');
      return { id_usuario: String(id_usuario), rol: rol.nombre, estado, nombre_completo, telefono: telefono ?? null, password_hash };
    } catch (error) {
      throw new ErrorPerfilUsuarioRepository(clasificar(error, 'consulta_fallida'));
    }
  }

  async function leerPerfil(idUsuario) {
    if (!esIdentificadorValido(idUsuario)) throw new ErrorPerfilUsuarioRepository('entrada_invalida');
    try {
      const fila = await usuarioModel.findOne({
        attributes: ['id_usuario', 'estado', 'nombre_completo', 'telefono', 'correo'],
        where: { id_usuario: { [operadorIgual]: sequelize.literal('CAST($idUsuario AS SIGNED)') } },
        bind: { idUsuario },
        include: [{ model: rolModel, as: 'rol', attributes: ['nombre'], required: false }],
        raw: true,
        nest: true,
        logging: false
      });
      if (fila === null) return null;
      const { id_usuario, estado, nombre_completo, telefono, correo, rol } = fila;
      if (typeof estado !== 'string' || typeof nombre_completo !== 'string' || typeof correo !== 'string' || typeof rol?.nombre !== 'string' || (typeof id_usuario !== 'string' && typeof id_usuario !== 'number') || (telefono !== null && telefono !== undefined && typeof telefono !== 'string')) throw new TypeError('Fila inconsistente.');
      return { id_usuario: String(id_usuario), rol: rol.nombre, estado, nombre_completo, telefono: telefono ?? null, correo };
    } catch (error) {
      throw new ErrorPerfilUsuarioRepository(clasificar(error, 'consulta_fallida'));
    }
  }

  async function actualizarPasswordHash({ idUsuario, hashAnterior, hashNuevo, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    if (!esIdentificadorValido(idUsuario) || typeof hashAnterior !== 'string' || hashAnterior === '' || typeof hashNuevo !== 'string' || !HASH_ADMITIDO.test(hashNuevo) || !fechaValida(fecha)) throw new ErrorPerfilUsuarioRepository('entrada_invalida');
    try {
      const [afectadas] = await usuarioModel.update({ password_hash: hashNuevo, updated_at: fecha }, { where: { id_usuario: idUsuario, password_hash: hashAnterior, estado: 'activo' }, transaction, logging: false });
      if (afectadas !== 0 && afectadas !== 1) throw new TypeError('Respuesta inesperada.');
      return afectadas;
    } catch (error) {
      throw new ErrorPerfilUsuarioRepository(clasificar(error, 'escritura_fallida'));
    }
  }

  async function actualizarPerfil({ idUsuario, nombre_completo, telefono, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    const valores = {};
    if (nombre_completo !== undefined) valores.nombre_completo = nombre_completo;
    if (telefono !== undefined) valores.telefono = telefono;
    if (!esIdentificadorValido(idUsuario) || Object.keys(valores).length === 0 || Object.values(valores).some((valor) => typeof valor !== 'string' || valor === '') || !fechaValida(fecha)) throw new ErrorPerfilUsuarioRepository('entrada_invalida');
    try {
      const [afectadas] = await usuarioModel.update({ ...valores, updated_at: fecha }, { where: { id_usuario: idUsuario, estado: 'activo' }, transaction, logging: false });
      if (afectadas !== 0 && afectadas !== 1) throw new TypeError('Respuesta inesperada.');
      return afectadas;
    } catch (error) {
      throw new ErrorPerfilUsuarioRepository(clasificar(error, 'escritura_fallida'));
    }
  }

  async function actualizarCorreo({ idUsuario, correoAnterior, correoNuevo, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    if (!esIdentificadorValido(idUsuario) || typeof correoAnterior !== 'string' || correoAnterior === '' || typeof correoNuevo !== 'string' || correoNuevo === '' || !fechaValida(fecha)) throw new ErrorPerfilUsuarioRepository('entrada_invalida');
    try {
      const [afectadas] = await usuarioModel.update({ correo: correoNuevo, updated_at: fecha }, { where: { id_usuario: idUsuario, correo: correoAnterior, estado: 'activo' }, transaction, logging: false });
      if (afectadas !== 0 && afectadas !== 1) throw new TypeError('Respuesta inesperada.');
      return afectadas;
    } catch (error) {
      throw new ErrorPerfilUsuarioRepository(esCorreoDuplicado(error) ? 'correo_duplicado' : clasificar(error, 'escritura_fallida'));
    }
  }

  return Object.freeze({ leerPerfil, leerCuentaBloqueada, actualizarPasswordHash, actualizarPerfil, actualizarCorreo });
}
