// Sesion administrativa: reutiliza la autenticacion, el limitador de intentos y la comprobacion de identidad.
// Comparacion Argon2id y emision de credencial ya existentes.
import { crearAutenticacionService } from './autenticacionService.js';
// Comprobacion de estado y rol en cada solicitud.
import { crearIdentidadSolicitudService } from './identidadSolicitudService.js';
// Permisos exigidos al Administrador.
import { PERMISOS_CARGA } from './autorizacionCargaService.js';
// Error con estado HTTP.
import { ErrorAdministracion } from './administracionService.js';

// Compone el servicio de sesion.
export function crearSesionAdminService({ cuentaRepository, identidadRepository, permisoRepository, credenciales, limitador, auditar, verificarContrasena, hashReferencia }) {
  // Autenticador con respuesta uniforme para cuentas inexistentes.
  const autenticacion = crearAutenticacionService({ buscarCuentaPorCorreo: cuentaRepository.buscarCuentaPorCorreo, verificarContrasena, emitirCredencial: credenciales.emitir, hashReferencia });
  // Identificadores de credenciales cerradas mientras dure este proceso.
  const revocadas = new Set();
  // Verifica firma y vigencia y descarta las sesiones cerradas.
  async function verificarVigente(token) {
    // Valida la credencial.
    const datos = await credenciales.verificar(token);
    // Una sesion cerrada se trata como no autenticada.
    return datos && !revocadas.has(datos.jti) ? datos : null;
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
  // Cierra la sesion revocando su identificador.
  async function cerrar(token) {
    // Lee la credencial vigente.
    const datos = await verificarVigente(token);
    // Nada que cerrar si ya no es valida.
    if (!datos) return;
    // Revoca la credencial.
    revocadas.add(datos.jti);
    // Audita el cierre.
    await auditar({ idUsuario: datos.id_usuario, accion: 'cierre_sesion' });
  }
  // Expone las operaciones.
  return Object.freeze({ iniciar, autorizar, cerrar });
}
