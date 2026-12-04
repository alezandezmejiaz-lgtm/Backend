import { Router } from 'express';
import { createCatalogoController } from '../controllers/catalogoController.js';
import { authenticate, requireRole } from '../middlewares/authenticate.js';

export function createCatalogoRoutes(services) {
  const router = Router();
  const controller = createCatalogoController(services);

  router.use(authenticate(services.authService), requireRole('Usuario', 'Administrador'));
  router.get('/categorias', controller.categories);
  router.get('/productos', controller.products);
  router.get('/productos/:id', controller.product);

  return router;
}
