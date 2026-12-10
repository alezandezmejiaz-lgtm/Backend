// TSK-046. Pruebas del repositorio de catálogo con modelos simulados y muestras ficticias.
// No usan base de datos: no demuestran cómo interpreta MySQL ninguna consulta.

// Importa las aserciones estrictas, que comparan sin conversiones implícitas de tipo.
import assert from 'node:assert/strict';
// Importa la función con la que Node registra cada caso de prueba.
import test from 'node:test';
// Importa inspect para revisar también las propiedades ocultas de un error.
import { inspect } from 'node:util';

// Importa la fábrica que se prueba y la clase de error que debe emitir.
import { crearCatalogoRepository, ErrorCatalogoRepository } from '../src/repositories/catalogoRepository.js';

// Símbolo ficticio que ocupa el lugar de Op.and como clave de where.
const Y_DOBLE = Symbol('and');

// Sustituto de Sequelize.literal; el parámetro sql es el texto de la condición constante.
function literalDoble(sql) {
  // Devuelve un objeto reconocible que conserva el texto para poder compararlo.
  return { literal: sql };
}

// Construye una fila de producto como la entregan raw y nest; cambios reemplaza columnas concretas.
function producto(cambios = {}) {
  // Crea un objeto nuevo en cada llamada para que ningún caso comparta estado.
  return {
    // Identificador del producto como texto, igual que un BIGINT con bigNumberStrings.
    id_producto: '1',
    // Nombre obligatorio ficticio.
    nombre: 'Producto de muestra',
    // Columna opcional sin valor.
    descripcion: null,
    // Columna opcional sin valor.
    marca: null,
    // Presentación ficticia.
    presentacion: '750 ml',
    // Precio como texto decimal exacto.
    precio: '10.50',
    // Fotografía ausente.
    imagen_url: null,
    // Categoría unida bajo su alias.
    categoria: { id_categoria: '2', nombre: 'Categoria de muestra' },
    // Inventario unido con existencias positivas.
    inventario: { stock_actual: 5 },
    // Aplica al final las variaciones del escenario.
    ...cambios
  };
}

// Construye una fila de categoría; cambios reemplaza columnas concretas.
function categoria(cambios = {}) {
  // Devuelve las cuatro columnas públicas con las variaciones pedidas.
  return { id_categoria: '2', nombre: 'Categoria de muestra', descripcion: null, imagen_url: null, ...cambios };
}

// Monta el repositorio con dobles; cada parámetro define un aspecto del escenario.
function montar({
  // Filas que devolverá el listado o filtrado de productos.
  productos = [producto()],
  // Filas que devolverá el listado de categorías.
  categorias = [categoria()],
  // Fila que devolverá la consulta de detalle.
  detalle = producto(),
  // Error que lanzarán las lecturas; null significa que responden.
  error = null,
  // Decisión comercial simulada; por defecto permite la venta.
  politica = () => true,
  // Máximo de filas admitido por lectura.
  limiteFilas = 10,
  // Función que crea literales para la búsqueda.
  crearLiteral = literalDoble,
  // Símbolo del operador AND para la búsqueda.
  operadorY = Y_DOBLE
} = {}) { // Sin argumentos se monta el escenario normal.
  // Acumula las opciones consultadas, las llamadas a la política y los intentos de escritura.
  const registro = { consultas: [], politica: [], escrituras: [] };

  // Fabrica una lectura simulada; respuesta es lo que resolverá.
  function lectura(respuesta) {
    // Devuelve una función asíncrona que recibe las opciones de Sequelize.
    return async (opciones) => {
      // Guarda las opciones para examinarlas.
      registro.consultas.push(opciones);
      // Comprueba si el escenario pide un fallo del controlador.
      if (error !== null) {
        // Rechaza la lectura con ese error.
        throw error;
      }
      // Resuelve con la muestra configurada.
      return respuesta;
    };
  }

  // Añade trampas de escritura al modelo recibido.
  function conTrampas(modelo) {
    // Recorre los nombres de operaciones que un repositorio de lectura no debe invocar.
    for (const operacion of ['create', 'update', 'upsert', 'destroy', 'save', 'increment', 'decrement', 'sync', 'bulkCreate']) {
      // Instala una función que sustituye a esa operación.
      modelo[operacion] = () => {
        // Deja constancia del uso indebido.
        registro.escrituras.push(operacion);
      };
    }
    // Devuelve el mismo modelo ya instrumentado.
    return modelo;
  }

  // Compone el repositorio real con las dependencias simuladas.
  const repositorio = crearCatalogoRepository({
    // Categorías con su única lectura.
    categoriaModel: conTrampas({ findAll: lectura(categorias) }),
    // Productos con listado y detalle.
    productoModel: conTrampas({ findAll: lectura(productos), findOne: lectura(detalle) }),
    // Inventario, usado solo como referencia de la unión.
    inventarioModel: conTrampas({}),
    // Tope del escenario.
    limiteFilas,
    // Creador de literales del escenario.
    crearLiteral,
    // Operador AND del escenario.
    operadorY,
    // Política observada; datos es lo que el repositorio le entrega.
    politicaDisponibilidad: (datos) => {
      // Conserva los datos para comprobar la minimización.
      registro.politica.push(datos);
      // Devuelve la decisión del escenario.
      return politica(datos);
    }
  });
  // Entrega el repositorio y lo observado.
  return { repositorio, registro };
}

