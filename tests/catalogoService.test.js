// TSK-046. Pruebas aisladas del servicio de catálogo con dependencias en memoria y datos ficticios; sin MySQL ni red.

// Importa las aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Importa la función que registra cada prueba.
import test from 'node:test';
// Importa inspect para revisar propiedades visibles y ocultas de un error.
import { inspect } from 'node:util';

// Importa el repositorio real y su error para probar la traducción y la integración entre capas.
import { crearCatalogoRepository, ErrorCatalogoRepository } from '../src/repositories/catalogoRepository.js';
// Importa el servicio bajo prueba y su clase de error.
import { crearCatalogoService, ErrorCatalogoService } from '../src/services/catalogoService.js';

// Crea un producto mínimo; id identifica el caso y precio es el texto decimal.
function producto(id, precio) {
  // Devuelve solo las propiedades que el servicio utiliza para ordenar y verificar.
  return { id_producto: id, precio };
}

// Monta el servicio; respuesta es la lista filtrada y fallo el valor que se lanzará.
function montar({ respuesta = [], fallo } = {}) { // Sin argumentos responde una lista vacía.
  // Registra cada llamada al repositorio simulado.
  const llamadas = [];

  // Genera una lectura simulada; nombre identifica la operación y valor su resultado.
  function lectura(nombre, valor) {
    // Devuelve una función asíncrona que recibe el argumento del servicio.
    return async (argumento) => {
      // Anota la operación y su argumento.
      llamadas.push([nombre, argumento]);
      // Comprueba si el escenario exige fallar.
      if (fallo !== undefined) throw fallo;
      // Resuelve con el valor configurado.
      return valor;
    };
  }

  // Compone el servicio con las tres lecturas.
  const servicio = crearCatalogoService({
    // Define el repositorio simulado.
    catalogoRepository: {
      // Lectura ficticia de categorías.
      listarCategoriasActivas: lectura('categorias', []),
      // Lectura ficticia de detalle sin coincidencia.
      buscarProductoActivoPorId: lectura('detalle', null),
      // Lectura ficticia filtrada.
      filtrarProductosActivos: lectura('filtrar', respuesta)
    }
  });
  // Entrega el servicio y las llamadas observadas.
  return { servicio, llamadas };
}

// Obtiene el error de una promesa que debe rechazarse.
async function capturar(promesa) {
  // Convierte el rechazo en valor y falla si la promesa tiene éxito.
  return promesa.then(() => assert.fail('debió fallar'), (error) => error);
}

// Comprueba la composición obligatoria.
test('Servicio: exige las tres lecturas del repositorio', () => {
  // Recorre dependencias ausentes o incompletas.
  for (const dependencias of [undefined, {}, { catalogoRepository: {} }, { catalogoRepository: { listarCategoriasActivas() {} } }]) {
    // Cada composición incompleta se rechaza.
    assert.throws(() => crearCatalogoService(dependencias), { message: 'Repositorio de catálogo incompleto.' });
  }
});

// Comprueba ambos sentidos con importes que el orden textual confundiría.
test('Servicio: ordena por precio de forma exacta, estable y sin alterar la lista original', async () => {
  // Incluye distintos anchos, un empate escrito de dos formas y el máximo DECIMAL(12,2).
  const respuesta = [producto('1', '10.00'), producto('2', '9.5'), producto('3', '9999999999.99'), producto('4', '9.50'), producto('5', '0'), producto('6', '9999999999.98')];
  // Monta el servicio con esa lista.
  const { servicio } = montar({ respuesta });
  // Espera el orden de menor a mayor.
  const ascendente = await servicio.consultarProductos({ orden: 'precio_ascendente' });
  // El empate entre 2 y 4 conserva su orden de llegada.
  assert.deepEqual(ascendente.map((item) => item.id_producto), ['5', '2', '4', '1', '6', '3']);
  // Espera el orden de mayor a menor.
  const descendente = await servicio.consultarProductos({ orden: 'precio_descendente' });
  // El empate también conserva el orden de llegada en sentido descendente.
  assert.deepEqual(descendente.map((item) => item.id_producto), ['3', '6', '1', '2', '4', '5']);
  // La lista entregada por el repositorio no fue reordenada.
  assert.deepEqual(respuesta.map((item) => item.id_producto), ['1', '2', '3', '4', '5', '6']);
});

