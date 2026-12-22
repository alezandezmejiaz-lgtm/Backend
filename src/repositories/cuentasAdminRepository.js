import { esIdentificadorValido } from '../utils/identificador.js';
import { HASH_ADMITIDO } from '../utils/hashContrasena.js';

const ERRNO_INTERBLOQUEO = 1213;
const ERRNO_ESPERA = 1205;
const ROL_ADMINISTRADOR = 'Administrador';

export class ErrorCuentasAdminRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación de cuentas.');
    this.name = 'ErrorCuentasAdminRepository';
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

async function ejecutar(operacion, base) {
  try {
    return await operacion();
  } catch (error) {
    if (error instanceof ErrorCuentasAdminRepository) throw error;
    throw new ErrorCuentasAdminRepository(clasificar(error, base));
  }
}

function exigirTransaccion(transaction) {
  if (transaction === null || typeof transaction !== 'object') throw new ErrorCuentasAdminRepository('transaccion_requerida');
}

function exigirIdentificador(valor) {
  if (!esIdentificadorValido(valor)) throw new ErrorCuentasAdminRepository('entrada_invalida');
}

const aTexto = (valor) => (valor === null || valor === undefined ? null : String(valor));

const aFecha = (valor) => {
  if (valor === null || valor === undefined) return null;
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? null : valor.toISOString();
  return String(valor);
};

const aFechaNacimiento = (valor) => {
  if (valor === null || valor === undefined) return null;
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? null : valor.toISOString().slice(0, 10);
  return String(valor).slice(0, 10);
};

const escaparLike = (texto) => texto.replace(/[\\%_]/g, (caracter) => `\\${caracter}`);

