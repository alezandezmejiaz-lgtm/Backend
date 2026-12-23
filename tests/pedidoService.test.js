// TSK-087 (E1). Pruebas del servicio de registro de pedidos con dobles de repositorio, transacción, reloj, edad y push. Sin base de datos.
// Cubre contrato 4.1.3 Rev. 4 §3, §4.2, §4.7 y §5. Claves y datos ficticios; la duración de 600 s es el valor PROVISIONAL de pruebas.

// Aserciones estrictas de Node, que comparan sin conversiones implícitas.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Servicio bajo prueba y su error esperado.
import { crearPedidoService, ErrorPedido } from '../src/services/pedidoService.js';
// Derivación del código del pedido.
import { derivarCodigoPedido } from '../src/utils/codigoPedido.js';
// Dobles y emisor de cotizaciones.
import { CLAVE, CLAVE_PEDIDOS, CONFIGURACION, ID_COTIZACION, ID_COTIZACION_2, INICIO, TELEFONO_VALIDO, configuracionAbierta, crearAlmacen, crearReloj, cuerpoPedido, emitirCotizacion, errorMysql, errorRepo, sembrarPedido } from './dobles/pedidoDobles.js';

// Verificador de edad que confirma la mayoría de edad, con un nombre de método ficticio.
const edadVerificada = async () => ({ resultado: 'verificada', metodo: 'doble_prueba' });
// Código esperado del pedido del titular 7 con la cotización por defecto.
const CODIGO = derivarCodigoPedido({ clave: CLAVE_PEDIDOS, idUsuario: '7', idCotizacion: ID_COTIZACION });

// Monta el servicio real conectado a dobles y devuelve lo observable.
function montar({ almacen = crearAlmacen(), reloj = crearReloj(), configuracion = CONFIGURACION, verificarEdad = edadVerificada, sinVerificador = false, sinPush = false, pushFalla = null, maximoIntentos, alEsperar = () => {} } = {}) {
  // Bitácora de avisos push recibidos.
  const pushes = [];
  // Esperas pedidas entre reintentos, en milisegundos.
  const esperas = [];
  // Servicio con todas las dependencias inyectadas.
  const servicio = crearPedidoService({
    // Claves y tope.
    configuracion,
    // Repositorio doble.
    repositorio: almacen.repositorio,
    // Transacción doble que confirma o descarta.
    enTransaccion: almacen.enTransaccion,
    // Reloj doble.
    ahoraSegundos: reloj.leer,
    // Verificador de edad: ausente para comprobar el bloqueo.
    verificarEdad: sinVerificador ? undefined : verificarEdad,
    // Puerto de push que anota el evento en la misma bitácora que la transacción.
    notificarPush: sinPush ? undefined : async (datos) => { almacen.eventos.push('push'); pushes.push(datos); if (pushFalla !== null) throw pushFalla; },
    // Máximo de intentos de la prueba; undefined usa el provisional.
    maximoIntentos,
    // Espera inmediata que anota el tiempo pedido.
    esperar: async (milisegundos) => { esperas.push(milisegundos); alEsperar(); },
    // Aleatorio fijo para que la espera sea determinista.
    aleatorio: () => 0
  });
  // Entrega el servicio y lo observable.
  return { servicio, almacen, reloj, pushes, esperas };
}

// Comprueba que no se escribió nada en lo confirmado.
function sinEscrituras(almacen) {
  // Cada tabla debe estar vacía.
  for (const [tabla, filas] of Object.entries(almacen.confirmado)) assert.equal(filas.length, 0, `la tabla ${tabla} no debe tener filas`);
}

// Ejecuta una solicitud y devuelve el error esperado para inspeccionarlo.
async function rechazo(promesa) {
  // Espera el rechazo y conserva el error.
  try {
    // Si no rechaza, la prueba falla.
    await promesa;
  } catch (error) {
    // Entrega el error recibido.
    return error;
  }
  // Señala que no hubo rechazo.
  return assert.fail('Se esperaba un rechazo.');
}

// Comprueba estado, código y que sea un ErrorPedido.
function esperarError(error, estado, codigo) {
  // Debe ser el error esperado del servicio.
  assert.ok(error instanceof ErrorPedido, `Error inesperado: ${error?.name}`);
  // Estado HTTP.
  assert.equal(error.estado, estado);
  // Código fijo.
  assert.equal(error.codigo, codigo);
}

// Caso de prueba: 201 feliz: pedido, líneas, pago pendiente, historial, auditorías y notificaciones en la misma transacción.
test('201 feliz: pedido, líneas, pago pendiente, historial, auditorías y notificaciones en la misma transacción', async () => {
  // Monta el servicio con reloj que avanza un segundo por lectura.
  const { servicio, almacen, pushes } = montar({ reloj: crearReloj(INICIO, 1) });
  // Emite la cotización del titular 7.
  const { token } = emitirCotizacion();
  // Registra el pedido con observaciones con espacios sobrantes.
  const resultado = await servicio.registrar(cuerpoPedido(token, '26.00', { observaciones: '  sin hielo  ' }), '7');
  // Es un alta nueva.
  assert.equal(resultado.idempotente, false);
  // El pedido responde con el código derivado y el estado inicial.
  assert.deepEqual([resultado.pedido.id_pedido, resultado.pedido.codigo, resultado.pedido.estado, resultado.pedido.modalidad_entrega], ['1', CODIGO, 'pendiente', 'retiro']);
  // Los importes son los firmados.
  assert.deepEqual([resultado.pedido.subtotal, resultado.pedido.costo_entrega, resultado.pedido.total], ['26.00', '0.00', '26.00']);
  // Las observaciones se guardan recortadas.
  assert.equal(resultado.pedido.observaciones, 'sin hielo');
  // La fecha del pedido es T0, la segunda lectura del reloj.
  assert.equal(resultado.pedido.fecha_pedido, new Date((INICIO + 1) * 1000).toISOString());
  // Las líneas llevan el precio firmado y su subtotal.
  assert.deepEqual(resultado.pedido.detalles, [{ id_producto: '1', cantidad: 2, precio_unitario: '10.50', subtotal: '21.00' }, { id_producto: '2', cantidad: 1, precio_unitario: '5.00', subtotal: '5.00' }]);
  // El pago es en efectivo, pendiente y por el total.
  assert.deepEqual(resultado.pedido.pago, { metodo: 'efectivo', estado: 'pendiente', monto: '26.00' });
  // Se confirmó una fila por tabla de pedido, dos líneas y dos auditorías.
  assert.deepEqual(['pedidos', 'detalles', 'pagos', 'historial', 'auditorias', 'notificaciones'].map((tabla) => almacen.confirmado[tabla].length), [1, 2, 1, 1, 2, 2]);
  // El pedido persistido pertenece al titular de la sesión y no tiene dirección.
  assert.deepEqual([almacen.confirmado.pedidos[0].id_usuario, almacen.confirmado.pedidos[0].id_direccion, almacen.confirmado.pedidos[0].estado], ['7', null, 'pendiente']);
  // El pago persistido es efectivo pendiente por el total, ligado al pedido.
  assert.deepEqual(almacen.confirmado.pagos[0], { ...almacen.confirmado.pagos[0], id_pedido: '1', metodo: 'efectivo', monto: '26.00', estado: 'pendiente' });
  // El historial va de NULL a pendiente.
  assert.deepEqual([almacen.confirmado.historial[0].estado_anterior, almacen.confirmado.historial[0].estado_nuevo], [null, 'pendiente']);
  // La auditoría de edad no guarda documentos, solo resultado, momento y método.
  assert.deepEqual(almacen.confirmado.auditorias[0].detalle, { resultado: 'verificada', momento: 'registro', metodo: 'doble_prueba' });
  // La auditoría del alta guarda identidad y vigencia de la cotización.
  assert.deepEqual(almacen.confirmado.auditorias[1].detalle, { id_cotizacion: ID_COTIZACION, emitida_en: new Date(INICIO * 1000).toISOString(), vigente_hasta: new Date((INICIO + 600) * 1000).toISOString(), modalidad_entrega: 'retiro', metodo_pago: 'efectivo', total: '26.00' });
  // Hay una notificación por administrador activo, solo con tipo de evento y código.
  assert.deepEqual(almacen.confirmado.notificaciones.map((n) => [n.id_usuario, n.titulo, n.mensaje, n.tipo, n.leida]), [['10', 'Pedido nuevo', `Pedido nuevo ${CODIGO}`, 'pedido_nuevo', false], ['11', 'Pedido nuevo', `Pedido nuevo ${CODIGO}`, 'pedido_nuevo', false]]);
  // Todas las escrituras de un intento usaron la misma transacción.
  assert.equal(new Set(almacen.escriturasPorTransaccion.map((e) => e.transaccion)).size, 1);
  // Cede un turno para que se complete el aviso push.
  await new Promise((resolver) => setImmediate(resolver));
  // El push llegó con el tipo, el código y los destinatarios.
  assert.deepEqual(pushes, [{ tipo: 'pedido_nuevo', codigo: CODIGO, destinatarios: ['10', '11'] }]);
});

