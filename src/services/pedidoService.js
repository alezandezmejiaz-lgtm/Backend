// TSK-087 (4.2.2, incremento 2), capa services. E1 POST /api/pedidos: registra un pedido de retiro y efectivo a partir de una cotización vigente.
// Contrato 4.1.3 Rev. 4 §1.3, §3, §4.2, §4.7, §5 y §6. Decisiones aprobadas: DP-05 = B, DP-34 = A, DP-35 = S1 (precios firmados, sin leer productos.precio), DP-37 = U1 (codigo derivado de id_cotizacion).
// NO reserva ni descuenta stock (el descuento es la confirmación E8) y NO habilita pedidos reales: sin un verificador de edad inyectado (RF-264, DP-17) todo registro se rechaza.
// La configuración del negocio (M13) se lee con CIERRE POR DEFECTO: si falta o es inválida, el registro se rechaza.
// El push es un puerto inyectable que se invoca solo después del COMMIT; su fallo no revierte nada. Nunca registra el token, las claves ni datos personales.

// Error esperado con estado HTTP y código fijo, ya usado por los demás servicios.
import { ErrorAdministracion } from './administracionService.js';
// Error del repositorio de pedidos, para distinguir interbloqueos y clave duplicada.
import { ErrorPedidoRepository } from '../repositories/pedidoRepository.js';
// Validación estructural del cuerpo.
import { validarPedido } from '../validators/pedidoValidator.js';
// Firma y verificación del token de dos partes, y comprobación de vigencia.
import { crearGestorToken, estaVigente } from '../utils/cotizacionToken.js';
// Derivación de pedidos.codigo.
import { derivarCodigoPedido } from '../utils/codigoPedido.js';
// Conversión exacta de importes.
import { centimosATexto, textoACentimos } from '../utils/centimos.js';
// Validación del identificador BIGINT en texto.
import { esIdentificadorValido } from '../utils/identificador.js';
// Interpretación estricta de configuracion_negocio y evaluación del horario.
import { estaAbierto, interpretarConfiguracionNegocio } from '../utils/horarioNegocio.js';
import { resolverEntregaDomicilio } from './coberturaService.js';
import { MAXIMO_BYTES_COMPROBANTE, detectarTipoComprobante } from './comprobanteAlmacenService.js';
import { diaEcuadorDe, ivaDeLinea, tarifaACentesimas } from '../utils/iva.js';

// Longitud mínima de la clave con la que se deriva el código del pedido.
const BYTES_MINIMOS_CLAVE = 32;
// Teléfono ecuatoriano aceptado (DP-06 = A) tras quitar espacios y guiones: móvil o fijo, con prefijo 0, 593 o +593.
const FORMATO_TELEFONO = /^(\+593|593|0)[2-9][0-9]{7,8}$/;
// Forma del nombre del método con el que se verificó la edad, para guardarlo en la auditoría sin contenido arbitrario.
const FORMATO_METODO_EDAD = /^[A-Za-z0-9_-]{1,40}$/;
// Máximo de intentos totales ante interbloqueo o espera de bloqueo: 3 PROVISIONAL (DP-02 sigue pendiente de ratificar).
const INTENTOS_PROVISIONALES = 3;

// Espera real entre reintentos; las pruebas la sustituyen por una función inmediata.
const esperarReal = (milisegundos) => new Promise((resolver) => { setTimeout(resolver, milisegundos); });

// Error esperado del registro: lleva estado, código, detalle opcional, marca de rechazo mutable y espera sugerida.
export class ErrorPedido extends ErrorAdministracion {
  // Recibe el estado HTTP, el código fijo y las opciones.
  constructor(estado, codigo, { detalle, mutable = false, retryAfter } = {}) {
    // Usa el constructor de ErrorAdministracion para conservar estado y código.
    super(estado, codigo);
    // Datos útiles para el cliente que el contrato permite devolver (por ejemplo, el total firmado).
    this.detalle = detalle;
    // Indica un rechazo por condición mutable: antes de responderlo se vuelve a buscar el pedido por código.
    this.mutable = mutable;
    // Segundos que el cliente debe esperar antes de reintentar, cuando aplica.
    this.retryAfter = retryAfter;
  }
}

// Crea el error controlado de indisponibilidad, sin detalles internos.
function indisponible() {
  // Estado 503 con el código fijo del contrato.
  return new ErrorPedido(503, 'no_disponible');
}

