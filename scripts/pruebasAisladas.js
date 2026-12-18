// TSK-092. MODO PRUEBAS AISLADAS: doble FICTICIO de verificación de edad y lectura de sus ids autorizados. EXCLUSIVO del launcher scripts/servidorPruebasAisladas.js.
// Autorizado por el propietario el 2026-12-18 solo para pruebas aisladas con datos ficticios, manteniendo bloqueados los pedidos reales.
// Las GUARDAS de arranque viven en scripts/arranqueServidor.js (el único punto que acepta una fábrica de verificador) y aquí solo se reexportan.
// NINGÚN archivo de src/ ni el launcher real (scripts/servidorCatalogo.js) importan este módulo, y este módulo no importa el launcher real.
// No guarda nada, no lee archivos de entorno ni la base por sí mismo: recibe el entorno y la consulta de correo por parámetro.

// Validación del identificador BIGINT expresado como texto canónico.
import { esIdentificadorValido } from '../src/utils/identificador.js';

// Guardas de arranque (variable, destino, NODE_ENV y escucha) definidas en el punto que acepta la fábrica; se reexportan para el launcher aislado y las pruebas.
export { DESTINO_AISLADO, NODE_ENV_EXIGIDO, VALOR_ACTIVACION, VARIABLE_ACTIVACION, comprobarCondicionesArranque } from './arranqueServidor.js';

// Variable con los identificadores de usuario que el doble puede aprobar (separados por coma).
export const VARIABLE_IDS_USUARIO = 'EDAD_DOBLE_IDS_USUARIO';
// Correo canónico del dominio ficticio reservado (RFC 2606): parte local sin arroba, espacios ni saltos y sufijo exacto en minúsculas; sin bandera /i.
const CORREO_FICTICIO = /^[^@\s]+@example\.test$/;
// Longitud máxima de una dirección de correo (RFC 5321), para acotar la comprobación.
const LONGITUD_MAXIMA_CORREO = 254;
// Momentos del puerto en los que el doble puede aprobar; en cualquier otro responde sin verificación.
export const MOMENTOS_APROBABLES = Object.freeze(['registro', 'confirmacion']);
// Marcador explícito que identifica la verificación como de prueba; es el valor «metodo» que el servicio sanea y audita.
export const METODO_DOBLE = 'doble_de_prueba';
// Aviso visible que el launcher imprime al arrancar.
export const AVISO_MODO_PRUEBAS = 'MODO PRUEBAS AISLADAS: la edad NO se verifica realmente (DP-17 / RF-264 pendientes)';
// Máximo de identificadores admitidos en la variable, para acotar el alcance del doble.
const MAXIMO_IDS = 50;

// Indica si un correo es EXACTAMENTE canónico y del dominio ficticio: todo en minúsculas, sin espacios ni saltos de línea y sufijo @example.test completo.
export function esCorreoFicticio(correo) {
  // Solo se aceptan textos.
  if (typeof correo !== 'string') return false;
  // Acota la longitud antes de aplicar la expresión.
  if (correo.length === 0 || correo.length > LONGITUD_MAXIMA_CORREO) return false;
  // Exige la forma canónica minúscula (los correos se guardan en minúsculas en el registro); rechaza mayúsculas en cualquier parte.
  if (correo !== correo.toLowerCase()) return false;
  // Rechaza cualquier espacio, tabulación o salto de línea en cualquier posición, incluido el final.
  if (/\s/u.test(correo)) return false;
  // Exige coincidencia completa con la parte local sin arroba y el sufijo exacto; endsWith evita depender del ancla $.
  return CORREO_FICTICIO.test(correo) && correo.endsWith('@example.test');
}

// Lee los identificadores autorizados de EDAD_DOBLE_IDS_USUARIO; la lista se valida COMPLETA: cualquier elemento inválido deja el conjunto VACÍO.
export function leerIdsAutorizados(entorno) {
  // Un valor ausente o que no sea texto no autoriza a nadie.
  const texto = entorno?.[VARIABLE_IDS_USUARIO];
  // Sin texto, conjunto vacío.
  if (typeof texto !== 'string') return new Set();
  // Separa por comas y recorta los espacios de cada elemento; un elemento vacío (por ejemplo «7,,8» o «7,») es inválido.
  const elementos = texto.split(',').map((parte) => parte.trim());
  // Una lista vacía o con demasiados elementos no autoriza a nadie.
  if (elementos.length === 0 || elementos.length > MAXIMO_IDS) return new Set();
  // Todos los elementos deben ser identificadores BIGINT canónicos: solo dígitos, sin ceros a la izquierda, sin signo y sin superar el máximo.
  if (!elementos.every((elemento) => esIdentificadorValido(elemento))) return new Set();
  // Con la lista completa válida, entrega el conjunto sin duplicados.
  return new Set(elementos);
}

// Crea el doble de verificación de edad con el formato del puerto: async ({idUsuario, momento}) → {resultado, metodo}.
// «obtenerCorreo» es una función async idUsuario → correo (o null) que entrega el launcher; el doble no guarda nada.
export function crearVerificadorEdadDoble({ idsAutorizados, obtenerCorreo } = {}) {
  // Sin identificadores o sin lectura de correo, el doble no aprueba a nadie.
  const lista = idsAutorizados instanceof Set ? idsAutorizados : new Set();
  // Respuesta de «sin verificación»: el servicio la traduce en 422 edad_no_verificada.
  const sinVerificacion = Object.freeze({ resultado: 'no_verificada' });
  // Devuelve el puerto.
  return async function verificarEdadDoble({ idUsuario, momento } = {}) {
    // Solo se aprueba en los momentos autorizados.
    if (!MOMENTOS_APROBABLES.includes(momento)) return sinVerificacion;
    // Solo se aprueba a identificadores de la lista explícita.
    if (typeof idUsuario !== 'string' || !lista.has(idUsuario)) return sinVerificacion;
    // Sin función de lectura de correo no hay forma de comprobar el dominio ficticio.
    if (typeof obtenerCorreo !== 'function') return sinVerificacion;
    // Protege la lectura del correo: cualquier fallo equivale a no verificada.
    try {
      // Lee el correo de la cuenta autorizada.
      const correo = await obtenerCorreo(idUsuario);
      // Solo los correos canónicos del dominio ficticio reservado pueden ser aprobados.
      if (!esCorreoFicticio(correo)) return sinVerificacion;
    } catch { // No conserva el error, que podría contener SQL.
      // Una lectura fallida no aprueba.
      return sinVerificacion;
    }
    // Aprobación de prueba con el marcador explícito; no es una verificación real y no se guarda aquí.
    return { resultado: 'verificada', metodo: METODO_DOBLE };
  };
}
