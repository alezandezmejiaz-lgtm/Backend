// TSK-086 (4.2.2, incremento 1). Traduce HTTP a la llamada de cotización de E17, sin reglas de negocio.
// Nunca registra el token de cotización ni el cuerpo recibido: solo el nombre técnico de un fallo inesperado.

// Extrae la credencial de sesión de la cabecera Authorization.
const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

// Crea los manejadores de E17 con la sesión de Usuario y el servicio de cotización inyectados.
export function crearCotizacionController({ sesion, cotizacion }) {
  // Responde errores esperados con su código y los demás sin detalles; la respuesta nunca se almacena en caché.
  const responderError = (res, error) => res.set('Cache-Control', 'no-store').status(error?.estado ?? 503).json({ error: error?.codigo && error?.estado ? error.codigo : 'no_disponible' });
  // Envuelve un manejador asíncrono con la respuesta de error.
  const manejar = (trabajo) => async (req, res) => {
    // Ejecuta el trabajo.
    try {
      // Espera su resultado.
      await trabajo(req, res);
    } catch (error) {
      // Registra solo el nombre técnico de un fallo inesperado, sin valores ni cuerpo ni token.
      if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
      // Responde de forma controlada.
      responderError(res, error);
    }
  };
  // Devuelve los manejadores disponibles.
  return Object.freeze({
    // Middleware que autoriza al Usuario antes de leer el cuerpo.
    exigirUsuario: async (req, res, next) => {
      // Comprueba la sesión, el estado y el rol vigentes.
      try {
        // Guarda el titular autorizado; el identificador nunca proviene del cuerpo.
        res.locals.usuario = await sesion.autorizar(tokenDe(req));
        // Continúa con la lectura del cuerpo.
        next();
      } catch (error) {
        // Registra solo el nombre técnico de un fallo inesperado.
        if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
        // Deniega por defecto.
        responderError(res, error);
      }
    },
    // Cotiza y responde 200 con la cotización o con el pedido existente de la compra anterior.
    cotizar: manejar(async (req, res) => {
      // Delega todas las reglas en el servicio; el titular sale de la sesión.
      const resultado = await cotizacion.cotizar(req.body, res.locals.usuario.id_usuario);
      // Responde sin caché, porque contiene datos del titular y un token firmado.
      res.set('Cache-Control', 'no-store').status(200).json(resultado);
    })
  });
}
