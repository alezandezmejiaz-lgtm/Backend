import { Auditoria } from '../models/index.js';

export default {
  // RNF-017: nunca incluir contraseñas, tokens ni secretos en `detalle`.
  create({ idUsuario = null, accion, entidad, idRegistro = null, detalle = null }, { transaction } = {}) {
    return Auditoria.create(
      { idUsuario, accion, entidad, idRegistro, detalle, fecha: new Date() },
      { transaction }
    );
  }
};