// Comprueba la separación entre filtros y orden.
test('Servicio: envía solo filtros al repositorio y admite consulta vacía', async () => {
  // Monta un servicio sin resultados.
  const { servicio, llamadas } = montar();
  // Espera una consulta con todos los criterios y comprueba el resultado vacío.
  assert.deepEqual(await servicio.consultarProductos({ nombre: 'x', idCategoria: '2', disponible: true, orden: 'precio_ascendente' }), []);
  // Espera una consulta sin argumentos.
  await servicio.consultarProductos();
  // El orden no se envió y la segunda consulta no tiene filtros.
  assert.deepStrictEqual(llamadas, [['filtrar', { nombre: 'x', idCategoria: '2', disponible: true }], ['filtrar', {}]]);
});

// Comprueba que las entradas del servicio se validen antes de leer.
test('Servicio: rechaza claves y órdenes no admitidos sin consultar', async () => {
  // Monta el servicio observado.
  const { servicio, llamadas } = montar();
  // Define una consulta que lanza al leer su orden.
  const defectuosa = {
    // Getter que simula un acceso defectuoso.
    get orden() {
      // Lanza un detalle ficticio.
      throw new Error('interno');
    }
  };
  // Reúne tipos ajenos, claves desconocidas y órdenes no definidos.
  const entradas = [null, [], 'x', 1, new Map(), { limite: 5 }, { pagina: 1 }, { activo: false }, { orden: 'precio' }, { orden: undefined }, { orden: '__proto__' }, { orden: ['precio_ascendente'] }, defectuosa];
  // Prueba cada entrada.
  for (const entrada of entradas) {
    // Espera el mismo código de entrada inválida.
    await assert.rejects(servicio.consultarProductos(entrada), { codigo: 'entrada_invalida' });
  }
  // El repositorio no fue llamado.
  assert.equal(llamadas.length, 0);
});

// Comprueba la traducción y el saneamiento de fallos.
test('Servicio: traduce códigos conocidos y oculta fallos internos', async () => {
  // Marcador ficticio que no debe salir.
  const marcador = 'MARCADOR-INTERNO-FICTICIO';
  // Asocia fallos de dependencia con el código público esperado.
  const casos = [
    // Entrada rechazada por el repositorio.
    [new ErrorCatalogoRepository('entrada_invalida'), 'entrada_invalida'],
    // Resultado mayor que el tope.
    [new ErrorCatalogoRepository('limite_excedido'), 'limite_excedido'],
    // Búsqueda sin configurar.
    [new ErrorCatalogoRepository('busqueda_no_configurada'), 'busqueda_no_disponible'],
    // Fallo interno de lectura.
    [new ErrorCatalogoRepository('consulta_fallida'), 'catalogo_no_disponible'],
    // Error ajeno que imita un código conocido y contiene el marcador.
    [Object.assign(new Error(marcador), { codigo: 'entrada_invalida' }), 'catalogo_no_disponible']
  ];
  // Recorre cada fallo.
  for (const [fallo, codigo] of casos) {
    // Monta el servicio que lanzará ese valor.
    const { servicio } = montar({ fallo });
    // Recorre las tres operaciones públicas.
    for (const operacion of [() => servicio.listarCategorias(), () => servicio.obtenerProducto('1'), () => servicio.consultarProductos()]) {
      // Captura el error entregado.
      const error = await capturar(operacion());
      // Es un error propio del servicio.
      assert.ok(error instanceof ErrorCatalogoService);
      // Tiene el código esperado.
      assert.equal(error.codigo, codigo);
      // No conserva causa.
      assert.equal(error.cause, undefined);
      // No contiene el marcador, ni siquiera en propiedades ocultas.
      assert.equal(inspect(error, { showHidden: true, depth: 5 }).includes(marcador), false);
    }
  }
});

// Comprueba respuestas defectuosas de la dependencia.
test('Servicio: no entrega órdenes sobre respuestas o precios inválidos', async () => {
  // Recorre respuestas que no son lista o no permiten ordenar de forma exacta.
  for (const respuesta of [null, {}, [null], [producto('1', 10)], [producto('1', '1e3')], [producto('1', '-1')], [producto('1', '1.001')]]) {
    // Monta el servicio con la respuesta defectuosa.
    const { servicio } = montar({ respuesta });
    // Espera la indisponibilidad genérica.
    await assert.rejects(servicio.consultarProductos({ orden: 'precio_ascendente' }), { codigo: 'catalogo_no_disponible' });
  }
});

