// TSK-086 (4.2.2, incremento 1). Conversión exacta entre importes DECIMAL(12,2) en texto y céntimos enteros (RNF-050).
// Nunca usa coma flotante: los céntimos se manejan como BigInt para que ninguna suma pierda precisión.

// Texto de un importe no negativo: hasta diez cifras enteras y, opcionalmente, uno o dos decimales.
const FORMATO_IMPORTE = /^[0-9]{1,10}(\.[0-9]{1,2})?$/;
// Mayor importe que cabe en un DECIMAL(12,2): diez enteros y dos decimales, expresado en céntimos.
export const MAXIMO_CENTIMOS = 999999999999n;

// Convierte un texto como "12", "12.5" o "12.50" en céntimos BigInt; devuelve null si no es un importe válido.
export function textoACentimos(texto) {
  // Solo se aceptan textos con la forma exacta de un importe; números y otros tipos se descartan.
  if (typeof texto !== 'string' || !FORMATO_IMPORTE.test(texto)) return null;
  // Separa la parte entera de la decimal, que puede no existir.
  const [enteros, decimales = ''] = texto.split('.');
  // Completa los decimales a dos cifras para que "12.5" equivalga a 1250 céntimos.
  const completos = decimales.padEnd(2, '0');
  // Une enteros y decimales y convierte a BigInt sin pasar por Number.
  return BigInt(`${enteros}${completos}`);
}

// Convierte céntimos BigInt no negativos en el texto canónico con dos decimales, por ejemplo "12.50".
export function centimosATexto(centimos) {
  // Un valor que no sea BigInt o sea negativo es un error de programación y no debe formatearse.
  if (typeof centimos !== 'bigint' || centimos < 0n) throw new TypeError('Céntimos no válidos.');
  // Parte entera de la división por cien.
  const enteros = centimos / 100n;
  // Resto de la división, siempre con dos cifras.
  const decimales = (centimos % 100n).toString().padStart(2, '0');
  // Compone el texto con punto decimal.
  return `${enteros}.${decimales}`;
}
