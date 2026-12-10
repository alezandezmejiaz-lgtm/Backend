// Une el catalogo autorizado con las existencias reales (DERCAS: consulta de existencias mediante API).
export function crearCatalogoExistenciasService({ catalogoService, existenciasRepository }) {
  // Consulta productos y les agrega las unidades que pueden seleccionarse.
  async function consultarProductos(criterios) {
    // Obtiene solo productos visibles segun el servicio de catalogo.
    const productos = await catalogoService.consultarProductos(criterios);
    // Lee las existencias de esos mismos productos.
    const existencias = await existenciasRepository.leerPorProductos(productos.map((p) => p.id_producto));
    // Un producto no disponible o sin inventario ofrece cero unidades.
    return productos.map((p) => {
      // Toma el valor registrado para este producto.
      const registrado = existencias.get(p.id_producto);
      // Solo admite enteros positivos de productos disponibles.
      const stock = p.disponible && Number.isSafeInteger(registrado) && registrado > 0 ? registrado : 0;
      // Devuelve una copia con las existencias.
      return { ...p, stock };
    });
  }
  // Expone solo la consulta.
  return Object.freeze({ consultarProductos });
}
