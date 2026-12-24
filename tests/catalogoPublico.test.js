import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { ErrorCatalogoPublicoRepository, MAXIMO_PALABRAS, TOPE_COMPRA, crearCatalogoPublicoRepository } from '../src/repositories/catalogoPublicoRepository.js';
import { crearCatalogoPublicoService } from '../src/services/catalogoPublicoService.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const normalizar = (texto) => String(texto ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const categorias = () => [
  { id_categoria: '1', nombre: 'Vinos', descripcion: 'Vinos de mesa', imagen_url: null, activo: true },
  { id_categoria: '2', nombre: 'Cervezas', descripcion: null, imagen_url: 'imagenes/cervezas.webp', activo: true },
  { id_categoria: '3', nombre: 'Destilados', descripcion: null, imagen_url: null, activo: true },
  { id_categoria: '9', nombre: 'Categoría oculta', descripcion: null, imagen_url: null, activo: false }
];

const producto = (id, nombre, idCategoria, precio, stock, extra = {}) => ({ id_producto: String(id), nombre, descripcion: null, marca: null, presentacion: '750 ml', precio, imagen_url: null, id_categoria: String(idCategoria), activo: true, stock, costo: '0.01', ...extra });

const productos = () => [
  producto(1, 'Vino Tinto Reserva', 1, '12.50', 5, { marca: 'Viña Alta', descripcion: 'Cabernet sauvignon envejecido' }),
  producto(2, 'Cerveza Lager', 2, '1.75', 120, { marca: 'Pilsener', descripcion: 'Rubia ligera' }),
  producto(3, 'Ron Añejo', 3, '25.00', 0, { marca: 'Habana' }),
  producto(4, 'Whisky Escocés', 3, '25.00', null, { marca: 'Highland', descripcion: 'Single malt' }),
  producto(5, 'Licor inactivo', 3, '9.00', 4, { activo: false }),
  producto(6, 'Producto de categoría oculta', 9, '8.00', 4),
  producto(7, 'Descuento 100% total', 1, '12.50', 2, { marca: 'A_B' }),
  producto(8, 'Tequila', 3, '30.00', 7, { imagen_url: 'https://ejemplo.test/tequila.png' })
];

function crearRepositorioDoble({ datos = productos(), cats = categorias(), fallo = false } = {}) {
  const llamadas = [];
  const visible = (p) => p.activo && cats.some((c) => c.id_categoria === p.id_categoria && c.activo);
  const proyectar = (p) => {
    const stock = p.stock ?? 0;
    const cat = cats.find((c) => c.id_categoria === p.id_categoria);
    return { id_producto: p.id_producto, nombre: p.nombre, descripcion: p.descripcion, marca: p.marca, presentacion: p.presentacion, precio: p.precio, imagen_url: p.imagen_url, id_categoria: p.id_categoria, categoria: cat.nombre, disponible: stock > 0, stock_maximo_compra: Math.min(stock, TOPE_COMPRA) };
  };
  return {
    llamadas,
    repositorio: {
      async listarProductos(criterios) {
        llamadas.push(['listarProductos', criterios]);
        if (fallo) throw new Error('SELECT secreto');
        let filas = datos.filter(visible);
        for (const palabra of criterios.palabras) filas = filas.filter((p) => [p.nombre, p.marca, p.descripcion].some((campo) => normalizar(campo).includes(normalizar(palabra))));
        if (criterios.idCategoria !== undefined) filas = filas.filter((p) => p.id_categoria === criterios.idCategoria);
        if (criterios.disponible !== undefined) filas = filas.filter((p) => (p.stock ?? 0) > 0 === criterios.disponible);
        const clave = (p) => Number(p.precio);
        filas.sort((a, b) => (criterios.orden === 'precio_asc' ? clave(a) - clave(b) : criterios.orden === 'precio_desc' ? clave(b) - clave(a) : 0) || Number(a.id_producto) - Number(b.id_producto));
        return { total: filas.length, filas: filas.slice((criterios.pagina - 1) * criterios.limite, criterios.pagina * criterios.limite).map(proyectar) };
      },
      async leerProducto(id) {
        llamadas.push(['leerProducto', id]);
        if (fallo) throw new Error('SELECT secreto');
        const p = datos.find((x) => x.id_producto === id && visible(x));
        return p === undefined ? null : proyectar(p);
      }
    },
    catalogoBase: {
      async listarCategorias() {
        if (fallo) throw new Error('SELECT secreto');
        return cats.filter((c) => c.activo).map(({ id_categoria, nombre, descripcion, imagen_url }) => ({ id_categoria, nombre, descripcion, imagen_url }));
      }
    }
  };
}

