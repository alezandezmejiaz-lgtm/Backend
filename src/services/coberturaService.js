import { resolve } from 'node:path';
import { RUTA_COBERTURA_PREDETERMINADA, coordenadasValidas, esPoligonoCobertura, leerPoligonoDesdeArchivo, puntoDentro } from '../utils/cobertura.js';
import { esIdentificadorValido } from '../utils/identificador.js';

const FORMATO_DECIMAL = /^-?[0-9]{1,3}(\.[0-9]{1,8})?$/;
const DECIMALES_COLUMNA = 8;

const aNumero = (valor) => {
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : null;
  if (typeof valor === 'string' && FORMATO_DECIMAL.test(valor)) return Number(valor);
  return null;
};

const aTexto = (valor) => (typeof valor === 'string' ? valor : valor.toFixed(DECIMALES_COLUMNA));
const ausente = (valor) => valor === null || valor === undefined;

export function crearCoberturaService({ poligono } = {}) {
  const configurada = esPoligonoCobertura(poligono);

  function evaluar(punto) {
    if (!configurada) return { resultado: 'no_configurada' };
    const latitud = aNumero(punto?.latitud);
    const longitud = aNumero(punto?.longitud);
    if (latitud === null || longitud === null || !coordenadasValidas(latitud, longitud)) return { resultado: 'invalido' };
    return { resultado: puntoDentro(poligono, latitud, longitud) ? 'dentro' : 'fuera' };
  }

  return Object.freeze({ configurada, evaluar });
}

export function leerCoberturaDeEntorno(entorno = process.env) {
  const indicada = entorno?.COBERTURA_GEOJSON;
  const ruta = indicada === undefined ? RUTA_COBERTURA_PREDETERMINADA : typeof indicada === 'string' && indicada.trim() !== '' ? resolve(indicada) : null;
  let poligono = null;
  try {
    poligono = leerPoligonoDesdeArchivo(ruta);
  } catch {
    poligono = null;
  }
  return crearCoberturaService({ poligono });
}

export async function resolverEntregaDomicilio({ cobertura, leerDireccion, idDireccion, idUsuario }) {
  if (cobertura?.configurada !== true || typeof leerDireccion !== 'function') return { resultado: 'no_configurada' };
  if (!esIdentificadorValido(idDireccion) || !esIdentificadorValido(idUsuario)) return { resultado: 'invalido' };
  let direccion;
  try {
    direccion = await leerDireccion(idDireccion, idUsuario);
  } catch {
    return { resultado: 'no_disponible' };
  }
  if (direccion === null || typeof direccion !== 'object') return { resultado: 'invalido' };
  if (ausente(direccion.latitud) && ausente(direccion.longitud)) return { resultado: 'sin_ubicacion' };
  const { resultado } = cobertura.evaluar(direccion);
  if (resultado !== 'dentro') return { resultado };
  return { resultado, punto: { latitud: aTexto(direccion.latitud), longitud: aTexto(direccion.longitud) } };
}
