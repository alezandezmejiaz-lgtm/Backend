// TSK-088 (4.2.2, incremento 3), capa services. E8 POST /api/admin/pedidos/:id/confirmacion: confirma un pedido pendiente y descuenta el stock UNA sola vez.
// Contrato 4.1.3 Rev. 4 §1.8, §2.5, §3.3, §3.4, §4.3 y §4.7. Una única transacción: pedido FOR UPDATE → idempotencia → pago → guardas → inventarios FOR UPDATE por id ascendente
// → UPDATE condicionado por producto → UPDATE condicionado del pedido → movimientos, historial, auditoría y notificación del titular → COMMIT → push post-COMMIT.
// NO crea ventas ni venta_detalles (se crean al entregar, E11) y NO confirma el pago: el efectivo se cobra en la entrega.
// Sin verificador de edad inyectado la confirmación queda bloqueada con 422 edad_no_verificada (RF-264, DP-17). Nunca registra el cuerpo ni datos personales.

// Error esperado con estado HTTP, código fijo, detalle y espera sugerida, ya definido por el registro de pedidos.
import { ErrorPedido } from './pedidoService.js';
// Error del repositorio de pedidos, para distinguir interbloqueos y esperas de bloqueo.
import { ErrorPedidoRepository } from '../repositories/pedidoRepository.js';
// Validación estructural del identificador y del cuerpo.
import { validarConfirmacion } from '../validators/pedidoConfirmacionValidator.js';
// Validación del identificador BIGINT en texto.
import { esIdentificadorValido } from '../utils/identificador.js';
// Interpretación estricta de configuracion_negocio y evaluación del horario oficial.
import { estaAbierto, interpretarConfiguracionNegocio } from '../utils/horarioNegocio.js';

// Máximo de intentos totales ante interbloqueo o espera de bloqueo: 3 PROVISIONAL (DP-02 sigue pendiente de ratificar).
const INTENTOS_PROVISIONALES = 3;
// Forma del nombre del método con el que se verificó la edad; no se persiste en E8 pero se sanea por coherencia con E1.
const FORMATO_METODO_EDAD = /^[A-Za-z0-9_-]{1,40}$/;

// Espera real entre reintentos; las pruebas la sustituyen por una función inmediata.
const esperarReal = (milisegundos) => new Promise((resolver) => { setTimeout(resolver, milisegundos); });

// Crea el error controlado de indisponibilidad, sin detalles internos.
const indisponible = () => new ErrorPedido(503, 'no_disponible');

// Convierte segundos UTC en texto ISO-8601.
const aIso = (segundos) => new Date(segundos * 1000).toISOString();

// Compara dos identificadores BIGINT en texto de forma numérica exacta, para ordenar sin perder precisión.
const compararIds = (a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);

// Clasifica errores crudos de la base que lleguen sin pasar por el repositorio (por ejemplo, al cerrar la transacción).
function clasificarCruda(error) {
  // Extrae el número de error de MySQL sin asumir la forma del error.
  const errno = error?.original?.errno ?? error?.parent?.errno ?? error?.errno;
  // Interbloqueo.
  if (errno === 1213) return 'interbloqueo';
  // Espera de bloqueo agotada.
  if (errno === 1205) return 'espera_bloqueo';
  // Otro fallo no es reintentable.
  return null;
}

