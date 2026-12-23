// TSK-091 (4.2.2, consultas), capa services. E2 GET /api/pedidos, E3 GET /api/pedidos/:id, E6 GET /api/admin/pedidos y E7 GET /api/admin/pedidos/:id (contrato 4.1.3 Rev. 4 §1.4 y §1.7).
// Solo lectura, sin transacciones ni bloqueos. Titularidad estricta en E2/E3: el titular sale de la sesión y un pedido ajeno se responde igual que uno inexistente (404 no_encontrado).
// Devuelve solo los campos del contrato: sin correo, hash, fecha de nacimiento ni datos bancarios; teléfono y nombre solo al Administrador (E6 nombre; E7 nombre y teléfono).
// Nunca registra datos de la solicitud ni de la respuesta.

// Error esperado con estado HTTP y código fijo, ya definido por el registro de pedidos.
import { ErrorPedido } from './pedidoService.js';
// Validación de los parámetros de listado y del identificador de ruta.
import { validarConsultaVacia, validarIdPedido, validarListado } from '../validators/pedidoConsultaValidator.js';
// Validación del identificador BIGINT en texto.
import { esIdentificadorValido } from '../utils/identificador.js';

// Operaciones del repositorio que el servicio necesita.
const OPERACIONES = ['listarPedidos', 'leerPedido', 'leerDetalles', 'leerPago', 'leerPagos', 'leerHistorial', 'leerNombresProductos', 'leerNombresUsuarios', 'leerContactoUsuario'];

// Convierte un instante de la base en texto ISO-8601 UTC.
function aIso(valor) {
  // La base puede entregar un Date o un texto; ambos se normalizan.
  const fecha = valor instanceof Date ? valor : new Date(valor);
  // Una fecha inválida es una fila inconsistente: falla cerrado.
  if (Number.isNaN(fecha.getTime())) throw new ErrorPedido(503, 'no_disponible');
  // Entrega el texto ISO.
  return fecha.toISOString();
}

