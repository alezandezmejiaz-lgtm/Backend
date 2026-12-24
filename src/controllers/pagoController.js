const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

export function crearPagoController({ sesion, datosBancarios }) {
  const responder = (res, error) => {
    if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
    res.set('Cache-Control', 'no-store').status(error?.estado ?? 503).json({ error: error?.estado && error?.codigo ? error.codigo : 'no_disponible' });
  };
  return Object.freeze({
    exigirUsuario: async (req, res, next) => {
      try {
        res.locals.usuario = await sesion.autorizar(tokenDe(req));
        next();
      } catch (error) {
        responder(res, error);
      }
    },
    datosBancarios: async (req, res) => {
      try {
        res.set('Cache-Control', 'no-store').status(200).json(await datosBancarios.leer());
      } catch (error) {
        responder(res, error);
      }
    }
  });
}
