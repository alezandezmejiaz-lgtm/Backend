import { ErrorAdministracion } from './administracionService.js';
import { MAXIMO_LIMITE_PUBLICO, MAXIMO_PALABRAS, ORDENES_PUBLICOS } from '../repositories/catalogoPublicoRepository.js';
import { esIdentificadorValido } from '../utils/identificador.js';

export const LIMITE_PREDETERMINADO_CATALOGO = 20;
export const MAXIMO_CARACTERES_BUSQUEDA = 40;

const PARAMETROS = ['q', 'categoria', 'disponible', 'orden', 'pagina', 'limite'];
const FORMATO_PAGINA = /^[1-9][0-9]{0,5}$/;
const FORMATO_LIMITE = /^[1-9][0-9]{0,2}$/;
const PAGINA_MAXIMA = 100000;
const CARACTER_NO_ADMITIDO = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u;
const SEPARADOR = /[ \t]+/;

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');
const noEncontrado = () => new ErrorAdministracion(404, 'no_encontrado');

function leerBusqueda(texto) {
  if (typeof texto !== 'string' || !texto.isWellFormed() || texto.length > MAXIMO_CARACTERES_BUSQUEDA * 2 || CARACTER_NO_ADMITIDO.test(texto)) throw invalida();
  const normalizado = texto.trim();
  if (normalizado === '' || [...normalizado].length > MAXIMO_CARACTERES_BUSQUEDA) throw invalida();
  const palabras = normalizado.split(SEPARADOR).filter((palabra) => palabra !== '');
  if (palabras.length < 1 || palabras.length > MAXIMO_PALABRAS) throw invalida();
  return palabras;
}

function leerConsulta(consulta) {
  const criterios = { palabras: [], idCategoria: undefined, disponible: undefined, orden: undefined, pagina: 1, limite: LIMITE_PREDETERMINADO_CATALOGO };
  if (consulta === undefined) return criterios;
  if (consulta === null || typeof consulta !== 'object' || Array.isArray(consulta)) throw invalida();
  const claves = Reflect.ownKeys(consulta);
  if (!claves.every((clave) => PARAMETROS.includes(clave) && typeof consulta[clave] === 'string')) throw invalida();
  if (claves.includes('q')) criterios.palabras = leerBusqueda(consulta.q);
  if (claves.includes('categoria')) {
    if (!esIdentificadorValido(consulta.categoria)) throw invalida();
    criterios.idCategoria = consulta.categoria;
  }
  if (claves.includes('disponible')) {
    if (consulta.disponible !== 'true' && consulta.disponible !== 'false') throw invalida();
    criterios.disponible = consulta.disponible === 'true';
  }
  if (claves.includes('orden')) {
    if (!ORDENES_PUBLICOS.includes(consulta.orden)) throw invalida();
    criterios.orden = consulta.orden;
  }
  if (claves.includes('pagina')) {
    if (!FORMATO_PAGINA.test(consulta.pagina) || Number(consulta.pagina) > PAGINA_MAXIMA) throw invalida();
    criterios.pagina = Number(consulta.pagina);
  }
  if (claves.includes('limite')) {
    if (!FORMATO_LIMITE.test(consulta.limite) || Number(consulta.limite) > MAXIMO_LIMITE_PUBLICO) throw invalida();
    criterios.limite = Number(consulta.limite);
  }
  return criterios;
}

export function crearCatalogoPublicoService({ catalogoService, repositorio } = {}) {
  if (typeof catalogoService?.listarCategorias !== 'function' || typeof repositorio?.listarProductos !== 'function' || typeof repositorio?.leerProducto !== 'function') throw new TypeError('Dependencias de catálogo público incompletas.');

  async function leer(trabajo) {
    try {
      return await trabajo();
    } catch (error) {
      if (error instanceof ErrorAdministracion) throw error;
      throw noDisponible();
    }
  }

  async function listarCategorias(consulta) {
    if (consulta !== undefined && (consulta === null || typeof consulta !== 'object' || Array.isArray(consulta) || Reflect.ownKeys(consulta).length > 0)) throw invalida();
    const categorias = await leer(() => catalogoService.listarCategorias());
    if (!Array.isArray(categorias)) throw noDisponible();
    return { datos: categorias.map(({ id_categoria, nombre, descripcion, imagen_url }) => ({ id_categoria, nombre, descripcion: descripcion ?? null, imagen_url: imagen_url ?? null })) };
  }

  async function listarProductos(consulta) {
    const criterios = leerConsulta(consulta);
    const { filas, total } = await leer(() => repositorio.listarProductos(criterios));
    return { datos: filas, paginacion: { pagina: criterios.pagina, limite: criterios.limite, total } };
  }

  async function obtenerProducto(idProducto, consulta) {
    if (!esIdentificadorValido(idProducto)) throw invalida();
    if (consulta !== undefined && (consulta === null || typeof consulta !== 'object' || Array.isArray(consulta) || Reflect.ownKeys(consulta).length > 0)) throw invalida();
    const producto = await leer(() => repositorio.leerProducto(idProducto));
    if (producto === null || producto === undefined) throw noEncontrado();
    return producto;
  }

  const repositorioDestacados = typeof repositorio.listarProductosPorIds === 'function' && typeof repositorio.leerEstadosProductos === 'function'
    ? { listarProductosPorIds: (ids) => repositorio.listarProductosPorIds(ids), leerEstadosProductos: (ids, transaccion) => repositorio.leerEstadosProductos(ids, transaccion) }
    : {};

  return Object.freeze({ listarCategorias, listarProductos, obtenerProducto, ...repositorioDestacados });
}
