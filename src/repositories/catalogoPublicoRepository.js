import { esIdentificadorValido } from '../utils/identificador.js';

export const MAXIMO_PALABRAS = 8;
export const MAXIMO_LIMITE_PUBLICO = 50;
export const TOPE_COMPRA = 99;
export const MAXIMO_DESTACADOS = 8;
export const ORDENES_PUBLICOS = Object.freeze(['precio_asc', 'precio_desc']);

const PRECIO_DECIMAL = /^[0-9]{1,10}(\.[0-9]{1,2})?$/;
const IMAGEN_RELATIVA = /^(imagenes|assets\/productos)\/[A-Za-z0-9._-]{1,120}$/;
const IMAGEN_HTTPS = /^https:\/\/[^\s]{1,480}$/;
const ORDEN_SQL = Object.freeze({ precio_asc: 'p.precio ASC, p.id_producto ASC', precio_desc: 'p.precio DESC, p.id_producto ASC' });
const DESDE = ' FROM productos p JOIN categorias c ON c.id_categoria = p.id_categoria AND c.activo = TRUE LEFT JOIN inventarios i ON i.id_producto = p.id_producto';
const COLUMNAS = 'p.id_producto, p.nombre, p.descripcion, p.marca, p.presentacion, p.precio, p.imagen_url, p.id_categoria, c.nombre AS categoria, i.stock_actual';

export class ErrorCatalogoPublicoRepository extends Error {
  constructor(codigo) {
    super('No fue posible leer el catálogo público.');
    this.name = 'ErrorCatalogoPublicoRepository';
    this.codigo = codigo;
  }
}

async function ejecutar(operacion) {
  try {
    return await operacion();
  } catch (error) {
    if (error instanceof ErrorCatalogoPublicoRepository) throw error;
    throw new ErrorCatalogoPublicoRepository('consulta_fallida');
  }
}

const esTextoOpcional = (valor) => valor === null || valor === undefined || typeof valor === 'string';
const esTextoObligatorio = (valor) => typeof valor === 'string' && valor !== '';

function aProducto(fila) {
  const { id_producto, nombre, descripcion, marca, presentacion, precio, imagen_url, id_categoria, categoria, stock_actual } = fila ?? {};
  const id = String(id_producto);
  const idCategoria = String(id_categoria);
  if (!esIdentificadorValido(id) || !esIdentificadorValido(idCategoria) || !esTextoObligatorio(nombre) || !esTextoObligatorio(categoria) || typeof precio !== 'string' || !PRECIO_DECIMAL.test(precio) || ![descripcion, marca, presentacion, imagen_url].every(esTextoOpcional)) throw new ErrorCatalogoPublicoRepository('fila_inconsistente');
  const stock = stock_actual === null || stock_actual === undefined ? 0 : Number(stock_actual);
  if (!Number.isSafeInteger(stock) || stock < 0) throw new ErrorCatalogoPublicoRepository('fila_inconsistente');
  const [enteros, decimales = ''] = precio.split('.');
  const imagen = typeof imagen_url === 'string' && (IMAGEN_RELATIVA.test(imagen_url) || IMAGEN_HTTPS.test(imagen_url)) ? imagen_url : null;
  return {
    id_producto: id,
    nombre,
    descripcion: descripcion ?? null,
    marca: marca ?? null,
    presentacion: presentacion ?? null,
    precio: `${enteros}.${decimales.padEnd(2, '0')}`,
    imagen_url: imagen,
    id_categoria: idCategoria,
    categoria,
    disponible: stock > 0,
    stock_maximo_compra: Math.min(stock, TOPE_COMPRA)
  };
}

