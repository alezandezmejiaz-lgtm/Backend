import { ErrorReportesRepository, ESTADOS_PEDIDO } from '../../src/repositories/reportesRepository.js';

export function crearRepositorioReportes({ pedidos, productos, inventarios, movimientos, pagos = [], fallos = {} }) {
  const llamadas = [];
  const pasar = (nombre, argumentos) => {
    llamadas.push({ nombre, argumentos });
    if (fallos[nombre]) throw new ErrorReportesRepository('consulta_fallida');
  };
  const nombreDe = (id) => productos.find((p) => p.id_producto === id)?.nombre ?? null;
  const estadoDe = (i) => (i.stock_actual === 0 ? 'agotado' : i.stock_actual <= i.stock_minimo ? 'bajo_minimo' : 'disponible');

  const repositorio = {
    async contarPedidosPorEstado({ inicio, fin }) {
      pasar('contarPedidosPorEstado', [{ inicio, fin }]);
      const conteo = Object.fromEntries(ESTADOS_PEDIDO.map((estado) => [estado, 0]));
      for (const p of pedidos) if (p.fecha_pedido >= inicio && p.fecha_pedido < fin) conteo[p.estado] += 1;
      return conteo;
    },
    async contarPagosPorMetodoEstado({ inicio, fin }) {
      pasar('contarPagosPorMetodoEstado', [{ inicio, fin }]);
      const grupos = new Map();
      for (const p of pagos) {
        if (!(p.created_at >= inicio && p.created_at < fin)) continue;
        const clave = `${p.metodo}|${p.estado}`;
        const previo = grupos.get(clave) ?? { metodo: p.metodo, estado: p.estado, cantidad: 0, centimos: 0n };
        previo.cantidad += 1;
        previo.centimos += BigInt(p.monto.replace('.', ''));
        grupos.set(clave, previo);
      }
      return [...grupos.values()].map((g) => ({ metodo: g.metodo, estado: g.estado, cantidad: g.cantidad, monto: `${g.centimos / 100n}.${String(g.centimos % 100n).padStart(2, '0')}` }));
    },
    async exportarInventario({ estado, producto, maximo }) {
      pasar('exportarInventario', [{ estado, producto, maximo }]);
      return (await repositorio.listarInventario({ estado, producto, pagina: 1, limite: 100 })).filas.slice(0, maximo).concat([]);
    },
    async exportarMovimientos({ inicio, fin, producto, tipo, maximo }) {
      pasar('exportarMovimientos', [{ inicio, fin, producto, tipo, maximo }]);
      const filtrados = movimientos.filter((m) => m.fecha >= inicio && m.fecha < fin && (producto === undefined || m.id_producto === producto) && (tipo === undefined || m.tipo === tipo)).sort((a, b) => b.fecha - a.fecha || Number(b.id_movimiento) - Number(a.id_movimiento));
      return filtrados.slice(0, maximo).map((m) => ({ id_movimiento: m.id_movimiento, id_producto: m.id_producto, nombre: nombreDe(m.id_producto), tipo: m.tipo, cantidad_cambio: m.cantidad_cambio, fecha: m.fecha.toISOString(), referencia_tipo: m.referencia_tipo ?? null, referencia_id: m.referencia_id ?? null }));
    },
    async contarPedidosPendientes() {
      pasar('contarPedidosPendientes', []);
      return pedidos.filter((p) => p.estado === 'pendiente').length;
    },
    async contarProductos() {
      pasar('contarProductos', []);
      return productos.length;
    },
    async contarExistenciasBajas() {
      pasar('contarExistenciasBajas', []);
      return { agotados: inventarios.filter((i) => estadoDe(i) === 'agotado').length, bajo_minimo: inventarios.filter((i) => estadoDe(i) === 'bajo_minimo').length };
    },
    async listarPedidosRecientes({ limite }) {
      pasar('listarPedidosRecientes', [{ limite }]);
      return [...pedidos].sort((a, b) => b.fecha_pedido - a.fecha_pedido || Number(b.id_pedido) - Number(a.id_pedido)).slice(0, limite).map((p) => ({ id_pedido: p.id_pedido, codigo: p.codigo, estado: p.estado, fecha_pedido: p.fecha_pedido.toISOString(), total: p.total }));
    },
    async listarInventario({ estado, producto, pagina, limite }) {
      pasar('listarInventario', [{ estado, producto, pagina, limite }]);
      const filtrados = inventarios.filter((i) => (estado === undefined || estadoDe(i) === estado) && (producto === undefined || i.id_producto === producto)).sort((a, b) => Number(a.id_producto) - Number(b.id_producto));
      return { total: filtrados.length, filas: filtrados.slice((pagina - 1) * limite, pagina * limite).map((i) => ({ id_producto: i.id_producto, nombre: nombreDe(i.id_producto), activo: productos.find((p) => p.id_producto === i.id_producto).activo, stock_actual: i.stock_actual, stock_minimo: i.stock_minimo, estado: estadoDe(i) })) };
    },
    async listarMovimientos({ inicio, fin, producto, tipo, pagina, limite }) {
      pasar('listarMovimientos', [{ inicio, fin, producto, tipo, pagina, limite }]);
      const filtrados = movimientos.filter((m) => m.fecha >= inicio && m.fecha < fin && (producto === undefined || m.id_producto === producto) && (tipo === undefined || m.tipo === tipo)).sort((a, b) => b.fecha - a.fecha || Number(b.id_movimiento) - Number(a.id_movimiento));
      return { total: filtrados.length, filas: filtrados.slice((pagina - 1) * limite, pagina * limite).map((m) => ({ id_movimiento: m.id_movimiento, id_producto: m.id_producto, nombre: nombreDe(m.id_producto), tipo: m.tipo, cantidad_cambio: m.cantidad_cambio, fecha: m.fecha.toISOString(), referencia_tipo: m.referencia_tipo ?? null, referencia_id: m.referencia_id ?? null })) };
    }
  };

  return { repositorio, llamadas };
}

