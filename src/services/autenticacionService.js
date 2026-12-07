// TSK-045 (M1), capa services. Decisión interna de inicio de sesión: parte de RF-007, RF-008 y RF-012.
// No abre red, no accede a datos, no calcula hashes ni firma tokens: recibe esas operaciones como dependencias.

// Importa la validación estructural para detener entradas incorrectas antes de consultar cuentas.
import { validarCredenciales } from '../validators/credencialesValidator.js';
// Importa la comprobación BIGINT para no emitir credenciales a partir de identificadores inconsistentes.
import { esIdentificadorValido } from '../utils/identificador.js';

// Los dos únicos roles aprobados; cualquier otro nombre deniega el acceso.
const ROLES_RECONOCIDOS = new Set(['Usuario', 'Administrador']);
// Único valor del ENUM usuarios.estado que permite autenticarse; inactivo y bloqueado quedan fuera.
const ESTADO_HABILITADO = 'activo';

// Crea el servicio a partir de las operaciones externas, que en M1 son dobles de prueba.
export function crearAutenticacionService({
  // Operación asíncrona que recibe el correo y devuelve id_usuario, rol, estado y password_hash, o null.
  buscarCuentaPorCorreo,
  // Operación asíncrona que compara contraseña y hash; solo el booleano true confirma la coincidencia.
  verificarContrasena,
  // Operación asíncrona que genera la credencial a partir de un identificador y un rol ya comprobados.
  emitirCredencial,
  // Hash sin cuenta asociada, comparado cuando no hay uno propio para realizar siempre una comparación.
  hashReferencia
} = {}) { // Usa un objeto vacío si no se pasan dependencias, para fallar con el error controlado de abajo.
  // Agrupa las operaciones inyectadas para comprobar que todas sean invocables.
  const operaciones = [buscarCuentaPorCorreo, verificarContrasena, emitirCredencial];
  // Detecta una operación ausente al construir el servicio, no durante un intento de acceso.
  const faltaOperacion = operaciones.some((operacion) => typeof operacion !== 'function');
  // Rechaza la composición si falta una operación o un hash de referencia con contenido.
  if (faltaOperacion || typeof hashReferencia !== 'string' || hashReferencia === '') {
    // Lanza un mensaje fijo que no incluye ningún valor recibido.
    throw new TypeError('Dependencias de autenticación incompletas.');
  }

  // Decide un intento de acceso y resuelve con uno de cuatro resultados, sin propagar excepciones.
  async function autenticar(entrada) {
    // Comprueba la forma de la entrada y obtiene una copia segura de las credenciales.
    const credenciales = validarCredenciales(entrada);
    // Una entrada mal formada termina aquí, sin buscar cuentas ni comparar contraseñas.
    if (credenciales === null) return { resultado: 'entrada_invalida' };

    // Agrupa las operaciones que pueden fallar para convertir cualquier error en una denegación controlada.
    try {
      // Espera la búsqueda de la cuenta, entregando el correo sin modificarlo.
      const cuenta = await buscarCuentaPorCorreo(credenciales.correo);
      // Lee una sola vez los datos necesarios; si no existe la cuenta, todos quedan sin definir.
      const { id_usuario, rol, estado, password_hash } = cuenta ?? {};
      // Determina si hay un hash propio utilizable; sin él la cuenta nunca puede aceptarse.
      const tieneHash = typeof password_hash === 'string' && password_hash !== '';
      // Elige el hash propio o, si falta (incluida la cuenta inexistente), el de referencia.
      const hashComparado = tieneHash ? password_hash : hashReferencia;
      // Espera una única comparación en todos los casos con entrada válida y búsqueda correcta.
      const coincide = await verificarContrasena(credenciales.contrasena, hashComparado);

      // Combina las condiciones obligatorias: existencia de hash propio y coincidencia estrictamente true.
      const identidadComprobada = tieneHash && coincide === true;
      // Añade las condiciones de cuenta: estado activo y rol perteneciente a los aprobados.
      const autorizado = identidadComprobada && estado === ESTADO_HABILITADO && ROLES_RECONOCIDOS.has(rol);
      // Toda denegación devuelve lo mismo, sin indicar la causa ni emitir credencial.
      if (!autorizado) return { resultado: 'rechazado' };
      // Un identificador imposible revela datos inconsistentes: se detiene antes de emitir.
      if (!esIdentificadorValido(id_usuario)) return { resultado: 'no_disponible' };

      // Pide la credencial solo tras superar todas las comprobaciones, entregando los datos mínimos.
      const credencial = await emitirCredencial({ id_usuario, rol });
      // No declara éxito si el emisor devuelve algo distinto de un texto con contenido.
      if (typeof credencial !== 'string' || credencial === '') return { resultado: 'no_disponible' };

      // Construye una salida nueva con los campos permitidos; excluye hash, correo y estado.
      return { resultado: 'aceptado', usuario: { id_usuario, rol }, credencial };
    } catch { // Captura fallos de búsqueda, comparación o emisión sin conservar ni registrar el error original.
      // Comunica indisponibilidad sin detalle interno y sin credencial.
      return { resultado: 'no_disponible' };
    }
  }

  // Expone únicamente la operación de autenticación y congela el objeto para impedir su sustitución.
  return Object.freeze({ autenticar });
}
