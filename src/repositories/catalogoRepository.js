// TSK-046, capa repositories. Lectura de categorías, productos y disponibilidad (parte de RF-018 y RF-021 a RF-027).
// Solo invoca findAll y findOne: no escribe datos, no modifica existencias y no crea conexiones.
// Incluye un contrato INTERNO de búsqueda por nombre y filtros (RF-030, RF-032, RF-033 y su combinación); no es el contrato HTTP 2.1.3.
// No implementa palabras clave (RF-031), orden (RF-034 y RF-035) ni paginación.

// Permite reconocer una promesa nativa sin leer propiedades ni activar trampas del valor.
import { types } from 'node:util';

// Conserva el then original del motor para no usar uno asignado a una promesa concreta.
const thenIntrinseco = Promise.prototype.then;
// Manejador vacío que descarta el valor o el motivo sin leerlo ni registrarlo.
const ignorar = () => {};

// Texto que representa un identificador BIGINT positivo, sin signo ni ceros iniciales y de hasta 19 cifras.
const IDENTIFICADOR = /^[1-9][0-9]{0,18}$/;
// Mayor valor que admite una columna BIGINT con signo, usado para rechazar identificadores imposibles.
const MAXIMO_BIGINT = 9223372036854775807n;
// Texto de un DECIMAL(12,2) no negativo: hasta diez enteros y, opcionalmente, hasta dos decimales.
const PRECIO_DECIMAL = /^[0-9]{1,10}(\.[0-9]{1,2})?$/;

// Únicos criterios admitidos por el filtrado interno; cualquier otra clave se rechaza.
const CRITERIOS_ADMITIDOS = ['nombre', 'idCategoria', 'disponible'];
// Longitud de productos.nombre en el SQL: un texto más largo no podría estar contenido en un nombre.
const LONGITUD_NOMBRE = 150;
// Caracteres de control, mitades Unicode sueltas y separadores de línea que no se aceptan en la búsqueda.
const CARACTER_NO_ADMITIDO = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u;
// Condición SQL constante: LOCATE devuelve una posición mayor que cero si el parámetro está contenido en el nombre.
// El marcador $nombre se enlaza aparte (RNF-013), por lo que el texto buscado nunca se escribe dentro del SQL.
const CONDICION_NOMBRE = 'LOCATE($nombre, `Producto`.`nombre`) > 0';

// Error propio del repositorio: lleva un código fijo y nunca la consulta, las filas ni el error original.
export class ErrorCatalogoRepository extends Error {
  // Recibe el código interno que identifica la categoría del fallo.
  constructor(codigo) {
    // Usa un mensaje constante para no revelar detalles de la base de datos.
    super('No fue posible leer el catálogo.');
    // Asigna un nombre reconocible para diagnóstico interno.
    this.name = 'ErrorCatalogoRepository';
    // Conserva la categoría fija del fallo, sin valores recibidos.
    this.codigo = codigo;
  }
}

// Indica si un valor es un identificador textual que cabe en BIGINT.
function esIdentificador(valor) {
  // Comprueba tipo y forma antes de convertir, y después el límite superior sin perder precisión.
  return typeof valor === 'string' && IDENTIFICADOR.test(valor) && BigInt(valor) <= MAXIMO_BIGINT;
}

// Indica si un valor sirve para una columna de texto que admite NULL.
function esTextoOpcional(valor) {
  // Solo acepta una cadena o el null que entrega la base de datos.
  return valor === null || typeof valor === 'string';
}

// Indica si un valor sirve para una columna de texto obligatoria.
function esTextoObligatorio(valor) {
  // Rechaza ausencias, otros tipos y cadenas vacías.
  return typeof valor === 'string' && valor !== '';
}

