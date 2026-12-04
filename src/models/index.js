// Modelos Sequelize alineados con el SQL aprobado (DERCAS 3.2, apartado 7.4.3).
// Solo describen tablas existentes: nunca ejecutar sync() ni alterar el esquema desde aquí.
import { DataTypes } from 'sequelize';
import sequelize from '../config/database.js';

const options = (tableName) => ({
  tableName,
  freezeTableName: true,
  underscored: true,
  timestamps: true
});

const primaryKey = (field) => ({
  type: DataTypes.BIGINT,
  field,
  primaryKey: true,
  autoIncrement: true
});

const foreignKey = (field, allowNull = false) => ({ type: DataTypes.BIGINT, field, allowNull });

export const Rol = sequelize.define(
  'Rol',
  {
    id: primaryKey('id_rol'),
    nombre: { type: DataTypes.STRING(50), allowNull: false, unique: true },
    descripcion: DataTypes.STRING(255)
  },
  options('roles')
);

export const Permiso = sequelize.define(
  'Permiso',
  {
    id: primaryKey('id_permiso'),
    codigo: { type: DataTypes.STRING(100), allowNull: false, unique: true },
    descripcion: DataTypes.STRING(255)
  },
  options('permisos')
);

// `rol_permisos` tiene clave primaria compuesta y no tiene columnas de fecha.
export const RolPermiso = sequelize.define(
  'RolPermiso',
  {
    idRol: { type: DataTypes.BIGINT, field: 'id_rol', primaryKey: true, allowNull: false },
    idPermiso: { type: DataTypes.BIGINT, field: 'id_permiso', primaryKey: true, allowNull: false }
  },
  { ...options('rol_permisos'), timestamps: false }
);

export const Usuario = sequelize.define(
  'Usuario',
  {
    id: primaryKey('id_usuario'),
    idRol: foreignKey('id_rol'),
    nombreCompleto: { type: DataTypes.STRING(150), allowNull: false },
    correo: { type: DataTypes.STRING(150), allowNull: false, unique: true },
    telefono: DataTypes.STRING(20),
    passwordHash: { type: DataTypes.STRING(255), allowNull: false },
    fechaNacimiento: DataTypes.DATEONLY,
    estado: {
      type: DataTypes.ENUM('activo', 'inactivo', 'bloqueado'),
      allowNull: false,
      defaultValue: 'activo'
    }
  },
  options('usuarios')
);

export const Categoria = sequelize.define(
  'Categoria',
  {
    id: primaryKey('id_categoria'),
    nombre: { type: DataTypes.STRING(100), allowNull: false, unique: true },
    descripcion: DataTypes.TEXT,
    imagenUrl: DataTypes.STRING(500),
    activo: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }
  },
  options('categorias')
);

export const Producto = sequelize.define(
  'Producto',
  {
    id: primaryKey('id_producto'),
    idCategoria: foreignKey('id_categoria'),
    nombre: { type: DataTypes.STRING(150), allowNull: false },
    descripcion: DataTypes.TEXT,
    marca: DataTypes.STRING(100),
    presentacion: DataTypes.STRING(100),
    precio: { type: DataTypes.DECIMAL(12, 2), allowNull: false },
    imagenUrl: DataTypes.STRING(500),
    activo: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }
  },
  options('productos')
);

export const Inventario = sequelize.define(
  'Inventario',
  {
    id: primaryKey('id_inventario'),
    idProducto: { ...foreignKey('id_producto'), unique: true },
    stockActual: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    stockMinimo: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 }
  },
  options('inventarios')
);

export const MovimientoInventario = sequelize.define(
  'MovimientoInventario',
  {
    id: primaryKey('id_movimiento'),
    idProducto: foreignKey('id_producto'),
    idUsuario: foreignKey('id_usuario', true),
    tipo: {
      type: DataTypes.ENUM('entrada', 'salida', 'ajuste', 'venta', 'reversion'),
      allowNull: false
    },
    cantidadCambio: { type: DataTypes.INTEGER, allowNull: false },
    motivo: DataTypes.STRING(255),
    referenciaTipo: DataTypes.STRING(40),
    referenciaId: DataTypes.BIGINT,
    fecha: { type: DataTypes.DATE, allowNull: false }
  },
  options('movimientos_inventario')
);

export const Auditoria = sequelize.define(
  'Auditoria',
  {
    id: primaryKey('id_auditoria'),
    idUsuario: foreignKey('id_usuario', true),
    accion: { type: DataTypes.STRING(100), allowNull: false },
    entidad: { type: DataTypes.STRING(100), allowNull: false },
    idRegistro: { type: DataTypes.BIGINT, field: 'id_registro' },
    fecha: { type: DataTypes.DATE, allowNull: false },
    detalle: DataTypes.JSON
  },
  options('auditorias')
);

Usuario.belongsTo(Rol, { as: 'rol', foreignKey: 'idRol' });
RolPermiso.belongsTo(Rol, { as: 'rol', foreignKey: 'idRol' });
RolPermiso.belongsTo(Permiso, { as: 'permiso', foreignKey: 'idPermiso' });
Producto.belongsTo(Categoria, { as: 'categoria', foreignKey: 'idCategoria' });
Producto.hasOne(Inventario, { as: 'inventario', foreignKey: 'idProducto' });
Inventario.belongsTo(Producto, { as: 'producto', foreignKey: 'idProducto' });

export { sequelize };
