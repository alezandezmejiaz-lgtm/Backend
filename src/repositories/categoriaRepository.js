import { literal } from 'sequelize';
import { Categoria } from '../models/index.js';

export default {
  listActive() {
    return Categoria.findAll({
      where: { activo: true },
      attributes: ['id', 'nombre', 'descripcion', 'imagenUrl'],
      order: [['nombre', 'ASC']]
    });
  },

  listWithProductCount() {
    return Categoria.findAll({
      attributes: {
        include: [
          [
            literal('(SELECT COUNT(*) FROM productos AS p WHERE p.id_categoria = `Categoria`.`id_categoria`)'),
            'totalProductos'
          ]
        ]
      },
      order: [['nombre', 'ASC']]
    });
  },

  findById(id, { transaction, lock } = {}) {
    return Categoria.findByPk(id, { transaction, lock });
  },

  create(data, { transaction } = {}) {
    return Categoria.create(data, { transaction });
  },

  update(categoria, changes, { transaction } = {}) {
    return categoria.update(changes, { transaction });
  },

  remove(categoria, { transaction } = {}) {
    return categoria.destroy({ transaction });
  }
};