async function montar(t, { conServicio = true, fallo = false, datos } = {}) {
  const doble = crearRepositorioDoble({ fallo, ...(datos === undefined ? {} : { datos }) });
  const cuentas = [];
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => [] },
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    listados: {}
  };
  const catalogoPublico = crearCatalogoPublicoService({ catalogoService: doble.catalogoBase, repositorio: doble.repositorio });
  const catalogoService = { consultarProductos: async () => [{ id_producto: '1', nombre: 'Vino demo', categoria: { nombre: 'Vinos' }, presentacion: null, precio: '12.50', disponible: true, stock: 5, imagen_url: null }] };
  const app = await componerServidorLocal({ express, repositorios, catalogoService, ...(conServicio ? { catalogoPublico } : {}), enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (ruta, { metodo = 'GET', origen } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method: metodo, headers: origen ? { Origin: origen } : {} });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  return { pedir, doble };
}

const error = (estado, codigo) => [estado, { error: codigo }];
const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const ids = (r) => r.cuerpo.datos.map((p) => p.id_producto);

test('sin catalogoPublico las tres rutas no existen y la ruta demo sigue funcionando igual', async (t) => {
  const { pedir } = await montar(t, { conServicio: false });
  for (const ruta of ['/api/categorias', '/api/productos', '/api/productos/1']) assert.deepEqual(resumen(await pedir(ruta)), error(404, 'no_encontrado'), ruta);
  const demo = await pedir('/api/demo/catalogo');
  assert.deepEqual([demo.estado, demo.cuerpo.demo, demo.cuerpo.origen, demo.cuerpo.datos[0].nombre], [200, true, 'mysql', 'Vino demo']);
});

test('con catalogoPublico la ruta demo conserva su comportamiento y su formato', async (t) => {
  const { pedir } = await montar(t);
  const demo = await pedir('/api/demo/catalogo');
  assert.deepEqual(demo.cuerpo.datos, [{ id: 1, nombre: 'Vino demo', categoria: 'Vinos', presentacion: '', precio: 12.5, disponible: true, stock: 5, imagen: '', imagenUrl: '' }]);
});

test('GET /api/categorias es público, solo lista categorías activas con datos mínimos y cabeceras de caché pública corta', async (t) => {
  const { pedir } = await montar(t);
  const r = await pedir('/api/categorias');
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cabeceras.get('x-content-type-options'), r.cabeceras.get('content-type')], [200, 'public, max-age=30', 'nosniff', 'application/json; charset=utf-8']);
  assert.deepEqual(r.cuerpo.datos.map((c) => c.nombre), ['Vinos', 'Cervezas', 'Destilados']);
  assert.deepEqual(Object.keys(r.cuerpo.datos[0]).sort(), ['descripcion', 'id_categoria', 'imagen_url', 'nombre']);
  assert.equal(JSON.stringify(r.cuerpo).includes('oculta'), false);
  assert.deepEqual(resumen(await pedir('/api/categorias?x=1')), error(400, 'entrada_invalida'));
});

test('GET /api/productos: sin sesión, sin inactivos ni categorías inactivas, campos públicos exactos, sin costo ni existencias internas y paginación por id', async (t) => {
  const { pedir } = await montar(t);
  const r = await pedir('/api/productos');
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'public, max-age=30']);
  assert.deepEqual(ids(r), ['1', '2', '3', '4', '7', '8']);
  assert.deepEqual(r.cuerpo.paginacion, { pagina: 1, limite: 20, total: 6 });
  assert.deepEqual(Object.keys(r.cuerpo.datos[0]).sort(), ['categoria', 'descripcion', 'disponible', 'id_categoria', 'id_producto', 'imagen_url', 'marca', 'nombre', 'precio', 'presentacion', 'stock_maximo_compra']);
  assert.deepEqual(r.cuerpo.datos[0], { id_producto: '1', nombre: 'Vino Tinto Reserva', descripcion: 'Cabernet sauvignon envejecido', marca: 'Viña Alta', presentacion: '750 ml', precio: '12.50', imagen_url: null, id_categoria: '1', categoria: 'Vinos', disponible: true, stock_maximo_compra: 5 });
  const texto = JSON.stringify(r.cuerpo);
  for (const prohibido of ['costo', 'stock_actual', '"stock"', 'activo', 'inactivo', 'oculta']) assert.equal(texto.includes(prohibido), false, prohibido);
  assert.deepEqual([r.cuerpo.datos[1].stock_maximo_compra, r.cuerpo.datos[2].disponible, r.cuerpo.datos[2].stock_maximo_compra, r.cuerpo.datos[3].disponible, r.cuerpo.datos[3].stock_maximo_compra], [TOPE_COMPRA, false, 0, false, 0]);
});