// Caso de prueba: el push se invoca solo después del COMMIT y su fallo no revierte ni cambia la respuesta.
test('el push se invoca solo después del COMMIT y su fallo no revierte ni cambia la respuesta', async () => {
  // Monta el servicio con un push que rechaza.
  const { servicio, almacen } = montar({ pushFalla: new Error('proveedor-caido') });
  // Registra el pedido.
  const resultado = await servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7');
  // Cede un turno para el aviso.
  await new Promise((resolver) => setImmediate(resolver));
  // La respuesta es un alta nueva a pesar del fallo.
  assert.equal(resultado.idempotente, false);
  // El pedido sigue confirmado.
  assert.equal(almacen.confirmado.pedidos.length, 1);
  // El push ocurrió después del commit y no dentro de la transacción.
  assert.deepEqual(almacen.eventos, ['begin', 'commit', 'push']);
});

// Caso de prueba: un push que lanza de forma síncrona o que no existe tampoco afecta al registro.
test('un push que lanza de forma síncrona o que no existe tampoco afecta al registro', async () => {
  // Servicio cuyo puerto de push lanza sin ser asíncrono.
  const almacen = crearAlmacen();
  // Compone el servicio a mano para inyectar el puerto defectuoso.
  const servicio = crearPedidoService({ configuracion: CONFIGURACION, repositorio: almacen.repositorio, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => INICIO, verificarEdad: edadVerificada, notificarPush: () => { throw new Error('sincrono'); }, esperar: async () => {} });
  // Registra el pedido.
  assert.equal((await servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')).idempotente, false);
  // Sin puerto de push el registro también funciona y la bandeja persistida existe.
  const sin = montar({ sinPush: true });
  // Registra el pedido.
  assert.equal((await sin.servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')).idempotente, false);
  // Las notificaciones persistidas existen aunque no haya push.
  assert.equal(sin.almacen.confirmado.notificaciones.length, 2);
});

// Caso de prueba: sin administradores activos no se crean notificaciones y el registro sigue siendo correcto.
test('sin administradores activos no se crean notificaciones y el registro sigue siendo correcto', async () => {
  // Monta el servicio sin administradores.
  const { servicio, almacen } = montar({ almacen: crearAlmacen({ administradores: [] }) });
  // Registra el pedido.
  await servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7');
  // No hay notificaciones y el pedido existe.
  assert.deepEqual([almacen.confirmado.notificaciones.length, almacen.confirmado.pedidos.length], [0, 1]);
  // La llamada de creación de notificaciones no se hizo.
  assert.equal(almacen.llamadas.crearNotificaciones, undefined);
});

// Caso de prueba: 200 idempotente: el mismo código devuelve el pedido original, también tras caducar, sin crear ni revalidar.
test('200 idempotente: el mismo código devuelve el pedido original, también tras caducar, sin crear ni revalidar', async () => {
  // Monta el servicio.
  const { servicio, almacen, reloj, pushes } = montar();
  // Emite la cotización.
  const { token } = emitirCotizacion();
  // Primer registro.
  const primero = await servicio.registrar(cuerpoPedido(token), '7');
  // El administrador ya confirmó el pedido: el estado actual es el que se devuelve.
  almacen.confirmado.pedidos[0].estado = 'confirmado';
  // La cotización caduca.
  reloj.ahora = INICIO + 5000;
  // Anota cuántas lecturas de configuración hubo.
  const lecturas = almacen.llamadas.leerConfiguracionNegocio.length;
  // Reintento del mismo cuerpo.
  const segundo = await servicio.registrar(cuerpoPedido(token), '7');
  // Responde idempotente.
  assert.equal(segundo.idempotente, true);
  // Es el mismo pedido, en su estado actual.
  assert.deepEqual([segundo.pedido.id_pedido, segundo.pedido.codigo, segundo.pedido.estado], [primero.pedido.id_pedido, CODIGO, 'confirmado']);
  // No se creó ninguna fila nueva.
  assert.equal(almacen.confirmado.pedidos.length, 1);
  // No se volvió a leer la configuración: la resolución es temprana.
  assert.equal(almacen.llamadas.leerConfiguracionNegocio.length, lecturas);
  // Solo hubo una transacción.
  assert.equal(almacen.eventos.filter((e) => e === 'begin').length, 1);
  // Cede un turno para el aviso del primer registro.
  await new Promise((resolver) => setImmediate(resolver));
  // El segundo registro no envió otro push.
  assert.equal(pushes.length, 1);
});

// Caso de prueba: 409 conflicto_idempotencia: el mismo código con contenido distinto o de otro titular.
test('409 conflicto_idempotencia: el mismo código con contenido distinto o de otro titular', async () => {
  // Monta el servicio.
  const { servicio, almacen } = montar();
  // Emite la cotización.
  const { token } = emitirCotizacion();
  // Primer registro.
  await servicio.registrar(cuerpoPedido(token), '7');
  // Mismas líneas pero observaciones distintas.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(token, '26.00', { observaciones: 'otra cosa' }), '7')), 409, 'conflicto_idempotencia');
  // Mismo id_cotizacion con otras cantidades, firmado con la misma clave.
  const otras = emitirCotizacion({ lineas: [{ id_producto: '1', cantidad: 1, precio_unitario: '10.50' }] });
  // Es la misma compra con distinto contenido.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(otras.token, otras.total), '7')), 409, 'conflicto_idempotencia');
  // Un pedido con ese mismo código pero de otro titular se trata igual, sin revelar datos.
  almacen.confirmado.pedidos[0].id_usuario = '99';
  // Respuesta genérica.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(token), '7')), 409, 'conflicto_idempotencia');
  // Sigue habiendo un único pedido.
  assert.equal(almacen.confirmado.pedidos.length, 1);
});

// Caso de prueba: observaciones en blanco se normalizan: null y cadena vacía equivalen para la idempotencia.
test('observaciones en blanco se normalizan: null y cadena vacía equivalen para la idempotencia', async () => {
  // Monta el servicio.
  const { servicio } = montar();
  // Emite la cotización.
  const { token } = emitirCotizacion();
  // Primer registro con observaciones solo de espacios.
  const primero = await servicio.registrar(cuerpoPedido(token, '26.00', { observaciones: '   ' }), '7');
  // Se guardan como null.
  assert.equal(primero.pedido.observaciones, null);
  // El reintento sin observaciones es el mismo contenido.
  assert.equal((await servicio.registrar(cuerpoPedido(token), '7')).idempotente, true);
});

// Caso de prueba: carrera: la clave UNIQUE de codigo hace perder la inserción y la re-búsqueda responde 200.
test('carrera: la clave UNIQUE de codigo hace perder la inserción y la re-búsqueda responde 200', async () => {
  // Almacén cuyo gancho crea el pedido «ganador» justo antes de la inserción.
  const almacen = crearAlmacen({ ganchos: { crearPedido: () => { if (almacen.confirmado.pedidos.length === 0) sembrarPedido(almacen, { codigo: CODIGO }); } } });
  // Monta el servicio.
  const { servicio } = montar({ almacen });
  // Registra: la búsqueda temprana no encuentra nada, pero la inserción choca.
  const resultado = await servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7');
  // Responde 200 con el pedido ganador.
  assert.deepEqual([resultado.idempotente, resultado.pedido.id_pedido], [true, '900']);
  // La transacción perdedora se descartó sin filas parciales.
  assert.deepEqual(almacen.eventos, ['begin', 'rollback']);
  // Solo existe el pedido ganador, sin líneas ni pagos duplicados.
  assert.deepEqual([almacen.confirmado.pedidos.length, almacen.confirmado.pagos.length, almacen.confirmado.notificaciones.length], [1, 1, 0]);
});

// Caso de prueba: carrera con contenido distinto: la re-búsqueda tras la clave duplicada responde 409.
test('carrera con contenido distinto: la re-búsqueda tras la clave duplicada responde 409', async () => {
  // Almacén cuyo gancho siembra un pedido con otras observaciones.
  const almacen = crearAlmacen({ ganchos: { crearPedido: () => { if (almacen.confirmado.pedidos.length === 0) sembrarPedido(almacen, { codigo: CODIGO, observaciones: 'del otro' }); } } });
  // Monta el servicio.
  const { servicio } = montar({ almacen });
  // Registra con otras observaciones.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 409, 'conflicto_idempotencia');
});

// Caso de prueba: un rechazo mutable repite la búsqueda por código y, si otra solicitud ya creó el pedido, responde 200.
test('un rechazo mutable repite la búsqueda por código y, si otra solicitud ya creó el pedido, responde 200', async () => {
  // Configuración fuera de horario; el gancho crea el pedido durante esa lectura.
  const almacen = crearAlmacen({ configuracion: configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 5, abre: '08:00', cierra: '20:00' }] } }), ganchos: { leerConfiguracionNegocio: () => { if (almacen.confirmado.pedidos.length === 0) sembrarPedido(almacen, { codigo: CODIGO }); } } });
  // Monta el servicio.
  const { servicio } = montar({ almacen });
  // Registra: el horario rechazaría, pero el pedido ya existe.
  const resultado = await servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7');
  // Responde 200 y no el error de horario.
  assert.equal(resultado.idempotente, true);
  // La búsqueda se hizo dos veces: la temprana y la de re-comprobación.
  assert.equal(almacen.llamadas.buscarPorCodigo.length, 2);
});

