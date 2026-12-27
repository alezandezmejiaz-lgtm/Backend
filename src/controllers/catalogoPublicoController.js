export function crearCatalogoPublicoController({ catalogo, destacados }) {
  const responderError = (res, error) => {
    const esperado = Boolean(error?.codigo && error?.estado);
    res.set('Cache-Control', 'no-store');
    return res.status(esperado ? error.estado : 503).json({ error: esperado ? error.codigo : 'no_disponible' });
  };
  const manejar = (trabajo) => async (req, res) => {
    try {
      const cuerpo = await trabajo(req);
      res.set('Cache-Control', 'public, max-age=30').status(200).json(cuerpo);
    } catch (error) {
      if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
      responderError(res, error);
    }
  };
  return Object.freeze({
    listarCategorias: manejar((req) => catalogo.listarCategorias(req.query)),
    listarProductos: manejar((req) => catalogo.listarProductos(req.query)),
    obtenerProducto: manejar((req) => catalogo.obtenerProducto(req.params.id, req.query)),
    ...(destacados === undefined ? {} : { listarDestacados: manejar(() => destacados.listarPublicos()) })
  });
}
