// TSK-091 (4.2.2, consultas), capa repositories. Lecturas de SOLO CONSULTA de pedidos para E2, E3, E6 y E7 (contrato 4.1.3 Rev. 4 §1.4 y §1.7).
// Solo findOne, findAll y count: sin transacción, sin bloqueos y sin escrituras. Todos los valores viajan como parámetros de Sequelize (no se construye SQL con texto recibido).
// Lee solo columnas del esquema aprobado (DERCAS 7.4.3): pedidos, pedido_detalles, pagos, historial_estados_pedido, usuarios (id, nombre, teléfono) y productos (id, nombre).
// Nunca lee correo, password_hash, fecha_nacimiento ni datos bancarios. Ningún error propaga SQL, valores ni la causa original: solo un código fijo.

// Validación del identificador BIGINT expresado como texto.
import { esIdentificadorValido } from '../utils/identificador.js';
import { esFechaCalendario, inicioDiaEcuador, inicioDiaSiguienteEcuador } from '../utils/fechaEcuador.js';
// Error propio del repositorio de pedidos, con código fijo.
import { ErrorPedidoRepository } from './pedidoRepository.js';

// Número máximo de cuentas que puede devolver la búsqueda por nombre del cliente: PROPUESTA no aprobada que acota la consulta.
export const MAXIMO_CUENTAS_BUSQUEDA = 200;
// Columnas del pedido que se leen siempre; ninguna es sensible.
const COLUMNAS_PEDIDO = ['id_pedido', 'id_usuario', 'codigo', 'estado', 'modalidad_entrega', 'subtotal', 'costo_entrega', 'total', 'observaciones', 'fecha_pedido'];

// Ejecuta una lectura y sustituye cualquier fallo, que podría contener SQL, por un error fijo.
async function ejecutar(operacion) {
  // Protege la operación asíncrona contra la propagación del error original.
  try {
    // Espera el resultado dentro del bloque para capturar también los rechazos.
    return await operacion();
  } catch (error) {
    // Un error ya clasificado se conserva.
    if (error instanceof ErrorPedidoRepository) throw error;
    // Sustituye el error original por uno con código fijo.
    throw new ErrorPedidoRepository('lectura_fallida');
  }
}

// Convierte un valor DECIMAL entregado por la base en texto con dos decimales.
function aImporte(valor) {
  // MySQL entrega DECIMAL como texto; un número o un valor ausente indica una lectura inconsistente.
  if (typeof valor !== 'string' || !/^[0-9]{1,10}(\.[0-9]{1,2})?$/.test(valor)) throw new ErrorPedidoRepository('fila_inconsistente');
  // Separa la parte entera de la decimal.
  const [enteros, decimales = ''] = valor.split('.');
  // Completa los decimales a dos cifras.
  return `${enteros}.${decimales.padEnd(2, '0')}`;
}

// Exige una lista de identificadores BIGINT canónicos en texto, de tamaño acotado.
function exigirIds(ids) {
  // Debe ser una lista no vacía de hasta 200 elementos, todos identificadores válidos.
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200 || !ids.every(esIdentificadorValido)) throw new ErrorPedidoRepository('entrada_invalida');
}

// Convierte una fila de pedido en el formato interno, con identificadores como texto e importes de dos decimales.
function aPedido(fila) {
  // Entrega solo las columnas necesarias.
  return { id_pedido: String(fila.id_pedido), id_usuario: String(fila.id_usuario), codigo: fila.codigo, estado: fila.estado, modalidad_entrega: fila.modalidad_entrega, subtotal: aImporte(fila.subtotal), costo_entrega: aImporte(fila.costo_entrega), total: aImporte(fila.total), observaciones: fila.observaciones ?? null, fecha_pedido: fila.fecha_pedido };
}

