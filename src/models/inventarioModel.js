// TSK-046, capa models. Describe la tabla inventarios del SQL oficial (DERCAS 7.4.3) sin modificar el esquema.
// El catálogo solo la lee: este archivo no contiene ninguna operación sobre existencias.

// Define el modelo Inventario con la instancia sequelize y el catálogo DataTypes recibidos.
export function definirInventarioModel(sequelize, DataTypes) {
  // Registra el modelo y lo devuelve; definirlo no crea ni altera tablas.
  return sequelize.define('Inventario', {
    // Clave primaria BIGINT autoincremental del registro de inventario.
    id_inventario: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Producto referenciado; la unicidad garantiza un solo inventario por producto.
    id_producto: { type: DataTypes.BIGINT, allowNull: false, unique: true },
    // Existencias actuales; el CHECK que impide negativos vive en MySQL.
    stock_actual: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    // Umbral de alerta de existencias, que no decide la disponibilidad pública.
    stock_minimo: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    // Fecha de creación opcional, sin gestión automática.
    created_at: { type: DataTypes.DATE, allowNull: true },
    // Fecha de actualización opcional, sin gestión automática.
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, { // Opciones que vinculan el modelo con la tabla existente.
    // Usa el nombre exacto de la tabla aprobada.
    tableName: 'inventarios',
    // Impide que Sequelize derive otro nombre de tabla.
    freezeTableName: true,
    // Evita columnas o valores de fecha que el SQL no define.
    timestamps: false
  });
}