// Crea un rechazo por condición mutable (sujeto a la re-comprobación por código).
function mutable(estado, codigo, detalle) {
  // Marca el error como mutable.
  return new ErrorPedido(estado, codigo, { detalle, mutable: true });
}

// Convierte segundos UTC en texto ISO-8601.
function aIso(segundos) {
  // Multiplica por mil porque Date trabaja en milisegundos.
  return new Date(segundos * 1000).toISOString();
}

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

// Crea el servicio; la configuración, el repositorio y las dependencias se inyectan sin valores por defecto salvo los reintentos provisionales.
export function crearPedidoService({ configuracion, repositorio, enTransaccion, ahoraSegundos, verificarEdad, notificarPush, maximoIntentos = INTENTOS_PROVISIONALES, esperar = esperarReal, aleatorio = Math.random, cobertura, leerDireccion, bancaMovil, leerTarifaIva } = {}) { // El objeto vacío lleva al error de composición.
  if ((cobertura !== undefined && typeof cobertura?.evaluar !== 'function') || (leerDireccion !== undefined && typeof leerDireccion !== 'function')) throw new TypeError('Dependencias de pedidos incompletas.');
  if (bancaMovil !== undefined && !['disponible', 'guardar', 'descartarPreparado'].every((nombre) => typeof bancaMovil?.almacen?.[nombre] === 'function') || (bancaMovil !== undefined && typeof bancaMovil?.datosBancarios?.leer !== 'function')) throw new TypeError('Dependencias de pedidos incompletas.');
  // Operaciones del repositorio que el servicio necesita.
  const operaciones = ['buscarPorCodigo', 'leerTelefonoUsuario', 'leerConfiguracionNegocio', 'listarAdministradoresActivos', 'bloquearProductoActivo', 'crearPedido', 'crearDetalles', 'crearPago', 'crearHistorial', 'crearAuditoria', 'crearNotificaciones'];
  // Exige el repositorio completo, la transacción, el reloj y funciones válidas: su ausencia es un error de composición, no de configuración.
  if (!operaciones.every((nombre) => typeof repositorio?.[nombre] === 'function') || typeof enTransaccion !== 'function' || typeof ahoraSegundos !== 'function' || typeof esperar !== 'function' || typeof aleatorio !== 'function' || !Number.isSafeInteger(maximoIntentos) || maximoIntentos < 1 || maximoIntentos > 10) throw new TypeError('Dependencias de pedidos incompletas.');
  if (leerTarifaIva !== undefined && typeof leerTarifaIva !== 'function') throw new TypeError('Dependencias de pedidos incompletas.');
  if (bancaMovil !== undefined && !['crearPagoBancaMovil', 'crearComprobante', 'listarVerificadoresPagos'].every((nombre) => typeof repositorio?.[nombre] === 'function')) throw new TypeError('Dependencias de pedidos incompletas.');
  // El verificador de edad y el push son opcionales; si existen deben ser funciones.
  if ((verificarEdad !== undefined && typeof verificarEdad !== 'function') || (notificarPush !== undefined && typeof notificarPush !== 'function')) throw new TypeError('Dependencias de pedidos incompletas.');
  // Lee la configuración sin fallar si es parcial: lo que falte se traduce en 503 al solicitar.
  const { clave, kid, clavePedidos, topeSegundos } = configuracion ?? {};
  // Intenta construir el gestor del token; una clave o identificador ausentes o débiles lo dejan en null.
  let gestor = null;
  // Protege la construcción porque lanza TypeError ante configuración incompleta.
  try {
    // Construye el gestor con la clave propia de las cotizaciones.
    gestor = crearGestorToken({ claves: { [kid]: clave }, kidActivo: kid });
  } catch { // No conserva el error, que no debe describir la clave.
    // Sin gestor no se verifican cotizaciones.
    gestor = null;
  }
  // La clave del código debe ser binaria, de 256 bits y distinta de la clave de firma de las cotizaciones.
  const clavePedidosValida = clavePedidos instanceof Uint8Array && clavePedidos.byteLength >= BYTES_MINIMOS_CLAVE && !(clave instanceof Uint8Array && Buffer.from(clave).equals(Buffer.from(clavePedidos)));
  // El tope técnico de duración debe ser un entero positivo.
  const topeValido = Number.isSafeInteger(topeSegundos) && topeSegundos > 0;
  // El servicio puede registrar solo con la configuración completa.
  const configurado = gestor !== null && clavePedidosValida && topeValido;

  async function leerTarifaVigente(fecha, t) {
    if (leerTarifaIva === undefined) return null;
    const tarifa = await leerTarifaIva(diaEcuadorDe(fecha), t);
    if (tarifa === null || tarifa === undefined) return null;
    if (typeof tarifa !== 'object' || tarifaACentesimas(tarifa.tarifa) === null) throw indisponible();
    return tarifa;
  }

  // Lee el reloj inyectado y exige segundos enteros.
  function leerReloj() {
    // Protege el reloj inyectado.
    try {
      // Toma el instante en segundos UTC.
      const ahora = ahoraSegundos();
      // Un reloj defectuoso impide registrar con seguridad.
      if (!Number.isSafeInteger(ahora) || ahora < 0) throw indisponible();
      // Entrega el instante válido.
      return ahora;
    } catch { // No conserva el error del reloj.
      // Falla cerrado.
      throw indisponible();
    }
  }

  // Busca el pedido por código con una lectura nueva; un fallo de lectura nunca equivale a «no existe».
  async function buscar(codigo) {
    // Protege la lectura del repositorio.
    try {
      // Lectura simple sin bloqueo y sin transacción.
      return await repositorio.buscarPorCodigo(codigo);
    } catch { // No conserva el error, que podría contener SQL.
      // Falla cerrado.
      throw indisponible();
    }
  }

  // Normaliza observaciones para compararlas: null y cadena vacía son equivalentes.
  const normalizar = (texto) => (typeof texto === 'string' && texto.trim() !== '' ? texto.trim() : null);

  // Da forma al pedido de respuesta a partir de una fila existente del repositorio.
  function aRespuesta(fila) {
    // Entrega los datos del contrato con importes de dos decimales y fecha ISO.
    return {
      // Identificador del pedido.
      id_pedido: fila.id_pedido,
      // Código derivado de la cotización.
      codigo: fila.codigo,
      // Estado actual del pedido.
      estado: fila.estado,
      // Modalidad.
      modalidad_entrega: fila.modalidad_entrega,
      // Subtotal.
      subtotal: fila.subtotal,
      // Costo de entrega.
      costo_entrega: fila.costo_entrega,
      // Total.
      total: fila.total,
      // Observaciones o null.
      observaciones: fila.observaciones,
      // Fecha del registro en ISO-8601 UTC.
      fecha_pedido: (fila.fecha_pedido instanceof Date ? fila.fecha_pedido : new Date(fila.fecha_pedido)).toISOString(),
      // Líneas con el precio cotizado y congelado.
      detalles: fila.detalles.map(({ id_producto, cantidad, precio_unitario, subtotal }) => ({ id_producto, cantidad, precio_unitario, subtotal })),
      // Pago asociado.
      pago: { metodo: fila.pago.metodo, estado: fila.pago.estado, monto: fila.pago.monto }
    };
  }

  // Resuelve un pedido ya existente con el mismo código: 200 idempotente o 409 genérico (contrato §5.3).
  function resolverExistente(fila, contexto) {
    // Un código de otro titular se trata como conflicto genérico, sin revelar datos.
    if (fila.id_usuario !== contexto.idUsuario) throw new ErrorPedido(409, 'conflicto_idempotencia');
    // Líneas de la cotización presentada, como pares producto-cantidad ordenados.
    const pedidas = contexto.carga.lineas.map((linea) => `${linea.id_producto}:${linea.cantidad}`).sort();
    // Líneas persistidas, con el mismo formato; los precios no se comparan.
    const guardadas = fila.detalles.map((linea) => `${linea.id_producto}:${linea.cantidad}`).sort();
    // Compara modalidad, dirección, método de pago, observaciones normalizadas y líneas.
    const igual = fila.modalidad_entrega === contexto.carga.modalidad_entrega && fila.id_direccion === (contexto.carga.modalidad_entrega === 'domicilio' ? contexto.carga.id_direccion : null) && fila.metodo_pago === contexto.datos.metodo_pago && normalizar(fila.observaciones) === normalizar(contexto.datos.observaciones) && pedidas.length === guardadas.length && pedidas.every((valor, i) => valor === guardadas[i]);
    // Contenido distinto: 409 genérico.
    if (!igual) throw new ErrorPedido(409, 'conflicto_idempotencia');
    // Mismo contenido: 200 con el pedido original en su estado actual, sin crear nada.
    return { idempotente: true, pedido: aRespuesta(fila) };
  }

  // Ejecuta un trabajo y, ante un rechazo mutable, repite la búsqueda por código con una lectura nueva antes de responder el error.
  async function conRecomprobacion(contexto, trabajo) {
    // Protege el trabajo para interceptar los rechazos mutables.
    try {
      // Ejecuta el trabajo.
      return await trabajo();
    } catch (error) {
      // Solo los rechazos mutables disparan la re-comprobación; el resto se propaga.
      if (!(error instanceof ErrorPedido) || error.mutable !== true) throw error;
      // Lectura nueva, fuera de toda transacción abierta.
      const fila = await buscar(contexto.codigo);
      // Si otra solicitud ya creó el pedido, se responde por §5.3 y se descarta el error de validación.
      if (fila !== null) return resolverExistente(fila, contexto);
      // Si no existe, se responde el error original.
      throw error;
    }
  }

  async function bancaHabilitada() {
    if (bancaMovil === undefined) return false;
    try {
      if ((await bancaMovil.almacen.disponible()) !== true) return false;
      await bancaMovil.datosBancarios.leer();
      return true;
    } catch {
      return false;
    }
  }

  function validarComprobante(archivo) {
    if (archivo === undefined || archivo === null) throw new ErrorPedido(422, 'comprobante_requerido');
    const contenido = archivo.buffer;
    if (!Buffer.isBuffer(contenido)) throw new ErrorPedido(400, 'entrada_invalida');
    if (contenido.length > MAXIMO_BYTES_COMPROBANTE) throw new ErrorPedido(413, 'archivo_demasiado_grande');
    if (detectarTipoComprobante(contenido) === null) throw new ErrorPedido(415, 'tipo_archivo_no_permitido');
  }

  async function prepararComprobante(archivo) {
    try {
      return await bancaMovil.almacen.guardar(archivo.buffer);
    } catch {
      throw indisponible();
    }
  }

  async function descartarComprobante(comprobante, error, codigo) {
    if (comprobante === null) return;
    if (error?.incierto === true) {
      let existente;
      try {
        existente = await repositorio.buscarPorCodigo(codigo);
      } catch {
        return;
      }
      if (existente !== null) return;
    }
    await bancaMovil.almacen.descartarPreparado(comprobante.referencia).catch(() => false);
  }

  // Comprueba las condiciones mutables antes de abrir la transacción; devuelve la configuración del negocio y el resultado de edad.
  async function comprobarCondiciones(contexto, ahora) {
    // Extrae los datos de la solicitud.
    const { carga, datos, idUsuario } = contexto;
    // Vigencia de la cotización con el reloj del servidor: caduca en exp, inclusive.
    if (!estaVigente(carga, ahora)) throw mutable(409, 'cotizacion_caducada', { vigente_hasta: aIso(carga.exp), hora_servidor: aIso(ahora) });
    // La banca móvil sigue sin habilitar hasta que se apruebe DP-03.
    if (datos.metodo_pago !== 'efectivo' && bancaMovil === undefined) throw mutable(422, 'metodo_pago_no_habilitado');
    // Declara la fila de configuración.
    let fila;
    // Protege la lectura de configuracion_negocio.
    try {
      // Lee la única fila de configuración.
      fila = await repositorio.leerConfiguracionNegocio();
    } catch { // No conserva el error.
      // Una lectura fallida no se disfraza de «negocio abierto».
      throw indisponible();
    }
    // Interpreta la configuración con cierre por defecto: ausente o inválida es null.
    const negocio = interpretarConfiguracionNegocio(fila);
    // Sin configuración válida el registro se rechaza.
    if (negocio === null) throw mutable(409, 'horario_no_configurado');
    // El retiro debe estar habilitado; si no, la configuración no permite este registro.
    if (carga.modalidad_entrega === 'domicilio' ? negocio.modalidades.domicilio === false : negocio.modalidades.retiro !== true) throw mutable(409, 'horario_no_configurado');
    // El efectivo debe estar habilitado en la configuración.
    if (datos.metodo_pago === 'efectivo' ? negocio.metodos.efectivo !== true : negocio.metodos.banca_movil !== true || !(await bancaHabilitada())) throw mutable(422, 'metodo_pago_no_habilitado');
    if (datos.metodo_pago === 'banca_movil') validarComprobante(contexto.archivo);
    // El horario debe permitir el registro en este instante.
    if (!estaAbierto(negocio.horario, ahora)) throw mutable(409, 'fuera_de_horario');
    if (carga.modalidad_entrega === 'domicilio') {
      const entrega = await resolverEntregaDomicilio({ cobertura, leerDireccion, idDireccion: carga.id_direccion, idUsuario });
      if (entrega.resultado === 'no_disponible') throw indisponible();
      if (entrega.resultado === 'invalido') throw new ErrorPedido(400, 'entrada_invalida');
      if (entrega.resultado === 'sin_ubicacion') throw mutable(422, 'direccion_sin_ubicacion');
      if (entrega.resultado === 'fuera') throw mutable(422, 'fuera_de_cobertura');
      if (entrega.resultado !== 'dentro') throw mutable(409, 'cobertura_no_configurada');
    }
    // Declara el teléfono.
    let telefono;
    // Protege la lectura del teléfono.
    try {
      // Lee usuarios.telefono del titular.
      telefono = await repositorio.leerTelefonoUsuario(idUsuario);
    } catch { // No conserva el error.
      // Falla cerrado.
      throw indisponible();
    }
    // Quita espacios y guiones antes de comprobar el formato; el valor guardado no se reescribe.
    const compacto = typeof telefono === 'string' ? telefono.replace(/[\s-]/g, '') : '';
    // Un teléfono ausente o con otro formato impide el pedido.
    if (!FORMATO_TELEFONO.test(compacto)) throw mutable(422, 'telefono_no_valido');
    // Sin verificador de edad inyectado el pedido real queda bloqueado (RF-264, DP-17 pendiente).
    if (verificarEdad === undefined) throw mutable(422, 'edad_no_verificada');
    // Declara la respuesta del verificador.
    let edad;
    // Protege la llamada al verificador inyectado.
    try {
      // Pregunta por la mayoría de edad del titular en el momento del registro.
      edad = await verificarEdad({ idUsuario, momento: 'registro' });
    } catch { // No conserva el error del verificador.
      // Un verificador que falla equivale a edad no comprobada.
      edad = null;
    }
    // Solo el resultado «verificada» permite continuar; «no_verificada», «no_disponible» y cualquier otro valor bloquean.
    if (edad === null || typeof edad !== 'object' || edad.resultado !== 'verificada') throw mutable(422, 'edad_no_verificada');
    // Entrega la configuración y el método de verificación saneado para la auditoría.
    return { negocio, edad: { resultado: 'verificada', metodo: typeof edad.metodo === 'string' && FORMATO_METODO_EDAD.test(edad.metodo) ? edad.metodo : 'no_indicado' } };
  }

  // Escribe todo el registro dentro de la transacción recibida; cualquier fallo revierte el conjunto.
  // «tiempo» guarda T0 fuera de la transacción para que los reintentos 1213/1205 lo reutilicen (contrato §4.2 paso 4, DP-38).
  async function escribir(t, tiempo, contexto, previas) {
    // Extrae los datos de la solicitud.
    const { carga, datos, idUsuario, codigo } = contexto;
    // Ordena los productos por identificador ascendente (comparación numérica exacta con BigInt) para fijar el orden de bloqueo.
    const ids = carga.lineas.map((linea) => linea.id_producto).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));
    // Recorre los productos en orden ascendente.
    for (const id of ids) {
      // Comprueba con FOR SHARE que el producto exista y esté activo; no se lee el precio.
      if (!(await repositorio.bloquearProductoActivo(id, t))) throw mutable(409, 'producto_no_disponible');
    }
    // T0 se fija UNA sola vez, justo después de adquirir los bloqueos del primer intento; las esperas de bloqueo ya quedaron atrás y los reintentos lo reutilizan.
    if (tiempo.T0 === null) tiempo.T0 = leerReloj();
    // Instante de evaluación de esta solicitud.
    const T0 = tiempo.T0;
    // Re-comprueba la vigencia con T0, el instante fijado una sola vez por solicitud.
    if (!estaVigente(carga, T0)) throw mutable(409, 'cotizacion_caducada', { vigente_hasta: aIso(carga.exp), hora_servidor: aIso(T0) });
    // Re-comprueba el horario con T0.
    if (!estaAbierto(previas.negocio.horario, T0)) throw mutable(409, 'fuera_de_horario');
    if (typeof repositorio.leerStockProducto === 'function') {
      for (const id of ids) {
        const stock = await repositorio.leerStockProducto(id, t);
        if (stock === null) throw mutable(409, 'producto_no_disponible');
        if (stock < carga.lineas.find((linea) => linea.id_producto === id).cantidad) throw mutable(409, 'stock_insuficiente');
      }
    }
    // Fecha del registro, igual a T0.
    const fecha = new Date(T0 * 1000);
    // Inserta el pedido; la clave duplicada de codigo la resuelve el servicio.
    const idPedido = await repositorio.crearPedido({ id_usuario: idUsuario, id_direccion: carga.modalidad_entrega === 'domicilio' ? carga.id_direccion : null, codigo, estado: 'pendiente', modalidad_entrega: carga.modalidad_entrega, subtotal: carga.subtotal, costo_entrega: carga.costo_entrega, total: carga.total, observaciones: datos.observaciones, fecha_pedido: fecha, created_at: fecha, updated_at: fecha }, t);
    // Inserta las líneas con el precio firmado y su subtotal calculado en céntimos.
    const tarifaIva = await leerTarifaVigente(fecha, t);
    await repositorio.crearDetalles(carga.lineas.map((linea) => {
      const subtotalLinea = centimosATexto(BigInt(linea.cantidad) * textoACentimos(linea.precio_unitario));
      return { id_pedido: idPedido, id_producto: linea.id_producto, cantidad: linea.cantidad, precio_unitario: linea.precio_unitario, subtotal: subtotalLinea, ...ivaDeLinea(subtotalLinea, tarifaIva), created_at: fecha, updated_at: fecha };
    }), t);
    // Crea el pago en efectivo pendiente por el total, en la misma transacción.
    if (datos.metodo_pago === 'banca_movil') {
      const idPago = await repositorio.crearPagoBancaMovil({ id_pedido: idPedido, metodo: 'banca_movil', monto: carga.total, estado: 'en_verificacion', referencia: datos.referencia, created_at: fecha, updated_at: fecha }, t);
      await repositorio.crearComprobante({ id_pago: idPago, archivo_url: contexto.comprobante.referencia, tipo_archivo: contexto.comprobante.tipo, fecha_carga: fecha, created_at: fecha, updated_at: fecha }, t);
    } else await repositorio.crearPago({ id_pedido: idPedido, metodo: 'efectivo', monto: carga.total, estado: 'pendiente', created_at: fecha, updated_at: fecha }, t);
    // Registra el alta en el historial: de NULL a pendiente.
    await repositorio.crearHistorial({ id_pedido: idPedido, id_usuario: idUsuario, estado_anterior: null, estado_nuevo: 'pendiente', motivo: null, fecha_cambio: fecha, created_at: fecha, updated_at: fecha }, t);
    // Audita el resultado de la verificación de edad, sin documentos ni imágenes.
    await repositorio.crearAuditoria({ id_usuario: idUsuario, accion: 'verificar_edad', entidad: 'pedidos', id_registro: idPedido, fecha, detalle: { resultado: previas.edad.resultado, momento: 'registro', metodo: previas.edad.metodo }, created_at: fecha, updated_at: fecha }, t);
    // Audita el alta con la identidad y la vigencia de la cotización, sin token ni datos personales.
    await repositorio.crearAuditoria({ id_usuario: idUsuario, accion: 'registrar_pedido', entidad: 'pedidos', id_registro: idPedido, fecha, detalle: { id_cotizacion: carga.id_cotizacion, emitida_en: aIso(carga.iat), vigente_hasta: aIso(carga.exp), modalidad_entrega: carga.modalidad_entrega, metodo_pago: datos.metodo_pago, total: carga.total, ...(datos.metodo_pago === 'banca_movil' ? { comprobante_adjunto: true, tipo_comprobante: contexto.comprobante.tipo } : {}) }, created_at: fecha, updated_at: fecha }, t);
    // Lee los administradores activos para avisarles del pedido nuevo.
    const administradores = await repositorio.listarAdministradoresActivos(t);
    // Persiste una notificación por administrador, solo con el tipo de evento y el código del pedido (RNF-082).
    if (administradores.length > 0) await repositorio.crearNotificaciones(administradores.map((destino) => ({ id_usuario: destino, titulo: 'Pedido nuevo', mensaje: `Pedido nuevo ${codigo}`, tipo: 'pedido_nuevo', leida: false, fecha, created_at: fecha, updated_at: fecha })), t);
    const verificadores = datos.metodo_pago === 'banca_movil' ? await repositorio.listarVerificadoresPagos(t) : [];
    if (verificadores.length > 0) await repositorio.crearNotificaciones(verificadores.map((destino) => ({ id_usuario: destino, titulo: 'Pago por verificar', mensaje: `Pago por verificar del pedido ${codigo}`, tipo: 'pago_por_verificar', leida: false, fecha, created_at: fecha, updated_at: fecha })), t);
    // Entrega lo necesario para responder y avisar después del COMMIT.
    return { idPedido, administradores, verificadores };
  }

  // Abre la transacción y reintenta de forma acotada ante 1213 y 1205 reutilizando T0; devuelve el resultado o el pedido ya existente.
  async function ejecutarTransaccion(contexto, previas) {
    // T0 aún no existe: lo fija «escribir» tras los bloqueos del primer intento y lo reutilizan todos los reintentos.
    const tiempo = { T0: null };
    // Reintenta hasta el máximo de intentos totales.
    for (let intento = 1; ; intento += 1) {
      // Protege el intento completo.
      try {
        // Ejecuta todo el registro en una sola transacción y la cierra con COMMIT si no hay errores.
        const resultado = await enTransaccion((t) => escribir(t, tiempo, contexto, previas));
        // Entrega el resultado con el instante usado.
        return { T0: tiempo.T0, ...resultado };
      } catch (error) {
        // Los errores de negocio se propagan sin reintento.
        if (error instanceof ErrorPedido) throw error;
        // Clasifica el fallo: los del repositorio traen su código y los crudos se examinan por número de error.
        const codigo = error instanceof ErrorPedidoRepository ? error.codigo : clasificarCruda(error);
        // Interbloqueo o espera agotada: se reintenta la transacción completa si quedan intentos.
        if (codigo === 'interbloqueo' || codigo === 'espera_bloqueo') {
          // Con intentos disponibles espera con retroceso y variación aleatoria y repite.
          if (intento < maximoIntentos) {
            // Espera 50 ms por intento más una variación de 0 a 50 ms (propuesta del contrato).
            await esperar(50 * intento + Math.floor(aleatorio() * 51));
            // Repite desde el principio de la transacción.
            continue;
          }
          // Agotados los intentos: 503 con espera sugerida y sujeto a la re-comprobación por código.
          throw new ErrorPedido(503, 'conflicto_concurrencia', { mutable: true, retryAfter: 1 });
        }
        // Clave duplicada de codigo: otra solicitud creó el mismo pedido; se resuelve con una lectura nueva.
        if (codigo === 'codigo_duplicado') {
          // Busca el pedido que ganó la carrera.
          const fila = await buscar(contexto.codigo);
          // Si no aparece, no se puede responder con seguridad.
          if (fila === null) {
            const incierto = indisponible();
            incierto.incierto = true;
            throw incierto;
          }
          // Entrega el pedido existente para responder por §5.3.
          return { duplicado: fila };
        }
        // Cualquier otro fallo de escritura revierte todo y responde 503 sin detalles.
        const incierto = indisponible();
        incierto.incierto = true;
        throw incierto;
      }
    }
  }

  // Avisa por push después del COMMIT sin esperar y sin que un fallo afecte al resultado.
  function avisarPush(codigo, administradores) {
    // Sin puerto inyectado no hay push; la bandeja interna ya quedó persistida.
    if (notificarPush === undefined) return;
    // Invoca el puerto de forma independiente; el contenido se limita al tipo de evento y el código.
    Promise.resolve().then(() => notificarPush({ tipo: 'pedido_nuevo', codigo, destinatarios: administradores })).catch(() => {});
  }

  function avisarPagoPorVerificar(codigo, verificadores) {
    if (notificarPush === undefined || verificadores.length === 0) return;
    Promise.resolve().then(() => notificarPush({ tipo: 'pago_por_verificar', codigo, destinatarios: verificadores })).catch(() => {});
  }

  // Registra el pedido del titular autenticado; entrada es el cuerpo sin validar e idUsuario sale siempre del JWT.
  async function registrar(entrada, idUsuario, adjunto = {}) {
    const multipart = adjunto?.multipart === true;
    const archivo = adjunto?.archivo;
    // Sin clave, tope o clave de código válidos no se registra ningún pedido (503, sin valores por defecto).
    if (!configurado) throw indisponible();
    // El titular lo entrega la sesión; un valor inválido es un fallo de integración.
    if (!esIdentificadorValido(idUsuario)) throw new ErrorPedido(401, 'sesion_no_valida');
    // Valida la estructura con lista cerrada de campos.
    const datos = validarPedido(entrada, { multipart });
    // Cuerpo inválido: 400 sin eco de valores.
    if (datos === null) throw new ErrorPedido(400, 'entrada_invalida');
    if (datos.metodo_pago === 'efectivo' && archivo !== undefined && archivo !== null) throw new ErrorPedido(400, 'entrada_invalida');
    // Toma el instante del servidor para verificar el token.
    const ahora = leerReloj();
    // Verifica firma, versión, titular, coherencia, emisión y tope de duración; la caducidad NO se comprueba todavía.
    const verificada = gestor.verificar(datos.cotizacion, { idUsuario, ahoraSegundos: ahora, topeSegundos });
    // Token ausente, ajeno, manipulado o incoherente: mismo código para todos los motivos.
    if (!verificada.valido) throw new ErrorPedido(422, 'cotizacion_invalida');
    // Conserva la carga verificada.
    const carga = verificada.carga;
    // El total aceptado por el cliente debe ser el total firmado, no el precio vivo.
    if (textoACentimos(datos.total_cotizado) !== textoACentimos(carga.total)) throw new ErrorPedido(409, 'precio_cambiado', { detalle: { total_cotizado: carga.total } });
    // El polígono de cobertura de Junín no está definido: toda cotización de domicilio se rechaza igual que el contrato.
    if (carga.modalidad_entrega === 'domicilio') {
      if (cobertura?.configurada !== true || leerDireccion === undefined) throw new ErrorPedido(409, 'cobertura_no_configurada');
      if (datos.id_direccion !== carga.id_direccion) throw new ErrorPedido(422, 'cotizacion_invalida');
    // Con una cotización de retiro no se admite id_direccion.
    } else if (datos.id_direccion !== undefined) throw new ErrorPedido(400, 'entrada_invalida');
    // Deriva el código del pedido desde el titular y la cotización.
    const codigo = derivarCodigoPedido({ clave: clavePedidos, idUsuario, idCotizacion: carga.id_cotizacion });
    // Agrupa lo que comparten los pasos siguientes.
    const contexto = { datos, carga, idUsuario, codigo, archivo, comprobante: null };
    // Resolución temprana: si el pedido ya existe se responde sin revalidar nada mutable, aunque la cotización haya caducado.
    const existente = await buscar(codigo);
    // Responde por §5.3.
    if (existente !== null) return resolverExistente(existente, contexto);
    // Condiciones mutables y transacción, con re-comprobación por código ante cualquier rechazo mutable.
    return conRecomprobacion(contexto, async () => {
      // Comprueba vigencia, métodos, horario, teléfono y edad con lecturas sin bloqueo.
      const previas = await comprobarCondiciones(contexto, ahora);
      if (datos.metodo_pago === 'banca_movil') contexto.comprobante = await prepararComprobante(archivo);
      // Ejecuta la transacción con reintentos acotados.
      let resultado;
      try {
        resultado = await ejecutarTransaccion(contexto, previas);
      } catch (error) {
        await descartarComprobante(contexto.comprobante, error, codigo);
        throw error;
      }
      // Si otra solicitud ganó la carrera por la clave única, responde por §5.3.
      if (resultado.duplicado !== undefined) {
        await descartarComprobante(contexto.comprobante, undefined, codigo);
        return resolverExistente(resultado.duplicado, contexto);
      }
      // Avisa por push solo después del COMMIT, sin esperar su resultado.
      avisarPush(codigo, resultado.administradores);
      avisarPagoPorVerificar(codigo, resultado.verificadores);
      // Responde con el pedido nuevo, construido con los datos firmados y T0.
      return {
        // Indica que el pedido es nuevo (201).
        idempotente: false,
        // Pedido de respuesta con precios firmados y pago pendiente.
        pedido: {
          // Identificador generado.
          id_pedido: resultado.idPedido,
          // Código derivado.
          codigo,
          // Estado inicial.
          estado: 'pendiente',
          // Modalidad.
          modalidad_entrega: carga.modalidad_entrega,
          // Importes firmados.
          subtotal: carga.subtotal,
          // Costo de entrega firmado.
          costo_entrega: carga.costo_entrega,
          // Total firmado.
          total: carga.total,
          // Observaciones o null.
          observaciones: datos.observaciones,
          // Fecha del registro, igual a T0.
          fecha_pedido: aIso(resultado.T0),
          // Líneas con precio firmado y subtotal en céntimos.
          detalles: carga.lineas.map((linea) => ({ id_producto: linea.id_producto, cantidad: linea.cantidad, precio_unitario: linea.precio_unitario, subtotal: centimosATexto(BigInt(linea.cantidad) * textoACentimos(linea.precio_unitario)) })),
          // Pago en efectivo pendiente por el total.
          pago: datos.metodo_pago === 'banca_movil' ? { metodo: 'banca_movil', estado: 'en_verificacion', monto: carga.total } : { metodo: 'efectivo', estado: 'pendiente', monto: carga.total }
        }
      };
    });
  }

  // Expone solo la operación de registrar.
  return Object.freeze({ registrar });
}
