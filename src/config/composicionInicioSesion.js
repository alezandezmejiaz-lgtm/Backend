// TSK-045 (paso 6). Composición del inicio de sesión: models, repository, services, controller y route.
// No crea conexiones, aplicaciones ni claves; no lee variables de entorno ni archivos; no sincroniza ni migra.
// No está aprobada para exposición: RNF-014, RNF-080 y la antienumeración siguen pendientes.
// Sequelize se recibe inyectado, pero hoy solo está declarado como dependencia de desarrollo.

// Importa el controlador HTTP y el manejo limitado de promesas nativas.
import { crearInicioSesionController, neutralizarPromesaNativa } from '../controllers/inicioSesionController.js';
// Importa la composición de los modelos de identidad.
import { definirModelosCuenta } from '../models/index.js';
// Importa el repositorio de lectura de cuentas.
import { crearCuentaRepository } from '../repositories/cuentaRepository.js';
// Importa el registro de la ruta.
import { registrarRutaInicioSesion } from '../routes/inicioSesionRoutes.js';
// Importa el acceso controlado, que envuelve la decisión de autenticación.
import { crearAccesoControladoService } from '../services/accesoControladoService.js';
// Importa el emisor de credenciales JWT.
import { crearCredencialJwt } from '../utils/credencialJwt.js';
// Importa la comparación Argon2id y la creación del hash de referencia.
import { crearHashReferencia, verificarContrasena } from '../utils/hashContrasena.js';
// Importa el limitador en memoria.
import { crearLimitadorIntentos } from '../utils/limitadorIntentos.js';

// Conecta las capas con la configuración recibida y registra la ruta solo si todo se construyó.
export async function componerInicioSesion({
  // Instancia de Sequelize y catálogo de tipos.
  persistencia,
  // Clave, emisor, audiencia, duraciones y reloj de época para el JWT.
  jwt,
  // Reloj monotónico y umbrales del limitador.
  limites,
  // Clave por correo, controles observables, temporizador y plazo del acceso controlado.
  acceso,
  // Router, método, ruta, pasos previos, política, lectura de la solicitud y guarda de entrega.
  http,
  // Receptor opcional de códigos internos, compartido por servicio y controlador.
  registrarAviso
} = {}) { // El objeto vacío por defecto lleva a los errores controlados de cada pieza.
  // Define los modelos sin consultar ni modificar ninguna base de datos.
  const modelos = definirModelosCuenta(persistencia);
  // Obtiene la única operación de lectura de cuentas.
  const { buscarCuentaPorCorreo } = crearCuentaRepository(modelos);
  // Construye el emisor, que valida su configuración sin valores por defecto.
  const { emitir } = crearCredencialJwt(jwt);
  // Construye el limitador de un solo proceso.
  const limitador = crearLimitadorIntentos(limites);
  // Extrae las dependencias de control; una sección ausente se rechaza al construir el servicio.
  const { claveCorreo, controlesDisponibles, programar, plazoMs } = acceso ?? {};
  // Envuelve controlesDisponibles para entregar un booleano al servicio y a la guarda; no acota su ejecución interna.
  function controlesSincronos() {
    // Consulta la disponibilidad inyectada; si lanza, quien llama deniega.
    const estado = controlesDisponibles();
    // Maneja el rechazo solo si es una promesa nativa sin alterar; otros objetos no se ejecutan.
    neutralizarPromesaNativa(estado);
    // Solo el booleano true confirma la disponibilidad.
    return estado === true;
  }
  // Genera un hash sin cuenta asociada con el mismo coste que los reales.
  const hashReferencia = await crearHashReferencia();
  // Compone el acceso controlado con repositorio, Argon2id y JWT.
  const accesoService = crearAccesoControladoService({
    // Búsqueda mediante el repositorio.
    buscarCuentaPorCorreo,
    // Adaptador que compara la contraseña recibida con un hash Argon2id.
    verificarContrasena,
    // Función que firma el JWT de una identidad ya comprobada.
    emitirCredencial: emitir,
    // Hash para cuentas inexistentes.
    hashReferencia,
    // Códigos fijos de incidencia, sin datos de la solicitud ni de la cuenta.
    registrarAviso,
    // Limitador de volumen, fallos y trabajos de este único proceso.
    limitador,
    // Clave de presupuesto por cuenta.
    claveCorreo,
    // Controles envueltos; si no se inyectó una función, el servicio rechaza la composición.
    controlesDisponibles: typeof controlesDisponibles === 'function' ? controlesSincronos : undefined,
    // Temporizador inyectado que programa el plazo máximo y permite anularlo.
    programar,
    // Plazo máximo de respuesta.
    plazoMs
  });
  // Extrae las dependencias HTTP; una sección ausente se rechaza al construir el controlador.
  const { router, metodo, ruta, previos, politicaRespuesta, leerSolicitud, puedeEntregar } = http ?? {};
  // Une la guarda inyectada con los controles observables, que pueden perderse después del cierre del servicio.
  function guardaDeEntrega(req, res) {
    // Consulta primero la guarda propia de la capa HTTP.
    const permiso = puedeEntregar(req, res);
    // Devuelve sin convertir una respuesta distinta de true, para que el controlador la deniegue.
    if (permiso !== true) return permiso;
    // Vuelve a exigir los controles observables mediante el mismo envoltorio.
    return controlesSincronos();
  }
  // Crea el controlador con la política inyectada.
  const controlador = crearInicioSesionController({
    // Acceso controlado ya compuesto.
    accesoService,
    // Status y plantillas inyectados.
    politicaRespuesta,
    // Adaptador de lectura de la petición.
    leerSolicitud,
    // Sin guarda inyectada no se fabrica ninguna, para que la composición falle.
    puedeEntregar: typeof puedeEntregar === 'function' ? guardaDeEntrega : undefined,
    // Códigos fijos de incidencia, sin datos de la solicitud ni de la cuenta.
    registrarAviso
  });
  // Registra la ruta como último paso, para no dejar una ruta publicada con una composición incompleta.
  registrarRutaInicioSesion({ router, metodo, ruta, previos, controlador });
}
