// TSK-087 (4.2.2, incremento 2), capa models. Describe las tablas pedidos, pedido_detalles, pagos, historial_estados_pedido,
// notificaciones y configuracion_negocio del SQL oficial (DERCAS 7.4.3) sin crear ni alterar nada: mismas columnas, tipos y ENUM.
// No abre conexiones, no sincroniza ni migra: recibe la instancia de Sequelize y su catálogo de tipos.

// Recibe la instancia y los tipos y entrega los seis modelos que usa el repositorio de pedidos.
export function definirModelosPedido({ sequelize, DataTypes } = {}) { // El objeto vacío por defecto lleva al error controlado.
  // Comprueba que existan la operación define y el catálogo de tipos antes de definir nada.
  if (typeof sequelize?.define !== 'function' || !DataTypes) {
    // Detiene una composición incompleta sin incluir lo recibido en el mensaje.
    throw new TypeError('Dependencias de modelos incompletas.');
  }

  // Opciones comunes: nombre exacto de tabla, sin pluralizar y sin marcas automáticas que el SQL no define.
  const opciones = (tableName) => ({ tableName, freezeTableName: true, timestamps: false });

  // Tabla pedidos (DERCAS 7.4.3, tabla 10 de 21).
  const pedidoModel = sequelize.define('Pedido', {
    // Clave primaria BIGINT autoincremental generada por MySQL.
    id_pedido: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Titular del pedido; siempre sale del JWT.
    id_usuario: { type: DataTypes.BIGINT, allowNull: false },
    // Dirección de entrega; NULL en retiro.
    id_direccion: { type: DataTypes.BIGINT, allowNull: true },
    // Código único del pedido, derivado por HMAC de la cotización; VARCHAR(40) UNIQUE.
    codigo: { type: DataTypes.STRING(40), allowNull: false, unique: true },
    // Estado del pedido con los seis valores del ENUM aprobado.
    estado: { type: DataTypes.ENUM('pendiente', 'confirmado', 'en_preparacion', 'preparado', 'entregado', 'cancelado'), allowNull: false, defaultValue: 'pendiente' },
    // Modalidad de entrega con los dos valores del ENUM aprobado.
    modalidad_entrega: { type: DataTypes.ENUM('retiro', 'domicilio'), allowNull: false },
    // Subtotal como DECIMAL(12,2).
    subtotal: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    // Costo de entrega como DECIMAL(12,2), cero por defecto.
    costo_entrega: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    // Total como DECIMAL(12,2).
    total: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    // Observaciones del cliente, texto libre opcional.
    observaciones: { type: DataTypes.TEXT, allowNull: true },
    // Momento del registro, sin valor por defecto en la base.
    fecha_pedido: { type: DataTypes.DATE, allowNull: false },
    // Marca de creación, sin valor automático.
    created_at: { type: DataTypes.DATE, allowNull: true },
    // Marca de actualización, sin valor automático.
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, opciones('pedidos'));

  // Tabla pedido_detalles (tabla 11 de 21).
  const pedidoDetalleModel = sequelize.define('PedidoDetalle', {
    // Clave primaria BIGINT autoincremental.
    id_detalle_pedido: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Pedido al que pertenece la línea.
    id_pedido: { type: DataTypes.BIGINT, allowNull: false },
    // Producto de la línea.
    id_producto: { type: DataTypes.BIGINT, allowNull: false },
    // Cantidad mayor que cero (CHECK en la base).
    cantidad: { type: DataTypes.INTEGER, allowNull: false },
    // Precio unitario cotizado y congelado.
    precio_unitario: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    // Subtotal de la línea.
    subtotal: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    costo_unitario: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    iva_tarifa: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
    iva_monto: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    // Marca de creación.
    created_at: { type: DataTypes.DATE, allowNull: true },
    // Marca de actualización.
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, opciones('pedido_detalles'));

  // Tabla pagos (tabla 14 de 21).
  const pagoModel = sequelize.define('Pago', {
    // Clave primaria BIGINT autoincremental.
    id_pago: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Pedido del pago; exactamente uno de id_pedido e id_venta es no nulo (CHECK en la base).
    id_pedido: { type: DataTypes.BIGINT, allowNull: true },
    // Venta del pago; NULL mientras el pago pertenece al pedido.
    id_venta: { type: DataTypes.BIGINT, allowNull: true },
    // Método de pago con los dos valores del ENUM aprobado.
    metodo: { type: DataTypes.ENUM('efectivo', 'banca_movil'), allowNull: false },
    // Monto mayor que cero (CHECK en la base).
    monto: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    // Estado del pago con los cuatro valores del ENUM aprobado.
    estado: { type: DataTypes.ENUM('pendiente', 'en_verificacion', 'confirmado', 'rechazado'), allowNull: false, defaultValue: 'pendiente' },
    // Referencia de la transferencia; solo banca móvil.
    referencia: { type: DataTypes.STRING(100), allowNull: true },
    // Momento en que se confirma el pago.
    fecha_pago: { type: DataTypes.DATE, allowNull: true },
    // Administrador que verifica o cobra.
    id_verificador: { type: DataTypes.BIGINT, allowNull: true },
    // Marca de creación.
    created_at: { type: DataTypes.DATE, allowNull: true },
    // Marca de actualización.
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, opciones('pagos'));

  // Tabla historial_estados_pedido (tabla 16 de 21).
  const historialEstadoPedidoModel = sequelize.define('HistorialEstadoPedido', {
    // Clave primaria BIGINT autoincremental.
    id_historial: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Pedido cuyo estado cambia.
    id_pedido: { type: DataTypes.BIGINT, allowNull: false },
    // Actor del cambio.
    id_usuario: { type: DataTypes.BIGINT, allowNull: true },
    // Estado anterior como texto; NULL en el alta.
    estado_anterior: { type: DataTypes.STRING(40), allowNull: true },
    // Estado nuevo como texto.
    estado_nuevo: { type: DataTypes.STRING(40), allowNull: false },
    // Motivo opcional.
    motivo: { type: DataTypes.TEXT, allowNull: true },
    // Momento del cambio.
    fecha_cambio: { type: DataTypes.DATE, allowNull: false },
    // Marca de creación.
    created_at: { type: DataTypes.DATE, allowNull: true },
    // Marca de actualización.
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, opciones('historial_estados_pedido'));

  // Tabla notificaciones (tabla 17 de 21).
  const notificacionModel = sequelize.define('Notificacion', {
    // Clave primaria BIGINT autoincremental.
    id_notificacion: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Destinatario de la notificación.
    id_usuario: { type: DataTypes.BIGINT, allowNull: false },
    // Título de hasta 150 caracteres.
    titulo: { type: DataTypes.STRING(150), allowNull: false },
    // Mensaje: solo el tipo de evento y el código del pedido, sin datos personales (RNF-082).
    mensaje: { type: DataTypes.TEXT, allowNull: false },
    // Tipo de evento de hasta 50 caracteres.
    tipo: { type: DataTypes.STRING(50), allowNull: true },
    // Indicador de lectura, falso al crearla.
    leida: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    // Momento de la notificación.
    fecha: { type: DataTypes.DATE, allowNull: false },
    // Marca de creación.
    created_at: { type: DataTypes.DATE, allowNull: true },
    // Marca de actualización.
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, opciones('notificaciones'));

  // Tabla configuracion_negocio (tabla 20 de 21); solo se lee y nunca se consulta datos_bancarios_json.
  const configuracionNegocioModel = sequelize.define('ConfiguracionNegocio', {
    // Clave primaria BIGINT autoincremental.
    id_configuracion: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Nombre comercial obligatorio.
    nombre_comercial: { type: DataTypes.STRING(150), allowNull: false },
    // Dirección del local.
    direccion: { type: DataTypes.STRING(255), allowNull: true },
    // Teléfono del local.
    telefono: { type: DataTypes.STRING(20), allowNull: true },
    // Horarios del negocio en JSON.
    horarios_json: { type: DataTypes.JSON, allowNull: true },
    // Modalidades habilitadas en JSON.
    modalidades_json: { type: DataTypes.JSON, allowNull: true },
    // Métodos de pago habilitados en JSON.
    metodos_pago_json: { type: DataTypes.JSON, allowNull: true },
    // Datos bancarios sensibles: declarados por fidelidad con la tabla, nunca consultados por este módulo.
    datos_bancarios_json: { type: DataTypes.JSON, allowNull: true },
    // Stock mínimo por defecto.
    stock_minimo_default: { type: DataTypes.INTEGER, allowNull: true },
    // Marca de creación.
    created_at: { type: DataTypes.DATE, allowNull: true },
    // Marca de actualización.
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, opciones('configuracion_negocio'));

  // Entrega los modelos en un contenedor congelado.
  return Object.freeze({ pedidoModel, pedidoDetalleModel, pagoModel, historialEstadoPedidoModel, notificacionModel, configuracionNegocioModel });
}
