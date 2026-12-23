export function definirDireccionModel(sequelize, DataTypes) {
  return sequelize.define('Direccion', {
    id_direccion: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    id_usuario: { type: DataTypes.BIGINT, allowNull: false },
    direccion: { type: DataTypes.STRING(255), allowNull: false },
    referencia: { type: DataTypes.STRING(255), allowNull: true },
    latitud: { type: DataTypes.DECIMAL(10, 8), allowNull: true },
    longitud: { type: DataTypes.DECIMAL(11, 8), allowNull: true },
    principal: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    created_at: { type: DataTypes.DATE, allowNull: true },
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, {
    tableName: 'direcciones',
    freezeTableName: true,
    timestamps: false
  });
}
