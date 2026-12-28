export function crearAlmacenProductos({ productos = [], categorias = [], inventarios = null, historial = {}, fallos = {} } = {}) {
  let bd = {
    productos: structuredClone(productos),
    categorias: structuredClone(categorias),
    inventarios: structuredClone(inventarios ?? productos.map((p) => ({ id_producto: p.id_producto, stock_actual: 5 }))),
    auditorias: [],
    siguiente: 1
  };
  let copia = null;
  let actual = null;
  let cola = Promise.resolve();
  const eventos = [];
  const llamadas = [];
  const archivos = { guardados: [], descartados: [] };
  let contadorArchivos = 0;

  const pasar = (nombre) => {
    llamadas.push(nombre);
    const pendientes = fallos[nombre];
    if (Array.isArray(pendientes) && pendientes.length > 0) {
      const siguiente = pendientes.shift();
      if (siguiente !== null) throw siguiente;
    }
  };
  const exigir = (t, nombre) => {
    if (t !== actual || copia === null) throw new Error(`fuera-de-transaccion:${nombre}`);
  };

  async function enTransaccion(trabajo) {
    const anterior = cola;
    let liberar;
    cola = new Promise((resolver) => { liberar = resolver; });
    await anterior;
    actual = { id: eventos.length + 1 };
    copia = structuredClone(bd);
    eventos.push(`begin:${actual.id}`);
    try {
      const resultado = await trabajo(actual);
      bd = copia;
      eventos.push(`commit:${actual.id}`);
      return resultado;
    } catch (error) {
      eventos.push(`rollback:${actual.id}`);
      throw error;
    } finally {
      copia = null;
      actual = null;
      liberar();
    }
  }

  const fila = (p) => ({ ...p });

  const listados = {
    async bloquearProducto(id, t) { exigir(t, 'bloquearProducto'); pasar('bloquearProducto'); const p = copia.productos.find((x) => x.id_producto === id); return p === undefined ? null : fila(p); },
    async buscarCategoriaActiva(id, t) { exigir(t, 'buscarCategoriaActiva'); pasar('buscarCategoriaActiva'); const c = copia.categorias.find((x) => x.id_categoria === id && x.activo === true); return c === undefined ? null : { id_categoria: c.id_categoria }; },
    async actualizarProducto(id, valores, fecha, t) {
      exigir(t, 'actualizarProducto');
      pasar('actualizarProducto');
      const p = copia.productos.find((x) => x.id_producto === id);
      if (p === undefined) return 0;
      Object.assign(p, valores, { updated_at: fecha.toISOString() });
      return 1;
    },
    async contarHistorial(id, t) {
      exigir(t, 'contarHistorial');
      pasar('contarHistorial');
      const tiene = (tabla) => (historial[tabla] ?? []).includes(id);
      return { pedidos: tiene('pedido_detalles'), ventas: tiene('venta_detalles'), perdidas: tiene('perdidas_inventario'), movimientos: tiene('movimientos_inventario') };
    },
    async eliminarInventario(id, t) { exigir(t, 'eliminarInventario'); pasar('eliminarInventario'); const antes = copia.inventarios.length; copia.inventarios = copia.inventarios.filter((x) => x.id_producto !== id); return antes - copia.inventarios.length; },
    async eliminarProducto(id, t) { exigir(t, 'eliminarProducto'); pasar('eliminarProducto'); const antes = copia.productos.length; copia.productos = copia.productos.filter((x) => x.id_producto !== id); return antes - copia.productos.length; },
    async buscarEstadoProducto(id, t) { pasar('buscarEstadoProducto'); const p = (t === undefined ? bd : copia).productos.find((x) => x.id_producto === id); return p === undefined ? null : { id_producto: p.id_producto, activo: p.activo }; },
    async cambiarEstadoProducto(id, activo, fecha, t) { exigir(t, 'cambiarEstadoProducto'); pasar('cambiarEstadoProducto'); const p = copia.productos.find((x) => x.id_producto === id); if (p === undefined) return [0]; p.activo = activo; p.updated_at = fecha.toISOString(); return [1]; },
    async listarCambiosPrecio({ idProducto, pagina, limite }) {
      pasar('listarCambiosPrecio');
      const cambios = bd.auditorias.filter((a) => a.accion === 'actualizar_precio_producto' && a.entidad === 'productos' && a.id_registro === idProducto).sort((a, b) => (a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : b.id_auditoria - a.id_auditoria));
      return { total: cambios.length, filas: cambios.slice((pagina - 1) * limite, pagina * limite).map((a) => ({ fecha: a.fecha.toISOString(), id_usuario: a.id_usuario === null ? null : String(a.id_usuario), precio_anterior: a.detalle.precio_anterior, precio_nuevo: a.detalle.precio_nuevo })) };
    },
    async bloquearCategoria(id, t) { exigir(t, 'bloquearCategoria'); pasar('bloquearCategoria'); const c = copia.categorias.find((x) => x.id_categoria === id); return c === undefined ? null : { id_categoria: c.id_categoria, nombre: c.nombre, descripcion: c.descripcion ?? null, activo: c.activo }; },
    async actualizarCategoria(id, valores, fecha, t) {
      exigir(t, 'actualizarCategoria');
      pasar('actualizarCategoria');
      const c = copia.categorias.find((x) => x.id_categoria === id);
      if (c === undefined) return 0;
      Object.assign(c, valores, { updated_at: fecha.toISOString() });
      return 1;
    },
    async tieneProductosCategoria(id, t) { exigir(t, 'tieneProductosCategoria'); pasar('tieneProductosCategoria'); return copia.productos.some((x) => x.id_categoria === id); },
    async eliminarCategoria(id, t) { exigir(t, 'eliminarCategoria'); pasar('eliminarCategoria'); const antes = copia.categorias.length; copia.categorias = copia.categorias.filter((x) => x.id_categoria !== id); return antes - copia.categorias.length; },
    async listarCategorias() { return bd.categorias.map((c) => ({ id_categoria: c.id_categoria, nombre: c.nombre, descripcion: c.descripcion ?? null, activo: c.activo })); },
    async listarProductos() {
      return bd.productos.map((p) => ({ id_producto: p.id_producto, id_categoria: p.id_categoria, nombre: p.nombre, descripcion: p.descripcion, marca: p.marca, presentacion: p.presentacion, precio: p.precio, activo: p.activo, imagen_url: p.imagen_url ?? null, categoria: { nombre: bd.categorias.find((c) => c.id_categoria === p.id_categoria)?.nombre ?? '' }, inventario: bd.inventarios.find((i) => i.id_producto === p.id_producto) === undefined ? null : { stock_actual: 5, stock_minimo: 1 }, costo_adquisicion: '1.00', procedencia: 'Oculta' }));
    }
  };

  const altas = {
    async buscarCategoria(nombre, t) {
      exigir(t, 'buscarCategoria');
      pasar('buscarCategoria');
      const normalizar = (texto) => texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
      const c = copia.categorias.find((x) => normalizar(x.nombre) === normalizar(nombre));
      return c === undefined ? null : { id_categoria: c.id_categoria };
    },
    async buscarProducto(nombre, t) {
      exigir(t, 'buscarProducto');
      pasar('buscarProducto');
      const normalizar = (texto) => texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
      const p = copia.productos.find((x) => normalizar(x.nombre) === normalizar(nombre));
      return p === undefined ? null : { id_producto: p.id_producto };
    },
    async crearAuditoria(datos, t) {
      exigir(t, 'crearAuditoria');
      pasar('crearAuditoria');
      copia.auditorias.push({ ...structuredClone(datos), id_auditoria: copia.siguiente++ });
    }
  };

  const almacen = {
    carpeta: '.',
    async guardar(bytes) {
      pasar('guardarImagen');
      contadorArchivos += 1;
      const nombre = `00000000-0000-4000-8000-${String(contadorArchivos).padStart(12, '0')}.webp`;
      archivos.guardados.push({ nombre, bytes: bytes.length });
      return nombre;
    },
    async descartar(nombre) { archivos.descartados.push(nombre); }
  };

  return { listados, altas, almacen, enTransaccion, estado: () => bd, eventos, llamadas, archivos };
}
