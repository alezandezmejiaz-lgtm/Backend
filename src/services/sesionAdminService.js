// Sesion administrativa: reutiliza la autenticacion, el limitador de intentos y la comprobacion de identidad.
// Comparacion Argon2id y emision de credencial ya existentes.
import { crearAutenticacionService } from './autenticacionService.js';
// Comprobacion de estado y rol en cada solicitud.
import { crearIdentidadSolicitudService } from './identidadSolicitudService.js';
// Permisos exigidos al Administrador.
import { PERMISOS_CARGA } from './autorizacionCargaService.js';
// Error con estado HTTP.
import { ErrorAdministracion } from './administracionService.js';
// TSK-114: comparacion de tiempo constante de la huella de la credencial con la huella actual de la cuenta.
import { huellasIguales } from '../utils/credencialJwt.js';

// Compone el servicio de sesion.
// TSK-114: «calcularHuella», «registrarCierre» y «existeCierre» son obligatorios; sin ellos no se compone (falla cerrada).
export function crearSesionAdminService({ cuentaRepository, identidadRepository, permisoRepository, credenciales, limitador, auditar, verificarContrasena, hashReferencia, calcularHuella, registrarCierre, existeCierre }) {
  // TSK-114: sin las tres operaciones de revocacion o sin la lectura del hash no se puede garantizar el cierre persistente ni la invalidacion por cambio de contrasena.
  if (typeof calcularHuella !== 'function' || typeof registrarCierre !== 'function' || typeof existeCierre !== 'function' || typeof identidadRepository?.buscarHashPorId !== 'function') {
    // Mensaje fijo que no incluye ningun valor recibido.
    throw new TypeError('Dependencias de revocación incompletas.');
  }
  // Autenticador con respuesta uniforme para cuentas inexistentes; TSK-114: cada credencial emitida lleva la huella del hash vigente.
  const autenticacion = crearAutenticacionService({ buscarCuentaPorCorreo: cuentaRepository.buscarCuentaPorCorreo, verificarContrasena, emitirCredencial: credenciales.emitir, hashReferencia, calcularHuella });
  // Identificadores de credenciales cerradas conocidos por este proceso; TSK-114: actua como cache, la fuente de verdad es la auditoria persistida.
  const revocadas = new Set();
  // Verifica firma y vigencia y descarta las sesiones cerradas y las emitidas con una contrasena anterior.
  async function verificarVigente(token) {
    // Valida la credencial.
    const datos = await credenciales.verificar(token);
    // Una credencial invalida o ya cerrada en este proceso se trata como no autenticada.
    if (!datos || revocadas.has(datos.jti)) return null;
    // TSK-114: una credencial sin huella (emitida antes de este mecanismo) no se acepta.
    if (typeof datos.huella !== 'string') return null;
    // TSK-114: consulta el cierre persistido desde la emision; si la consulta falla, el error se propaga y la solicitud falla cerrada.
    if (await existeCierre({ idUsuario: datos.id_usuario, jti: datos.jti, desdeSegundos: datos.iat })) {
      // Recuerda el cierre en la cache para no repetir la consulta.
      revocadas.add(datos.jti);
      // Una sesion cerrada se trata como no autenticada.
      return null;
    }
    // TSK-114: lee el hash vigente de la cuenta; un fallo de lectura se propaga y la solicitud falla cerrada.
    const hash = await identidadRepository.buscarHashPorId(datos.id_usuario);
    // Una cuenta inexistente o sin hash utilizable no autentica.
    if (typeof hash !== 'string' || hash === '') return null;
    // TSK-114: solo la huella calculada con el hash actual coincide; un cambio o recuperacion de contrasena invalida todas las credenciales previas.
    return huellasIguales(datos.huella, calcularHuella(hash)) ? datos : null;
  }
  // Comprobador que consulta estado y rol actuales en la base.
  const identidad = crearIdentidadSolicitudService({ verificarCredencial: verificarVigente, buscarIdentidadPorId: identidadRepository.buscarIdentidadPorId });
  // Indica si el rol tiene todos los permisos.
  async function tienePermisos() {
    // Lee los permisos asignados al rol Administrador.
    const asignados = await permisoRepository.codigosDeRol('Administrador');
    // Exige todos.
    return PERMISOS_CARGA.every((codigo) => asignados.includes(codigo));
  }
  // Inicia sesion aplicando limite de intentos y auditoria.
  async function iniciar(entrada, origen) {
    // Clave de cuenta acotada para el limitador.
    const cuenta = typeof entrada?.correo === 'string' && entrada.correo ? entrada.correo.toLowerCase().slice(0, 300) : '-';
    // Reserva un intento antes de comparar contrasenas.
    const { estado, reserva } = limitador.reservar(origen, cuenta);
    // Demasiados fallos o trabajos en curso.
    if (estado !== 'admitido') throw new ErrorAdministracion(429, 'demasiados_intentos');
    // Garantiza que la reserva se cierre siempre.
    try {
      // Autentica la credencial.
      const resultado = await autenticacion.autenticar(entrada);
      // Un fallo de infraestructura no cuenta como intento fallido.
      if (resultado.resultado === 'no_disponible') throw new ErrorAdministracion(503, 'no_disponible');
      // Solo un Administrador con permisos obtiene la sesion.
      if (resultado.resultado !== 'aceptado' || resultado.usuario.rol !== 'Administrador' || !await tienePermisos()) {
        // Suma el fallo.
        reserva.contarFallo();
        // Audita el rechazo sin correo ni contrasena.
        await auditar({ idUsuario: null, accion: 'inicio_sesion_rechazado' });
        // Respuesta uniforme.
        throw new ErrorAdministracion(401, 'credenciales_no_validas');
      }
      // Si la auditoria falla no se entrega la credencial.
      await auditar({ idUsuario: resultado.usuario.id_usuario, accion: 'inicio_sesion' });
      // Entrega solo la credencial.
      return { token: resultado.credencial };
    } finally {
      // Cierra la contabilidad si no se conto un fallo.
      reserva.liberar();
      // Libera el cupo de trabajo.
      reserva.liberarCupo();
    }
  }
  // Comprueba identidad, estado, rol y permisos de una solicitud protegida (RNF-012).
  // TSK-088: el segundo argumento es opcional; con un código de operación (por ejemplo 'pedidos.confirmar') se exige ese permiso en lugar del conjunto de carga.
  async function autorizar(token, permiso) {
    // Consulta la identidad actual.
    const { resultado, usuario } = await identidad.comprobarRol(token, 'Administrador');
    // Sin sesion valida.
    if (resultado === 'no_autenticado') throw new ErrorAdministracion(401, 'sesion_no_valida');
    // Rol distinto del exigido.
    if (resultado === 'rol_insuficiente') throw new ErrorAdministracion(403, 'sin_permiso');
    // Base no disponible.
    if (resultado !== 'rol_confirmado') throw new ErrorAdministracion(503, 'no_disponible');
    // TSK-088: con permiso de operación solicitado, el rol debe tenerlo asignado; un valor que no sea texto no autoriza nada.
    if (permiso !== undefined) {
      // Solo un código textual no vacío puede exigirse.
      if (typeof permiso !== 'string' || permiso === '') throw new ErrorAdministracion(403, 'sin_permiso');
      // Lee los permisos asignados al rol Administrador.
      const asignados = await permisoRepository.codigosDeRol('Administrador');
      // Sin el permiso de la operación se deniega.
      if (!asignados.includes(permiso)) throw new ErrorAdministracion(403, 'sin_permiso');
    // Sin permiso de operación, se mantiene la comprobación existente de los permisos de carga.
    } else if (!await tienePermisos()) {
      // Permisos retirados despues de iniciar sesion.
      throw new ErrorAdministracion(403, 'sin_permiso');
    }
    // Entrega el identificador para auditar.
    return usuario;
  }
  // Cierra la sesion revocando su identificador de forma persistente.
  async function cerrar(token) {
    // Lee la credencial vigente.
    const datos = await verificarVigente(token);
    // Nada que cerrar si ya no es valida.
    if (!datos) return;
    // TSK-114: persiste el cierre antes de confirmarlo; si falla, el error se propaga y la sesion no se da por cerrada.
    await registrarCierre({ idUsuario: datos.id_usuario, jti: datos.jti });
    // Revoca la credencial en la cache de este proceso.
    revocadas.add(datos.jti);
    // Audita el cierre.
    await auditar({ idUsuario: datos.id_usuario, accion: 'cierre_sesion' });
  }
  async function autenticar(token) {
    let datos;
    let identidadActual;
    try {
      datos = await verificarVigente(token);
      if (datos) identidadActual = await identidadRepository.buscarIdentidadPorId(datos.id_usuario);
    } catch {
      throw new ErrorAdministracion(503, 'no_disponible');
    }
    if (!datos || identidadActual === null || typeof identidadActual !== 'object' || identidadActual.estado !== 'activo' || !['Administrador', 'Usuario'].includes(identidadActual.rol)) throw new ErrorAdministracion(401, 'sesion_no_valida');
    return Object.freeze({ id_usuario: datos.id_usuario, rol: identidadActual.rol });
  }
  async function autorizarPermisos(usuario, requeridos) {
    if (usuario?.rol !== 'Administrador') throw new ErrorAdministracion(403, 'sin_permiso');
    let asignados;
    try {
      asignados = await permisoRepository.codigosDeRol('Administrador');
    } catch {
      throw new ErrorAdministracion(503, 'no_disponible');
    }
    if (!Array.isArray(requeridos) || requeridos.length === 0 || !requeridos.every((codigo) => typeof codigo === 'string' && codigo !== '' && asignados.includes(codigo))) throw new ErrorAdministracion(403, 'sin_permiso');
    return Object.freeze([...asignados]);
  }
  // Expone las operaciones.
  return Object.freeze({ iniciar, autorizar, cerrar, autenticar, autorizarPermisos });
}
