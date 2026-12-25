// TSK-088 (E8). Dobles de pruebas de la confirmación de pedidos: almacén transaccional en memoria con pedido, líneas, pago, inventarios y movimientos.
// No usa base de datos ni red. Todos los datos son ficticios; el estado se confirma solo si la transacción termina sin error.

// Configuración de negocio con el horario oficial, reutilizada del registro de pedidos.
import { configuracionAbierta } from './pedidoDobles.js';

// Pedido ficticio pendiente del titular 7.
export const pedidoBase = () => ({ id_pedido: '5', id_usuario: '7', id_direccion: null, codigo: 'PED-CODIGO-FICTICIO', estado: 'pendiente', modalidad_entrega: 'retiro', subtotal: '26.00', costo_entrega: '0.00', total: '26.00', observaciones: null, fecha_pedido: new Date('2027-01-15T19:00:00.000Z') });
// Líneas ficticias: 2 x 10.50 del producto 1 y 1 x 5.00 del producto 2.
export const lineasBase = () => [{ id_producto: '1', cantidad: 2, precio_unitario: '10.50', subtotal: '21.00' }, { id_producto: '2', cantidad: 1, precio_unitario: '5.00', subtotal: '5.00' }];
// Pago ficticio en efectivo pendiente por el total.
export const pagoBase = () => ({ metodo: 'efectivo', estado: 'pendiente', monto: '26.00' });

