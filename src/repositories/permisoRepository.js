import { Permiso, Rol, RolPermiso } from '../models/index.js';

export default {
  findByCode(codigo, { transaction } = {}) {
    return Permiso.findOne({ where: { codigo }, transaction });
  },

  create(data, { transaction } = {}) {
    return Permiso.create(data, { transaction });
  },

  async isAssigned(idRol, idPermiso, { transaction } = {}) {
    return (await RolPermiso.findOne({ where: { idRol, idPermiso }, transaction })) !== null;
  },

  assign(idRol, idPermiso, { transaction } = {}) {
    return RolPermiso.create({ idRol, idPermiso }, { transaction });
  },

  async roleHasCode(roleName, codigo) {
    const row = await RolPermiso.findOne({
      include: [
        { model: Rol, as: 'rol', where: { nombre: roleName }, attributes: [], required: true },
        { model: Permiso, as: 'permiso', where: { codigo }, attributes: [], required: true }
      ]
    });
    return row !== null;
  }
};
