// TSK-091 (4.2.2, consultas). Traduce HTTP a las consultas de pedidos E2, E3, E6 y E7, sin reglas de negocio.
// Nunca registra parámetros, cuerpos ni respuestas: solo el nombre técnico de un fallo inesperado.

// Permiso de lectura que el contrato 4.1.3 §1.1 propone para E6 y E7 (alta de la fila en rol_permisos = dato, DP-10 NO aprobada).
const PERMISO_CONSULTAR = 'pedidos.consultar';

// Extrae la credencial de sesión de la cabecera Authorization.
const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

// Crea los manejadores con las sesiones de Usuario y de Administrador y el servicio de consulta inyectados.
export function crearPedidoConsultaController({ sesionUsuario, sesionAdmin, consulta }) {
  // Responde errores esperados con su código; los demás, sin detalles. Nunca se almacena en caché.
  const responderError = (res, error) => {
    // Un error esperado trae estado y código.
    const esperado = Boolean(error?.codigo && error?.estado);
    // Cabecera de no almacenamiento en caché.
    res.set('Cache-Control', 'no-store');
    // Responde con el estado del error o 503 y solo el código.
    return res.status(esperado ? error.estado : 503).json({ error: esperado ? error.codigo : 'no_disponible' });
  };
  // Envuelve un manejador asíncrono con la respuesta de error.
  const manejar = (trabajo) => async (req, res) => {
    // Ejecuta el trabajo.
    try {
      // Espera su resultado.
      await trabajo(req, res);
    } catch (error) {
      // Registra solo el nombre técnico de un fallo inesperado, sin valores.
      if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
      // Responde de forma controlada.
      responderError(res, error);
    }
  };
  // Crea un middleware de autorización a partir de una función que valida la credencial.
  const exigir = (autorizar) => async (req, res, next) => {
    // Comprueba la sesión, el estado, el rol y, si aplica, el permiso vigentes.
    try {
      // Guarda el actor autorizado; el identificador nunca proviene de la consulta ni de la ruta.
      res.locals.usuario = await autorizar(tokenDe(req));
      // Continúa con la consulta.
      next();
    } catch (error) {
      // Registra solo el nombre técnico de un fallo inesperado.
      if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
      // Deniega por defecto.
      responderError(res, error);
    }
  };
  // Responde 200 sin caché con el cuerpo entregado por el servicio.
  const responder = (res, cuerpo) => res.set('Cache-Control', 'no-store').status(200).json(cuerpo);
  // Devuelve los manejadores disponibles.
  return Object.freeze({
    // Middleware que autoriza al Usuario titular.
    exigirUsuario: exigir((token) => sesionUsuario.autorizar(token)),
    // Middleware que autoriza al Administrador con el permiso de lectura de pedidos.
    exigirConsultor: exigir((token) => sesionAdmin.autorizar(token, PERMISO_CONSULTAR)),
    // E2: lista propia.
    listarPropios: manejar(async (req, res) => responder(res, await consulta.listarPropios(req.query, res.locals.usuario.id_usuario))),
    // E3: detalle propio; la consulta se pasa para que el servicio rechace cualquier parámetro (el contrato no documenta ninguno).
    detallePropio: manejar(async (req, res) => responder(res, await consulta.detallePropio(req.params.id, res.locals.usuario.id_usuario, req.query))),
    // E6: lista administrativa.
    listarAdmin: manejar(async (req, res) => responder(res, await consulta.listarAdmin(req.query))),
    // E7: detalle administrativo; la consulta se pasa para que el servicio rechace cualquier parámetro.
    detalleAdmin: manejar(async (req, res) => responder(res, await consulta.detalleAdmin(req.params.id, req.query)))
  });
}
