import { ErrorInventarioRepository } from '../../src/repositories/inventarioRepository.js';
import { crearAlmacenCuentasAdmin } from './cuentasAdminDobles.js';

export function crearAlmacenInventario({ cuentas, permisos, rolPermisos, auditorias, productos, inventarios, movimientos = [], costos = new Map(), perdidasValoradas = [], fallos = {} }) {
  const base = crearAlmacenCuentasAdmin({ cuentas, permisos, rolPermisos, auditorias, fallos });
  let siguienteMovimiento = 1000;
  const contadores = { bloqueos: 0, lecturas: 0, costos: 0, listadosPerdidas: 0 };
  const ultimaConsultaPerdidas = { valor: null };

  const fila = (id) => inventarios.find((i) => i.id_producto === id);
  const revisarLectura = () => { contadores.lecturas += 1; if (fallos.lecturaInventario) throw new ErrorInventarioRepository('consulta_fallida'); };
  const estadoDe = (i) => (i.stock_actual === 0 ? 'agotado' : i.stock_actual <= i.stock_minimo ? 'bajo_minimo' : 'disponible');

  const repositorio = {
    async listarExistencias({ estado, q, pagina, limite }) {
      revisarLectura();
      const filtradas = inventarios
        .filter((i) => (estado === undefined || estadoDe(i) === estado) && (q === undefined || productos.find((p) => p.id_producto === i.id_producto).nombre.toLowerCase().includes(q.toLowerCase())))
        .sort((a, b) => Number(a.id_producto) - Number(b.id_producto));
      return { total: filtradas.length, filas: filtradas.slice((pagina - 1) * limite, pagina * limite).map((i) => ({ id_producto: i.id_producto, nombre: productos.find((p) => p.id_producto === i.id_producto).nombre, stock_actual: i.stock_actual, stock_minimo: i.stock_minimo, estado: estadoDe(i) })) };
    },
    async leerInventario(id) {
      revisarLectura();
      const i = fila(id);
      return i === undefined ? null : { stock_actual: i.stock_actual, stock_minimo: i.stock_minimo };
    },
    async listarMovimientos({ idProducto, tipo, pagina, limite }) {
      revisarLectura();
      const filtrados = movimientos.filter((m) => m.id_producto === idProducto && (tipo === undefined || m.tipo === tipo)).sort((a, b) => Number(b.id_movimiento) - Number(a.id_movimiento));
      return { total: filtrados.length, filas: filtrados.slice((pagina - 1) * limite, pagina * limite).map(({ id_producto, ...resto }) => resto) };
    },
    async bloquearInventario(id, t) {
      contadores.bloqueos += 1;
      if (fallos.interbloqueos > 0) {
        fallos.interbloqueos -= 1;
        throw new ErrorInventarioRepository('interbloqueo');
      }
      if (fallos.errnoCrudo > 0) {
        fallos.errnoCrudo -= 1;
        throw Object.assign(new Error('crudo'), { original: { errno: 1205 } });
      }
      if (fallos.lecturaInventario) throw new ErrorInventarioRepository('consulta_fallida');
      const i = fila(id);
      return i === undefined ? null : { stock_actual: i.stock_actual, stock_minimo: i.stock_minimo };
    },
    async actualizarStock({ idProducto, cambio, fecha }, t) {
      const i = fila(idProducto);
      if (i === undefined || i.stock_actual + cambio < 0 || i.stock_actual + cambio > 2147483647) return 0;
      const previo = i.stock_actual;
      i.stock_actual += cambio;
      i.updated_at = fecha;
      t.deshacer.push(() => { i.stock_actual = previo; });
      return 1;
    },
    async actualizarMinimo({ idProducto, minimo, fecha }, t) {
      const i = fila(idProducto);
      if (i === undefined) return 0;
      const previo = i.stock_minimo;
      i.stock_minimo = minimo;
      i.updated_at = fecha;
      t.deshacer.push(() => { i.stock_minimo = previo; });
      return 1;
    },
    async crearMovimiento({ id_producto, id_usuario = null, tipo, cantidad_cambio, motivo = null, referencia_tipo = null, referencia_id = null, fecha }, t) {
      if (fallos.movimiento) throw new ErrorInventarioRepository('escritura_fallida');
      const nuevo = { id_movimiento: String(++siguienteMovimiento), id_producto, id_usuario, tipo, cantidad_cambio, motivo, referencia_tipo, referencia_id, fecha: fecha.toISOString() };
      movimientos.push(nuevo);
      t.deshacer.push(() => { movimientos.splice(movimientos.indexOf(nuevo), 1); });
      return { id_movimiento: nuevo.id_movimiento };
    },
    async leerCostoProducto(id, t) {
      contadores.costos += 1;
      if (fallos.costo) throw new ErrorInventarioRepository('consulta_fallida');
      return costos.has(id) ? costos.get(id) : null;
    },
    async crearPerdidaValorada({ idMovimiento, idProducto, idUsuario, causa, cantidad, costoUnitario, valorPerdida, observacion = null, fecha }, t) {
      if (fallos.perdidaValorada) throw new ErrorInventarioRepository('escritura_fallida');
      if (perdidasValoradas.some((p) => p.id_movimiento === idMovimiento)) throw new ErrorInventarioRepository('escritura_fallida');
      const nueva = { id_perdida: String(perdidasValoradas.length + 1), id_movimiento: idMovimiento, id_producto: idProducto, id_usuario: idUsuario, causa, cantidad, costo_unitario: costoUnitario, valor_perdida: valorPerdida, observacion, fecha: fecha.toISOString() };
      perdidasValoradas.push(nueva);
      t.deshacer.push(() => { perdidasValoradas.splice(perdidasValoradas.indexOf(nueva), 1); });
      return { id_perdida: nueva.id_perdida };
    },
    async listarPerdidas({ inicio, fin, idProducto, pagina, limite }) {
      revisarLectura();
      contadores.listadosPerdidas += 1;
      ultimaConsultaPerdidas.valor = { inicio, fin, idProducto, pagina, limite };
      const filtradas = perdidasValoradas.filter((p) => new Date(p.fecha) >= inicio && new Date(p.fecha) < fin && (idProducto === undefined || p.id_producto === idProducto)).sort((a, b) => Number(b.id_perdida) - Number(a.id_perdida));
      const centimos = filtradas.reduce((suma, p) => suma + BigInt(p.valor_perdida.replace('.', '')), 0n);
      const texto = String(centimos).padStart(3, '0');
      return { total: filtradas.length, valorTotal: `${texto.slice(0, -2)}.${texto.slice(-2)}`, filas: filtradas.slice((pagina - 1) * limite, pagina * limite).map((p) => ({ id_perdida: p.id_perdida, fecha: p.fecha, producto: productos.find((x) => x.id_producto === p.id_producto)?.nombre ?? 'Producto', causa: p.causa, cantidad: p.cantidad, costo_unitario: p.costo_unitario, valor_perdida: p.valor_perdida })) };
    },
    async buscarPorClave({ idUsuario, accion, huella }, t) {
      const coincidentes = [...auditorias, ...(t?.pendientes ?? [])].filter((a) => a.id_usuario === idUsuario && a.accion === accion && a.detalle?.clave_huella === huella);
      return coincidentes.length === 0 ? null : coincidentes[coincidentes.length - 1].detalle;
    },
    async leerNetoPorPedido(idPedido, t) {
      const netos = new Map();
      for (const m of movimientos) if (m.referencia_tipo === 'pedido' && m.referencia_id === idPedido && ['venta', 'reversion'].includes(m.tipo)) netos.set(m.id_producto, (netos.get(m.id_producto) ?? 0) + m.cantidad_cambio);
      return [...netos].map(([id_producto, neto]) => ({ id_producto, neto }));
    }
  };

  return { ...base, repositorio, contadores, inventarios, movimientos, costos, perdidasValoradas, ultimaConsultaPerdidas };
}
