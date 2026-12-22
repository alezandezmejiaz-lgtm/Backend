// Traduce HTTP a llamadas de servicio, sin reglas de negocio.

// Extrae la credencial de la cabecera Authorization.
const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

// TSK-112: origen por defecto, igual al comportamiento anterior (direccion de la conexion directa).
import { origenDirecto } from '../utils/origenCliente.js';

// Crea los manejadores del panel; "resolverOrigen" es opcional y por defecto usa la direccion de la conexion directa.
export function crearAdministracionController({ sesion, administracion, resolverOrigen = origenDirecto }) {
  // Responde errores esperados con su codigo y los demas sin detalles.
  const responderError = (res, error) => res.status(error?.estado ?? 503).json({ error: error?.codigo && error?.estado ? error.codigo : 'no_disponible' });
  // Envuelve un manejador asincrono con la respuesta de error.
  const manejar = (trabajo) => async (req, res) => {
    // Ejecuta el trabajo.
    try {
      // Espera su resultado.
      await trabajo(req, res);
    } catch (error) {
      // Registra solo el codigo tecnico, sin valores ni sentencias.
      if (!error?.estado) console.log(`Fallo interno: ${error?.original?.code ?? error?.name ?? 'error'}`);
      // Responde de forma controlada.
      responderError(res, error);
    }
  };
  // Devuelve los manejadores disponibles.
  return Object.freeze({
    // Inicio de sesion; el origen lo resuelve la dependencia recibida (TSK-112).
    iniciarSesion: manejar(async (req, res) => res.json(await sesion.iniciar(req.body, resolverOrigen(req)))),
    // Cierre de sesion.
    cerrarSesion: manejar(async (req, res) => {
      // Revoca la credencial recibida.
      await sesion.cerrar(tokenDe(req));
      // Responde sin cuerpo.
      res.status(204).end();
    }),
    // Middleware que autoriza antes de leer el cuerpo.
    exigirAdministrador: async (req, res, next) => {
      // Comprueba la sesion.
      try {
        // Guarda el usuario autorizado para la auditoria.
        res.locals.usuario = await sesion.autorizar(tokenDe(req));
        // Continua.
        next();
      } catch (error) {
        // Deniega por defecto.
        responderError(res, error);
      }
    },
    // Listado de categorias y productos.
    consultar: manejar(async (req, res) => res.json(await administracion.consultar())),
    // Alta de categoria.
    crearCategoria: manejar(async (req, res) => res.status(201).json(await administracion.crearCategoria(req.body, res.locals.usuario.id_usuario))),
    // Alta de producto.
    crearProducto: manejar(async (req, res) => res.status(201).json(await administracion.crearProducto(req.body, res.locals.usuario.id_usuario))),
    // Responde 200 con el estado resultante del producto cuyo identificador llega en la ruta (RF-127).
    cambiarEstadoProducto: manejar(async (req, res) => res.json(await administracion.cambiarEstadoProducto(req.params.id, req.body, res.locals.usuario.id_usuario))),
  });
}