export function datosReportes() {
  const pedido = (id, estado, iso, total = '10.00') => ({ id_pedido: String(id), codigo: `PED-${id}`, estado, fecha_pedido: new Date(iso), total, id_usuario: '7', observaciones: 'dato interno' });
  const pedidos = [
    pedido(1, 'pendiente', '2027-01-10T15:00:00.000Z', '26.00'),
    pedido(2, 'confirmado', '2027-01-11T15:00:00.000Z'),
    pedido(3, 'cancelado', '2027-01-12T15:00:00.000Z'),
    pedido(4, 'entregado', '2027-01-13T15:00:00.000Z', '31.50'),
    pedido(5, 'pendiente', '2027-01-01T04:59:59.000Z'),
    pedido(6, 'preparado', '2027-01-01T05:00:00.000Z'),
    pedido(7, 'en_preparacion', '2027-02-01T04:59:59.999Z'),
    pedido(8, 'entregado', '2027-02-01T05:00:00.000Z'),
    pedido(9, 'cancelado', '2027-01-20T15:00:00.000Z'),
    pedido(10, 'pendiente', '2027-01-21T15:00:00.000Z'),
    pedido(11, 'pendiente', '2027-01-21T15:00:00.000Z'),
    pedido(12, 'entregado', '2027-01-22T15:00:00.000Z')
  ];
  const productos = [
    { id_producto: '1', nombre: 'Vino ficticio', activo: true },
    { id_producto: '2', nombre: 'Ron ficticio', activo: true },
    { id_producto: '3', nombre: 'Licor inactivo', activo: false },
    { id_producto: '4', nombre: 'Cerveza ficticia', activo: true },
    { id_producto: '5', nombre: 'Agua ficticia', activo: true }
  ];
  const inventarios = [
    { id_producto: '1', stock_actual: 0, stock_minimo: 0 },
    { id_producto: '2', stock_actual: 3, stock_minimo: 3 },
    { id_producto: '3', stock_actual: 1, stock_minimo: 5 },
    { id_producto: '4', stock_actual: 4, stock_minimo: 3 },
    { id_producto: '5', stock_actual: 50, stock_minimo: 10 }
  ];
  const movimiento = (id, id_producto, tipo, cantidad_cambio, iso, referencia = {}) => ({ id_movimiento: String(id), id_producto, tipo, cantidad_cambio, fecha: new Date(iso), motivo: 'motivo interno', id_usuario: '1', ...referencia });
  const movimientos = [
    movimiento(1, '1', 'entrada', 10, '2027-01-05T15:00:00.000Z'),
    movimiento(2, '1', 'venta', -2, '2027-01-06T15:00:00.000Z', { referencia_tipo: 'pedido', referencia_id: '4' }),
    movimiento(3, '2', 'salida', -1, '2027-01-07T15:00:00.000Z'),
    movimiento(4, '2', 'ajuste', 3, '2027-01-07T15:00:00.000Z'),
    movimiento(5, '1', 'reversion', 2, '2027-01-08T15:00:00.000Z', { referencia_tipo: 'pedido', referencia_id: '4' }),
    movimiento(6, '1', 'entrada', 1, '2027-01-01T04:59:59.999Z'),
    movimiento(7, '1', 'entrada', 1, '2027-02-01T05:00:00.000Z')
  ];
  const pago = (id, metodo, estado, monto, iso) => ({ id_pago: String(id), metodo, estado, monto, created_at: new Date(iso), referencia: 'REF-SECRETA', id_verificador: '1', id_pedido: '4' });
  const pagos = [
    pago(1, 'efectivo', 'pendiente', '26.00', '2027-01-10T15:00:00.000Z'),
    pago(2, 'efectivo', 'confirmado', '10.50', '2027-01-11T15:00:00.000Z'),
    pago(3, 'efectivo', 'confirmado', '0.10', '2027-01-12T15:00:00.000Z'),
    pago(4, 'banca_movil', 'en_verificacion', '31.50', '2027-01-13T15:00:00.000Z'),
    pago(5, 'banca_movil', 'rechazado', '5.00', '2027-01-14T15:00:00.000Z'),
    pago(6, 'efectivo', 'confirmado', '7.00', '2027-01-01T04:59:59.000Z'),
    pago(7, 'banca_movil', 'confirmado', '3.33', '2027-02-01T05:00:00.000Z')
  ];
  return { pedidos, productos, inventarios, movimientos, pagos };
}
