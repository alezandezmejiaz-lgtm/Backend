import { ErrorReportesRepository } from '../../src/repositories/reportesRepository.js';
import { crearRepositorioReportes, datosReportes } from './reportesDobles.js';

const DESPLAZAMIENTO_MS = 5 * 3600000;
const texto = (centimos) => `${centimos / 100n}.${String(centimos % 100n).padStart(2, '0')}`;
const centimos = (valor) => BigInt(valor.replace('.', ''));
const fechaLocal = (fecha) => new Date(fecha.getTime() - DESPLAZAMIENTO_MS);
const diaLocal = (fecha) => fechaLocal(fecha).toISOString().slice(0, 10);

function lunesDe(fecha) {
  const local = fechaLocal(fecha);
  const retroceso = (local.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - retroceso)).toISOString().slice(0, 10);
}

export function datosVentasReportes() {
  const linea = (id_venta, id_producto, cantidad, subtotal, iva_tarifa, iva_monto, costo_unitario) => ({ id_venta, id_producto, cantidad, precio_unitario: texto(centimos(subtotal) / BigInt(cantidad)), subtotal, iva_tarifa, iva_monto, costo_unitario });
  const venta = (id_venta, id_pedido, iso, estado = 'registrada') => ({ id_venta, id_pedido, fecha: new Date(iso), estado, total: '0.00', id_usuario_registro: '1', numero_venta: `VP-${id_venta}` });
  const productos = [
    { id_producto: '1', nombre: 'Vino ficticio', activo: true },
    { id_producto: '2', nombre: '=SUMA(1,1)', activo: true },
    { id_producto: '3', nombre: 'Cerveza ficticia', activo: true },
    { id_producto: '4', nombre: 'Licor inactivo', activo: false },
    { id_producto: '5', nombre: 'Agua ficticia', activo: true }
  ];
  const ventas = [
    venta('1', null, '2027-01-04T15:00:00.000Z'),
    venta('2', null, '2027-01-05T15:00:00.000Z'),
    venta('3', '101', '2027-01-06T20:00:00.000Z'),
    venta('4', '102', '2027-01-12T15:00:00.000Z'),
    venta('5', null, '2027-01-07T15:00:00.000Z', 'anulada'),
    venta('6', null, '2027-02-01T05:00:00.000Z'),
    venta('7', null, '2027-01-01T04:59:59.000Z'),
    venta('8', '103', '2027-01-31T20:00:00.000Z'),
    venta('9', '104', '2027-01-15T15:00:00.000Z', 'anulada'),
    venta('10', '105', '2027-02-10T15:00:00.000Z')
  ];
  const detalles = [
    linea('1', '1', 1, '1.75', '15.00', '0.23', '0.80'),
    linea('2', '2', 2, '10.00', '15.00', '1.30', '3.00'),
    linea('2', '1', 2, '3.50', '15.00', '0.46', '0.80'),
    linea('3', '1', 1, '1.75', '15.00', '0.23', null),
    linea('3', '5', 3, '3.00', null, null, '0.30'),
    linea('4', '2', 1, '5.00', '15.00', '0.65', '1.50'),
    linea('5', '1', 100, '175.00', '15.00', '22.83', '0.80'),
    linea('6', '1', 1, '1.75', '15.00', '0.23', '0.80'),
    linea('7', '1', 1, '1.75', '15.00', '0.23', '0.80'),
    linea('8', '1', 1, '1.75', '12.00', '0.19', '0.80'),
    linea('9', '5', 1, '1.00', '15.00', '0.13', '0.30'),
    linea('10', '5', 1, '1.00', '15.00', '0.13', '0.30')
  ];
  const pedidosVenta = [
    { id_pedido: '101', modalidad_entrega: 'domicilio', costo_entrega: '5.00' },
    { id_pedido: '102', modalidad_entrega: 'retiro', costo_entrega: '0.00' },
    { id_pedido: '103', modalidad_entrega: 'domicilio', costo_entrega: '5.00' },
    { id_pedido: '104', modalidad_entrega: 'domicilio', costo_entrega: '5.00' },
    { id_pedido: '105', modalidad_entrega: 'domicilio', costo_entrega: '5.00' }
  ];
  const pagosVenta = [
    { id_pago: '1', id_venta: '1', id_pedido: null, metodo: 'efectivo' },
    { id_pago: '2', id_venta: '2', id_pedido: null, metodo: 'efectivo' },
    { id_pago: '3', id_venta: null, id_pedido: '101', metodo: 'banca_movil' },
    { id_pago: '4', id_venta: null, id_pedido: '102', metodo: 'efectivo' },
    { id_pago: '5', id_venta: '5', id_pedido: null, metodo: 'efectivo' },
    { id_pago: '6', id_venta: null, id_pedido: '103', metodo: 'efectivo' },
    { id_pago: '7', id_venta: null, id_pedido: '105', metodo: 'efectivo' }
  ];
  const perdidas = [
    { causa: 'danado', id_producto: '1', cantidad: 2, valor_perdida: '1.60', fecha: new Date('2027-01-10T15:00:00.000Z') },
    { causa: 'roto', id_producto: '2', cantidad: 1, valor_perdida: '3.00', fecha: new Date('2027-01-11T15:00:00.000Z') },
    { causa: 'danado', id_producto: '2', cantidad: 1, valor_perdida: '3.00', fecha: new Date('2027-01-20T15:00:00.000Z') },
    { causa: 'caducado', id_producto: '1', cantidad: 5, valor_perdida: '4.00', fecha: new Date('2027-02-01T05:00:00.000Z') },
    { causa: 'danado', id_producto: '1', cantidad: 1, valor_perdida: '0.80', fecha: new Date('2027-01-01T04:59:59.000Z') }
  ];
  const gastos = [
    { tipo: 'combustible', periodo_inicio: '2027-01-01', monto: '4.00' },
    { tipo: 'combustible', periodo_inicio: '2027-01-01', monto: '2.00' },
    { tipo: 'transporte', periodo_inicio: '2027-01-01', monto: '3.50' },
    { tipo: 'combustible', periodo_inicio: '2027-02-01', monto: '9.00' }
  ];
  return { productosVenta: productos, ventas, detalles, pedidosVenta, pagosVenta, perdidas, gastos };
}