// Crea el servicio; el repositorio y las dependencias se inyectan sin valores por defecto salvo los reintentos provisionales.
export function crearConfirmacionPedidoService({ repositorio, enTransaccion, ahoraSegundos, verificarEdad, notificarPush, maximoIntentos = INTENTOS_PROVISIONALES, esperar = esperarReal, aleatorio = Math.random } = {}) { // El objeto vacío lleva al error de composición.
  // Operaciones del repositorio que el servicio necesita.
  const operaciones = ['bloquearPedido', 'leerPagoPedido', 'leerDetallesPedido', 'leerConfiguracionNegocio', 'leerProductoActivo', 'bloquearInventario', 'descontarStock', 'actualizarEstadoPedido', 'crearMovimientos', 'crearHistorial', 'crearAuditoria', 'crearNotificaciones'];
  // Exige el repositorio completo, la transacción, el reloj y funciones válidas: su ausencia es un error de composición.
  if (!operaciones.every((nombre) => typeof repositorio?.[nombre] === 'function') || typeof enTransaccion !== 'function' || typeof ahoraSegundos !== 'function' || typeof esperar !== 'function' || typeof aleatorio !== 'function' || !Number.isSafeInteger(maximoIntentos) || maximoIntentos < 1 || maximoIntentos > 10) throw new TypeError('Dependencias de confirmación incompletas.');
  // El verificador de edad y el push son opcionales; si existen deben ser funciones.
  if ((verificarEdad !== undefined && typeof verificarEdad !== 'function') || (notificarPush !== undefined && typeof notificarPush !== 'function')) throw new TypeError('Dependencias de confirmación incompletas.');

  // Lee el reloj inyectado y exige segundos enteros.
  function leerReloj() {
    // Protege el reloj inyectado.
    try {
      // Toma el instante en segundos UTC.
      const ahora = ahoraSegundos();
      // Un reloj defectuoso impide confirmar con seguridad.
      if (!Number.isSafeInteger(ahora) || ahora < 0) throw indisponible();
      // Entrega el instante válido.
      return ahora;
    } catch { // No conserva el error del reloj.
      // Falla cerrado.
      throw indisponible();
    }
  }

  // Da forma al pedido de respuesta a partir de las filas leídas dentro de la transacción.
  function aRespuesta(pedido, estado, detalles, pago) {
    // Entrega los datos del contrato con importes de dos decimales y fecha ISO.
    return {
      // Identificador del pedido.
      id_pedido: pedido.id_pedido,
      // Código derivado de la cotización.
      codigo: pedido.codigo,
      // Estado resultante de la operación.
      estado,
      // Modalidad.
      modalidad_entrega: pedido.modalidad_entrega,
      // Subtotal.
      subtotal: pedido.subtotal,
      // Costo de entrega.
      costo_entrega: pedido.costo_entrega,
      // Total.
      total: pedido.total,
      // Observaciones o null.
      observaciones: pedido.observaciones,
      // Fecha del registro en ISO-8601 UTC.
      fecha_pedido: (pedido.fecha_pedido instanceof Date ? pedido.fecha_pedido : new Date(pedido.fecha_pedido)).toISOString(),
      // Líneas con el precio cotizado y congelado.
      detalles: detalles.map(({ id_producto, cantidad, precio_unitario, subtotal }) => ({ id_producto, cantidad, precio_unitario, subtotal })),
      // Pago asociado, que esta operación no modifica.
      pago: { metodo: pago.metodo, estado: pago.estado, monto: pago.monto }
    };
  }

  // Agrupa las líneas por producto (suma de cantidades) y las ordena por identificador ascendente: orden único de bloqueo.
  function agruparPorProducto(detalles) {
    // Acumula la cantidad total de cada producto.
    const totales = new Map();
    // Recorre las líneas del pedido.
    for (const linea of detalles) {
      // Una cantidad inválida es una fila inconsistente.
      if (!Number.isSafeInteger(linea.cantidad) || linea.cantidad < 1) throw indisponible();
      // Suma sobre lo ya acumulado del mismo producto.
      totales.set(linea.id_producto, (totales.get(linea.id_producto) ?? 0) + linea.cantidad);
    }
    // Entrega pares [id_producto, cantidad] con identificador ascendente numérico exacto.
    return [...totales.entries()].sort(([a], [b]) => compararIds(a, b));
  }

  // Comprueba que el pago permita confirmar: efectivo pendiente o banca móvil ya confirmada (jamás en verificación).
  function pagoCompatible(pago) {
    // Efectivo pendiente: se cobra en la entrega.
    if (pago.metodo === 'efectivo' && pago.estado === 'pendiente') return true;
    // Banca móvil solo con el pago confirmado (DP-03).
    return pago.metodo === 'banca_movil' && pago.estado === 'confirmado';
  }

  // Pregunta al puerto inyectado por la mayoría de edad del titular; sin puerto o sin «verificada» se bloquea.
  async function comprobarEdad(idTitular) {
    // Sin verificador la confirmación real queda bloqueada (RF-264, DP-17 pendiente).
    if (verificarEdad === undefined) throw new ErrorPedido(422, 'edad_no_verificada');
    // Declara la respuesta del verificador.
    let edad;
    // Protege la llamada al verificador inyectado.
    try {
      // Pregunta por la mayoría de edad del titular en el momento de la confirmación (valor del puerto propuesto, no aprobado).
      edad = await verificarEdad({ idUsuario: idTitular, momento: 'confirmacion' });
    } catch { // No conserva el error del verificador.
      // Un verificador que falla equivale a edad no comprobada.
      edad = null;
    }
    // Solo el resultado «verificada» permite continuar; «no_verificada», «no_disponible» y cualquier otro valor bloquean.
    if (edad === null || typeof edad !== 'object' || edad.resultado !== 'verificada' || (edad.metodo !== undefined && !FORMATO_METODO_EDAD.test(String(edad.metodo)))) throw new ErrorPedido(422, 'edad_no_verificada');
  }

  // Ejecuta toda la confirmación dentro de la transacción recibida; cualquier fallo revierte el conjunto.
  // «tiempo» guarda T0 fuera de la transacción para que los reintentos 1213/1205 lo reutilicen.
  async function confirmarEnTransaccion(t, tiempo, idPedido, idAdministrador) {
    // Bloquea el pedido con FOR UPDATE: serializa a los administradores que confirman el mismo pedido.
    const pedido = await repositorio.bloquearPedido(idPedido, t);
    // Un pedido inexistente se responde como no encontrado.
    if (pedido === null) throw new ErrorPedido(404, 'no_encontrado');
    // Si ya está confirmado se responde idempotente sin escribir nada.
    if (pedido.estado === 'confirmado') {
      // Lee las líneas para la respuesta.
      const lineas = await repositorio.leerDetallesPedido(idPedido, t);
      // Lee el pago para la respuesta, sin bloquearlo.
      const pagoActual = await repositorio.leerPagoPedido(idPedido, t, false);
      // Un pedido sin pago o sin líneas es una lectura inconsistente.
      if (pagoActual === null || lineas.length === 0) throw indisponible();
      // Entrega el pedido tal como está, sin segundo descuento, movimiento, historial, auditoría ni notificación.
      return { idempotente: true, pedido: aRespuesta(pedido, pedido.estado, lineas, pagoActual) };
    }
    // Cualquier otro estado distinto de pendiente no es confirmable.
    if (pedido.estado !== 'pendiente') throw new ErrorPedido(409, 'transicion_no_permitida');
    // T0 se fija UNA sola vez, tras adquirir el bloqueo del pedido en el primer intento; las esperas de bloqueo ya quedaron atrás y los reintentos lo reutilizan.
    if (tiempo.T0 === null) tiempo.T0 = leerReloj();
    // Instante de evaluación de esta solicitud.
    const T0 = tiempo.T0;
    // Bloquea el pago con FOR UPDATE para que nadie lo cambie mientras se decide.
    const pago = await repositorio.leerPagoPedido(idPedido, t, true);
    // Un pedido sin pago es una lectura inconsistente.
    if (pago === null) throw indisponible();
    // Lee las líneas del pedido.
    const detalles = await repositorio.leerDetallesPedido(idPedido, t);
    // Un pedido sin líneas es una lectura inconsistente.
    if (detalles.length === 0) throw indisponible();
    // Agrupa por producto y fija el orden ascendente de bloqueo.
    const productos = agruparPorProducto(detalles);
    // Lee la configuración del negocio dentro de la misma transacción (misma conexión que los bloqueos) con cierre por defecto.
    const negocio = interpretarConfiguracionNegocio(await repositorio.leerConfiguracionNegocio(t));
    // Sin configuración válida la confirmación se rechaza.
    if (negocio === null) throw new ErrorPedido(409, 'horario_no_configurado');
    // El horario debe permitir la confirmación en el instante T0.
    if (!estaAbierto(negocio.horario, T0)) throw new ErrorPedido(409, 'fuera_de_horario');
    // Comprueba que cada producto siga activo en una categoría activa.
    for (const [idProducto] of productos) {
      // Un producto inactivo no se puede confirmar.
      if (!(await repositorio.leerProductoActivo(idProducto, t))) throw new ErrorPedido(409, 'producto_no_disponible');
    }
    // El pago debe ser compatible con la confirmación.
    if (!pagoCompatible(pago)) throw new ErrorPedido(409, 'pago_no_compatible');
    // La edad del titular debe estar comprobada en el puerto.
    await comprobarEdad(pedido.id_usuario);
    // Bloquea los inventarios en orden ascendente y comprueba el stock antes de escribir nada.
    for (const [idProducto, cantidad] of productos) {
      // Lee y bloquea el inventario del producto.
      const stock = await repositorio.bloquearInventario(idProducto, t);
      // Sin fila de inventario el producto no está disponible.
      if (stock === null) throw new ErrorPedido(409, 'producto_no_disponible');
      // Con menos existencias que las pedidas se rechaza sin descontar nada.
      if (stock < cantidad) throw new ErrorPedido(409, 'stock_insuficiente');
    }
    // Fecha de la operación, igual a T0.
    const fecha = new Date(T0 * 1000);
    // Descuenta cada producto con UPDATE condicionado y exige una sola fila afectada.
    for (const [idProducto, cantidad] of productos) {
      // Si la fila afectada no es exactamente una, el stock cambió y se revierte todo.
      if ((await repositorio.descontarStock(idProducto, cantidad, fecha, t)) !== 1) throw new ErrorPedido(409, 'stock_insuficiente');
    }
    // Cambia el estado solo si sigue pendiente; otra cantidad de filas indica que otro actor lo cambió.
    if ((await repositorio.actualizarEstadoPedido(idPedido, 'pendiente', 'confirmado', fecha, t)) !== 1) throw new ErrorPedido(409, 'estado_cambiado');
    // Registra un movimiento de venta negativo por producto, referido al pedido y al administrador.
    await repositorio.crearMovimientos(productos.map(([idProducto, cantidad]) => ({ id_producto: idProducto, id_usuario: idAdministrador, tipo: 'venta', cantidad_cambio: -cantidad, motivo: 'confirmacion_pedido', referencia_tipo: 'pedido', referencia_id: idPedido, fecha, created_at: fecha, updated_at: fecha })), t);
    // Registra el cambio de estado pendiente → confirmado con el administrador como actor.
    await repositorio.crearHistorial({ id_pedido: idPedido, id_usuario: idAdministrador, estado_anterior: 'pendiente', estado_nuevo: 'confirmado', motivo: null, fecha_cambio: fecha, created_at: fecha, updated_at: fecha }, t);
    // Audita la confirmación solo con estados, identificadores y cantidades, sin datos personales.
    await repositorio.crearAuditoria({ id_usuario: idAdministrador, accion: 'confirmar_pedido', entidad: 'pedidos', id_registro: idPedido, fecha, detalle: { estado_anterior: 'pendiente', estado_nuevo: 'confirmado', productos: productos.map(([idProducto, cantidad]) => ({ id_producto: idProducto, cantidad })) }, created_at: fecha, updated_at: fecha }, t);
    // Persiste la notificación del titular, solo con el tipo de evento y el código del pedido (RNF-082).
    await repositorio.crearNotificaciones([{ id_usuario: pedido.id_usuario, titulo: 'Pedido confirmado', mensaje: `Pedido confirmado ${pedido.codigo}`, tipo: 'pedido_confirmado', leida: false, fecha, created_at: fecha, updated_at: fecha }], t);
    // Entrega lo necesario para responder y avisar después del COMMIT.
    return { idempotente: false, pedido: aRespuesta(pedido, 'confirmado', detalles, pago), titular: pedido.id_usuario };
  }

  // Abre la transacción y reintenta de forma acotada ante 1213 y 1205 reutilizando T0.
  async function ejecutar(idPedido, idAdministrador) {
    // T0 aún no existe: lo fija «confirmarEnTransaccion» tras el primer bloqueo y lo reutilizan los reintentos.
    const tiempo = { T0: null };
    // Reintenta hasta el máximo de intentos totales.
    for (let intento = 1; ; intento += 1) {
      // Protege el intento completo.
      try {
        // Ejecuta toda la confirmación en una sola transacción y la cierra con COMMIT si no hay errores.
        return await enTransaccion((t) => confirmarEnTransaccion(t, tiempo, idPedido, idAdministrador));
      } catch (error) {
        // Los errores de negocio se propagan sin reintento.
        if (error instanceof ErrorPedido) throw error;
        // Clasifica el fallo: los del repositorio traen su código y los crudos se examinan por número de error.
        const codigo = error instanceof ErrorPedidoRepository ? error.codigo : clasificarCruda(error);
        // Un fallo que no es interbloqueo ni espera agotada revierte todo y responde 503 sin detalles.
        if (codigo !== 'interbloqueo' && codigo !== 'espera_bloqueo') throw indisponible();
        // Agotados los intentos: 503 con espera sugerida.
        if (intento >= maximoIntentos) throw new ErrorPedido(503, 'conflicto_concurrencia', { retryAfter: 1 });
        // Espera 50 ms por intento más una variación de 0 a 50 ms (propuesta del contrato) y repite la transacción completa.
        await esperar(50 * intento + Math.floor(aleatorio() * 51));
      }
    }
  }

  // Avisa por push después del COMMIT sin esperar y sin que un fallo afecte al resultado.
  function avisarPush(codigo, titular) {
    // Sin puerto inyectado no hay push; la bandeja interna ya quedó persistida.
    if (notificarPush === undefined) return;
    // Invoca el puerto de forma independiente; el contenido se limita al tipo de evento y el código.
    Promise.resolve().then(() => notificarPush({ tipo: 'pedido_confirmado', codigo, destinatarios: [titular] })).catch(() => {});
  }

  // Confirma el pedido indicado en la ruta; idAdministrador sale siempre de la sesión y nunca del cuerpo.
  async function confirmar(idPedidoEntrada, cuerpo, idAdministrador) {
    // El actor lo entrega la sesión; un valor inválido es un fallo de integración.
    if (!esIdentificadorValido(idAdministrador)) throw new ErrorPedido(401, 'sesion_no_valida');
    // Valida la estructura: identificador de la ruta y cuerpo vacío.
    const datos = validarConfirmacion(idPedidoEntrada, cuerpo);
    // Estructura inválida: 400 sin eco de valores.
    if (datos === null) throw new ErrorPedido(400, 'entrada_invalida');
    // Ejecuta la transacción con reintentos acotados.
    const resultado = await ejecutar(datos.idPedido, idAdministrador);
    // Solo una confirmación nueva avisa por push, y únicamente tras el COMMIT.
    if (!resultado.idempotente) avisarPush(resultado.pedido.codigo, resultado.titular);
    // Responde con el pedido y la marca de idempotencia.
    return { idempotente: resultado.idempotente, pedido: resultado.pedido };
  }

  // Expone solo la operación de confirmar.
  return Object.freeze({ confirmar });
}
