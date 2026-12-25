import multer from 'multer';

import { ASISTENTES } from '../services/asistentesService.js';
import { MAXIMO_BYTES_AUDIO, leerDuracionMs } from '../utils/audioMensaje.js';

const tokenDe = (req) => /^Bearer ([A-Za-z0-9._-]{20,2000})$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
const CAMPO_AUDIO = 'audio';
const CAMPO_DURACION = 'duracion_ms';
const LIMITES_AUDIO = Object.freeze({ fileSize: MAXIMO_BYTES_AUDIO, files: 1, fields: 1, parts: 2, fieldSize: 32, fieldNameSize: 20, headerPairs: 20 });

export function crearAsistentesController({ sesionUsuario, sesionAdmin, asistentes, consumo }) {
  const responderError = (res, error) => {
    const esperado = Boolean(error?.codigo && error?.estado);
    res.set('Cache-Control', 'no-store');
    if (esperado && Number.isSafeInteger(error.retryAfter) && error.retryAfter >= 1) res.set('Retry-After', String(error.retryAfter));
    return res.status(esperado ? error.estado : 503).json({ error: esperado ? error.codigo : 'no_disponible' });
  };
  const subirAudio = multer({ storage: multer.memoryStorage(), limits: LIMITES_AUDIO }).single(CAMPO_AUDIO);

  return Object.freeze({
    ...(asistentes === undefined ? {} : {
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
      },
      prepararVoz: (req, res, next) => {
        if (!ASISTENTES.includes(req.params.asistente)) return responderError(res, { estado: 400, codigo: 'entrada_invalida' });
        if (res.locals.usuario?.rol !== 'Usuario') return responderError(res, { estado: 403, codigo: 'sin_permiso' });
        return next();
      },
      abrirSesionVoz: async (req, res) => {
        try {
          const resultado = await asistentes.abrirSesionVoz(res.locals.usuario, req.params.asistente, req.body);
          res.set('Cache-Control', 'no-store').status(201).json(resultado);
        } catch (error) {
          if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
          responderError(res, error);
        }
      },
      cerrarSesionVoz: async (req, res) => {
        try {
          const resultado = await asistentes.cerrarSesionVoz(res.locals.usuario, req.params.asistente, req.params.id);
          res.set('Cache-Control', 'no-store').status(200).json(resultado);
        } catch (error) {
          if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
          responderError(res, error);
        }
      },
      recibirAudio: (req, res, next) => {
        subirAudio(req, res, (error) => {
          if (error) return responderError(res, error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE' ? { estado: 413, codigo: 'audio_demasiado_grande' } : { estado: 400, codigo: 'entrada_invalida' });
          const campos = Object.keys(req.body ?? {});
          const duracionMs = leerDuracionMs(req.body?.[CAMPO_DURACION]);
          if (req.file === undefined || duracionMs === null || campos.length !== 1 || campos[0] !== CAMPO_DURACION) return responderError(res, { estado: 400, codigo: 'entrada_invalida' });
          res.locals.audio = { buffer: req.file.buffer, duracionMs };
          return next();
        });
      },
      consultarVoz: async (req, res) => {
        try {
          const resultado = await asistentes.consultarVoz(res.locals.usuario, req.params.asistente, res.locals.audio);
          res.set('Cache-Control', 'no-store').status(200).json(resultado);
        } catch (error) {
          if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
          responderError(res, error);
        } finally {
          res.locals.audio = undefined;
        }
      }
    }),
    ...(consumo === undefined ? {} : {
      autenticarAdmin: async (req, res, next) => {
        try {
          res.locals.admin = await sesionAdmin.autenticar(tokenDe(req));
          next();
        } catch (error) {
          if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
          responderError(res, error);
        }
      },
      consumo: async (req, res) => {
        try {
          if (Object.keys(req.query ?? {}).length > 0) return responderError(res, { estado: 400, codigo: 'entrada_invalida' });
          res.set('Cache-Control', 'no-store').status(200).json(await consumo.consultar(res.locals.admin));
        } catch (error) {
          if (!error?.estado) console.log(`Fallo interno: ${error?.name ?? 'error'}`);
          responderError(res, error);
        }
      }
    })
  });
}
