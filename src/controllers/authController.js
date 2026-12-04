import * as validate from '../validators/authValidator.js';

export function createAuthController(authService) {
  return {
    async register(req, res) {
      const usuario = await authService.register(validate.registration(req.body));
      res.status(201).json({ usuario });
    },

    async login(req, res) {
      res.json(await authService.login(validate.credentials(req.body)));
    },

    me(req, res) {
      res.json({ usuario: req.user });
    },

    async logout(req, res) {
      await authService.logout(req.token);
      res.status(204).end();
    }
  };
}
