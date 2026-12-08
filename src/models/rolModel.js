// TSK-045 (R2, definiciones), capa models. Describe la tabla roles del SQL oficial (DERCAS 7.4.3) sin modificar el esquema.
// No importa Sequelize ni abre conexiones: recibe la instancia y los tipos para definir el modelo.

// Define el modelo Rol a partir de la instancia sequelize y del catálogo DataTypes recibidos.
export function definirRolModel(sequelize, DataTypes) {
  // Registra el modelo y devuelve lo que entregue la instancia; definirlo no crea ni altera tablas.
  return sequelize.define('Rol', {
    // Clave primaria BIGINT con signo que la base de datos genera de forma autoincremental.
    id_rol: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Nombre del rol: VARCHAR(50) obligatorio y único; es el dato que usa la autenticación.
    nombre: { type: DataTypes.STRING(50), allowNull: false, unique: true },
    // Descripción opcional de hasta 255 caracteres.
    descripcion: { type: DataTypes.STRING(255), allowNull: true },
    // Columna DATETIME de creación; admite NULL y el modelo no le asigna ningún valor automático.
    created_at: { type: DataTypes.DATE, allowNull: true },
    // Columna DATETIME de actualización; admite NULL y el modelo no le asigna ningún valor automático.
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, { // Segundo bloque: opciones que relacionan el modelo con la tabla existente.
    // Usa el nombre exacto de la tabla del SQL.
    tableName: 'roles',
    // Impide que Sequelize derive otro nombre pluralizando el del modelo.
    freezeTableName: true,
    // Desactiva las marcas automáticas, que añadirían comportamiento no definido por el SQL.
    timestamps: false
  });
}
