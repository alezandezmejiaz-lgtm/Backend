import { objectWith, pagination } from '../validators/common.js';

export function createUsuarioController(usuarioService) {
  return {
    async list(req, res) {
      objectWith({ ...req.query }, ['pagina', 'limite']);
      res.json(await usuarioService.list(pagination(req.query)));
    }
  };
}
