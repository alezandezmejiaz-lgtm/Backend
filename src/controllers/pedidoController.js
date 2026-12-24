// TSK-087 (4.2.2, incremento 2). Traduce HTTP al registro de pedidos de E1, sin reglas de negocio.
// Nunca registra el token de cotización ni el cuerpo recibido: solo el nombre técnico de un fallo inesperado.

import { crearRecibirComprobante } from '../middlewares/recibirComprobante.js';
import { enviarComprobante } from './verificacionPagoController.js';

const recibirComprobante = crearRecibirComprobante();

// Extrae la credencial de sesión de la cabecera Authorization.
const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

// Crea los manejadores de E1 con la sesión de Usuario y el servicio de pedidos inyectados.
export function crearPedidoController({ sesion, pedidos, cancelacion, comprobantes }) {
  // Responde errores esperados con su código, detalle y espera sugerida; los demás, sin detalles. Nunca se almacena en caché.
  const responderError = (res, error) => {
    // Un error esperado trae estado y código; cualquier otro se responde como indisponibilidad genérica.
    const esperado = Boolean(error?.codigo && error?.estado);
    // Cuerpo del error: solo el código y, si el contrato lo prevé, el detalle.
    const cuerpo = { error: esperado ? error.codigo : 'no_disponible' };
    // Añade el detalle solo en errores esperados que lo traen.
    if (esperado && error.detalle !== undefined) cuerpo.detalle = error.detalle;
    // Cabeceras de la respuesta de error.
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
    leerMultipart: (req, res, next) => recibirComprobante(req, res, (error) => (error ? responderError(res, error) : next())),
    ...(comprobantes === undefined ? {} : {
      comprobante: manejar(async (req, res) => enviarComprobante(res, await comprobantes.comprobanteDelTitular(res.locals.usuario.id_usuario, req.params.id)))
    }),
    ...(cancelacion === undefined ? {} : {
      cancelarPropio: manejar(async (req, res) => {
        const resultado = await cancelacion.cancelar(res.locals.usuario.id_usuario, req.params.id, req.body);
        res.set('Cache-Control', 'no-store').status(200).json({ pedido: resultado.pedido, idempotente: resultado.idempotente });
      })
    }),
    // Registra el pedido: 201 si es nuevo y 200 si ya existía con el mismo contenido.
    registrar: manejar(async (req, res) => {
      // Delega todas las reglas en el servicio; el titular sale de la sesión.
      const resultado = await pedidos.registrar(req.body, res.locals.usuario.id_usuario, req.is('multipart/form-data') ? { multipart: true, archivo: req.file } : undefined);
      // Responde sin caché, porque contiene datos del titular.
      res.set('Cache-Control', 'no-store').status(resultado.idempotente ? 200 : 201).json({ pedido: resultado.pedido, idempotente: resultado.idempotente });
    })
  });
}
