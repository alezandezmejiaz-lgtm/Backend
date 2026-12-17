// TSK-086 (4.2.2, incremento 1). Lee la configuración de las cotizaciones desde un objeto de variables que se le entrega.
// NO tiene valores por defecto: lo que falte, sea débil o inválido queda como undefined y el servicio responderá 503 no_disponible.
// No abre archivos de entorno, no registra los valores y no valida más allá de la forma: la decisión de la duración definitiva es del propietario.

// Longitud mínima de cada clave en bytes (256 bits).
const BYTES_MINIMOS_CLAVE = 32;
// Entero positivo en texto, sin ceros iniciales y de hasta seis cifras.
const ENTERO_POSITIVO = /^[1-9][0-9]{0,5}$/;
// Forma del identificador de la clave de firma.
const FORMATO_KID = /^[A-Za-z0-9_-]{1,32}$/;

// Convierte un texto en clave binaria si alcanza los 32 bytes; en otro caso devuelve undefined.
function leerClave(texto) {
  // Solo se aceptan textos.
  if (typeof texto !== 'string') return undefined;
  // Convierte a bytes UTF-8.
  const bytes = Buffer.from(texto, 'utf8');
  // Una clave corta se descarta sin describir su valor.
  return bytes.byteLength >= BYTES_MINIMOS_CLAVE ? bytes : undefined;
}

// Convierte un texto en entero positivo; en otro caso devuelve undefined.
function leerEntero(texto) {
  // Solo se aceptan textos con la forma exacta.
  return typeof texto === 'string' && ENTERO_POSITIVO.test(texto) ? Number(texto) : undefined;
}

// Devuelve la configuración de cotizaciones a partir de las variables recibidas (por ejemplo, las del proceso en el arranque).
export function leerConfiguracionCotizacion(entorno = {}) {
  // Devuelve cinco valores independientes; cada uno puede faltar.
  return {
    // Clave propia de firma de las cotizaciones (distinta de la de los JWT y de la del código de pedido).
    clave: leerClave(entorno.COTIZACION_CLAVE_FIRMA),
    // Identificador de esa clave, que viaja dentro del token.
    kid: typeof entorno.COTIZACION_KID === 'string' && FORMATO_KID.test(entorno.COTIZACION_KID) ? entorno.COTIZACION_KID : undefined,
    // Clave con la que se deriva pedidos.codigo; se usa solo al consultar el pedido de una cotización anterior.
    clavePedidos: leerClave(entorno.PEDIDOS_CLAVE_CODIGO),
    // Duración de la cotización en segundos; el valor definitivo lo decide el propietario (DP-33).
    duracionSegundos: leerEntero(entorno.COTIZACION_DURACION_SEGUNDOS),
    // Tope técnico en segundos que la duración no puede superar.
    topeSegundos: leerEntero(entorno.COTIZACION_TOPE_SEGUNDOS)
  };
}
