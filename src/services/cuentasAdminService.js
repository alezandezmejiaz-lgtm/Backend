import { randomBytes } from 'node:crypto';
import { ErrorAdministracion } from './administracionService.js';
import { PERMISOS_CARGA } from './autorizacionCargaService.js';
import { esIdentificadorValido } from '../utils/identificador.js';

export const PERMISOS_CUENTAS = Object.freeze({
  consultar: 'cuentas.consultar',
  datosPersonales: 'cuentas.datos_personales.consultar',
  crearAdministrativa: 'cuentas.administrativas.crear',
  asignarRol: 'cuentas.rol.asignar',
  configurarPermisos: 'roles.permisos.configurar',
  modificarPermisos: 'roles.permisos.modificar',
  activar: 'cuentas.activar',
  desactivar: 'cuentas.desactivar'
});

export const PERMISOS_RESERVADOS = Object.freeze(['roles.permisos.configurar', 'roles.permisos.modificar', 'cuentas.rol.asignar', 'cuentas.administrativas.crear', 'cuentas.acceso.restablecer']);
export const PERMISOS_PROTEGIDOS = Object.freeze([...PERMISOS_CARGA, 'roles.permisos.configurar', 'roles.permisos.modificar']);

const ROLES = Object.freeze(['Administrador', 'Usuario']);
const ESTADOS = Object.freeze(['activo', 'inactivo', 'bloqueado']);
const FORMATO_CORREO = /^[^\s@]+@[^\s@]+$/u;
const FORMATO_CODIGO_PERMISO = /^[A-Za-z0-9._-]{1,100}$/;
const FORMATO_PAGINA = /^[1-9][0-9]{0,8}$/;
const FORMATO_LIMITE = /^[0-9]{1,3}$/;
const CONTROL = /\p{Cc}/u;
const MAXIMO_REINTENTOS = 2;
const ESPERA_REINTENTO_MS = 25;
const OPERACIONES_REPOSITORIO = ['listarCuentas', 'buscarCuenta', 'bloquearAdministradoresActivos', 'leerCuentaBloqueada', 'cambiarRol', 'cambiarEstado', 'crearCuentaAdministrativa', 'listarPermisosDeRol', 'bloquearRol', 'buscarPermiso', 'existeAsignacion', 'retirarAsignacion'];

const esErrorFormatoHash = (falla) => falla instanceof TypeError && falla.message === 'Hash almacenado no admitido.';
const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const sinPermiso = () => new ErrorAdministracion(403, 'sin_permiso');
const noEncontrado = () => new ErrorAdministracion(404, 'no_encontrado');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');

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

const textoColumna = (valor, maximo) => typeof valor === 'string' && valor.isWellFormed() && !CONTROL.test(valor) && valor.trim() !== '' && Array.from(valor).length <= maximo;
const contrasenaValida = (valor) => typeof valor === 'string' && valor !== '' && valor.isWellFormed();
const identificadorOInvalido = (valor) => { if (!esIdentificadorValido(valor)) throw invalida(); return valor; };
const rolOInvalido = (valor) => { if (!ROLES.includes(valor)) throw invalida(); return valor; };

function leerConsulta(consulta) {
  if (consulta === null || typeof consulta !== 'object') throw invalida();
  const claves = Object.keys(consulta);
  if (!claves.every((clave) => ['estado', 'rol', 'pagina', 'limite', 'q'].includes(clave))) throw invalida();
  if (!claves.every((clave) => typeof consulta[clave] === 'string')) throw invalida();
  const { estado, rol, pagina, limite, q } = consulta;
  if (estado !== undefined && !ESTADOS.includes(estado)) throw invalida();
  if (rol !== undefined && !ROLES.includes(rol)) throw invalida();
  if (pagina !== undefined && !FORMATO_PAGINA.test(pagina)) throw invalida();
  if (limite !== undefined && (!FORMATO_LIMITE.test(limite) || Number(limite) < 1 || Number(limite) > 100)) throw invalida();
  if (q !== undefined && (!q.isWellFormed() || CONTROL.test(q) || Array.from(q).length < 1 || Array.from(q).length > 100)) throw invalida();
  return { estado, rol, q, pagina: pagina === undefined ? 1 : Number(pagina), limite: limite === undefined ? 20 : Number(limite) };
}

