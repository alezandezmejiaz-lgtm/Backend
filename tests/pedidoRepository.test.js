// TSK-087 (E1). Pruebas del repositorio de pedidos con modelos dobles: columnas pedidas, bloqueo FOR SHARE, transacción obligatoria
// y clasificación de errores 1062/1213/1205 sin filtrar SQL. No usa Sequelize real ni base de datos.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Repositorio bajo prueba y su error.
import { crearPedidoRepository, ErrorPedidoRepository } from '../src/repositories/pedidoRepository.js';

// Crea un modelo doble que registra cada operación y responde con lo programado.
function modelo(respuestas = {}) {
  // Operaciones observadas.
  const llamadas = [];
  // Construye el modelo con las cuatro operaciones usadas.
  const doble = { llamadas };
  // Cada operación anota sus opciones y devuelve o lanza lo programado.
  for (const operacion of ['findOne', 'findAll', 'create']) {
    // Define la operación asíncrona.
    doble[operacion] = async (...argumentos) => {
      // Anota el nombre y los argumentos.
      llamadas.push({ operacion, argumentos });
      // Toma la respuesta programada, que puede ser una función.
      const respuesta = respuestas[operacion];
      // Una función calcula la respuesta con los argumentos.
      const valor = typeof respuesta === 'function' ? respuesta(...argumentos) : respuesta;
      // Un error programado se lanza.
      if (valor instanceof Error) throw valor;
      // Entrega el valor, o una fila con identificador para create.
      return valor === undefined && operacion === 'create' ? { id_pedido: 5 } : valor;
    };
  }
  // Entrega el doble.
  return doble;
}

// Transacción doble con el catálogo LOCK de Sequelize.
const TRANSACCION = Object.freeze({ LOCK: { SHARE: 'SHARE' }, id: 1 });

// Construye el repositorio con modelos dobles personalizables.
function montar(m = {}) {
  // Modelos con respuestas por defecto.
  const modelos = {
    // Pedidos.
    pedidoModel: m.pedido ?? modelo(), pedidoDetalleModel: m.detalle ?? modelo({ findAll: [] }), pagoModel: m.pago ?? modelo(), historialEstadoPedidoModel: m.historial ?? modelo(), notificacionModel: m.notificacion ?? modelo(), configuracionNegocioModel: m.configuracion ?? modelo(), auditoriaModel: m.auditoria ?? modelo(), usuarioModel: m.usuario ?? modelo({ findAll: [] }), rolModel: m.rol ?? {}, productoModel: m.producto ?? modelo(), categoriaModel: m.categoria ?? modelo()
  };
  // Entrega el repositorio y los modelos.
  return { repo: crearPedidoRepository(modelos), modelos };
}

// Error de MySQL con número y código.
const mysql = (errno, code) => Object.assign(new Error('SELECT secreto FROM usuarios'), { original: { errno, code, sqlMessage: 'detalle secreto' } });

// Caso de prueba: composición incompleta lanza TypeError sin describir lo recibido.
test('composición incompleta lanza TypeError sin describir lo recibido', () => {
  // Sin argumentos.
  assert.throws(() => crearPedidoRepository(), TypeError);
  // Sin el modelo de roles.
  const { modelos } = montar();
  // Quita roles.
  assert.throws(() => crearPedidoRepository({ ...modelos, rolModel: undefined }), TypeError);
  // Modelo sin create.
  assert.throws(() => crearPedidoRepository({ ...modelos, pagoModel: { findOne() {} } }), TypeError);
});

// Caso de prueba: buscarPorCodigo devuelve null sin fila y no usa transacción ni bloqueo.
test('buscarPorCodigo devuelve null sin fila y no usa transacción ni bloqueo', async () => {
  // Pedido inexistente.
  const pedido = modelo({ findOne: null });
  // Monta el repositorio.
  const { repo } = montar({ pedido });
  // No existe.
  assert.equal(await repo.buscarPorCodigo('PED-1'), null);
  // La lectura no pidió transacción ni bloqueo.
  const opciones = pedido.llamadas[0].argumentos[0];
  // Sin transaction ni lock.
  assert.deepEqual([opciones.transaction, opciones.lock, opciones.where], [undefined, undefined, { codigo: 'PED-1' }]);
});