// Caso de prueba: token inválido: ausente, manipulado, de otra clave, de otro titular o con emisión futura responde 422.
test('token inválido: ausente, manipulado, de otra clave, de otro titular o con emisión futura responde 422', async () => {
  // Monta el servicio.
  const { servicio, almacen } = montar();
  // Token válido de referencia.
  const { token } = emitirCotizacion();
  // Recorre los tokens inválidos.
  const invalidos = [
    // Cadena que no es un token.
    'x',
    // Token manipulado en su firma.
    `${token}x`,
    // Token firmado con otra clave.
    emitirCotizacion({ clave: Buffer.from('otra-clave-ficticia-de-32-bytes-minimo!', 'utf8') }).token,
    // Token emitido para otro titular.
    emitirCotizacion({ sub: '8' }).token,
    // Token con emisión posterior al reloj del servidor.
    emitirCotizacion({ iat: INICIO + 100, exp: INICIO + 700 }).token,
    // Token con duración superior al tope técnico.
    emitirCotizacion({ iat: INICIO, exp: INICIO + 1801 }).token
  ];
  // Cada uno responde lo mismo, sin pista de la causa.
  for (const invalido of invalidos) esperarError(await rechazo(servicio.registrar(cuerpoPedido(invalido), '7')), 422, 'cotizacion_invalida');
  // Nunca se llegó a buscar ni a abrir una transacción.
  assert.deepEqual([almacen.llamadas.buscarPorCodigo, almacen.eventos], [undefined, []]);
});

// Caso de prueba: titularidad: el titular sale del JWT; un identificador inválido responde 401 y el token de otro usuario 422.
test('titularidad: el titular sale del JWT; un identificador inválido responde 401 y el token de otro usuario 422', async () => {
  // Monta el servicio.
  const { servicio, almacen } = montar();
  // El usuario 8 presenta el token del usuario 7.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '8')), 422, 'cotizacion_invalida');
  // Un identificador de sesión inválido es un fallo de integración.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '07')), 401, 'sesion_no_valida');
  // El usuario 8 con su propio token crea un pedido a su nombre y con su propio código.
  const resultado = await servicio.registrar(cuerpoPedido(emitirCotizacion({ sub: '8' }).token), '8');
  // El pedido pertenece al usuario 8.
  assert.equal(almacen.confirmado.pedidos[0].id_usuario, '8');
  // El código se deriva del titular y de la cotización.
  assert.equal(resultado.pedido.codigo, derivarCodigoPedido({ clave: CLAVE_PEDIDOS, idUsuario: '8', idCotizacion: ID_COTIZACION }));
  // El código es distinto del del usuario 7 con la misma cotización.
  assert.notEqual(resultado.pedido.codigo, CODIGO);
});

// Caso de prueba: cotización caducada: 409 con vigente_hasta y hora_servidor, caduca exactamente en exp y no escribe nada.
test('cotización caducada: 409 con vigente_hasta y hora_servidor, caduca exactamente en exp y no escribe nada', async () => {
  // Reloj justo en el instante de caducidad.
  const { servicio, almacen } = montar({ reloj: crearReloj(INICIO + 600) });
  // Registra con la cotización caducada.
  const error = await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7'));
  // Es 409 cotizacion_caducada.
  esperarError(error, 409, 'cotizacion_caducada');
  // El detalle informa la vigencia y la hora del servidor.
  assert.deepEqual(error.detalle, { vigente_hasta: new Date((INICIO + 600) * 1000).toISOString(), hora_servidor: new Date((INICIO + 600) * 1000).toISOString() });
  // No hay escrituras ni transacciones.
  sinEscrituras(almacen);
  // No se abrió ninguna transacción.
  assert.deepEqual(almacen.eventos, []);
});

