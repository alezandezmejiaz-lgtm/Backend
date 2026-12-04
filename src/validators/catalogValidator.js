// RF-030 a RF-036, RF-126, RF-129 y RF-167 a RF-169.
import { validationError } from '../utils/errors.js';
import {
  boolean,
  httpsUrl,
  id,
  integer,
  objectWith,
  oneOf,
  optionalText,
  pagination,
  text
} from './common.js';

const ORDERS = ['nombre', 'precio_asc', 'precio_desc'];

// Se normaliza como texto con dos decimales para no acumular errores de coma flotante.
function price(value) {
  const raw = typeof value === 'number' ? String(value) : value;
  if (typeof raw !== 'string' || !/^\d{1,10}(\.\d{1,2})?$/.test(raw)) {
    throw validationError('precio', 'Debe ser un valor no negativo con máximo dos decimales.');
  }
  const [whole, decimals = ''] = raw.split('.');
  return `${Number(whole)}.${decimals.padEnd(2, '0')}`;
}

function present(input, rules) {
  const result = {};
  for (const [field, rule] of Object.entries(rules)) {
    if (input[field] !== undefined) result[field] = rule(input[field]);
  }
  return result;
}

function build(body, rules, { required = [] } = {}) {
  const input = objectWith(body, Object.keys(rules));
  for (const field of required) {
    if (input[field] === undefined) throw validationError(field, 'Campo obligatorio.');
  }
  const result = present(input, rules);
  if (Object.keys(result).length === 0) throw validationError('cuerpo', 'No hay datos para guardar.');
  return result;
}

const categoryRules = {
  nombre: (v) => text(v, 'nombre', { max: 100 }),
  descripcion: (v) => optionalText(v, 'descripcion', { max: 2000 }),
  imagenUrl: (v) => httpsUrl(v, 'imagenUrl'),
  activo: (v) => boolean(v, 'activo')
};

const productRules = {
  idCategoria: (v) => id(v, 'idCategoria'),
  nombre: (v) => text(v, 'nombre', { max: 150 }),
  descripcion: (v) => optionalText(v, 'descripcion', { max: 2000 }),
  marca: (v) => optionalText(v, 'marca', { max: 100 }),
  presentacion: (v) => optionalText(v, 'presentacion', { max: 100 }),
  precio: price,
  imagenUrl: (v) => httpsUrl(v, 'imagenUrl'),
  activo: (v) => boolean(v, 'activo')
};

export const newCategory = (body) => build(body, categoryRules, { required: ['nombre'] });
export const categoryChanges = (body) => build(body, categoryRules);

export const newProduct = (body) =>
  build(
    body,
    { ...productRules, stockMinimo: (v) => integer(v, 'stockMinimo') },
    { required: ['idCategoria', 'nombre', 'precio'] }
  );
export const productChanges = (body) => build(body, productRules);

function searchFilters(query, extra) {
  objectWith({ ...query }, ['busqueda', 'categoria', 'orden', 'pagina', 'limite', extra]);
  const filters = pagination(query);

  if (query.busqueda !== undefined && query.busqueda !== '') {
    filters.palabras = text(query.busqueda, 'busqueda', { max: 100 }).split(/\s+/).slice(0, 5);
  }
  if (query.categoria !== undefined) filters.idCategoria = id(query.categoria, 'categoria');
  filters.orden = query.orden === undefined ? 'nombre' : oneOf(query.orden, 'orden', ORDERS);
  return filters;
}

export function publicSearch(query) {
  const filters = searchFilters(query, 'disponible');
  if (query.disponible !== undefined) {
    filters.disponible = oneOf(query.disponible, 'disponible', ['true', 'false']) === 'true';
  }
  return filters;
}

export function adminSearch(query) {
  const filters = searchFilters(query, 'estado');
  if (query.estado !== undefined) {
    filters.activo = oneOf(query.estado, 'estado', ['activo', 'inactivo']) === 'activo';
  }
  return filters;
}