// Construye el repositorio con los modelos y los operadores de Sequelize inyectados.
export function crearPedidoConsultaRepository({ pedidoModel, pedidoDetalleModel, pagoModel, historialEstadoPedidoModel, usuarioModel, productoModel, operadores } = {}) { // El objeto vacío lleva al error controlado.
  // Modelos que deben exponer findAll y findOne; pedidoModel además count.
  const modelos = [pedidoModel, pedidoDetalleModel, pagoModel, historialEstadoPedidoModel, usuarioModel, productoModel];
  // Exige las operaciones de lectura y los operadores LIKE y OR; sin ellos la composición está incompleta.
  if (!modelos.every((m) => typeof m?.findAll === 'function' && typeof m?.findOne === 'function') || typeof pedidoModel.count !== 'function' || operadores?.like === undefined || operadores?.or === undefined) {
    // Detiene una composición incompleta sin describir lo recibido.
    throw new TypeError('Modelos de consulta de pedidos incompletos.');
  }
  // Operador LIKE de Sequelize.
  const { like, or } = operadores;

  // Cuenta y lista una página de pedidos, ordenada por fecha descendente; filtra por titular, estado y búsqueda si se piden.
  async function listarPedidos({ idUsuario, estado, busqueda, desde, hasta, pagina, limite }) {
    if ((desde !== undefined && !esFechaCalendario(desde)) || (hasta !== undefined && !esFechaCalendario(hasta)) || ((desde !== undefined || hasta !== undefined) && (operadores.gte === undefined || operadores.lt === undefined))) throw new ErrorPedidoRepository('entrada_invalida');
    // El titular, si se pide, debe ser un identificador canónico.
    if (idUsuario !== undefined && !esIdentificadorValido(idUsuario)) throw new ErrorPedidoRepository('entrada_invalida');
    // Página y límite deben ser enteros positivos ya validados por el servicio.
    if (!Number.isSafeInteger(pagina) || pagina < 1 || !Number.isSafeInteger(limite) || limite < 1) throw new ErrorPedidoRepository('entrada_invalida');
    // Ejecuta las lecturas protegidas.
    return ejecutar(async () => {
      // Condiciones de la consulta.
      const donde = {};
      // Titularidad estricta: el titular sale del token y se aplica en la propia consulta.
      if (idUsuario !== undefined) donde.id_usuario = idUsuario;
      // Filtro por estado del ENUM.
      if (estado !== undefined) donde.estado = estado;
      if (desde !== undefined || hasta !== undefined) {
        donde.fecha_pedido = {};
        if (desde !== undefined) donde.fecha_pedido[operadores.gte] = inicioDiaEcuador(desde);
        if (hasta !== undefined) donde.fecha_pedido[operadores.lt] = inicioDiaSiguienteEcuador(hasta);
      }
      // Búsqueda del Administrador: código exacto o nombre del cliente que contiene el texto.
      if (busqueda !== undefined) {
        // Escapa los comodines de LIKE (\, % y _) para que el texto se busque literalmente.
        const patron = `%${busqueda.replace(/[\\%_]/g, '\\$&')}%`;
        // Busca las cuentas cuyo nombre contiene el texto, con un tope de resultados.
        const cuentas = await usuarioModel.findAll({ attributes: ['id_usuario'], where: { nombre_completo: { [like]: patron } }, limit: MAXIMO_CUENTAS_BUSQUEDA, raw: true, logging: false });
        // Siempre se admite el código exacto.
        const condiciones = [{ codigo: busqueda }];
        // Con cuentas coincidentes se admiten también sus pedidos (lista de identificadores = IN).
        if (cuentas.length > 0) condiciones.push({ id_usuario: cuentas.map((cuenta) => String(cuenta.id_usuario)) });
        // Une las condiciones con OR.
        donde[or] = condiciones;
      }
      // Total de pedidos que cumplen las condiciones.
      const total = Number(await pedidoModel.count({ where: donde, logging: false }));
      // Sin coincidencias no hace falta pedir filas.
      if (total === 0) return { total, filas: [] };
      // Lee la página con orden fijo por fecha descendente y desempate por identificador.
      const filas = await pedidoModel.findAll({ attributes: COLUMNAS_PEDIDO, where: donde, order: [['fecha_pedido', 'DESC'], ['id_pedido', 'DESC']], limit: limite, offset: (pagina - 1) * limite, raw: true, logging: false });
      // Entrega el total y las filas convertidas.
      return { total, filas: filas.map(aPedido) };
    });
  }

  // Lee un pedido por identificador; con idUsuario solo lo devuelve si pertenece a ese titular (un ajeno equivale a inexistente).
  async function leerPedido({ idPedido, idUsuario }) {
    // El pedido debe ser un identificador canónico y el titular, si se pide, también.
    if (!esIdentificadorValido(idPedido) || (idUsuario !== undefined && !esIdentificadorValido(idUsuario))) throw new ErrorPedidoRepository('entrada_invalida');
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Condiciones: el titular se aplica dentro de la consulta, no después.
      const donde = idUsuario === undefined ? { id_pedido: idPedido } : { id_pedido: idPedido, id_usuario: idUsuario };
      // Lee solo las columnas necesarias.
      const fila = await pedidoModel.findOne({ attributes: COLUMNAS_PEDIDO, where: donde, raw: true, logging: false });
      // Sin fila no existe o no es del titular.
      return fila === null ? null : aPedido(fila);
    });
  }

  // Lee las líneas del pedido en el orden en que se insertaron.
  async function leerDetalles(idPedido) {
    // El identificador debe ser canónico.
    if (!esIdentificadorValido(idPedido)) throw new ErrorPedidoRepository('entrada_invalida');
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee las columnas de cada línea.
      const filas = await pedidoDetalleModel.findAll({ attributes: ['id_producto', 'cantidad', 'precio_unitario', 'subtotal'], where: { id_pedido: idPedido }, order: [['id_detalle_pedido', 'ASC']], raw: true, logging: false });
      // Convierte cada línea con identificadores como texto e importes de dos decimales.
      return filas.map((fila) => ({ id_producto: String(fila.id_producto), cantidad: Number(fila.cantidad), precio_unitario: aImporte(fila.precio_unitario), subtotal: aImporte(fila.subtotal) }));
    });
  }

  // Lee el pago del pedido; devuelve null si no existe.
  async function leerPago(idPedido) {
    // El identificador debe ser canónico.
    if (!esIdentificadorValido(idPedido)) throw new ErrorPedidoRepository('entrada_invalida');
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee solo método, estado y monto; nunca referencia ni comprobantes.
      const fila = await pagoModel.findOne({ attributes: ['metodo', 'estado', 'monto'], where: { id_pedido: idPedido }, raw: true, logging: false });
      // Sin fila no hay pago.
      return fila === null ? null : { metodo: fila.metodo, estado: fila.estado, monto: aImporte(fila.monto) };
    });
  }

  // Lee el pago (método y estado) de varios pedidos en una sola consulta.
  async function leerPagos(idsPedido) {
    // Exige identificadores canónicos y acotados.
    exigirIds(idsPedido);
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Una lista de identificadores se traduce en IN.
      const filas = await pagoModel.findAll({ attributes: ['id_pedido', 'metodo', 'estado'], where: { id_pedido: idsPedido }, raw: true, logging: false });
      // Entrega los pagos con el identificador como texto.
      return filas.map((fila) => ({ id_pedido: String(fila.id_pedido), metodo: fila.metodo, estado: fila.estado }));
    });
  }

  // Lee el historial de estados del pedido en orden cronológico.
  async function leerHistorial(idPedido) {
    // El identificador debe ser canónico.
    if (!esIdentificadorValido(idPedido)) throw new ErrorPedidoRepository('entrada_invalida');
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee las columnas necesarias; el servicio decide cuáles entrega a cada rol.
      const filas = await historialEstadoPedidoModel.findAll({ attributes: ['estado_anterior', 'estado_nuevo', 'motivo', 'id_usuario', 'fecha_cambio'], where: { id_pedido: idPedido }, order: [['fecha_cambio', 'ASC'], ['id_historial', 'ASC']], raw: true, logging: false });
      // Convierte cada fila con el actor como texto o null.
      return filas.map((fila) => ({ estado_anterior: fila.estado_anterior ?? null, estado_nuevo: fila.estado_nuevo, motivo: fila.motivo ?? null, id_usuario: fila.id_usuario === null || fila.id_usuario === undefined ? null : String(fila.id_usuario), fecha_cambio: fila.fecha_cambio }));
    });
  }

  // Lee el nombre actual de varios productos.
  async function leerNombresProductos(idsProducto) {
    // Exige identificadores canónicos y acotados.
    exigirIds(idsProducto);
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee solo identificador y nombre; el precio vivo no interviene (el de la línea es el histórico).
      const filas = await productoModel.findAll({ attributes: ['id_producto', 'nombre'], where: { id_producto: idsProducto }, raw: true, logging: false });
      // Entrega un mapa identificador → nombre.
      return new Map(filas.map((fila) => [String(fila.id_producto), fila.nombre]));
    });
  }

  // Lee el nombre de varias cuentas (E6).
  async function leerNombresUsuarios(idsUsuario) {
    // Exige identificadores canónicos y acotados.
    exigirIds(idsUsuario);
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee solo identificador y nombre.
      const filas = await usuarioModel.findAll({ attributes: ['id_usuario', 'nombre_completo'], where: { id_usuario: idsUsuario }, raw: true, logging: false });
      // Entrega un mapa identificador → nombre.
      return new Map(filas.map((fila) => [String(fila.id_usuario), fila.nombre_completo]));
    });
  }

  // Lee el contacto del titular para el detalle administrativo (E7): nunca correo, hash ni fecha de nacimiento.
  async function leerContactoUsuario(idUsuario) {
    // El identificador debe ser canónico.
    if (!esIdentificadorValido(idUsuario)) throw new ErrorPedidoRepository('entrada_invalida');
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee solo las tres columnas que el contrato permite.
      const fila = await usuarioModel.findOne({ attributes: ['id_usuario', 'nombre_completo', 'telefono'], where: { id_usuario: idUsuario }, raw: true, logging: false });
      // Sin cuenta no hay contacto.
      return fila === null ? null : { id_usuario: String(fila.id_usuario), nombre_completo: fila.nombre_completo, telefono: fila.telefono ?? null };
    });
  }

  // Expone únicamente estas lecturas en un objeto congelado.
  return Object.freeze({ listarPedidos, leerPedido, leerDetalles, leerPago, leerPagos, leerHistorial, leerNombresProductos, leerNombresUsuarios, leerContactoUsuario });
}