export function crearCuentasAdminService({ repositorio, autorizarPermisos, identidadRepository, verificarContrasena, generarHash, enTransaccion, crearAuditoria, limitadorReautenticacion, desvincularPush, ahora = () => new Date(), esperar = (ms) => new Promise((resolver) => setTimeout(resolver, ms)) } = {}) {
  const completo = OPERACIONES_REPOSITORIO.every((nombre) => typeof repositorio?.[nombre] === 'function')
    && typeof identidadRepository?.buscarHashPorId === 'function'
    && [autorizarPermisos, verificarContrasena, generarHash, enTransaccion, crearAuditoria, ahora, esperar].every((operacion) => typeof operacion === 'function')
    && typeof limitadorReautenticacion?.reservar === 'function'
    && (desvincularPush === undefined || typeof desvincularPush === 'function');
  if (!completo) throw new TypeError('Dependencias de cuentas administrativas incompletas.');

  async function transaccionar(trabajo) {
    for (let intento = 0; ; intento += 1) {
      try {
        return await enTransaccion(trabajo);
      } catch (error) {
        if (error instanceof ErrorAdministracion) throw error;
        if (error?.codigo === 'correo_duplicado') throw new ErrorAdministracion(409, 'correo_duplicado');
        if (['interbloqueo', 'espera_bloqueo'].includes(error?.codigo) && intento < MAXIMO_REINTENTOS) {
          await esperar(ESPERA_REINTENTO_MS);
          continue;
        }
        throw noDisponible();
      }
    }
  }

  async function leer(trabajo) {
    try {
      return await trabajo();
    } catch (error) {
      if (error instanceof ErrorAdministracion) throw error;
      throw noDisponible();
    }
  }

  async function reautenticar(actor, contrasena) {
    const reservado = limitadorReautenticacion.reservar(`admin:${actor.id_usuario}`, 'reautenticacion');
    if (reservado.estado !== 'admitido') throw new ErrorAdministracion(429, 'demasiadas_solicitudes');
    const { reserva } = reservado;
    try {
      let hash;
      try {
        hash = await identidadRepository.buscarHashPorId(actor.id_usuario);
      } catch {
        throw noDisponible();
      }
      let correcta = false;
      try {
        correcta = typeof hash === 'string' && (await verificarContrasena(contrasena, hash)) === true;
      } catch (errorVerificacion) {
        if (!esErrorFormatoHash(errorVerificacion)) throw noDisponible();
        correcta = false;
      }
      if (!correcta) {
        reserva.contarFallo();
        throw new ErrorAdministracion(403, 'reautenticacion_invalida');
      }
      reserva.liberar();
    } finally {
      reserva.liberar();
      reserva.liberarCupo();
    }
  }

  function contarFalloReautenticacion(actor) {
    const reservado = limitadorReautenticacion.reservar(`admin:${actor.id_usuario}`, 'reautenticacion');
    if (reservado.estado !== 'admitido') throw new ErrorAdministracion(429, 'demasiadas_solicitudes');
    reservado.reserva.contarFallo();
    reservado.reserva.liberarCupo();
  }

  const auditoria = (actor, accion, entidad, idRegistro, detalle, fecha, t) => crearAuditoria({ id_usuario: actor.id_usuario, accion, entidad, id_registro: idRegistro, fecha, detalle, created_at: fecha }, t);

  async function listarCuentas(actor, consulta) {
    const filtros = leerConsulta(consulta);
    const asignados = await autorizarPermisos(actor, filtros.q === undefined ? [PERMISOS_CUENTAS.consultar] : [PERMISOS_CUENTAS.consultar, PERMISOS_CUENTAS.datosPersonales]);
    const datosPersonales = asignados.includes(PERMISOS_CUENTAS.datosPersonales);
    const { filas, total } = await leer(() => repositorio.listarCuentas({ ...filtros, datosPersonales }));
    if (datosPersonales) {
      await transaccionar(async (t) => {
        await auditoria(actor, 'consultar_datos_personales', 'usuarios', null, { resultado: 'exito', alcance: 'lista', cantidad: filas.length }, ahora(), t);
      });
    }
    return { cuentas: filas, pagina: filtros.pagina, limite: filtros.limite, total };
  }

  async function detalleCuenta(actor, idUsuario) {
    identificadorOInvalido(idUsuario);
    const asignados = await autorizarPermisos(actor, [PERMISOS_CUENTAS.consultar]);
    const datosPersonales = asignados.includes(PERMISOS_CUENTAS.datosPersonales);
    const cuenta = await leer(() => repositorio.buscarCuenta(idUsuario, { datosPersonales }));
    if (cuenta === null) throw noEncontrado();
    if (datosPersonales) {
      await transaccionar(async (t) => {
        await auditoria(actor, 'consultar_datos_personales', 'usuarios', idUsuario, { resultado: 'exito', alcance: 'detalle' }, ahora(), t);
      });
    }
    return cuenta;
  }

  async function crearCuentaAdministrativa(actor, entrada) {
    const cuerpo = leerCuerpo(entrada, ['nombre_completo', 'correo', 'contrasena_actual'], ['telefono']);
    if (cuerpo === null || !textoColumna(cuerpo.nombre_completo, 150) || !textoColumna(cuerpo.correo, 150) || !FORMATO_CORREO.test(cuerpo.correo) || !contrasenaValida(cuerpo.contrasena_actual)) throw invalida();
    if (cuerpo.telefono !== undefined && !textoColumna(cuerpo.telefono, 20)) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_CUENTAS.crearAdministrativa]);
    await reautenticar(actor, cuerpo.contrasena_actual);
    let password_hash;
    try {
      password_hash = await generarHash(randomBytes(32).toString('base64url'));
    } catch {
      throw noDisponible();
    }
    const idCreada = await transaccionar(async (t) => {
      const fecha = ahora();
      const { id_usuario } = await repositorio.crearCuentaAdministrativa({ nombre_completo: cuerpo.nombre_completo, correo: cuerpo.correo.toLowerCase(), telefono: cuerpo.telefono ?? null, password_hash, fecha }, t);
      await auditoria(actor, 'crear_cuenta_administrativa', 'usuarios', id_usuario, { resultado: 'exito', rol: 'Administrador' }, fecha, t);
      return id_usuario;
    });
    return { id_usuario: idCreada, rol: 'Administrador', estado: 'activo' };
  }

  async function asignarRol(actor, idUsuario, entrada) {
    identificadorOInvalido(idUsuario);
    const cuerpo = leerCuerpo(entrada, ['rol', 'contrasena_actual']);
    if (cuerpo === null || !ROLES.includes(cuerpo.rol) || !contrasenaValida(cuerpo.contrasena_actual)) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_CUENTAS.asignarRol]);
    await reautenticar(actor, cuerpo.contrasena_actual);
    return transaccionar(async (t) => {
      const administradores = await repositorio.bloquearAdministradoresActivos(t);
      const objetivo = await repositorio.leerCuentaBloqueada(idUsuario, t);
      if (objetivo === null) throw noEncontrado();
      if (objetivo.id_usuario === actor.id_usuario) throw new ErrorAdministracion(403, 'operacion_sobre_si_mismo');
      if (objetivo.estado === 'bloqueado') throw new ErrorAdministracion(409, 'transicion_no_permitida');
      if (objetivo.rol === cuerpo.rol) return { id_usuario: objetivo.id_usuario, rol: objetivo.rol, cambio: false };
      const restantes = administradores.filter((id) => id !== objetivo.id_usuario).length;
      if (objetivo.rol === 'Administrador' && objetivo.estado === 'activo' && restantes < 1) throw new ErrorAdministracion(409, 'ultimo_administrador');
      const fecha = ahora();
      await repositorio.cambiarRol({ idUsuario: objetivo.id_usuario, rol: cuerpo.rol, fecha }, t);
      await auditoria(actor, 'asignar_rol', 'usuarios', objetivo.id_usuario, { resultado: 'exito', rol_anterior: objetivo.rol, rol_nuevo: cuerpo.rol }, fecha, t);
      return { id_usuario: objetivo.id_usuario, rol: cuerpo.rol, cambio: true };
    });
  }

  async function consultarPermisosRol(actor, rol) {
    rolOInvalido(rol);
    await autorizarPermisos(actor, [PERMISOS_CUENTAS.configurarPermisos]);
    const permisos = await leer(() => repositorio.listarPermisosDeRol(rol));
    if (permisos === null) throw noEncontrado();
    return { rol, permisos };
  }

  async function modificarPermiso(actor, rol, codigo, entrada) {
    rolOInvalido(rol);
    if (typeof codigo !== 'string' || !FORMATO_CODIGO_PERMISO.test(codigo)) throw invalida();
    const cuerpo = leerCuerpo(entrada, ['asignado', 'contrasena_actual']);
    if (cuerpo === null || typeof cuerpo.asignado !== 'boolean' || !contrasenaValida(cuerpo.contrasena_actual)) throw invalida();
    await autorizarPermisos(actor, [cuerpo.asignado ? PERMISOS_CUENTAS.configurarPermisos : PERMISOS_CUENTAS.modificarPermisos]);
    await reautenticar(actor, cuerpo.contrasena_actual);
    return transaccionar(async (t) => {
      const rolBloqueado = await repositorio.bloquearRol(rol, t);
      if (rolBloqueado === null) throw noEncontrado();
      const permiso = await repositorio.buscarPermiso(codigo, t);
      if (permiso === null) throw noEncontrado();
      if (rol === 'Usuario') throw new ErrorAdministracion(409, 'rol_no_configurable');
      if (cuerpo.asignado) throw new ErrorAdministracion(409, 'operacion_cerrada');
      if (PERMISOS_RESERVADOS.includes(codigo)) throw new ErrorAdministracion(409, 'permiso_reservado');
      if (PERMISOS_PROTEGIDOS.includes(codigo)) throw new ErrorAdministracion(409, 'permiso_protegido');
      const asignacion = { idRol: rolBloqueado.id_rol, idPermiso: permiso.id_permiso };
      if (!(await repositorio.existeAsignacion(asignacion, t))) return { rol, codigo, asignado: false, cambio: false };
      const afectadas = await repositorio.retirarAsignacion(asignacion, t);
      if (afectadas !== 1) return { rol, codigo, asignado: false, cambio: false };
      const fecha = ahora();
      await auditoria(actor, 'retirar_permiso', 'rol_permisos', permiso.id_permiso, { resultado: 'exito', rol, codigo, beneficia_actor: rol === actor.rol }, fecha, t);
      return { rol, codigo, asignado: false, cambio: true };
    });
  }

  async function cambiarEstadoCuenta(actor, idUsuario, entrada) {
    identificadorOInvalido(idUsuario);
    const cuerpo = leerCuerpo(entrada, ['estado'], ['contrasena_actual']);
    if (cuerpo === null || !['activo', 'inactivo'].includes(cuerpo.estado)) throw invalida();
    if (cuerpo.contrasena_actual !== undefined && !contrasenaValida(cuerpo.contrasena_actual)) throw invalida();
    await autorizarPermisos(actor, [cuerpo.estado === 'activo' ? PERMISOS_CUENTAS.activar : PERMISOS_CUENTAS.desactivar]);
    if (cuerpo.contrasena_actual !== undefined) await reautenticar(actor, cuerpo.contrasena_actual);
    else {
      const previo = await leer(() => repositorio.buscarCuenta(idUsuario));
      if (previo === null) throw noEncontrado();
      if (previo.rol === 'Administrador') {
        contarFalloReautenticacion(actor);
        throw new ErrorAdministracion(403, 'reautenticacion_invalida');
      }
    }
    const resultado = await transaccionar(async (t) => {
      const administradores = await repositorio.bloquearAdministradoresActivos(t);
      const objetivo = await repositorio.leerCuentaBloqueada(idUsuario, t);
      if (objetivo === null) throw noEncontrado();
      if (objetivo.rol === 'Administrador' && cuerpo.contrasena_actual === undefined) {
        contarFalloReautenticacion(actor);
        throw new ErrorAdministracion(403, 'reautenticacion_invalida');
      }
      if (objetivo.id_usuario === actor.id_usuario && cuerpo.estado === 'inactivo') throw new ErrorAdministracion(403, 'operacion_sobre_si_mismo');
      if (objetivo.estado === 'bloqueado') throw new ErrorAdministracion(409, 'transicion_no_permitida');
      if (objetivo.estado === cuerpo.estado) return { id_usuario: objetivo.id_usuario, estado: objetivo.estado, cambio: false };
      const restantes = administradores.filter((id) => id !== objetivo.id_usuario).length;
      if (objetivo.rol === 'Administrador' && objetivo.estado === 'activo' && cuerpo.estado === 'inactivo' && restantes < 1) throw new ErrorAdministracion(409, 'ultimo_administrador');
      const fecha = ahora();
      await repositorio.cambiarEstado({ idUsuario: objetivo.id_usuario, estado: cuerpo.estado, fecha }, t);
      await auditoria(actor, cuerpo.estado === 'activo' ? 'activar_cuenta' : 'desactivar_cuenta', 'usuarios', objetivo.id_usuario, { resultado: 'exito', estado_anterior: objetivo.estado, estado_nuevo: cuerpo.estado }, fecha, t);
      return { id_usuario: objetivo.id_usuario, estado: cuerpo.estado, cambio: true, rol: objetivo.rol };
    });
    const { rol, ...respuesta } = resultado;
    if (rol !== undefined && respuesta.cambio === true && respuesta.estado !== 'activo' && desvincularPush !== undefined) {
      try {
        await desvincularPush({ rol, idUsuario: respuesta.id_usuario });
      } catch {
        return respuesta;
      }
    }
    return respuesta;
  }

  return Object.freeze({ listarCuentas, detalleCuenta, crearCuentaAdministrativa, asignarRol, consultarPermisosRol, modificarPermiso, cambiarEstadoCuenta });
}
