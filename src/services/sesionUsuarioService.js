// TSK-077. Sesion del rol Usuario, con JWT, limitador y revocacion propios, separada de la administrativa.
// Comparacion Argon2id y emision de credencial ya existentes.
import { crearAutenticacionService } from './autenticacionService.js';
// Comprobacion de estado y rol vigentes en cada solicitud.
import { crearIdentidadSolicitudService } from './identidadSolicitudService.js';
// Error con estado HTTP.
import { ErrorAdministracion } from './administracionService.js';

// Compone el servicio de sesion de Usuario.
export function crearSesionUsuarioService({ cuentaRepository, identidadRepository, credenciales, limitador, auditar, verificarContrasena, hashReferencia }) {
  // Autenticador con respuesta uniforme para cuentas inexistentes.
  const autenticacion = crearAutenticacionService({ buscarCuentaPorCorreo: cuentaRepository.buscarCuentaPorCorreo, verificarContrasena, emitirCredencial: credenciales.emitir, hashReferencia });
  // Identificadores de credenciales cerradas mientras dure este proceso.
  const revocadas = new Set();
  // Verifica firma, audiencia y vigencia y descarta las sesiones cerradas.
  async function verificarVigente(token) {
    // Valida la credencial.
    const datos = await credenciales.verificar(token);
    // Una sesion cerrada se trata como no autenticada.
    return datos && !revocadas.has(datos.jti) ? datos : null;
  }
  // Comprobador que consulta estado y rol actuales en la base.
  const identidad = crearIdentidadSolicitudService({ verificarCredencial: verificarVigente, buscarIdentidadPorId: identidadRepository.buscarIdentidadPorId });
  // Inicia sesion aplicando limite de intentos y auditoria.
  async function iniciar(entrada, origen) {
    // El registro guarda el correo en minusculas, asi que se busca igual.
    const normalizada = typeof entrada?.correo === 'string' ? { ...entrada, correo: entrada.correo.toLowerCase() } : entrada;
    // Clave de cuenta acotada para el limitador.
    const cuenta = typeof normalizada?.correo === 'string' && normalizada.correo ? normalizada.correo.slice(0, 300) : '-';
    // Reserva un intento antes de comparar contrasenas.
    const { estado, reserva } = limitador.reservar(origen, cuenta);
    // Demasiados fallos o trabajos en curso.
    if (estado !== 'admitido') throw new ErrorAdministracion(429, 'demasiados_intentos');
    // Garantiza que la reserva se cierre siempre.
    try {
      // Autentica la credencial.
      const resultado = await autenticacion.autenticar(normalizada);
      // Un fallo de infraestructura no cuenta como intento fallido.
      if (resultado.resultado === 'no_disponible') throw new ErrorAdministracion(503, 'no_disponible');
      // Solo una cuenta activa con rol Usuario obtiene la sesion.
      if (resultado.resultado !== 'aceptado' || resultado.usuario.rol !== 'Usuario') {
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
  // Devuelve el perfil minimo tras comprobar estado y rol actuales.
  async function perfil(token) {
    // Consulta la identidad vigente.
    const { resultado } = await identidad.comprobarRol(token, 'Usuario');
    // La base no respondio.
    if (resultado === 'no_disponible') throw new ErrorAdministracion(503, 'no_disponible');
    // Token ajeno, revocado, vencido, cuenta inactiva o rol distinto.
    if (resultado !== 'rol_confirmado') throw new ErrorAdministracion(401, 'sesion_no_valida');
    // Solo expone el rol.
    return { rol: 'Usuario' };
  }
  // TSK-086 (E17): autoriza una operacion protegida del Usuario y devuelve su identificador, que sale siempre del token y nunca del cuerpo.
  async function autorizar(token) {
    // Consulta identidad, estado y rol vigentes en la base.
    const { resultado, usuario } = await identidad.comprobarRol(token, 'Usuario');
    // Token ausente, ajeno, revocado, vencido o cuenta no activa.
    if (resultado === 'no_autenticado') throw new ErrorAdministracion(401, 'sesion_no_valida');
    // La cuenta existe y esta activa, pero su rol actual no es Usuario (contrato 4.1.3: 403 sin_permiso).
    if (resultado === 'rol_insuficiente') throw new ErrorAdministracion(403, 'sin_permiso');
    // La base no respondio: se deniega sin afirmar nada sobre la sesion.
    if (resultado !== 'rol_confirmado') throw new ErrorAdministracion(503, 'no_disponible');
    // Entrega solo el identificador y el rol confirmados.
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
  return Object.freeze({ iniciar, perfil, autorizar, cerrar });
}
