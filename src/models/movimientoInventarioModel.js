// Define el modelo de la tabla existente movimientos_inventario, sin crearla ni alterarla.
export function definirMovimientoInventarioModel(sequelize, DataTypes) {
  // Declara las columnas que la carga de datos de prueba escribe.
  return sequelize.define('MovimientoInventario', {
    // Clave primaria autogenerada por MySQL.
    id_movimiento: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Producto afectado por el movimiento.
    id_producto: { type: DataTypes.BIGINT, allowNull: false },
    // Usuario responsable; queda vacio en la carga tecnica.
    id_usuario: { type: DataTypes.BIGINT, allowNull: true },
    // Tipo de movimiento segun el ENUM aprobado.
    tipo: { type: DataTypes.ENUM('entrada', 'salida', 'ajuste', 'venta', 'reversion'), allowNull: false },
    // Unidades que cambian, distintas de cero.
    cantidad_cambio: { type: DataTypes.INTEGER, allowNull: false },
    // Explicacion legible del movimiento.
    motivo: { type: DataTypes.STRING(255), allowNull: true },
    // Momento en que ocurre el movimiento.
    fecha: { type: DataTypes.DATE, allowNull: false },
    // Marca de creacion del registro.
    created_at: { type: DataTypes.DATE, allowNull: true },
  }, {
    // Vincula el modelo con la tabla existente sin marcas automaticas.
    tableName: 'movimientos_inventario', freezeTableName: true, timestamps: false,
  });
}
