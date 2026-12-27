import { ErrorAdministracion } from './administracionService.js';
import { esCorreoValido } from '../validators/registroValidator.js';
import { VIGENCIA_SEGUNDOS, generarCodigoSeisDigitos, huellaSolicitud } from '../utils/solicitudCorreoToken.js';

const MAXIMO_INTENTOS_VERIFICACION = 5;
const MAXIMO_REGISTROS_INTENTOS = 1000;
const RETRY_AFTER_SEGUNDOS = VIGENCIA_SEGUNDOS;
const ASUNTO = 'Código de verificación - Licorería Junín Currinchero';

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const codigoInvalido = () => new ErrorAdministracion(400, 'codigo_invalido');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');
const sinCorreo = () => new ErrorAdministracion(503, 'correo_no_configurado');
const sesionInvalida = () => new ErrorAdministracion(401, 'sesion_no_valida');
const esErrorFormatoHash = (falla) => falla instanceof TypeError && falla.message === 'Hash almacenado no admitido.';

function leerCuerpo(entrada, obligatorios) {
  try {
    if (entrada === null || typeof entrada !== 'object' || Array.isArray(entrada)) return null;
    const claves = Reflect.ownKeys(entrada);
    if (claves.length !== obligatorios.length || !obligatorios.every((campo) => claves.includes(campo))) return null;
    return Object.fromEntries(obligatorios.map((clave) => [clave, entrada[clave]]));
  } catch {
    return null;
  }
}

export const RETRY_AFTER_CAMBIO_CORREO = RETRY_AFTER_SEGUNDOS;