// Devuelve las dependencias mínimas de composición, sin tope, política ni búsqueda.
function modelosMinimos() {
  // Las lecturas fallan si se invocan, porque estos casos no deben consultar.
  const noConsultar = async () => assert.fail('no debe consultar');
  // Entrega los tres modelos con la forma exigida.
  return { categoriaModel: { findAll: noConsultar }, productoModel: { findAll: noConsultar, findOne: noConsultar }, inventarioModel: {} };
}

// Comprueba que la composición incompleta se rechace.
test('Catálogo: exige modelos, tope y política explícitos', () => {
  // Sin argumentos faltan los modelos.
  assert.throws(() => crearCatalogoRepository(), { message: 'Modelos de catálogo incompletos.' });
  // Recorre topes ausentes, no enteros, no positivos o sin margen para la fila adicional.
  for (const limiteFilas of [undefined, 0, -1, 1.5, '10', Number.MAX_SAFE_INTEGER]) {
    // Cada tope inválido se rechaza en lugar de sustituirse por uno por defecto.
    assert.throws(() => crearCatalogoRepository({ ...modelosMinimos(), limiteFilas, politicaDisponibilidad: () => true }), { message: 'Límite de filas no definido.' });
  }
  // Con tope válido pero sin política también se rechaza.
  assert.throws(() => crearCatalogoRepository({ ...modelosMinimos(), limiteFilas: 10 }), { message: 'Política de disponibilidad no definida.' });
});

// Comprueba las opciones de visibilidad de las tres lecturas básicas.
test('Catálogo: filtra activos, no pide stock mínimo ni escribe', async () => {
  // Monta el escenario normal.
  const { repositorio, registro } = montar();
  // Espera la lectura de categorías activas, que genera la primera consulta.
  await repositorio.listarCategoriasActivas();
  // Espera el listado de productos visibles, que genera la segunda.
  await repositorio.listarProductosActivos();
  // Espera el detalle del producto 1, que genera la tercera.
  await repositorio.buscarProductoActivoPorId('1');
  // Separa las opciones en el orden de las llamadas.
  const [categorias, lista, detalle] = registro.consultas;
  // Las categorías se limitan a las activas.
  assert.deepEqual(categorias.where, { activo: true });
  // El listado pide una fila más que el tope de diez.
  assert.equal(lista.limit, 11);
  // El listado se limita a productos activos.
  assert.deepEqual(lista.where, { activo: true });
  // El detalle combina identificador y estado activo.
  assert.deepEqual(detalle.where, { id_producto: '1', activo: true });
  // La unión con categoría es obligatoria y exige que esté activa.
  assert.deepEqual([detalle.include[0].where, detalle.include[0].required], [{ activo: true }, true]);
  // La unión con inventario es opcional y solo pide las existencias.
  assert.deepEqual([detalle.include[1].attributes, detalle.include[1].required], [['stock_actual'], false]);
  // Ninguna operación de escritura fue invocada.
  assert.deepEqual(registro.escrituras, []);
});

