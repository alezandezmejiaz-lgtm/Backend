const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

export function crearSoporteController({ sesionUsuario, sesionAdmin, soporte }) {
  const responderError = (res, error) => {
    const esperado = Boolean(error?.codigo && error?.estado);
    res.set('Cache-Control', 'no-store');
    return res.status(esperado ? error.estado : 503).json({ error: esperado ? error.codigo : 'no_disponible' });
  };
  const manejar = (trabajo, estado = 200) => async (req, res) => {
    try {
      const cuerpo = await trabajo(req, res.locals.actor);
      res.set('Cache-Control', 'no-store').status(estado).json(cuerpo);
    } catch (error) {
      if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
      responderError(res, error);
    }
  };
  const exigir = (autorizar) => async (req, res, next) => {
    try {
      res.locals.actor = await autorizar(tokenDe(req));
      next();
    } catch (error) {
      if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
      responderError(res, error);
    }
  };
  return Object.freeze({
    exigirUsuario: exigir((token) => sesionUsuario.autorizar(token)),
    exigirAdministrador: exigir((token) => sesionAdmin.autenticar(token)),
    crearSolicitud: manejar((req, actor) => soporte.crearSolicitud(actor, req.body), 201),
    listarPropias: manejar((req, actor) => soporte.listarPropias(actor, req.query)),
    detallePropia: manejar((req, actor) => soporte.detallePropia(actor, req.params.id)),
    responderPropia: manejar((req, actor) => soporte.responderPropia(actor, req.params.id, req.body), 201),
    listarAdmin: manejar((req, actor) => soporte.listarAdmin(actor, req.query)),
    detalleAdmin: manejar((req, actor) => soporte.detalleAdmin(actor, req.params.id)),
    responderAdmin: manejar((req, actor) => soporte.responderAdmin(actor, req.params.id, req.body), 201),
    cambiarEstado: manejar((req, actor) => soporte.cambiarEstado(actor, req.params.id, req.body)),
    asignar: manejar((req, actor) => soporte.asignar(actor, req.params.id, req.body)),
    listarAsignables: manejar((req, actor) => soporte.listarAsignables(actor))
  });
}
