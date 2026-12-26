// TSK-087 (4.2.2, incremento 2), capa repositories. Acceso a datos del registro de pedidos (E1) y consulta por código para E17.
// Lee y escribe solo columnas del esquema aprobado (DERCAS 7.4.3): pedidos, pedido_detalles, pagos, historial_estados_pedido,
// notificaciones, auditorias, configuracion_negocio, usuarios, roles, productos y categorias. No crea tablas ni columnas.
// Las escrituras reciben siempre la transacción que abre y cierra el servicio; este repositorio nunca hace COMMIT ni ROLLBACK.
// Ningún error propaga SQL, valores ni la causa original: solo un código fijo.

// Validación del identificador BIGINT expresado como texto.
import { esIdentificadorValido } from '../utils/identificador.js';

// Número de error de MySQL para clave duplicada (ER_DUP_ENTRY).
const ERRNO_DUPLICADO = 1062;
// Número de error de MySQL para interbloqueo (ER_LOCK_DEADLOCK).
const ERRNO_INTERBLOQUEO = 1213;
// Número de error de MySQL para espera de bloqueo agotada (ER_LOCK_WAIT_TIMEOUT).
const ERRNO_ESPERA = 1205;
// Rol del personal que recibe los avisos de pedidos nuevos.
const ROL_ADMINISTRADOR = 'Administrador';

// Error propio del repositorio: lleva un código fijo y nunca la consulta, las filas ni el error original.
export class ErrorPedidoRepository extends Error {
  // Recibe el código interno que identifica la categoría del fallo.
  constructor(codigo) {
    // Usa un mensaje constante para no revelar detalles de la base de datos.
    super('No fue posible completar la operación de pedidos.');
    // Asigna un nombre reconocible para diagnóstico interno.
    this.name = 'ErrorPedidoRepository';
    // Conserva la categoría fija del fallo, sin valores recibidos.
    this.codigo = codigo;
  }
}

// Clasifica un error de la base: interbloqueo y espera se distinguen siempre; el duplicado solo cuando la operación lo admite.
function clasificar(error, base, admiteDuplicado) {
  // Extrae el número de error de MySQL sin asumir la forma del error.
  const errno = error?.original?.errno ?? error?.parent?.errno ?? error?.errno;
  // Extrae el código textual de MySQL.
  const codigo = error?.original?.code ?? error?.parent?.code ?? error?.code;
  // Un interbloqueo (1213) se puede reintentar tras repetir la transacción completa.
  if (errno === ERRNO_INTERBLOQUEO || codigo === 'ER_LOCK_DEADLOCK') return 'interbloqueo';
  // Una espera de bloqueo agotada (1205) también se puede reintentar.
  if (errno === ERRNO_ESPERA || codigo === 'ER_LOCK_WAIT_TIMEOUT') return 'espera_bloqueo';
  // Una clave duplicada solo es esperable al insertar el pedido (UNIQUE de codigo).
  if (admiteDuplicado && (errno === ERRNO_DUPLICADO || codigo === 'ER_DUP_ENTRY')) return 'codigo_duplicado';
  // Cualquier otro fallo conserva la categoría base de la operación.
  return base;
}

// Ejecuta una operación y sustituye cualquier fallo, que podría contener SQL, por un error fijo clasificado.
async function ejecutar(operacion, base, admiteDuplicado = false) {
  // Protege la operación asíncrona contra la propagación del error original.
  try {
    // Espera el resultado dentro del bloque para capturar también los rechazos.
    return await operacion();
  } catch (error) {
    // Un error ya clasificado por una capa inferior se conserva.
    if (error instanceof ErrorPedidoRepository) throw error;
    // Sustituye el error original por uno con código fijo.
    throw new ErrorPedidoRepository(clasificar(error, base, admiteDuplicado));
  }
}

