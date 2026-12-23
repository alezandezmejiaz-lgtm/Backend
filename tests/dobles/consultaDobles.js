// TSK-091 (consultas). Doble en memoria del repositorio de solo consulta de pedidos, con datos ficticios de dos titulares.
// Imita la semántica del repositorio real (titularidad, filtros, orden fecha DESC e id DESC, paginación y búsqueda) sin base de datos y sin ninguna operación de escritura.

// Datos de titulares ficticios: el 7 tiene 25 pedidos y el 8 tiene 2.
export const USUARIOS = Object.freeze([
  // Titular con teléfono ecuatoriano ficticio.
  { id_usuario: '7', nombre_completo: 'Ana Ficticia', telefono: '0991234567' },
  // Otro titular, con teléfono ausente.
  { id_usuario: '8', nombre_completo: 'Beto Ficticio', telefono: null }
]);

// Compara dos identificadores BIGINT en texto de forma numérica exacta.
const comparar = (a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);

// Construye los datos por defecto: pedidos 1..25 del titular 7 y 26..27 del titular 8.
export function crearDatosConsulta() {
  // Acumuladores.
  const pedidos = [];
  // Líneas por pedido.
  const detalles = [];
  // Pagos por pedido.
  const pagos = [];
  // Historial por pedido.
  const historial = [];
  // Genera 27 pedidos.
  for (let i = 1; i <= 27; i += 1) {
    // Identificador del pedido como texto.
    const id = String(i);
    // Los pedidos 1..25 son del titular 7 y el resto del 8.
    const id_usuario = i <= 25 ? '7' : '8';
    // La fecha crece con el identificador, salvo el pedido 24, que empata con el 25 para probar el desempate por identificador.
    const fecha = new Date(Date.UTC(2027, 0, 1, 12, 0, i === 24 ? 25 : i));
    // Estado: el pedido 3 está confirmado y el 4 cancelado; el resto, pendiente.
    const estado = i === 3 ? 'confirmado' : i === 4 ? 'cancelado' : 'pendiente';
    // Inserta el pedido con importes ficticios.
    pedidos.push({ id_pedido: id, id_usuario, codigo: `PED-${String(i).padStart(4, '0')}`, estado, modalidad_entrega: 'retiro', subtotal: '26.00', costo_entrega: '0.00', total: '26.00', observaciones: i === 1 ? 'sin hielo' : null, fecha_pedido: fecha });
    // Inserta dos líneas: 2 x 10.50 del producto 1 y 1 x 5.00 del producto 2.
    detalles.push({ id_pedido: id, id_producto: '1', cantidad: 2, precio_unitario: '10.50', subtotal: '21.00' }, { id_pedido: id, id_producto: '2', cantidad: 1, precio_unitario: '5.00', subtotal: '5.00' });
    // Inserta el pago en efectivo, pendiente: el efectivo se cobra en la entrega.
    pagos.push({ id_pedido: id, metodo: 'efectivo', estado: 'pendiente', monto: '26.00' });
    // Historial del alta: de NULL a pendiente, con el titular como actor.
    historial.push({ id_pedido: id, estado_anterior: null, estado_nuevo: 'pendiente', motivo: null, id_usuario, fecha_cambio: fecha });
    // El pedido confirmado añade la fila de la confirmación hecha por el administrador 1 con un motivo interno.
    if (i === 3) historial.push({ id_pedido: id, estado_anterior: 'pendiente', estado_nuevo: 'confirmado', motivo: 'motivo interno del personal', id_usuario: '1', fecha_cambio: new Date(Date.UTC(2027, 0, 1, 13, 0, 0)) });
  }
  // Entrega los datos.
  return { pedidos, detalles, pagos, historial };
}

