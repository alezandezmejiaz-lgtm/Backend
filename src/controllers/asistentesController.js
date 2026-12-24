const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

export function crearAsistentesController({ sesionUsuario, sesionAdmin, asistentes }) {
  const responderError = (res, error) => {
    const esperado = Boolean(error?.codigo && error?.estado);
    res.set('Cache-Control', 'no-store');
    return res.status(esperado ? error.estado : 503).json({ error: esperado ? error.codigo : 'no_disponible' });
  };
  return Object.freeze({
    autenticar: async (req, res, next) => {
      const token = tokenDe(req);
      try {
        const actor = await sesionUsuario.autorizar(token);
        res.locals.usuario = { id_usuario: actor.id_usuario, rol: 'Usuario' };
        return next();
      } catch (error) {
        if (error?.estado === 403) {
          res.locals.usuario = { id_usuario: null, rol: 'Otro' };
          return next();
        }
        if (error?.estado === 401) {
          try {
            const admin = await sesionAdmin.autenticar(token);
            res.locals.usuario = { id_usuario: admin.id_usuario, rol: 'Administrador' };
            return next();
          } catch {
            return responderError(res, error);
          }
        }
        if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
        return responderError(res, error);
      }
    },
    consultar: async (req, res) => {
      try {
        const resultado = await asistentes.consultar(res.locals.usuario, req.params.asistente, req.body);
        res.set('Cache-Control', 'no-store').status(200).json(resultado);
      } catch (error) {
        if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
        responderError(res, error);
      }
    }
  });
}
