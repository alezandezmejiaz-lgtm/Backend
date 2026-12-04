import { col, Op, where as sqlWhere } from 'sequelize';
import { Inventario, MovimientoInventario, Producto } from '../models/index.js';

export default {
  list({ estado, limite, pagina }) {
    let where;
    if (estado === 'agotado') where = { stockActual: 0 };
    if (estado === 'bajo') where = sqlWhere(col('stock_actual'), Op.lte, col('stock_minimo'));

    return Inventario.findAndCountAll({
      where,
      include: { model: Producto, as: 'producto', attributes: ['id', 'nombre', 'presentacion', 'activo'] },
      order: [['idProducto', 'ASC']],
      limit: limite,
      offset: (pagina - 1) * limite
    });
  },

  findByProduct(idProducto, { transaction, lock } = {}) {
    return Inventario.findOne({ where: { idProducto }, transaction, lock });
  },

  create(data, { transaction } = {}) {
    return Inventario.create(data, { transaction });
  },

  update(inventario, changes, { transaction } = {}) {
    return inventario.update(changes, { transaction });
  },

  removeByProduct(idProducto, { transaction } = {}) {
    return Inventario.destroy({ where: { idProducto }, transaction });
  },

  createMovement(data, { transaction } = {}) {
    return MovimientoInventario.create({ ...data, fecha: new Date() }, { transaction });
  },

  listMovements(idProducto, { limite, pagina }) {
    return MovimientoInventario.findAndCountAll({
      where: { idProducto },
      order: [['fecha', 'DESC'], ['id', 'DESC']],
      limit: limite,
      offset: (pagina - 1) * limite
    });
  }
};
