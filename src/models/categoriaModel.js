// TSK-046, capa models. Describe la tabla categorias del SQL oficial (DERCAS 7.4.3) sin modificar el esquema.
// No importa Sequelize ni abre conexiones: recibe la instancia y los tipos.

// Define el modelo Categoria con la instancia sequelize y el catálogo DataTypes recibidos.
export function definirCategoriaModel(sequelize, DataTypes) {
  // Registra el modelo y lo devuelve; definirlo no crea ni altera tablas.
  return sequelize.define('Categoria', {
    // Clave primaria BIGINT autoincremental que identifica cada categoría.
    id_categoria: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Nombre obligatorio y único de hasta 100 caracteres.
    nombre: { type: DataTypes.STRING(100), allowNull: false, unique: true },
    // Descripción opcional en una columna TEXT.
    descripcion: { type: DataTypes.TEXT, allowNull: true },
    // Dirección opcional de la imagen, de hasta 500 caracteres.
    imagen_url: { type: DataTypes.STRING(500), allowNull: true },
    // Indicador obligatorio de visibilidad con el mismo valor por defecto del SQL.
    activo: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    // Fecha de creación opcional, sin gestión automática.
    created_at: { type: DataTypes.DATE, allowNull: true },
    // Fecha de actualización opcional, sin gestión automática.
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, { // Opciones que vinculan el modelo con la tabla existente.
    // Usa el nombre exacto de la tabla aprobada.
    tableName: 'categorias',
    // Impide que Sequelize derive otro nombre de tabla.
    freezeTableName: true,
    // Evita columnas o valores de fecha que el SQL no define.
    timestamps: false
  });
}