// Caso de prueba: una cotización que caduca durante el registro se rechaza con T0 y revierte todo.
test('una cotización que caduca durante el registro se rechaza con T0 y revierte todo', async () => {
  // Reloj que avanza un segundo por lectura y empieza un segundo antes de caducar.
  const { servicio, almacen } = montar({ reloj: crearReloj(INICIO + 599, 1) });
  // La primera lectura aún es vigente; T0 ya no.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 409, 'cotizacion_caducada');
  // La transacción se abrió y se descartó.
  assert.deepEqual(almacen.eventos, ['begin', 'rollback']);
  // No quedó nada.
  sinEscrituras(almacen);
});

// Caso de prueba: T0 se fija tras adquirir los bloqueos: una espera de bloqueo que cruza el cierre del horario se rechaza con fuera_de_horario.
test('T0 se fija tras adquirir los bloqueos: una espera de bloqueo que cruza el cierre del horario se rechaza con fuera_de_horario', async () => {
  // Reloj fijo que la prueba adelanta manualmente.
  const reloj = crearReloj();
  // Viernes abierto de 14:00 a 15:10 locales; al empezar son las 15:00.
  const configuracion = configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 5, abre: '14:00', cierra: '15:10' }] } });
  // Mientras se espera el bloqueo del primer producto pasan once minutos (15:11).
  const almacen = crearAlmacen({ configuracion, ganchos: { bloquearProductoActivo: () => { reloj.ahora = INICIO + 660; } } });
  // Monta el servicio.
  const { servicio } = montar({ almacen, reloj });
  // Cotización con vigencia larga (1800 s, el tope) para que solo el horario decida.
  const { token } = emitirCotizacion({ exp: INICIO + 1800 });
  // La evaluación posterior a los bloqueos usa T0 = 15:11 y rechaza.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(token), '7')), 409, 'fuera_de_horario');
  // La transacción se descartó y no quedó ninguna fila.
  assert.deepEqual(almacen.eventos, ['begin', 'rollback']);
  // Nada quedó confirmado.
  sinEscrituras(almacen);
});

// Caso de prueba: T0 se fija tras adquirir los bloqueos: una espera que cruza la caducidad se rechaza con cotizacion_caducada.
test('T0 se fija tras adquirir los bloqueos: una espera que cruza la caducidad se rechaza con cotizacion_caducada', async () => {
  // Reloj fijo que la prueba adelanta manualmente.
  const reloj = crearReloj();
  // Al obtener el primer bloqueo la cotización (600 s) acaba de caducar.
  const almacen = crearAlmacen({ ganchos: { bloquearProductoActivo: () => { reloj.ahora = INICIO + 600; } } });
  // Monta el servicio.
  const { servicio } = montar({ almacen, reloj });
  // Registra con la cotización por defecto.
  const error = await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7'));
  // Rechazo del contrato con la hora del servidor igual a T0.
  esperarError(error, 409, 'cotizacion_caducada');
  // La hora del servidor informada es T0, fijado tras la espera.
  assert.equal(error.detalle.hora_servidor, new Date((INICIO + 600) * 1000).toISOString());
  // Todo se revirtió.
  sinEscrituras(almacen);
});

// Caso de prueba: T0 se reutiliza en los reintentos: una espera provocada por el servidor no hace caducar la cotización del cliente.
test('T0 se reutiliza en los reintentos: una espera provocada por el servidor no hace caducar la cotización del cliente', async () => {
  // Reloj fijo que la prueba adelanta manualmente.
  const reloj = crearReloj();
  // El primer intento termina en interbloqueo y el segundo funciona.
  const almacen = crearAlmacen({ fallos: { crearPago: [errorRepo('interbloqueo'), null] } });
  // La espera entre intentos deja el reloj pasada la caducidad (11 min 40 s) pero aún dentro del horario.
  const { servicio } = montar({ almacen, reloj, alEsperar: () => { reloj.ahora = INICIO + 700; } });
  // Registra.
  const resultado = await servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7');
  // El alta es correcta a pesar de que el reloj ya superó la vigencia.
  assert.equal(resultado.idempotente, false);
  // La fecha del pedido es el T0 del primer intento, no el instante del reintento.
  assert.equal(resultado.pedido.fecha_pedido, new Date(INICIO * 1000).toISOString());
  // El reloj solo se leyó dos veces: la verificación del token y el T0 único.
  assert.equal(reloj.lecturas, 2);
  // Hubo dos transacciones: una descartada y una confirmada.
  assert.deepEqual(almacen.eventos.filter((e) => e !== 'push'), ['begin', 'rollback', 'begin', 'commit']);
});

// Caso de prueba: total distinto de lo firmado: 409 precio_cambiado con el total vigente y sin tocar la base.
test('total distinto de lo firmado: 409 precio_cambiado con el total vigente y sin tocar la base', async () => {
  // Monta el servicio.
  const { servicio, almacen } = montar();
  // El cliente acepta 25.00 pero lo firmado es 26.00.
  const error = await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token, '25.00'), '7'));
  // Es 409 precio_cambiado.
  esperarError(error, 409, 'precio_cambiado');
  // El detalle devuelve el total firmado.
  assert.deepEqual(error.detalle, { total_cotizado: '26.00' });
  // No se consultó nada.
  assert.equal(almacen.llamadas.buscarPorCodigo, undefined);
  // La comparación es exacta en céntimos: «26» equivale a «26.00» y se acepta como el mismo total.
  assert.equal((await servicio.registrar(cuerpoPedido(emitirCotizacion().token, '26'), '7')).idempotente, false);
});

// Caso de prueba: configuración de negocio ausente, ilegible o inválida cierra el registro con 409 horario_no_configurado.
test('configuración de negocio ausente, ilegible o inválida cierra el registro con 409 horario_no_configurado', async () => {
  // Casos de configuración defectuosa.
  const casos = [
    // Sin fila en la base.
    null,
    // Horarios con JSON ilegible.
    configuracionAbierta({ horarios_json: '{no-es-json' }),
    // Horarios sin la clave dias.
    configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil' } }),
    // Zona distinta de la aprobada.
    configuracionAbierta({ horarios_json: { zona: 'UTC', dias: [{ dia: 5, abre: '00:00', cierra: '24:00' }] } }),
    // Hora de cierre anterior a la de apertura.
    configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 5, abre: '20:00', cierra: '08:00' }] } }),
    // Día fuera del rango 0 a 6: la configuración no puede salir de la semana oficial.
    configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 7, abre: '14:00', cierra: '24:00' }, { dia: 5, abre: '14:00', cierra: '24:00' }] } }),
    // Horario que abre antes de las 00:00 (hora mal formada).
    configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 5, abre: '-1:00', cierra: '20:00' }] } }),
    // Horario que cierra después de las 24:00, fuera de la ventana oficial.
    configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 5, abre: '00:00', cierra: '24:30' }] } }),
    // Modalidades con un valor que no es booleano.
    configuracionAbierta({ modalidades_json: { retiro: 'si', domicilio: false } }),
    // Métodos de pago sin la clave banca_movil.
    configuracionAbierta({ metodos_pago_json: { efectivo: true } }),
    // Columna JSON vacía.
    configuracionAbierta({ metodos_pago_json: null }),
    // Retiro deshabilitado.
    configuracionAbierta({ modalidades_json: { retiro: false, domicilio: false } })
  ];
  // Recorre cada caso con un servicio nuevo.
  for (const configuracion of casos) {
    // Monta el servicio con esa configuración.
    const { servicio, almacen } = montar({ almacen: crearAlmacen({ configuracion }) });
    // El registro se rechaza y nunca se asume abierto.
    esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 409, 'horario_no_configurado');
    // No se escribió nada.
    sinEscrituras(almacen);
  }
});