// Caso de prueba: buscarPorCodigo entrega pedido, líneas y pago con ids como texto e importes de dos decimales.
test('buscarPorCodigo entrega pedido, líneas y pago con ids como texto e importes de dos decimales', async () => {
  // Fila del pedido tal como la devuelve MySQL.
  const fila = { id_pedido: 9, id_usuario: 7, id_direccion: null, codigo: 'C1', estado: 'pendiente', modalidad_entrega: 'retiro', subtotal: '26.00', costo_entrega: '0.00', total: '26', observaciones: null, fecha_pedido: new Date('2027-01-15T08:00:00Z') };
  // Monta el repositorio con líneas y pago.
  const { repo } = montar({ pedido: modelo({ findOne: fila }), detalle: modelo({ findAll: [{ id_producto: 1, cantidad: 2, precio_unitario: '10.5', subtotal: '21.00' }] }), pago: modelo({ findOne: { metodo: 'efectivo', estado: 'pendiente', monto: '26.00' } }) });
  // Lee.
  const resultado = await repo.buscarPorCodigo('C1');
  // Identificadores como texto.
  assert.deepEqual([resultado.id_pedido, resultado.id_usuario, resultado.id_direccion], ['9', '7', null]);
  // Importes con dos decimales.
  assert.deepEqual([resultado.total, resultado.detalles[0].precio_unitario], ['26.00', '10.50']);
  // Método de pago repetido en el nivel superior.
  assert.deepEqual([resultado.metodo_pago, resultado.pago], ['efectivo', { metodo: 'efectivo', estado: 'pendiente', monto: '26.00' }]);
});

// Caso de prueba: buscarPorCodigo falla cerrado ante filas inconsistentes, entradas inválidas o errores de lectura.
test('buscarPorCodigo falla cerrado ante filas inconsistentes, entradas inválidas o errores de lectura', async () => {
  // Fila de pedido válida.
  const fila = { id_pedido: 9, id_usuario: 7, id_direccion: null, codigo: 'C1', estado: 'pendiente', modalidad_entrega: 'retiro', subtotal: '26.00', costo_entrega: '0.00', total: '26.00', observaciones: null, fecha_pedido: new Date() };
  // Pedido sin pago.
  const sinPago = montar({ pedido: modelo({ findOne: fila }), detalle: modelo({ findAll: [{ id_producto: 1, cantidad: 1, precio_unitario: '1.00', subtotal: '1.00' }] }), pago: modelo({ findOne: null }) });
  // Es inconsistente.
  await assert.rejects(sinPago.repo.buscarPorCodigo('C1'), (e) => e.codigo === 'fila_inconsistente');
  // Pedido sin líneas.
  const sinLineas = montar({ pedido: modelo({ findOne: fila }), detalle: modelo({ findAll: [] }), pago: modelo({ findOne: { metodo: 'efectivo', estado: 'pendiente', monto: '1.00' } }) });
  // También.
  await assert.rejects(sinLineas.repo.buscarPorCodigo('C1'), (e) => e.codigo === 'fila_inconsistente');
  // Importe como número en lugar de texto.
  const importe = montar({ pedido: modelo({ findOne: { ...fila, total: 26 } }), detalle: modelo({ findAll: [{ id_producto: 1, cantidad: 1, precio_unitario: '1.00', subtotal: '1.00' }] }), pago: modelo({ findOne: { metodo: 'efectivo', estado: 'pendiente', monto: '1.00' } }) });
  // Inconsistente.
  await assert.rejects(importe.repo.buscarPorCodigo('C1'), (e) => e.codigo === 'fila_inconsistente');
  // Códigos inválidos.
  for (const codigo of ['', 'x'.repeat(41), 5, null]) await assert.rejects(montar().repo.buscarPorCodigo(codigo), (e) => e.codigo === 'entrada_invalida');
  // Un fallo de la base se sustituye por un error fijo sin SQL.
  const roto = montar({ pedido: modelo({ findOne: mysql(2006, 'PROTOCOL_CONNECTION_LOST') }) });
  // El error no contiene el mensaje original.
  await assert.rejects(roto.repo.buscarPorCodigo('C1'), (e) => e instanceof ErrorPedidoRepository && e.codigo === 'lectura_fallida' && !e.message.includes('secreto') && e.cause === undefined);
});

// Caso de prueba: leerTelefonoUsuario pide solo la columna telefono y valida el identificador.
test('leerTelefonoUsuario pide solo la columna telefono y valida el identificador', async () => {
  // Usuario con teléfono.
  const usuario = modelo({ findOne: { telefono: '0991234567' } });
  // Monta el repositorio.
  const { repo } = montar({ usuario });
  // Lee.
  assert.equal(await repo.leerTelefonoUsuario('7'), '0991234567');
  // Solo se pidió la columna telefono, nunca el hash ni el correo.
  assert.deepEqual(usuario.llamadas[0].argumentos[0].attributes, ['telefono']);
  // Sin cuenta devuelve null.
  assert.equal(await montar({ usuario: modelo({ findOne: null }) }).repo.leerTelefonoUsuario('7'), null);
  // Un teléfono no textual se trata como ausente.
  assert.equal(await montar({ usuario: modelo({ findOne: { telefono: 5 } }) }).repo.leerTelefonoUsuario('7'), null);
  // Identificador inválido.
  await assert.rejects(repo.leerTelefonoUsuario('07'), (e) => e.codigo === 'entrada_invalida');
});

