export function definirModelosSoporte({ sequelize, DataTypes, usuarioModel, pedidoModel } = {}) {
  if (typeof sequelize?.define !== 'function' || !DataTypes || typeof usuarioModel?.belongsTo !== 'function' || typeof pedidoModel?.belongsTo !== 'function') throw new TypeError('Dependencias de modelos de soporte incompletas.');

  const opciones = (tableName) => ({ tableName, freezeTableName: true, timestamps: false });
  const referencia = (alias, clave, destino) => ({ as: alias, foreignKey: clave, targetKey: destino, onDelete: 'NO ACTION', onUpdate: 'NO ACTION' });

  const solicitudSoporteModel = sequelize.define('SolicitudSoporte', {
    id_solicitud: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    id_usuario: { type: DataTypes.BIGINT, allowNull: false },
    id_pedido: { type: DataTypes.BIGINT, allowNull: true },
    asunto: { type: DataTypes.STRING(150), allowNull: false },
    descripcion: { type: DataTypes.TEXT, allowNull: false },
    estado: { type: DataTypes.ENUM('pendiente', 'en_atencion', 'resuelta'), allowNull: false, defaultValue: 'pendiente' },
    id_asignado: { type: DataTypes.BIGINT, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: true },
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, opciones('solicitudes_soporte'));

  const respuestaSoporteModel = sequelize.define('RespuestaSoporte', {
    id_respuesta: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    id_solicitud: { type: DataTypes.BIGINT, allowNull: false },
    id_usuario: { type: DataTypes.BIGINT, allowNull: false },
    mensaje: { type: DataTypes.TEXT, allowNull: false },
    fecha: { type: DataTypes.DATE, allowNull: false },
    created_at: { type: DataTypes.DATE, allowNull: true },
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, opciones('respuestas_soporte'));

  solicitudSoporteModel.belongsTo(usuarioModel, referencia('titular', 'id_usuario', 'id_usuario'));
  solicitudSoporteModel.belongsTo(usuarioModel, referencia('asignado', 'id_asignado', 'id_usuario'));
  solicitudSoporteModel.belongsTo(pedidoModel, referencia('pedido', 'id_pedido', 'id_pedido'));
  solicitudSoporteModel.hasMany(respuestaSoporteModel, { as: 'respuestas', foreignKey: 'id_solicitud', sourceKey: 'id_solicitud', onDelete: 'NO ACTION', onUpdate: 'NO ACTION' });
  respuestaSoporteModel.belongsTo(solicitudSoporteModel, referencia('solicitud', 'id_solicitud', 'id_solicitud'));
  respuestaSoporteModel.belongsTo(usuarioModel, referencia('autor', 'id_usuario', 'id_usuario'));

  return Object.freeze({ solicitudSoporteModel, respuestaSoporteModel });
}
