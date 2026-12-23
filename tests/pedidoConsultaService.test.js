// TSK-091 (consultas). Pruebas del servicio de consulta de pedidos E2, E3, E6 y E7 con un repositorio doble en memoria. Sin base de datos.
// Cubre titularidad (propio, ajeno, inexistente), paginación y límites, orden, forma exacta de las respuestas, parámetros inválidos y datos que no deben salir.

// Aserciones estrictas de Node, que comparan sin conversiones implícitas.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Servicio bajo prueba.
import { crearPedidoConsultaService } from '../src/services/pedidoConsultaService.js';
// Error esperado del servicio.
import { ErrorPedido } from '../src/services/pedidoService.js';
// Validador de parámetros.
import { validarIdPedido, validarListado } from '../src/validators/pedidoConsultaValidator.js';
// Repositorio doble en memoria.
import { crearDatosConsulta, crearRepositorioConsulta } from './dobles/consultaDobles.js';

// Monta el servicio con un repositorio doble y devuelve lo observable.
function montar(opciones = {}) {
  // Repositorio doble con su bitácora.
  const doble = crearRepositorioConsulta(opciones);
  // Servicio real conectado al doble.
  const servicio = crearPedidoConsultaService({ repositorio: doble.repositorio });
  // Entrega ambos.
  return { servicio, ...doble };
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

// Caso de prueba: E2 paginación por defecto, orden y titularidad.
test('E2: lista solo los pedidos del titular con página 1, límite 20 y orden fecha DESC, id DESC', async () => {
  // Monta el servicio.
  const { servicio, llamadas } = montar();
  // Lista sin parámetros como titular 7.
  const r = await servicio.listarPropios({}, '7');
  // Veinte resúmenes y paginación del contrato.
  assert.deepEqual([r.datos.length, r.paginacion], [20, { pagina: 1, limite: 20, total: 25 }]);
  // Orden: fecha descendente y, en empate (pedidos 24 y 25), identificador descendente.
  assert.deepEqual(r.datos.map((p) => p.id_pedido), ['25', '24', '23', '22', '21', '20', '19', '18', '17', '16', '15', '14', '13', '12', '11', '10', '9', '8', '7', '6']);
  // Ningún pedido ajeno aparece: todos los códigos son del titular 7.
  assert.equal(r.datos.every((p) => Number(p.id_pedido) <= 25), true);
  // El titular se envió al repositorio desde la sesión.
  assert.equal(llamadas[0].argumentos[0].idUsuario, '7');
  // Segunda página con los cinco restantes.
  const dos = await servicio.listarPropios({ pagina: '2' }, '7');
  // Cinco filas y la misma paginación total.
  assert.deepEqual([dos.datos.map((p) => p.id_pedido), dos.paginacion], [['5', '4', '3', '2', '1'], { pagina: 2, limite: 20, total: 25 }]);
  // Una página fuera de rango devuelve una lista vacía y el total real.
  assert.deepEqual(await servicio.listarPropios({ pagina: '9' }, '7'), { datos: [], paginacion: { pagina: 9, limite: 20, total: 25 } });
});

// Caso de prueba: E2 forma exacta del resumen.
test('E2: cada resumen tiene exactamente id_pedido, codigo, estado, modalidad_entrega, total y fecha_pedido en ISO UTC', async () => {
  // Monta el servicio.
  const { servicio } = montar();
  // Lista una página pequeña.
  const r = await servicio.listarPropios({ limite: '2' }, '7');
  // Claves exactas del resumen y de la respuesta.
  assert.deepEqual([Object.keys(r), Object.keys(r.datos[0])], [['datos', 'paginacion'], ['id_pedido', 'codigo', 'estado', 'modalidad_entrega', 'total', 'fecha_pedido']]);
  // Valores de formato: texto, importe de dos decimales y fecha ISO.
  assert.deepEqual(r.datos[0], { id_pedido: '25', codigo: 'PED-0025', estado: 'pendiente', modalidad_entrega: 'retiro', total: '26.00', fecha_pedido: '2027-01-01T12:00:25.000Z' });
  // El resumen no revela el titular ni datos personales.
  assert.equal(JSON.stringify(r).includes('id_usuario'), false);
});

// Caso de prueba: E2 filtro por estado y límites.
test('E2: filtra por estado, acepta límites 1..100 y rechaza lo demás con 400', async () => {
  // Monta el servicio.
  const { servicio } = montar();
  // Filtro por estado confirmado.
  assert.deepEqual((await servicio.listarPropios({ estado: 'confirmado' }, '7')).datos.map((p) => p.id_pedido), ['3']);
  // Filtro por cancelado.
  assert.equal((await servicio.listarPropios({ estado: 'cancelado' }, '7')).paginacion.total, 1);
  // Límite mínimo y máximo.
  assert.equal((await servicio.listarPropios({ limite: '1' }, '7')).datos.length, 1);
  // Límite máximo.
  assert.deepEqual((await servicio.listarPropios({ limite: '100' }, '7')).paginacion, { pagina: 1, limite: 100, total: 25 });
  // Valores inválidos: fuera de rango, mal formados, con ceros iniciales o desmedidos.
  const invalidos = [{ limite: '0' }, { limite: '101' }, { limite: '-1' }, { limite: '1.5' }, { limite: 'abc' }, { limite: '1e2' }, { limite: '' }, { limite: '020' }, { pagina: '0' }, { pagina: '-1' }, { pagina: '1.5' }, { pagina: 'x' }, { pagina: '100001' }, { pagina: '9999999999' }, { estado: 'otro' }, { estado: '' }, { estado: 'PENDIENTE' }];
  // Cada uno responde 400.
  for (const consulta of invalidos) esperarError(await rechazo(servicio.listarPropios(consulta, '7')), 400, 'entrada_invalida');
  // El último número de página permitido es válido.
  assert.equal((await servicio.listarPropios({ pagina: '100000' }, '7')).datos.length, 0);
});

// Caso de prueba: E2 parámetros no documentados.
test('E2: un parámetro no documentado, repetido o anidado responde 400 y nunca llega al repositorio', async () => {
  // Monta el servicio.
  const { servicio, llamadas } = montar();
  // Parámetros que el titular no puede usar: el titular, la búsqueda del administrador y otros.
  const invalidos = [{ id_usuario: '8' }, { busqueda: 'Ana' }, { orden: 'asc' }, { estado: ['pendiente', 'cancelado'] }, { estado: { a: 'b' } }, { pagina: ['1', '2'] }, { limite: 5 }, { [Symbol('x')]: '1' }, [], 'texto', null];
  // Cada uno responde 400.
  for (const consulta of invalidos) esperarError(await rechazo(servicio.listarPropios(consulta, '7')), 400, 'entrada_invalida');
  // El repositorio nunca se consultó.
  assert.equal(llamadas.length, 0);
  // Una consulta indefinida equivale a sin parámetros.
  assert.equal((await servicio.listarPropios(undefined, '7')).paginacion.total, 25);
  // Un Proxy hostil se rechaza sin lanzar.
  esperarError(await rechazo(servicio.listarPropios(new Proxy({}, { ownKeys() { throw new Error('hostil'); } }), '7')), 400, 'entrada_invalida');
});

// Caso de prueba: E3 propio, forma exacta.
test('E3: el detalle propio trae líneas con nombre y precio histórico, pago e historial sin motivo ni actor', async () => {
  // Monta el servicio con un nombre de producto cambiado respecto al histórico.
  const { servicio } = montar();
  // Detalle del pedido 3 (confirmado) del titular 7.
  const { pedido } = await servicio.detallePropio('3', '7');
  // Claves exactas del pedido.
  assert.deepEqual(Object.keys(pedido), ['id_pedido', 'codigo', 'estado', 'modalidad_entrega', 'subtotal', 'costo_entrega', 'total', 'observaciones', 'fecha_pedido', 'detalles', 'pago', 'historial']);
  // Datos del pedido.
  assert.deepEqual([pedido.id_pedido, pedido.codigo, pedido.estado, pedido.total, pedido.observaciones], ['3', 'PED-0003', 'confirmado', '26.00', null]);
  // Líneas con nombre actual y precio unitario histórico.
  assert.deepEqual(pedido.detalles, [{ id_producto: '1', nombre: 'Vino ficticio', cantidad: 2, precio_unitario: '10.50', subtotal: '21.00' }, { id_producto: '2', nombre: 'Ron ficticio', cantidad: 1, precio_unitario: '5.00', subtotal: '5.00' }]);
  // Pago en efectivo pendiente.
  assert.deepEqual(pedido.pago, { metodo: 'efectivo', estado: 'pendiente', monto: '26.00' });
  // Historial con solo estados y fecha; sin motivo interno ni id del personal.
  assert.deepEqual(pedido.historial, [{ estado_anterior: null, estado_nuevo: 'pendiente', fecha_cambio: '2027-01-01T12:00:03.000Z' }, { estado_anterior: 'pendiente', estado_nuevo: 'confirmado', fecha_cambio: '2027-01-01T13:00:00.000Z' }]);
  // Nada del motivo interno ni del actor aparece en la respuesta.
  assert.equal(/motivo|id_usuario|interno/.test(JSON.stringify(pedido)), false);
  // Un pedido con observaciones las devuelve.
  assert.equal((await servicio.detallePropio('1', '7')).pedido.observaciones, 'sin hielo');
});

// Caso de prueba: E3 titularidad.
test('E3: un pedido ajeno responde exactamente igual que uno inexistente: 404 no_encontrado', async () => {
  // Monta el servicio.
  const { servicio, llamadas } = montar();
  // Pedido 26 existe pero es del titular 8.
  const ajeno = await rechazo(servicio.detallePropio('26', '7'));
  // Pedido que no existe.
  const inexistente = await rechazo(servicio.detallePropio('999', '7'));
  // Ambos son 404 con el mismo código y la misma forma.
  esperarError(ajeno, 404, 'no_encontrado');
  // Igual que el inexistente.
  esperarError(inexistente, 404, 'no_encontrado');
  // No difieren en detalle ni en espera sugerida.
  assert.deepEqual([ajeno.detalle, ajeno.retryAfter], [inexistente.detalle, inexistente.retryAfter]);
  // Con un ajeno no se leyeron líneas, pago ni historial: la titularidad se aplicó en la primera consulta.
  assert.deepEqual(llamadas.map((l) => l.nombre), ['leerPedido', 'leerPedido']);
  // La consulta de titularidad incluyó el titular de la sesión.
  assert.deepEqual(llamadas[0].argumentos[0], { idPedido: '26', idUsuario: '7' });
  // El titular 8 sí ve su propio pedido 26.
  assert.equal((await servicio.detallePropio('26', '8')).pedido.id_pedido, '26');
});

// Caso de prueba: E3 identificadores inválidos y actor inválido.
test('E3 y E2: identificador de ruta inválido responde 400 y un actor de sesión inválido responde 401', async () => {
  // Monta el servicio.
  const { servicio, llamadas } = montar();
  // Identificadores inválidos.
  for (const id of ['abc', '0', '05', '-1', '1.5', '', ' 1', '1'.repeat(20), '9223372036854775808', 5, null, undefined]) esperarError(await rechazo(servicio.detallePropio(id, '7')), 400, 'entrada_invalida');
  // No se consultó el repositorio.
  assert.equal(llamadas.length, 0);
  // Actor inválido en E3 y E2.
  for (const actor of ['07', 'x', 7, undefined]) {
    // E3.
    esperarError(await rechazo(servicio.detallePropio('1', actor)), 401, 'sesion_no_valida');
    // E2.
    esperarError(await rechazo(servicio.listarPropios({}, actor)), 401, 'sesion_no_valida');
  }
  // El validador de identificador devuelve el texto o null.
  assert.deepEqual([validarIdPedido('12'), validarIdPedido('012')], ['12', null]);
});

// Caso de prueba: los detalles rechazan cualquier consulta no vacía en el servicio.
test('E3 y E7: una consulta con claves se rechaza con 400 antes de leer; vacía o ausente se acepta', async () => {
  // Monta el servicio.
  const { servicio, llamadas } = montar();
  // Consultas no vacías, con símbolo, lista o texto.
  const invalidas = [{ id_usuario: '8' }, { x: ['1', '2'] }, { x: { y: '1' } }, { [Symbol('x')]: '1' }, [], 'texto', null, new Proxy({}, { ownKeys() { throw new Error('hostil'); } })];
  // Cada una responde 400 en E3 y en E7.
  for (const consulta of invalidas) {
    // E3.
    esperarError(await rechazo(servicio.detallePropio('3', '7', consulta)), 400, 'entrada_invalida');
    // E7.
    esperarError(await rechazo(servicio.detalleAdmin('3', consulta)), 400, 'entrada_invalida');
  }
  // No se consultó el repositorio.
  assert.equal(llamadas.length, 0);
  // Una consulta vacía y una ausente se aceptan.
  assert.equal((await servicio.detallePropio('3', '7', {})).pedido.id_pedido, '3');
  // Ausente.
  assert.equal((await servicio.detalleAdmin('3', undefined)).pedido.id_pedido, '3');
  // El actor inválido se evalúa antes que la consulta (401 antes que 400).
  esperarError(await rechazo(servicio.detallePropio('3', '07', { x: '1' })), 401, 'sesion_no_valida');
});

// Caso de prueba: E6 lista administrativa.
test('E6: lista pedidos de todos los titulares con nombre del cliente y pago, paginación y filtro por estado', async () => {
  // Monta el servicio.
  const { servicio, llamadas } = montar();
  // Lista sin parámetros.
  const r = await servicio.listarAdmin({});
  // Veinte filas de un total de 27 pedidos.
  assert.deepEqual([r.datos.length, r.paginacion], [20, { pagina: 1, limite: 20, total: 27 }]);
  // El orden es fecha descendente: primero el pedido 27 del titular 8.
  assert.deepEqual(r.datos.slice(0, 3).map((p) => p.id_pedido), ['27', '26', '25']);
  // Forma exacta de cada fila: resumen, titular y pago (propuesta; el contrato solo fija {datos, paginacion}).
  assert.deepEqual(Object.keys(r.datos[0]), ['id_pedido', 'codigo', 'estado', 'modalidad_entrega', 'total', 'fecha_pedido', 'usuario', 'pago']);
  // El titular lleva id y nombre, sin teléfono ni correo.
  assert.deepEqual([r.datos[0].usuario, r.datos[2].usuario], [{ id_usuario: '8', nombre_completo: 'Beto Ficticio' }, { id_usuario: '7', nombre_completo: 'Ana Ficticia' }]);
  // El pago lleva método y estado.
  assert.deepEqual(r.datos[0].pago, { metodo: 'efectivo', estado: 'pendiente' });
  // No se pidió ningún filtro de titular.
  assert.equal(llamadas[0].argumentos[0].idUsuario, undefined);
  // Filtro por estado.
  assert.deepEqual((await servicio.listarAdmin({ estado: 'cancelado' })).datos.map((p) => p.id_pedido), ['4']);
  // Una lista vacía devuelve la paginación con total cero.
  assert.deepEqual(await servicio.listarAdmin({ estado: 'entregado' }), { datos: [], paginacion: { pagina: 1, limite: 20, total: 0 } });
});

// Caso de prueba: E6 búsqueda.
test('E6: busca por código exacto o por parte del nombre del cliente (3 a 100 caracteres) y rechaza el resto con 400', async () => {
  // Monta el servicio.
  const { servicio } = montar();
  // Código exacto.
  assert.deepEqual((await servicio.listarAdmin({ busqueda: 'PED-0005' })).datos.map((p) => p.id_pedido), ['5']);
  // Parte del nombre, sin distinguir mayúsculas.
  assert.equal((await servicio.listarAdmin({ busqueda: 'beto' })).paginacion.total, 2);
  // Con espacios en los extremos se recorta.
  assert.equal((await servicio.listarAdmin({ busqueda: '  Beto  ' })).paginacion.total, 2);
  // Sin coincidencias.
  assert.equal((await servicio.listarAdmin({ busqueda: 'zzz' })).paginacion.total, 0);
  // Un código parcial no coincide: el contrato pide código exacto.
  assert.equal((await servicio.listarAdmin({ busqueda: 'PED-000' })).paginacion.total, 0);
  // Longitudes y contenidos inválidos.
  for (const busqueda of ['ab', '  ab  ', '', 'a'.repeat(101), 'a\u0000b', 'a\nb', '\ud800ab']) esperarError(await rechazo(servicio.listarAdmin({ busqueda })), 400, 'entrada_invalida');
  // Los límites exactos de 3 y 100 caracteres son válidos.
  assert.equal((await servicio.listarAdmin({ busqueda: 'abc' })).paginacion.total, 0);
  // Cien caracteres.
  assert.equal((await servicio.listarAdmin({ busqueda: 'a'.repeat(100) })).paginacion.total, 0);
  // Parámetros no documentados.
  for (const consulta of [{ id_usuario: '7' }, { orden: 'asc' }, { busqueda: ['abc', 'def'] }]) esperarError(await rechazo(servicio.listarAdmin(consulta)), 400, 'entrada_invalida');
  // Límite máximo del contrato también en E6.
  esperarError(await rechazo(servicio.listarAdmin({ limite: '101' })), 400, 'entrada_invalida');
});

// Caso de prueba: E7 detalle administrativo.
test('E7: el detalle administrativo trae contacto, líneas, pago e historial completo con motivo y actor; sin correo ni hash', async () => {
  // Monta el servicio.
  const { servicio, llamadas } = montar();
  // Detalle del pedido 3 de otro titular, como administrador.
  const { pedido } = await servicio.detalleAdmin('3');
  // Claves exactas del pedido: el contacto y el historial completo, sin dirección (4.2.3).
  assert.deepEqual(Object.keys(pedido), ['id_pedido', 'codigo', 'estado', 'modalidad_entrega', 'subtotal', 'costo_entrega', 'total', 'observaciones', 'fecha_pedido', 'detalles', 'pago', 'usuario', 'historial']);
  // Contacto del titular con nombre y teléfono.
  assert.deepEqual(pedido.usuario, { id_usuario: '7', nombre_completo: 'Ana Ficticia', telefono: '0991234567' });
  // Líneas y pago.
  assert.deepEqual([pedido.detalles.length, pedido.pago], [2, { metodo: 'efectivo', estado: 'pendiente', monto: '26.00' }]);
  // Historial con motivo y actor.
  assert.deepEqual(pedido.historial[1], { estado_anterior: 'pendiente', estado_nuevo: 'confirmado', motivo: 'motivo interno del personal', id_usuario: '1', fecha_cambio: '2027-01-01T13:00:00.000Z' });
  // El alta registra al titular como actor y sin motivo.
  assert.deepEqual([pedido.historial[0].motivo, pedido.historial[0].id_usuario], [null, '7']);
  // No hay datos que el contrato excluye.
  assert.equal(/correo|password|fecha_nacimiento|datos_bancarios/.test(JSON.stringify(pedido)), false);
  // No se aplicó filtro de titular.
  assert.equal(llamadas[0].argumentos[0].idUsuario, undefined);
  // Un titular sin teléfono entrega null.
  assert.equal((await servicio.detalleAdmin('26')).pedido.usuario.telefono, null);
  // Inexistente.
  esperarError(await rechazo(servicio.detalleAdmin('999')), 404, 'no_encontrado');
  // Identificador inválido.
  for (const id of ['abc', '0', '05', undefined]) esperarError(await rechazo(servicio.detalleAdmin(id)), 400, 'entrada_invalida');
});

// Caso de prueba: fallos del repositorio.
test('un fallo de lectura o una fila inconsistente responde 503 no_disponible sin filtrar SQL', async () => {
  // Cada operación que puede fallar.
  for (const operacion of ['listarPedidos', 'leerPedido', 'leerDetalles', 'leerPago', 'leerHistorial', 'leerNombresProductos', 'leerContactoUsuario', 'leerPagos', 'leerNombresUsuarios']) {
    // Monta el servicio con ese fallo.
    const { servicio } = montar({ fallar: new Set([operacion]) });
    // Consultas que usan la operación.
    const intentos = [() => servicio.listarPropios({}, '7'), () => servicio.detallePropio('3', '7'), () => servicio.listarAdmin({}), () => servicio.detalleAdmin('3')];
    // Al menos una consulta la usa y responde 503 con código fijo.
    const errores = [];
    // Ejecuta cada consulta y recoge los errores.
    for (const intento of intentos) { try { await intento(); } catch (error) { errores.push(error); } }
    // Hubo al menos un fallo por operación.
    assert.equal(errores.length > 0, true, operacion);
    // Todos son 503 no_disponible y no contienen el mensaje interno.
    for (const error of errores) { esperarError(error, 503, 'no_disponible'); assert.equal(String(error.message).includes('secreto'), false); }
  }
  // Pedido sin pago: lectura inconsistente.
  const datos = crearDatosConsulta();
  // Elimina el pago del pedido 1.
  datos.pagos = datos.pagos.filter((p) => p.id_pedido !== '1');
  // Monta el servicio.
  const sinPago = montar({ datos });
  // Responde 503.
  esperarError(await rechazo(sinPago.servicio.detallePropio('1', '7')), 503, 'no_disponible');
  // Pedido sin líneas: lectura inconsistente.
  const sinLineas = crearDatosConsulta();
  // Elimina las líneas del pedido 1.
  sinLineas.detalles = sinLineas.detalles.filter((d) => d.id_pedido !== '1');
  // Responde 503.
  esperarError(await rechazo(montar({ datos: sinLineas }).servicio.detallePropio('1', '7')), 503, 'no_disponible');
  // Titular inexistente en el detalle administrativo.
  esperarError(await rechazo(montar({ usuarios: [] }).servicio.detalleAdmin('1')), 503, 'no_disponible');
  // Fecha inválida en la fila.
  esperarError(await rechazo(montar({ transformar: { pedido: (p) => ({ ...p, fecha_pedido: 'no-es-fecha' }) } }).servicio.detalleAdmin('1')), 503, 'no_disponible');
});

// Caso de prueba: el servicio solo lee.
test('el repositorio doble no ofrece escrituras y el servicio solo usa las nueve lecturas', async () => {
  // Monta el servicio y ejecuta las cuatro consultas.
  const { servicio, llamadas, repositorio } = montar();
  // E2, E3, E6 y E7.
  await servicio.listarPropios({}, '7');
  // E3.
  await servicio.detallePropio('1', '7');
  // E6.
  await servicio.listarAdmin({});
  // E7.
  await servicio.detalleAdmin('1');
  // Ningún método de escritura existe en el repositorio.
  assert.equal(Object.keys(repositorio).some((nombre) => /^(crear|actualizar|descontar|bloquear)/.test(nombre)), false);
  // Todas las llamadas son lecturas.
  assert.equal(llamadas.every((l) => /^(listar|leer)/.test(l.nombre)), true);
});

// Caso de prueba: validador y composición.
test('composición inválida lanza TypeError y el validador acepta los valores por defecto', () => {
  // Sin argumentos.
  assert.throws(() => crearPedidoConsultaService(), TypeError);
  // Repositorio incompleto.
  assert.throws(() => crearPedidoConsultaService({ repositorio: { listarPedidos: () => null } }), TypeError);
  // Sin parámetros se usan los valores por defecto del contrato.
  assert.deepEqual(validarListado({}), { pagina: 1, limite: 20 });
  // La búsqueda solo existe para el administrador.
  assert.equal(validarListado({ busqueda: 'abc' }), null);
  // Con el modo administrador se acepta y se recorta.
  assert.deepEqual(validarListado({ busqueda: ' abc ' }, { administrador: true }), { pagina: 1, limite: 20, busqueda: 'abc' });
});

function datosConFronteras() {
  const datos = crearDatosConsulta();
  const poner = (id, iso) => { datos.pedidos.find((p) => p.id_pedido === id).fecha_pedido = new Date(iso); };
  poner('1', '2027-01-01T04:59:59.999Z');
  poner('2', '2027-01-01T05:00:00.000Z');
  poner('3', '2027-01-02T04:59:59.999Z');
  poner('4', '2027-01-02T05:00:00.000Z');
  return datos;
}

test('E2 con desde y hasta: día de Ecuador inclusivo en ambos extremos, límites exactos y paginación', async () => {
  const { servicio, llamadas } = montar({ datos: datosConFronteras() });
  const dia = await servicio.listarPropios({ desde: '2027-01-01', hasta: '2027-01-01', limite: '100' }, '7');
  const ids = dia.datos.map((p) => p.id_pedido);
  assert.deepEqual([dia.paginacion.total, ids.includes('1'), ids.includes('4'), ids.includes('2'), ids.includes('3')], [23, false, false, true, true]);
  assert.deepEqual([llamadas[0].argumentos[0].desde, llamadas[0].argumentos[0].hasta, llamadas[0].argumentos[0].idUsuario], ['2027-01-01', '2027-01-01', '7']);
  assert.deepEqual((await servicio.listarPropios({ desde: '2027-01-02' }, '7')).datos.map((p) => p.id_pedido), ['4']);
  assert.deepEqual((await servicio.listarPropios({ hasta: '2026-12-31' }, '7')).datos.map((p) => p.id_pedido), ['1']);
  assert.deepEqual((await servicio.listarPropios({ desde: '2027-01-02', hasta: '2027-01-02' }, '7')).datos.map((p) => p.id_pedido), ['4']);
  assert.deepEqual((await servicio.listarPropios({ desde: '2027-02-01' }, '7')).paginacion, { pagina: 1, limite: 20, total: 0 });
  const pagina = await servicio.listarPropios({ desde: '2027-01-01', hasta: '2027-01-01', limite: '5', pagina: '2' }, '7');
  assert.deepEqual([pagina.datos.length, pagina.paginacion], [5, { pagina: 2, limite: 5, total: 23 }]);
});

test('E2 con fechas se combina con el estado y nunca altera la titularidad', async () => {
  const { servicio } = montar({ datos: datosConFronteras() });
  assert.deepEqual((await servicio.listarPropios({ estado: 'confirmado', desde: '2027-01-01', hasta: '2027-01-01' }, '7')).datos.map((p) => p.id_pedido), ['3']);
  assert.deepEqual((await servicio.listarPropios({ estado: 'cancelado', desde: '2027-01-01', hasta: '2027-01-01' }, '7')).datos, []);
  assert.deepEqual((await servicio.listarPropios({ estado: 'cancelado', desde: '2027-01-02' }, '7')).datos.map((p) => p.id_pedido), ['4']);
  const ajeno = await servicio.listarPropios({ desde: '2027-01-01', hasta: '2027-01-01' }, '8');
  assert.deepEqual(ajeno.datos.map((p) => p.id_pedido), ['27', '26']);
  assert.equal((await servicio.listarPropios({ desde: '2027-01-01', hasta: '2027-01-01', limite: '100' }, '8')).datos.some((p) => Number(p.id_pedido) <= 25), false);
});

test('E2 con fechas inválidas responde 400 entrada_invalida sin eco y sin consultar; el Administrador no admite desde ni hasta', async () => {
  const { servicio, llamadas } = montar();
  const invalidos = [{ desde: '' }, { desde: '2027-1-1' }, { desde: '27-01-01' }, { desde: '2027/01/01' }, { desde: '2027-01-01T00:00:00Z' }, { desde: '2027-01-01 ' }, { desde: '2027-02-30' }, { desde: '2027-13-01' }, { desde: '2027-00-10' }, { desde: '2027-01-00' }, { desde: '1999-12-31' }, { desde: '2101-01-01' }, { desde: 'ayer' }, { hasta: '2027-04-31' }, { hasta: 'x' }, { desde: '2027-01-02', hasta: '2027-01-01' }, { desde: ['2027-01-01', '2027-01-02'] }, { hasta: { a: 1 } }, { desde: '2027-01-01', rango: '1' }];
  for (const consulta of invalidos) esperarError(await rechazo(servicio.listarPropios(consulta, '7')), 400, 'entrada_invalida');
  assert.equal(llamadas.length, 0);
  assert.equal((await servicio.listarPropios({ desde: '2028-02-29', hasta: '2028-02-29' }, '7')).paginacion.total, 0);
  assert.deepEqual(validarListado({ desde: '2027-01-01', hasta: '2027-01-01' }), { pagina: 1, limite: 20, desde: '2027-01-01', hasta: '2027-01-01' });
  assert.equal(validarListado({ desde: '2027-01-01' }, { administrador: true }), null);
  assert.equal(validarListado({ hasta: '2027-01-01' }, { administrador: true }), null);
  esperarError(await rechazo(servicio.listarAdmin({ desde: '2027-01-01' })), 400, 'entrada_invalida');
});
