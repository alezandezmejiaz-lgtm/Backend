// Lectura de existencias separada del repositorio de catalogo, que por diseno no las publica.
export function crearExistenciasRepository({ inventarioModel }) {
  // Devuelve un mapa de identificador de producto a existencias actuales.
  async function leerPorProductos(ids) {
    // Sin productos no se consulta la base.
    if (ids.length === 0) return new Map();
    // Pide solo las dos columnas necesarias de los productos indicados.
    const filas = await inventarioModel.findAll({ attributes: ['id_producto', 'stock_actual'], where: { id_producto: ids }, raw: true, logging: false });
    // Indexa por identificador en texto para conservar la precision de BIGINT.
    return new Map(filas.map((fila) => [String(fila.id_producto), fila.stock_actual]));
  }
  // Expone solo la lectura.
  return Object.freeze({ leerPorProductos });
}
