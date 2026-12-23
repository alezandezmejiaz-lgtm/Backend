import { ErrorAdministracion } from './administracionService.js';
import { leerPunto } from '../utils/coordenadas.js';
import { esTextoDeColumna } from '../validators/registroValidator.js';
import { esIdentificadorValido } from '../utils/identificador.js';

export const LIMITE_DIRECCIONES = 10;

const MAXIMO_TEXTO = 255;
const MAXIMO_INTENTOS = 3;
const ESPERA_REINTENTO_MS = 25;
const ESTADO_ACTIVO = 'activo';
const OPERACIONES_REPOSITORIO = ['listar', 'bloquearUsuario', 'contar', 'leerBloqueada', 'crear', 'actualizar', 'quitarPrincipal', 'existeReferenciaPedido', 'eliminar'];

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');
const sesionInvalida = () => new ErrorAdministracion(401, 'sesion_no_valida');
const noEncontrada = () => new ErrorAdministracion(404, 'no_encontrado');

function leerCuerpo(entrada, obligatorios, opcionales) {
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

function leerUbicacion(cuerpo) {
  const tieneLatitud = Object.hasOwn(cuerpo, 'latitud');
  const tieneLongitud = Object.hasOwn(cuerpo, 'longitud');
  if (!tieneLatitud && !tieneLongitud) return undefined;
  if (tieneLatitud !== tieneLongitud) throw invalida();
  if (cuerpo.latitud === null && cuerpo.longitud === null) return null;
  const punto = leerPunto(cuerpo.latitud, cuerpo.longitud);
  if (punto === null) throw invalida();
  return punto;
}

function leerCampos(cuerpo) {
  const campos = {};
  if (cuerpo.direccion !== undefined) {
    if (!esTextoDeColumna(cuerpo.direccion, MAXIMO_TEXTO)) throw invalida();
    campos.direccion = cuerpo.direccion;
  }
  if (cuerpo.referencia !== undefined) {
    if (cuerpo.referencia !== null && !esTextoDeColumna(cuerpo.referencia, MAXIMO_TEXTO)) throw invalida();
    campos.referencia = cuerpo.referencia;
  }
  if (cuerpo.principal !== undefined) {
    if (typeof cuerpo.principal !== 'boolean') throw invalida();
    campos.principal = cuerpo.principal;
  }
  const ubicacion = leerUbicacion(cuerpo);
  if (ubicacion !== undefined) {
    campos.latitud = ubicacion === null ? null : ubicacion.latitud;
    campos.longitud = ubicacion === null ? null : ubicacion.longitud;
  }
  return campos;
}

const proyectar = (direccion) => ({ id_direccion: direccion.id_direccion, direccion: direccion.direccion, referencia: direccion.referencia, latitud: direccion.latitud, longitud: direccion.longitud, principal: direccion.principal });
const nombresCambiados = (campos) => [...new Set(Object.keys(campos).map((campo) => (campo === 'latitud' || campo === 'longitud' ? 'ubicacion' : campo)))];

export function crearDireccionesService({ repositorio, enTransaccion, crearAuditoria, ahora = () => new Date(), esperar = (ms) => new Promise((resolver) => setTimeout(resolver, ms)), limite = LIMITE_DIRECCIONES } = {}) {
  const completo = OPERACIONES_REPOSITORIO.every((nombre) => typeof repositorio?.[nombre] === 'function')
    && [enTransaccion, crearAuditoria, ahora, esperar].every((operacion) => typeof operacion === 'function')
    && Number.isSafeInteger(limite) && limite >= 1;
  if (!completo) throw new TypeError('Dependencias de direcciones incompletas.');

  const esReintentable = (error) => ['interbloqueo', 'espera_bloqueo'].includes(error?.codigo) || [error?.original?.errno, error?.parent?.errno, error?.errno].some((errno) => errno === 1213 || errno === 1205);

  async function transaccionar(trabajo) {
    for (let intento = 1; ; intento += 1) {
      try {
        return await enTransaccion(trabajo);
      } catch (error) {
        if (error instanceof ErrorAdministracion) throw error;
        if (error?.codigo === 'en_uso') throw new ErrorAdministracion(409, 'direccion_en_uso');
        if (!esReintentable(error)) throw noDisponible();
        if (intento >= MAXIMO_INTENTOS) throw new ErrorAdministracion(503, 'conflicto_concurrencia');
        await esperar(ESPERA_REINTENTO_MS * intento);
      }
    }
  }

  const titular = (usuario) => {
    if (!esIdentificadorValido(usuario?.id_usuario)) throw sesionInvalida();
    return usuario.id_usuario;
  };

  async function exigirCuentaActiva(idUsuario, t) {
    const cuenta = await repositorio.bloquearUsuario(idUsuario, t);
    if (cuenta === null || cuenta.estado !== ESTADO_ACTIVO) throw sesionInvalida();
  }

  const auditoria = (idUsuario, accion, idDireccion, detalle, fecha, t) => crearAuditoria({ id_usuario: idUsuario, accion, entidad: 'direcciones', id_registro: idDireccion, fecha, detalle, created_at: fecha }, t);

  async function listar(usuario) {
    const idUsuario = titular(usuario);
    let filas;
    try {
      filas = await repositorio.listar(idUsuario);
    } catch {
      throw noDisponible();
    }
    return { direcciones: filas.map(proyectar), total: filas.length };
  }

  async function crear(usuario, entrada) {
    const idUsuario = titular(usuario);
    const cuerpo = leerCuerpo(entrada, ['direccion'], ['referencia', 'latitud', 'longitud', 'principal']);
    if (cuerpo === null) throw invalida();
    const campos = leerCampos(cuerpo);
    if (typeof campos.direccion !== 'string') throw invalida();
    return transaccionar(async (t) => {
      await exigirCuentaActiva(idUsuario, t);
      const total = await repositorio.contar(idUsuario, t);
      if (total >= limite) throw new ErrorAdministracion(409, 'limite_direcciones');
      const fecha = ahora();
      const principal = campos.principal ?? total === 0;
      if (principal) await repositorio.quitarPrincipal({ idUsuario, fecha }, t);
      const nueva = { direccion: campos.direccion, referencia: campos.referencia ?? null, latitud: campos.latitud ?? null, longitud: campos.longitud ?? null, principal };
      const { id_direccion } = await repositorio.crear({ idUsuario, ...nueva, fecha }, t);
      await auditoria(idUsuario, 'crear_direccion', id_direccion, { resultado: 'exito', con_ubicacion: nueva.latitud !== null }, fecha, t);
      return proyectar({ id_direccion, ...nueva });
    });
  }

  async function actualizar(usuario, idDireccion, entrada) {
    const idUsuario = titular(usuario);
    if (!esIdentificadorValido(idDireccion)) throw invalida();
    const cuerpo = leerCuerpo(entrada, [], ['direccion', 'referencia', 'latitud', 'longitud', 'principal']);
    if (cuerpo === null || Object.keys(cuerpo).length === 0) throw invalida();
    const campos = leerCampos(cuerpo);
    return transaccionar(async (t) => {
      await exigirCuentaActiva(idUsuario, t);
      const actual = await repositorio.leerBloqueada(idDireccion, idUsuario, t);
      if (actual === null) throw noEncontrada();
      const cambios = Object.fromEntries(Object.entries(campos).filter(([campo, valor]) => valor !== actual[campo]));
      if (Object.keys(cambios).length === 0) return proyectar(actual);
      const fecha = ahora();
      if (cambios.principal === true) await repositorio.quitarPrincipal({ idUsuario, fecha }, t);
      if ((await repositorio.actualizar({ idDireccion, idUsuario, valores: cambios, fecha }, t)) !== 1) throw new ErrorAdministracion(409, 'conflicto');
      await auditoria(idUsuario, 'actualizar_direccion', idDireccion, { resultado: 'exito', campos: nombresCambiados(cambios) }, fecha, t);
      return proyectar({ ...actual, ...cambios });
    });
  }

  async function eliminar(usuario, idDireccion) {
    const idUsuario = titular(usuario);
    if (!esIdentificadorValido(idDireccion)) throw invalida();
    return transaccionar(async (t) => {
      await exigirCuentaActiva(idUsuario, t);
      const actual = await repositorio.leerBloqueada(idDireccion, idUsuario, t);
      if (actual === null) throw noEncontrada();
      if (await repositorio.existeReferenciaPedido(idDireccion, t)) throw new ErrorAdministracion(409, 'direccion_en_uso');
      if ((await repositorio.eliminar({ idDireccion, idUsuario }, t)) !== 1) throw new ErrorAdministracion(409, 'conflicto');
      const fecha = ahora();
      await auditoria(idUsuario, 'eliminar_direccion', idDireccion, { resultado: 'exito' }, fecha, t);
      return { eliminada: true };
    });
  }

  return Object.freeze({ listar, crear, actualizar, eliminar });
}
