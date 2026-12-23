// TSK-088 (4.2.2, incremento 3). Traduce HTTP a la confirmación de pedidos de E8 (Administrador), sin reglas de negocio.
// Nunca registra el cuerpo recibido: solo el nombre técnico de un fallo inesperado.

// Permiso de operación que exige el contrato 4.1.3 §1.1 para E8 (la alta de la fila en rol_permisos es un dato, DP-10).
const PERMISO_CONFIRMAR = 'pedidos.confirmar';

// Extrae la credencial de sesión de la cabecera Authorization.
const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

// Crea los manejadores de E8 con la sesión administrativa y el servicio de confirmación inyectados.
export function crearPedidoAdminController({ sesion, confirmacion, cancelacion, gestion }) {
  // Responde errores esperados con su código, detalle y espera sugerida; los demás, sin detalles. Nunca se almacena en caché.
  const responderError = (res, error) => {
    // Un error esperado trae estado y código.
    const esperado = Boolean(error?.codigo && error?.estado);
    // Cuerpo del error: solo el código y, si el contrato lo prevé, el detalle.
    const cuerpo = { error: esperado ? error.codigo : 'no_disponible' };
    // Añade el detalle solo en errores esperados que lo traen.
    if (esperado && error.detalle !== undefined) cuerpo.detalle = error.detalle;
    // Cabecera de no almacenamiento en caché.
    res.set('Cache-Control', 'no-store');
    // Indica cuántos segundos esperar antes de reintentar cuando el servicio lo sugiere.
    if (esperado && Number.isSafeInteger(error.retryAfter) && error.retryAfter > 0) res.set('Retry-After', String(error.retryAfter));
    // Responde con el estado del error o 503.
    return res.status(esperado ? error.estado : 503).json(cuerpo);
  };
  // Envuelve un manejador asíncrono con la respuesta de error.
  const manejar = (trabajo) => async (req, res) => {
    // Ejecuta el trabajo.
    try {
      // Espera su resultado.
      await trabajo(req, res);
    } catch (error) {
      // Registra solo el nombre técnico de un fallo inesperado, sin valores ni cuerpo.
      if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
      // Responde de forma controlada.
      responderError(res, error);
    }
  };
  // Devuelve los manejadores disponibles.
  return Object.freeze({
    // Middleware que autoriza al Administrador con el permiso pedidos.confirmar antes de leer el cuerpo.
    exigirConfirmador: async (req, res, next) => {
      // Comprueba la sesión, el estado, el rol y el permiso vigentes.
      try {
        // Guarda el administrador autorizado; el identificador nunca proviene del cuerpo ni de la ruta.
        res.locals.usuario = await sesion.autorizar(tokenDe(req), PERMISO_CONFIRMAR);
        // Continúa con la lectura del cuerpo.
        next();
      } catch (error) {
        // Registra solo el nombre técnico de un fallo inesperado.
        if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
        // Deniega por defecto.
        responderError(res, error);
      }
    },
    // Confirma el pedido y responde 200 con el pedido y la marca de idempotencia.
    confirmar: manejar(async (req, res) => {
      // Delega todas las reglas en el servicio; el actor sale de la sesión.
      const resultado = await confirmacion.confirmar(req.params.id, req.body, res.locals.usuario.id_usuario);
      // Responde sin caché, porque contiene datos del pedido.
      res.set('Cache-Control', 'no-store').status(200).json({ pedido: resultado.pedido, idempotente: resultado.idempotente });
    }),
    ...(gestion === undefined ? {} : {
      autenticarGestor: async (req, res, next) => {
        try {
          res.locals.usuario = await sesion.autenticar(tokenDe(req));
          next();
        } catch (error) {
          if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
          responderError(res, error);
        }
      },
      iniciarPreparacion: manejar(async (req, res) => {
        const resultado = await gestion.iniciarPreparacion(res.locals.usuario, req.params.id, req.body);
        res.set('Cache-Control', 'no-store').status(200).json({ pedido: resultado.pedido, idempotente: resultado.idempotente });
      }),
      marcarListo: manejar(async (req, res) => {
        const resultado = await gestion.marcarListo(res.locals.usuario, req.params.id, req.body);
        res.set('Cache-Control', 'no-store').status(200).json({ pedido: resultado.pedido, idempotente: resultado.idempotente });
      }),
      entregar: manejar(async (req, res) => {
        const resultado = await gestion.entregar(res.locals.usuario, req.params.id, req.body);
        res.set('Cache-Control', 'no-store').status(200).json({ pedido: resultado.pedido, idempotente: resultado.idempotente });
      }),
      registrarIncidencia: manejar(async (req, res) => {
        const resultado = await gestion.registrarIncidencia(res.locals.usuario, req.params.id, req.body);
        res.set('Cache-Control', 'no-store').status(200).json({ pedido: resultado.pedido, idempotente: resultado.idempotente });
      })
    }),
    ...(cancelacion === undefined ? {} : {
      autenticarCancelador: async (req, res, next) => {
        try {
          res.locals.usuario = await sesion.autenticar(tokenDe(req));
          next();
        } catch (error) {
          if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
          responderError(res, error);
        }
      },
      cancelar: manejar(async (req, res) => {
        const resultado = await cancelacion.cancelar(res.locals.usuario, req.params.id, req.body);
        res.set('Cache-Control', 'no-store').status(200).json({ pedido: resultado.pedido, idempotente: resultado.idempotente, requiere_devolucion_manual: resultado.requiere_devolucion_manual });
      })
    })
  });
}