// Valida los criterios internos y devuelve una copia segura; una clave presente debe tener un valor válido.
function copiarCriterios(criterios) {
  // Acumula la copia, que será lo único que se use después de validar.
  const copia = {};
  // Protege la inspección porque un getter o un Proxy puede lanzar errores con datos internos.
  try {
    // Obtiene el prototipo para distinguir un objeto literal de listas, instancias u otros valores.
    const prototipo = Object.getPrototypeOf(criterios);
    // Solo admite objetos literales o sin prototipo; null y undefined ya habrán fallado en la línea anterior.
    if (typeof criterios !== 'object' || (prototipo !== Object.prototype && prototipo !== null)) throw new TypeError();
    // Recorre todas las claves propias, incluidas las ocultas y las de tipo símbolo.
    for (const clave of Reflect.ownKeys(criterios)) {
      // Rechaza claves ajenas para que un filtro mal escrito no amplíe silenciosamente el resultado.
      if (!CRITERIOS_ADMITIDOS.includes(clave)) throw new TypeError();
      // Lee cada valor una sola vez y lo conserva en la copia.
      copia[clave] = criterios[clave];
    }
  } catch { // No conserva el error original.
    // Informa una entrada mal formada con un código fijo.
    throw new ErrorCatalogoRepository('entrada_invalida');
  }
  // Comprueba el texto de búsqueda solo cuando se ha pedido ese criterio.
  if (Object.hasOwn(copia, 'nombre')) {
    // Extrae el texto ya copiado.
    const { nombre } = copia;
    // Descarta cualquier valor que no sea texto antes de consultar su longitud.
    if (typeof nombre !== 'string') throw new ErrorCatalogoRepository('entrada_invalida');
    // Corta pronto sin recorrer ni copiar el texto: cada punto de código ocupa como máximo dos unidades UTF-16.
    if (nombre.length > LONGITUD_NOMBRE * 2) throw new ErrorCatalogoRepository('entrada_invalida');
    // Con el tamaño ya acotado, expande por puntos de código para aplicar el límite exacto de caracteres.
    if ([...nombre].length > LONGITUD_NOMBRE) throw new ErrorCatalogoRepository('entrada_invalida');
    // Rechaza texto en blanco o con caracteres no admitidos; el valor aceptado no se recorta ni normaliza.
    if (nombre.trim() === '' || CARACTER_NO_ADMITIDO.test(nombre)) throw new ErrorCatalogoRepository('entrada_invalida');
  }
  // La categoría, si se indica, debe ser un identificador BIGINT textual.
  if (Object.hasOwn(copia, 'idCategoria') && !esIdentificador(copia.idCategoria)) throw new ErrorCatalogoRepository('entrada_invalida');
  // La disponibilidad, si se indica, debe ser booleana para no interpretar textos como verdaderos.
  if (Object.hasOwn(copia, 'disponible') && typeof copia.disponible !== 'boolean') throw new ErrorCatalogoRepository('entrada_invalida');
  // Entrega la copia validada.
  return copia;
}

// Ejecuta una lectura y sustituye cualquier fallo, que podría contener SQL, por un error fijo.
async function leer(consulta) {
  // Protege la operación asíncrona contra la propagación del error original.
  try {
    // Espera el resultado dentro del bloque para capturar también los rechazos.
    return await consulta();
  } catch { // No captura el objeto de error para que no pueda adjuntarse ni registrarse.
    // Informa un fallo de lectura, que nunca equivale a un resultado vacío.
    throw new ErrorCatalogoRepository('consulta_fallida');
  }
}