// Comprueba la forma devuelta y las ausencias.
test('Catálogo: devuelve datos mínimos, vacíos y null sin exponer existencias', async () => {
  // Monta una fila que trae además la columna interna activo.
  const { repositorio } = montar({ productos: [producto({ activo: 1 })] });
  // Obtiene el listado convertido.
  const productos = await repositorio.listarProductosActivos();
  // La salida no incluye activo ni existencias, solo el indicador disponible.
  assert.deepStrictEqual(productos, [{ id_producto: '1', nombre: 'Producto de muestra', descripcion: null, marca: null, presentacion: '750 ml', precio: '10.50', imagen_url: null, categoria: { id_categoria: '2', nombre: 'Categoria de muestra' }, disponible: true }]);
  // Las categorías conservan sus cuatro datos públicos.
  assert.deepStrictEqual(await repositorio.listarCategoriasActivas(), [categoria()]);
  // Monta un escenario sin coincidencias.
  const vacio = montar({ productos: [], categorias: [], detalle: null });
  // El listado de productos resuelve una lista vacía.
  assert.deepEqual(await vacio.repositorio.listarProductosActivos(), []);
  // El listado de categorías resuelve una lista vacía.
  assert.deepEqual(await vacio.repositorio.listarCategoriasActivas(), []);
  // Un producto oculto o inexistente se representa con null.
  assert.equal(await vacio.repositorio.buscarProductoActivoPorId('99'), null);
});

// Comprueba que la falta de existencias cierre la disponibilidad.
test('Catálogo: sin inventario o agotado no está disponible y la política solo puede restringir', async () => {
  // Recorre inventario ausente, unión vacía y producto agotado.
  for (const inventario of [undefined, null, { stock_actual: null }, { stock_actual: 0 }]) {
    // Monta el detalle con ese inventario y una política permisiva.
    const { repositorio, registro } = montar({ detalle: producto({ inventario }) });
    // Espera el detalle y comprueba que no esté disponible.
    assert.equal((await repositorio.buscarProductoActivoPorId('1')).disponible, false);
    // La política no se consulta cuando no hay existencias.
    assert.equal(registro.politica.length, 0);
  }
  // Monta un producto con existencias y una política que prohíbe venderlo.
  const { repositorio, registro } = montar({ politica: () => false });
  // La decisión restrictiva se respeta.
  assert.equal((await repositorio.buscarProductoActivoPorId('1')).disponible, false);
  // La política recibe únicamente identificador y existencias.
  assert.deepStrictEqual(registro.politica[0], { id_producto: '1', stock_actual: 5 });
});

// Comprueba los errores de la política y del inventario.
test('Catálogo: política defectuosa o existencias inválidas producen error', async () => {
  // Define una política que siempre falla con un detalle que no debe salir.
  function politicaQueLanza() {
    // Lanza el fallo ficticio.
    throw new Error('detalle-interno');
  }
  // Asocia cada escenario con el código que debe producir.
  const casos = [
    // La política lanza una excepción.
    [{ politica: politicaQueLanza }, 'politica_fallida'],
    // La política devuelve texto en lugar de un booleano.
    [{ politica: () => 'si' }, 'politica_invalida'],
    // Las existencias son negativas, contra el CHECK aprobado.
    [{ detalle: producto({ inventario: { stock_actual: -1 } }) }, 'inventario_inconsistente'],
    // Las existencias llegan como texto.
    [{ detalle: producto({ inventario: { stock_actual: '5' } }) }, 'inventario_inconsistente']
  ];
  // Recorre cada pareja de escenario y código.
  for (const [escenario, codigo] of casos) {
    // Espera que el detalle se rechace con ese código.
    await assert.rejects(montar(escenario).repositorio.buscarProductoActivoPorId('1'), { codigo });
  }
});

