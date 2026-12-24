const conErrno = (errno) => Object.assign(new Error('fallo ficticio'), { original: { errno } });

export const NOMBRE_PNG = `${'b'.repeat(48)}.png`;
export const NOMBRE_PDF = `${'d'.repeat(48)}.pdf`;
export const NOMBRE_AUSENTE = `${'c'.repeat(48)}.png`;

export function datosIniciales() {
  const fecha = (iso) => new Date(iso);
  return {
    usuarios: new Map([['7', 'Titular Siete'], ['8', 'Titular Ocho']]),
    pedidos: [
      { id_pedido: '10', id_usuario: '7', codigo: 'PED-0010', estado: 'pendiente', modalidad_entrega: 'retiro', total: '26.00', fecha_pedido: fecha('2027-01-15T14:00:00.000Z') },
      { id_pedido: '11', id_usuario: '8', codigo: 'PED-0011', estado: 'pendiente', modalidad_entrega: 'domicilio', total: '31.50', fecha_pedido: fecha('2027-01-15T14:05:00.000Z') },
      { id_pedido: '12', id_usuario: '7', codigo: 'PED-0012', estado: 'pendiente', modalidad_entrega: 'retiro', total: '26.00', fecha_pedido: fecha('2027-01-15T14:10:00.000Z') },
      { id_pedido: '13', id_usuario: '7', codigo: 'PED-0013', estado: 'cancelado', modalidad_entrega: 'retiro', total: '12.00', fecha_pedido: fecha('2027-01-15T14:15:00.000Z') },
      { id_pedido: '14', id_usuario: '8', codigo: 'PED-0014', estado: 'confirmado', modalidad_entrega: 'retiro', total: '9.00', fecha_pedido: fecha('2027-01-14T14:15:00.000Z') }
    ],
    pagos: [
      { id_pago: '50', id_pedido: '10', metodo: 'banca_movil', estado: 'en_verificacion', monto: '26.00', referencia: 'TRX-1', fecha_pago: null, id_verificador: null, created_at: fecha('2027-01-15T15:00:00.000Z') },
      { id_pago: '51', id_pedido: '11', metodo: 'banca_movil', estado: 'en_verificacion', monto: '31.50', referencia: 'TRX-2', fecha_pago: null, id_verificador: null, created_at: fecha('2027-01-15T15:05:00.000Z') },
      { id_pago: '52', id_pedido: '12', metodo: 'efectivo', estado: 'pendiente', monto: '26.00', referencia: null, fecha_pago: null, id_verificador: null, created_at: fecha('2027-01-15T15:10:00.000Z') },
      { id_pago: '53', id_pedido: '13', metodo: 'banca_movil', estado: 'en_verificacion', monto: '12.00', referencia: 'TRX-3', fecha_pago: null, id_verificador: null, created_at: fecha('2027-01-15T15:15:00.000Z') },
      { id_pago: '54', id_pedido: '14', metodo: 'banca_movil', estado: 'confirmado', monto: '9.00', referencia: 'TRX-1', fecha_pago: fecha('2027-01-14T16:00:00.000Z'), id_verificador: '1', created_at: fecha('2027-01-14T15:00:00.000Z') },
      { id_pago: '55', id_pedido: null, metodo: 'banca_movil', estado: 'en_verificacion', monto: '5.00', referencia: 'TRX-9', fecha_pago: null, id_verificador: null, created_at: fecha('2027-01-15T15:20:00.000Z') }
    ],
    comprobantes: [
      { id_pago: '50', archivo_url: NOMBRE_PNG, tipo_archivo: 'image/png', fecha_carga: fecha('2027-01-15T15:00:00.000Z') },
      { id_pago: '51', archivo_url: NOMBRE_PDF, tipo_archivo: 'application/pdf', fecha_carga: fecha('2027-01-15T15:05:00.000Z') },
      { id_pago: '53', archivo_url: NOMBRE_AUSENTE, tipo_archivo: 'image/png', fecha_carga: fecha('2027-01-15T15:15:00.000Z') }
    ],
    historial: [],
    auditorias: [],
    notificaciones: []
  };
}

