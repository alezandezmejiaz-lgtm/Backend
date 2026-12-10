// TSK-046, capa services. Consultas internas del catálogo con orden por precio registrado (parte de RF-034 y RF-035) y filtros.
// Aporta solo una parte interna de RF-036, que NO se considera cumplido: faltan contrato, interfaz y verificación real.
// No define contratos HTTP, permisos, impuestos ni disponibilidad: no debe exponerse sin el control de acceso que falta acordar.
// Solo lee mediante el repositorio inyectado, que conserva la búsqueda enlazada y la política de disponibilidad.

// Importa la clase de error del repositorio para reconocer sus códigos sin confiar en errores ajenos.
import { ErrorCatalogoRepository } from '../repositories/catalogoRepository.js';

// Únicas claves de una consulta interna: tres filtros del repositorio y el orden propio del servicio.
const CLAVES_ADMITIDAS = ['nombre', 'idCategoria', 'disponible', 'orden'];
// Asocia cada nombre interno de orden con el signo que se aplica a la comparación de precios.
const SENTIDOS = new Map([['precio_ascendente', 1], ['precio_descendente', -1]]);
// Forma exacta de un precio DECIMAL(12,2) no negativo recibido como texto.
const PRECIO_DECIMAL = /^[0-9]{1,10}(\.[0-9]{1,2})?$/;
// Traduce los códigos del repositorio que el consumidor puede distinguir; los demás se ocultan.
const CODIGOS_TRADUCIDOS = new Map([
  // Un criterio mal formado sigue siendo un problema de la entrada.
  ['entrada_invalida', 'entrada_invalida'],
  // Un exceso de filas indica que el resultado no puede entregarse completo.
  ['limite_excedido', 'limite_excedido'],
  // La falta de configuración significa que la búsqueda por nombre no está habilitada.
  ['busqueda_no_configurada', 'busqueda_no_disponible']
]);

// Error del servicio: expone solo un código fijo, sin causa, consulta ni datos recibidos.
export class ErrorCatalogoService extends Error {
  // Recibe el código interno que clasifica el fallo.
  constructor(codigo) {
    // Fija un mensaje constante para todos los fallos.
    super('No fue posible consultar el catálogo.');
    // Identifica la clase durante un diagnóstico interno.
    this.name = 'ErrorCatalogoService';
    // Guarda el código fijo.
    this.codigo = codigo;
  }
}

// Convierte cualquier fallo de dependencia en un error nuevo y saneado.
function traducirError(error) {
  // Mantiene indefinido el código cuando el fallo no sea reconocido.
  let codigo;
  // Protege la inspección porque un objeto lanzado puede ser un Proxy defectuoso.
  try {
    // Lee el código solamente de errores emitidos como errores del repositorio.
    if (error instanceof ErrorCatalogoRepository) codigo = error.codigo;
  } catch { // Ignora el fallo de inspección sin conservarlo.
    // Descarta el código para usar la respuesta genérica.
    codigo = undefined;
  }
  // Devuelve el código traducido o, para todo lo demás, la indisponibilidad genérica.
  return new ErrorCatalogoService(CODIGOS_TRADUCIDOS.get(codigo) ?? 'catalogo_no_disponible');
}

// Ejecuta una operación asíncrona del repositorio y sanea sus rechazos.
async function consultarRepositorio(operacion) {
  // Protege tanto las excepciones inmediatas como las promesas rechazadas.
  try {
    // Espera el resultado dentro del bloque protegido.
    return await operacion();
  } catch (error) { // Recibe el fallo solo para clasificarlo.
    // Lanza el sustituto saneado, sin adjuntar el original.
    throw traducirError(error);
  }
}

// Separa y valida la consulta interna en filtros para el repositorio y sentido de orden.
function separarConsulta(consulta) {
  // Acumula únicamente los filtros presentes.
  const criterios = {};
  // Permanece indefinido cuando no se solicita ordenar.
  let sentido;
  // Protege la inspección frente a valores nulos, getters o Proxy que lancen errores.
  try {
    // Obtiene el prototipo para aceptar solo objetos literales.
    const prototipo = Object.getPrototypeOf(consulta);
    // Rechaza primitivas, listas e instancias de otras clases.
    if (typeof consulta !== 'object' || (prototipo !== Object.prototype && prototipo !== null)) throw new TypeError();
    // Recorre todas las claves propias, incluidas ocultas y símbolos.
    for (const clave of Reflect.ownKeys(consulta)) {
      // Rechaza claves desconocidas para no ignorar silenciosamente un filtro.
      if (!CLAVES_ADMITIDAS.includes(clave)) throw new TypeError();
      // Lee el valor una sola vez.
      const valor = consulta[clave];
      // El orden pertenece al servicio y no se envía al repositorio.
      if (clave === 'orden') {
        // Admite solo los dos nombres internos; cualquier otro valor se rechaza.
        if (!SENTIDOS.has(valor)) throw new TypeError();
        // Conserva el signo correspondiente.
        sentido = SENTIDOS.get(valor);
      } else { // Las otras tres claves son filtros.
        // Copia el filtro para que el repositorio valide su valor.
        criterios[clave] = valor;
      }
    }
  } catch { // No conserva el error de inspección.
    // Informa una entrada inválida antes de consultar.
    throw new ErrorCatalogoService('entrada_invalida');
  }
  // Entrega las dos partes ya separadas.
  return { criterios, sentido };
}