export function crearCuentasAdminRepository({ sequelize, usuarioModel, rolModel } = {}) {
  if (typeof sequelize?.query !== 'function' || typeof usuarioModel?.create !== 'function' || typeof rolModel?.findOne !== 'function') {
    throw new TypeError('Dependencias de cuentas administrativas incompletas.');
  }

  const consultar = (sql, bind, transaction, tipo = 'SELECT') => sequelize.query(sql, { bind, type: tipo, transaction, logging: false });

  async function listarCuentas({ estado, rol, q, pagina, limite, datosPersonales } = {}) {
    if (!Number.isSafeInteger(pagina) || pagina < 1 || !Number.isSafeInteger(limite) || limite < 1 || limite > 100) throw new ErrorCuentasAdminRepository('entrada_invalida');
    return ejecutar(async () => {
      const condiciones = [];
      const bind = {};
      if (estado !== undefined) {
        condiciones.push('u.estado = $estado');
        bind.estado = estado;
      }
      if (rol !== undefined) {
        condiciones.push('r.nombre = $rol');
        bind.rol = rol;
      }
      if (q !== undefined) {
        condiciones.push("(u.nombre_completo LIKE $q ESCAPE '\\\\' OR u.correo LIKE $q ESCAPE '\\\\')");
        bind.q = `%${escaparLike(q)}%`;
      }
      const donde = condiciones.length === 0 ? '' : ` WHERE ${condiciones.join(' AND ')}`;
      const desde = ' FROM usuarios u JOIN roles r ON r.id_rol = u.id_rol';
      const columnas = datosPersonales ? ', u.nombre_completo, u.correo, u.telefono, u.fecha_nacimiento' : '';
      const filas = await consultar(`SELECT u.id_usuario, r.nombre AS rol, u.estado${columnas}${desde}${donde} ORDER BY u.id_usuario ASC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total${desde}${donde}`, bind);
      return {
        total: Number(conteo[0]?.total ?? 0),
        filas: filas.map((fila) => ({
          id_usuario: String(fila.id_usuario),
          rol: fila.rol,
          estado: fila.estado,
          ...(datosPersonales ? { nombre_completo: fila.nombre_completo, correo: fila.correo, telefono: aTexto(fila.telefono), fecha_nacimiento: aFechaNacimiento(fila.fecha_nacimiento) } : {})
        }))
      };
    }, 'consulta_fallida');
  }

  async function buscarCuenta(idUsuario, { datosPersonales = false } = {}) {
    exigirIdentificador(idUsuario);
    return ejecutar(async () => {
      const columnas = datosPersonales ? ', u.nombre_completo, u.correo, u.telefono, u.fecha_nacimiento' : '';
      const filas = await consultar(`SELECT u.id_usuario, r.nombre AS rol, u.estado, u.created_at, u.updated_at${columnas} FROM usuarios u JOIN roles r ON r.id_rol = u.id_rol WHERE u.id_usuario = CAST($idUsuario AS SIGNED)`, { idUsuario });
      const fila = filas[0];
      if (fila === undefined) return null;
      return {
        id_usuario: String(fila.id_usuario),
        rol: fila.rol,
        estado: fila.estado,
        created_at: aFecha(fila.created_at),
        updated_at: aFecha(fila.updated_at),
        ...(datosPersonales ? { nombre_completo: fila.nombre_completo, correo: fila.correo, telefono: aTexto(fila.telefono), fecha_nacimiento: aFechaNacimiento(fila.fecha_nacimiento) } : {})
      };
    }, 'consulta_fallida');
  }

  async function bloquearAdministradoresActivos(transaction) {
    exigirTransaccion(transaction);
    return ejecutar(async () => {
      const filas = await consultar('SELECT u.id_usuario FROM usuarios u JOIN roles r ON r.id_rol = u.id_rol WHERE r.nombre = $rol AND u.estado = $estado ORDER BY u.id_usuario ASC FOR UPDATE', { rol: ROL_ADMINISTRADOR, estado: 'activo' }, transaction);
      return filas.map((fila) => String(fila.id_usuario));
    }, 'consulta_fallida');
  }

  async function leerCuentaBloqueada(idUsuario, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idUsuario);
    return ejecutar(async () => {
      const filas = await consultar('SELECT u.id_usuario, r.nombre AS rol, u.estado FROM usuarios u JOIN roles r ON r.id_rol = u.id_rol WHERE u.id_usuario = CAST($idUsuario AS SIGNED) FOR UPDATE', { idUsuario }, transaction);
      const fila = filas[0];
      if (fila === undefined) return null;
      return { id_usuario: String(fila.id_usuario), rol: fila.rol, estado: fila.estado };
    }, 'consulta_fallida');
  }

  async function cambiarRol({ idUsuario, rol, fecha }, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idUsuario);
    if (typeof rol !== 'string' || !(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new ErrorCuentasAdminRepository('entrada_invalida');
    return ejecutar(async () => {
      const afectadas = await consultar('UPDATE usuarios SET id_rol = (SELECT id_rol FROM roles WHERE nombre = $rol), updated_at = $fecha WHERE id_usuario = CAST($idUsuario AS SIGNED)', { idUsuario, rol, fecha }, transaction, 'BULKUPDATE');
      return Number(afectadas);
    }, 'escritura_fallida');
  }

  async function cambiarEstado({ idUsuario, estado, fecha }, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idUsuario);
    if (!['activo', 'inactivo'].includes(estado) || !(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new ErrorCuentasAdminRepository('entrada_invalida');
    return ejecutar(async () => {
      const afectadas = await consultar('UPDATE usuarios SET estado = $estado, updated_at = $fecha WHERE id_usuario = CAST($idUsuario AS SIGNED)', { idUsuario, estado, fecha }, transaction, 'BULKUPDATE');
      return Number(afectadas);
    }, 'escritura_fallida');
  }

  async function crearCuentaAdministrativa({ nombre_completo, correo, telefono = null, password_hash, fecha }, transaction) {
    exigirTransaccion(transaction);
    if ([nombre_completo, correo, password_hash].some((valor) => typeof valor !== 'string' || valor === '') || (telefono !== null && typeof telefono !== 'string') || !HASH_ADMITIDO.test(password_hash) || !(fecha instanceof Date) || Number.isNaN(fecha.getTime())) {
      throw new ErrorCuentasAdminRepository('entrada_invalida');
    }
    let rol;
    try {
      rol = await rolModel.findOne({ attributes: ['id_rol'], where: { nombre: ROL_ADMINISTRADOR }, transaction, raw: true, logging: false });
    } catch (error) {
      throw new ErrorCuentasAdminRepository(clasificar(error, 'consulta_fallida'));
    }
    if (!esIdentificadorValido(rol?.id_rol === undefined ? undefined : String(rol.id_rol))) throw new ErrorCuentasAdminRepository('rol_no_disponible');
    let creado;
    try {
      creado = await usuarioModel.create({ id_rol: rol.id_rol, nombre_completo, correo, telefono, password_hash, estado: 'activo', created_at: fecha, updated_at: fecha }, { fields: ['id_rol', 'nombre_completo', 'correo', 'telefono', 'password_hash', 'estado', 'created_at', 'updated_at'], transaction, logging: false });
    } catch (error) {
      throw new ErrorCuentasAdminRepository(esCorreoDuplicado(error) ? 'correo_duplicado' : clasificar(error, 'escritura_fallida'));
    }
    const generado = creado?.id_usuario;
    const id_usuario = Number.isSafeInteger(generado) ? String(generado) : generado;
    if (!esIdentificadorValido(id_usuario)) throw new ErrorCuentasAdminRepository('identificador_no_disponible');
    return { id_usuario };
  }

  async function listarPermisosDeRol(nombreRol) {
    return ejecutar(async () => {
      const roles = await consultar('SELECT id_rol FROM roles WHERE nombre = $rol', { rol: nombreRol });
      if (roles[0] === undefined) return null;
      const filas = await consultar('SELECT p.codigo AS codigo, p.descripcion AS descripcion, CASE WHEN rp.id_rol IS NULL THEN 0 ELSE 1 END AS asignado FROM permisos p LEFT JOIN rol_permisos rp ON rp.id_permiso = p.id_permiso AND rp.id_rol = $idRol ORDER BY p.codigo ASC', { idRol: String(roles[0].id_rol) });
      return filas.map((fila) => ({ codigo: fila.codigo, descripcion: aTexto(fila.descripcion), asignado: Number(fila.asignado) === 1 }));
    }, 'consulta_fallida');
  }

  async function bloquearRol(nombreRol, transaction) {
    exigirTransaccion(transaction);
    return ejecutar(async () => {
      const filas = await consultar('SELECT id_rol FROM roles WHERE nombre = $rol FOR UPDATE', { rol: nombreRol }, transaction);
      return filas[0] === undefined ? null : { id_rol: String(filas[0].id_rol) };
    }, 'consulta_fallida');
  }

  async function buscarPermiso(codigo, transaction) {
    exigirTransaccion(transaction);
    return ejecutar(async () => {
      const filas = await consultar('SELECT id_permiso FROM permisos WHERE codigo = $codigo', { codigo }, transaction);
      return filas[0] === undefined ? null : { id_permiso: String(filas[0].id_permiso) };
    }, 'consulta_fallida');
  }

  async function existeAsignacion({ idRol, idPermiso }, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idRol);
    exigirIdentificador(idPermiso);
    return ejecutar(async () => {
      const filas = await consultar('SELECT 1 AS existe FROM rol_permisos WHERE id_rol = CAST($idRol AS SIGNED) AND id_permiso = CAST($idPermiso AS SIGNED)', { idRol, idPermiso }, transaction);
      return filas[0] !== undefined;
    }, 'consulta_fallida');
  }

  async function retirarAsignacion({ idRol, idPermiso }, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idRol);
    exigirIdentificador(idPermiso);
    return ejecutar(async () => {
      const afectadas = await consultar('DELETE FROM rol_permisos WHERE id_rol = CAST($idRol AS SIGNED) AND id_permiso = CAST($idPermiso AS SIGNED)', { idRol, idPermiso }, transaction, 'BULKDELETE');
      return Number(afectadas);
    }, 'escritura_fallida');
  }

  return Object.freeze({ listarCuentas, buscarCuenta, bloquearAdministradoresActivos, leerCuentaBloqueada, cambiarRol, cambiarEstado, crearCuentaAdministrativa, listarPermisosDeRol, bloquearRol, buscarPermiso, existeAsignacion, retirarAsignacion });
}
