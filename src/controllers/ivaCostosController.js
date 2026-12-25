const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

export function crearIvaCostosController({ sesion, ivaCostos }) {
  const responderError = (res, error) => {
    const esperado = Boolean(error?.codigo && error?.estado);
    res.set('Cache-Control', 'no-store');
    return res.status(esperado ? error.estado : 503).json({ error: esperado ? error.codigo : 'no_disponible' });
  };
  const manejar = (trabajo, estado = 200) => async (req, res) => {
    try {
      const cuerpo = await trabajo(req, res.locals.usuario);
      res.set('Cache-Control', 'no-store').status(estado).json(cuerpo);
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
    listarTarifas: manejar((req, actor) => ivaCostos.listarTarifas(actor, req.query)),
    crearTarifa: manejar((req, actor) => ivaCostos.crearTarifa(actor, req.body), 201),
    actualizarCosto: manejar((req, actor) => ivaCostos.actualizarCosto(actor, req.params.id, req.body))
  });
}
