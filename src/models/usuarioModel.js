// TSK-045 (R2, definiciones), capa models. Describe la tabla usuarios del SQL oficial (DERCAS 7.4.3) sin modificar el esquema.
// No importa Sequelize ni abre conexiones: recibe la instancia y los tipos para definir el modelo.

// Define el modelo Usuario a partir de la instancia sequelize y del catálogo DataTypes recibidos.
export function definirUsuarioModel(sequelize, DataTypes) {
  // Registra el modelo y devuelve lo que entregue la instancia; definirlo no crea ni altera tablas.
  return sequelize.define('Usuario', {
    // Clave primaria BIGINT con signo que la base de datos genera de forma autoincremental.
    id_usuario: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Clave foránea obligatoria hacia roles.id_rol, con el mismo tipo BIGINT con signo.
    id_rol: { type: DataTypes.BIGINT, allowNull: false },
    // Nombre completo obligatorio de hasta 150 caracteres; es un dato personal.
    nombre_completo: { type: DataTypes.STRING(150), allowNull: false },
    // Correo obligatorio y único; la comparación depende de la colación de la base de datos.
    correo: { type: DataTypes.STRING(150), allowNull: false, unique: true },
    // Teléfono opcional de hasta 20 caracteres.
    telefono: { type: DataTypes.STRING(20), allowNull: true },
    // Hash de la contraseña: obligatorio, sensible y nunca la contraseña en texto.
    password_hash: { type: DataTypes.STRING(255), allowNull: false },
    // Columna DATE sin hora; DATEONLY evita desplazar el día por la zona horaria y no verifica la edad.
    fecha_nacimiento: { type: DataTypes.DATEONLY, allowNull: true },
    // Estado de la cuenta con los tres valores del ENUM y el mismo valor por defecto del SQL.
    estado: { type: DataTypes.ENUM('activo', 'inactivo', 'bloqueado'), allowNull: false, defaultValue: 'activo' },
    // Columna DATETIME de creación; admite NULL y el modelo no le asigna ningún valor automático.
    nota_administrativa: { type: DataTypes.TEXT, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: true },
    // Columna DATETIME de actualización; admite NULL y el modelo no le asigna ningún valor automático.
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, { // Segundo bloque: opciones que relacionan el modelo con la tabla existente.
    // Usa el nombre exacto de la tabla del SQL.
    tableName: 'usuarios',
    // Impide que Sequelize derive otro nombre pluralizando el del modelo.
    freezeTableName: true,
    // Desactiva las marcas automáticas, que añadirían comportamiento no definido por el SQL.
    timestamps: false,
    // Omite el hash en las lecturas que no pidan columnas; es una precaución y no un control de acceso.
    defaultScope: { attributes: { exclude: ['password_hash', 'nota_administrativa'] } }
  });
}
