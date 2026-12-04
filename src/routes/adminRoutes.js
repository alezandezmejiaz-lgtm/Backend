import { Router } from 'express';
import { PERMISSIONS as P } from '../config/permissions.js';
import { createCategoriaController } from '../controllers/categoriaController.js';
import { createInventarioController } from '../controllers/inventarioController.js';
import { createProductoController } from '../controllers/productoController.js';
import { createUsuarioController } from '../controllers/usuarioController.js';
import { authenticate, requirePermission, requireRole } from '../middlewares/authenticate.js';

export function createAdminRoutes(
  { authService, categoriaService, productoService, inventarioService, usuarioService },
  { authorizeAdmin } = {}
) {
  const router = Router();
  const categorias = createCategoriaController(categoriaService);
  const productos = createProductoController(productoService);
  const inventario = createInventarioController(inventarioService);
  const usuarios = createUsuarioController(usuarioService);
  const can = (permission) => requirePermission(permission, authorizeAdmin);

  router.use(authenticate(authService), requireRole('Administrador'));

  router.get('/usuarios', can(P.USUARIOS_CONSULTAR), usuarios.list);

  router.get('/categorias', can(P.CATEGORIAS_CONSULTAR), categorias.list);
  router.post('/categorias', can(P.CATEGORIAS_GESTIONAR), categorias.create);
  router.patch('/categorias/:id', can(P.CATEGORIAS_GESTIONAR), categorias.update);
  router.delete('/categorias/:id', can(P.CATEGORIAS_GESTIONAR), categorias.remove);

  router.get('/productos', can(P.PRODUCTOS_CONSULTAR), productos.list);
  router.get('/productos/:id', can(P.PRODUCTOS_CONSULTAR), productos.detail);
  router.post('/productos', can(P.PRODUCTOS_GESTIONAR), productos.create);
  router.patch('/productos/:id', can(P.PRODUCTOS_GESTIONAR), productos.update);
  router.delete('/productos/:id', can(P.PRODUCTOS_GESTIONAR), productos.remove);

  router.get('/inventario', can(P.INVENTARIO_CONSULTAR), inventario.list);
  router.patch('/inventario/:idProducto', can(P.INVENTARIO_GESTIONAR), inventario.setMinimum);
  router.get('/inventario/:idProducto/movimientos', can(P.INVENTARIO_CONSULTAR), inventario.movements);
  router.post('/inventario/:idProducto/movimientos', can(P.INVENTARIO_GESTIONAR), inventario.registerMovement);

  return router;
}
