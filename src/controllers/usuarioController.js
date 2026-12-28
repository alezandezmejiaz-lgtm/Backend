// TSK-077. Traduce HTTP a llamadas de registro y sesion de Usuario, sin reglas de negocio.

// Extrae la credencial de la cabecera Authorization.
const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
// TSK-112: origen por defecto, igual al comportamiento anterior (direccion de la conexion directa).
import { origenDirecto } from '../utils/origenCliente.js';
import { RETRY_AFTER_CAMBIO_CORREO } from '../services/cambioCorreoService.js';
// Estado HTTP de cada resultado del registro.
const ESTADOS_REGISTRO = Object.freeze({ entrada_invalida: 400, edad_no_permitida: 400, contrasena_debil: 400, correo_duplicado: 409, demasiados_intentos: 429 });

// TSK-118: estado HTTP de cada resultado del canje del codigo de restablecimiento (OP8); todo fallo del codigo comparte un unico rechazo.
const ESTADOS_RESTABLECIMIENTO = Object.freeze({ entrada_invalida: 400, contrasena_debil: 400, codigo_no_valido: 400, demasiados_intentos: 429 });

// Crea los manejadores de Usuario; "resolverOrigen" es opcional y por defecto usa la direccion de la conexion directa.
// TSK-118: "restablecimiento" es opcional; sin el no se expone el canje del codigo de restablecimiento.
export function crearUsuarioController({ registro, sesion, resolverOrigen = origenDirecto, restablecimiento, perfilUsuario, direcciones, cambioCorreo }) {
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
    // TSK-118 (OP8): canje publico del codigo; solo existe si se entrego el servicio de restablecimiento.
    ...(restablecimiento === undefined ? {} : {
      // Responde 200 {restablecido:true} o un unico rechazo; nunca devuelve el codigo, la contrasena ni credenciales.
      restablecer: manejar(async (req, res) => {
        // Delega todas las reglas en el servicio; el origen lo resuelve la dependencia recibida.
        const { resultado } = await restablecimiento.restablecer(req.body, origenDe(req));
        // Exito: no inicia sesion.
        if (resultado === 'restablecido') return res.status(200).json({ restablecido: true });
        // Traduce el rechazo; cualquier otro resultado se informa como no disponible.
        return Object.hasOwn(ESTADOS_RESTABLECIMIENTO, resultado) ? res.status(ESTADOS_RESTABLECIMIENTO[resultado]).json({ error: resultado }) : res.status(503).json({ error: 'no_disponible' });
      }),
      ...(typeof restablecimiento.solicitarRecuperacion !== 'function' ? {} : {
        solicitarRecuperacion: manejar(async (req, res) => {
          const { resultado, reintentoSegundos } = await restablecimiento.solicitarRecuperacion(req.body, origenDe(req));
          if (resultado === 'aceptada') return res.status(202).json({ solicitud: 'aceptada' });
          if (resultado === 'demasiados_intentos') res.set('Retry-After', String(Number.isSafeInteger(reintentoSegundos) && reintentoSegundos > 0 ? reintentoSegundos : 900));
          return Object.hasOwn(ESTADOS_RESTABLECIMIENTO, resultado) ? res.status(ESTADOS_RESTABLECIMIENTO[resultado]).json({ error: resultado }) : res.status(503).json({ error: 'no_disponible' });
        })
      })
    }),
    ...(perfilUsuario === undefined && direcciones === undefined ? {} : {
      autenticarUsuario: async (req, res, next) => {
        try {
          res.locals.usuario = await sesion.autorizar(tokenDe(req));
          next();
        } catch (error) {
          if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
          res.status(error?.estado ?? 503).json({ error: error?.estado ? error.codigo : 'no_disponible' });
        }
      }
    }),
    ...(direcciones === undefined ? {} : {
      listarDirecciones: manejar(async (req, res) => res.status(200).json(await direcciones.listar(res.locals.usuario))),
      crearDireccion: manejar(async (req, res) => res.status(201).json(await direcciones.crear(res.locals.usuario, req.body))),
      actualizarDireccion: manejar(async (req, res) => res.status(200).json(await direcciones.actualizar(res.locals.usuario, req.params.id, req.body))),
      eliminarDireccion: manejar(async (req, res) => {
        await direcciones.eliminar(res.locals.usuario, req.params.id);
        res.status(204).end();
      })
    }),
    ...(perfilUsuario === undefined ? {} : {
      cambiarContrasena: manejar(async (req, res) => res.status(200).json(await perfilUsuario.cambiarContrasena(res.locals.usuario, req.body, origenDe(req)))),
      actualizarPerfil: manejar(async (req, res) => res.status(200).json(await perfilUsuario.actualizarPerfil(res.locals.usuario, req.body)))
    }),
    ...(cambioCorreo === undefined || perfilUsuario === undefined ? {} : {
      solicitarCambioCorreo: manejar(async (req, res) => {
        try {
          const solicitud = await cambioCorreo.solicitar(res.locals.usuario, req.body);
          res.status(202).json(solicitud);
        } catch (error) {
          if (error?.estado === 429) res.set('Retry-After', String(RETRY_AFTER_CAMBIO_CORREO));
          throw error;
        }
      }),
      verificarCambioCorreo: manejar(async (req, res) => {
        try {
          const resultado = await cambioCorreo.verificar(res.locals.usuario, req.body);
          res.status(200).json(resultado);
        } catch (error) {
          if (error?.estado === 429) res.set('Retry-After', String(RETRY_AFTER_CAMBIO_CORREO));
          throw error;
        }
      })
    }),
    // Inicio de sesion.
    iniciarSesion: manejar(async (req, res) => res.json(await sesion.iniciar(req.body, origenDe(req)))),
    // Perfil de la sesion vigente.
    perfil: manejar(async (req, res) => {
      if (perfilUsuario === undefined) return res.json(await sesion.perfil(tokenDe(req)));
      const usuario = await sesion.identificarPerfil(tokenDe(req));
      return res.json(await perfilUsuario.leerPerfil(usuario));
    }),
    // Cierre de sesion.
    cerrarSesion: manejar(async (req, res) => {
      // Revoca la credencial recibida.
      await sesion.cerrar(tokenDe(req));
      // Responde sin cuerpo.
      res.status(204).end();
    }),
  });
}