test('búsqueda q: ignora tildes y mayúsculas, cubre nombre, marca y descripción y exige todas las palabras separadas por espacios', async (t) => {
  const { pedir } = await montar(t);
  const consulta = async (q) => ids(await pedir(`/api/productos?q=${encodeURIComponent(q)}`));
  assert.deepEqual(await consulta('añejo'), ['3']);
  assert.deepEqual(await consulta('ANEJO'), ['3']);
  assert.deepEqual(await consulta('escoces'), ['4']);
  assert.deepEqual(await consulta('vina'), ['1']);
  assert.deepEqual(await consulta('PILSENER'), ['2']);
  assert.deepEqual(await consulta('single malt'), ['4']);
  assert.deepEqual(await consulta('vino reserva'), ['1']);
  assert.deepEqual(await consulta('reserva vino'), ['1']);
  assert.deepEqual(await consulta('cabernet viña'), ['1']);
  assert.deepEqual(await consulta('vino   reserva'), ['1']);
  assert.deepEqual(await consulta('vino lager'), []);
  assert.deepEqual(await consulta('inexistente'), []);
  assert.deepEqual(await consulta('lager'), ['2']);
  assert.deepEqual(await consulta('licor'), []);
  assert.deepEqual(await consulta('oculta'), []);
});

test('comodines e intentos de inyección se tratan como texto literal: %, _, comillas y SQL no amplían ni rompen la búsqueda', async (t) => {
  const { pedir, doble } = await montar(t);
  const consulta = async (q) => pedir(`/api/productos?q=${encodeURIComponent(q)}`);
  assert.deepEqual(ids(await consulta('%')), ['7']);
  assert.deepEqual(ids(await consulta('_')), ['7']);
  assert.deepEqual(ids(await consulta('100%')), ['7']);
  for (const q of ["' OR 1=1 --", '1; DROP TABLE productos', '" OR ""="', '%27 OR 1=1', '\\', 'a\\b', '${7*7}', '<script>', '../../etc', 'UNION SELECT 1']) {
    const r = await consulta(q);
    assert.deepEqual([r.estado, ids(r)], [200, []], q);
  }
  assert.deepEqual(doble.llamadas.at(-1)[1].palabras.length > 0, true);
});

test('filtros y orden: categoría, disponibilidad, precio ascendente y descendente con desempate por id y combinaciones', async (t) => {
  const { pedir } = await montar(t);
  const lista = async (consulta) => ids(await pedir(`/api/productos?${consulta}`));
  assert.deepEqual(await lista('categoria=3'), ['3', '4', '8']);
  assert.deepEqual(await lista('categoria=9'), []);
  assert.deepEqual(await lista('categoria=77'), []);
  assert.deepEqual(await lista('disponible=true'), ['1', '2', '7', '8']);
  assert.deepEqual(await lista('disponible=false'), ['3', '4']);
  assert.deepEqual(await lista('orden=precio_asc'), ['2', '1', '7', '3', '4', '8']);
  assert.deepEqual(await lista('orden=precio_desc'), ['8', '3', '4', '1', '7', '2']);
  assert.deepEqual(await lista('categoria=3&disponible=true&orden=precio_desc'), ['8']);
  assert.deepEqual(await lista('q=vino&categoria=1&disponible=true&orden=precio_asc'), ['1']);
  assert.deepEqual(await lista('q=vino&categoria=2'), []);
});

test('paginación estable: las páginas no repiten ni omiten productos, también con orden por precio con empates; el límite máximo es 50', async (t) => {
  const { pedir } = await montar(t);
  for (const orden of ['', '&orden=precio_asc', '&orden=precio_desc']) {
    const completa = ids(await pedir(`/api/productos?limite=50${orden}`));
    const paginas = [];
    for (let pagina = 1; pagina <= 4; pagina += 1) paginas.push(...ids(await pedir(`/api/productos?limite=2&pagina=${pagina}${orden}`)));
    assert.deepEqual(paginas, completa, orden);
  }
  const fuera = await pedir('/api/productos?limite=2&pagina=9');
  assert.deepEqual([fuera.estado, fuera.cuerpo.datos, fuera.cuerpo.paginacion], [200, [], { pagina: 9, limite: 2, total: 6 }]);
  assert.equal((await pedir('/api/productos?limite=50')).cuerpo.paginacion.limite, 50);
});

