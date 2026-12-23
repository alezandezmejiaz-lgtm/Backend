// TSK-091 (4.2.2, consultas). Validación estructural de los parámetros de E2 GET /api/pedidos y E6 GET /api/admin/pedidos (contrato 4.1.3 Rev. 4 §1.4 y §1.7).
// Lista cerrada de parámetros: cualquier parámetro no documentado, repetido (lista) o anidado (objeto) invalida la solicitud completa con 400.
// No consulta datos ni decide permisos: solo comprueba forma, tipos y rangos, y entrega valores ya normalizados.

// Validación del identificador BIGINT expresado como texto canónico (solo dígitos, hasta 19, sin ceros iniciales).
import { esIdentificadorValido } from '../utils/identificador.js';
import { esFechaCalendario } from '../utils/fechaEcuador.js';

// Estados del ENUM aprobado de pedidos.estado.
const ESTADOS = Object.freeze(['pendiente', 'confirmado', 'en_preparacion', 'preparado', 'entregado', 'cancelado']);
// Parámetros del titular (E2).
const CAMPOS_PROPIOS = Object.freeze(['estado', 'pagina', 'limite', 'desde', 'hasta']);
// Parámetros del Administrador (E6): añade la búsqueda.
const CAMPOS_ADMIN = Object.freeze(['estado', 'pagina', 'limite', 'busqueda']);
// Tamaño de página por defecto (propuesta del contrato: 20).
export const LIMITE_POR_DEFECTO = 20;
// Tamaño máximo de página (contrato: 1..100).
export const LIMITE_MAXIMO = 100;
// Mayor número de página admitido: PROPUESTA no aprobada que acota el desplazamiento (OFFSET) de la consulta.
export const PAGINA_MAXIMA = 100000;
// Longitud mínima de la búsqueda (contrato: 3..100 caracteres).
const BUSQUEDA_MINIMA = 3;
// Longitud máxima de la búsqueda.
const BUSQUEDA_MAXIMA = 100;
// Caracteres de control Unicode, que no se aceptan en datos visibles.
const CARACTER_DE_CONTROL = /\p{Cc}/u;

// Indica si un valor es un objeto literal (el que produce el analizador de consultas) y no una lista ni otra instancia.
function esObjetoPlano(valor) {
  // Descarta null, primitivos y listas.
  if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) return false;
  // Acepta Object.prototype y también objetos sin prototipo.
  const prototipo = Object.getPrototypeOf(valor);
  // Comprueba el prototipo.
  return prototipo === Object.prototype || prototipo === null;
}

// Valida los parámetros de un listado; devuelve {estado?, pagina, limite, busqueda?} o null, sin explicar con datos el rechazo.
export function validarListado(consulta, { administrador = false } = {}) {
  // Un getter o Proxy hostil puede lanzar al inspeccionarse; cualquier fallo equivale a entrada inválida.
  try {
    // Sin parámetros equivale a un objeto vacío.
    const parametros = consulta === undefined ? {} : consulta;
    // Los parámetros deben ser un objeto literal.
    if (!esObjetoPlano(parametros)) return null;
    // Campos permitidos según quién consulta.
    const permitidos = administrador ? CAMPOS_ADMIN : CAMPOS_PROPIOS;
    // Incluye propiedades no enumerables y símbolos, para que ningún parámetro adicional pase inadvertido.
    const claves = Reflect.ownKeys(parametros);
    // Ninguna clave puede quedar fuera de la lista cerrada.
    if (!claves.every((clave) => permitidos.includes(clave))) return null;
    // Cada valor debe ser un texto: una lista (parámetro repetido) o un objeto (corchetes) se rechaza.
    if (!claves.every((clave) => typeof parametros[clave] === 'string')) return null;
    // Resultado con los valores por defecto del contrato.
    const resultado = { pagina: 1, limite: LIMITE_POR_DEFECTO };
    // El estado, si llega, debe ser un valor del ENUM.
    if (claves.includes('estado')) {
      // Rechaza cualquier texto fuera del ENUM.
      if (!ESTADOS.includes(parametros.estado)) return null;
      // Conserva el estado validado.
      resultado.estado = parametros.estado;
    }
    // La página, si llega, es un entero positivo sin ceros iniciales y acotado.
    if (claves.includes('pagina')) {
      // Forma exacta del número.
      if (!/^[1-9][0-9]{0,5}$/.test(parametros.pagina)) return null;
      // Convierte a número.
      const pagina = Number(parametros.pagina);
      // Rechaza páginas por encima del tope propuesto.
      if (pagina > PAGINA_MAXIMA) return null;
      // Conserva la página validada.
      resultado.pagina = pagina;
    }
    // El límite, si llega, es un entero entre 1 y 100.
    if (claves.includes('limite')) {
      // Forma exacta del número.
      if (!/^[1-9][0-9]{0,2}$/.test(parametros.limite)) return null;
      // Convierte a número.
      const limite = Number(parametros.limite);
      // Rechaza límites por encima del máximo del contrato.
      if (limite > LIMITE_MAXIMO) return null;
      // Conserva el límite validado.
      resultado.limite = limite;
    }
    for (const campo of ['desde', 'hasta']) {
      if (claves.includes(campo)) {
        if (!esFechaCalendario(parametros[campo])) return null;
        resultado[campo] = parametros[campo];
      }
    }
    if (resultado.desde !== undefined && resultado.hasta !== undefined && resultado.desde > resultado.hasta) return null;
    // La búsqueda, si llega (solo Administrador), es un texto de 3 a 100 caracteres sin control.
    if (claves.includes('busqueda')) {
      // El texto debe estar bien formado y sin caracteres de control.
      if (!parametros.busqueda.isWellFormed() || CARACTER_DE_CONTROL.test(parametros.busqueda)) return null;
      // Se recortan los espacios de los extremos antes de medir.
      const busqueda = parametros.busqueda.trim();
      // Longitud en caracteres Unicode.
      const longitud = [...busqueda].length;
      // Rechaza longitudes fuera del rango del contrato.
      if (longitud < BUSQUEDA_MINIMA || longitud > BUSQUEDA_MAXIMA) return null;
      // Conserva la búsqueda validada.
      resultado.busqueda = busqueda;
    }
    // Entrega la copia validada.
    return resultado;
  } catch { // No conserva el error, que podría contener datos de la entrada.
    // Lo que no puede inspeccionarse se rechaza.
    return null;
  }
}

// Comprueba que la consulta de un detalle (E3 y E7) esté VACÍA: el contrato no documenta ningún parámetro para ellos.
export function validarConsultaVacia(consulta) {
  // Un getter o Proxy hostil puede lanzar al inspeccionarse; cualquier fallo equivale a entrada inválida.
  try {
    // La ausencia de consulta es válida.
    if (consulta === undefined) return true;
    // La consulta debe ser un objeto literal (el que produce el analizador de consultas).
    if (!esObjetoPlano(consulta)) return false;
    // Cualquier clave, repetida, anidada, desconocida o simbólica, invalida la solicitud.
    return Reflect.ownKeys(consulta).length === 0;
  } catch { // No conserva el error, que podría contener datos de la entrada.
    // Lo que no puede inspeccionarse se rechaza.
    return false;
  }
}

// Valida el identificador de pedido de la ruta (:id); devuelve el texto o null.
export function validarIdPedido(id) {
  // Debe ser un BIGINT canónico en texto: solo dígitos, hasta 19, sin ceros iniciales ni signos.
  return esIdentificadorValido(id) ? id : null;
}
