// TSK-086 (4.2.2, incremento 1), capa services. E17 POST /api/cotizaciones: cotiza y fija precios por tiempo limitado (contrato 4.1.3 Rev. 4 §1.15).
// DP-05 = B (cotización con caducidad), DP-34 = A (token HMAC de dos partes sin persistencia), DP-35 = S1 (se respeta el precio cotizado),
// DP-37 = U1 (codigo derivado de id_cotizacion) y DP-41 = R1 (herencia de identidad y consulta previa del pedido de la compra anterior).
// Solo lee: no escribe en la base, no reserva stock, no crea pedidos ni notificaciones y NO habilita pedidos reales (la verificación real de edad, DP-17, sigue pendiente).
// Nunca registra el token ni las claves.

// Primitiva de números aleatorios para el identificador de cotización.
import { randomBytes } from 'node:crypto';
// Error esperado con estado HTTP y código fijo, ya usado por los demás servicios.
import { ErrorAdministracion } from './administracionService.js';
// Validación estructural del cuerpo.
import { validarCotizacion } from '../validators/cotizacionValidator.js';
// Firma y verificación del token de dos partes.
import { crearGestorToken } from '../utils/cotizacionToken.js';
// Derivación de pedidos.codigo.
import { derivarCodigoPedido, FORMATO_ID_COTIZACION } from '../utils/codigoPedido.js';
// Conversión exacta de importes.
import { MAXIMO_CENTIMOS, centimosATexto, textoACentimos } from '../utils/centimos.js';
// Validación del identificador BIGINT en texto.
import { esIdentificadorValido } from '../utils/identificador.js';
import { resolverEntregaDomicilio } from './coberturaService.js';
import { costoEntregaCentimos, leerCostoDomicilio } from '../utils/entrega.js';

// Estados del pedido que acepta el esquema aprobado (ENUM de pedidos.estado).
const ESTADOS_PEDIDO = new Set(['pendiente', 'confirmado', 'en_preparacion', 'preparado', 'entregado', 'cancelado']);
// Longitud mínima de la clave con la que se deriva el código del pedido.
const BYTES_MINIMOS_CLAVE = 32;

// Genera un identificador de cotización aleatorio de 128 bits en base64url (22 caracteres).
function generarIdAleatorio() {
  // Usa el generador criptográfico de Node.
  return randomBytes(16).toString('base64url');
}

// Lanza el error controlado de indisponibilidad, sin detalles internos.
function indisponible() {
  // Estado 503 con el código fijo del contrato.
  return new ErrorAdministracion(503, 'no_disponible');
}

// Convierte segundos UTC en texto ISO-8601.
function aIso(segundos) {
  // Multiplica por mil porque Date trabaja en milisegundos.
  return new Date(segundos * 1000).toISOString();
}

