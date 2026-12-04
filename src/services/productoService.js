// RF-021 a RF-037, RF-118 a RF-129, RF-235, RF-258 y RF-269.
import { notFound, validationError } from '../utils/errors.js';

const baseView = (product) => ({
  id: product.id,
  nombre: product.nombre,
  descripcion: product.descripcion ?? null,
  marca: product.marca ?? null,
  presentacion: product.presentacion ?? null,
  precio: product.precio,
  imagenUrl: product.imagenUrl ?? null,
  categoria: product.categoria ? { id: product.categoria.id, nombre: product.categoria.nombre } : null
});

// El catálogo público informa disponibilidad, no la cantidad en existencia.
const publicView = (product) => ({
  ...baseView(product),
  disponible: (product.inventario?.stockActual ?? 0) > 0
});

const adminView = (product) => ({
  ...publicView(product),
  activo: product.activo,
  stockActual: product.inventario?.stockActual ?? 0,
  stockMinimo: product.inventario?.stockMinimo ?? 0
});

const page = ({ rows, count }, { pagina, limite }, view) => ({
  datos: rows.map(view),
  paginacion: { pagina, limite, total: count }
});

export function createProductoService({ productos, categorias, inventarios, auditorias, runInTransaction }) {
  const audit = (idUsuario, accion, idRegistro, detalle, transaction) =>
    auditorias.create({ idUsuario, accion, entidad: 'productos', idRegistro, detalle }, { transaction });

  const requireCategory = async (id, transaction) => {
    if (!(await categorias.findById(id, { transaction }))) {
      throw validationError('idCategoria', 'La categoría no existe.');
    }
  };

  const lockProduct = async (id, transaction) => {
    const product = await productos.findById(id, { transaction, lock: true });
    if (!product) throw notFound('El producto no existe.');
    return product;
  };

  return {
    async searchPublic(filters) {
      const result = await productos.search({ ...filters, activo: true, onlyActiveCategory: true });
      return page(result, filters, publicView);
    },

    async getPublic(id) {
      const product = await productos.findDetail(id, { onlyActive: true });
      if (!product) throw notFound('El producto no existe.');
      return publicView(product);
    },

    async searchAdmin(filters) {
      return page(await productos.search(filters), filters, adminView);
    },

    async getAdmin(id) {
      const product = await productos.findDetail(id);
      if (!product) throw notFound('El producto no existe.');
      return adminView(product);
    },

    create(actorId, { stockMinimo = 0, ...data }) {
      return runInTransaction(async (transaction) => {
        await requireCategory(data.idCategoria, transaction);
        const product = await productos.create(data, { transaction });
        // Las existencias nacen en cero y solo cambian mediante movimientos.
        await inventarios.create({ idProducto: product.id, stockActual: 0, stockMinimo }, { transaction });
        await audit(actorId, 'producto_creado', product.id, { precio: data.precio }, transaction);
        return adminView(await productos.findDetail(product.id, { transaction }));
      });
    },

    update(actorId, id, changes) {
      return runInTransaction(async (transaction) => {
        const product = await lockProduct(id, transaction);
        if (changes.idCategoria !== undefined) await requireCategory(changes.idCategoria, transaction);

        const previousPrice = Number(product.precio).toFixed(2);
        await productos.update(product, changes, { transaction });
        await audit(actorId, 'producto_actualizado', id, { campos: Object.keys(changes) }, transaction);

        if (changes.precio !== undefined && changes.precio !== previousPrice) {
          await audit(
            actorId,
            'precio_actualizado',
            id,
            { precioAnterior: previousPrice, precioNuevo: changes.precio },
            transaction
          );
        }
        return adminView(await productos.findDetail(id, { transaction }));
      });
    },

    // RF-128: se elimina solo sin historial; las claves foráneas lo detectan y entonces se desactiva.
    async remove(actorId, id) {
      try {
        await runInTransaction(async (transaction) => {
          const product = await lockProduct(id, transaction);
          await inventarios.removeByProduct(id, { transaction });
          await productos.remove(product, { transaction });
          await audit(actorId, 'producto_eliminado', id, null, transaction);
        });
        return { resultado: 'eliminado' };
      } catch (error) {
        if (error.name !== 'SequelizeForeignKeyConstraintError') throw error;
      }

      await runInTransaction(async (transaction) => {
        const product = await lockProduct(id, transaction);
        await productos.update(product, { activo: false }, { transaction });
        await audit(actorId, 'producto_desactivado', id, { motivo: 'tiene_historial' }, transaction);
      });
      return { resultado: 'desactivado' };
    }
  };
}