// Comprueba que una política asíncrona se deniegue sin dejar rechazos nativos sin tratar.
test('Catálogo: maneja y deniega una promesa nativa rechazada por la política', async () => {
  // Acumula los rechazos que Node considere sin tratar durante esta prueba.
  const sinTratar = [];
  // Anota cada motivo que llegue al evento del proceso.
  const observar = (motivo) => {
    // Guarda el motivo para contarlo al final.
    sinTratar.push(motivo);
  };
  // Activa el observador antes de crear las promesas.
  process.on('unhandledRejection', observar);
  // Garantiza que el observador se retire aunque falle una aserción.
  try {
    // La política devuelve una promesa ya rechazada en lugar de un booleano.
    const { repositorio } = montar({ politica: () => Promise.reject(new Error('detalle-interno')) });
    // El detalle se deniega como política inválida.
    await assert.rejects(repositorio.buscarProductoActivoPorId('1'), { codigo: 'politica_invalida' });
    // El listado sigue la misma frontera.
    await assert.rejects(repositorio.listarProductosActivos(), { codigo: 'politica_invalida' });
    // Espera una vuelta del bucle de eventos para que Node detecte rechazos pendientes.
    await new Promise((resolver) => setImmediate(resolver));
    // El bloque siguiente limpia el observador tanto si la prueba pasa como si falla.
  } finally {
    // Retira el observador para no afectar a otras pruebas.
    process.off('unhandledRejection', observar);
  }
  // Ningún rechazo quedó sin tratar.
  assert.equal(sinTratar.length, 0);
});

// Comprueba que los objetos que imitan promesas se denieguen sin ejecutar su código.
test('Catálogo: deniega thenables y Proxy de la política sin ejecutarlos', async () => {
  // Cuenta cualquier ejecución de código perteneciente al valor devuelto.
  let ejecuciones = 0;
  // Registra una ejecución indebida.
  const registrar = () => {
    // Incrementa el contador.
    ejecuciones += 1;
  };
  // Objeto con un método then propio.
  const conMetodo = { then: registrar };
  // Objeto cuyo then es un accesor.
  const conAccesor = {
    // Registraría la simple lectura de la propiedad.
    get then() {
      // Anota la lectura.
      registrar();
      // No entrega ninguna función.
      return undefined;
    }
  };
  // Proxy que registraría una lectura o una consulta de prototipo.
  const proxy = new Proxy({}, {
    // Intercepta cualquier lectura de propiedad.
    get: registrar,
    // Intercepta la consulta del prototipo.
    getPrototypeOf: () => {
      // Anota la consulta.
      registrar();
      // Devuelve un prototipo válido para el motor.
      return null;
    }
  });
  // Prueba cada valor por separado.
  for (const decision of [conMetodo, conAccesor, proxy]) {
    // Monta una política que devuelve el valor del caso.
    const { repositorio } = montar({ politica: () => decision });
    // El valor no booleano se deniega.
    await assert.rejects(repositorio.buscarProductoActivoPorId('1'), { codigo: 'politica_invalida' });
  }
  // No se ejecutó código de ninguno de los valores.
  assert.equal(ejecuciones, 0);
});

// Comprueba la validación del identificador de entrada.
test('Catálogo: rechaza identificadores inválidos sin consultar', async () => {
  // Monta un repositorio que registra consultas.
  const { repositorio, registro } = montar();
  // Recorre tipos ajenos, formatos hostiles y el primer valor fuera de BIGINT.
  for (const entrada of [undefined, null, 1, '', '0', '-1', '01', '1 OR 1=1', ['1'], { id: '1' }, '9223372036854775808']) {
    // Espera el rechazo por entrada inválida.
    await assert.rejects(repositorio.buscarProductoActivoPorId(entrada), { codigo: 'entrada_invalida' });
  }
  // Ninguna entrada llegó a consultarse.
  assert.equal(registro.consultas.length, 0);
});

