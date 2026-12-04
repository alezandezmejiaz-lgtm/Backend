import { Op } from 'sequelize';
import { Categoria, Inventario, Producto } from '../models/index.js';

const ORDERS = {
  nombre: [['nombre', 'ASC'], ['id', 'ASC']],
  precio_asc: [['precio', 'ASC'], ['id', 'ASC']],
  precio_desc: [['precio', 'DESC'], ['id', 'ASC']]
};

// Los comodines escritos por el usuario se buscan como texto literal.
const likePattern = (word) => `%${word.replace(/[\\%_]/g, '\\$&')}%`;

function include({ onlyActiveCategory, disponible }) {
  const inventory = { model: Inventario, as: 'inventario', attributes: ['stockActual', 'stockMinimo'] };
  if (disponible !== undefined) {
    inventory.required = true;
    inventory.where = { stockActual: disponible ? { [Op.gt]: 0 } : 0 };
  }

  const category = { model: Categoria, as: 'categoria', attributes: ['id', 'nombre'] };
  if (onlyActiveCategory) {
    category.required = true;
    category.where = { activo: true };
  }

  return [category, inventory];
}

export default {
  search({ palabras = [], idCategoria, activo, disponible, onlyActiveCategory = false, orden, limite, pagina }) {
    const where = {};
    if (idCategoria !== undefined) where.idCategoria = idCategoria;
    if (activo !== undefined) where.activo = activo;
    if (palabras.length > 0) {
      where[Op.and] = palabras.map((word) => ({
        [Op.or]: ['nombre', 'descripcion', 'marca', 'presentacion'].map((column) => ({
          [column]: { [Op.like]: likePattern(word) }
        }))
      }));
    }

    return Producto.findAndCountAll({
      where,
      include: include({ onlyActiveCategory, disponible }),
      order: ORDERS[orden] ?? ORDERS.nombre,
      limit: limite,
      offset: (pagina - 1) * limite,
      distinct: true
    });
  },

  findDetail(id, { onlyActive = false, transaction } = {}) {
    const where = { id };
    if (onlyActive) where.activo = true;

    return Producto.findOne({
      where,
      include: include({ onlyActiveCategory: onlyActive }),
      transaction
    });
  },

  findById(id, { transaction, lock } = {}) {
    return Producto.findByPk(id, { transaction, lock });
  },

  create(data, { transaction } = {}) {
    return Producto.create(data, { transaction });
  },

  update(producto, changes, { transaction } = {}) {
    return producto.update(changes, { transaction });
  },

  remove(producto, { transaction } = {}) {
    return producto.destroy({ transaction });
  }
};
