import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const BORDE_INCLUSIVO = true;
export const TOLERANCIA_BORDE = 1e-12;
export const RUTA_COBERTURA_PREDETERMINADA = fileURLToPath(new URL('../data/cobertura/junin-osm-r112899.geojson', import.meta.url));

const LATITUD_MAXIMA = 90;
const LONGITUD_MAXIMA = 180;
const BYTES_MAXIMOS_ARCHIVO = 5 * 1024 * 1024;
const MINIMO_POSICIONES_ANILLO = 4;
const POLIGONOS_VALIDADOS = new WeakSet();

export class ErrorCobertura extends Error {
  constructor() {
    super('Polígono de cobertura no válido.');
    this.name = 'ErrorCobertura';
  }
}

const rechazar = () => { throw new ErrorCobertura(); };
const esNumeroFinito = (valor) => typeof valor === 'number' && Number.isFinite(valor);

export function coordenadasValidas(latitud, longitud) {
  return esNumeroFinito(latitud) && esNumeroFinito(longitud) && Math.abs(latitud) <= LATITUD_MAXIMA && Math.abs(longitud) <= LONGITUD_MAXIMA;
}

function leerCaja(declarada) {
  if (declarada === undefined) return null;
  if (!Array.isArray(declarada) || declarada.length !== 4 || !declarada.every(esNumeroFinito)) rechazar();
  const [minX, minY, maxX, maxY] = declarada;
  if (!coordenadasValidas(minY, minX) || !coordenadasValidas(maxY, maxX) || minX >= maxX || minY >= maxY) rechazar();
  return { minX, minY, maxX, maxY };
}

function leerAnillo(anillo, caja) {
  if (!Array.isArray(anillo) || anillo.length < MINIMO_POSICIONES_ANILLO) rechazar();
  const vertices = anillo.map((posicion) => {
    if (!Array.isArray(posicion) || posicion.length !== 2) rechazar();
    const [x, y] = posicion;
    if (!coordenadasValidas(y, x)) rechazar();
    if (caja !== null && (x < caja.minX || x > caja.maxX || y < caja.minY || y > caja.maxY)) rechazar();
    return [x, y];
  });
  const primero = vertices[0];
  const ultimo = vertices[vertices.length - 1];
  if (primero[0] !== ultimo[0] || primero[1] !== ultimo[1]) rechazar();
  return vertices;
}

function leerPoligono(anillos, caja) {
  if (!Array.isArray(anillos) || anillos.length < 1) rechazar();
  return anillos.map((anillo) => leerAnillo(anillo, caja));
}

function cajaDe(poligonos) {
  const caja = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const anillos of poligonos) for (const anillo of anillos) for (const [x, y] of anillo) {
    caja.minX = Math.min(caja.minX, x);
    caja.minY = Math.min(caja.minY, y);
    caja.maxX = Math.max(caja.maxX, x);
    caja.maxY = Math.max(caja.maxY, y);
  }
  return caja;
}

export function interpretarGeoJson(objeto) {
  if (objeto === null || typeof objeto !== 'object' || Array.isArray(objeto)) rechazar();
  let elemento = objeto;
  let declarada = objeto.bbox;
  if (elemento.type === 'FeatureCollection') {
    if (!Array.isArray(elemento.features) || elemento.features.length !== 1) rechazar();
    elemento = elemento.features[0];
    declarada = elemento?.bbox ?? declarada;
  }
  if (elemento?.type === 'Feature') {
    declarada = elemento.bbox ?? declarada;
    elemento = elemento.geometry;
  }
  if (elemento === null || typeof elemento !== 'object') rechazar();
  const caja = leerCaja(declarada);
  let poligonos;
  if (elemento.type === 'Polygon') poligonos = [leerPoligono(elemento.coordinates, caja)];
  else if (elemento.type === 'MultiPolygon') {
    if (!Array.isArray(elemento.coordinates) || elemento.coordinates.length < 1) rechazar();
    poligonos = elemento.coordinates.map((anillos) => leerPoligono(anillos, caja));
  } else rechazar();
  const poligono = Object.freeze({ poligonos: Object.freeze(poligonos), caja: Object.freeze(caja ?? cajaDe(poligonos)) });
  POLIGONOS_VALIDADOS.add(poligono);
  return poligono;
}

export function leerPoligonoDesdeArchivo(ruta) {
  try {
    if (typeof ruta !== 'string' || ruta === '' || statSync(ruta).size > BYTES_MAXIMOS_ARCHIVO) rechazar();
    return interpretarGeoJson(JSON.parse(readFileSync(ruta, 'utf8')));
  } catch {
    throw new ErrorCobertura();
  }
}

export const esPoligonoCobertura = (valor) => valor !== null && typeof valor === 'object' && POLIGONOS_VALIDADOS.has(valor);

function enSegmento(a, b, x, y) {
  const cruce = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
  if (Math.abs(cruce) > TOLERANCIA_BORDE) return false;
  return x >= Math.min(a[0], b[0]) - TOLERANCIA_BORDE && x <= Math.max(a[0], b[0]) + TOLERANCIA_BORDE && y >= Math.min(a[1], b[1]) - TOLERANCIA_BORDE && y <= Math.max(a[1], b[1]) + TOLERANCIA_BORDE;
}

function dentroDe(anillos, x, y) {
  let dentro = false;
  for (const anillo of anillos) {
    for (let i = 0; i < anillo.length - 1; i += 1) {
      const a = anillo[i];
      const b = anillo[i + 1];
      if (enSegmento(a, b, x, y)) return BORDE_INCLUSIVO;
      if ((a[1] > y) !== (b[1] > y) && x < a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) dentro = !dentro;
    }
  }
  return dentro;
}

export function puntoDentro(poligono, latitud, longitud) {
  if (!esPoligonoCobertura(poligono) || !coordenadasValidas(latitud, longitud)) return false;
  const { caja } = poligono;
  if (longitud < caja.minX || longitud > caja.maxX || latitud < caja.minY || latitud > caja.maxY) return false;
  return poligono.poligonos.some((anillos) => dentroDe(anillos, longitud, latitud));
}