// Reúne terminadores que podrían colarse tras un valor si el ancla final los tolerara.
const TERMINADORES = [
  // Salto de línea (LF).
  '\n',
  // Retorno de carro (CR).
  '\r',
  // Secuencia de Windows (CRLF).
  '\r\n',
  // Separador de línea Unicode U+2028.
  String.fromCharCode(0x2028),
  // Separador de párrafo Unicode U+2029.
  String.fromCharCode(0x2029)
];

// Comprueba identificadores en la entrada y en las filas leídas.
test('Catálogo: rechaza identificadores con terminadores de línea', async () => {
  // Prueba cada terminador por separado.
  for (const fin of TERMINADORES) {
    // Monta un repositorio nuevo para contar solo sus consultas.
    const { repositorio, registro } = montar();
    // El identificador de entrada se rechaza.
    await assert.rejects(repositorio.buscarProductoActivoPorId(`1${fin}`), { codigo: 'entrada_invalida' });
    // El rechazo sucede antes de consultar.
    assert.equal(registro.consultas.length, 0);
    // Un id_producto contaminado en una fila se rechaza.
    await assert.rejects(montar({ productos: [producto({ id_producto: `1${fin}` })] }).repositorio.listarProductosActivos(), { codigo: 'identificador_no_textual' });
    // Un id_categoria contaminado en la unión se rechaza.
    await assert.rejects(montar({ productos: [producto({ categoria: { id_categoria: `2${fin}`, nombre: 'Muestra' } })] }).repositorio.listarProductosActivos(), { codigo: 'identificador_no_textual' });
    // Un id_categoria contaminado en el listado de categorías se rechaza.
    await assert.rejects(montar({ categorias: [categoria({ id_categoria: `2${fin}` })] }).repositorio.listarCategoriasActivas(), { codigo: 'identificador_no_textual' });
  }
});

// Comprueba la validación del precio leído.
test('Catálogo: rechaza precios con terminadores de línea', async () => {
  // Prueba cada terminador por separado.
  for (const fin of TERMINADORES) {
    // Cubre un precio con decimales y otro sin ellos, porque el grupo decimal es opcional.
    for (const precio of [`10.50${fin}`, `10${fin}`]) {
      // Espera que el precio contaminado se trate como dato inválido.
      await assert.rejects(montar({ productos: [producto({ precio })] }).repositorio.listarProductosActivos(), { codigo: 'datos_incompletos' });
    }
  }
});

// Comprueba que las filas defectuosas no se entreguen.
test('Catálogo: filas incompletas o ilegibles fallan cerradas', async () => {
  // Asocia cada fila defectuosa con su código.
  const casos = [
    // Identificador numérico, que podría haber perdido precisión.
    [producto({ id_producto: 1 }), 'identificador_no_textual'],
    // Unión sin categoría.
    [producto({ categoria: undefined }), 'identificador_no_textual'],
    // Precio en coma flotante.
    [producto({ precio: 10.5 }), 'datos_incompletos'],
    // Precio negativo.
    [producto({ precio: '-1.00' }), 'datos_incompletos'],
    // Nombre obligatorio vacío.
    [producto({ nombre: '' }), 'datos_incompletos'],
    // Marca con un tipo que no es texto ni null.
    [producto({ marca: 7 }), 'datos_incompletos'],
    // Elemento indefinido que no puede desestructurarse.
    [undefined, 'fila_ilegible']
  ];
  // Recorre cada pareja de fila y código.
  for (const [fila, codigo] of casos) {
    // Espera que el listado completo se rechace.
    await assert.rejects(montar({ productos: [fila] }).repositorio.listarProductosActivos(), { codigo });
  }
  // Una categoría sin nombre obligatorio también se rechaza.
  await assert.rejects(montar({ categorias: [categoria({ nombre: null })] }).repositorio.listarCategoriasActivas(), { codigo: 'datos_incompletos' });
});

