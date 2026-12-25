// TSK-046. Modelos y consultas con la librería Sequelize real y una conexión sustituida en memoria.
// Verifica qué entrega Sequelize al controlador; NO ejecuta MySQL ni prueba ningún sql_mode, colación o esquema real.

// Importa las aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Importa createRequire para cargar Sequelize, que se distribuye como CommonJS.
import { createRequire } from 'node:module';
// Importa la función que registra cada prueba.
import test from 'node:test';

// Importa la composición de modelos del catálogo.
import { definirModelosCatalogo } from '../src/models/catalogoModels.js';
// Importa la fábrica del repositorio de lectura.
import { crearCatalogoRepository } from '../src/repositories/catalogoRepository.js';

// Carga la clase, los tipos y los operadores reales de Sequelize.
const { Sequelize, DataTypes, Op } = createRequire(import.meta.url)('sequelize');

// Monta modelos y repositorio; filas es la respuesta ficticia de la conexión.
function montar(filas = []) {
  // Crea una instancia MySQL sin credenciales, servidor ni registro.
  const sequelize = new Sequelize({ dialect: 'mysql', logging: false });
  // Guarda las sentencias enviadas como texto completo mediante query.
  const sentencias = [];
  // Guarda las sentencias preparadas y sus parámetros enviados mediante execute.
  const preparadas = [];

  // Simula la respuesta del controlador; retorno es su función de callback.
  function responder(retorno) {
    // Entrega las filas de forma asíncrona, sin ejecutar nada.
    queueMicrotask(() => retorno(null, filas));
    // Devuelve el método que Sequelize invoca sobre la operación en curso.
    return { setMaxListeners() {} };
  }

  // Sustituye asíncronamente la obtención de conexiones por un objeto en memoria.
  sequelize.connectionManager.getConnection = async () => ({
    // Recibe una sentencia de texto sin parámetros separados.
    query({ sql }, retorno) {
      // Registra el SQL.
      sentencias.push(sql);
      // Responde con las filas ficticias.
      return responder(retorno);
    },
    // Recibe por separado el SQL con marcadores y los valores enlazados.
    execute(sql, parametros, retorno) {
      // Registra ambos sin mezclarlos.
      preparadas.push({ sql, parametros });
      // Responde con las filas ficticias.
      return responder(retorno);
    }
  });
  // Anula la liberación porque no existe una conexión real.
  sequelize.connectionManager.releaseConnection = () => {};
  // Define los modelos del proyecto sobre la librería real.
  const modelos = definirModelosCatalogo({ sequelize, DataTypes });
  // Construye el repositorio habilitando la búsqueda enlazada.
  const repositorio = crearCatalogoRepository({
    // Aporta los tres modelos definidos.
    ...modelos,
    // Fija un tope ficticio de cincuenta filas.
    limiteFilas: 50,
    // Usa una política ficticia permisiva.
    politicaDisponibilidad: () => true,
    // Entrega el creador real de literales.
    crearLiteral: Sequelize.literal,
    // Entrega el operador AND real.
    operadorY: Op.and
  });
  // Devuelve lo que las pruebas observan.
  return { modelos, sentencias, preparadas, repositorio };
}

// Compara columnas y asociaciones con las tablas aprobadas.
test('catálogo real: columnas y asociaciones coinciden con las tablas aprobadas', () => {
  // Monta los modelos y el registro de sentencias.
  const { modelos: { categoriaModel, productoModel, inventarioModel }, sentencias } = montar();
  // Comprueba las siete columnas de categorias.
  assert.deepEqual(Object.keys(categoriaModel.rawAttributes), ['id_categoria', 'nombre', 'descripcion', 'imagen_url', 'activo', 'created_at', 'updated_at']);
  // Comprueba las trece columnas de productos.
  assert.deepEqual(Object.keys(productoModel.rawAttributes), ['id_producto', 'id_categoria', 'nombre', 'descripcion', 'marca', 'presentacion', 'precio', 'imagen_url', 'activo', 'costo_adquisicion', 'procedencia', 'created_at', 'updated_at']);
  // Comprueba las seis columnas de inventarios.
  assert.deepEqual(Object.keys(inventarioModel.rawAttributes), ['id_inventario', 'id_producto', 'stock_actual', 'stock_minimo', 'created_at', 'updated_at']);
  // La relación con categoría es de pertenencia.
  assert.equal(productoModel.associations.categoria.associationType, 'BelongsTo');
  // La relación con inventario es uno a uno.
  assert.equal(productoModel.associations.inventario.associationType, 'HasOne');
  // Definir los modelos no emitió sentencias.
  assert.equal(sentencias.length, 0);
});

