// Listados administrativos y cambio de estado de productos sobre las tablas aprobadas.
const COLUMNAS_EDITABLES = Object.freeze(['id_categoria', 'nombre', 'descripcion', 'marca', 'presentacion', 'precio', 'imagen_url']);
const COLUMNAS_CATEGORIA_EDITABLES = Object.freeze(['nombre', 'descripcion', 'activo']);
const aTextoOpcional = (valor) => (valor === null || valor === undefined ? null : String(valor));
const aObjeto = (detalle) => {
  const valor = typeof detalle === 'string' ? JSON.parse(detalle) : detalle;
  if (valor === null || typeof valor !== 'object') throw new TypeError('Detalle inconsistente.');
  return valor;
};

export function crearAdministracionRepository({ categoriaModel, productoModel, inventarioModel }) {
  const consultar = (sql, bind, transaction) => productoModel.sequelize.query(sql, { bind, type: 'SELECT', transaction, logging: false });

  async function bloquearProducto(id_producto, transaction) {
    const filas = await consultar('SELECT p.id_producto, p.id_categoria, p.nombre, p.descripcion, p.marca, p.presentacion, p.precio, p.imagen_url, p.activo FROM productos p WHERE p.id_producto = CAST($id AS SIGNED) FOR UPDATE', { id: id_producto }, transaction);
    const fila = filas[0];
    if (fila === undefined) return null;
    return { id_producto: String(fila.id_producto), id_categoria: String(fila.id_categoria), nombre: String(fila.nombre), descripcion: aTextoOpcional(fila.descripcion), marca: aTextoOpcional(fila.marca), presentacion: aTextoOpcional(fila.presentacion), precio: String(fila.precio), imagen_url: aTextoOpcional(fila.imagen_url), activo: Boolean(fila.activo) };
  }

  async function actualizarProducto(id_producto, valores, updated_at, transaction) {
    if (valores === null || typeof valores !== 'object' || Object.keys(valores).length === 0 || !Object.keys(valores).every((columna) => COLUMNAS_EDITABLES.includes(columna))) throw new TypeError('Valores de producto no válidos.');
    const [afectadas] = await productoModel.update({ ...valores, updated_at }, { where: { id_producto }, transaction });
    return Number(afectadas);
  }

  async function contarHistorial(id_producto, transaction) {
    const filas = await consultar('SELECT EXISTS(SELECT 1 FROM pedido_detalles d WHERE d.id_producto = CAST($id AS SIGNED)) AS pedidos, EXISTS(SELECT 1 FROM venta_detalles d WHERE d.id_producto = CAST($id AS SIGNED)) AS ventas, EXISTS(SELECT 1 FROM perdidas_inventario d WHERE d.id_producto = CAST($id AS SIGNED)) AS perdidas, EXISTS(SELECT 1 FROM movimientos_inventario d WHERE d.id_producto = CAST($id AS SIGNED)) AS movimientos', { id: id_producto }, transaction);
    const fila = filas[0] ?? {};
    return { pedidos: Number(fila.pedidos) === 1, ventas: Number(fila.ventas) === 1, perdidas: Number(fila.perdidas) === 1, movimientos: Number(fila.movimientos) === 1 };
  }

  async function bloquearCategoria(id_categoria, transaction) {
    const filas = await consultar('SELECT c.id_categoria, c.nombre, c.descripcion, c.activo FROM categorias c WHERE c.id_categoria = CAST($id AS SIGNED) FOR UPDATE', { id: id_categoria }, transaction);
    const fila = filas[0];
    if (fila === undefined) return null;
    return { id_categoria: String(fila.id_categoria), nombre: String(fila.nombre), descripcion: aTextoOpcional(fila.descripcion), activo: Boolean(fila.activo) };
  }

  async function actualizarCategoria(id_categoria, valores, updated_at, transaction) {
    if (valores === null || typeof valores !== 'object' || Object.keys(valores).length === 0 || !Object.keys(valores).every((columna) => COLUMNAS_CATEGORIA_EDITABLES.includes(columna))) throw new TypeError('Valores de categoría no válidos.');
    const [afectadas] = await categoriaModel.update({ ...valores, updated_at }, { where: { id_categoria }, transaction });
    return Number(afectadas);
  }

  async function tieneProductosCategoria(id_categoria, transaction) {
    const filas = await consultar('SELECT EXISTS(SELECT 1 FROM productos p WHERE p.id_categoria = CAST($id AS SIGNED)) AS productos', { id: id_categoria }, transaction);
    return Number(filas[0]?.productos) === 1;
  }

  const eliminarCategoria = async (id_categoria, transaction) => Number(await categoriaModel.destroy({ where: { id_categoria }, transaction }));

  const eliminarInventario = async (id_producto, transaction) => Number(await inventarioModel.destroy({ where: { id_producto }, transaction }));
  const eliminarProducto = async (id_producto, transaction) => Number(await productoModel.destroy({ where: { id_producto }, transaction }));

  async function listarCambiosPrecio({ idProducto, pagina, limite }) {
    if (!Number.isSafeInteger(pagina) || pagina < 1 || !Number.isSafeInteger(limite) || limite < 1 || limite > 50) throw new TypeError('Paginación no válida.');
    const donde = "FROM auditorias a WHERE a.entidad = 'productos' AND a.accion = 'actualizar_precio_producto' AND a.id_registro = CAST($id AS SIGNED)";
    const filas = await consultar(`SELECT a.fecha, a.id_usuario, a.detalle ${donde} ORDER BY a.fecha DESC, a.id_auditoria DESC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, { id: idProducto });
    const conteo = await consultar(`SELECT COUNT(*) AS total ${donde}`, { id: idProducto });
    const total = Number(conteo[0]?.total ?? 0);
    if (!Number.isSafeInteger(total) || total < 0) throw new TypeError('Total inconsistente.');
    return {
      total,
      filas: filas.map((fila) => {
        const detalle = aObjeto(fila.detalle);
        const fecha = fila.fecha instanceof Date ? fila.fecha : new Date(fila.fecha);
        if (Number.isNaN(fecha.getTime())) throw new TypeError('Fecha inconsistente.');
        return { fecha: fecha.toISOString(), id_usuario: fila.id_usuario === null || fila.id_usuario === undefined ? null : String(fila.id_usuario), precio_anterior: aTextoOpcional(detalle.precio_anterior), precio_nuevo: aTextoOpcional(detalle.precio_nuevo) };
      })
    };
  }

  // Devuelve las consultas disponibles, congeladas.
  return Object.freeze({
    bloquearProducto,
    bloquearCategoria,
    actualizarCategoria,
    tieneProductosCategoria,
    eliminarCategoria,
    actualizarProducto,
    contarHistorial,
    eliminarInventario,
    eliminarProducto,
    listarCambiosPrecio,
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
      attributes: ['id_producto', 'id_categoria', 'nombre', 'descripcion', 'marca', 'presentacion', 'precio', 'activo', 'imagen_url'],
      // Une la categoria y el inventario relacionados.
      include: [{ model: categoriaModel, as: 'categoria', attributes: ['nombre'] }, { model: inventarioModel, as: 'inventario', attributes: ['stock_actual', 'stock_minimo'], required: false }],
      // Ordena, limita y devuelve objetos simples anidados.
      order: [['nombre', 'ASC']], limit: 200, raw: true, nest: true,
    }),
  });
}
