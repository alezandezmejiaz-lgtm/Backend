// Marca visible que identifica cada registro como dato de prueba.
export const MARCA_PRUEBA = 'DATO DE PRUEBA - no comercial';

// Productos ficticios: nombre, categoria, presentacion, precio, existencias e imagen original.
export const PRODUCTOS_PRUEBA = Object.freeze([
  // Cerveza.
  ['Pilsener', 'Cervezas', '600 ml', '1.50', 24, 'pilsener'],
  // Vino tinto.
  ['Casillero del Diablo', 'Vinos', '750 ml', '12.50', 8, 'casillero-del-diablo'],
  // Espumante.
  ['Freixenet Cordon Negro', 'Vinos', '750 ml', '15.00', 5, 'freixenet-cordon-negro'],
  // Ron.
  ['Bacardi Carta Blanca', 'Licores', '750 ml', '14.00', 10, 'bacardi-carta-blanca'],
  // Ginebra.
  ['Bombay Sapphire', 'Licores', '750 ml', '28.00', 4, 'bombay-sapphire'],
  // Whisky.
  ['Johnnie Walker Red Label', 'Licores', '750 ml', '22.00', 6, 'johnnie-walker-red-label'],
  // Tequila.
  ['Jose Cuervo Especial', 'Licores', '750 ml', '21.00', 3, 'jose-cuervo-especial'],
  // Vodka.
  ['Smirnoff', 'Licores', '750 ml', '13.00', 7, 'smirnoff'],
  // Brandy sin existencias, para mostrar el estado agotado.
  ['Torres 10', 'Licores', '700 ml', '24.00', 0, 'torres-10'],
  // Aguardiente.
  ['Cristal Valle de Yunguilla', 'Licores', '750 ml', '8.00', 12, 'cristal-valle-de-yunguilla'],
]);

// Crea el servicio que aplica las reglas de la carga dentro de una sola transaccion.
export function crearDatosPruebaService({ repositorio, enTransaccion, ahora = () => new Date() }) {
  // Registra los productos que falten; repetirlo no duplica ni modifica nada.
  async function cargar(idUsuario) {
    // Sin un Administrador autorizado no se abre la transaccion.
    if (typeof idUsuario !== 'string' || !/^[1-9][0-9]{0,18}$/.test(idUsuario)) throw new TypeError('Responsable no autorizado.');
    // Todo se confirma junto o se revierte, incluida la auditoria obligatoria.
    return enTransaccion(async (t) => {
      // Cuenta cuantos productos se crean en esta ejecucion.
      let creados = 0;
      // Recorre en orden los productos de prueba.
      for (const [nombre, categoria, presentacion, precio, stock, imagen] of PRODUCTOS_PRUEBA) {
        // Omite el producto que ya existe, sin tocarlo.
        if (await repositorio.buscarProducto(nombre, t)) continue;
        // Toma la hora de este registro.
        const fecha = ahora();
        // Reutiliza la categoria existente si la hay.
        const existente = await repositorio.buscarCategoria(categoria, t);
        // Crea la categoria marcada como prueba solo cuando falta.
        const idCategoria = existente?.id_categoria ?? await repositorio.crearCategoria({ nombre: categoria, descripcion: MARCA_PRUEBA, activo: true, created_at: fecha }, t);
        // Inserta el producto con la marca de prueba y la ruta de su imagen.
        const idProducto = await repositorio.crearProducto({ id_categoria: idCategoria, nombre, descripcion: MARCA_PRUEBA, presentacion, precio, imagen_url: `assets/productos/${imagen}.webp`, activo: true, created_at: fecha }, t);
        // Registra las existencias iniciales sin valores negativos.
        await repositorio.crearInventario({ id_producto: idProducto, stock_actual: stock, stock_minimo: 0, created_at: fecha }, t);
        // La tabla prohibe movimientos de cero unidades, por eso el agotado no genera movimiento.
        if (stock > 0) await repositorio.crearMovimiento({ id_producto: idProducto, id_usuario: idUsuario, tipo: 'entrada', cantidad_cambio: stock, motivo: MARCA_PRUEBA, fecha, created_at: fecha }, t);
        // Audita la creacion sin datos personales.
        await repositorio.crearAuditoria({ id_usuario: idUsuario, accion: 'crear_producto', entidad: 'productos', id_registro: idProducto, fecha, detalle: { origen: 'datos_de_prueba' }, created_at: fecha }, t);
        // Suma el producto creado.
        creados += 1;
      }
      // Informa cuantos se crearon y cuantos ya existian.
      return { creados, existentes: PRODUCTOS_PRUEBA.length - creados };
    });
  }
  // Expone unicamente la carga.
  return Object.freeze({ cargar });
}