// Crea el repositorio doble; «fallar» es un conjunto de nombres de operación que lanzan un error con SQL ficticio.
export function crearRepositorioConsulta({ datos = crearDatosConsulta(), usuarios = USUARIOS, productos = new Map([['1', 'Vino ficticio'], ['2', 'Ron ficticio']]), fallar = new Set(), transformar = {} } = {}) {
  // Bitácora de llamadas con sus argumentos.
  const llamadas = [];
  // Anota la llamada y lanza el fallo programado, si lo hay.
  const pasar = (nombre, argumentos) => {
    // Registra la llamada.
    llamadas.push({ nombre, argumentos });
    // Un fallo programado simula un error de la base con SQL que no debe filtrarse.
    if (fallar.has(nombre)) throw new Error('SELECT secreto-interno FROM pedidos');
  };
  // Entrega el repositorio y la bitácora.
  return {
    // Bitácora observable.
    llamadas,
    // Repositorio con las nueve lecturas del contrato interno.
    repositorio: {
      // Lista una página con filtros, orden y paginación.
      async listarPedidos(parametros) {
        // Anota la llamada.
        pasar('listarPedidos', [parametros]);
        // Filtra por titular, estado y búsqueda.
        const filtrados = datos.pedidos.filter((p) => (parametros.idUsuario === undefined || p.id_usuario === parametros.idUsuario) && (parametros.estado === undefined || p.estado === parametros.estado) && (parametros.desde === undefined || p.fecha_pedido.getTime() >= Date.parse(`${parametros.desde}T05:00:00.000Z`)) && (parametros.hasta === undefined || p.fecha_pedido.getTime() < Date.parse(`${parametros.hasta}T05:00:00.000Z`) + 86400000) && (parametros.busqueda === undefined || p.codigo === parametros.busqueda || usuarios.some((u) => u.id_usuario === p.id_usuario && u.nombre_completo.toLowerCase().includes(parametros.busqueda.toLowerCase()))));
        // Orden fecha_pedido DESC e id_pedido DESC.
        const ordenados = [...filtrados].sort((a, b) => b.fecha_pedido - a.fecha_pedido || comparar(b.id_pedido, a.id_pedido));
        // Página solicitada.
        const filas = ordenados.slice((parametros.pagina - 1) * parametros.limite, parametros.pagina * parametros.limite).map((p) => ({ ...p }));
        // Entrega total y filas.
        return { total: ordenados.length, filas };
      },
      // Lee un pedido, con titularidad si se pide.
      async leerPedido({ idPedido, idUsuario }) {
        // Anota la llamada.
        pasar('leerPedido', [{ idPedido, idUsuario }]);
        // Busca por identificador y, si se pide, por titular.
        const fila = datos.pedidos.find((p) => p.id_pedido === idPedido && (idUsuario === undefined || p.id_usuario === idUsuario));
        // Entrega una copia o null.
        return fila === undefined ? null : { ...(transformar.pedido ? transformar.pedido(fila) : fila) };
      },
      // Lee las líneas.
      async leerDetalles(idPedido) { pasar('leerDetalles', [idPedido]); return datos.detalles.filter((d) => d.id_pedido === idPedido).map(({ id_producto, cantidad, precio_unitario, subtotal }) => ({ id_producto, cantidad, precio_unitario, subtotal })); },
      // Lee el pago.
      async leerPago(idPedido) { pasar('leerPago', [idPedido]); const pago = datos.pagos.find((p) => p.id_pedido === idPedido); return pago === undefined ? null : { metodo: pago.metodo, estado: pago.estado, monto: pago.monto }; },
      // Lee los pagos de varios pedidos.
      async leerPagos(ids) { pasar('leerPagos', [ids]); return datos.pagos.filter((p) => ids.includes(p.id_pedido)).map(({ id_pedido, metodo, estado }) => ({ id_pedido, metodo, estado })); },
      // Lee el historial.
      async leerHistorial(idPedido) { pasar('leerHistorial', [idPedido]); return datos.historial.filter((h) => h.id_pedido === idPedido).map(({ estado_anterior, estado_nuevo, motivo, id_usuario, fecha_cambio }) => ({ estado_anterior, estado_nuevo, motivo, id_usuario, fecha_cambio })); },
      // Lee los nombres de productos.
      async leerNombresProductos(ids) { pasar('leerNombresProductos', [ids]); return new Map(ids.filter((id) => productos.has(id)).map((id) => [id, productos.get(id)])); },
      // Lee los nombres de titulares.
      async leerNombresUsuarios(ids) { pasar('leerNombresUsuarios', [ids]); return new Map(usuarios.filter((u) => ids.includes(u.id_usuario)).map((u) => [u.id_usuario, u.nombre_completo])); },
      // Lee el contacto de un titular.
      async leerContactoUsuario(id) { pasar('leerContactoUsuario', [id]); const u = usuarios.find((x) => x.id_usuario === id); return u === undefined ? null : { ...u }; }
    }
  };
}
