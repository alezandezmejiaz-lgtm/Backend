// Listados administrativos y cambio de estado de productos sobre las tablas aprobadas.
export function crearAdministracionRepository({ categoriaModel, productoModel, inventarioModel }) {
  // Devuelve las consultas disponibles, congeladas.
  return Object.freeze({
    // Lista las categorias ordenadas por nombre, con un tope de filas.
    listarCategorias: () => categoriaModel.findAll({ attributes: ['id_categoria', 'nombre', 'descripcion', 'activo'], order: [['nombre', 'ASC']], limit: 200, raw: true }),
    // Comprueba que una categoria activa exista, dentro de la transaccion recibida.
    buscarCategoriaActiva: (id_categoria, transaction) => categoriaModel.findOne({ attributes: ['id_categoria'], where: { id_categoria, activo: true }, raw: true, transaction }),
    // Lista los productos con su categoria y sus existencias.
    // Busca un producto por su clave y devuelve solo su estado actual dentro de la transaccion recibida (RF-127).
    buscarEstadoProducto: (id_producto, transaction) => productoModel.findOne({ attributes: ['id_producto', 'activo'], where: { id_producto }, raw: true, transaction }),
    // Actualiza unicamente el estado y la fecha de modificacion del producto indicado, sin borrar su historial.
    cambiarEstadoProducto: (id_producto, activo, updated_at, transaction) => productoModel.update({ activo, updated_at }, { where: { id_producto }, transaction }),
    listarProductos: () => productoModel.findAll({
      // Columnas que muestra el panel.
      attributes: ['id_producto', 'id_categoria', 'nombre', 'precio', 'activo'],
      // Une la categoria y el inventario relacionados.
      include: [{ model: categoriaModel, as: 'categoria', attributes: ['nombre'] }, { model: inventarioModel, as: 'inventario', attributes: ['stock_actual', 'stock_minimo'], required: false }],
      // Ordena, limita y devuelve objetos simples anidados.
      order: [['nombre', 'ASC']], limit: 200, raw: true, nest: true,
    }),
  });
}