// Comprueba el caso combinado completo con servicio y repositorio reales sobre modelos dobles.
// El doble imita los filtros en memoria con coincidencia exacta de mayúsculas y acentos; no reproduce MySQL ni su colación.
test('Servicio con repositorio: combina nombre, categoría, disponibilidad y orden por precio registrado', async () => {
  // Construye un registro sintético; datos indica en cada caso las diferencias respecto del producto base.
  function registroProducto(datos) {
    // Devuelve un producto activo de la categoría 2, con existencias, y aplica las diferencias.
    return { id_categoria: '2', nombre: 'Muestra roja', precio: '10.00', activo: true, categoriaActiva: true, stock: 5, ...datos };
  }
  // Define datos donde cada exclusión se debe a un criterio distinto; los excluidos tienen precios que alterarían el orden.
  const tabla = [
    // Coincide con todo y es el más caro de los esperados.
    registroProducto({ id_producto: '1', precio: '100.00' }),
    // Coincide con todo y es el más barato; su texto precedería mal en un orden alfabético.
    registroProducto({ id_producto: '2', precio: '9.00' }),
    // Coincide con todo y tiene un precio intermedio.
    registroProducto({ id_producto: '3', precio: '20.50' }),
    // Se excluye porque el nombre no contiene el texto buscado.
    registroProducto({ id_producto: '4', nombre: 'Otro artículo', precio: '1.00' }),
    // Se excluye porque pertenece a otra categoría.
    registroProducto({ id_producto: '5', id_categoria: '3', precio: '2.00' }),
    // Se excluye porque el producto está inactivo.
    registroProducto({ id_producto: '6', activo: false, precio: '3.00' }),
    // Se excluye porque la categoría del registro está inactiva.
    registroProducto({ id_producto: '7', categoriaActiva: false, precio: '4.00' }),
    // Se excluye de disponibles porque está agotado.
    registroProducto({ id_producto: '8', stock: 0, precio: '5.00' }),
    // Se excluye de disponibles por la política ficticia de este caso.
    registroProducto({ id_producto: '9', precio: '6.00' })
  ];
  // Acumula las opciones que el repositorio entrega al modelo.
  const consultas = [];
  // Símbolo ficticio que ocupa el lugar del operador AND.
  const operadorY = Symbol('and');

  // Simula findAll; opciones contiene los filtros, los parámetros enlazados y el límite.
  async function findAll(opciones) {
    // Conserva las opciones para verificarlas.
    consultas.push(opciones);
    // Selecciona los registros que satisfacen simultáneamente las condiciones recibidas.
    const coincidencias = tabla.filter((item) => (
      // Aplica el estado activo del producto.
      item.activo === opciones.where.activo
      // Aplica el estado exigido a la categoría unida.
      && item.categoriaActiva === opciones.include[0].where.activo
      // Aplica la categoría solicitada.
      && item.id_categoria === opciones.where.id_categoria
      // Aplica el texto enlazado como coincidencia parcial simplificada.
      && item.nombre.includes(opciones.bind.nombre)
    ));
    // Respeta el límite y entrega la forma anidada propia de raw y nest.
    return coincidencias.slice(0, opciones.limit).map((item) => ({
      // Copia el identificador.
      id_producto: item.id_producto,
      // Copia el nombre.
      nombre: item.nombre,
      // Completa las columnas opcionales sin datos.
      descripcion: null, marca: null, presentacion: null, imagen_url: null,
      // Copia el precio registrado sin calcular impuestos.
      precio: item.precio,
      // Construye la categoría unida.
      categoria: { id_categoria: item.id_categoria, nombre: 'Grupo ficticio' },
      // Construye el inventario unido.
      inventario: { stock_actual: item.stock }
    }));
  }

  // Compone el servicio con un repositorio real; limiteFilas permite variar el tope.
  function componer(limiteFilas) {
    // Crea el repositorio con los dobles.
    const catalogoRepository = crearCatalogoRepository({
      // Categorías no consultadas en este caso.
      categoriaModel: { findAll: async () => [] },
      // Productos servidos por la simulación.
      productoModel: { findAll, findOne: async () => null },
      // Referencia para la unión de inventario.
      inventarioModel: {},
      // Tope del escenario.
      limiteFilas,
      // Política ficticia exclusiva de la prueba, no una regla comercial aprobada.
      politicaDisponibilidad: ({ id_producto }) => id_producto !== '9',
      // Sustituto del creador de literales.
      crearLiteral: (sql) => ({ literal: sql }),
      // Operador AND simulado.
      operadorY
    });
    // Devuelve el servicio real sobre ese repositorio.
    return crearCatalogoService({ catalogoRepository });
  }

  // Compone con un tope suficiente para las cinco filas que pasan los filtros de consulta.
  const servicio = componer(5);
  // Define los tres filtros que se combinarán con cada orden.
  const filtros = { nombre: 'Muestra', idCategoria: '2', disponible: true };
  // Espera el resultado de menor a mayor precio.
  const ascendente = await servicio.consultarProductos({ ...filtros, orden: 'precio_ascendente' });
  // Quedan solo los tres productos esperados, en orden numérico ascendente.
  assert.deepEqual(ascendente.map((item) => [item.id_producto, item.precio]), [['2', '9.00'], ['3', '20.50'], ['1', '100.00']]);
  // Todos pertenecen a la categoría pedida y están disponibles.
  assert.equal(ascendente.every((item) => item.categoria.id_categoria === '2' && item.disponible), true);
  // Espera el mismo conjunto de mayor a menor precio.
  const descendente = await servicio.consultarProductos({ ...filtros, orden: 'precio_descendente' });
  // El orden queda invertido.
  assert.deepEqual(descendente.map((item) => item.id_producto), ['1', '3', '2']);
  // El nombre llegó como parámetro enlazado.
  assert.deepStrictEqual(consultas[0].bind, { nombre: 'Muestra' });
  // La condición recibida es la constante parametrizada.
  assert.deepStrictEqual(consultas[0].where[operadorY], [{ literal: 'LOCATE($nombre, `Producto`.`nombre`) > 0' }]);
  // El orden del servicio no se trasladó a la consulta.
  assert.equal(Object.hasOwn(consultas[0], 'order'), false);
  // Con tope cuatro hay cinco filas previas aunque solo tres estén disponibles: no se entrega un resultado parcial.
  await assert.rejects(componer(4).consultarProductos({ ...filtros, orden: 'precio_ascendente' }), { codigo: 'limite_excedido' });
});

