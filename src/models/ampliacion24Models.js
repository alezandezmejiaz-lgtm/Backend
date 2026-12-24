export function definirModelos24Tablas({ sequelize, DataTypes, productoModel, movimientoModel, usuarioModel } = {}) {
  if (typeof sequelize?.define !== 'function' || !DataTypes || typeof productoModel?.belongsTo !== 'function' || typeof movimientoModel?.hasOne !== 'function' || typeof usuarioModel?.belongsTo !== 'function') throw new TypeError('Dependencias de modelos incompletas.');

  const opciones = (tableName) => ({ tableName, freezeTableName: true, timestamps: false });
  const referencia = (alias, clave, destino) => ({ as: alias, foreignKey: clave, targetKey: destino, onDelete: 'NO ACTION', onUpdate: 'NO ACTION' });

  const tarifaIvaModel = sequelize.define('TarifaIva', {
    id_tarifa_iva: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    tarifa: { type: DataTypes.DECIMAL(5, 2), allowNull: false },
    vigente_desde: { type: DataTypes.DATEONLY, allowNull: false, unique: true },
    descripcion: { type: DataTypes.STRING(150), allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: true },
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, opciones('tarifas_iva'));

  const perdidaInventarioModel = sequelize.define('PerdidaInventario', {
    id_perdida: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    id_movimiento: { type: DataTypes.BIGINT, allowNull: false, unique: true },
    id_producto: { type: DataTypes.BIGINT, allowNull: false },
    id_usuario: { type: DataTypes.BIGINT, allowNull: false },
    causa: { type: DataTypes.STRING(20), allowNull: false },
    cantidad: { type: DataTypes.INTEGER, allowNull: false },
    costo_unitario: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    valor_perdida: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    observacion: { type: DataTypes.STRING(255), allowNull: true },
    fecha: { type: DataTypes.DATE, allowNull: false },
    created_at: { type: DataTypes.DATE, allowNull: true },
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, opciones('perdidas_inventario'));

  const gastoOperativoModel = sequelize.define('GastoOperativo', {
    id_gasto: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    tipo: { type: DataTypes.STRING(20), allowNull: false },
    periodo_inicio: { type: DataTypes.DATEONLY, allowNull: false },
    periodo_fin: { type: DataTypes.DATEONLY, allowNull: false },
    monto: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    descripcion: { type: DataTypes.STRING(255), allowNull: true },
    id_usuario: { type: DataTypes.BIGINT, allowNull: false },
    fecha_registro: { type: DataTypes.DATE, allowNull: false },
    created_at: { type: DataTypes.DATE, allowNull: true },
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, opciones('gastos_operativos'));

  const ventaModel = sequelize.define('Venta', {
    id_venta: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    id_pedido: { type: DataTypes.BIGINT, allowNull: true, unique: true },
    id_usuario_registro: { type: DataTypes.BIGINT, allowNull: false },
    numero_venta: { type: DataTypes.STRING(40), allowNull: false, unique: true },
    fecha: { type: DataTypes.DATE, allowNull: false },
    total: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    estado: { type: DataTypes.ENUM('registrada', 'anulada'), allowNull: false, defaultValue: 'registrada' },
    created_at: { type: DataTypes.DATE, allowNull: true },
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, opciones('ventas'));

  const ventaDetalleModel = sequelize.define('VentaDetalle', {
    id_detalle_venta: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    id_venta: { type: DataTypes.BIGINT, allowNull: false },
    id_producto: { type: DataTypes.BIGINT, allowNull: false },
    cantidad: { type: DataTypes.INTEGER, allowNull: false },
    precio_unitario: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    subtotal: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    costo_unitario: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    iva_tarifa: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
    iva_monto: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: true },
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, opciones('venta_detalles'));

  perdidaInventarioModel.belongsTo(movimientoModel, referencia('movimiento', 'id_movimiento', 'id_movimiento'));
  movimientoModel.hasOne(perdidaInventarioModel, { as: 'perdida', foreignKey: 'id_movimiento', sourceKey: 'id_movimiento', onDelete: 'NO ACTION', onUpdate: 'NO ACTION' });
  perdidaInventarioModel.belongsTo(productoModel, referencia('producto', 'id_producto', 'id_producto'));
  perdidaInventarioModel.belongsTo(usuarioModel, referencia('usuario', 'id_usuario', 'id_usuario'));
  gastoOperativoModel.belongsTo(usuarioModel, referencia('usuario', 'id_usuario', 'id_usuario'));
  ventaModel.belongsTo(usuarioModel, referencia('registrador', 'id_usuario_registro', 'id_usuario'));
  ventaDetalleModel.belongsTo(ventaModel, referencia('venta', 'id_venta', 'id_venta'));
  ventaModel.hasMany(ventaDetalleModel, { as: 'detalles', foreignKey: 'id_venta', sourceKey: 'id_venta', onDelete: 'NO ACTION', onUpdate: 'NO ACTION' });
  ventaDetalleModel.belongsTo(productoModel, referencia('producto', 'id_producto', 'id_producto'));

  return Object.freeze({ tarifaIvaModel, perdidaInventarioModel, gastoOperativoModel, ventaModel, ventaDetalleModel });
}