// Crea el almacén transaccional y el repositorio doble que opera sobre él.
export function crearAlmacenConfirmacion({ pedido = pedidoBase(), lineas = lineasBase(), pago = pagoBase(), inventarios = new Map([['1', 10], ['2', 3]]), productosActivos = new Set(['1', '2']), costos = new Map(), configuracion = configuracionAbierta(), fallos = {}, ganchos = {}, resultados = {}, fallosCierre = [] } = {}) {
  // Estado confirmado: solo lo que sobrevive a un COMMIT.
  let bd = { pedido: pedido === null ? null : { ...pedido }, lineas: lineas.map((l) => ({ ...l })), pago: pago === null ? null : { ...pago }, inventarios: new Map(inventarios), movimientos: [], historial: [], auditorias: [], notificaciones: [] };
  // Copia de trabajo de la transacción abierta.
  let copia = null;
  // Bitácora ordenada de eventos de transacción y de push.
  const eventos = [];
  // Llamadas observadas por operación.
  const llamadas = {};
  // Orden en que se bloquearon los inventarios y en que se descontaron.
  const ordenBloqueos = [];
  // Orden de los descuentos de stock.
  const ordenDescuentos = [];
  // Número de transacción vigente.
  let numeroTransaccion = 0;
  // Objeto que recibe el trabajo dentro de la transacción.
  let transaccionActual = null;
  // Transacciones con las que se escribió, para comprobar que fue una sola por intento.
  const escrituras = [];

  // Anota una llamada y ejecuta el gancho y el fallo programados, si los hay.
  async function pasar(nombre, argumentos) {
    // Cuenta y guarda los argumentos de la llamada.
    (llamadas[nombre] ??= []).push(argumentos);
    // Ejecuta el gancho previo de la prueba, que puede simular el paso del tiempo o una solicitud concurrente.
    if (typeof ganchos[nombre] === 'function') await ganchos[nombre](argumentos);
    // Toma el siguiente fallo programado para esta operación.
    const cola = fallos[nombre];
    // Si la cola tiene un elemento pendiente lo consume una sola vez.
    if (Array.isArray(cola) && cola.length > 0) {
      // Extrae el primer elemento de la cola.
      const siguiente = cola.shift();
      // Un elemento nulo significa «esta vez no falla».
      if (siguiente !== null) throw siguiente;
    }
  }
  // Comprueba que la operación recibe la transacción abierta y la registra.
  function exigir(t, nombre) {
    // Una operación fuera de la transacción abierta invalida la prueba.
    if (t !== transaccionActual || copia === null) throw new Error(`fuera-de-transaccion:${nombre}`);
    // Guarda que la operación usó la transacción vigente.
    escrituras.push({ operacion: nombre, transaccion: t.id });
  }
  // Toma un resultado forzado de la cola de una operación, si existe.
  const forzado = (nombre) => (Array.isArray(resultados[nombre]) && resultados[nombre].length > 0 ? resultados[nombre].shift() : undefined);

  // Repositorio doble con las mismas operaciones que el real.
  const repositorio = {
    // Bloquea y lee el pedido.
    async bloquearPedido(id, t) { await pasar('bloquearPedido', [id, t]); exigir(t, 'bloquearPedido'); return copia.pedido !== null && copia.pedido.id_pedido === id ? { ...copia.pedido } : null; },
    // Lee el pago, con o sin bloqueo.
    async leerPagoPedido(id, t, bloquear = false) { await pasar('leerPagoPedido', [id, t, bloquear]); exigir(t, 'leerPagoPedido'); return copia.pago === null ? null : { ...copia.pago }; },
    // Lee las líneas.
    async leerDetallesPedido(id, t) { await pasar('leerDetallesPedido', [id, t]); exigir(t, 'leerDetallesPedido'); return copia.lineas.map((l) => ({ ...l })); },
    // Lee la configuración del negocio.
    // La configuración debe leerse con la transacción abierta: «exigir» falla si se lee fuera de ella.
    async leerConfiguracionNegocio(t) { await pasar('leerConfiguracionNegocio', [t]); exigir(t, 'leerConfiguracionNegocio'); return typeof configuracion === 'function' ? configuracion() : configuracion; },
    // Indica si el producto sigue activo.
    async leerProductoActivo(id, t) { await pasar('leerProductoActivo', [id, t]); exigir(t, 'leerProductoActivo'); return productosActivos.has(id); },
    async leerCostoProducto(id, t) { await pasar('leerCostoProducto', [id, t]); exigir(t, 'leerCostoProducto'); return costos.has(id) ? costos.get(id) : null; },
    async fijarCostoDetalle(datos, t) { await pasar('fijarCostoDetalle', [datos, t]); exigir(t, 'fijarCostoDetalle'); for (const linea of copia.lineas.filter((l) => l.id_producto === datos.idProducto)) linea.costo_unitario = datos.costo; return 1; },
    // Bloquea el inventario y devuelve el stock actual.
    async bloquearInventario(id, t) { await pasar('bloquearInventario', [id, t]); exigir(t, 'bloquearInventario'); ordenBloqueos.push(id); return copia.inventarios.has(id) ? copia.inventarios.get(id) : null; },
    // Descuenta con UPDATE condicionado: solo si hay existencias suficientes.
    async descontarStock(id, cantidad, fecha, t) {
      // Anota la llamada y ejecuta ganchos y fallos.
      await pasar('descontarStock', [id, cantidad, fecha, t]);
      // Comprueba la transacción.
      exigir(t, 'descontarStock');
      // Anota el orden de descuento.
      ordenDescuentos.push(id);
      // Un resultado forzado simula que el UPDATE condicionado afectó otra cantidad de filas.
      const impuesto = forzado('descontarStock');
      // Lee el stock actual de la copia de trabajo.
      const stock = copia.inventarios.get(id);
      // Un «1» forzado sí aplica el descuento real, para comprobar que el rollback lo deshace.
      if (impuesto === 1 && stock !== undefined && stock >= cantidad) copia.inventarios.set(id, stock - cantidad);
      // Entrega el resultado forzado.
      if (impuesto !== undefined) return impuesto;
      // Sin existencias suficientes el UPDATE condicionado no afecta ninguna fila.
      if (stock === undefined || stock < cantidad) return 0;
      // Aplica el descuento sobre la copia de trabajo.
      copia.inventarios.set(id, stock - cantidad);
      // Una fila afectada.
      return 1;
    },
    // Cambia el estado solo si sigue en el estado esperado.
    async actualizarEstadoPedido(id, desde, hacia, fecha, t) {
      // Anota la llamada y ejecuta ganchos y fallos.
      await pasar('actualizarEstadoPedido', [id, desde, hacia, fecha, t]);
      // Comprueba la transacción.
      exigir(t, 'actualizarEstadoPedido');
      // Un resultado forzado simula que otro actor cambió el estado.
      const impuesto = forzado('actualizarEstadoPedido');
      // Entrega el resultado forzado.
      if (impuesto !== undefined) return impuesto;
      // Sin coincidencia de estado no se afecta ninguna fila.
      if (copia.pedido === null || copia.pedido.id_pedido !== id || copia.pedido.estado !== desde) return 0;
      // Aplica el cambio sobre la copia de trabajo.
      copia.pedido.estado = hacia;
      // Una fila afectada.
      return 1;
    },
    // Inserta los movimientos de inventario.
    async crearMovimientos(filas, t) { await pasar('crearMovimientos', [filas, t]); exigir(t, 'crearMovimientos'); copia.movimientos.push(...filas); },
    // Inserta el historial.
    async crearHistorial(datos, t) { await pasar('crearHistorial', [datos, t]); exigir(t, 'crearHistorial'); copia.historial.push(datos); },
    // Inserta una auditoría.
    async crearAuditoria(datos, t) { await pasar('crearAuditoria', [datos, t]); exigir(t, 'crearAuditoria'); copia.auditorias.push(datos); },
    // Inserta las notificaciones.
    async crearNotificaciones(filas, t) { await pasar('crearNotificaciones', [filas, t]); exigir(t, 'crearNotificaciones'); copia.notificaciones.push(...filas); }
  };

  // Transacción gestionada: confirma si el trabajo termina y descarta todo si lanza.
  async function enTransaccion(trabajo) {
    // Abre una transacción nueva con identificador propio.
    numeroTransaccion += 1;
    // Objeto que recibe el trabajo.
    transaccionActual = { id: numeroTransaccion };
    // Copia de trabajo profunda del estado confirmado.
    copia = structuredClone(bd);
    // Anota el inicio.
    eventos.push('begin');
    // Ejecuta el trabajo.
    try {
      // Espera el resultado del trabajo.
      const resultado = await trabajo(transaccionActual);
      // Un fallo programado al cerrar simula un error del COMMIT.
      if (fallosCierre.length > 0) { const error = fallosCierre.shift(); if (error !== null) throw error; }
      // Confirma la copia de trabajo como nuevo estado.
      bd = copia;
      // Anota la confirmación.
      eventos.push('commit');
      // Entrega el resultado.
      return resultado;
    } catch (error) {
      // Descarta la copia de trabajo.
      eventos.push('rollback');
      // Propaga el error original.
      throw error;
    } finally {
      // Cierra la transacción.
      copia = null;
      // Ya no hay transacción abierta.
      transaccionActual = null;
    }
  }

  // Entrega el repositorio, la transacción y todo lo observable; «estado» devuelve siempre el estado confirmado actual.
  return { repositorio, enTransaccion, estado: () => bd, eventos, llamadas, ordenBloqueos, ordenDescuentos, escrituras };
}