export function crearCatalogoPublicoRepository({ sequelize } = {}) {
  if (typeof sequelize?.query !== 'function') throw new TypeError('Dependencias de catálogo público incompletas.');

  const consultar = (sql, bind) => sequelize.query(sql, { bind, type: 'SELECT', logging: false });

  function armarFiltros({ palabras = [], idCategoria, disponible }) {
    if (!Array.isArray(palabras) || palabras.length > MAXIMO_PALABRAS || palabras.some((palabra) => typeof palabra !== 'string' || palabra === '')) throw new ErrorCatalogoPublicoRepository('entrada_invalida');
    if (idCategoria !== undefined && !esIdentificadorValido(idCategoria)) throw new ErrorCatalogoPublicoRepository('entrada_invalida');
    if (disponible !== undefined && typeof disponible !== 'boolean') throw new ErrorCatalogoPublicoRepository('entrada_invalida');
    const condiciones = ['p.activo = TRUE'];
    const bind = {};
    if (idCategoria !== undefined) {
      condiciones.push('p.id_categoria = CAST($categoria AS SIGNED)');
      bind.categoria = idCategoria;
    }
    palabras.forEach((palabra, indice) => {
      condiciones.push(`(LOCATE($palabra${indice}, p.nombre) > 0 OR LOCATE($palabra${indice}, p.marca) > 0 OR LOCATE($palabra${indice}, p.descripcion) > 0)`);
      bind[`palabra${indice}`] = palabra;
    });
    if (disponible === true) condiciones.push('i.stock_actual > 0');
    if (disponible === false) condiciones.push('(i.stock_actual IS NULL OR i.stock_actual = 0)');
    return { donde: ` WHERE ${condiciones.join(' AND ')}`, bind };
  }

  async function listarProductos({ palabras, idCategoria, disponible, orden, pagina, limite } = {}) {
    const { donde, bind } = armarFiltros({ palabras, idCategoria, disponible });
    if (orden !== undefined && !Object.hasOwn(ORDEN_SQL, orden)) throw new ErrorCatalogoPublicoRepository('entrada_invalida');
    if (!Number.isSafeInteger(pagina) || pagina < 1 || !Number.isSafeInteger(limite) || limite < 1 || limite > MAXIMO_LIMITE_PUBLICO) throw new ErrorCatalogoPublicoRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar(`SELECT ${COLUMNAS}${DESDE}${donde} ORDER BY ${orden === undefined ? 'p.id_producto ASC' : ORDEN_SQL[orden]} LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total${DESDE}${donde}`, bind);
      const total = Number(conteo[0]?.total ?? 0);
      if (!Number.isSafeInteger(total) || total < 0 || !Array.isArray(filas)) throw new ErrorCatalogoPublicoRepository('fila_inconsistente');
      return { total, filas: filas.map(aProducto) };
    });
  }

  async function leerProducto(idProducto) {
    if (!esIdentificadorValido(idProducto)) throw new ErrorCatalogoPublicoRepository('entrada_invalida');
    return ejecutar(async () => {
      const filas = await consultar(`SELECT ${COLUMNAS}${DESDE} WHERE p.activo = TRUE AND p.id_producto = CAST($idProducto AS SIGNED)`, { idProducto });
      return filas[0] === undefined ? null : aProducto(filas[0]);
    });
  }

  function validarIds(ids) {
    if (!Array.isArray(ids) || ids.length > MAXIMO_DESTACADOS || !ids.every((id) => esIdentificadorValido(id))) throw new ErrorCatalogoPublicoRepository('entrada_invalida');
  }

  async function listarProductosPorIds(ids) {
    validarIds(ids);
    if (ids.length === 0) return [];
    const bind = Object.fromEntries(ids.map((id, indice) => [`id${indice}`, id]));
    const marcadores = ids.map((id, indice) => `CAST($id${indice} AS SIGNED)`).join(', ');
    return ejecutar(async () => {
      const filas = await consultar(`SELECT ${COLUMNAS}${DESDE} WHERE p.activo = TRUE AND p.id_producto IN (${marcadores})`, bind);
      if (!Array.isArray(filas)) throw new ErrorCatalogoPublicoRepository('fila_inconsistente');
      return filas.map(aProducto);
    });
  }

  async function leerEstadosProductos(ids, transaction) {
    validarIds(ids);
    if (ids.length === 0) return [];
    const bind = Object.fromEntries(ids.map((id, indice) => [`id${indice}`, id]));
    const marcadores = ids.map((id, indice) => `CAST($id${indice} AS SIGNED)`).join(', ');
    return ejecutar(async () => {
      const filas = await sequelize.query(`SELECT id_producto, activo FROM productos WHERE id_producto IN (${marcadores})`, { bind, type: 'SELECT', logging: false, ...(transaction === undefined ? {} : { transaction }) });
      if (!Array.isArray(filas)) throw new ErrorCatalogoPublicoRepository('fila_inconsistente');
      return filas.map(({ id_producto, activo }) => ({ id_producto: String(id_producto), activo: activo === true || activo === 1 || activo === '1' }));
    });
  }

  return Object.freeze({ listarProductos, leerProducto, listarProductosPorIds, leerEstadosProductos });
}
