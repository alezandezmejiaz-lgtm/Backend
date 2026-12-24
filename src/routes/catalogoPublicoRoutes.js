export function registrarRutasCatalogoPublico({ app, controlador }) {
  app.get('/api/categorias', controlador.listarCategorias);
  app.get('/api/productos', controlador.listarProductos);
  app.get('/api/productos/:id', controlador.obtenerProducto);
}
