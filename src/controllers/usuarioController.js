// TSK-077. Traduce HTTP a llamadas de registro y sesion de Usuario, sin reglas de negocio.

// Extrae la credencial de la cabecera Authorization.
const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
// TSK-112: origen por defecto, igual al comportamiento anterior (direccion de la conexion directa).
import { origenDirecto } from '../utils/origenCliente.js';
// Estado HTTP de cada resultado del registro.
const ESTADOS_REGISTRO = Object.freeze({ entrada_invalida: 400, edad_no_permitida: 400, contrasena_debil: 400, correo_duplicado: 409, demasiados_intentos: 429 });

// Crea los manejadores de Usuario; "resolverOrigen" es opcional y por defecto usa la direccion de la conexion directa.
export function crearUsuarioController({ registro, sesion, resolverOrigen = origenDirecto }) {
  // Direccion del cliente usada por los limitadores (TSK-112: la resuelve la dependencia recibida).
  const origenDe = resolverOrigen;
  // Envuelve un manejador asincrono con la respuesta de error.
  const manejar = (trabajo) => async (req, res) => {
    // Ejecuta el trabajo.
    try {
      // Espera su resultado.
      await trabajo(req, res);
    } catch (error) {
      // Registra solo el nombre tecnico de un fallo inesperado, sin valores.
      if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
      // Responde sin detalles internos.
      res.status(error?.estado ?? 503).json({ error: error?.estado ? error.codigo : 'no_disponible' });
    }
  };
  // Devuelve los manejadores disponibles.
  return Object.freeze({
    // Alta publica de una cuenta Usuario.
    registrar: manejar(async (req, res) => {
      // Delega las reglas en el servicio.
      const { resultado } = await registro.registrar(req.body, origenDe(req));
      // Confirma la creacion sin devolver datos personales.
      if (resultado === 'registrado') return res.status(201).json({ registrado: true });
      // Traduce el rechazo; cualquier otro resultado se informa como no disponible.
      return Object.hasOwn(ESTADOS_REGISTRO, resultado) ? res.status(ESTADOS_REGISTRO[resultado]).json({ error: resultado }) : res.status(503).json({ error: 'no_disponible' });
    }),
    // Inicio de sesion.
    iniciarSesion: manejar(async (req, res) => res.json(await sesion.iniciar(req.body, origenDe(req)))),
    // Perfil de la sesion vigente.
    perfil: manejar(async (req, res) => res.json(await sesion.perfil(tokenDe(req)))),
    // Cierre de sesion.
    cerrarSesion: manejar(async (req, res) => {
      // Revoca la credencial recibida.
      await sesion.cerrar(tokenDe(req));
      // Responde sin cuerpo.
      res.status(204).end();
    }),
  });
}
