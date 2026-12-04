// RF-011, RF-089 y RF-190. Mecanismo PROVISIONAL, autorizado solo para pruebas: el esquema aprobado
// no tiene tabla de sesiones, así que la revocación se guarda en `auditorias`.
// - `sesion_cerrada`: revoca un token por su identificador (`jti`); nunca se guarda el token.
// - `sesiones_invalidadas`: el id de la última fila es la versión de sesión vigente de la cuenta.
// En ambas, `id_usuario` es el dueño de la sesión. No borrar estas filas mientras pueda quedar
// vigente un token anterior (máximo 24 horas): hacerlo volvería a habilitarlo.
import { Auditoria } from '../models/index.js';

const logout = { accion: 'sesion_cerrada', entidad: 'sesiones' };
const invalidation = { accion: 'sesiones_invalidadas', entidad: 'sesiones' };

const record = (event, idUsuario, detalle, transaction) =>
  Auditoria.create(
    { ...event, idUsuario, idRegistro: idUsuario, detalle, fecha: new Date() },
    { transaction }
  );

export default {
  async isRevoked(idUsuario, jti) {
    const row = await Auditoria.findOne({
      attributes: ['id'],
      where: { ...logout, idUsuario, 'detalle.jti': jti }
    });
    return row !== null;
  },

  revoke({ idUsuario, jti, exp }) {
    return record(logout, idUsuario, { jti, exp });
  },

  // 0 si la cuenta nunca ha tenido una invalidación.
  async version(idUsuario) {
    return Number(await Auditoria.max('id', { where: { ...invalidation, idUsuario } })) || 0;
  },

  invalidate(idUsuario, { motivo, transaction } = {}) {
    return record(invalidation, idUsuario, { motivo }, transaction);
  }
};
