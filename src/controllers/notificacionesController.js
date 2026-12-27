const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

export function crearNotificacionesController({ sesionUsuario, sesionAdmin, notificaciones, push }) {
  const responderError = (res, error) => {
    const esperado = Boolean(error?.codigo && error?.estado);
    res.set('Cache-Control', 'no-store');
    return res.status(esperado ? error.estado : 503).json({ error: esperado ? error.codigo : 'no_disponible' });
  };
  const manejar = (trabajo) => async (req, res) => {
    try {
      await trabajo(req, res);
    } catch (error) {
      if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
      responderError(res, error);
    }
  };
  const exigir = (autorizar) => async (req, res, next) => {
    try {
      res.locals.usuario = await autorizar(tokenDe(req));
      next();
    } catch (error) {
      if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
      responderError(res, error);
    }
  };
  const responder = (res, cuerpo) => res.set('Cache-Control', 'no-store').status(200).json(cuerpo);
  return Object.freeze({
    exigirUsuario: exigir((token) => sesionUsuario.autorizar(token)),
    exigirAdministrador: exigir((token) => sesionAdmin.autenticar(token)),
    listar: manejar(async (req, res) => responder(res, await notificaciones.listar(res.locals.usuario.id_usuario, req.query))),
    marcarLeida: manejar(async (req, res) => responder(res, await notificaciones.marcarLeida(res.locals.usuario.id_usuario, req.params.id))),
    eliminar: manejar(async (req, res) => responder(res, await notificaciones.eliminar(res.locals.usuario.id_usuario, req.params.id))),
    marcarTodas: manejar(async (req, res) => responder(res, await notificaciones.marcarTodas(res.locals.usuario.id_usuario))),
    ...(push === undefined ? {} : {
      tokenBeamsUsuario: manejar(async (req, res) => responder(res, push.generarToken({ rol: 'Usuario', idUsuario: res.locals.usuario.id_usuario }))),
      tokenBeamsAdministrador: manejar(async (req, res) => responder(res, push.generarToken({ rol: 'Administrador', idUsuario: res.locals.usuario.id_usuario })))
    })
  });
}
