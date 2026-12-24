// TSK-046, capa models. Describe la tabla productos del SQL oficial (DERCAS 7.4.3) sin modificar el esquema.
// No importa Sequelize ni abre conexiones: recibe la instancia y los tipos.

// Define el modelo Producto con la instancia sequelize y el catálogo DataTypes recibidos.
export function definirProductoModel(sequelize, DataTypes) {
  // Registra el modelo y lo devuelve; definirlo no crea ni altera tablas.
  return sequelize.define('Producto', {
    // Clave primaria BIGINT autoincremental que identifica cada producto.
    id_producto: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Referencia obligatoria a la categoría del producto.
    id_categoria: { type: DataTypes.BIGINT, allowNull: false },
    // Nombre comercial obligatorio de hasta 150 caracteres.
    nombre: { type: DataTypes.STRING(150), allowNull: false },
    // Descripción opcional en una columna TEXT.
    descripcion: { type: DataTypes.TEXT, allowNull: true },
    // Marca opcional de hasta 100 caracteres.
    marca: { type: DataTypes.STRING(100), allowNull: true },
    // Presentación o tamaño opcional (RF-026).
    presentacion: { type: DataTypes.STRING(100), allowNull: true },
    // Precio obligatorio con dos decimales exactos; el CHECK de no negatividad vive en MySQL.
    precio: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    // Dirección opcional de la fotografía (RF-022).
    imagen_url: { type: DataTypes.STRING(500), allowNull: true },
    // Indicador obligatorio de visibilidad con el mismo valor por defecto del SQL.
    activo: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    costo_adquisicion: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    procedencia: { type: DataTypes.STRING(100), allowNull: true },
    // Fecha de creación opcional, sin gestión automática.
    created_at: { type: DataTypes.DATE, allowNull: true },
    // Fecha de actualización opcional, sin gestión automática.
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, { // Opciones que vinculan el modelo con la tabla existente.
    // Usa el nombre exacto de la tabla aprobada.
    tableName: 'productos',
    // Impide que Sequelize derive otro nombre de tabla.
    freezeTableName: true,
    // Evita columnas o valores de fecha que el SQL no define.
    timestamps: false
  });
}
