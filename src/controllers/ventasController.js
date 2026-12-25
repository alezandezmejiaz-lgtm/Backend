const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

export function crearVentasController({ sesion, ventas }) {
  const responderError = (res, error) => {
    const esperado = Boolean(error?.codigo && error?.estado);
    res.set('Cache-Control', 'no-store');
    return res.status(esperado ? error.estado : 503).json({ error: esperado ? error.codigo : 'no_disponible' });
  };
  const manejar = (trabajo, estadoDe = () => 200) => async (req, res) => {
    try {
      const cuerpo = await trabajo(req, res.locals.usuario);
      res.set('Cache-Control', 'no-store').status(estadoDe(cuerpo)).json(cuerpo);
    } catch (error) {
      if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
      responderError(res, error);
    }
  };
  return Object.freeze({
    autenticarAdmin: async (req, res, next) => {
      try {
        res.locals.usuario = await sesion.autenticar(tokenDe(req));
        next();
      } catch (error) {
        if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
        responderError(res, error);
      }
    },
    listarVentas: manejar((req, actor) => ventas.listarVentas(actor, req.query)),
    obtenerVenta: manejar((req, actor) => ventas.obtenerVenta(actor, req.params.id)),
    anularVenta: manejar((req, actor) => ventas.anularVenta(actor, req.params.id, req.body, req.get('Idempotency-Key'))),
    registrarVenta: manejar((req, actor) => ventas.registrarVenta(actor, req.body, req.get('Idempotency-Key')), (cuerpo) => (cuerpo.repetida ? 200 : 201))
  });
}
