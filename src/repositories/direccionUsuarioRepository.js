import { esIdentificadorValido } from '../utils/identificador.js';

const ERRNO_INTERBLOQUEO = 1213;
const ERRNO_ESPERA = 1205;
const ERRNO_FILA_REFERENCIADA = 1451;
const MAXIMO_FILAS = 100;
const COLUMNAS = ['id_direccion', 'direccion', 'referencia', 'latitud', 'longitud', 'principal'];

export class ErrorDireccionUsuarioRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación de direcciones.');
    this.name = 'ErrorDireccionUsuarioRepository';
    this.codigo = codigo;
  }
}

function clasificar(error, base) {
  const errno = error?.original?.errno ?? error?.parent?.errno ?? error?.errno;
  const codigo = error?.original?.code ?? error?.parent?.code ?? error?.code;
  if (errno === ERRNO_INTERBLOQUEO || codigo === 'ER_LOCK_DEADLOCK') return 'interbloqueo';
  if (errno === ERRNO_ESPERA || codigo === 'ER_LOCK_WAIT_TIMEOUT') return 'espera_bloqueo';
  if (errno === ERRNO_FILA_REFERENCIADA || codigo === 'ER_ROW_IS_REFERENCED_2') return 'en_uso';
  return base;
}

const exigirTransaccion = (transaction) => {
  if (transaction === null || typeof transaction !== 'object') throw new ErrorDireccionUsuarioRepository('transaccion_requerida');
};
const exigirIdentificadores = (...valores) => {
  if (!valores.every(esIdentificadorValido)) throw new ErrorDireccionUsuarioRepository('entrada_invalida');
};
const fechaValida = (fecha) => fecha instanceof Date && !Number.isNaN(fecha.getTime());
const aCoordenada = (valor) => (valor === null || valor === undefined ? null : typeof valor === 'number' ? valor.toFixed(8) : String(valor));

function aDireccion(fila) {
  const { id_direccion, direccion, referencia, latitud, longitud, principal } = fila ?? {};
  if ((typeof id_direccion !== 'string' && typeof id_direccion !== 'number') || typeof direccion !== 'string' || (referencia !== null && referencia !== undefined && typeof referencia !== 'string')) throw new TypeError('Fila inconsistente.');
  return { id_direccion: String(id_direccion), direccion, referencia: referencia ?? null, latitud: aCoordenada(latitud), longitud: aCoordenada(longitud), principal: principal === true || principal === 1 || principal === '1' };
}

