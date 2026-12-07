// TSK-045 (M1). Valida claves BIGINT con signo recibidas como texto decimal, sin convertirlas a Number.

// Mayor valor de un BIGINT con signo de MySQL; se guarda como texto para conservar todas sus cifras.
export const MAXIMO_BIGINT_CON_SIGNO = '9223372036854775807';

// Forma canónica: una cifra del 1 al 9 y hasta 18 más; excluye cero, signos, espacios y ceros iniciales.
const FORMATO_DECIMAL_CANONICO = /^[1-9][0-9]{0,18}$/;

// Recibe cualquier valor y devuelve true solo si es un identificador positivo que cabe en la columna BIGINT.
export function esIdentificadorValido(valor) {
  // Exige texto con forma canónica; un número se rechaza porque podría haber perdido precisión antes de llegar.
  if (typeof valor !== 'string' || !FORMATO_DECIMAL_CANONICO.test(valor)) return false;
  // Con menos cifras que el máximo siempre cabe; con las mismas, el orden de los textos coincide con el numérico.
  return valor.length < MAXIMO_BIGINT_CON_SIGNO.length || valor <= MAXIMO_BIGINT_CON_SIGNO;
}