export function crearAlmacenVerificacion({ datos = datosIniciales(), fallos = {} } = {}) {
  let bd = datos;
  let copia = null;
  let actual = null;
  let contador = 0;
  let cola = Promise.resolve();
  const contadores = { bloqueosPago: 0, bloqueosPedido: 0, escrituras: 0, transacciones: 0 };

  const exigir = (t, nombre) => {
    if (t !== actual || copia === null) throw new Error(`fuera-de-transaccion:${nombre}`);
  };
  const programado = (nombre) => {
    const pendientes = fallos[nombre];
    if (Array.isArray(pendientes) && pendientes.length > 0) {
      const siguiente = pendientes.shift();
      if (siguiente !== null) throw siguiente;
    }
  };
  const pedidoDe = (estado, id) => estado.pedidos.find((p) => p.id_pedido === id);
  const clonar = (valor) => structuredClone(valor);

  const repositorio = {
    async listarEnVerificacion({ pagina, limite, conCliente }) {
      programado('lectura');
      const filas = bd.pagos.filter((p) => p.metodo === 'banca_movil' && p.estado === 'en_verificacion' && p.id_pedido !== null).sort((a, b) => a.created_at - b.created_at || Number(a.id_pago) - Number(b.id_pago));
      return {
        total: filas.length,
        filas: filas.slice((pagina - 1) * limite, pagina * limite).map((p) => {
          const pedido = pedidoDe(bd, p.id_pedido);
          return { id_pago: p.id_pago, id_pedido: p.id_pedido, codigo: pedido.codigo, fecha_pedido: pedido.fecha_pedido.toISOString(), referencia: p.referencia, monto: p.monto, fecha_registro_pago: p.created_at.toISOString(), ...(conCliente ? { nombre_cliente: bd.usuarios.get(pedido.id_usuario) } : {}) };
        })
      };
    },
    async leerDetalle(idPago, { conCliente }) {
      programado('lectura');
      const p = bd.pagos.find((x) => x.id_pago === idPago && x.id_pedido !== null);
      if (p === undefined) return null;
      const pedido = pedidoDe(bd, p.id_pedido);
      const comprobante = [...bd.comprobantes].reverse().find((c) => c.id_pago === idPago);
      return {
        id_pago: p.id_pago, metodo: p.metodo, estado: p.estado, monto: p.monto, referencia: p.referencia, fecha_pago: p.fecha_pago === null ? null : p.fecha_pago.toISOString(), fecha_registro_pago: p.created_at.toISOString(),
        posible_duplicado: bd.pagos.some((o) => o.metodo === 'banca_movil' && o.referencia === p.referencia && o.id_pago !== p.id_pago),
        pedido: { id_pedido: pedido.id_pedido, codigo: pedido.codigo, estado: pedido.estado, modalidad_entrega: pedido.modalidad_entrega, total: pedido.total, fecha_pedido: pedido.fecha_pedido.toISOString(), ...(conCliente ? { nombre_cliente: bd.usuarios.get(pedido.id_usuario) } : {}) },
        comprobante: comprobante === undefined ? null : { tipo_archivo: comprobante.tipo_archivo, fecha_carga: comprobante.fecha_carga.toISOString() }
      };
    },
    async leerComprobantePorPago(idPago) {
      programado('lectura');
      const p = bd.pagos.find((x) => x.id_pago === idPago && x.metodo === 'banca_movil' && x.id_pedido !== null);
      const c = p === undefined ? undefined : [...bd.comprobantes].reverse().find((x) => x.id_pago === idPago);
      return c === undefined ? null : { archivo_url: c.archivo_url, tipo_archivo: c.tipo_archivo };
    },
    async leerComprobanteDePedido({ idPedido, idUsuario }) {
      programado('lectura');
      const pedido = pedidoDe(bd, idPedido);
      if (pedido === undefined || pedido.id_usuario !== idUsuario) return null;
      const pago = bd.pagos.find((x) => x.id_pedido === idPedido && x.metodo === 'banca_movil');
      const c = pago === undefined ? undefined : [...bd.comprobantes].reverse().find((x) => x.id_pago === pago.id_pago);
      return c === undefined ? null : { archivo_url: c.archivo_url, tipo_archivo: c.tipo_archivo };
    },
    async leerPago(idPago) {
      programado('lectura');
      const p = bd.pagos.find((x) => x.id_pago === idPago);
      return p === undefined || p.id_pedido === null ? null : { id_pago: p.id_pago, id_pedido: p.id_pedido, metodo: p.metodo, estado: p.estado };
    },
    async bloquearPago(idPago, t) {
      exigir(t, 'bloquearPago');
      contadores.bloqueosPago += 1;
      const p = copia.pagos.find((x) => x.id_pago === idPago);
      return p === undefined || p.id_pedido === null ? null : { id_pago: p.id_pago, id_pedido: p.id_pedido, metodo: p.metodo, estado: p.estado, monto: p.monto };
    },
    async decidirPago({ idPago, hacia, idVerificador, fecha }, t) {
      exigir(t, 'decidirPago');
      if (Array.isArray(fallos.interbloqueos) && fallos.interbloqueos.length > 0) {
        const codigo = fallos.interbloqueos.shift();
        if (codigo !== null) throw conErrno(codigo);
      }
      if (Array.isArray(fallos.filas) && fallos.filas.length > 0) return fallos.filas.shift();
      const p = copia.pagos.find((x) => x.id_pago === idPago && x.metodo === 'banca_movil' && x.estado === 'en_verificacion');
      if (p === undefined) return 0;
      Object.assign(p, { estado: hacia, id_verificador: idVerificador, updated_at: fecha }, hacia === 'confirmado' ? { fecha_pago: fecha } : {});
      contadores.escrituras += 1;
      return 1;
    }
  };

  const repositorioPedidos = {
    async bloquearPedido(idPedido, t) {
      exigir(t, 'bloquearPedido');
      contadores.bloqueosPedido += 1;
      const p = pedidoDe(copia, idPedido);
      return p === undefined ? null : { id_pedido: p.id_pedido, id_usuario: p.id_usuario, codigo: p.codigo, estado: p.estado, modalidad_entrega: p.modalidad_entrega, total: p.total };
    },
    async crearHistorial(fila, t) { exigir(t, 'crearHistorial'); programado('historial'); contadores.escrituras += 1; copia.historial.push(fila); },
    async crearAuditoria(fila, t) { exigir(t, 'crearAuditoria'); programado('auditoria'); contadores.escrituras += 1; copia.auditorias.push(fila); },
    async crearNotificaciones(filas, t) { exigir(t, 'crearNotificaciones'); programado('notificaciones'); contadores.escrituras += 1; copia.notificaciones.push(...filas); }
  };

  async function enTransaccion(trabajo) {
    const anterior = cola;
    let liberar;
    cola = new Promise((resolver) => { liberar = resolver; });
    await anterior;
    contador += 1;
    contadores.transacciones += 1;
    actual = { id: contador };
    copia = clonar(bd);
    try {
      const resultado = await trabajo(actual);
      bd = copia;
      return resultado;
    } finally {
      actual = null;
      copia = null;
      liberar();
    }
  }

  return { repositorio, repositorioPedidos, enTransaccion, contadores, estado: () => bd, instantanea: () => JSON.stringify([...bd.pagos, ...bd.pedidos, bd.historial, bd.auditorias, bd.notificaciones]) };
}