// Crea el servicio con el repositorio de consulta inyectado.
export function crearPedidoConsultaService({ repositorio } = {}) { // El objeto vacío lleva al error de composición.
  // Exige el repositorio completo: su ausencia es un error de composición, no de configuración.
  if (!OPERACIONES.every((nombre) => typeof repositorio?.[nombre] === 'function')) throw new TypeError('Dependencias de consulta de pedidos incompletas.');

  // Ejecuta una lectura y traduce cualquier fallo del repositorio a 503 sin detalles; los errores del servicio se conservan.
  async function leer(operacion) {
    // Protege la lectura del repositorio.
    try {
      // Espera el resultado.
      return await operacion();
    } catch (error) {
      // Un error esperado del servicio (por ejemplo, una fila inconsistente) se propaga tal cual.
      if (error instanceof ErrorPedido) throw error;
      // Cualquier otro fallo se sustituye por indisponibilidad, sin SQL ni causa.
      throw new ErrorPedido(503, 'no_disponible');
    }
  }

  // Resumen del pedido para listados: campos propuestos (el contrato no detalla PedidoResumen).
  const aResumen = (fila) => ({ id_pedido: fila.id_pedido, codigo: fila.codigo, estado: fila.estado, modalidad_entrega: fila.modalidad_entrega, total: fila.total, fecha_pedido: aIso(fila.fecha_pedido) });

  // Convierte la paginación en el objeto del contrato.
  const aPaginacion = (parametros, total) => ({ pagina: parametros.pagina, limite: parametros.limite, total });

  // Valida el identificador de la sesión: un valor inválido es un fallo de integración.
  function exigirActor(idUsuario) {
    // Un identificador no canónico no puede venir de una sesión válida.
    if (!esIdentificadorValido(idUsuario)) throw new ErrorPedido(401, 'sesion_no_valida');
  }

  // Líneas del pedido con el nombre actual del producto y el precio histórico congelado.
  async function aLineas(detalles) {
    // Un pedido sin líneas es una lectura inconsistente.
    if (detalles.length === 0) throw new ErrorPedido(503, 'no_disponible');
    // Identificadores distintos de producto.
    const ids = [...new Set(detalles.map((linea) => linea.id_producto))];
    // Nombres actuales de los productos.
    const nombres = await repositorio.leerNombresProductos(ids);
    // Entrega cada línea con su nombre (null si el producto ya no se encuentra).
    return detalles.map((linea) => ({ id_producto: linea.id_producto, nombre: nombres.get(linea.id_producto) ?? null, cantidad: linea.cantidad, precio_unitario: linea.precio_unitario, subtotal: linea.subtotal }));
  }

  // Cuerpo común del detalle de un pedido: datos del pedido, líneas y pago.
  function aDetalle(pedido, lineas, pago) {
    // Un pedido sin pago es una lectura inconsistente.
    if (pago === null) throw new ErrorPedido(503, 'no_disponible');
    // Entrega los datos del contrato con importes de dos decimales y fecha ISO.
    return { id_pedido: pedido.id_pedido, codigo: pedido.codigo, estado: pedido.estado, modalidad_entrega: pedido.modalidad_entrega, subtotal: pedido.subtotal, costo_entrega: pedido.costo_entrega, total: pedido.total, observaciones: pedido.observaciones, fecha_pedido: aIso(pedido.fecha_pedido), detalles: lineas, pago: { metodo: pago.metodo, estado: pago.estado, monto: pago.monto } };
  }

  // E2: lista los pedidos del titular autenticado con paginación y orden fijo fecha_pedido DESC, id_pedido DESC.
  async function listarPropios(consulta, idUsuario) {
    // El titular lo entrega la sesión.
    exigirActor(idUsuario);
    // Valida los parámetros con lista cerrada.
    const parametros = validarListado(consulta, { administrador: false });
    // Parámetro inválido o no documentado: 400 sin eco de valores.
    if (parametros === null) throw new ErrorPedido(400, 'entrada_invalida');
    // Lee la página filtrando siempre por el titular del token.
    const { total, filas } = await leer(() => repositorio.listarPedidos({ idUsuario, estado: parametros.estado, desde: parametros.desde, hasta: parametros.hasta, pagina: parametros.pagina, limite: parametros.limite }));
    // Entrega los resúmenes y la paginación.
    return { datos: filas.map(aResumen), paginacion: aPaginacion(parametros, total) };
  }

  // E3: detalle de un pedido propio con líneas, pago e historial sin motivo ni actor.
  async function detallePropio(id, idUsuario, consulta) {
    // El titular lo entrega la sesión.
    exigirActor(idUsuario);
    // El detalle no documenta parámetros: cualquier clave de consulta (desconocida, repetida o anidada) responde 400.
    if (!validarConsultaVacia(consulta)) throw new ErrorPedido(400, 'entrada_invalida');
    // El identificador de ruta debe ser canónico.
    const idPedido = validarIdPedido(id);
    // Identificador inválido: 400.
    if (idPedido === null) throw new ErrorPedido(400, 'entrada_invalida');
    // Lee el pedido aplicando la titularidad dentro de la consulta.
    const pedido = await leer(() => repositorio.leerPedido({ idPedido, idUsuario }));
    // Inexistente o ajeno: la misma respuesta, sin revelar existencia.
    if (pedido === null) throw new ErrorPedido(404, 'no_encontrado');
    // Lee líneas, pago e historial.
    const [detalles, pago, historial] = await leer(() => Promise.all([repositorio.leerDetalles(idPedido), repositorio.leerPago(idPedido), repositorio.leerHistorial(idPedido)]));
    // Líneas con el nombre actual del producto.
    const lineas = await leer(() => aLineas(detalles));
    // Entrega el pedido con el historial reducido a lo que ve el titular.
    return { pedido: { ...aDetalle(pedido, lineas, pago), historial: historial.map((fila) => ({ estado_anterior: fila.estado_anterior, estado_nuevo: fila.estado_nuevo, fecha_cambio: aIso(fila.fecha_cambio) })) } };
  }

  // E6: lista pedidos para el Administrador con filtro por estado y búsqueda por código exacto o nombre del cliente.
  async function listarAdmin(consulta) {
    // Valida los parámetros con lista cerrada, incluida la búsqueda.
    const parametros = validarListado(consulta, { administrador: true });
    // Parámetro inválido o no documentado: 400 sin eco de valores.
    if (parametros === null) throw new ErrorPedido(400, 'entrada_invalida');
    // Lee la página sin filtro de titular.
    const { total, filas } = await leer(() => repositorio.listarPedidos({ estado: parametros.estado, busqueda: parametros.busqueda, pagina: parametros.pagina, limite: parametros.limite }));
    // Sin filas no hace falta completar nada.
    if (filas.length === 0) return { datos: [], paginacion: aPaginacion(parametros, total) };
    // Identificadores de pedidos y de titulares de la página.
    const idsPedido = filas.map((fila) => fila.id_pedido);
    // Titulares distintos de la página.
    const idsUsuario = [...new Set(filas.map((fila) => fila.id_usuario))];
    // Completa nombres de titulares y estado del pago en consultas únicas.
    const [nombres, pagos] = await leer(() => Promise.all([repositorio.leerNombresUsuarios(idsUsuario), repositorio.leerPagos(idsPedido)]));
    // Entrega cada resumen con el titular (id y nombre) y el pago (método y estado): campos propuestos, el contrato solo fija {datos, paginacion}.
    return { datos: filas.map((fila) => ({ ...aResumen(fila), usuario: { id_usuario: fila.id_usuario, nombre_completo: nombres.get(fila.id_usuario) ?? null }, pago: (({ metodo, estado }) => (metodo === undefined ? null : { metodo, estado }))(pagos.find((p) => p.id_pedido === fila.id_pedido) ?? {}) })), paginacion: aPaginacion(parametros, total) };
  }

  // E7: detalle administrativo con contacto del titular, líneas, pago e historial completo con motivo y actor.
  async function detalleAdmin(id, consulta) {
    // El detalle no documenta parámetros: cualquier clave de consulta (desconocida, repetida o anidada) responde 400.
    if (!validarConsultaVacia(consulta)) throw new ErrorPedido(400, 'entrada_invalida');
    // El identificador de ruta debe ser canónico.
    const idPedido = validarIdPedido(id);
    // Identificador inválido: 400.
    if (idPedido === null) throw new ErrorPedido(400, 'entrada_invalida');
    // Lee el pedido sin filtro de titular.
    const pedido = await leer(() => repositorio.leerPedido({ idPedido }));
    // Pedido inexistente.
    if (pedido === null) throw new ErrorPedido(404, 'no_encontrado');
    // Lee líneas, pago, historial y contacto del titular.
    const [detalles, pago, historial, contacto] = await leer(() => Promise.all([repositorio.leerDetalles(idPedido), repositorio.leerPago(idPedido), repositorio.leerHistorial(idPedido), repositorio.leerContactoUsuario(pedido.id_usuario)]));
    // Un titular inexistente es una lectura inconsistente.
    if (contacto === null) throw new ErrorPedido(503, 'no_disponible');
    // Líneas con el nombre actual del producto.
    const lineas = await leer(() => aLineas(detalles));
    // Entrega el pedido con contacto e historial completo. La dirección de domicilio (RF-297, 4.2.3) no se incluye todavía.
    return { pedido: { ...aDetalle(pedido, lineas, pago), usuario: { id_usuario: contacto.id_usuario, nombre_completo: contacto.nombre_completo, telefono: contacto.telefono }, historial: historial.map((fila) => ({ estado_anterior: fila.estado_anterior, estado_nuevo: fila.estado_nuevo, motivo: fila.motivo, id_usuario: fila.id_usuario, fecha_cambio: aIso(fila.fecha_cambio) })) } };
  }

  // Expone solo las cuatro consultas.
  return Object.freeze({ listarPropios, detallePropio, listarAdmin, detalleAdmin });
}