// Comprueba la combinación de disponibilidad y orden sin búsqueda configurada.
test('Servicio con repositorio: combina disponibilidad y orden conservando la política inyectada', async () => {
  // Construye una fila completa; id, precio y stock varían por producto.
  function fila(id, precio, stock) {
    // Devuelve la forma anidada que producirían los modelos.
    return { id_producto: id, nombre: 'Muestra', descripcion: null, marca: null, presentacion: null, precio, imagen_url: null, categoria: { id_categoria: '2', nombre: 'Grupo' }, inventario: { stock_actual: stock } };
  }
  // Compone el repositorio real con lecturas ficticias.
  const catalogoRepository = crearCatalogoRepository({
    // Categorías no usadas en este caso.
    categoriaModel: { findAll: async () => [] },
    // Productos en memoria: caro, agotado, barato y vetado por la política.
    productoModel: { findAll: async () => [fila('1', '20.00', 3), fila('2', '1.00', 0), fila('3', '5.00', 1), fila('4', '2.00', 9)], findOne: async () => null },
    // Referencia del modelo de inventario.
    inventarioModel: {},
    // Tope ficticio.
    limiteFilas: 10,
    // Política ficticia que veta el producto 4.
    politicaDisponibilidad: ({ id_producto }) => id_producto !== '4'
  });
  // Compone el servicio sobre ese repositorio.
  const servicio = crearCatalogoService({ catalogoRepository });
  // Espera los disponibles ordenados de menor a mayor.
  const resultado = await servicio.consultarProductos({ disponible: true, orden: 'precio_ascendente' });
  // Excluye el agotado y el vetado, y ordena los restantes.
  assert.deepEqual(resultado.map((item) => item.id_producto), ['3', '1']);
  // Sin enlace configurado la búsqueda por nombre permanece cerrada a través del servicio.
  await assert.rejects(servicio.consultarProductos({ nombre: 'Muestra' }), { codigo: 'busqueda_no_disponible' });
});
