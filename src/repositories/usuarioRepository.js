import { Rol, Usuario } from '../models/index.js';

const withRole = { model: Rol, as: 'rol', attributes: ['nombre'] };

export default {
  findRoleByName(nombre, { transaction, lock } = {}) {
    return Rol.findOne({ where: { nombre }, transaction, lock });
  },

  countByRole(idRol, { transaction } = {}) {
    return Usuario.count({ where: { idRol }, transaction });
  },

  findByEmail(correo) {
    return Usuario.findOne({ where: { correo }, include: withRole });
  },

  findById(id) {
    return Usuario.findByPk(id, {
      attributes: { exclude: ['passwordHash'] },
      include: withRole
    });
  },

  create(data, { transaction } = {}) {
    return Usuario.create(data, { transaction });
  },

  // Solo las columnas necesarias para la consulta administrativa (RF-183, RF-185).
  list({ pagina, limite }) {
    return Usuario.findAndCountAll({
      attributes: ['id', 'nombreCompleto', 'correo', 'telefono', 'estado'],
      include: withRole,
      order: [['id', 'ASC']],
      limit: limite,
      offset: (pagina - 1) * limite
    });
  },

  lockById(id, { transaction }) {
    return Usuario.findByPk(id, {
      attributes: { exclude: ['passwordHash'] },
      transaction,
      lock: true
    });
  },

  updateStatus(user, estado, { transaction }) {
    return user.update({ estado }, { transaction });
  }
};
