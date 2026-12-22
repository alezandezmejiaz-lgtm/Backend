import { ErrorAdministracion } from './administracionService.js';
import { esTextoDeColumna } from '../validators/registroValidator.js';

const MINIMO_CONTRASENA = 8;
const MAXIMO_CONTRASENA = 128;
const MAXIMO_NOMBRE = 150;
const MAXIMO_TELEFONO = 20;
const esErrorFormatoHash = (falla) => falla instanceof TypeError && falla.message === 'Hash almacenado no admitido.';
const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');
const sesionInvalida = () => new ErrorAdministracion(401, 'sesion_no_valida');

function leerCuerpo(entrada, obligatorios, opcionales = []) {
  try {
    if (entrada === null || typeof entrada !== 'object' || Array.isArray(entrada)) return null;
    const claves = Reflect.ownKeys(entrada);
    if (!obligatorios.every((campo) => claves.includes(campo))) return null;
    if (!claves.every((clave) => obligatorios.includes(clave) || opcionales.includes(clave))) return null;
    return Object.fromEntries(claves.map((clave) => [clave, entrada[clave]]));
  } catch {
    return null;
  }
}

export function crearPerfilUsuarioService({ repositorio, identidadRepository, verificarContrasena, generarHash, enTransaccion, crearAuditoria, limitador, ahora = () => new Date() } = {}) {
  const completo = ['leerPerfil', 'leerCuentaBloqueada', 'actualizarPasswordHash', 'actualizarPerfil'].every((nombre) => typeof repositorio?.[nombre] === 'function')
    && typeof identidadRepository?.buscarHashPorId === 'function'
    && [verificarContrasena, generarHash, enTransaccion, crearAuditoria, ahora].every((operacion) => typeof operacion === 'function')
    && typeof limitador?.reservar === 'function';
  if (!completo) throw new TypeError('Dependencias de perfil de usuario incompletas.');

  const auditoria = (usuario, accion, detalle, fecha, t) => crearAuditoria({ id_usuario: usuario.id_usuario, accion, entidad: 'usuarios', id_registro: usuario.id_usuario, fecha, detalle, created_at: fecha }, t);

  async function transaccionar(trabajo) {
    try {
      return await enTransaccion(trabajo);
    } catch (error) {
      if (error instanceof ErrorAdministracion) throw error;
      throw noDisponible();
    }
  }

  async function leerPerfil(usuario) {
    let cuenta;
    try {
      cuenta = await repositorio.leerPerfil(usuario.id_usuario);
    } catch {
      throw noDisponible();
    }
    if (cuenta === null || cuenta.estado !== 'activo' || cuenta.rol !== 'Usuario') throw sesionInvalida();
    return { id_usuario: cuenta.id_usuario, nombre_completo: cuenta.nombre_completo, telefono: cuenta.telefono, correo: cuenta.correo, rol: cuenta.rol };
  }

  async function cambiarContrasena(usuario, entrada, origen) {
    const cuerpo = leerCuerpo(entrada, ['contrasena_actual', 'contrasena_nueva']);
    if (cuerpo === null || typeof cuerpo.contrasena_actual !== 'string' || cuerpo.contrasena_actual === '' || !cuerpo.contrasena_actual.isWellFormed() || typeof cuerpo.contrasena_nueva !== 'string') throw invalida();
    const largo = Array.from(cuerpo.contrasena_nueva).length;
    if (!cuerpo.contrasena_nueva.isWellFormed() || largo < MINIMO_CONTRASENA || largo > MAXIMO_CONTRASENA || cuerpo.contrasena_nueva === cuerpo.contrasena_actual) throw new ErrorAdministracion(400, 'contrasena_debil');
    const reservado = limitador.reservar(origen, `contrasena:${usuario.id_usuario}`);
    if (reservado.estado !== 'admitido') throw new ErrorAdministracion(429, 'demasiados_intentos');
    const { reserva } = reservado;
    try {
      let hashActual;
      try {
        hashActual = await identidadRepository.buscarHashPorId(usuario.id_usuario);
      } catch {
        throw noDisponible();
      }
      let correcta = false;
      try {
        correcta = typeof hashActual === 'string' && (await verificarContrasena(cuerpo.contrasena_actual, hashActual)) === true;
      } catch (errorVerificacion) {
        if (!esErrorFormatoHash(errorVerificacion)) throw noDisponible();
      }
      if (!correcta) {
        reserva.contarFallo();
        throw new ErrorAdministracion(403, 'reautenticacion_invalida');
      }
      let hashNuevo;
      try {
        hashNuevo = await generarHash(cuerpo.contrasena_nueva);
      } catch {
        throw noDisponible();
      }
      await transaccionar(async (t) => {
        const cuenta = await repositorio.leerCuentaBloqueada(usuario.id_usuario, t);
        if (cuenta === null || cuenta.estado !== 'activo' || cuenta.rol !== 'Usuario') throw sesionInvalida();
        if (cuenta.password_hash !== hashActual) throw new ErrorAdministracion(409, 'conflicto');
        const fecha = ahora();
        const afectadas = await repositorio.actualizarPasswordHash({ idUsuario: usuario.id_usuario, hashAnterior: hashActual, hashNuevo, fecha }, t);
        if (afectadas !== 1) throw new ErrorAdministracion(409, 'conflicto');
        await auditoria(usuario, 'cambio_contrasena', { resultado: 'exito' }, fecha, t);
      });
      reserva.liberar();
      return { actualizada: true };
    } finally {
      reserva.liberar();
      reserva.liberarCupo();
    }
  }

  async function actualizarPerfil(usuario, entrada) {
    const cuerpo = leerCuerpo(entrada, [], ['nombre_completo', 'telefono']);
    if (cuerpo === null || Object.keys(cuerpo).length === 0) throw invalida();
    if (cuerpo.nombre_completo !== undefined && !esTextoDeColumna(cuerpo.nombre_completo, MAXIMO_NOMBRE)) throw invalida();
    if (cuerpo.telefono !== undefined && !esTextoDeColumna(cuerpo.telefono, MAXIMO_TELEFONO)) throw invalida();
    return transaccionar(async (t) => {
      const cuenta = await repositorio.leerCuentaBloqueada(usuario.id_usuario, t);
      if (cuenta === null || cuenta.estado !== 'activo' || cuenta.rol !== 'Usuario') throw sesionInvalida();
      const cambios = ['nombre_completo', 'telefono'].filter((campo) => cuerpo[campo] !== undefined && cuerpo[campo] !== cuenta[campo]);
      const resultado = { id_usuario: cuenta.id_usuario, nombre_completo: cuerpo.nombre_completo ?? cuenta.nombre_completo, telefono: cuerpo.telefono ?? cuenta.telefono, rol: cuenta.rol };
      if (cambios.length === 0) return resultado;
      const fecha = ahora();
      const afectadas = await repositorio.actualizarPerfil({ idUsuario: cuenta.id_usuario, ...Object.fromEntries(cambios.map((campo) => [campo, cuerpo[campo]])), fecha }, t);
      if (afectadas !== 1) throw new ErrorAdministracion(409, 'conflicto');
      await auditoria(usuario, 'actualizar_perfil', { resultado: 'exito', campos: cambios }, fecha, t);
      return resultado;
    });
  }

  return Object.freeze({ leerPerfil, cambiarContrasena, actualizarPerfil });
}
