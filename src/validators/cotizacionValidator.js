// TSK-086 (4.2.2, incremento 1). Validación estructural del cuerpo de E17 POST /api/cotizaciones (contrato 4.1.3 §1.15).
// Lista cerrada de campos: cualquier campo no documentado (incluido id_usuario, precios o totales) invalida la solicitud completa.
// No consulta datos, no calcula importes y no verifica firmas: solo comprueba forma, tipos y rangos.

// Validación del identificador BIGINT expresado como texto.
import { esIdentificadorValido } from '../utils/identificador.js';
// Tope de líneas y de cantidad, compartido con la carga del token.
import { MAXIMO_CANTIDAD, MAXIMO_LINEAS } from '../utils/cotizacionToken.js';

// Campos que puede enviar el cliente; la lista es cerrada.
const CAMPOS_PERMITIDOS = ['modalidad_entrega', 'id_direccion', 'detalles', 'cotizacion_anterior'];
// Campos obligatorios.
const CAMPOS_OBLIGATORIOS = ['modalidad_entrega', 'detalles'];
// Campos exactos de cada línea del cuerpo: el precio nunca viaja del cliente.
const CAMPOS_LINEA = ['id_producto', 'cantidad'];
// Modalidades que el cuerpo puede nombrar; la de domicilio se rechaza más adelante por falta de cobertura configurada.
const MODALIDADES = ['retiro', 'domicilio'];

// Indica si un valor es un objeto literal (el que produce express.json) y no una lista ni otra instancia.
function esObjetoPlano(valor) {
  // Descarta null, primitivos y listas.
  if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) return false;
  // Acepta Object.prototype y también objetos sin prototipo.
  const prototipo = Object.getPrototypeOf(valor);
  // Comprueba el prototipo.
  return prototipo === Object.prototype || prototipo === null;
}

// Recibe el cuerpo sin confiar en él; devuelve una copia validada o null, sin explicar con datos el rechazo.
export function validarCotizacion(entrada) {
  // Un getter o Proxy hostil puede lanzar al inspeccionarse; cualquier fallo equivale a entrada inválida.
  try {
    // El cuerpo debe ser un objeto literal.
    if (!esObjetoPlano(entrada)) return null;
    // Incluye propiedades no enumerables y símbolos, para que ningún campo adicional pase inadvertido.
    const claves = Reflect.ownKeys(entrada);
    // Todos los campos obligatorios deben existir como propiedades propias.
    if (!CAMPOS_OBLIGATORIOS.every((campo) => claves.includes(campo))) return null;
    // Ninguna clave puede quedar fuera de la lista cerrada.
    if (!claves.every((clave) => CAMPOS_PERMITIDOS.includes(clave))) return null;
    // Lee cada campo una sola vez para validar y copiar el mismo valor.
    const { modalidad_entrega, detalles } = entrada;
    // La modalidad debe ser un texto de la lista.
    if (typeof modalidad_entrega !== 'string' || !MODALIDADES.includes(modalidad_entrega)) return null;
    // Prepara la copia validada.
    const copia = { modalidad_entrega, detalles: [] };
    // La dirección solo tiene sentido en domicilio y debe ser un identificador canónico; en retiro no se admite.
    if (claves.includes('id_direccion')) {
      // Lee la dirección una sola vez.
      const { id_direccion } = entrada;
      // En retiro no hay dirección: se rechaza en lugar de ignorarla.
      if (modalidad_entrega !== 'domicilio' || !esIdentificadorValido(id_direccion)) return null;
      // Conserva la dirección validada.
      copia.id_direccion = id_direccion;
    } else if (modalidad_entrega === 'domicilio') { // Domicilio sin dirección no es una solicitud completa.
      // Se rechaza como entrada inválida.
      return null;
    }
    // Las líneas deben ser una lista de 1 a 50 elementos.
    if (!Array.isArray(detalles) || detalles.length < 1 || detalles.length > MAXIMO_LINEAS) return null;
    // Productos ya vistos, para rechazar repetidos.
    const vistos = new Set();
    // Revisa y copia cada línea.
    for (const linea of detalles) {
      // Cada línea debe ser un objeto literal con exactamente los dos campos.
      if (!esObjetoPlano(linea)) return null;
      // Claves de la línea, incluidas las ocultas.
      const clavesLinea = Reflect.ownKeys(linea);
      // Deben ser exactamente id_producto y cantidad: un precio u otro dato se rechaza.
      if (clavesLinea.length !== CAMPOS_LINEA.length || !CAMPOS_LINEA.every((campo) => clavesLinea.includes(campo))) return null;
      // Lee los dos valores una sola vez.
      const { id_producto, cantidad } = linea;
      // El producto es un identificador BIGINT canónico en texto.
      if (!esIdentificadorValido(id_producto)) return null;
      // La cantidad es un número entero de 1 a 999; un texto como "2" no se acepta.
      if (typeof cantidad !== 'number' || !Number.isSafeInteger(cantidad) || cantidad < 1 || cantidad > MAXIMO_CANTIDAD) return null;
      // El producto no puede repetirse en la misma solicitud.
      if (vistos.has(id_producto)) return null;
      // Registra el producto como visto.
      vistos.add(id_producto);
      // Copia la línea ya validada.
      copia.detalles.push({ id_producto, cantidad });
    }
    // La cotización anterior es opcional: aquí solo se exige que sea una cadena (validación estructural). Que sea un token válido lo decide el servicio con 422 cotizacion_invalida (contrato §1.15 y §3.1); su tamaño ya lo limita el cuerpo HTTP de 8 kb.
    if (claves.includes('cotizacion_anterior')) {
      // Lee el valor una sola vez.
      const { cotizacion_anterior } = entrada;
      // Un valor que no es cadena (número, objeto, nulo) es un cuerpo mal formado: 400.
      if (typeof cotizacion_anterior !== 'string') return null;
      // Conserva la cadena sin interpretarla, aunque esté vacía o sea demasiado larga para ser un token.
      copia.cotizacion_anterior = cotizacion_anterior;
    }
    // Entrega la copia, desvinculada del objeto recibido.
    return copia;
  } catch { // No conserva el error, que podría contener datos de la entrada.
    // Lo que no puede inspeccionarse se rechaza.
    return null;
  }
}
