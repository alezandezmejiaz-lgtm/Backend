import { id, objectWith, pagination } from '../validators/common.js';
import * as validate from '../validators/inventoryValidator.js';

export function createInventarioController(inventarioService) {
  return {
    async list(req, res) {
      res.json(await inventarioService.list(validate.inventoryFilters(req.query)));
    },

    async movements(req, res) {
      objectWith({ ...req.query }, ['pagina', 'limite']);
      res.json(await inventarioService.listMovements(id(req.params.idProducto), pagination(req.query)));
    },

    async setMinimum(req, res) {
      const inventario = await inventarioService.setMinimum(
        req.user.id,
        id(req.params.idProducto),
        validate.minimumStock(req.body)
      );
      res.json({ inventario });
    },

    async registerMovement(req, res) {
      const result = await inventarioService.registerMovement(
        req.user.id,
        id(req.params.idProducto),
        validate.movement(req.body)
      );
      res.status(201).json(result);
    }
  };
}
