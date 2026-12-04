// RF-187 y RF-188: códigos autorizados en TSK-033 para el entorno de prueba.
// La concesión real se lee de `permisos` y `rol_permisos`; este catálogo no otorga nada por sí solo.
export const PERMISSIONS = Object.freeze({
  CATEGORIAS_CONSULTAR: 'categorias.consultar',
  CATEGORIAS_GESTIONAR: 'categorias.gestionar',
  PRODUCTOS_CONSULTAR: 'productos.consultar',
  PRODUCTOS_GESTIONAR: 'productos.gestionar',
  INVENTARIO_CONSULTAR: 'inventario.consultar',
  INVENTARIO_GESTIONAR: 'inventario.gestionar',
  USUARIOS_CONSULTAR: 'usuarios.consultar'
});

export const PERMISSION_DESCRIPTIONS = Object.freeze({
  [PERMISSIONS.CATEGORIAS_CONSULTAR]: 'Consultar categorías en administración',
  [PERMISSIONS.CATEGORIAS_GESTIONAR]: 'Crear, modificar y eliminar categorías',
  [PERMISSIONS.PRODUCTOS_CONSULTAR]: 'Consultar productos en administración',
  [PERMISSIONS.PRODUCTOS_GESTIONAR]: 'Crear, modificar y eliminar productos',
  [PERMISSIONS.INVENTARIO_CONSULTAR]: 'Consultar existencias y movimientos',
  [PERMISSIONS.INVENTARIO_GESTIONAR]: 'Registrar movimientos y stock mínimo',
  [PERMISSIONS.USUARIOS_CONSULTAR]: 'Consultar cuentas del sistema'
});