// Caso de prueba: una lectura fallida de la configuración responde 503 y nunca se interpreta como negocio abierto.
test('una lectura fallida de la configuración responde 503 y nunca se interpreta como negocio abierto', async () => {
  // Monta el servicio con una lectura que lanza.
  const { servicio, almacen } = montar({ almacen: crearAlmacen({ configuracion: () => { throw new Error('SELECT secreto'); } }) });
  // Responde 503 no_disponible.
  const error = await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7'));
  // Sin detalles internos.
  esperarError(error, 503, 'no_disponible');
  // No se escribió nada.
  sinEscrituras(almacen);
});

// Caso de prueba: fuera de horario: 409 fuera_de_horario; el intervalo es semiabierto y el día ausente está cerrado.
test('fuera de horario: 409 fuera_de_horario; el intervalo es semiabierto y el día ausente está cerrado', async () => {
  // Viernes en la franja indicada dentro del horario oficial; el reloj marca las 15:00 locales del viernes.
  const viernes = (abre, cierra) => configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 5, abre, cierra }] } });
  // Cerrado a las 15:00 porque el viernes abre a las 16:00.
  const cerrado = montar({ almacen: crearAlmacen({ configuracion: viernes('16:00', '20:00') }) });
  // Se rechaza con el error de contrato.
  esperarError(await rechazo(cerrado.servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 409, 'fuera_de_horario');
  // Un horario solo de lunes deja cerrado el viernes.
  const otroDia = montar({ almacen: crearAlmacen({ configuracion: configuracionAbierta({ horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 1, abre: '14:00', cierra: '24:00' }] } }) }) });
  // También se rechaza.
  esperarError(await rechazo(otroDia.servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 409, 'fuera_de_horario');
  // Abre exactamente a las 15:00: el límite de apertura está incluido.
  const abre = montar({ almacen: crearAlmacen({ configuracion: viernes('15:00', '16:00') }) });
  // Se registra.
  assert.equal((await abre.servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')).idempotente, false);
  // Cierra exactamente a las 15:00: el límite de cierre está excluido.
  const cierra = montar({ almacen: crearAlmacen({ configuracion: viernes('14:00', '15:00') }) });
  // Se rechaza.
  esperarError(await rechazo(cierra.servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 409, 'fuera_de_horario');
});

// Caso de prueba: método de pago: banca móvil o efectivo deshabilitado responde 422 metodo_pago_no_habilitado.
test('método de pago: banca móvil o efectivo deshabilitado responde 422 metodo_pago_no_habilitado', async () => {
  // Banca móvil solicitada aunque el cuerpo sea estructuralmente válido.
  const banca = montar();
  // Se rechaza sin tocar la base.
  esperarError(await rechazo(banca.servicio.registrar(cuerpoPedido(emitirCotizacion().token, '26.00', { metodo_pago: 'banca_movil' }), '7')), 422, 'metodo_pago_no_habilitado');
  // Efectivo deshabilitado en la configuración.
  const sinEfectivo = montar({ almacen: crearAlmacen({ configuracion: configuracionAbierta({ metodos_pago_json: { efectivo: false, banca_movil: false } }) }) });
  // También se rechaza.
  esperarError(await rechazo(sinEfectivo.servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 422, 'metodo_pago_no_habilitado');
  // Nada se escribió en ningún caso.
  sinEscrituras(banca.almacen);
  // Tampoco en el segundo.
  sinEscrituras(sinEfectivo.almacen);
});

// Caso de prueba: edad no verificada: el doble que no verifica, que falla o que no responde bloquea el registro con 422.
test('edad no verificada: el doble que no verifica, que falla o que no responde bloquea el registro con 422', async () => {
  // Respuestas del verificador que no permiten continuar.
  const bloqueos = [
    // Resultado explícito de no verificada.
    async () => ({ resultado: 'no_verificada' }),
    // Verificador sin disponibilidad.
    async () => ({ resultado: 'no_disponible' }),
    // Verificador que lanza.
    async () => { throw new Error('caido'); },
    // Verificador que devuelve null.
    async () => null,
    // Verificador que devuelve un valor sin la forma esperada.
    async () => true
  ];
  // Recorre cada bloqueo.
  for (const verificarEdad of bloqueos) {
    // Monta el servicio con ese verificador.
    const { servicio, almacen } = montar({ verificarEdad });
    // Se rechaza con 422.
    esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 422, 'edad_no_verificada');
    // No se creó nada y no hubo transacción.
    sinEscrituras(almacen);
    // Sin transacción.
    assert.deepEqual(almacen.eventos, []);
  }
});

// Caso de prueba: sin verificador de edad en la composición todo pedido real queda bloqueado, sin ruta alternativa.
test('sin verificador de edad en la composición todo pedido real queda bloqueado, sin ruta alternativa', async () => {
  // Monta el servicio sin verificador.
  const { servicio, almacen } = montar({ sinVerificador: true });
  // Cualquier solicitud válida se rechaza.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 422, 'edad_no_verificada');
  // Tampoco hay forma de saltarlo con otro cuerpo: ni otra cotización ni observaciones.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion({ id_cotizacion: ID_COTIZACION_2 }).token, '26.00', { observaciones: 'ya soy mayor' }), '7')), 422, 'edad_no_verificada');
  // No se escribió nada.
  sinEscrituras(almacen);
  // El método de verificación del doble se sanea: un nombre arbitrario no llega a la auditoría.
  const raro = montar({ verificarEdad: async () => ({ resultado: 'verificada', metodo: 'nombre con espacios y <script>' }) });
  // Registra.
  await raro.servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7');
  // El método queda como no indicado.
  assert.equal(raro.almacen.confirmado.auditorias[0].detalle.metodo, 'no_indicado');
});

// Caso de prueba: teléfono: ausente o con formato no ecuatoriano responde 422 telefono_no_valido; los formatos válidos pasan.
test('teléfono: ausente o con formato no ecuatoriano responde 422 telefono_no_valido; los formatos válidos pasan', async () => {
  // Valores inválidos: null, vacío, letras, corto, prefijo inexistente y exceso de dígitos.
  for (const telefono of [null, '', 'abc', '12345', '0191234567', '09912345678901']) {
    // Monta el servicio con ese teléfono.
    const { servicio, almacen } = montar({ almacen: crearAlmacen({ telefono }) });
    // Se rechaza.
    esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 422, 'telefono_no_valido');
    // No se escribió nada.
    sinEscrituras(almacen);
  }
  // Formatos válidos con espacios, guiones y prefijos internacionales.
  for (const telefono of [TELEFONO_VALIDO, '+593 99 123 4567', '593-99-123-4567', '022345678']) {
    // Monta el servicio con ese teléfono.
    const { servicio } = montar({ almacen: crearAlmacen({ telefono }) });
    // Se registra.
    assert.equal((await servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')).idempotente, false);
  }
});

// Caso de prueba: producto inactivo o inexistente: 409 producto_no_disponible y rollback sin filas parciales.
test('producto inactivo o inexistente: 409 producto_no_disponible y rollback sin filas parciales', async () => {
  // El producto 2 está inactivo.
  const { servicio, almacen } = montar({ almacen: crearAlmacen({ productos: new Map([['1', true], ['2', false]]) }) });
  // Se rechaza.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 409, 'producto_no_disponible');
  // La transacción se abrió y se descartó.
  assert.deepEqual(almacen.eventos, ['begin', 'rollback']);
  // No quedó ninguna fila.
  sinEscrituras(almacen);
  // No se intentó insertar nada tras el bloqueo fallido.
  assert.equal(almacen.llamadas.crearPedido, undefined);
});

// Caso de prueba: los productos se bloquean con la transacción por identificador ascendente numérico y sin leer el precio.
test('los productos se bloquean con la transacción por identificador ascendente numérico y sin leer el precio', async () => {
  // Productos 10, 2 y 9 con una línea cada uno.
  const lineas = [{ id_producto: '10', cantidad: 1, precio_unitario: '1.00' }, { id_producto: '2', cantidad: 1, precio_unitario: '1.00' }, { id_producto: '9', cantidad: 1, precio_unitario: '1.00' }];
  // Todos activos.
  const { servicio, almacen } = montar({ almacen: crearAlmacen({ productos: new Map([['10', true], ['2', true], ['9', true]]) }) });
  // Cotización con esas líneas.
  const { token, total } = emitirCotizacion({ lineas });
  // Registra.
  await servicio.registrar(cuerpoPedido(token, total), '7');
  // El orden es numérico y no alfabético.
  assert.deepEqual(almacen.llamadas.bloquearProductoActivo.map(([id]) => id), ['2', '9', '10']);
  // Cada bloqueo recibió la transacción abierta como segundo argumento.
  assert.equal(almacen.llamadas.bloquearProductoActivo.every(([, t]) => typeof t === 'object' && t !== null), true);
  // Las líneas se guardan con el precio firmado, en el orden de la cotización.
  assert.deepEqual(almacen.confirmado.detalles.map((d) => [d.id_producto, d.precio_unitario]), [['10', '1.00'], ['2', '1.00'], ['9', '1.00']]);
});

// Caso de prueba: rollback: el fallo de cualquier escritura descarta pedido, pago, líneas, historial, auditorías y notificaciones.
test('rollback: el fallo de cualquier escritura descarta pedido, pago, líneas, historial, auditorías y notificaciones', async () => {
  // Operaciones que escriben o leen dentro de la transacción y la vez en que fallan.
  const operaciones = ['bloquearProductoActivo', 'crearPedido', 'crearDetalles', 'crearPago', 'crearHistorial', 'crearAuditoria', 'listarAdministradoresActivos', 'crearNotificaciones'];
  // Recorre cada operación.
  for (const operacion of operaciones) {
    // Programa un fallo de escritura en la primera llamada.
    const { servicio, almacen, pushes } = montar({ almacen: crearAlmacen({ fallos: { [operacion]: [errorRepo('escritura_fallida')] } }) });
    // El registro responde 503 sin detalles.
    esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 503, 'no_disponible');
    // Nada quedó confirmado.
    sinEscrituras(almacen);
    // La transacción se descartó.
    assert.deepEqual(almacen.eventos, ['begin', 'rollback']);
    // No hubo push.
    await new Promise((resolver) => setImmediate(resolver));
    // Sin avisos.
    assert.equal(pushes.length, 0);
  }
  // La segunda auditoría (la del alta) también revierte lo ya escrito, incluida la primera.
  const segunda = montar({ almacen: crearAlmacen({ fallos: { crearAuditoria: [null, errorRepo('escritura_fallida')] } }) });
  // Responde 503.
  esperarError(await rechazo(segunda.servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 503, 'no_disponible');
  // Las dos auditorías y el resto se descartaron.
  sinEscrituras(segunda.almacen);
  // Un error inesperado que no es del repositorio también revierte y no filtra su mensaje.
  const crudo = montar({ almacen: crearAlmacen({ fallos: { crearPago: [new Error('INSERT secreto')] } }) });
  // Responde 503 con el código fijo.
  const error = await rechazo(crudo.servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7'));
  // Sin detalle interno.
  esperarError(error, 503, 'no_disponible');
  // El mensaje del fallo no se propaga.
  assert.equal(String(error.message).includes('secreto'), false);
  // Nada quedó confirmado.
  sinEscrituras(crudo.almacen);
});

// Caso de prueba: un fallo al cerrar la transacción (COMMIT) revierte todo y responde 503.
test('un fallo al cerrar la transacción (COMMIT) revierte todo y responde 503', async () => {
  // El cierre falla una vez con un error ajeno a bloqueos.
  const { servicio, almacen } = montar({ almacen: crearAlmacen({ fallosCierre: [new Error('commit-roto')] }) });
  // Responde 503.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 503, 'no_disponible');
  // Nada quedó confirmado.
  sinEscrituras(almacen);
});

// Caso de prueba: interbloqueo 1213 y espera 1205: se reintenta la transacción completa con el mismo T0 y retroceso.
test('interbloqueo 1213 y espera 1205: se reintenta la transacción completa con el mismo T0 y retroceso', async () => {
  // Fallan la tercera y la cuarta escritura de dos intentos distintos y el tercer intento tiene éxito.
  const almacen = crearAlmacen({ fallos: { crearPago: [errorRepo('interbloqueo'), errorRepo('espera_bloqueo'), null] } });
  // Reloj que cambia en cada lectura: si T0 se releyera, los intentos tendrían fechas distintas.
  const { servicio, esperas, reloj } = montar({ almacen, reloj: crearReloj(INICIO, 1) });
  // Registra.
  const resultado = await servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7');
  // Termina con un alta correcta.
  assert.equal(resultado.idempotente, false);
  // Hubo tres intentos: dos descartados y uno confirmado.
  assert.deepEqual(almacen.eventos.filter((e) => e !== 'push'), ['begin', 'rollback', 'begin', 'rollback', 'begin', 'commit']);
  // Las esperas son 50 ms por intento más la variación (cero en la prueba).
  assert.deepEqual(esperas, [50, 100]);
  // Todos los intentos usaron el mismo T0: las tres fechas de pedido coinciden.
  assert.equal(new Set(almacen.llamadas.crearPedido.map(([datos]) => datos.fecha_pedido.getTime())).size, 1);
  // El reloj solo se leyó dos veces: la verificación y el T0 único.
  assert.equal(reloj.lecturas, 2);
  // Solo el intento confirmado dejó filas.
  assert.deepEqual([almacen.confirmado.pedidos.length, almacen.confirmado.pagos.length, almacen.confirmado.notificaciones.length], [1, 1, 2]);
});

// Caso de prueba: errores crudos de MySQL 1213 y 1205 al cerrar también se reintentan.
test('errores crudos de MySQL 1213 y 1205 al cerrar también se reintentan', async () => {
  // El cierre falla con un interbloqueo y luego con una espera agotada.
  const almacen = crearAlmacen({ fallosCierre: [errorMysql(1213), errorMysql(1205), null] });
  // Monta el servicio.
  const { servicio, esperas } = montar({ almacen });
  // Registra.
  assert.equal((await servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')).idempotente, false);
  // Hubo dos esperas.
  assert.equal(esperas.length, 2);
  // Un solo pedido confirmado.
  assert.equal(almacen.confirmado.pedidos.length, 1);
});

// Caso de prueba: agotados los reintentos: 503 conflicto_concurrencia con espera sugerida y sin filas parciales.
test('agotados los reintentos: 503 conflicto_concurrencia con espera sugerida y sin filas parciales', async () => {
  // Fallan los tres intentos permitidos.
  const almacen = crearAlmacen({ fallos: { crearPago: [errorRepo('interbloqueo'), errorRepo('interbloqueo'), errorRepo('espera_bloqueo')] } });
  // Monta el servicio con el máximo provisional de 3.
  const { servicio, esperas } = montar({ almacen });
  // Registra.
  const error = await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7'));
  // Responde 503 con el código del contrato.
  esperarError(error, 503, 'conflicto_concurrencia');
  // Sugiere esperar un segundo.
  assert.equal(error.retryAfter, 1);
  // Hubo exactamente tres intentos y dos esperas.
  assert.deepEqual([almacen.eventos.filter((e) => e === 'begin').length, esperas.length], [3, 2]);
  // Antes de responder se repitió la búsqueda por código.
  assert.equal(almacen.llamadas.buscarPorCodigo.length, 2);
  // No quedó nada.
  sinEscrituras(almacen);
});

// Caso de prueba: el máximo de intentos es configurable: con 1 no se reintenta ni se espera.
test('el máximo de intentos es configurable: con 1 no se reintenta ni se espera', async () => {
  // Un interbloqueo y un solo intento permitido.
  const almacen = crearAlmacen({ fallos: { crearPago: [errorRepo('interbloqueo')] } });
  // Monta el servicio con máximo 1.
  const { servicio, esperas } = montar({ almacen, maximoIntentos: 1 });
  // Responde 503 de concurrencia.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 503, 'conflicto_concurrencia');
  // Un intento y ninguna espera.
  assert.deepEqual([almacen.eventos.filter((e) => e === 'begin').length, esperas.length], [1, 0]);
});

// Caso de prueba: agotados los reintentos, si otra solicitud creó el pedido entretanto, la re-búsqueda responde 200.
test('agotados los reintentos, si otra solicitud creó el pedido entretanto, la re-búsqueda responde 200', async () => {
  // Siempre hay interbloqueo; en el último intento aparece el pedido ganador.
  const almacen = crearAlmacen({ fallos: { crearPago: [errorRepo('interbloqueo'), errorRepo('interbloqueo'), errorRepo('interbloqueo')] } });
  // Siembra el pedido tras el tercer intento descartado.
  const original = almacen.enTransaccion;
  // Envuelve la transacción para sembrar el ganador al terminar el tercer intento.
  let intentos = 0;
  // Sustituto de la transacción.
  const enTransaccion = async (trabajo) => { intentos += 1; try { return await original(trabajo); } finally { if (intentos === 3) sembrarPedido(almacen, { codigo: CODIGO }); } };
  // Compone el servicio con la transacción envuelta.
  const servicio = crearPedidoService({ configuracion: CONFIGURACION, repositorio: almacen.repositorio, enTransaccion, ahoraSegundos: () => INICIO, verificarEdad: edadVerificada, esperar: async () => {}, aleatorio: () => 0 });
  // Registra.
  const resultado = await servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7');
  // Responde por la resolución de idempotencia.
  assert.deepEqual([resultado.idempotente, resultado.pedido.id_pedido], [true, '900']);
});

// Caso de prueba: campos desconocidos o mal formados responden 400 sin consultar la base.
test('campos desconocidos o mal formados responden 400 sin consultar la base', async () => {
  // Monta el servicio.
  const { servicio, almacen } = montar();
  // Token válido para construir los cuerpos.
  const { token } = emitirCotizacion();
  // Cuerpos inválidos.
  const invalidos = [
    // El cliente intenta aportar el titular.
    cuerpoPedido(token, '26.00', { id_usuario: '99' }),
    // El cliente intenta aportar una clave de idempotencia (DP-37 = U1).
    cuerpoPedido(token, '26.00', { clave_idempotencia: 'abc' }),
    // El cliente intenta aportar líneas, precios o un total esperado.
    cuerpoPedido(token, '26.00', { detalles: [] }),
    // Total esperado en lugar del total cotizado.
    { cotizacion: token, total_esperado: '26.00', metodo_pago: 'efectivo' },
    // Falta el método de pago.
    { cotizacion: token, total_cotizado: '26.00' },
    // Método de pago fuera del ENUM.
    cuerpoPedido(token, '26.00', { metodo_pago: 'tarjeta' }),
    // Total con formato inválido.
    cuerpoPedido(token, '26.5.0'),
    // Total numérico en lugar de texto.
    cuerpoPedido(token, 26),
    // Observaciones no textuales.
    cuerpoPedido(token, '26.00', { observaciones: 5 }),
    // Observaciones demasiado largas.
    cuerpoPedido(token, '26.00', { observaciones: 'a'.repeat(501) }),
    // Observaciones con carácter de control.
    cuerpoPedido(token, '26.00', { observaciones: 'a\u0000b' }),
    // Dirección con formato inválido.
    cuerpoPedido(token, '26.00', { id_direccion: '0' }),
    // Cuerpo que no es un objeto.
    null,
    // Lista en lugar de objeto.
    [],
    // Token no textual.
    cuerpoPedido(5)
  ];
  // Cada uno responde 400.
  for (const cuerpo of invalidos) esperarError(await rechazo(servicio.registrar(cuerpo, '7')), 400, 'entrada_invalida');
  // Nunca se consultó la base ni se abrió una transacción.
  assert.deepEqual([almacen.llamadas.buscarPorCodigo, almacen.eventos], [undefined, []]);
});

// Caso de prueba: domicilio: una cotización de domicilio responde 409 cobertura_no_configurada y id_direccion con retiro responde 400.
test('domicilio: una cotización de domicilio responde 409 cobertura_no_configurada y id_direccion con retiro responde 400', async () => {
  // Monta el servicio.
  const { servicio, almacen } = montar();
  // Cotización de domicilio, con dirección dentro de la carga firmada.
  const domicilio = emitirCotizacion({ modalidad_entrega: 'domicilio', id_direccion: '5' });
  // La cobertura sigue pendiente de definir: no se inventa el polígono.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(domicilio.token, domicilio.total, { id_direccion: '5' }), '7')), 409, 'cobertura_no_configurada');
  // Con retiro no se admite id_direccion.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token, '26.00', { id_direccion: '5' }), '7')), 400, 'entrada_invalida');
  // No se escribió nada.
  sinEscrituras(almacen);
});

// Caso de prueba: configuración incompleta o débil: 503 no_disponible sin consultar la base.
test('configuración incompleta o débil: 503 no_disponible sin consultar la base', async () => {
  // Configuraciones defectuosas.
  const defectuosas = [
    // Vacía.
    {},
    // Sin clave de firma.
    { ...CONFIGURACION, clave: undefined },
    // Clave de firma demasiado corta.
    { ...CONFIGURACION, clave: Buffer.from('corta') },
    // Sin identificador de clave.
    { ...CONFIGURACION, kid: undefined },
    // Sin clave del código de pedido.
    { ...CONFIGURACION, clavePedidos: undefined },
    // Clave del código igual a la de firma.
    { ...CONFIGURACION, clavePedidos: CLAVE },
    // Sin tope de duración.
    { ...CONFIGURACION, topeSegundos: undefined }
  ];
  // Recorre cada configuración.
  for (const configuracion of defectuosas) {
    // Monta el servicio.
    const { servicio, almacen } = montar({ configuracion });
    // Responde 503.
    esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 503, 'no_disponible');
    // No se consultó nada.
    assert.equal(almacen.llamadas.buscarPorCodigo, undefined);
  }
});

// Caso de prueba: un reloj defectuoso falla cerrado con 503 y nada se escribe.
test('un reloj defectuoso falla cerrado con 503 y nada se escribe', async () => {
  // Monta el servicio con un reloj que devuelve un valor inválido.
  const almacen = crearAlmacen();
  // Servicio con reloj roto.
  const servicio = crearPedidoService({ configuracion: CONFIGURACION, repositorio: almacen.repositorio, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => 'ahora', verificarEdad: edadVerificada });
  // Responde 503.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 503, 'no_disponible');
  // No se escribió nada.
  sinEscrituras(almacen);
});

// Caso de prueba: una lectura fallida por código nunca equivale a «no existe»: responde 503.
test('una lectura fallida por código nunca equivale a «no existe»: responde 503', async () => {
  // La búsqueda por código lanza.
  const almacen = crearAlmacen({ fallos: { buscarPorCodigo: [errorRepo('lectura_fallida')] } });
  // Monta el servicio.
  const { servicio } = montar({ almacen });
  // Responde 503 y no crea el pedido.
  esperarError(await rechazo(servicio.registrar(cuerpoPedido(emitirCotizacion().token), '7')), 503, 'no_disponible');
  // No hubo transacción.
  assert.deepEqual(almacen.eventos, []);
});

// Caso de prueba: composición inválida: dependencias ausentes o mal tipadas lanzan TypeError.
test('composición inválida: dependencias ausentes o mal tipadas lanzan TypeError', () => {
  // Almacén para las dependencias válidas.
  const almacen = crearAlmacen();
  // Dependencias base.
  const base = { configuracion: CONFIGURACION, repositorio: almacen.repositorio, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => INICIO };
  // Sin argumentos.
  assert.throws(() => crearPedidoService(), TypeError);
  // Sin repositorio.
  assert.throws(() => crearPedidoService({ ...base, repositorio: undefined }), TypeError);
  // Repositorio incompleto.
  assert.throws(() => crearPedidoService({ ...base, repositorio: { buscarPorCodigo: () => null } }), TypeError);
  // Sin transacción.
  assert.throws(() => crearPedidoService({ ...base, enTransaccion: undefined }), TypeError);
  // Sin reloj.
  assert.throws(() => crearPedidoService({ ...base, ahoraSegundos: undefined }), TypeError);
  // Verificador de edad que no es función.
  assert.throws(() => crearPedidoService({ ...base, verificarEdad: 'si' }), TypeError);
  // Push que no es función.
  assert.throws(() => crearPedidoService({ ...base, notificarPush: 5 }), TypeError);
  // Máximos de intentos fuera de rango.
  for (const maximoIntentos of [0, 11, 1.5]) assert.throws(() => crearPedidoService({ ...base, maximoIntentos }), TypeError);
  // La composición mínima válida no lanza.
  assert.doesNotThrow(() => crearPedidoService(base));
});

// Caso de prueba: el servicio nunca registra el token ni las claves y su error no contiene datos de la solicitud.
test('el servicio nunca registra el token ni las claves y su error no contiene datos de la solicitud', async () => {
  // Acumula todo lo escrito en los registros durante la prueba.
  const registros = [];
  // Guarda las funciones originales.
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  // Sustituye cada función por un colector.
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  // Restaura al terminar.
  try {
    // Monta el servicio con una lectura rota.
    const { servicio } = montar({ almacen: crearAlmacen({ fallos: { crearPedido: [new Error(`INSERT ${CLAVE.toString('utf8')}`)] } }) });
    // Registra y captura el error.
    const { token } = emitirCotizacion();
    // Espera el rechazo.
    const error = await rechazo(servicio.registrar(cuerpoPedido(token, '26.00', { observaciones: 'dato-privado' }), '7'));
    // El error no contiene el token, la clave ni las observaciones.
    for (const texto of [token, CLAVE.toString('utf8'), CLAVE_PEDIDOS.toString('utf8'), 'dato-privado']) assert.equal(JSON.stringify({ m: error.message, d: error.detalle }).includes(texto), false);
  } finally {
    // Restaura los registros originales.
    Object.assign(console, originales);
  }
  // Nada de lo registrado contiene secretos.
  assert.equal(registros.length, 0);
});

// Caso de prueba: el teléfono válido de la prueba coincide con el formato nacional documentado.
test('el teléfono válido de la prueba coincide con el formato nacional documentado', () => {
  // El formato aceptado es móvil de 10 dígitos que empieza con 09.
  assert.match(TELEFONO_VALIDO, /^09[0-9]{8}$/);
});

function conStock(almacen, stocks, lecturas = [], fallo = null) {
  almacen.repositorio.leerStockProducto = async (idProducto, t) => {
    lecturas.push([idProducto, typeof t]);
    if (fallo !== null) throw fallo;
    return stocks.has(idProducto) ? stocks.get(idProducto) : null;
  };
  return lecturas;
}

test('stock al registrar: con existencias suficientes registra sin reservar ni descontar, y lee cada producto en orden ascendente dentro de la transacción', async () => {
  const { servicio, almacen } = montar();
  const stocks = new Map([['1', 2], ['2', 1]]);
  const lecturas = conStock(almacen, stocks);
  const resultado = await servicio.registrar(cuerpoPedido(emitirCotizacion().token, '26.00'), '7');
  assert.deepEqual([resultado.idempotente, resultado.pedido.estado, almacen.confirmado.pedidos.length], [false, 'pendiente', 1]);
  assert.deepEqual(lecturas, [['1', 'object'], ['2', 'object']]);
  assert.deepEqual([...stocks], [['1', 2], ['2', 1]]);
  assert.equal(almacen.llamadas.descontarStock, undefined);
});

test('stock al registrar: cantidad mayor que las existencias responde 409 stock_insuficiente sin escribir nada; producto sin inventario responde 409 producto_no_disponible', async () => {
  const corto = montar();
  conStock(corto.almacen, new Map([['1', 1], ['2', 50]]));
  esperarError(await rechazo(corto.servicio.registrar(cuerpoPedido(emitirCotizacion().token, '26.00'), '7')), 409, 'stock_insuficiente');
  sinEscrituras(corto.almacen);
  const sinInventario = montar();
  conStock(sinInventario.almacen, new Map([['1', 5]]));
  esperarError(await rechazo(sinInventario.servicio.registrar(cuerpoPedido(emitirCotizacion().token, '26.00'), '7')), 409, 'producto_no_disponible');
  sinEscrituras(sinInventario.almacen);
  const agotado = montar();
  conStock(agotado.almacen, new Map([['1', 0], ['2', 0]]));
  esperarError(await rechazo(agotado.servicio.registrar(cuerpoPedido(emitirCotizacion().token, '26.00'), '7')), 409, 'stock_insuficiente');
});

test('stock al registrar: el pedido ya registrado de la misma compra responde 200 idempotente aunque el stock haya bajado, y un fallo de lectura responde 503 sin escribir', async () => {
  const { servicio, almacen } = montar();
  const stocks = new Map([['1', 2], ['2', 1]]);
  const lecturas = conStock(almacen, stocks);
  const { token } = emitirCotizacion();
  assert.equal((await servicio.registrar(cuerpoPedido(token, '26.00'), '7')).idempotente, false);
  stocks.set('1', 0);
  stocks.set('2', 0);
  const antes = lecturas.length;
  const repetido = await servicio.registrar(cuerpoPedido(token, '26.00'), '7');
  assert.deepEqual([repetido.idempotente, lecturas.length, almacen.confirmado.pedidos.length], [true, antes, 1]);
  const falla = montar();
  conStock(falla.almacen, new Map(), [], new Error('SELECT secreto-interno'));
  const error = await rechazo(falla.servicio.registrar(cuerpoPedido(emitirCotizacion().token, '26.00'), '7'));
  esperarError(error, 503, 'no_disponible');
  assert.equal(JSON.stringify(error).includes('secreto'), false);
  sinEscrituras(falla.almacen);
});