// Crea el repositorio; crearLiteral (Sequelize.literal) y operadorY (Op.and) solo habilitan la búsqueda por nombre.
export function crearCatalogoRepository({ categoriaModel, productoModel, inventarioModel, limiteFilas, politicaDisponibilidad, crearLiteral, operadorY } = {}) { // El objeto vacío lleva al error controlado.
  // Comprueba que existan las lecturas y el modelo de inventario que se va a unir.
  if (typeof categoriaModel?.findAll !== 'function' || typeof productoModel?.findAll !== 'function' || typeof productoModel?.findOne !== 'function' || !inventarioModel) {
    // Detiene una composición incompleta sin describir lo recibido.
    throw new TypeError('Modelos de catálogo incompletos.');
  }
  // Exige un tope explícito porque ningún documento aprobado fija la paginación; se reserva una fila para detectar excesos.
  if (!Number.isSafeInteger(limiteFilas) || limiteFilas < 1 || limiteFilas >= Number.MAX_SAFE_INTEGER) {
    // Falla cerrado en lugar de inventar un tamaño por defecto.
    throw new TypeError('Límite de filas no definido.');
  }
  // Exige la regla comercial porque el DERCAS no define cuándo un producto puede comercializarse.
  if (typeof politicaDisponibilidad !== 'function') {
    // Falla cerrado en lugar de asumir que tener existencias basta.
    throw new TypeError('Política de disponibilidad no definida.');
  }
  // La búsqueda se considera solicitada al componer cuando llega cualquiera de sus dos dependencias.
  const busquedaSolicitada = crearLiteral !== undefined || operadorY !== undefined;
  // Si se solicita, exige a la vez la función que crea literales y el símbolo del operador AND.
  if (busquedaSolicitada && (typeof crearLiteral !== 'function' || typeof operadorY !== 'symbol')) {
    // Rechaza una configuración parcial para que la condición no se pierda ni se trate como una columna.
    throw new TypeError('Dependencias de búsqueda no válidas.');
  }

  // Rechaza respuestas que no sean listas o que superen el tope, para no entregar un catálogo truncado como completo.
  function comprobarLista(filas) {
    // Un modelo que no devuelve una lista no cumple lo esperado.
    if (!Array.isArray(filas)) throw new ErrorCatalogoRepository('respuesta_inesperada');
    // La fila adicional solicitada demuestra que existen más registros que el tope.
    if (filas.length > limiteFilas) throw new ErrorCatalogoRepository('limite_excedido');
    // Devuelve la lista ya comprobada.
    return filas;
  }

  // Construye las opciones comunes de lectura de productos visibles.
  function opcionesProducto(filtro) {
    // Devuelve un objeto nuevo en cada llamada porque Sequelize puede modificar las opciones.
    return {
      // Pide solo las columnas visibles del producto (RF-022, RF-023, RF-026 y RF-027).
      attributes: ['id_producto', 'nombre', 'descripcion', 'marca', 'presentacion', 'precio', 'imagen_url'],
      // Combina el filtro recibido con producto activo; Sequelize escribe como literales los identificadores, ya limitados a cifras.
      where: { ...filtro, activo: true },
      // Declara las dos uniones necesarias.
      include: [
        // INNER JOIN con categoría activa: oculta los productos de categorías desactivadas.
        { model: categoriaModel, as: 'categoria', attributes: ['id_categoria', 'nombre'], where: { activo: true }, required: true },
        // LEFT JOIN con inventario: un producto sin inventario se muestra, pero no disponible.
        { model: inventarioModel, as: 'inventario', attributes: ['stock_actual'], required: false }
      ],
      // Solicita datos planos, sin instancias con métodos de escritura.
      raw: true,
      // Agrupa las columnas unidas dentro de cada alias.
      nest: true,
      // Evita escribir las sentencias en el registro de Sequelize.
      logging: false
    };
  }

  // Aplica la regla de disponibilidad sin permitir que habilite productos sin existencias.
  function evaluarDisponibilidad(id_producto, stock) {
    // Un inventario inexistente (LEFT JOIN sin coincidencia) se trata como no disponible.
    if (stock === null || stock === undefined) return false;
    // Las existencias deben ser un entero no negativo, como exige el CHECK aprobado.
    if (!Number.isSafeInteger(stock) || stock < 0) throw new ErrorCatalogoRepository('inventario_inconsistente');
    // Un producto agotado nunca está disponible, diga lo que diga la política.
    if (stock === 0) return false;
    // Declara la decisión fuera del bloque protegido.
    let decision;
    // Protege la llamada a código inyectado.
    try {
      // Consulta la regla comercial con una copia mínima de los datos.
      decision = politicaDisponibilidad(Object.freeze({ id_producto, stock_actual: stock }));
    } catch { // No propaga el error de la política.
      // Convierte el fallo en un error fijo en lugar de asumir disponibilidad.
      throw new ErrorCatalogoRepository('politica_fallida');
    }
    // La política es código de confianza y síncrono; una promesa nativa sin alterar se reconoce solo para manejar su rechazo.
    // Subclases, constructor propio, thenables y Proxy no se ejecutan: un rechazo que guarden puede quedar sin tratar.
    if (types.isPromise(decision) && Object.getPrototypeOf(decision) === Promise.prototype && !Object.hasOwn(decision, 'constructor')) {
      // Registra manejadores vacíos sin esperar la promesa; la decisión se sigue denegando a continuación.
      Reflect.apply(thenIntrinseco, decision, [ignorar, ignorar]);
    }
    // Solo se aceptan booleanos para que una promesa u otro valor no se interprete como verdadero.
    if (typeof decision !== 'boolean') throw new ErrorCatalogoRepository('politica_invalida');
    // Devuelve la decisión comercial validada.
    return decision;
  }

  // Valida una fila de producto y la convierte en un objeto mínimo sin existencias internas.
  function convertirProducto(fila) {
    // Declara los valores que se leerán una sola vez.
    let valores;
    // Protege la desestructuración ante filas nulas o propiedades defectuosas.
    try {
      // Copia las columnas pedidas del producto y descarta cualquier otra.
      const { id_producto, nombre, descripcion, marca, presentacion, precio, imagen_url, categoria, inventario } = fila;
      // Copia también los datos unidos que se necesitan.
      valores = { id_producto, nombre, descripcion, marca, presentacion, precio, imagen_url, id_categoria: categoria?.id_categoria, nombreCategoria: categoria?.nombre, stock: inventario?.stock_actual };
    } catch { // No conserva el error original.
      // Informa que la fila no pudo leerse.
      throw new ErrorCatalogoRepository('fila_ilegible');
    }
    // Separa las copias para validarlas y componer la respuesta.
    const { id_producto, nombre, descripcion, marca, presentacion, precio, imagen_url, id_categoria, nombreCategoria, stock } = valores;
    // Exige identificadores textuales para no perder precisión en valores BIGINT.
    if (!esIdentificador(id_producto) || !esIdentificador(id_categoria)) throw new ErrorCatalogoRepository('identificador_no_textual');
    // Exige los nombres obligatorios y el precio como texto decimal exacto, sin coma flotante.
    if (!esTextoObligatorio(nombre) || !esTextoObligatorio(nombreCategoria) || typeof precio !== 'string' || !PRECIO_DECIMAL.test(precio)) throw new ErrorCatalogoRepository('datos_incompletos');
    // Comprueba las cuatro columnas opcionales.
    if (![descripcion, marca, presentacion, imagen_url].every(esTextoOpcional)) throw new ErrorCatalogoRepository('datos_incompletos');
    // Devuelve el producto con el precio registrado (sin calcular impuestos) y solo un indicador de disponibilidad.
    return { id_producto, nombre, descripcion, marca, presentacion, precio, imagen_url, categoria: { id_categoria, nombre: nombreCategoria }, disponible: evaluarDisponibilidad(id_producto, stock) };
  }

  // Valida una fila de categoría y devuelve solo sus datos públicos.
  function convertirCategoria(fila) {
    // Declara los valores que se leerán una sola vez.
    let valores;
    // Protege la lectura de la fila.
    try {
      // Extrae las columnas solicitadas.
      const { id_categoria, nombre, descripcion, imagen_url } = fila;
      // Crea la copia que se validará.
      valores = { id_categoria, nombre, descripcion, imagen_url };
    } catch { // No conserva el error original.
      // Informa que la fila no pudo leerse.
      throw new ErrorCatalogoRepository('fila_ilegible');
    }
    // Exige un identificador textual.
    if (!esIdentificador(valores.id_categoria)) throw new ErrorCatalogoRepository('identificador_no_textual');
    // Exige el nombre y verifica los textos opcionales.
    if (!esTextoObligatorio(valores.nombre) || !esTextoOpcional(valores.descripcion) || !esTextoOpcional(valores.imagen_url)) throw new ErrorCatalogoRepository('datos_incompletos');
    // Devuelve la copia validada.
    return valores;
  }

  // Lista las categorías activas (RF-018).
  async function listarCategoriasActivas() {
    // Espera la lectura protegida de categorías.
    const filas = await leer(() => categoriaModel.findAll({
      // Pide solo las columnas públicas.
      attributes: ['id_categoria', 'nombre', 'descripcion', 'imagen_url'],
      // Oculta las categorías desactivadas.
      where: { activo: true },
      // Solicita una fila más que el tope para detectar excesos.
      limit: limiteFilas + 1,
      // Entrega datos planos.
      raw: true,
      // No registra la sentencia.
      logging: false
    }));
    // Comprueba la lista y valida cada categoría; sin coincidencias devuelve una lista vacía.
    return comprobarLista(filas).map(convertirCategoria);
  }

  // Lista los productos activos de categorías activas, incluidos los no disponibles (RF-021 y RF-024).
  async function listarProductosActivos() {
    // Espera la lectura protegida, limitada a una fila más que el tope.
    const filas = await leer(() => productoModel.findAll({ ...opcionesProducto({}), limit: limiteFilas + 1 }));
    // Comprueba la lista y valida cada producto.
    return comprobarLista(filas).map(convertirProducto);
  }

  // Obtiene el detalle de un producto visible (RF-025) o null si no existe o está oculto.
  async function buscarProductoActivoPorId(idProducto) {
    // Rechaza listas, objetos, números y textos que no sean un identificador antes de consultar.
    if (!esIdentificador(idProducto)) throw new ErrorCatalogoRepository('entrada_invalida');
    // Espera la lectura con el identificador entregado como valor de where.
    const fila = await leer(() => productoModel.findOne(opcionesProducto({ id_producto: idProducto })));
    // No distingue entre inexistente e inactivo, para no revelar productos ocultos.
    if (fila === null) return null;
    // Valida y convierte la fila encontrada.
    return convertirProducto(fila);
  }

  // TSK-086 (E17): lee en UNA consulta los productos visibles cuyos identificadores se indican; los ocultos o inexistentes no aparecen.
  async function buscarProductosActivosPorIds(ids) {
    // Exige una lista de 1 a 50 identificadores BIGINT textuales, sin repetidos, para no consultar entradas imposibles.
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 50 || ids.some((id) => !esIdentificador(id)) || new Set(ids).size !== ids.length) throw new ErrorCatalogoRepository('entrada_invalida');
    // Copia la lista para que un cambio posterior del llamante no altere la consulta.
    const copia = [...ids];
    // Ejecuta una sola lectura protegida con los mismos filtros de actividad; el tope es el número de identificadores pedidos.
    const filas = await leer(() => productoModel.findAll({ ...opcionesProducto({ id_producto: copia }), limit: copia.length }));
    // Una lista con más filas que identificadores pedidos es imposible (la clave es única) y se rechaza como respuesta inesperada.
    if (Array.isArray(filas) && filas.length > copia.length) throw new ErrorCatalogoRepository('respuesta_inesperada');
    // Comprueba la lista y valida cada producto; sin coincidencias devuelve una lista vacía.
    return comprobarLista(filas).map(convertirProducto);
  }

  // Busca y filtra productos visibles combinando con AND los criterios presentes; {} no aplica ninguno.
  async function filtrarProductosActivos(criterios) {
    // Valida toda la entrada antes de construir o ejecutar consultas.
    const copia = copiarCriterios(criterios);
    // Reúne las condiciones que se resuelven en la base de datos.
    const filtro = {};
    // Añade la categoría como valor; la unión sigue exigiendo que esa categoría esté activa.
    if (Object.hasOwn(copia, 'idCategoria')) filtro.id_categoria = copia.idCategoria;
    // Reúne los valores enlazados; permanece indefinido cuando no hay búsqueda por nombre.
    let bind;
    // Prepara la búsqueda por nombre solo cuando se ha pedido.
    if (Object.hasOwn(copia, 'nombre')) {
      // Sin la capacidad de enlace falla cerrado: no ignora el criterio ni recurre a interpolar el texto.
      if (!busquedaSolicitada) throw new ErrorCatalogoRepository('busqueda_no_configurada');
      // Protege la llamada a la función inyectada, cuya excepción podría contener detalles internos.
      try {
        // Añade con AND la condición constante, que busca en cualquier posición según la colación de MySQL.
        filtro[operadorY] = [crearLiteral(CONDICION_NOMBRE)];
      } catch { // No captura la excepción original para que no pueda propagarse ni adjuntarse como causa.
        // Sustituye el fallo por un error de código fijo y detiene la operación antes de consultar.
        throw new ErrorCatalogoRepository('busqueda_fallida');
      }
      // Entrega el texto sin modificar como parámetro separado; Sequelize lo envía mediante connection.execute.
      bind = { nombre: copia.nombre };
    }
    // Construye las opciones con los mismos filtros de actividad y una fila más que el tope.
    const opciones = { ...opcionesProducto(filtro), limit: limiteFilas + 1 };
    // Añade bind solo cuando existe, para no cambiar las consultas sin búsqueda.
    if (bind !== undefined) opciones.bind = bind;
    // Ejecuta una sola lectura protegida.
    const filas = await leer(() => productoModel.findAll(opciones));
    // Aplica el tope antes de filtrar en memoria, para no omitir coincidencias situadas fuera de las filas leídas.
    const productos = comprobarLista(filas).map(convertirProducto);
    // Sin criterio de disponibilidad devuelve disponibles y no disponibles.
    if (!Object.hasOwn(copia, 'disponible')) return productos;
    // La disponibilidad depende de la política inyectada, por lo que se filtra después de evaluarla.
    return productos.filter((producto) => producto.disponible === copia.disponible);
  }

  // Expone únicamente las lecturas en un objeto congelado (TSK-086 añade buscarProductosActivosPorIds).
  return Object.freeze({ listarCategoriasActivas, listarProductosActivos, buscarProductoActivoPorId, filtrarProductosActivos, buscarProductosActivosPorIds });
}
