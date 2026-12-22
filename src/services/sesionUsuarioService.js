// TSK-077. Sesion del rol Usuario, con JWT, limitador y revocacion propios, separada de la administrativa.
// Comparacion Argon2id y emision de credencial ya existentes.
import { crearAutenticacionService } from './autenticacionService.js';
// Comprobacion de estado y rol vigentes en cada solicitud.
import { crearIdentidadSolicitudService } from './identidadSolicitudService.js';
// Error con estado HTTP.
import { ErrorAdministracion } from './administracionService.js';
// TSK-114: comparacion de tiempo constante de la huella de la credencial con la huella actual de la cuenta.
import { huellasIguales } from '../utils/credencialJwt.js';

// Compone el servicio de sesion de Usuario.
// TSK-114: «calcularHuella», «registrarCierre» y «existeCierre» son obligatorios; sin ellos no se compone (falla cerrada).
export function crearSesionUsuarioService({ cuentaRepository, identidadRepository, credenciales, limitador, auditar, verificarContrasena, hashReferencia, calcularHuella, registrarCierre, existeCierre }) {
  // TSK-114: sin las tres operaciones de revocacion o sin la lectura del hash no se puede garantizar el cierre persistente ni la invalidacion por cambio de contrasena.
  if (typeof calcularHuella !== 'function' || typeof registrarCierre !== 'function' || typeof existeCierre !== 'function' || typeof identidadRepository?.buscarHashPorId !== 'function') {
    // Mensaje fijo que no incluye ningun valor recibido.
    throw new TypeError('Dependencias de revocación incompletas.');
  }
  // Autenticador con respuesta uniforme para cuentas inexistentes; TSK-114: cada credencial emitida lleva la huella del hash vigente.
  const autenticacion = crearAutenticacionService({ buscarCuentaPorCorreo: cuentaRepository.buscarCuentaPorCorreo, verificarContrasena, emitirCredencial: credenciales.emitir, hashReferencia, calcularHuella });
  // Identificadores de credenciales cerradas conocidos por este proceso; TSK-114: actua como cache, la fuente de verdad es la auditoria persistida.
  const revocadas = new Set();
  // Verifica firma, audiencia y vigencia y descarta las sesiones cerradas y las emitidas con una contrasena anterior.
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
  async function identificarPerfil(token) {
    const { resultado, usuario } = await identidad.comprobarRol(token, 'Usuario');
    if (resultado === 'no_disponible') throw new ErrorAdministracion(503, 'no_disponible');
    if (resultado !== 'rol_confirmado') throw new ErrorAdministracion(401, 'sesion_no_valida');
    return usuario;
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
  // Expone las operaciones.
  return Object.freeze({ iniciar, perfil, identificarPerfil, autorizar, cerrar });
}