// Caso de prueba: leerConfiguracionNegocio no consulta datos_bancarios_json y elige la fila de menor id.
test('leerConfiguracionNegocio no consulta datos_bancarios_json y elige la fila de menor id', async () => {
  // Configuración con las tres columnas y una sensible que no debe salir.
  const configuracion = modelo({ findOne: { horarios_json: { a: 1 }, modalidades_json: { b: 2 }, metodos_pago_json: { c: 3 }, datos_bancarios_json: 'secreto' } });
  // Monta el repositorio.
  const { repo } = montar({ configuracion });
  // Lee.
  const fila = await repo.leerConfiguracionNegocio();
  // Solo entrega las tres columnas.
  assert.deepEqual(Object.keys(fila), ['horarios_json', 'modalidades_json', 'metodos_pago_json']);
  // No pidió la columna sensible.
  assert.equal(configuracion.llamadas[0].argumentos[0].attributes.includes('datos_bancarios_json'), false);
  // Ordena por id ascendente para una elección estable.
  assert.deepEqual(configuracion.llamadas[0].argumentos[0].order, [['id_configuracion', 'ASC']]);
  // Sin fila devuelve null.
  assert.equal(await montar({ configuracion: modelo({ findOne: null }) }).repo.leerConfiguracionNegocio(), null);
});

// Caso de prueba: bloquearProductoActivo usa FOR SHARE con la transacción y nunca pide el precio.
test('bloquearProductoActivo usa FOR SHARE con la transacción y nunca pide el precio', async () => {
  // Producto activo y categoría activa.
  const producto = modelo({ findOne: { id_producto: 3, id_categoria: 2 } });
  // Categoría activa.
  const categoria = modelo({ findOne: { id_categoria: 2 } });
  // Monta el repositorio.
  const { repo } = montar({ producto, categoria });
  // El producto está disponible.
  assert.equal(await repo.bloquearProductoActivo('3', TRANSACCION), true);
  // Opciones de la lectura del producto.
  const opciones = producto.llamadas[0].argumentos[0];
  // Bloqueo compartido dentro de la transacción y filtro por activo.
  assert.deepEqual([opciones.lock, opciones.transaction, opciones.where], ['SHARE', TRANSACCION, { id_producto: '3', activo: true }]);
  // No se pide el precio.
  assert.equal(opciones.attributes.includes('precio'), false);
  // Producto inexistente o inactivo.
  assert.equal(await montar({ producto: modelo({ findOne: null }) }).repo.bloquearProductoActivo('3', TRANSACCION), false);
  // Categoría inactiva.
  assert.equal(await montar({ producto, categoria: modelo({ findOne: null }) }).repo.bloquearProductoActivo('3', TRANSACCION), false);
  // Sin transacción se rechaza.
  await assert.rejects(repo.bloquearProductoActivo('3', undefined), (e) => e.codigo === 'transaccion_requerida');
  // Identificador inválido.
  await assert.rejects(repo.bloquearProductoActivo('abc', TRANSACCION), (e) => e.codigo === 'entrada_invalida');
});

// Caso de prueba: listarAdministradoresActivos filtra por cuenta activa y rol Administrador dentro de la transacción.
test('listarAdministradoresActivos filtra por cuenta activa y rol Administrador dentro de la transacción', async () => {
  // Dos administradores.
  const usuario = modelo({ findAll: [{ id_usuario: 10 }, { id_usuario: 11 }] });
  // Rol doble como referencia.
  const rol = { nombre: 'rol-doble' };
  // Monta el repositorio.
  const { repo } = montar({ usuario, rol });
  // Lista.
  assert.deepEqual(await repo.listarAdministradoresActivos(TRANSACCION), ['10', '11']);
  // Opciones de la consulta.
  const opciones = usuario.llamadas[0].argumentos[0];
  // Filtra por estado activo y por el rol exacto.
  assert.deepEqual([opciones.where, opciones.include[0].where, opciones.include[0].as, opciones.include[0].required, opciones.transaction], [{ estado: 'activo' }, { nombre: 'Administrador' }, 'rol', true, TRANSACCION]);
  // Sin transacción se rechaza.
  await assert.rejects(repo.listarAdministradoresActivos(), (e) => e.codigo === 'transaccion_requerida');
});