// Crea el servicio; la clave y la duración se inyectan y no tienen valor por defecto: si faltan, toda cotización responde 503.
export function crearCotizacionService({ configuracion, leerProductosPorIds, leerExistenciasPorIds, buscarPedidoPorCodigo, ahoraSegundos, generarIdCotizacion = generarIdAleatorio, cobertura, leerDireccion, costoEntregaDomicilio } = {}) { // El objeto vacío lleva al error de composición.
  const costoDomicilio = leerCostoDomicilio(costoEntregaDomicilio);
  if ((cobertura !== undefined && typeof cobertura?.evaluar !== 'function') || (leerDireccion !== undefined && typeof leerDireccion !== 'function')) throw new TypeError('Dependencias de cotización incompletas.');
  // Las dos funciones de lectura de datos y de reloj son imprescindibles: su ausencia es un error de composición, no de configuración.
  if (typeof leerProductosPorIds !== 'function' || typeof ahoraSegundos !== 'function' || typeof generarIdCotizacion !== 'function') throw new TypeError('Dependencias de cotización incompletas.');
  // La búsqueda del pedido de la cotización anterior es opcional hasta el incremento 2 (el repositorio de pedidos aún no existe).
  if (buscarPedidoPorCodigo !== undefined && typeof buscarPedidoPorCodigo !== 'function') throw new TypeError('Dependencias de cotización incompletas.');
  // La lectura de existencias reales (solo lectura, sin reserva) es opcional: sin ella los avisos se limitan a la marca de disponibilidad del catálogo.
  if (leerExistenciasPorIds !== undefined && typeof leerExistenciasPorIds !== 'function') throw new TypeError('Dependencias de cotización incompletas.');
  // Lee la configuración sin fallar si es parcial: lo que falte se traduce en 503 al solicitar.
  const { clave, kid, clavePedidos, duracionSegundos, topeSegundos } = configuracion ?? {};
  // Intenta construir el gestor del token; una clave o identificador ausentes o débiles lo dejan en null.
  let gestor = null;
  // Protege la construcción porque lanza TypeError ante configuración incompleta.
  try {
    // Construye el gestor con la clave propia de las cotizaciones.
    gestor = crearGestorToken({ claves: { [kid]: clave }, kidActivo: kid });
  } catch { // No conserva el error, que no debe describir la clave.
    // Sin gestor no se emiten cotizaciones.
    gestor = null;
  }
  // La duración y el tope deben ser enteros positivos y la duración no puede superar el tope técnico.
  const duracionValida = Number.isSafeInteger(duracionSegundos) && duracionSegundos > 0 && Number.isSafeInteger(topeSegundos) && topeSegundos >= duracionSegundos;
  // El servicio puede cotizar solo con clave y duración válidas.
  const configurado = gestor !== null && duracionValida;
  // La clave del código de pedido debe ser binaria, de 256 bits y distinta de la clave de firma de las cotizaciones.
  const clavePedidosValida = clavePedidos instanceof Uint8Array && clavePedidos.byteLength >= BYTES_MINIMOS_CLAVE && !(clave instanceof Uint8Array && Buffer.from(clave).equals(Buffer.from(clavePedidos)));

  // Lee el reloj inyectado y exige segundos enteros.
  function leerReloj() {
    // Protege el reloj inyectado.
    try {
      // Toma el instante en segundos UTC.
      const ahora = ahoraSegundos();
      // Un reloj defectuoso impide cotizar con seguridad.
      if (!Number.isSafeInteger(ahora) || ahora < 0) throw indisponible();
      // Entrega el instante válido.
      return ahora;
    } catch { // No conserva el error del reloj.
      // Falla cerrado.
      throw indisponible();
    }
  }

  // Busca el pedido de la compra de la cotización anterior (DP-41); devuelve el resumen del pedido o null si no existe.
  async function buscarPedidoExistente(anterior, idUsuario) {
    // Sin la dependencia o sin clave válida no se puede saber si ya existe un pedido: se falla cerrado para no duplicar compras.
    if (buscarPedidoPorCodigo === undefined || !clavePedidosValida) throw indisponible();
    // Deriva el código que correspondería al pedido de esa compra.
    const codigo = derivarCodigoPedido({ clave: clavePedidos, idUsuario, idCotizacion: anterior.id_cotizacion });
    // Declara la fila encontrada.
    let fila;
    // Protege la lectura inyectada.
    try {
      // Lectura simple sin bloqueo por el índice único de codigo.
      fila = await buscarPedidoPorCodigo(codigo);
    } catch { // No conserva el error, que podría contener SQL.
      // Una lectura fallida no equivale a «no existe».
      throw indisponible();
    }
    // Sin fila no existe pedido de esa compra.
    if (fila === null || fila === undefined) return null;
    // Una fila de otro titular se trata como inexistente, sin revelar nada.
    if (fila.id_usuario !== idUsuario) return null;
    // Convierte el total a céntimos para validarlo.
    const total = textoACentimos(fila.total);
    // Interpreta la fecha, que puede llegar como Date o como texto.
    const fecha = fila.fecha_pedido instanceof Date ? fila.fecha_pedido : new Date(fila.fecha_pedido);
    // Una fila incoherente no se entrega: se falla cerrado.
    if (!esIdentificadorValido(fila.id_pedido) || fila.codigo !== codigo || !ESTADOS_PEDIDO.has(fila.estado) || total === null || Number.isNaN(fecha.getTime())) throw indisponible();
    // Devuelve solo los cinco datos del contrato.
    return { id_pedido: fila.id_pedido, codigo, estado: fila.estado, total: centimosATexto(total), fecha_pedido: fecha.toISOString() };
  }

  // Indica si la solicitud nueva es la misma compra que la anterior: mismas líneas, modalidad y dirección (precios aparte).
  function esMismaCompra(anterior, datos) {
    // La modalidad debe coincidir.
    if (anterior.modalidad_entrega !== datos.modalidad_entrega) return false;
    // La dirección debe coincidir (ambas ausentes en retiro).
    if (anterior.id_direccion !== datos.id_direccion) return false;
    // Debe haber el mismo número de líneas.
    if (anterior.lineas.length !== datos.detalles.length) return false;
    // Cada línea nueva debe existir en la anterior con la misma cantidad.
    return datos.detalles.every((linea) => anterior.lineas.some((previa) => previa.id_producto === linea.id_producto && previa.cantidad === linea.cantidad));
  }

  // Cotiza para el titular autenticado; entrada es el cuerpo sin validar e idUsuario sale siempre del JWT.
  async function cotizar(entrada, idUsuario) {
    // Sin clave o duración válidas no se emite ninguna cotización (contrato: 503, sin valores por defecto).
    if (!configurado) throw indisponible();
    // El titular lo entrega la sesión; un valor inválido es un fallo de integración.
    if (!esIdentificadorValido(idUsuario)) throw new ErrorAdministracion(401, 'sesion_no_valida');
    // Valida la estructura con lista cerrada de campos.
    const datos = validarCotizacion(entrada);
    // Cuerpo inválido: 400 sin eco de valores.
    if (datos === null) throw new ErrorAdministracion(400, 'entrada_invalida');
    // El polígono de cobertura de Junín no está definido: todo domicilio responde igual que el contrato (§7.3).
    let puntoEntrega = null;
    if (datos.modalidad_entrega === 'domicilio') {
      const entrega = await resolverEntregaDomicilio({ cobertura, leerDireccion, idDireccion: datos.id_direccion, idUsuario });
      if (entrega.resultado === 'no_disponible') throw indisponible();
      if (entrega.resultado === 'invalido') throw new ErrorAdministracion(400, 'entrada_invalida');
      if (entrega.resultado === 'sin_ubicacion') throw new ErrorAdministracion(422, 'direccion_sin_ubicacion');
      if (entrega.resultado === 'fuera') throw new ErrorAdministracion(422, 'fuera_de_cobertura');
      if (entrega.resultado !== 'dentro') throw new ErrorAdministracion(409, 'cobertura_no_configurada');
      puntoEntrega = entrega.punto;
    }
    // Toma el instante del servidor, una sola vez por solicitud.
    const ahora = leerReloj();
    // Carga útil de la cotización anterior, si llegó y es válida.
    let anterior = null;
    // Procesa la cotización anterior (DP-41).
    if (datos.cotizacion_anterior !== undefined) {
      // Verifica firma, versión, titular, coherencia y tope técnico de duración; la caducidad NO se comprueba: una cotización caducada se admite.
      const verificada = gestor.verificar(datos.cotizacion_anterior, { idUsuario, ahoraSegundos: ahora, topeSegundos });
      // Token ajeno, manipulado o incoherente: mismo código para todos los motivos.
      if (!verificada.valido) throw new ErrorAdministracion(422, 'cotizacion_invalida');
      // Conserva la carga verificada.
      anterior = verificada.carga;
      // Consulta si ya existe un pedido de esa compra.
      const existente = await buscarPedidoExistente(anterior, idUsuario);
      // Si existe, termina sin emitir una cotización nueva.
      if (existente !== null) return { pedido_existente: existente };
    }
    // Identificadores de las líneas pedidas, en el orden recibido.
    const ids = datos.detalles.map((linea) => linea.id_producto);
    // Declara los productos leídos.
    let productos;
    // Protege la lectura inyectada.
    try {
      // Una sola lectura sin bloqueo de productos y categorías activos.
      productos = await leerProductosPorIds(ids);
    } catch { // No conserva el error, que podría contener SQL.
      // Una lectura fallida nunca equivale a «sin productos».
      throw indisponible();
    }
    // La respuesta del repositorio debe ser una lista.
    if (!Array.isArray(productos)) throw indisponible();
    // Indexa los productos por identificador para buscarlos sin recorrer la lista.
    const porId = new Map(productos.map((producto) => [producto.id_producto, producto]));
    // Líneas de la cotización, con precios en céntimos.
    const lineas = [];
    // Avisos informativos de disponibilidad: se calculan más abajo y nunca reservan ni rechazan.
    const avisos = [];
    // Acumula el subtotal en céntimos BigInt.
    let subtotal = 0n;
    // Recorre las líneas pedidas.
    for (const { id_producto, cantidad } of datos.detalles) {
      // Busca el producto visible.
      const producto = porId.get(id_producto);
      // Producto o categoría inactivos o inexistentes: 409 sin distinguir el motivo.
      if (producto === undefined) throw new ErrorAdministracion(409, 'producto_no_disponible');
      // Convierte el precio vivo del repositorio a céntimos exactos.
      const precio = textoACentimos(producto.precio);
      // Un precio ilegible es un fallo de datos, no del cliente.
      if (precio === null || typeof producto.nombre !== 'string') throw indisponible();
      // Subtotal de la línea en céntimos.
      const subtotalLinea = BigInt(cantidad) * precio;
      // Suma al subtotal general.
      subtotal += subtotalLinea;
      // Guarda la línea con importes ya formateados.
      lineas.push({ id_producto, nombre: producto.nombre, cantidad, precioCentimos: precio, precio_unitario: centimosATexto(precio), subtotal: centimosATexto(subtotalLinea), marcaDisponible: producto.disponible });
    }
    // Retiro: sin costo de entrega (el domicilio ya se respondió arriba).
    const costoEntrega = costoEntregaCentimos(datos.modalidad_entrega, costoDomicilio);
    // Total en céntimos.
    const total = subtotal + costoEntrega;
    // El total debe ser positivo (pagos.monto > 0) y caber en DECIMAL(12,2).
    if (total <= 0n || total > MAXIMO_CENTIMOS) throw new ErrorAdministracion(422, 'total_no_valido');
    // Existencias reales de las líneas (solo lectura, sin reserva); null cuando la composición no entrega esa lectura.
    let existencias = null;
    // Lee las existencias únicamente si se inyectó la lectura.
    if (leerExistenciasPorIds !== undefined) {
      // Protege la lectura inyectada.
      try {
        // Una sola lectura de las existencias de los mismos productos.
        existencias = await leerExistenciasPorIds(ids);
      } catch { // No conserva el error, que podría contener SQL.
        // Una lectura fallida no se disfraza de «sin avisos».
        throw indisponible();
      }
      // La lectura debe devolver un mapa de identificador a unidades.
      if (!(existencias instanceof Map)) throw indisponible();
    }
    // Calcula los avisos informativos de disponibilidad (DP-22); nunca rechazan la cotización ni reservan unidades.
    for (const linea of lineas) {
      // Con lectura de existencias, un valor ausente, no entero o no positivo equivale a cero unidades (misma regla del catálogo con existencias).
      const unidades = existencias === null ? null : (Number.isSafeInteger(existencias.get(linea.id_producto)) && existencias.get(linea.id_producto) > 0 ? existencias.get(linea.id_producto) : 0);
      // Sin existencias, o con la marca de catálogo en false cuando no hay lectura: aviso de producto agotado.
      if (unidades === 0 || (unidades === null && linea.marcaDisponible === false)) avisos.push({ id_producto: linea.id_producto, aviso: 'sin_existencias', disponible: 0 });
      // Con existencias menores que la cantidad pedida: aviso con las unidades que hay.
      else if (unidades !== null && linea.cantidad > unidades) avisos.push({ id_producto: linea.id_producto, aviso: 'existencias_insuficientes', disponible: unidades });
    }
    // Decide la identidad de la compra (DP-41): hereda solo si líneas, modalidad y dirección son idénticas.
    const hereda = anterior !== null && esMismaCompra(anterior, datos);
    // Obtiene el identificador heredado o genera uno nuevo.
    const idCotizacion = hereda ? anterior.id_cotizacion : generarIdCotizacion();
    // Un generador defectuoso no puede producir un código derivable.
    if (typeof idCotizacion !== 'string' || !FORMATO_ID_COTIZACION.test(idCotizacion)) throw indisponible();
    // Declara el token.
    let token;
    // Protege la firma, que lanza ante cargas incoherentes o tokens demasiado largos.
    try {
      // Firma la carga con la vigencia configurada.
      token = gestor.firmar({
        // Identidad de la compra.
        id_cotizacion: idCotizacion,
        // Titular de la cotización.
        sub: idUsuario,
        // Instante de emisión.
        iat: ahora,
        // Instante de caducidad: la cotización deja de ser vigente en exp.
        exp: ahora + duracionSegundos,
        // Modalidad cotizada.
        modalidad_entrega: datos.modalidad_entrega,
        ...(puntoEntrega === null ? {} : { id_direccion: datos.id_direccion, punto_entrega: puntoEntrega }),
        // Líneas con el precio que queda fijado (S1).
        lineas: lineas.map((linea) => ({ id_producto: linea.id_producto, cantidad: linea.cantidad, precio_unitario: linea.precio_unitario })),
        // Importes en texto con dos decimales.
        subtotal: centimosATexto(subtotal),
        // Costo de entrega.
        costo_entrega: centimosATexto(costoEntrega),
        // Total cotizado.
        total: centimosATexto(total)
      });
    } catch { // No conserva el error.
      // Falla cerrado.
      throw indisponible();
    }
    // Compone la cotización de respuesta.
    const cotizacion = {
      // Token firmado que el cliente conserva y reenvía.
      token,
      // Identidad de la compra.
      id_cotizacion: idCotizacion,
      // Emisión en ISO-8601 UTC.
      emitida_en: aIso(ahora),
      // Fin de vigencia: caducada desde este instante inclusive.
      vigente_hasta: aIso(ahora + duracionSegundos),
      // Hora del servidor para que el cliente calcule la cuenta atrás sin usar su propio reloj.
      hora_servidor: aIso(ahora),
      // Duración informada.
      vigencia_segundos: duracionSegundos,
      // Modalidad cotizada.
      modalidad_entrega: datos.modalidad_entrega,
      // Detalle de líneas para mostrar el resumen (RF-048).
      detalles: lineas.map(({ id_producto, nombre, cantidad, precio_unitario, subtotal: subtotalLinea }) => ({ id_producto, nombre, cantidad, precio_unitario, subtotal: subtotalLinea })),
      // Subtotal.
      subtotal: centimosATexto(subtotal),
      // Costo de entrega.
      costo_entrega: centimosATexto(costoEntrega),
      // Total que el cliente aceptará al registrar (total_cotizado).
      total_cotizado: centimosATexto(total),
      // Avisos de disponibilidad informativos.
      avisos
    };
    // Con cotización anterior válida se informa la identidad y los cambios de precio (DP-41).
    if (anterior !== null) {
      // Indica si la identidad de la compra se heredó o es nueva.
      cotizacion.identidad_compra = hereda ? 'heredada' : 'nueva';
      // Única comparación con el precio vivo y meramente informativa: precios de la anterior frente a los leídos ahora.
      cotizacion.cambios_de_precio = anterior.lineas
        // Solo interesan los productos que siguen en la cotización nueva.
        .map((previa) => ({ previa, actual: lineas.find((linea) => linea.id_producto === previa.id_producto) }))
        // Conserva los que existen en ambas y cambiaron de precio.
        .filter(({ previa, actual }) => actual !== undefined && textoACentimos(previa.precio_unitario) !== actual.precioCentimos)
        // Da forma al elemento del contrato.
        .map(({ previa, actual }) => ({ id_producto: previa.id_producto, precio_anterior: previa.precio_unitario, precio_nuevo: actual.precio_unitario }));
    }
    // Entrega la respuesta envuelta como acuerda el contrato.
    return { cotizacion };
  }

  // Expone solo la operación de cotizar.
  return Object.freeze({ cotizar });
}
