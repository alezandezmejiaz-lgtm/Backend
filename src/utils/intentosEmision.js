const MAXIMO_INTENTOS_PREDETERMINADO = 5;
const MAXIMO_CLAVES_PREDETERMINADO = 5000;

export function crearIntentosEmision({ ahoraSegundos, maximoIntentos = MAXIMO_INTENTOS_PREDETERMINADO, maximoClaves = MAXIMO_CLAVES_PREDETERMINADO } = {}) {
  if (typeof ahoraSegundos !== 'function' || !Number.isSafeInteger(maximoIntentos) || maximoIntentos < 1 || !Number.isSafeInteger(maximoClaves) || maximoClaves < 1) throw new TypeError('Parámetros de intentos por emisión no válidos.');

  const entradas = new Map();

  function purgar(instante) {
    for (const [clave, entrada] of entradas) if (instante >= entrada.exp) entradas.delete(clave);
  }

  function reservar(clave, exp) {
    const instante = ahoraSegundos();
    if (!Number.isSafeInteger(instante) || instante < 0 || typeof clave !== 'string' || clave === '' || !Number.isSafeInteger(exp) || instante >= exp) return false;
    let entrada = entradas.get(clave);
    if (entrada === undefined) {
      if (entradas.size >= maximoClaves) purgar(instante);
      if (entradas.size >= maximoClaves) return false;
      entrada = { cuenta: 0, exp };
      entradas.set(clave, entrada);
    }
    if (entrada.cuenta >= maximoIntentos) return false;
    entrada.cuenta += 1;
    return true;
  }

  return Object.freeze({ reservar, claves: () => entradas.size });
}