// Caso de prueba: las escrituras exigen transacción, usan columnas explícitas y reciben los datos recibidos.
test('las escrituras exigen transacción, usan columnas explícitas y reciben los datos recibidos', async () => {
  // Modelos que registran sus llamadas.
  const modelos = { pedido: modelo(), detalle: modelo(), pago: modelo(), historial: modelo(), notificacion: modelo(), auditoria: modelo() };
  // Monta el repositorio.
  const { repo } = montar(modelos);
  // Crea el pedido y obtiene el identificador como texto.
  assert.equal(await repo.crearPedido({ codigo: 'C1' }, TRANSACCION), '5');
  // Crea líneas, pago, historial, auditoría y notificaciones.
  await repo.crearDetalles([{ id_pedido: '5' }, { id_pedido: '5' }], TRANSACCION);
  // Pago.
  await repo.crearPago({ id_pedido: '5' }, TRANSACCION);
  // Historial.
  await repo.crearHistorial({ id_pedido: '5' }, TRANSACCION);
  // Auditoría.
  await repo.crearAuditoria({ accion: 'x' }, TRANSACCION);
  // Notificaciones.
  await repo.crearNotificaciones([{ id_usuario: '10' }], TRANSACCION);
  // Cada create recibió la transacción y una lista explícita de campos.
  for (const [nombre, m] of Object.entries(modelos)) {
    // Todas las llamadas.
    for (const { argumentos } of m.llamadas) assert.deepEqual([argumentos[1].transaction, Array.isArray(argumentos[1].fields)], [TRANSACCION, true], nombre);
  }
  // Se insertaron dos líneas.
  assert.equal(modelos.detalle.llamadas.length, 2);
  // El pedido no puede escribir columnas fuera del esquema: la lista es la del SQL.
  assert.deepEqual(modelos.pedido.llamadas[0].argumentos[1].fields, ['id_usuario', 'id_direccion', 'codigo', 'estado', 'modalidad_entrega', 'subtotal', 'costo_entrega', 'total', 'observaciones', 'fecha_pedido', 'created_at', 'updated_at']);
  // El pago nunca escribe id_venta ni referencia.
  assert.deepEqual(modelos.pago.llamadas[0].argumentos[1].fields, ['id_pedido', 'metodo', 'monto', 'estado', 'created_at', 'updated_at']);
  // Sin transacción, ninguna escritura se ejecuta.
  for (const escribir of [() => repo.crearPedido({}), () => repo.crearDetalles([]), () => repo.crearPago({}), () => repo.crearHistorial({}), () => repo.crearAuditoria({}), () => repo.crearNotificaciones([])]) await assert.rejects(escribir(), (e) => e.codigo === 'transaccion_requerida');
});

// Caso de prueba: clasificación de errores: 1062 solo en crearPedido; 1213 y 1205 siempre; el resto es escritura_fallida.
test('clasificación de errores: 1062 solo en crearPedido; 1213 y 1205 siempre; el resto es escritura_fallida', async () => {
  // Función que monta un repositorio donde create lanza el error dado.
  const con = (error, clave) => montar({ [clave]: modelo({ create: error }) }).repo;
  // Clave duplicada al insertar el pedido.
  await assert.rejects(con(mysql(1062, 'ER_DUP_ENTRY'), 'pedido').crearPedido({}, TRANSACCION), (e) => e.codigo === 'codigo_duplicado');
  // La misma clave duplicada en otra tabla no se confunde con el árbitro del código.
  await assert.rejects(con(mysql(1062, 'ER_DUP_ENTRY'), 'pago').crearPago({}, TRANSACCION), (e) => e.codigo === 'escritura_fallida');
  // Interbloqueo por número y por código textual.
  await assert.rejects(con(mysql(1213), 'pago').crearPago({}, TRANSACCION), (e) => e.codigo === 'interbloqueo');
  // Código textual.
  await assert.rejects(con(mysql(undefined, 'ER_LOCK_DEADLOCK'), 'historial').crearHistorial({}, TRANSACCION), (e) => e.codigo === 'interbloqueo');
  // Espera de bloqueo agotada.
  await assert.rejects(con(mysql(1205), 'notificacion').crearNotificaciones([{}], TRANSACCION), (e) => e.codigo === 'espera_bloqueo');
  // Un interbloqueo durante el bloqueo FOR SHARE también se clasifica.
  await assert.rejects(montar({ producto: modelo({ findOne: mysql(1213) }) }).repo.bloquearProductoActivo('1', TRANSACCION), (e) => e.codigo === 'interbloqueo');
  // Otro error: código fijo y sin mensaje original ni causa.
  await assert.rejects(con(mysql(1048), 'auditoria').crearAuditoria({}, TRANSACCION), (e) => e.codigo === 'escritura_fallida' && !e.message.includes('secreto') && e.cause === undefined && e.original === undefined);
});
