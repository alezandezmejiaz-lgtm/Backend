import * as validate from '../validators/catalogValidator.js';
import { id } from '../validators/common.js';

export function createCategoriaController(categoriaService) {
  return {
    async list(req, res) {
      res.json({ datos: await categoriaService.listAdmin() });
    },

    async create(req, res) {
      const categoria = await categoriaService.create(req.user.id, validate.newCategory(req.body));
      res.status(201).json({ categoria });
    },

    async update(req, res) {
      const categoria = await categoriaService.update(
        req.user.id,
        id(req.params.id),
        validate.categoryChanges(req.body)
      );
      res.json({ categoria });
    },

    async remove(req, res) {
      await categoriaService.remove(req.user.id, id(req.params.id));
      res.status(204).end();
    }
  };
}
