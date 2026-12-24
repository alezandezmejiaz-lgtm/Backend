export function definirComprobantePagoModel(sequelize, DataTypes) {
  return sequelize.define('ComprobantePago', {
    id_comprobante: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    id_pago: { type: DataTypes.BIGINT, allowNull: false },
    archivo_url: { type: DataTypes.STRING(500), allowNull: false },
    tipo_archivo: { type: DataTypes.STRING(50), allowNull: true },
    fecha_carga: { type: DataTypes.DATE, allowNull: false },
    created_at: { type: DataTypes.DATE, allowNull: true },
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, { tableName: 'comprobantes_pago', freezeTableName: true, timestamps: false });
}
