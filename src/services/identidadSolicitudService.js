// TSK-050, capa services. Comprueba, para una solicitud, identidad (JWT) y el estado y rol leídos de la cuenta (DERCAS 7.5, RF-012).
// NO basta para autorizar una operación: no comprueba permisos (rol_permisos), titularidad ni reglas de negocio.
// NO implementa cierre de sesión (RF-011): un token no expirado de una cuenta activa sigue siendo aceptado.
// No lee cabeceras HTTP ni expone rutas; recibe el token ya extraído.

// Valida que el sujeto sea un BIGINT positivo canónico en texto antes de consultar o devolverlo.
import { esIdentificadorValido } from '../utils/identificador.js';

// Valores del rol aprobados en DERCAS 7.5; no se aceptan otros.
const ROLES = new Set(['Usuario', 'Administrador']);

// Respuestas fijas, sin datos de la cuenta ni causa detallada.
const NO_AUTENTICADO = Object.freeze({ resultado: 'no_autenticado' });
// La identidad es válida, pero su rol vigente no es el exigido.
const ROL_INSUFICIENTE = Object.freeze({ resultado: 'rol_insuficiente' });
// No pudo completarse la comprobación; quien la consuma debe denegar.
const NO_DISPONIBLE = Object.freeze({ resultado: 'no_disponible' });

// Lee una sola vez una propiedad propia de datos, sin ejecutar getters ni aceptar valores heredados.
function leerDatoPropio(objeto, clave) {
  // Solo un objeto no nulo puede aportar el dato.
  if (objeto === null || typeof objeto !== 'object') return undefined;
  // Captura el descriptor en una única inspección; un Proxy que falle será tratado por quien llama.
  const descriptor = Object.getOwnPropertyDescriptor(objeto, clave);
  // Un descriptor de accesor no tiene "value" propio y se descarta, igual que una propiedad ausente.
  return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
}

// Construye el servicio con la verificación del JWT y la lectura de identidad inyectadas.
export function crearIdentidadSolicitudService({ verificarCredencial, buscarIdentidadPorId } = {}) { // El objeto vacío lleva al error.
  // Ambas dependencias son imprescindibles.
  if (typeof verificarCredencial !== 'function' || typeof buscarIdentidadPorId !== 'function') {
    // Falla al construir, no durante una solicitud.
    throw new TypeError('Dependencias de identidad incompletas.');
  }

  // token es el JWT recibido y rolExigido lo fija el código del Backend, nunca el cliente.
  async function comprobarRol(token, rolExigido) {
    // Un rol omitido o desconocido es un error de programación y no puede significar "cualquiera".
    if (!ROLES.has(rolExigido)) throw new TypeError('Rol exigido no válido.');
    // Cualquier fallo de dependencia termina en una denegación.
    try {
      // Verifica firma, claims y vigencia; devuelve null cuando el token no es aceptable.
      const credencial = await verificarCredencial(token);
      // Corta aquí los valores falsy (como null); los demás siguen y se descartan después si no aportan un sujeto propio válido.
      if (!credencial) return NO_AUTENTICADO;
      // Captura el sujeto una sola vez como propiedad propia de datos.
      const id_usuario = leerDatoPropio(credencial, 'id_usuario');
      // No consulta con un sujeto ausente o no canónico, aunque el verificador inyectado lo haya entregado.
      if (!esIdentificadorValido(id_usuario)) return NO_AUTENTICADO;
      // Consulta la cuenta en cada solicitud porque el token no contiene estado ni rol.
      const identidad = await buscarIdentidadPorId(id_usuario);
      // Captura el estado una sola vez, sin ejecutar accesores.
      const estado = leerDatoPropio(identidad, 'estado');
      // Captura el rol una sola vez; este mismo valor se valida, compara y devuelve.
      const rol = leerDatoPropio(identidad, 'rol');
      // Cuenta inexistente, inactiva, bloqueada o con datos no aprobados: no hay identidad utilizable (RF-012).
      if (estado !== 'activo' || !ROLES.has(rol)) return NO_AUTENTICADO;
      // Exige coincidencia exacta; no se presume que un rol incluya al otro.
      if (rol !== rolExigido) return ROL_INSUFICIENTE;
      // El nombre del resultado indica solo lo comprobado, no una autorización de la operación.
      return Object.freeze({ resultado: 'rol_confirmado', usuario: Object.freeze({ id_usuario, rol }) });
    } catch { // No conserva errores, que podrían describir el token o la base de datos.
      // Falla cerrado.
      return NO_DISPONIBLE;
    }
  }

  // Expone una sola operación inmutable.
  return Object.freeze({ comprobarRol });
}