// Convierte un precio textual a céntimos enteros para compararlo sin coma flotante.
function aCentimos(precio) {
  // Rechaza valores que no sean un decimal exacto antes de convertirlos.
  if (typeof precio !== 'string' || !PRECIO_DECIMAL.test(precio)) throw new ErrorCatalogoService('catalogo_no_disponible');
  // Separa unidades y decimales, usando cadena vacía cuando no hay punto.
  const [unidades, decimales = ''] = precio.split('.');
  // Completa dos decimales y une las cifras en un entero exacto.
  return BigInt(unidades + decimales.padEnd(2, '0'));
}

// Devuelve una lista nueva ordenada por el precio registrado; no calcula impuestos.
function ordenarPorPrecio(productos, sentido) {
  // Declara el resultado fuera del bloque protegido.
  let ordenados;
  // Protege la lectura de filas entregadas por la dependencia.
  try {
    // Asocia cada producto con su precio entero, leído una sola vez.
    const parejas = productos.map((producto) => ({ producto, centimos: aCentimos(producto.precio) }));
    // Ordena la copia; los empates devuelven cero y conservan el orden recibido.
    parejas.sort((a, b) => (a.centimos === b.centimos ? 0 : (a.centimos < b.centimos ? -sentido : sentido)));
    // Recupera los productos sin la clave auxiliar.
    ordenados = parejas.map((pareja) => pareja.producto);
  } catch { // No propaga detalles de una fila defectuosa.
    // Falla en lugar de entregar un orden incorrecto.
    throw new ErrorCatalogoService('catalogo_no_disponible');
  }
  // Entrega la lista ordenada.
  return ordenados;
}

// Crea el servicio con el repositorio de catálogo inyectado.
export function crearCatalogoService({ catalogoRepository } = {}) { // El objeto vacío conduce al error controlado.
  // Verifica que existan las tres lecturas que utiliza el servicio.
  if (['listarCategoriasActivas', 'buscarProductoActivoPorId', 'filtrarProductosActivos'].some((nombre) => typeof catalogoRepository?.[nombre] !== 'function')) {
    // Detiene una composición incompleta con un mensaje constante.
    throw new TypeError('Repositorio de catálogo incompleto.');
  }

  // Obtiene las categorías activas (RF-018).
  async function listarCategorias() {
    // Devuelve la lectura saneada, que puede ser una lista vacía.
    return consultarRepositorio(() => catalogoRepository.listarCategoriasActivas());
  }

  // Obtiene el detalle visible de un producto (RF-025) o null.
  async function obtenerProducto(idProducto) {
    // Delega la validación del identificador y sanea cualquier rechazo.
    return consultarRepositorio(() => catalogoRepository.buscarProductoActivoPorId(idProducto));
  }

  // Consulta productos con filtros opcionales y orden opcional; sin argumentos lista los visibles.
  async function consultarProductos(consulta = {}) {
    // Valida claves y orden antes de acceder al repositorio.
    const { criterios, sentido } = separarConsulta(consulta);
    // Espera los productos filtrados y completos dentro del tope del repositorio.
    const productos = await consultarRepositorio(() => catalogoRepository.filtrarProductosActivos(criterios));
    // Rechaza una respuesta que no sea una lista.
    if (!Array.isArray(productos)) throw new ErrorCatalogoService('catalogo_no_disponible');
    // Sin orden solicitado conserva el recibido.
    if (sentido === undefined) return productos;
    // Ordena todo el conjunto filtrado, que no está paginado.
    return ordenarPorPrecio(productos, sentido);
  }

  // Expone solo las tres consultas en un objeto congelado.
  return Object.freeze({ listarCategorias, obtenerProducto, consultarProductos });
}
