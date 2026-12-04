// RF-018, RF-167 a RF-174 y RF-235.
import { AppError, notFound } from '../utils/errors.js';

const duplicated = () => new AppError(409, 'CATEGORIA_DUPLICADA', 'Ya existe una categoría con ese nombre.');

const view = (category) => ({
  id: category.id,
  nombre: category.nombre,
  descripcion: category.descripcion ?? null,
  imagenUrl: category.imagenUrl ?? null,
  activo: category.activo
});

export function createCategoriaService({ categorias, auditorias, runInTransaction }) {
  const audit = (idUsuario, accion, idRegistro, detalle, transaction) =>
    auditorias.create({ idUsuario, accion, entidad: 'categorias', idRegistro, detalle }, { transaction });

  const lockCategory = async (id, transaction) => {
    const category = await categorias.findById(id, { transaction, lock: true });
    if (!category) throw notFound('La categoría no existe.');
    return category;
  };

  const translate = (error) => {
    if (error.name === 'SequelizeUniqueConstraintError') return duplicated();
    if (error.name === 'SequelizeForeignKeyConstraintError') {
      return new AppError(409, 'CATEGORIA_CON_PRODUCTOS', 'La categoría tiene productos: desactívela.');
    }
    return error;
  };

  const run = async (work) => {
    try {
      return await runInTransaction(work);
    } catch (error) {
      throw translate(error);
    }
  };

  return {
    async listPublic() {
      const rows = await categorias.listActive();
      return rows.map((c) => ({
        id: c.id,
        nombre: c.nombre,
        descripcion: c.descripcion ?? null,
        imagenUrl: c.imagenUrl ?? null
      }));
    },

    async listAdmin() {
      const rows = await categorias.listWithProductCount();
      return rows.map((c) => ({ ...view(c), totalProductos: Number(c.get('totalProductos')) }));
    },

    create(actorId, data) {
      return run(async (transaction) => {
        const category = await categorias.create(data, { transaction });
        await audit(actorId, 'categoria_creada', category.id, { nombre: category.nombre }, transaction);
        return view(category);
      });
    },

    update(actorId, id, changes) {
      return run(async (transaction) => {
        const category = await lockCategory(id, transaction);
        await categorias.update(category, changes, { transaction });
        await audit(actorId, 'categoria_actualizada', category.id, { campos: Object.keys(changes) }, transaction);
        return view(category);
      });
    },

    remove(actorId, id) {
      return run(async (transaction) => {
        const category = await lockCategory(id, transaction);
        await categorias.remove(category, { transaction });
        await audit(actorId, 'categoria_eliminada', id, { nombre: category.nombre }, transaction);
      });
    }
  };
}
