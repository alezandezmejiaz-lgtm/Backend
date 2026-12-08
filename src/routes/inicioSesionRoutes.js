// TSK-045 (paso 6), capa routes. Registra el inicio de sesión en un router que se recibe ya creado.
// No crea aplicaciones ni routers, no abre puertos y no fija método ni ruta: ambos siguen sin aprobación.
// No implementa HTTPS, límites HTTP, tamaño, tipo de contenido, CORS ni proxy confiable.
// FRONTERA DE CONFIANZA: un paso previo puede responder por sí mismo, cambiar cabeceras o cookies y leer la contraseña.
// Si un paso previo o next(error) responden, el filtrado del controlador no interviene y no-store no está garantizado.

// Reutiliza la cabecera de no almacenamiento que aplica el controlador.
import { CABECERA_SIN_ALMACENAMIENTO } from '../controllers/inicioSesionController.js';

// Lista CANDIDATA, no aprobada como contrato: métodos con cuerpo, para que la contraseña no viaje en la dirección.
const METODOS_CON_CUERPO = Object.freeze(['post', 'put', 'patch']);

// Marca la respuesta antes de los pasos previos, para que partan con la cabecera ya puesta.
function marcarSinAlmacenamiento(req, res, next) {
  // Protege la escritura de la cabecera.
  try {
    // Pide no almacenar la respuesta en caché.
    res.set(...CABECERA_SIN_ALMACENAMIENTO);
  } catch { // Sin la cabecera no se permite continuar hacia el acceso.
    // Desvía a la cadena de errores con un mensaje fijo.
    next(new Error('Inicio de sesión no disponible.'));
    // Impide la segunda llamada a la continuación.
    return;
  }
  // Continúa con el siguiente paso de la cadena.
  next();
}

// Registra la operación; todos los parámetros se exigen y ninguno tiene valor por defecto.
export function registrarRutaInicioSesion({
  // Router existente, propio de la futura aplicación o un doble de prueba.
  router,
  // Método HTTP en minúsculas.
  metodo,
  // Dirección relativa donde se publicará, decidida por el contrato.
  ruta,
  // Pasos previos explícitos y de confianza, por ejemplo la lectura del cuerpo o controles de transporte.
  previos,
  // Manejador creado por el controlador.
  controlador
} = {}) { // El objeto vacío por defecto lleva al error controlado.
  // Copia los pasos previos para validar exactamente los que se registrarán.
  const cadena = Array.isArray(previos) ? [...previos] : null;
  // Exige que cada paso previo y el controlador puedan invocarse.
  const cadenaValida = cadena !== null && [...cadena, controlador].every((paso) => typeof paso === 'function');
  // Exige un método de la lista candidata que el router implemente.
  const metodoValido = METODOS_CON_CUERPO.includes(metodo) && typeof router?.[metodo] === 'function';
  // Exige una dirección textual que comience en la raíz relativa.
  const rutaValida = typeof ruta === 'string' && ruta.startsWith('/');
  // No registra nada si la configuración está incompleta.
  if (!cadenaValida || !metodoValido || !rutaValida) {
    // Mensaje fijo sin valores recibidos.
    throw new TypeError('Configuración de la ruta incompleta.');
  }
  // Registra en una sola llamada, invocada sobre el router para conservar su contexto.
  router[metodo](ruta, marcarSinAlmacenamiento, ...cadena, controlador);
}
