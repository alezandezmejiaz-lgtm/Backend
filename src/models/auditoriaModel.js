// TSK-045 (paso 8), capa models. Refleja la tabla auditorias del SQL oficial (DERCAS 7.4.3) sin modificarla.
// Definir el modelo no autoriza ni habilita escrituras: ningún repositorio del proyecto lo usa para insertar.
// No abre conexiones; recibe la instancia de Sequelize y su catálogo de tipos.

// sequelize registra la definición y DataTypes aporta los tipos equivalentes a las columnas.
export function definirAuditoriaModel(sequelize, DataTypes) {
  // define solo declara la correspondencia en memoria; no emite CREATE ni ALTER.
  return sequelize.define('Auditoria', {
    // Clave primaria BIGINT que MySQL genera con AUTO_INCREMENT.
    id_auditoria: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
    // Referencia a usuarios; admite NULL para hechos sin cuenta, como un rechazo en el registro.
    id_usuario: { type: DataTypes.BIGINT, allowNull: true },
    // VARCHAR(100) NOT NULL; sus valores de negocio para el registro no están aprobados.
    accion: { type: DataTypes.STRING(100), allowNull: false },
    // VARCHAR(100) NOT NULL; nombra el tipo de objeto auditado, también pendiente de definir.
    entidad: { type: DataTypes.STRING(100), allowNull: false },
    // BIGINT opcional sin clave foránea: su significado depende de la entidad.
    id_registro: { type: DataTypes.BIGINT, allowNull: true },
    // DATETIME NOT NULL sin DEFAULT: quien inserte deberá proporcionar el momento del hecho.
    fecha: { type: DataTypes.DATE, allowNull: false },
    // JSON opcional; la base no restringe su contenido, que deberá limitarse en el Backend.
    detalle: { type: DataTypes.JSON, allowNull: true },
    // DATETIME opcional sin valor automático.
    created_at: { type: DataTypes.DATE, allowNull: true },
    // DATETIME opcional sin valor automático.
    updated_at: { type: DataTypes.DATE, allowNull: true }
  }, { // Opciones para ajustarse a la tabla existente.
    // Nombre exacto de la tabla en el SQL.
    tableName: 'auditorias',
    // Impide que Sequelize derive otro nombre en plural.
    freezeTableName: true,
    // Evita columnas createdAt y updatedAt que la tabla no tiene.
    timestamps: false
  });
}