test('entradas inválidas dan 400 entrada_invalida con no-store y sin consultar: q, categoría, disponible, orden, página, límite, repetidos y parámetros ajenos', async (t) => {
  const { pedir, doble } = await montar(t);
  const invalidas = ['q=', 'q=%20%20', `q=${'a'.repeat(41)}`, 'q=%00', 'q=a%0Ab', 'q=a%09b%0D', 'q=a&q=b', `q=${Array.from({ length: MAXIMO_PALABRAS + 1 }, (_, i) => `p${i}`).join('%20')}`, 'q[]=a', 'q[x]=a',
    'categoria=0', 'categoria=abc', 'categoria=01', 'categoria=-1', 'categoria=1.5', 'categoria=99999999999999999999', 'categoria=1&categoria=2', 'categoria=',
    'disponible=si', 'disponible=TRUE', 'disponible=1', 'disponible=', 'orden=precio', 'orden=PRECIO_ASC', 'orden=nombre', 'orden=precio_asc;DROP', 'orden=',
    'pagina=0', 'pagina=-1', 'pagina=x', 'pagina=1.5', 'pagina=1000000', 'limite=0', 'limite=51', 'limite=-5', 'limite=abc', 'limite=1e1',
    'costo=1', 'stock=1', 'id_usuario=1', 'activo=false', 'sort=precio', 'fields=costo'];
  for (const consulta of invalidas) {
    const r = await pedir(`/api/productos?${consulta}`);
    assert.deepEqual([...resumen(r), r.cabeceras.get('cache-control')], [400, { error: 'entrada_invalida' }, 'no-store'], consulta);
  }
  assert.equal(doble.llamadas.length, 0);
  assert.equal(ids(await pedir(`/api/productos?q=${'a'.repeat(40)}`)).length, 0);
});

test('detalle: producto visible con los mismos campos públicos; inexistente, inactivo o de categoría inactiva responden 404; identificador mal formado 400', async (t) => {
  const { pedir } = await montar(t);
  const r = await pedir('/api/productos/2');
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'public, max-age=30']);
  assert.deepEqual(r.cuerpo, { id_producto: '2', nombre: 'Cerveza Lager', descripcion: 'Rubia ligera', marca: 'Pilsener', presentacion: '750 ml', precio: '1.75', imagen_url: null, id_categoria: '2', categoria: 'Cervezas', disponible: true, stock_maximo_compra: 99 });
  for (const id of ['5', '6', '999', '12345678901234567']) {
    const nada = await pedir(`/api/productos/${id}`);
    assert.deepEqual([...resumen(nada), nada.cabeceras.get('cache-control')], [404, { error: 'no_encontrado' }, 'no-store'], id);
  }
  for (const id of ['abc', '0', '01', '-1', '1.5', '99999999999999999999', '%27%20OR%201=1']) assert.deepEqual(resumen(await pedir(`/api/productos/${id}`)), error(400, 'entrada_invalida'), id);
  assert.deepEqual(resumen(await pedir('/api/productos/1?costo=1')), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('/api/productos/3')).at(1).disponible, false);
});

test('un fallo de lectura responde 503 no_disponible con no-store y sin detalles', async (t) => {
  const { pedir } = await montar(t, { fallo: true });
  for (const ruta of ['/api/categorias', '/api/productos', '/api/productos?q=vino', '/api/productos/1']) {
    const r = await pedir(ruta);
    assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control'), JSON.stringify(r.cuerpo).includes('secreto')], [503, { error: 'no_disponible' }, 'no-store', false], ruta);
  }
});

