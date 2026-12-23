import { ErrorPedido } from './pedidoService.js';
import { ErrorAdministracion } from './administracionService.js';

const MAXIMO_INT = 2147483647;
const compararIds = (a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);

export async function bloquearYDescontar({ repositorio, productos, fecha }, t) {
  for (const [idProducto, cantidad] of productos) {
    const stock = await repositorio.bloquearInventario(idProducto, t);
    if (stock === null) throw new ErrorPedido(409, 'producto_no_disponible');
    if (stock < cantidad) throw new ErrorPedido(409, 'stock_insuficiente');
  }
  for (const [idProducto, cantidad] of productos) {
    if ((await repositorio.descontarStock(idProducto, cantidad, fecha, t)) !== 1) throw new ErrorPedido(409, 'stock_insuficiente');
  }
}

export async function registrarMovimientosVenta({ repositorio, idPedido, productos, idActor, fecha }, t) {
  await repositorio.crearMovimientos(productos.map(([idProducto, cantidad]) => ({ id_producto: idProducto, id_usuario: idActor, tipo: 'venta', cantidad_cambio: -cantidad, motivo: 'confirmacion_pedido', referencia_tipo: 'pedido', referencia_id: idPedido, fecha, created_at: fecha, updated_at: fecha })), t);
}

export async function descontarPorPedido({ repositorio, idPedido, productos, idActor, fecha }, t) {
  await bloquearYDescontar({ repositorio, productos, fecha }, t);
  await registrarMovimientosVenta({ repositorio, idPedido, productos, idActor, fecha }, t);
}

export async function restituirPorPedido({ repositorio, idPedido, idActor = null, fecha }, t) {
  const netos = [...(await repositorio.leerNetoPorPedido(idPedido, t))].sort((a, b) => compararIds(a.id_producto, b.id_producto));
  if (netos.some((fila) => !Number.isSafeInteger(fila.neto) || fila.neto > 0)) throw new ErrorAdministracion(503, 'no_disponible');
  const pendientes = netos.filter((fila) => fila.neto < 0);
  if (pendientes.length === 0) return { aplicada: false, productos: [] };
  for (const { id_producto, neto } of pendientes) {
    const inventario = await repositorio.bloquearInventario(id_producto, t);
    if (inventario === null || inventario.stock_actual - neto > MAXIMO_INT) throw new ErrorAdministracion(503, 'no_disponible');
  }
  for (const { id_producto, neto } of pendientes) {
    if ((await repositorio.actualizarStock({ idProducto: id_producto, cambio: -neto, fecha }, t)) !== 1) throw new ErrorAdministracion(503, 'no_disponible');
  }
  for (const { id_producto, neto } of pendientes) {
    await repositorio.crearMovimiento({ id_producto, id_usuario: idActor, tipo: 'reversion', cantidad_cambio: -neto, motivo: 'cancelacion_pedido', referencia_tipo: 'pedido', referencia_id: idPedido, fecha }, t);
  }
  return { aplicada: true, productos: pendientes.map(({ id_producto, neto }) => ({ id_producto, restituido: -neto })) };
}