export function crearRepositorioReportesVentas({ datos = datosVentasReportes(), fallos = {} } = {}) {
  const base = datosReportes();
  const { repositorio: antiguo, llamadas } = crearRepositorioReportes({ ...base, productos: datos.productosVenta, fallos });
  const pasar = (nombre, argumentos) => {
    llamadas.push({ nombre, argumentos });
    if (fallos[nombre]) throw new ErrorReportesRepository('consulta_fallida');
  };
  const enPeriodo = (v, inicio, fin) => v.estado !== 'anulada' && v.fecha >= inicio && v.fecha < fin;
  const metodoDe = (v) => [...datos.pagosVenta].filter((p) => p.id_venta === v.id_venta || (p.id_pedido !== null && p.id_pedido === v.id_pedido)).sort((a, b) => Number(b.id_pago) - Number(a.id_pago))[0]?.metodo ?? null;

  function agregar(lineas) {
    const grupo = { ventas: new Set(), total: 0n, base: 0n, iva: 0n, valorada: 0n, costo: 0n, unidadesValoradas: 0, unidades: 0, sinCosto: 0, sinIva: 0 };
    for (const { venta, d } of lineas) {
      grupo.ventas.add(venta.id_venta);
      grupo.total += centimos(d.subtotal);
      grupo.unidades += d.cantidad;
      if (d.iva_monto !== null) {
        grupo.base += centimos(d.subtotal) - centimos(d.iva_monto);
        grupo.iva += centimos(d.iva_monto);
      } else grupo.sinIva += 1;
      if (d.costo_unitario === null) grupo.sinCosto += 1;
      if (d.iva_monto !== null && d.costo_unitario !== null) {
        grupo.valorada += centimos(d.subtotal) - centimos(d.iva_monto);
        grupo.costo += BigInt(d.cantidad) * centimos(d.costo_unitario);
        grupo.unidadesValoradas += d.cantidad;
      }
    }
    return { ventas: grupo.ventas.size, total_vendido: texto(grupo.total), base: texto(grupo.base), iva: texto(grupo.iva), base_valorada: texto(grupo.valorada), costo: texto(grupo.costo), unidades_valoradas: grupo.unidadesValoradas, unidades: grupo.unidades, lineas_sin_costo: grupo.sinCosto, lineas_sin_iva: grupo.sinIva };
  }

  const claveDe = (agrupar, venta, d) => ({
    dia: () => diaLocal(venta.fecha),
    semana: () => lunesDe(venta.fecha),
    mes: () => diaLocal(venta.fecha).slice(0, 7),
    canal: () => (venta.id_pedido === null ? 'local' : 'digital'),
    metodo: () => metodoDe(venta),
    tarifa: () => d.iva_tarifa,
    total: () => 'total'
  })[agrupar]();

  const repositorio = {
    ...antiguo,
    async agregarVentas({ inicio, fin, agrupar }) {
      pasar('agregarVentas', [{ inicio, fin, agrupar }]);
      const grupos = new Map();
      for (const venta of datos.ventas.filter((v) => enPeriodo(v, inicio, fin))) {
        for (const d of datos.detalles.filter((x) => x.id_venta === venta.id_venta)) {
          const clave = claveDe(agrupar, venta, d);
          grupos.set(clave, [...(grupos.get(clave) ?? []), { venta, d }]);
        }
      }
      return [...grupos].sort(([a], [b]) => (a === null ? -1 : b === null ? 1 : a < b ? -1 : a > b ? 1 : 0)).map(([clave, lineas]) => ({ clave, ...agregar(lineas) }));
    },
    async agregarVentasPorProducto({ inicio, fin }) {
      pasar('agregarVentasPorProducto', [{ inicio, fin }]);
      return datos.productosVenta.map((p) => {
        const lineas = [];
        for (const venta of datos.ventas.filter((v) => enPeriodo(v, inicio, fin))) for (const d of datos.detalles.filter((x) => x.id_venta === venta.id_venta && x.id_producto === p.id_producto)) lineas.push({ venta, d });
        return { clave: p.id_producto, nombre: p.nombre, activo: p.activo, ...agregar(lineas) };
      }).filter((fila) => fila.unidades > 0 || fila.activo);
    },
    async agregarPerdidas({ inicio, fin }) {
      pasar('agregarPerdidas', [{ inicio, fin }]);
      const grupos = new Map();
      for (const p of datos.perdidas.filter((x) => x.fecha >= inicio && x.fecha < fin)) {
        const clave = `${p.causa}|${p.id_producto}`;
        const previo = grupos.get(clave) ?? { causa: p.causa, id_producto: p.id_producto, nombre: datos.productosVenta.find((x) => x.id_producto === p.id_producto).nombre, registros: 0, unidades: 0, valor: 0n };
        grupos.set(clave, { ...previo, registros: previo.registros + 1, unidades: previo.unidades + p.cantidad, valor: previo.valor + centimos(p.valor_perdida) });
      }
      return [...grupos.values()].sort((a, b) => (a.causa < b.causa ? -1 : a.causa > b.causa ? 1 : Number(a.id_producto) - Number(b.id_producto))).map((g) => ({ ...g, valor: texto(g.valor) }));
    },
    async resumirDomicilios({ inicio, fin }) {
      pasar('resumirDomicilios', [{ inicio, fin }]);
      let pedidos = 0;
      let ingresos = 0n;
      for (const v of datos.ventas.filter((x) => enPeriodo(x, inicio, fin) && x.id_pedido !== null)) {
        const pedido = datos.pedidosVenta.find((p) => p.id_pedido === v.id_pedido);
        if (pedido?.modalidad_entrega !== 'domicilio') continue;
        pedidos += 1;
        ingresos += centimos(pedido.costo_entrega);
      }
      return { pedidos, ingresos: texto(ingresos) };
    },
    async sumarGastos({ desde, hasta }) {
      pasar('sumarGastos', [{ desde, hasta }]);
      const grupos = new Map();
      for (const g of datos.gastos.filter((x) => x.periodo_inicio >= desde && x.periodo_inicio < hasta)) {
        const previo = grupos.get(g.tipo) ?? { tipo: g.tipo, registros: 0, monto: 0n };
        grupos.set(g.tipo, { ...previo, registros: previo.registros + 1, monto: previo.monto + centimos(g.monto) });
      }
      return [...grupos.values()].sort((a, b) => (a.tipo < b.tipo ? -1 : 1)).map((g) => ({ ...g, monto: texto(g.monto) }));
    }
  };
  return { repositorio, llamadas };
}