test('CORS: GET desde el origen de la app, sin credenciales y sin otros métodos; otros orígenes no reciben permiso', async (t) => {
  const { pedir } = await montar(t);
  for (const ruta of ['/api/categorias', '/api/productos', '/api/productos/1']) {
    const pre = await pedir(ruta, { metodo: 'OPTIONS', origen: 'https://localhost' });
    assert.deepEqual([pre.estado, pre.cabeceras.get('access-control-allow-origin'), pre.cabeceras.get('access-control-allow-methods'), pre.cabeceras.get('access-control-allow-credentials')], [204, 'https://localhost', 'GET', null], ruta);
    assert.equal((await pedir(ruta, { metodo: 'OPTIONS', origen: 'https://otro.example.test' })).cabeceras.get('access-control-allow-origin'), null);
  }
  const lectura = await pedir('/api/productos', { origen: 'https://localhost' });
  assert.equal(lectura.cabeceras.get('access-control-allow-origin'), 'https://localhost');
  for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await pedir('/api/productos', { metodo })).estado, 404, metodo);
});

test('el servicio exige sus dependencias y rechaza respuestas de categorías que no son listas', async () => {
  assert.throws(() => crearCatalogoPublicoService({}), TypeError);
  assert.throws(() => crearCatalogoPublicoService({ catalogoService: {}, repositorio: {} }), TypeError);
  assert.throws(() => crearCatalogoPublicoService({ catalogoService: { listarCategorias: async () => [] }, repositorio: { listarProductos: async () => ({}) } }), TypeError);
  const servicio = crearCatalogoPublicoService({ catalogoService: { listarCategorias: async () => ({}) }, repositorio: { listarProductos: async () => ({ total: 0, filas: [] }), leerProducto: async () => null } });
  await assert.rejects(servicio.listarCategorias(), { estado: 503, codigo: 'no_disponible' });
  assert.deepEqual((await servicio.listarProductos(undefined)).paginacion, { pagina: 1, limite: 20, total: 0 });
  await assert.rejects(servicio.obtenerProducto('1'), { estado: 404, codigo: 'no_encontrado' });
});

test('repositorio: SQL con parámetros enlazados, LOCATE por palabra en nombre, marca y descripción, orden con desempate por id, paginación y categoría activa; el texto del usuario nunca entra en el SQL', async () => {
  const llamadas = [];
  const fila = (cambios = {}) => ({ id_producto: 3, nombre: 'Ron', descripcion: null, marca: null, presentacion: null, precio: '25', imagen_url: null, id_categoria: 3, categoria: 'Destilados', stock_actual: 7, ...cambios });
  const sequelize = { query: async (sql, opciones) => { llamadas.push([sql, opciones]); return sql.includes('COUNT(*)') ? [{ total: 11 }] : [fila()]; } };
  const repo = crearCatalogoPublicoRepository({ sequelize });
  assert.throws(() => crearCatalogoPublicoRepository({}), TypeError);
  const hostil = "'; DROP TABLE productos; -- %";
  const r = await repo.listarProductos({ palabras: [hostil, 'ron'], idCategoria: '3', disponible: true, orden: 'precio_desc', pagina: 3, limite: 5 });
  assert.deepEqual([r.total, r.filas.length], [11, 1]);
  const [sql, opciones] = llamadas[0];
  assert.match(sql, /FROM productos p JOIN categorias c ON c\.id_categoria = p\.id_categoria AND c\.activo = TRUE LEFT JOIN inventarios i ON i\.id_producto = p\.id_producto/);
  assert.match(sql, /WHERE p\.activo = TRUE AND p\.id_categoria = CAST\(\$categoria AS SIGNED\) AND \(LOCATE\(\$palabra0, p\.nombre\) > 0 OR LOCATE\(\$palabra0, p\.marca\) > 0 OR LOCATE\(\$palabra0, p\.descripcion\) > 0\) AND \(LOCATE\(\$palabra1, p\.nombre\) > 0 OR LOCATE\(\$palabra1, p\.marca\) > 0 OR LOCATE\(\$palabra1, p\.descripcion\) > 0\) AND i\.stock_actual > 0 ORDER BY p\.precio DESC, p\.id_producto ASC LIMIT 5 OFFSET 10$/);
  assert.deepEqual(opciones.bind, { categoria: '3', palabra0: hostil, palabra1: 'ron' });
  assert.equal(sql.includes('DROP') || sql.includes('ron') || sql.includes("'3'"), false);
  assert.equal(llamadas[1][0].includes('LIMIT') || llamadas[1][0].includes('ORDER'), false);
  assert.deepEqual(llamadas[1][1].bind, opciones.bind);
  assert.deepEqual(r.filas[0], { id_producto: '3', nombre: 'Ron', descripcion: null, marca: null, presentacion: null, precio: '25.00', imagen_url: null, id_categoria: '3', categoria: 'Destilados', disponible: true, stock_maximo_compra: 7 });
  await repo.listarProductos({ palabras: [], disponible: false, orden: 'precio_asc', pagina: 1, limite: 1 });
  assert.match(llamadas.at(-2)[0], /\(i\.stock_actual IS NULL OR i\.stock_actual = 0\) ORDER BY p\.precio ASC, p\.id_producto ASC LIMIT 1 OFFSET 0$/);
  await repo.listarProductos({ pagina: 1, limite: 20 });
  assert.match(llamadas.at(-2)[0], /WHERE p\.activo = TRUE ORDER BY p\.id_producto ASC LIMIT 20 OFFSET 0$/);
  await repo.leerProducto('3');
  assert.match(llamadas.at(-1)[0], /WHERE p\.activo = TRUE AND p\.id_producto = CAST\(\$idProducto AS SIGNED\)$/);
  assert.deepEqual(llamadas.at(-1)[1].bind, { idProducto: '3' });
  for (const entrada of [{ palabras: ['a'], pagina: 0, limite: 5 }, { palabras: ['a'], pagina: 1, limite: 51 }, { palabras: [''], pagina: 1, limite: 5 }, { palabras: [5], pagina: 1, limite: 5 }, { palabras: Array.from({ length: 9 }, () => 'a'), pagina: 1, limite: 5 }, { palabras: [], idCategoria: '01', pagina: 1, limite: 5 }, { palabras: [], disponible: 'true', pagina: 1, limite: 5 }, { palabras: [], orden: 'precio; DROP', pagina: 1, limite: 5 }]) await assert.rejects(repo.listarProductos(entrada), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.leerProducto('abc'), { codigo: 'entrada_invalida' });
});