// Comprueba el tope y el saneamiento de errores.
test('Catálogo: no trunca en silencio ni propaga errores originales', async () => {
  // Monta dos filas con un tope de una.
  const excedido = montar({ productos: [producto(), producto({ id_producto: '3' })], limiteFilas: 1 });
  // El exceso se informa en lugar de recortar.
  await assert.rejects(excedido.repositorio.listarProductosActivos(), { codigo: 'limite_excedido' });
  // Una respuesta null donde se espera una lista se rechaza.
  await assert.rejects(montar({ productos: null }).repositorio.listarProductosActivos(), { codigo: 'respuesta_inesperada' });
  // Monta un controlador que falla con un marcador interno.
  const caido = montar({ error: new Error('MARCADOR-SQL') });
  // Captura el rechazo; si la lectura tuviera éxito, la prueba falla.
  const entregado = await caido.repositorio.listarProductosActivos().then(() => assert.fail('debió fallar'), (fallo) => fallo);
  // El error entregado es de la clase propia.
  assert.ok(entregado instanceof ErrorCatalogoRepository);
  // Su código identifica el fallo de lectura.
  assert.equal(entregado.codigo, 'consulta_fallida');
  // No adjunta causa ni incluye el marcador en la traza.
  assert.equal(entregado.cause === undefined && !entregado.stack.includes('MARCADOR'), true);
});

// Comprueba que el texto viaje enlazado y no dentro de la condición.
test('Filtrado: enlaza el nombre y conserva categoría y activos', async () => {
  // Monta el repositorio con búsqueda habilitada.
  const { repositorio, registro } = montar();
  // Texto ficticio con comilla, barra, comodines y marcador de parámetro.
  const hostil = "x' OR 1=1 -- \\ %_ $nombre";
  // Espera la búsqueda combinada con la categoría 2.
  await repositorio.filtrarProductosActivos({ nombre: hostil, idCategoria: '2' });
  // Toma las opciones de la única consulta.
  const [consulta] = registro.consultas;
  // El valor enlazado es exactamente el recibido, sin escapes añadidos.
  assert.deepStrictEqual(consulta.bind, { nombre: hostil });
  // La condición es el texto constante y no contiene la entrada.
  assert.deepStrictEqual(consulta.where[Y_DOBLE], [{ literal: 'LOCATE($nombre, `Producto`.`nombre`) > 0' }]);
  // El nombre no se coloca además como filtro interpolable de columna.
  assert.equal(Object.hasOwn(consulta.where, 'nombre'), false);
  // Se mantiene el producto activo.
  assert.equal(consulta.where.activo, true);
  // Se mantiene la categoría solicitada.
  assert.equal(consulta.where.id_categoria, '2');
  // Se mantiene la exigencia de categoría activa.
  assert.deepEqual(consulta.include[0].where, { activo: true });
  // Se mantiene la fila adicional sobre el tope.
  assert.equal(consulta.limit, 11);
  // No hubo escrituras.
  assert.deepEqual(registro.escrituras, []);
});

// Comprueba el filtro de disponibilidad en ambos sentidos.
test('Filtrado: separa disponibles y no disponibles sin modificar existencias', async () => {
  // Prepara un producto con existencias y otro agotado.
  const productos = [producto(), producto({ id_producto: '3', inventario: { stock_actual: 0 } })];
  // Monta el repositorio con ambos.
  const { repositorio, registro } = montar({ productos });
  // Espera los disponibles.
  const disponibles = await repositorio.filtrarProductosActivos({ disponible: true });
  // Solo aparece el producto 1.
  assert.deepEqual(disponibles.map((item) => item.id_producto), ['1']);
  // Espera los no disponibles.
  const agotados = await repositorio.filtrarProductosActivos({ disponible: false });
  // Solo aparece el producto 3.
  assert.deepEqual(agotados.map((item) => item.id_producto), ['3']);
  // Sin criterios se entregan los dos.
  assert.equal((await repositorio.filtrarProductosActivos({})).length, 2);
  // Una consulta sin nombre no envía parámetros enlazados.
  assert.equal(Object.hasOwn(registro.consultas[0], 'bind'), false);
  // Una búsqueda sin filas resuelve una lista vacía.
  assert.deepEqual(await montar({ productos: [] }).repositorio.filtrarProductosActivos({ nombre: 'x' }), []);
  // No hubo escrituras.
  assert.deepEqual(registro.escrituras, []);
});