// Examina el SQL de las lecturas sin búsqueda textual.
test('catálogo real: las tres lecturas son SELECT que ocultan inactivos', async () => {
  // Monta una conexión sin filas.
  const { repositorio, sentencias, preparadas } = montar();
  // Espera el listado de categorías.
  await repositorio.listarCategoriasActivas();
  // Espera el listado de productos.
  await repositorio.listarProductosActivos();
  // Espera un detalle inexistente y comprueba el null.
  assert.equal(await repositorio.buscarProductoActivoPorId('7'), null);
  // Hubo exactamente tres sentencias de texto.
  assert.equal(sentencias.length, 3);
  // Ninguna necesitó parámetros enlazados.
  assert.equal(preparadas.length, 0);
  // Todas son de lectura.
  assert.ok(sentencias.every((sql) => sql.startsWith('SELECT ')), sentencias.join('\n'));
  // Las categorías se filtran por activas y se limitan.
  assert.match(sentencias[0], /WHERE `Categoria`\.`activo` = true LIMIT 51;$/);
  // Recorre las dos consultas de productos.
  for (const sql of sentencias.slice(1)) {
    // Exige la unión obligatoria con categoría activa.
    assert.match(sql, /INNER JOIN `categorias` AS `categoria` ON `Producto`\.`id_categoria` = `categoria`\.`id_categoria` AND `categoria`\.`activo` = true/);
    // Exige la unión izquierda con inventario.
    assert.match(sql, /LEFT OUTER JOIN `inventarios` AS `inventario` ON `Producto`\.`id_producto` = `inventario`\.`id_producto`/);
    // Exige producto activo.
    assert.match(sql, /`Producto`\.`activo` = true/);
    // No se pide el umbral interno de existencias.
    assert.equal(sql.includes('stock_minimo'), false);
  }
  // El identificador, limitado a cifras por la validación, aparece como literal y no como parámetro enlazado.
  assert.match(sentencias[2], /`Producto`\.`id_producto` = '7'/);
});

// Comprueba la conversión de columnas planas a estructura anidada.
test('catálogo real: raw con nest produce el producto con categoría y disponibilidad', async () => {
  // Monta una fila ficticia con las columnas unidas y sin inventario.
  const { repositorio } = montar([{ id_producto: '1', nombre: 'Muestra', descripcion: null, marca: null, presentacion: null, precio: '3.00', imagen_url: null, 'categoria.id_categoria': '2', 'categoria.nombre': 'Grupo', 'inventario.stock_actual': null }]);
  // Espera el listado y toma su único elemento.
  const [encontrado] = await repositorio.listarProductosActivos();
  // La categoría queda anidada.
  assert.deepStrictEqual(encontrado.categoria, { id_categoria: '2', nombre: 'Grupo' });
  // La falta de inventario produce no disponible.
  assert.equal(encontrado.disponible, false);
});

// Comprueba la separación entre SQL y valor en la frontera con el controlador.
test('catálogo real: el nombre llega a execute como parámetro y nunca dentro del SQL', async () => {
  // Reúne textos que atacan comillas, barras, comentarios, comodines y marcadores de parámetros.
  const hostiles = [
    // Comilla que cerraría un literal si no se admiten escapes con barra.
    "MARCA' OR 1=1 -- ",
    // Barra antes de una comilla.
    "MARCA\\' OR '1'='1",
    // Comodines de LIKE.
    'MARCA%_',
    // Texto con forma de marcadores de Sequelize y de MySQL.
    'MARCA $nombre $1 $$ ? :nombre'
  ];
  // Guardará el SQL del primer caso para comparar con los demás.
  let sqlConstante;
  // Prueba cada texto de forma independiente.
  for (const nombre of hostiles) {
    // Monta registros nuevos.
    const { repositorio, sentencias, preparadas } = montar();
    // Espera la búsqueda combinada con categoría.
    await repositorio.filtrarProductosActivos({ nombre, idCategoria: '2' });
    // No se usó la vía de texto completo.
    assert.equal(sentencias.length, 0);
    // Hubo una sola sentencia preparada.
    assert.equal(preparadas.length, 1);
    // Extrae el SQL y los parámetros recibidos por el controlador.
    const [{ sql, parametros }] = preparadas;
    // El valor llega intacto y como único parámetro.
    assert.deepStrictEqual(parametros, [nombre]);
    // La condición contiene un marcador en el lugar del texto.
    assert.ok(sql.includes('LOCATE(?, `Producto`.`nombre`) > 0'), sql);
    // El SQL no contiene ningún fragmento del texto buscado.
    assert.equal(sql.includes('MARCA'), false);
    // Se mantiene el producto activo.
    assert.ok(sql.includes('`Producto`.`activo` = true'), sql);
    // Se mantiene la categoría activa.
    assert.ok(sql.includes('`categoria`.`activo` = true'), sql);
    // Se mantiene la categoría pedida.
    assert.ok(sql.includes("`Producto`.`id_categoria` = '2'"), sql);
    // Conserva el primer SQL como referencia.
    sqlConstante ??= sql;
    // El texto de la sentencia es idéntico sea cual sea el valor.
    assert.equal(sql, sqlConstante);
  }
});
