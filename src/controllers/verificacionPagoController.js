const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

export const enviarComprobante = (res, archivo) => res.set({ 'Content-Type': archivo.tipo, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Disposition': `inline; filename="${archivo.nombre}"` }).status(200).send(archivo.contenido);

export function crearVerificacionPagoController({ sesion, verificacion }) {
  const responderError = (res, error) => {
    const esperado = Boolean(error?.codigo && error?.estado);
    res.set('Cache-Control', 'no-store');
    if (esperado && Number.isSafeInteger(error.retryAfter) && error.retryAfter > 0) res.set('Retry-After', String(error.retryAfter));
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
  const responder = (res, cuerpo) => res.set('Cache-Control', 'no-store').status(200).json(cuerpo);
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
    listar: manejar(async (req, res) => responder(res, await verificacion.listar(res.locals.usuario, req.query))),
    detalle: manejar(async (req, res) => responder(res, await verificacion.detalle(res.locals.usuario, req.params.id))),
    comprobante: manejar(async (req, res) => enviarComprobante(res, await verificacion.comprobante(res.locals.usuario, req.params.id))),
    aprobar: manejar(async (req, res) => {
      const resultado = await verificacion.aprobar(res.locals.usuario, req.params.id, req.body);
      responder(res, { pago: resultado.pago, idempotente: resultado.idempotente });
    }),
    rechazar: manejar(async (req, res) => {
      const resultado = await verificacion.rechazar(res.locals.usuario, req.params.id, req.body);
      responder(res, { pago: resultado.pago, idempotente: resultado.idempotente });
    })
  });
}
