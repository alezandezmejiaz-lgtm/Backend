// RF-130 a RF-139, RF-235, RF-262 y RF-263.
import { AppError, notFound } from '../utils/errors.js';

export const MAX_STOCK = 2147483647;

const view = (inventory) => ({
  idProducto: inventory.idProducto,
  stockActual: inventory.stockActual,
  stockMinimo: inventory.stockMinimo,
  stockBajo: inventory.stockActual <= inventory.stockMinimo,
  agotado: inventory.stockActual === 0
});

const movementView = (m) => ({
  id: m.id,
  idProducto: m.idProducto,
  idUsuario: m.idUsuario,
  tipo: m.tipo,
  cantidadCambio: m.cantidadCambio,
  motivo: m.motivo ?? null,
  fecha: m.fecha
});

export function createInventarioService({ inventarios, auditorias, runInTransaction }) {
  const lockInventory = async (idProducto, transaction) => {
    const inventory = await inventarios.findByProduct(idProducto, { transaction, lock: true });
    if (!inventory) throw notFound('El producto no tiene inventario registrado.');
    return inventory;
  };

  return {
    async list(filters) {
      const { rows, count } = await inventarios.list(filters);
      return {
        datos: rows.map((row) => ({
          ...view(row),
          producto: {
            id: row.producto.id,
            nombre: row.producto.nombre,
            presentacion: row.producto.presentacion ?? null,
            activo: row.producto.activo
          }
        })),
        paginacion: { pagina: filters.pagina, limite: filters.limite, total: count }
      };
    },

    async listMovements(idProducto, filters) {
      if (!(await inventarios.findByProduct(idProducto))) {
        throw notFound('El producto no tiene inventario registrado.');
      }
      const { rows, count } = await inventarios.listMovements(idProducto, filters);
      return {
        datos: rows.map(movementView),
        paginacion: { pagina: filters.pagina, limite: filters.limite, total: count }
      };
    },

    setMinimum(actorId, idProducto, stockMinimo) {
      return runInTransaction(async (transaction) => {
        const inventory = await lockInventory(idProducto, transaction);
        const previous = inventory.stockMinimo;
        await inventarios.update(inventory, { stockMinimo }, { transaction });
        await auditorias.create(
          {
            idUsuario: actorId,
            accion: 'stock_minimo_actualizado',
            entidad: 'inventarios',
            idRegistro: inventory.id,
            detalle: { anterior: previous, nuevo: stockMinimo }
          },
          { transaction }
        );
        return view(inventory);
      });
    },

    // El bloqueo de fila serializa los movimientos concurrentes de un mismo producto.
    registerMovement(actorId, idProducto, { tipo, cantidad, motivo }) {
      return runInTransaction(async (transaction) => {
        const inventory = await lockInventory(idProducto, transaction);
        const change = tipo === 'salida' ? -cantidad : cantidad;
        const previous = inventory.stockActual;
        const next = previous + change;

        if (next < 0) {
          throw new AppError(409, 'STOCK_INSUFICIENTE', 'La operación dejaría existencias negativas.');
        }
        if (next > MAX_STOCK) {
          throw new AppError(409, 'STOCK_FUERA_DE_RANGO', 'La operación supera el máximo de existencias.');
        }

        await inventarios.update(inventory, { stockActual: next }, { transaction });
        const movement = await inventarios.createMovement(
          { idProducto, idUsuario: actorId, tipo, cantidadCambio: change, motivo },
          { transaction }
        );
        await auditorias.create(
          {
            idUsuario: actorId,
            accion: 'movimiento_inventario',
            entidad: 'inventarios',
            idRegistro: inventory.id,
            detalle: { tipo, cambio: change, stockAnterior: previous, stockNuevo: next }
          },
          { transaction }
        );

        return { inventario: view(inventory), movimiento: movementView(movement) };
      });
    }
  };
}
