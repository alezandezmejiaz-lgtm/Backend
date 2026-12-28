const MAXIMO_CLAVES_PREDETERMINADO = 5000;
const ESPERA_SATURACION_SEGUNDOS = 60;

export function crearLimiteVentanas({ ahoraSegundos, reglas, maximoClaves = MAXIMO_CLAVES_PREDETERMINADO } = {}) {
  const reglasValidas = Array.isArray(reglas) && reglas.length > 0 && reglas.every((regla) => Number.isSafeInteger(regla?.ventanaSegundos) && regla.ventanaSegundos > 0 && Number.isSafeInteger(regla?.maximo) && regla.maximo > 0);
  if (typeof ahoraSegundos !== 'function' || !reglasValidas || !Number.isSafeInteger(maximoClaves) || maximoClaves < 1) throw new TypeError('Parámetros del límite de ventanas no válidos.');

  const mayorVentana = Math.max(...reglas.map((regla) => regla.ventanaSegundos));
  const registros = new Map();

  function leerInstante() {
    const instante = ahoraSegundos();
    if (!Number.isSafeInteger(instante) || instante < 0) return null;
    return instante;
  }

  function vigentes(clave, instante) {
    const marcas = registros.get(clave);
    if (marcas === undefined) return [];
    const recientes = marcas.filter((marca) => marca > instante - mayorVentana);
    if (recientes.length === 0) registros.delete(clave);
    else if (recientes.length !== marcas.length) registros.set(clave, recientes);
    return recientes;
  }

  function purgar(instante) {
    for (const clave of [...registros.keys()]) vigentes(clave, instante);
  }

  function comprobar(clave) {
    const instante = leerInstante();
    if (instante === null || typeof clave !== 'string' || clave === '') return { admitido: false, reintentoSegundos: ESPERA_SATURACION_SEGUNDOS };
    if (!registros.has(clave) && registros.size >= maximoClaves) purgar(instante);
    if (!registros.has(clave) && registros.size >= maximoClaves) return { admitido: false, reintentoSegundos: ESPERA_SATURACION_SEGUNDOS };
    const marcas = vigentes(clave, instante);
    let espera = 0;
    for (const { ventanaSegundos, maximo } of reglas) {
      const enVentana = marcas.filter((marca) => marca > instante - ventanaSegundos);
      if (enVentana.length >= maximo) espera = Math.max(espera, enVentana[enVentana.length - maximo] + ventanaSegundos - instante);
    }
    return espera > 0 ? { admitido: false, reintentoSegundos: Math.max(1, espera) } : { admitido: true };
  }

  function anotar(clave) {
    const instante = leerInstante();
    if (instante === null || typeof clave !== 'string' || clave === '') return false;
    const marcas = vigentes(clave, instante);
    marcas.push(instante);
    registros.set(clave, marcas);
    return true;
  }

  return Object.freeze({ comprobar, anotar, claves: () => registros.size });
}
