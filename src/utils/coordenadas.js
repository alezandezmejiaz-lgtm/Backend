const FORMATO_COORDENADA = /^-?[0-9]{1,3}(\.[0-9]{1,8})?$/;
const DECIMALES_COLUMNA = 8;

export const LATITUD_MAXIMA = 90;
export const LONGITUD_MAXIMA = 180;

export function leerCoordenada(valor, maximo) {
  const texto = typeof valor === 'number' ? (Number.isFinite(valor) ? String(valor) : null) : typeof valor === 'string' ? valor : null;
  if (texto === null || !FORMATO_COORDENADA.test(texto) || Math.abs(Number(texto)) > maximo) return null;
  return Number(texto).toFixed(DECIMALES_COLUMNA);
}

export function leerPunto(latitud, longitud) {
  const lat = leerCoordenada(latitud, LATITUD_MAXIMA);
  const lng = leerCoordenada(longitud, LONGITUD_MAXIMA);
  return lat === null || lng === null ? null : { latitud: lat, longitud: lng };
}