// Comprueba que el tope se evalúe antes del filtro en memoria.
test('Filtrado: no oculta un exceso de filas tras filtrar por disponibilidad', async () => {
  // Monta dos filas, una sin inventario, con un tope de una.
  const { repositorio } = montar({ productos: [producto(), producto({ id_producto: '3', inventario: null })], limiteFilas: 1 });
  // El exceso se informa aunque solo una fila esté disponible.
  await assert.rejects(repositorio.filtrarProductosActivos({ disponible: true }), { codigo: 'limite_excedido' });
});

// Comprueba el rechazo de criterios fuera del contrato interno.
test('Filtrado: rechaza criterios inválidos sin consultar', async () => {
  // Monta un repositorio que registra consultas.
  const { repositorio, registro } = montar();
  // Define un criterio cuyo acceso falla.
  const defectuoso = {
    // El getter simula un objeto que ejecuta código al leerse.
    get nombre() {
      // Lanza un fallo que no debe propagarse.
      throw new Error('interno');
    }
  };
  // Reúne las entradas inválidas.
  const entradas = [
    // Valores que no son objetos literales.
    undefined, null, 'nombre', 1, [], new Map(),
    // Claves ajenas, incluido un intento de pedir inactivos.
    { activo: false }, { Nombre: 'x' }, { [Symbol('x')]: 1 },
    // Nombre ausente, vacío, en blanco o de otro tipo.
    { nombre: undefined }, { nombre: '' }, { nombre: '   ' }, { nombre: ['x'] },
    // Nombre demasiado largo, con carácter nulo o con salto de línea.
    { nombre: 'a'.repeat(151) }, { nombre: `a${String.fromCharCode(0)}` }, { nombre: 'a\n' },
    // Separadores Unicode U+2028 y U+2029 y una mitad suelta de par sustituto.
    ...[0x2028, 0x2029, 0xd800].map((codigo) => ({ nombre: `a${String.fromCharCode(codigo)}` })),
    // Identificadores de categoría inválidos.
    { idCategoria: 2 }, { idCategoria: '0' }, { idCategoria: ['2'] },
    // Disponibilidad que no es booleana.
    { disponible: 'true' }, { disponible: 1 },
    // El objeto con getter defectuoso.
    defectuoso
  ];
  // Recorre cada entrada.
  for (const entrada of entradas) {
    // Espera siempre el mismo código fijo.
    await assert.rejects(repositorio.filtrarProductosActivos(entrada), { codigo: 'entrada_invalida' });
  }
  // Ninguna entrada inválida llegó a consultarse.
  assert.equal(registro.consultas.length, 0);
  // Espera una búsqueda de 150 caracteres Unicode que ocupan 300 unidades UTF-16.
  await repositorio.filtrarProductosActivos({ nombre: String.fromCodePoint(0x1f377).repeat(150) });
  // El límite exacto se admitió y produjo una consulta.
  assert.equal(registro.consultas.length, 1);
});

