// Acceso a datos de la carga de prueba: solo consulta e inserta, nunca actualiza ni elimina.
export function crearDatosPruebaRepository({ categoriaModel, productoModel, inventarioModel, movimientoModel, auditoriaModel }) {
  // Devuelve las operaciones disponibles, congeladas para que no puedan sustituirse.
  return Object.freeze({
    // Busca una categoria por su nombre unico dentro de la transaccion.
    buscarCategoria: (nombre, transaction) => categoriaModel.findOne({ attributes: ['id_categoria'], where: { nombre }, raw: true, transaction }),
    // Inserta una categoria nueva y devuelve su identificador.
    crearCategoria: async (datos, transaction) => (await categoriaModel.create(datos, { transaction })).id_categoria,
    // Busca un producto por nombre para no duplicarlo al repetir la carga.
    buscarProducto: (nombre, transaction) => productoModel.findOne({ attributes: ['id_producto'], where: { nombre }, raw: true, transaction }),
    // Inserta un producto y devuelve su identificador.
    crearProducto: async (datos, transaction) => (await productoModel.create(datos, { transaction })).id_producto,
    // Inserta las existencias iniciales del producto.
    crearInventario: (datos, transaction) => inventarioModel.create(datos, { transaction }),
    // Registra la entrada de inventario que justifica esas existencias.
    crearMovimiento: (datos, transaction) => movimientoModel.create(datos, { transaction }),
    // Registra la auditoria de la operacion.
    crearAuditoria: (datos, transaction) => auditoriaModel.create(datos, { transaction }),
  });
}
