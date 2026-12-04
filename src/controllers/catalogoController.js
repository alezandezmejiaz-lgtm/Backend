import { publicSearch } from '../validators/catalogValidator.js';
import { id } from '../validators/common.js';

export function createCatalogoController({ categoriaService, productoService }) {
  return {
    async categories(req, res) {
      res.json({ datos: await categoriaService.listPublic() });
    },

    async products(req, res) {
      res.json(await productoService.searchPublic(publicSearch(req.query)));
    },

    async product(req, res) {
      res.json({ producto: await productoService.getPublic(id(req.params.id)) });
    }
  };
}