// Exige que la transacción sea un objeto, como la que entrega sequelize.transaction.
function exigirTransaccion(transaction) {
  // Una escritura sin transacción rompería la atomicidad del registro (RNF-049).
  if (transaction === null || typeof transaction !== 'object') throw new ErrorPedidoRepository('transaccion_requerida');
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

// Construye el repositorio con los modelos inyectados.
// TSK-088 (E8): inventarioModel, movimientoModel, crearLiteral y operadorMayorOIgual son opcionales; solo las operaciones de confirmación los exigen.
export function crearPedidoRepository({ pedidoModel, pedidoDetalleModel, pagoModel, historialEstadoPedidoModel, notificacionModel, configuracionNegocioModel, auditoriaModel, usuarioModel, rolModel, productoModel, categoriaModel, inventarioModel, movimientoModel, comprobantePagoModel, crearLiteral, operadorMayorOIgual } = {}) { // El objeto vacío lleva al error controlado.
  // Reúne los modelos de lectura que deben exponer findOne y findAll.
  const lectura = [pedidoModel, pedidoDetalleModel, pagoModel, configuracionNegocioModel, usuarioModel, productoModel, categoriaModel];
  // Reúne los modelos de escritura que deben exponer create.
  const escritura = [pedidoModel, pedidoDetalleModel, pagoModel, historialEstadoPedidoModel, notificacionModel, auditoriaModel];
  // Exige las operaciones de lectura y escritura y el modelo de roles; sin ellos la composición está incompleta.
  if (!lectura.every((modelo) => typeof modelo?.findOne === 'function') || typeof pedidoDetalleModel?.findAll !== 'function' || typeof usuarioModel?.findAll !== 'function' || !escritura.every((modelo) => typeof modelo?.create === 'function') || !rolModel) {
    // Detiene una composición incompleta sin describir lo recibido.
    throw new TypeError('Modelos de pedidos incompletos.');
  }

  // Busca un pedido por su código con una lectura simple y sin bloqueo; devuelve null si no existe (E1 y E17).
  async function buscarPorCodigo(codigo) {
    // El código tiene como máximo 40 caracteres (VARCHAR(40)).
    if (typeof codigo !== 'string' || codigo === '' || codigo.length > 40) throw new ErrorPedidoRepository('entrada_invalida');
    // Lee pedido, líneas y pago; cada lectura usa una instantánea nueva porque no recibe transacción.
    return ejecutar(async () => {
      // Lee el pedido por el índice único de codigo.
      const pedido = await pedidoModel.findOne({ attributes: ['id_pedido', 'id_usuario', 'id_direccion', 'codigo', 'estado', 'modalidad_entrega', 'subtotal', 'costo_entrega', 'total', 'observaciones', 'fecha_pedido'], where: { codigo }, raw: true, logging: false });
      // Sin fila no existe el pedido.
      if (pedido === null) return null;
      // Lee las líneas del pedido en el orden en que se insertaron.
      const detalles = await pedidoDetalleModel.findAll({ attributes: ['id_producto', 'cantidad', 'precio_unitario', 'subtotal'], where: { id_pedido: pedido.id_pedido }, order: [['id_detalle_pedido', 'ASC']], raw: true, logging: false });
      // Lee el pago del pedido.
      const pago = await pagoModel.findOne({ attributes: ['metodo', 'estado', 'monto'], where: { id_pedido: pedido.id_pedido }, raw: true, logging: false });
      // Un pedido sin pago o sin líneas es una lectura inconsistente y nunca se entrega como correcto.
      if (pago === null || !Array.isArray(detalles) || detalles.length === 0) throw new ErrorPedidoRepository('fila_inconsistente');
      // Convierte y valida la fila completa.
      return {
        // Identificadores como texto para conservar la precisión de BIGINT.
        id_pedido: String(pedido.id_pedido),
        // Titular del pedido.
        id_usuario: String(pedido.id_usuario),
        // Dirección, nula en retiro.
        id_direccion: pedido.id_direccion === null ? null : String(pedido.id_direccion),
        // Código derivado de la cotización.
        codigo: pedido.codigo,
        // Estado actual.
        estado: pedido.estado,
        // Modalidad.
        modalidad_entrega: pedido.modalidad_entrega,
        // Importes con dos decimales.
        subtotal: aImporte(pedido.subtotal),
        // Costo de entrega.
        costo_entrega: aImporte(pedido.costo_entrega),
        // Total.
        total: aImporte(pedido.total),
        // Observaciones, nulas si no hay.
        observaciones: pedido.observaciones ?? null,
        // Fecha del registro.
        fecha_pedido: pedido.fecha_pedido,
        // Líneas con el precio cotizado y congelado.
        detalles: detalles.map((linea) => ({ id_producto: String(linea.id_producto), cantidad: Number(linea.cantidad), precio_unitario: aImporte(linea.precio_unitario), subtotal: aImporte(linea.subtotal) })),
        // Pago asociado al pedido.
        pago: { metodo: pago.metodo, estado: pago.estado, monto: aImporte(pago.monto) },
        // Método de pago, repetido en el nivel superior para la comparación canónica.
        metodo_pago: pago.metodo
      };
    }, 'lectura_fallida');
  }

  // Lee el teléfono de contacto del titular (RF-049, DP-06 = A); devuelve null si no hay fila o el teléfono es NULL.
  async function leerTelefonoUsuario(idUsuario) {
    // El identificador debe ser un BIGINT canónico en texto.
    if (!esIdentificadorValido(idUsuario)) throw new ErrorPedidoRepository('entrada_invalida');
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee solo la columna telefono, nunca el hash ni otros datos personales.
      const fila = await usuarioModel.findOne({ attributes: ['telefono'], where: { id_usuario: idUsuario }, raw: true, logging: false });
      // Sin cuenta no hay teléfono.
      if (fila === null) return null;
      // Entrega el texto o null.
      return typeof fila.telefono === 'string' ? fila.telefono : null;
    }, 'lectura_fallida');
  }

  // Lee la configuración del negocio (única fila de menor id_configuracion); devuelve null si no existe (cierre por defecto).
  // TSK-088: la transacción es opcional; E1 la lee sin transacción y E8 la pasa para que la lectura use la misma conexión que sus bloqueos.
  async function leerConfiguracionNegocio(transaction) {
    // Si se entrega una transacción debe ser un objeto, como la que entrega sequelize.transaction; sin ella la lectura es la habitual de E1.
    if (transaction !== undefined) exigirTransaccion(transaction);
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee solo las tres columnas necesarias; datos_bancarios_json es sensible y no se consulta. «transaction» undefined equivale a no pasar la opción.
      const fila = await configuracionNegocioModel.findOne({ attributes: ['horarios_json', 'modalidades_json', 'metodos_pago_json'], order: [['id_configuracion', 'ASC']], transaction, raw: true, logging: false });
      // Sin fila no hay configuración.
      if (fila === null) return null;
      // Entrega una copia con las tres columnas.
      return { horarios_json: fila.horarios_json, modalidades_json: fila.modalidades_json, metodos_pago_json: fila.metodos_pago_json };
    }, 'lectura_fallida');
  }

  // Lista los identificadores de los administradores activos, dentro de la transacción y sin bloqueo (RF-292).
  async function listarAdministradoresActivos(transaction) {
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee solo el identificador de las cuentas activas con rol Administrador, en orden estable.
      const filas = await usuarioModel.findAll({ attributes: ['id_usuario'], where: { estado: 'activo' }, include: [{ model: rolModel, as: 'rol', attributes: [], where: { nombre: ROL_ADMINISTRADOR }, required: true }], order: [['id_usuario', 'ASC']], raw: true, transaction, logging: false });
      // Entrega los identificadores como texto.
      return filas.map((fila) => String(fila.id_usuario));
    }, 'lectura_fallida');
  }

  async function listarVerificadoresPagos(transaction) {
    exigirTransaccion(transaction);
    return ejecutar(async () => {
      const filas = await usuarioModel.sequelize.query("SELECT u.id_usuario FROM usuarios u JOIN roles r ON r.id_rol = u.id_rol WHERE u.estado = 'activo' AND r.nombre = $rol AND EXISTS (SELECT 1 FROM rol_permisos rp JOIN permisos p ON p.id_permiso = rp.id_permiso WHERE rp.id_rol = u.id_rol AND p.codigo = 'pagos.verificar') ORDER BY u.id_usuario ASC LIMIT 100", { bind: { rol: ROL_ADMINISTRADOR }, type: 'SELECT', transaction, logging: false });
      return filas.map((fila) => String(fila.id_usuario));
    }, 'lectura_fallida');
  }

  // Comprueba con FOR SHARE que el producto exista y siga activo en una categoría activa; NO lee el precio (DP-35 = S1).
  async function bloquearProductoActivo(idProducto, transaction) {
    // Exige un identificador canónico y la transacción.
    if (!esIdentificadorValido(idProducto)) throw new ErrorPedidoRepository('entrada_invalida');
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Bloqueo compartido de la fila del producto; solo se piden las columnas necesarias para validar existencia y categoría.
      const producto = await productoModel.findOne({ attributes: ['id_producto', 'id_categoria'], where: { id_producto: idProducto, activo: true }, lock: transaction.LOCK?.SHARE, transaction, raw: true, logging: false });
      // Un producto inexistente o inactivo no se puede registrar.
      if (producto === null) return false;
      // La categoría se lee sin bloqueo, riesgo residual aceptado en el contrato.
      const categoria = await categoriaModel.findOne({ attributes: ['id_categoria'], where: { id_categoria: producto.id_categoria, activo: true }, transaction, raw: true, logging: false });
      // La categoría debe existir y estar activa.
      return categoria !== null;
    }, 'lectura_fallida');
  }

  // Inserta el pedido y devuelve su identificador; la clave duplicada de codigo se informa con un código propio.
  async function crearPedido(datos, transaction) {
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Inserta con una lista explícita de columnas para no escribir nada más.
    return ejecutar(async () => {
      // Crea la fila del pedido.
      const fila = await pedidoModel.create(datos, { fields: ['id_usuario', 'id_direccion', 'codigo', 'estado', 'modalidad_entrega', 'subtotal', 'costo_entrega', 'total', 'observaciones', 'fecha_pedido', 'created_at', 'updated_at'], transaction, logging: false });
      // Entrega el identificador generado como texto.
      return String(fila.id_pedido);
    }, 'escritura_fallida', true);
  }

  // Inserta las líneas del pedido con el precio cotizado y congelado.
  async function crearDetalles(filas, transaction) {
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Inserta línea por línea en el orden recibido.
    return ejecutar(async () => {
      // Recorre las líneas.
      for (const fila of filas) {
        // Inserta una línea con columnas explícitas.
        await pedidoDetalleModel.create(fila, { fields: ['id_pedido', 'id_producto', 'cantidad', 'precio_unitario', 'subtotal', ...(Object.hasOwn(fila, 'iva_tarifa') && Object.hasOwn(fila, 'iva_monto') ? ['iva_tarifa', 'iva_monto'] : []), 'created_at', 'updated_at'], transaction, logging: false });
      }
    }, 'escritura_fallida');
  }

  // Inserta el pago del pedido (efectivo, pendiente, monto = total).
  async function crearPago(datos, transaction) {
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Inserta con columnas explícitas.
    return ejecutar(async () => {
      // Crea la fila del pago; id_venta queda NULL por el CHECK de exclusión.
      await pagoModel.create(datos, { fields: ['id_pedido', 'metodo', 'monto', 'estado', 'created_at', 'updated_at'], transaction, logging: false });
    }, 'escritura_fallida');
  }

  async function crearPagoBancaMovil(datos, transaction) {
    exigirModelo(pagoModel, 'create');
    exigirTransaccion(transaction);
    return ejecutar(async () => {
      const fila = await pagoModel.create(datos, { fields: ['id_pedido', 'metodo', 'monto', 'estado', 'referencia', 'created_at', 'updated_at'], transaction, logging: false });
      const id = String(fila.id_pago);
      if (!esIdentificadorValido(id)) throw new ErrorPedidoRepository('fila_inconsistente');
      return id;
    }, 'escritura_fallida');
  }

  async function crearComprobante(datos, transaction) {
    exigirModelo(comprobantePagoModel, 'create');
    exigirTransaccion(transaction);
    return ejecutar(async () => {
      await comprobantePagoModel.create(datos, { fields: ['id_pago', 'archivo_url', 'tipo_archivo', 'fecha_carga', 'created_at', 'updated_at'], transaction, logging: false });
    }, 'escritura_fallida');
  }

  // Inserta la fila del historial de estados.
  async function crearHistorial(datos, transaction) {
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Inserta con columnas explícitas.
    return ejecutar(async () => {
      // Crea la fila del historial.
      await historialEstadoPedidoModel.create(datos, { fields: ['id_pedido', 'id_usuario', 'estado_anterior', 'estado_nuevo', 'motivo', 'fecha_cambio', 'created_at', 'updated_at'], transaction, logging: false });
    }, 'escritura_fallida');
  }

  // Inserta una fila de auditoría.
  async function crearAuditoria(datos, transaction) {
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Inserta con columnas explícitas.
    return ejecutar(async () => {
      // Crea la fila de auditoría.
      await auditoriaModel.create(datos, { fields: ['id_usuario', 'accion', 'entidad', 'id_registro', 'fecha', 'detalle', 'created_at', 'updated_at'], transaction, logging: false });
    }, 'escritura_fallida');
  }

  // Inserta las notificaciones persistidas, una por destinatario.
  async function crearNotificaciones(filas, transaction) {
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Inserta fila por fila.
    return ejecutar(async () => {
      // Recorre las notificaciones.
      for (const fila of filas) {
        // Inserta una notificación con columnas explícitas.
        await notificacionModel.create(fila, { fields: ['id_usuario', 'titulo', 'mensaje', 'tipo', 'leida', 'fecha', 'created_at', 'updated_at'], transaction, logging: false });
      }
    }, 'escritura_fallida');
  }

  // ---- TSK-088 (E8): operaciones de la confirmación del pedido; todas exigen la transacción del servicio. ----

  // Estados del pedido admitidos en la transición condicionada (ENUM aprobado).
  const ESTADOS_PEDIDO = ['pendiente', 'confirmado', 'en_preparacion', 'preparado', 'entregado', 'cancelado'];

  // Devuelve el modo de bloqueo exclusivo de la transacción; sin él una lectura-escritura no sería segura y se rechaza.
  function bloqueoExclusivo(transaction) {
    // Sequelize expone LOCK.UPDATE en la transacción; su ausencia deja la lectura sin bloqueo.
    const bloqueo = transaction.LOCK?.UPDATE;
    // Falla cerrado en lugar de continuar sin bloqueo.
    if (bloqueo === undefined) throw new ErrorPedidoRepository('bloqueo_no_disponible');
    // Entrega el modo de bloqueo.
    return bloqueo;
  }

  // Exige que un modelo opcional haya sido inyectado antes de usarlo.
  function exigirModelo(modelo, ...operaciones) {
    // Un modelo ausente o sin las operaciones necesarias es un error de composición.
    if (modelo === undefined || modelo === null || !operaciones.every((nombre) => typeof modelo[nombre] === 'function')) throw new ErrorPedidoRepository('no_configurado');
  }

  // Lee y bloquea con FOR UPDATE la fila del pedido; devuelve null si no existe.
  async function bloquearPedido(idPedido, transaction) {
    // El identificador debe ser un BIGINT canónico en texto.
    if (!esIdentificadorValido(idPedido)) throw new ErrorPedidoRepository('entrada_invalida');
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Obtiene el modo de bloqueo exclusivo.
    const bloqueo = bloqueoExclusivo(transaction);
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee solo las columnas necesarias para decidir y responder.
      const fila = await pedidoModel.findOne({ attributes: ['id_pedido', 'id_usuario', 'id_direccion', 'codigo', 'estado', 'modalidad_entrega', 'subtotal', 'costo_entrega', 'total', 'observaciones', 'fecha_pedido'], where: { id_pedido: idPedido }, lock: bloqueo, transaction, raw: true, logging: false });
      // Sin fila no existe el pedido.
      if (fila === null) return null;
      // Convierte y valida la fila.
      return { id_pedido: String(fila.id_pedido), id_usuario: String(fila.id_usuario), id_direccion: fila.id_direccion === null ? null : String(fila.id_direccion), codigo: fila.codigo, estado: fila.estado, modalidad_entrega: fila.modalidad_entrega, subtotal: aImporte(fila.subtotal), costo_entrega: aImporte(fila.costo_entrega), total: aImporte(fila.total), observaciones: fila.observaciones ?? null, fecha_pedido: fila.fecha_pedido };
    }, 'lectura_fallida');
  }

  // Lee el pago del pedido dentro de la transacción; con bloquear=true lo bloquea con FOR UPDATE. Devuelve null si no existe.
  async function leerPagoPedido(idPedido, transaction, bloquear = false) {
    // El identificador debe ser un BIGINT canónico en texto.
    if (!esIdentificadorValido(idPedido)) throw new ErrorPedidoRepository('entrada_invalida');
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Solo pide el bloqueo cuando se va a decidir con el pago.
    const bloqueo = bloquear ? bloqueoExclusivo(transaction) : undefined;
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee solo el método, el estado y el monto.
      const fila = await pagoModel.findOne({ attributes: ['metodo', 'estado', 'monto'], where: { id_pedido: idPedido }, lock: bloqueo, transaction, raw: true, logging: false });
      // Sin fila no hay pago.
      if (fila === null) return null;
      // Entrega el pago con el monto de dos decimales.
      return { metodo: fila.metodo, estado: fila.estado, monto: aImporte(fila.monto) };
    }, 'lectura_fallida');
  }

  // Lee las líneas del pedido dentro de la transacción, en el orden en que se insertaron.
  async function leerDetallesPedido(idPedido, transaction) {
    // El identificador debe ser un BIGINT canónico en texto.
    if (!esIdentificadorValido(idPedido)) throw new ErrorPedidoRepository('entrada_invalida');
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee las columnas de cada línea.
      const filas = await pedidoDetalleModel.findAll({ attributes: ['id_producto', 'cantidad', 'precio_unitario', 'subtotal'], where: { id_pedido: idPedido }, order: [['id_detalle_pedido', 'ASC']], transaction, raw: true, logging: false });
      // Convierte cada línea con identificadores como texto e importes de dos decimales.
      return filas.map((fila) => ({ id_producto: String(fila.id_producto), cantidad: Number(fila.cantidad), precio_unitario: aImporte(fila.precio_unitario), subtotal: aImporte(fila.subtotal) }));
    }, 'lectura_fallida');
  }

  // Indica si el producto sigue activo en una categoría activa, con lectura sin bloqueo dentro de la transacción.
  async function leerProductoActivo(idProducto, transaction) {
    // El identificador debe ser un BIGINT canónico en texto.
    if (!esIdentificadorValido(idProducto)) throw new ErrorPedidoRepository('entrada_invalida');
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee solo la columna de categoría; el precio no interviene en la confirmación.
      const producto = await productoModel.findOne({ attributes: ['id_producto', 'id_categoria'], where: { id_producto: idProducto, activo: true }, transaction, raw: true, logging: false });
      // Un producto inexistente o inactivo no se puede confirmar.
      if (producto === null) return false;
      // La categoría debe existir y estar activa.
      const categoria = await categoriaModel.findOne({ attributes: ['id_categoria'], where: { id_categoria: producto.id_categoria, activo: true }, transaction, raw: true, logging: false });
      // Entrega el resultado.
      return categoria !== null;
    }, 'lectura_fallida');
  }

  // Bloquea con FOR UPDATE la fila de inventario del producto y devuelve su stock actual; null si no existe.
  async function bloquearInventario(idProducto, transaction) {
    // Exige el modelo opcional de inventarios.
    exigirModelo(inventarioModel, 'findOne');
    // El identificador debe ser un BIGINT canónico en texto.
    if (!esIdentificadorValido(idProducto)) throw new ErrorPedidoRepository('entrada_invalida');
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Obtiene el modo de bloqueo exclusivo.
    const bloqueo = bloqueoExclusivo(transaction);
    // Ejecuta la lectura protegida.
    return ejecutar(async () => {
      // Lee solo el stock actual.
      const fila = await inventarioModel.findOne({ attributes: ['stock_actual'], where: { id_producto: idProducto }, lock: bloqueo, transaction, raw: true, logging: false });
      // Sin fila no hay inventario.
      if (fila === null) return null;
      // El stock debe ser un entero no negativo; otra cosa es una lectura inconsistente.
      if (!Number.isSafeInteger(Number(fila.stock_actual)) || Number(fila.stock_actual) < 0) throw new ErrorPedidoRepository('fila_inconsistente');
      // Entrega el stock como número.
      return Number(fila.stock_actual);
    }, 'lectura_fallida');
  }

  async function leerStockProducto(idProducto, transaction) {
    exigirModelo(inventarioModel, 'findOne');
    if (!esIdentificadorValido(idProducto)) throw new ErrorPedidoRepository('entrada_invalida');
    exigirTransaccion(transaction);
    return ejecutar(async () => {
      const fila = await inventarioModel.findOne({ attributes: ['stock_actual'], where: { id_producto: idProducto }, transaction, raw: true, logging: false });
      if (fila === null) return null;
      if (!Number.isSafeInteger(Number(fila.stock_actual)) || Number(fila.stock_actual) < 0) throw new ErrorPedidoRepository('fila_inconsistente');
      return Number(fila.stock_actual);
    }, 'lectura_fallida');
  }

  // Descuenta unidades con UPDATE condicionado (stock_actual >= cantidad) y devuelve el número de filas afectadas.
  async function descontarStock(idProducto, cantidad, fecha, transaction) {
    // Exige el modelo opcional de inventarios y las dos piezas de Sequelize inyectadas.
    exigirModelo(inventarioModel, 'update');
    // Sin el literal o el operador no se puede construir el UPDATE condicionado.
    if (typeof crearLiteral !== 'function' || operadorMayorOIgual === undefined) throw new ErrorPedidoRepository('no_configurado');
    // El identificador debe ser un BIGINT canónico en texto y la cantidad un entero positivo.
    if (!esIdentificadorValido(idProducto) || !Number.isSafeInteger(cantidad) || cantidad < 1) throw new ErrorPedidoRepository('entrada_invalida');
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Ejecuta la escritura protegida.
    return ejecutar(async () => {
      // El literal se construye solo con un entero validado, nunca con texto de la solicitud.
      const resultado = await inventarioModel.update({ stock_actual: crearLiteral(`stock_actual - ${cantidad}`), updated_at: fecha }, { where: { id_producto: idProducto, stock_actual: { [operadorMayorOIgual]: cantidad } }, transaction, logging: false });
      // MySQL devuelve [filasAfectadas].
      return Array.isArray(resultado) ? Number(resultado[0]) : Number(resultado);
    }, 'escritura_fallida');
  }

  // Cambia el estado del pedido solo si sigue en el estado esperado y devuelve las filas afectadas.
  async function actualizarEstadoPedido(idPedido, desde, hacia, fecha, transaction) {
    // El identificador debe ser un BIGINT canónico y ambos estados del ENUM aprobado.
    if (!esIdentificadorValido(idPedido) || !ESTADOS_PEDIDO.includes(desde) || !ESTADOS_PEDIDO.includes(hacia)) throw new ErrorPedidoRepository('entrada_invalida');
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Ejecuta la escritura protegida.
    return ejecutar(async () => {
      // UPDATE condicionado por el estado previo.
      const resultado = await pedidoModel.update({ estado: hacia, updated_at: fecha }, { where: { id_pedido: idPedido, estado: desde }, transaction, logging: false });
      // MySQL devuelve [filasAfectadas].
      return Array.isArray(resultado) ? Number(resultado[0]) : Number(resultado);
    }, 'escritura_fallida');
  }

  // Inserta los movimientos de inventario, uno por producto.
  async function crearMovimientos(filas, transaction) {
    // Exige el modelo opcional de movimientos.
    exigirModelo(movimientoModel, 'create');
    // Exige la transacción del registro.
    exigirTransaccion(transaction);
    // Inserta fila por fila.
    return ejecutar(async () => {
      // Recorre los movimientos.
      for (const fila of filas) {
        // Inserta con columnas explícitas del SQL aprobado.
        await movimientoModel.create(fila, { fields: ['id_producto', 'id_usuario', 'tipo', 'cantidad_cambio', 'motivo', 'referencia_tipo', 'referencia_id', 'fecha', 'created_at', 'updated_at'], transaction, logging: false });
      }
    }, 'escritura_fallida');
  }

  async function leerCostoProducto(idProducto, transaction) {
    if (!esIdentificadorValido(idProducto)) throw new ErrorPedidoRepository('entrada_invalida');
    exigirTransaccion(transaction);
    return ejecutar(async () => {
      const fila = await productoModel.findOne({ attributes: ['costo_adquisicion'], where: { id_producto: idProducto }, lock: transaction.LOCK?.SHARE, transaction, raw: true, logging: false });
      if (fila === null || fila.costo_adquisicion === null || fila.costo_adquisicion === undefined) return null;
      return aImporte(fila.costo_adquisicion);
    }, 'lectura_fallida');
  }

  async function fijarCostoDetalle({ idPedido, idProducto, costo, fecha } = {}, transaction) {
    exigirModelo(pedidoDetalleModel, 'update');
    if (!esIdentificadorValido(idPedido) || !esIdentificadorValido(idProducto) || typeof costo !== 'string' || !/^[0-9]{1,10}\.[0-9]{2}$/.test(costo) || !(fecha instanceof Date)) throw new ErrorPedidoRepository('entrada_invalida');
    exigirTransaccion(transaction);
    return ejecutar(async () => {
      const resultado = await pedidoDetalleModel.update({ costo_unitario: costo, updated_at: fecha }, { where: { id_pedido: idPedido, id_producto: idProducto }, transaction, logging: false });
      return Array.isArray(resultado) ? Number(resultado[0]) : Number(resultado);
    }, 'escritura_fallida');
  }

  // Expone únicamente estas operaciones en un objeto congelado.
  return Object.freeze({ buscarPorCodigo, leerTelefonoUsuario, leerConfiguracionNegocio, listarAdministradoresActivos, listarVerificadoresPagos, bloquearProductoActivo, crearPedido, crearDetalles, crearPago, crearPagoBancaMovil, crearComprobante, crearHistorial, crearAuditoria, crearNotificaciones, bloquearPedido, leerPagoPedido, leerDetallesPedido, leerProductoActivo, bloquearInventario, leerStockProducto, descontarStock, actualizarEstadoPedido, crearMovimientos, leerCostoProducto, fijarCostoDetalle });
}
