import * as validate from '../validators/catalogValidator.js';
import { id } from '../validators/common.js';

export function createProductoController(productoService) {
  return {
    async list(req, res) {
      res.json(await productoService.searchAdmin(validate.adminSearch(req.query)));
    },

    async detail(req, res) {
      res.json({ producto: await productoService.getAdmin(id(req.params.id)) });
    },

    async create(req, res) {
      const producto = await productoService.create(req.user.id, validate.newProduct(req.body));
      res.status(201).json({ producto });
    },

    async update(req, res) {
      const producto = await productoService.update(
        req.user.id,
        id(req.params.id),
        validate.productChanges(req.body)
      );
      res.json({ producto });
    },

    async remove(req, res) {
      res.json(await productoService.remove(req.user.id, id(req.params.id)));
    }
  };
}
