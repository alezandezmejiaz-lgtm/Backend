export function registrarRutasCatalogoPublico({ app, controlador }) {
  app.get('/api/categorias', controlador.listarCategorias);
  app.get('/api/productos', controlador.listarProductos);
  if (typeof controlador.listarDestacados === 'function') app.get('/api/productos/destacados', controlador.listarDestacados);
  app.get('/api/productos/:id', controlador.obtenerProducto);
}
