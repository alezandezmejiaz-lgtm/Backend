// Listados administrativos de solo lectura sobre las tablas aprobadas.
export function crearAdministracionRepository({ categoriaModel, productoModel, inventarioModel }) {
  // Devuelve las consultas disponibles, congeladas.
  return Object.freeze({
    // Lista las categorias ordenadas por nombre, con un tope de filas.
    listarCategorias: () => categoriaModel.findAll({ attributes: ['id_categoria', 'nombre', 'descripcion', 'activo'], order: [['nombre', 'ASC']], limit: 200, raw: true }),
    // Comprueba que una categoria activa exista, dentro de la transaccion recibida.
    buscarCategoriaActiva: (id_categoria, transaction) => categoriaModel.findOne({ attributes: ['id_categoria'], where: { id_categoria, activo: true }, raw: true, transaction }),
    // Lista los productos con su categoria y sus existencias.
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