export function crearCambioCorreoService({ repositorio, identidadRepository, verificarContrasena, enTransaccion, crearAuditoria, limitador, enviador, solicitudes, generarCodigo = generarCodigoSeisDigitos, ahoraSegundos = () => Math.floor(Date.now() / 1000), ahora = () => new Date() } = {}) {
  const completo = ['leerPerfil', 'leerCuentaBloqueada', 'actualizarCorreo'].every((nombre) => typeof repositorio?.[nombre] === 'function')
    && typeof identidadRepository?.buscarHashPorId === 'function'
    && [verificarContrasena, enTransaccion, crearAuditoria, generarCodigo, ahoraSegundos, ahora].every((operacion) => typeof operacion === 'function')
    && typeof limitador?.reservar === 'function'
    && typeof enviador?.enviar === 'function';
  if (!completo) throw new TypeError('Dependencias de cambio de correo incompletas.');

  const intentos = new Map();

  const disponible = () => enviador.configurado === true && solicitudes !== undefined && solicitudes !== null;

  async function leerCuenta(usuario) {
    let cuenta;
    try {
      cuenta = await repositorio.leerPerfil(usuario.id_usuario);
    } catch {
      throw noDisponible();
    }
    if (cuenta === null || cuenta.estado !== 'activo' || cuenta.rol !== 'Usuario') throw sesionInvalida();
    return cuenta;
  }

  function registrarIntento(clave, instante) {
    if (intentos.size >= MAXIMO_REGISTROS_INTENTOS) {
      for (const [llave, entrada] of intentos) if (instante >= entrada.fin) intentos.delete(llave);
      if (intentos.size >= MAXIMO_REGISTROS_INTENTOS && !intentos.has(clave)) return false;
    }
    let entrada = intentos.get(clave);
    if (entrada === undefined || instante >= entrada.fin) {
      entrada = { cuenta: 0, fin: instante + VIGENCIA_SEGUNDOS };
      intentos.set(clave, entrada);
    }
    if (entrada.cuenta >= MAXIMO_INTENTOS_VERIFICACION) return false;
    entrada.cuenta += 1;
    return true;
  }

  async function solicitar(usuario, entrada) {
    if (!disponible()) throw sinCorreo();
    const cuerpo = leerCuerpo(entrada, ['correo_nuevo', 'contrasena']);
    if (cuerpo === null || !esCorreoValido(cuerpo.correo_nuevo) || typeof cuerpo.contrasena !== 'string' || cuerpo.contrasena === '' || !cuerpo.contrasena.isWellFormed()) throw invalida();
    const correoNuevo = cuerpo.correo_nuevo.toLowerCase();
    const reservado = limitador.reservar(`usuario:${usuario.id_usuario}`, 'cambio_correo');
    if (reservado.estado !== 'admitido') throw new ErrorAdministracion(429, 'demasiados_intentos');
    const { reserva } = reservado;
    try {
      reserva.contarFallo();
      let hashActual;
      try {
        hashActual = await identidadRepository.buscarHashPorId(usuario.id_usuario);
      } catch {
        throw noDisponible();
      }
      let correcta = false;
      try {
        correcta = typeof hashActual === 'string' && (await verificarContrasena(cuerpo.contrasena, hashActual)) === true;
      } catch (errorVerificacion) {
        if (!esErrorFormatoHash(errorVerificacion)) throw noDisponible();
      }
      if (!correcta) throw new ErrorAdministracion(403, 'credenciales_invalidas');
      const cuenta = await leerCuenta(usuario);
      if (cuenta.correo.toLowerCase() === correoNuevo) throw invalida();
      const codigo = generarCodigo();
      let solicitud;
      try {
        solicitud = await solicitudes.emitir({ idUsuario: usuario.id_usuario, correoNuevo, correoActual: cuenta.correo, codigo });
      } catch {
        throw noDisponible();
      }
      try {
        await enviador.enviar({ destino: correoNuevo, asunto: ASUNTO, texto: `Licorería Junín Currinchero\n\nTu código de verificación es: ${codigo}\n\nTiene una vigencia de 15 minutos. Si no solicitaste este cambio, ignora este mensaje.\n` });
      } catch {
        throw noDisponible();
      }
      return { solicitud, expira_en_segundos: VIGENCIA_SEGUNDOS };
    } finally {
      reserva.liberarCupo();
    }
  }

  async function verificar(usuario, entrada) {
    if (!disponible()) throw sinCorreo();
    const cuerpo = leerCuerpo(entrada, ['solicitud', 'codigo']);
    if (cuerpo === null || typeof cuerpo.solicitud !== 'string' || typeof cuerpo.codigo !== 'string' || cuerpo.solicitud === '' || cuerpo.solicitud.length > 1024 || cuerpo.codigo.length > 32) throw invalida();
    if (!registrarIntento(`${usuario.id_usuario}:${huellaSolicitud(cuerpo.solicitud)}`, ahoraSegundos())) throw new ErrorAdministracion(429, 'demasiados_intentos');
    const datos = await solicitudes.leer(cuerpo.solicitud);
    const cuenta = await leerCuenta(usuario);
    if (datos === null || datos.idUsuario !== usuario.id_usuario) throw codigoInvalido();
    if (!solicitudes.codigoCoincide({ datos, correoActual: cuenta.correo, codigo: cuerpo.codigo })) throw codigoInvalido();
    if (!esCorreoValido(datos.correoNuevo) || datos.correoNuevo !== datos.correoNuevo.toLowerCase() || cuenta.correo.toLowerCase() === datos.correoNuevo) throw codigoInvalido();
    let correo;
    try {
      correo = await enTransaccion(async (t) => {
        const bloqueada = await repositorio.leerCuentaBloqueada(usuario.id_usuario, t);
        if (bloqueada === null || bloqueada.estado !== 'activo' || bloqueada.rol !== 'Usuario') throw sesionInvalida();
        const fecha = ahora();
        let afectadas;
        try {
          afectadas = await repositorio.actualizarCorreo({ idUsuario: usuario.id_usuario, correoAnterior: cuenta.correo, correoNuevo: datos.correoNuevo, fecha }, t);
        } catch (error) {
          if (error?.codigo === 'correo_duplicado') throw new ErrorAdministracion(409, 'correo_no_disponible');
          throw error;
        }
        if (afectadas !== 1) throw codigoInvalido();
        await crearAuditoria({ id_usuario: usuario.id_usuario, accion: 'actualizar_correo', entidad: 'usuarios', id_registro: usuario.id_usuario, fecha, detalle: { resultado: 'exito' }, created_at: fecha }, t);
        return datos.correoNuevo;
      });
    } catch (error) {
      if (error instanceof ErrorAdministracion) throw error;
      throw noDisponible();
    }
    return { correo };
  }

  return Object.freeze({ solicitar, verificar });
}