test('repositorio: disponibilidad y tope de compra por existencias, imagen saneada, precio exacto y filas inconsistentes fallan cerrado sin detalles', async () => {
  const base = { id_producto: '9', nombre: 'P', descripcion: 'd', marca: 'm', presentacion: 'x', precio: '3.5', imagen_url: null, id_categoria: '1', categoria: 'C', stock_actual: 1 };
  const leer = async (cambios) => crearCatalogoPublicoRepository({ sequelize: { query: async () => [{ ...base, ...cambios }] } }).leerProducto('9');
  assert.deepEqual([(await leer({ stock_actual: 0 })).disponible, (await leer({ stock_actual: null })).disponible, (await leer({ stock_actual: undefined })).stock_maximo_compra, (await leer({ stock_actual: '250' })).stock_maximo_compra, (await leer({ stock_actual: 99 })).stock_maximo_compra, (await leer({ stock_actual: 100 })).stock_maximo_compra], [false, false, 0, 99, 99, 99]);
  assert.equal((await leer({ precio: '3.5' })).precio, '3.50');
  for (const [entrada, esperada] of [['imagenes/vino.webp', 'imagenes/vino.webp'], ['assets/productos/vino.webp', 'assets/productos/vino.webp'], ['https://cdn.example.test/v.png', 'https://cdn.example.test/v.png'], ['http://inseguro.example.test/v.png', null], ['javascript:alert(1)', null], ['data:text/html,x', null], ['//otro.example.test/a.png', null], ['imagenes/../secreto.png', null], ['/etc/passwd', null], ['https://a b', null], [null, null]]) assert.equal((await leer({ imagen_url: entrada })).imagen_url, esperada, String(entrada));
  for (const cambios of [{ precio: 3.5 }, { precio: '3,50' }, { precio: '-1.00' }, { nombre: '' }, { categoria: null }, { id_producto: '0' }, { id_categoria: 'x' }, { stock_actual: -1 }, { stock_actual: 1.5 }, { descripcion: 5 }]) await assert.rejects(leer(cambios), (e) => e instanceof ErrorCatalogoPublicoRepository && e.codigo === 'fila_inconsistente' && !e.message.includes('SELECT'), JSON.stringify(cambios));
  const roto = crearCatalogoPublicoRepository({ sequelize: { query: async () => { throw new Error('SELECT secreto'); } } });
  await assert.rejects(roto.listarProductos({ pagina: 1, limite: 5 }), (e) => e.codigo === 'consulta_fallida' && !e.message.includes('secreto'));
  assert.equal(await crearCatalogoPublicoRepository({ sequelize: { query: async () => [] } }).leerProducto('9'), null);
});