// Comprueba que un texto desmesurado se rechace sin expandirlo en memoria.
test('Filtrado: corta por unidades UTF-16 antes de expandir un nombre enorme', async () => {
  // Monta un repositorio que registra consultas.
  const { repositorio, registro } = montar();
  // Conserva el iterador original de cadenas, que usa el operador de propagación.
  const iteradorOriginal = String.prototype[Symbol.iterator];
  // Acumula la longitud de cada cadena que se llegue a iterar durante la llamada.
  const iteradas = [];
  // Reúne un texto justo por encima de 300 unidades y otro de diez millones.
  const enormes = ['a'.repeat(301), 'a'.repeat(10_000_000)];
  // Garantiza la restauración del iterador aunque falle una aserción.
  try {
    // Instala temporalmente un iterador observador; function conserva this como la cadena recorrida.
    String.prototype[Symbol.iterator] = function observar() {
      // Anota el tamaño de la cadena que se pretende expandir.
      iteradas.push(this.length);
      // Delega en el comportamiento original.
      return iteradorOriginal.call(this);
    };
    // Prueba cada texto excesivo.
    for (const nombre of enormes) {
      // Espera el rechazo por entrada inválida.
      await assert.rejects(repositorio.filtrarProductosActivos({ nombre }), { codigo: 'entrada_invalida' });
    }
  } finally { // Se ejecuta tanto si la prueba pasa como si falla.
    // Devuelve a String su iterador original.
    String.prototype[Symbol.iterator] = iteradorOriginal;
  }
  // Ninguna de las cadenas excesivas fue iterada.
  assert.equal(iteradas.some((longitud) => longitud > 300), false);
  // No se emitió ninguna consulta.
  assert.equal(registro.consultas.length, 0);
  // Un texto de 151 puntos de código y 300 unidades supera el límite exacto aunque pase el corte temprano.
  const mixto = String.fromCodePoint(0x1f377).repeat(149) + 'ab';
  // Espera su rechazo.
  await assert.rejects(repositorio.filtrarProductosActivos({ nombre: mixto }), { codigo: 'entrada_invalida' });
  // Tampoco ese texto llegó a consultarse.
  assert.equal(registro.consultas.length, 0);
});

// Comprueba que un fallo del creador de literales salga saneado.
test('Filtrado: un fallo de crearLiteral no filtra su excepción ni consulta', async () => {
  // Define un marcador ficticio que representa un detalle que no debe salir.
  const marcador = 'MARCADOR-SECRETO-FICTICIO';

  // Simula un creador de literales defectuoso.
  function literalQueLanza() {
    // Lanza un error con el marcador en el mensaje, en la causa y en una propiedad.
    throw Object.assign(new Error(marcador, { cause: new Error(marcador) }), { detalle: marcador });
  }

  // Monta el repositorio con ese creador.
  const { repositorio, registro } = montar({ crearLiteral: literalQueLanza });
  // Captura el rechazo; si la búsqueda tuviera éxito, la prueba falla.
  const entregado = await repositorio.filtrarProductosActivos({ nombre: 'x' }).then(() => assert.fail('debió fallar'), (fallo) => fallo);
  // El error es de la clase propia del repositorio.
  assert.ok(entregado instanceof ErrorCatalogoRepository);
  // Lleva el código fijo de búsqueda fallida.
  assert.equal(entregado.codigo, 'busqueda_fallida');
  // No conserva ninguna causa.
  assert.equal(entregado.cause, undefined);
  // El marcador no aparece ni inspeccionando propiedades ocultas.
  assert.equal(inspect(entregado, { showHidden: true, depth: 5 }).includes(marcador), false);
  // No se emitió ninguna consulta.
  assert.equal(registro.consultas.length, 0);
});

// Comprueba que la búsqueda quede cerrada sin sus dependencias.
test('Filtrado: sin enlace configurado falla cerrado y rechaza configuraciones parciales', async () => {
  // Recorre configuraciones incompletas o de tipos incorrectos.
  for (const dependencias of [{ crearLiteral: literalDoble }, { operadorY: Y_DOBLE }, { crearLiteral: 'literal', operadorY: Y_DOBLE }, { crearLiteral: literalDoble, operadorY: 'and' }]) {
    // Cada una se rechaza durante la composición.
    assert.throws(() => crearCatalogoRepository({ ...modelosMinimos(), limiteFilas: 1, politicaDisponibilidad: () => true, ...dependencias }), { message: 'Dependencias de búsqueda no válidas.' });
  }
  // Compone sin ninguna dependencia de búsqueda; sus lecturas fallarían si se invocaran.
  const repositorio = crearCatalogoRepository({ ...modelosMinimos(), limiteFilas: 1, politicaDisponibilidad: () => true });
  // La búsqueda por nombre se rechaza antes de consultar.
  await assert.rejects(repositorio.filtrarProductosActivos({ nombre: 'x' }), { codigo: 'busqueda_no_configurada' });
});