export function crearDireccionUsuarioRepository({ direccionModel } = {}) {
  const sequelize = direccionModel?.sequelize;
  if (typeof direccionModel?.findAll !== 'function' || typeof direccionModel?.findOne !== 'function' || typeof direccionModel?.create !== 'function' || typeof direccionModel?.update !== 'function' || typeof direccionModel?.destroy !== 'function' || typeof direccionModel?.count !== 'function' || typeof sequelize?.query !== 'function') {
    throw new TypeError('Modelos de direcciones incompletos.');
  }

  async function ejecutar(operacion, base) {
    try {
      return await operacion();
    } catch (error) {
      if (error instanceof ErrorDireccionUsuarioRepository) throw error;
      throw new ErrorDireccionUsuarioRepository(clasificar(error, base));
    }
  }

  async function listar(idUsuario) {
    exigirIdentificadores(idUsuario);
    return ejecutar(async () => {
      const filas = await direccionModel.findAll({ attributes: COLUMNAS, where: { id_usuario: idUsuario }, order: [['principal', 'DESC'], ['id_direccion', 'ASC']], limit: MAXIMO_FILAS, raw: true, logging: false });
      return filas.map(aDireccion);
    }, 'consulta_fallida');
  }

  async function bloquearUsuario(idUsuario, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificadores(idUsuario);
    return ejecutar(async () => {
      const filas = await sequelize.query('SELECT u.estado FROM usuarios u WHERE u.id_usuario = CAST($idUsuario AS SIGNED) FOR UPDATE', { bind: { idUsuario }, type: 'SELECT', transaction, logging: false });
      if (filas[0] === undefined) return null;
      if (typeof filas[0].estado !== 'string') throw new TypeError('Fila inconsistente.');
      return { estado: filas[0].estado };
    }, 'consulta_fallida');
  }

  async function contar(idUsuario, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificadores(idUsuario);
    return ejecutar(async () => {
      const total = await direccionModel.count({ where: { id_usuario: idUsuario }, transaction, logging: false });
      if (!Number.isSafeInteger(total) || total < 0) throw new TypeError('Conteo inconsistente.');
      return total;
    }, 'consulta_fallida');
  }

  async function leerBloqueada(idDireccion, idUsuario, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificadores(idDireccion, idUsuario);
    return ejecutar(async () => {
      const fila = await direccionModel.findOne({ attributes: COLUMNAS, where: { id_direccion: idDireccion, id_usuario: idUsuario }, lock: transaction.LOCK?.UPDATE, transaction, raw: true, logging: false });
      return fila === null || fila === undefined ? null : aDireccion(fila);
    }, 'consulta_fallida');
  }

  async function crear({ idUsuario, direccion, referencia = null, latitud = null, longitud = null, principal = false, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificadores(idUsuario);
    if (typeof direccion !== 'string' || direccion === '' || (referencia !== null && typeof referencia !== 'string') || (latitud === null) !== (longitud === null) || typeof principal !== 'boolean' || !fechaValida(fecha)) throw new ErrorDireccionUsuarioRepository('entrada_invalida');
    return ejecutar(async () => {
      const creada = await direccionModel.create({ id_usuario: idUsuario, direccion, referencia, latitud, longitud, principal, created_at: fecha, updated_at: fecha }, { fields: ['id_usuario', 'direccion', 'referencia', 'latitud', 'longitud', 'principal', 'created_at', 'updated_at'], transaction, logging: false });
      const generado = creada?.id_direccion;
      const id_direccion = Number.isSafeInteger(generado) ? String(generado) : generado;
      if (!esIdentificadorValido(id_direccion)) throw new ErrorDireccionUsuarioRepository('identificador_no_disponible');
      return { id_direccion };
    }, 'escritura_fallida');
  }

  async function actualizar({ idDireccion, idUsuario, valores, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificadores(idDireccion, idUsuario);
    if (valores === null || typeof valores !== 'object' || Object.keys(valores).length === 0 || !Object.keys(valores).every((campo) => ['direccion', 'referencia', 'latitud', 'longitud', 'principal'].includes(campo)) || !fechaValida(fecha)) throw new ErrorDireccionUsuarioRepository('entrada_invalida');
    return ejecutar(async () => {
      const [afectadas] = await direccionModel.update({ ...valores, updated_at: fecha }, { where: { id_direccion: idDireccion, id_usuario: idUsuario }, transaction, logging: false });
      if (afectadas !== 0 && afectadas !== 1) throw new TypeError('Respuesta inesperada.');
      return afectadas;
    }, 'escritura_fallida');
  }

  async function quitarPrincipal({ idUsuario, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificadores(idUsuario);
    if (!fechaValida(fecha)) throw new ErrorDireccionUsuarioRepository('entrada_invalida');
    return ejecutar(async () => {
      const [afectadas] = await direccionModel.update({ principal: false, updated_at: fecha }, { where: { id_usuario: idUsuario, principal: true }, transaction, logging: false });
      return afectadas;
    }, 'escritura_fallida');
  }

  async function existeReferenciaPedido(idDireccion, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificadores(idDireccion);
    return ejecutar(async () => {
      const filas = await sequelize.query('SELECT p.id_pedido FROM pedidos p WHERE p.id_direccion = CAST($idDireccion AS SIGNED) LIMIT 1 FOR SHARE', { bind: { idDireccion }, type: 'SELECT', transaction, logging: false });
      return filas.length > 0;
    }, 'consulta_fallida');
  }

  async function eliminar({ idDireccion, idUsuario } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificadores(idDireccion, idUsuario);
    return ejecutar(async () => {
      const afectadas = await direccionModel.destroy({ where: { id_direccion: idDireccion, id_usuario: idUsuario }, transaction, logging: false });
      if (afectadas !== 0 && afectadas !== 1) throw new TypeError('Respuesta inesperada.');
      return afectadas;
    }, 'escritura_fallida');
  }

  return Object.freeze({ listar, bloquearUsuario, contar, leerBloqueada, crear, actualizar, quitarPrincipal, existeReferenciaPedido, eliminar });
}
