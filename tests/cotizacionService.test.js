// TSK-086 (E17). Pruebas del servicio de cotización con dobles: Q-05, Q-06, Q-09, Q-10, Q-16, Q-17, Q-18, Q-19 y Q-22. Sin base de datos.
// Claves y datos ficticios; la duración de 600 s es el valor PROVISIONAL de pruebas, no un valor definitivo.

// Aserciones estrictas de Node, que comparan sin conversiones implícitas.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Servicio bajo prueba.
import { crearCotizacionService } from '../src/services/cotizacionService.js';
// Gestor del token, para leer y manipular los tokens emitidos.
import { crearGestorToken } from '../src/utils/cotizacionToken.js';
// Derivación del código del pedido.
import { derivarCodigoPedido } from '../src/utils/codigoPedido.js';

// Clave ficticia de firma de cotizaciones.
const CLAVE = Buffer.from('clave-ficticia-de-cotizacion-0001-xx', 'utf8');
// Clave ficticia con la que se deriva el código del pedido.
const CLAVE_PEDIDOS = Buffer.from('clave-ficticia-del-codigo-pedido-001', 'utf8');
// Primer identificador de cotización que entregará el generador doble.
const ID_1 = 'AAAAAAAAAAAAAAAAAAAAAA';
// Segundo identificador de cotización del generador doble.
const ID_2 = 'BBBBBBBBBBBBBBBBBBBBBB';
// Tercer identificador de cotización del generador doble.
const ID_3 = 'CCCCCCCCCCCCCCCCCCCCCC';
// Instante inicial del reloj doble, en segundos UTC.
const INICIO = 1_800_000_000;

// Configuración completa y ficticia: duración provisional de 600 s y tope de 1800 s solo para pruebas.
const CONFIGURACION = Object.freeze({ clave: CLAVE, kid: 'k1', clavePedidos: CLAVE_PEDIDOS, duracionSegundos: 600, topeSegundos: 1800 });

// Catálogo ficticio que devuelve el repositorio doble.
function catalogo() {
  // Devuelve objetos nuevos para que ninguna prueba comparta estado.
  return [
    // Producto disponible de 10.50.
    { id_producto: '1', nombre: 'Vino ficticio', precio: '10.50', disponible: true },
    // Producto disponible de 5.00.
    { id_producto: '2', nombre: 'Ron ficticio', precio: '5.00', disponible: true },
    // Producto marcado sin existencias por el catálogo.
    { id_producto: '3', nombre: 'Licor ficticio', precio: '7.25', disponible: false }
  ];
}

// Monta el servicio con dobles y devuelve también lo que observa.
function montar({ configuracion = CONFIGURACION, productos = catalogo(), buscarPedido, ids = [ID_1, ID_2, ID_3], leer, existencias } = {}) {
  // Instante actual simulado.
  const reloj = { ahora: INICIO };
  // Llamadas observadas a las dependencias.
  const llamadas = { leer: [], buscar: [], existencias: [] };
  // Cola de identificadores que entrega el generador.
  const cola = [...ids];
  // Servicio real conectado a dobles.
  const servicio = crearCotizacionService({
    // Configuración recibida.
    configuracion,
    // Lectura doble: devuelve solo los productos pedidos que existen en el catálogo ficticio.
    leerProductosPorIds: leer ?? (async (pedidos) => { llamadas.leer.push(pedidos); return productos.filter((p) => pedidos.includes(p.id_producto)); }),
    // Lectura doble de existencias, solo si la prueba la entrega: puede ser un mapa o una función.
    leerExistenciasPorIds: existencias === undefined ? undefined : async (pedidos) => { llamadas.existencias.push(pedidos); return typeof existencias === 'function' ? existencias(pedidos) : existencias; },
    // Consulta doble del pedido por código, solo si la prueba la entrega.
    buscarPedidoPorCodigo: buscarPedido === undefined ? undefined : async (codigo) => { llamadas.buscar.push(codigo); return buscarPedido(codigo); },
    // Reloj doble en segundos.
    ahoraSegundos: () => reloj.ahora,
    // Generador doble de identificadores.
    generarIdCotizacion: () => cola.shift()
  });
  // Entrega el servicio y los observables.
  return { servicio, reloj, llamadas, cola, productos };
}

// Gestor con la misma clave para leer los tokens emitidos.
const gestor = () => crearGestorToken({ claves: { k1: CLAVE }, kidActivo: 'k1' });
// Cuerpo de retiro con dos líneas.
const cuerpo = (cambios = {}) => ({ modalidad_entrega: 'retiro', detalles: [{ id_producto: '1', cantidad: 2 }, { id_producto: '2', cantidad: 1 }], ...cambios });

test('Q-05 cotiza un retiro: importes exactos, vigencia, token de dos partes y una sola lectura', async () => {
  // Monta el servicio.
  const { servicio, llamadas } = montar();
  // Cotiza para el titular 7.
  const { cotizacion } = await servicio.cotizar(cuerpo(), '7');
  // El subtotal es 2 x 10.50 + 1 x 5.00, calculado en céntimos.
  assert.equal(cotizacion.subtotal, '26.00');
  // El retiro no tiene costo de entrega.
  assert.equal(cotizacion.costo_entrega, '0.00');
  // El total cotizado es el aceptado por el cliente.
  assert.equal(cotizacion.total_cotizado, '26.00');
  // El detalle lleva importes en texto de dos decimales.
  assert.deepEqual(cotizacion.detalles, [
    // Primera línea.
    { id_producto: '1', nombre: 'Vino ficticio', cantidad: 2, precio_unitario: '10.50', subtotal: '21.00' },
    // Segunda línea.
    { id_producto: '2', nombre: 'Ron ficticio', cantidad: 1, precio_unitario: '5.00', subtotal: '5.00' }
  ]);
  // La vigencia informada es la configurada.
  assert.equal(cotizacion.vigencia_segundos, 600);
  // La hora del servidor se informa en ISO-8601 UTC.
  assert.equal(cotizacion.hora_servidor, new Date(INICIO * 1000).toISOString());
  // La emisión coincide con la hora del servidor.
  assert.equal(cotizacion.emitida_en, cotizacion.hora_servidor);
  // El fin de vigencia es la emisión más 600 s.
  assert.equal(cotizacion.vigente_hasta, new Date((INICIO + 600) * 1000).toISOString());
  // La identidad es la generada por el servidor.
  assert.equal(cotizacion.id_cotizacion, ID_1);
  // Sin cotización anterior no hay identidad de compra.
  assert.equal('identidad_compra' in cotizacion, false);
  // Sin cotización anterior no hay cambios de precio.
  assert.equal('cambios_de_precio' in cotizacion, false);
  // Sin lectura de existencias y con todo disponible no hay avisos.
  assert.deepEqual(cotizacion.avisos, []);
  // El token tiene dos partes.
  assert.equal(cotizacion.token.split('.').length, 2);
  // Verifica el token con la misma clave y para el titular correcto.
  const { valido, carga } = gestor().verificar(cotizacion.token, { idUsuario: '7' });
  // El token verificado es válido.
  assert.equal(valido, true);
  // La carga fija la emisión, la caducidad y el total.
  assert.deepEqual([carga.iat, carga.exp, carga.total], [INICIO, INICIO + 600, '26.00']);
  // La carga fija los precios cotizados.
  assert.deepEqual(carga.lineas.map((l) => l.precio_unitario), ['10.50', '5.00']);
  // Se leyeron los productos una sola vez, con los identificadores pedidos.
  assert.deepEqual(llamadas.leer, [['1', '2']]);
});

test('Q-05 sin lectura de existencias, la marca de catálogo agotado solo genera un aviso', async () => {
  // Monta el servicio sin lectura de existencias.
  const { servicio } = montar();
  // Cotiza solo el producto 3, que el catálogo marca como no disponible.
  const { cotizacion } = await servicio.cotizar(cuerpo({ detalles: [{ id_producto: '3', cantidad: 1 }] }), '7');
  // Se emite igual: la cotización no reserva ni garantiza stock.
  assert.equal(cotizacion.total_cotizado, '7.25');
  // El aviso informa que no hay existencias.
  assert.deepEqual(cotizacion.avisos, [{ id_producto: '3', aviso: 'sin_existencias', disponible: 0 }]);
});

test('Q-05 con existencias reales avisa de stock cero y de cantidad superior a lo disponible sin bloquear', async () => {
  // Existencias ficticias: producto 1 con 1 unidad, producto 2 con 0 y producto 3 con 10.
  const existencias = new Map([['1', 1], ['2', 0], ['3', 10]]);
  // Monta el servicio con la lectura de existencias.
  const { servicio, llamadas } = montar({ existencias });
  // Pide 2 del producto 1 (hay 1), 1 del producto 2 (hay 0) y 4 del producto 3 (hay 10).
  const { cotizacion } = await servicio.cotizar(cuerpo({ detalles: [{ id_producto: '1', cantidad: 2 }, { id_producto: '2', cantidad: 1 }, { id_producto: '3', cantidad: 4 }] }), '7');
  // La cotización se emite igual, porque no garantiza disponibilidad: 21.00 + 5.00 + 29.00.
  assert.equal(cotizacion.total_cotizado, '55.00');
  // Los avisos informan cantidad superior a lo disponible y agotado; el producto 3 alcanza y no tiene aviso.
  assert.deepEqual(cotizacion.avisos, [
    // Pidió 2 y hay 1.
    { id_producto: '1', aviso: 'existencias_insuficientes', disponible: 1 },
    // Pidió 1 y hay 0.
    { id_producto: '2', aviso: 'sin_existencias', disponible: 0 }
  ]);
  // Las existencias se leyeron una sola vez, para los mismos productos, sin escribir nada.
  assert.deepEqual(llamadas.existencias, [['1', '2', '3']]);
});

test('Q-05 sin fila de inventario, con valor no entero o negativo equivale a cero unidades y la cantidad igual al stock no avisa', async () => {
  // Existencias ficticias: el producto 1 sin fila, el 2 con un valor negativo y el 3 con exactamente la cantidad pedida.
  const existencias = new Map([['2', -4], ['3', 4]]);
  // Monta el servicio con esas existencias.
  const { servicio } = montar({ existencias });
  // Pide una unidad del 1, una del 2 y cuatro del 3.
  const { cotizacion } = await servicio.cotizar(cuerpo({ detalles: [{ id_producto: '1', cantidad: 1 }, { id_producto: '2', cantidad: 1 }, { id_producto: '3', cantidad: 4 }] }), '7');
  // El 1 y el 2 se tratan como sin existencias; el 3 alcanza justo y no avisa.
  assert.deepEqual(cotizacion.avisos, [{ id_producto: '1', aviso: 'sin_existencias', disponible: 0 }, { id_producto: '2', aviso: 'sin_existencias', disponible: 0 }]);
});

test('Q-05 si la lectura de existencias falla o no devuelve un mapa responde 503 sin detalles', async () => {
  // La lectura lanza un error con datos internos.
  const falla = montar({ existencias: () => { throw new Error('SELECT secreto-interno'); } });
  // Se traduce a 503 sin propagar el mensaje.
  await assert.rejects(falla.servicio.cotizar(cuerpo(), '7'), (error) => error.estado === 503 && error.codigo === 'no_disponible' && !error.message.includes('secreto'));
  // La lectura devuelve algo que no es un mapa.
  const noMapa = montar({ existencias: () => ['1'] });
  // Se rechaza como indisponibilidad.
  await assert.rejects(noMapa.servicio.cotizar(cuerpo(), '7'), { estado: 503, codigo: 'no_disponible' });
});

test('Q-05 un producto inactivo u oculto sigue respondiendo 409 aunque se lean existencias', async () => {
  // Existencias abundantes para todos los productos.
  const existencias = new Map([['1', 100], ['2', 100], ['99', 100]]);
  // Monta el servicio con esas existencias.
  const { servicio, llamadas } = montar({ existencias });
  // El producto 99 no lo devuelve el repositorio de catálogo (inactivo, oculto o inexistente).
  await assert.rejects(servicio.cotizar(cuerpo({ detalles: [{ id_producto: '1', cantidad: 1 }, { id_producto: '99', cantidad: 1 }] }), '7'), { estado: 409, codigo: 'producto_no_disponible' });
  // No se leyeron existencias de una cotización que ya se rechazó.
  assert.equal(llamadas.existencias.length, 0);
});

test('Q-22 sin clave, sin duración o con configuración inválida responde 503 y no lee nada', async () => {
  // Configuraciones incompletas o inválidas, sin ningún valor por defecto.
  const malas = [
    // Sin configuración (null: un undefined activaría la configuración por defecto del doble de prueba).
    null,
    // Configuración vacía.
    {},
    // Sin clave.
    { ...CONFIGURACION, clave: undefined },
    // Clave corta.
    { ...CONFIGURACION, clave: Buffer.from('corta') },
    // Sin identificador de clave.
    { ...CONFIGURACION, kid: undefined },
    // Sin duración.
    { ...CONFIGURACION, duracionSegundos: undefined },
    // Duración cero.
    { ...CONFIGURACION, duracionSegundos: 0 },
    // Duración negativa.
    { ...CONFIGURACION, duracionSegundos: -5 },
    // Duración no entera.
    { ...CONFIGURACION, duracionSegundos: 600.5 },
    // Sin tope técnico.
    { ...CONFIGURACION, topeSegundos: undefined },
    // Duración mayor que el tope.
    { ...CONFIGURACION, duracionSegundos: 1801 }
  ];
  // Recorre cada configuración.
  for (const configuracion of malas) {
    // Monta el servicio con ella.
    const { servicio, llamadas } = montar({ configuracion });
    // Un cuerpo válido responde 503 con el código fijo.
    await assert.rejects(servicio.cotizar(cuerpo(), '7'), { estado: 503, codigo: 'no_disponible' });
    // Un cuerpo inválido también: la configuración se comprueba antes (D2a).
    await assert.rejects(servicio.cotizar({ id_usuario: '1' }, '7'), { estado: 503, codigo: 'no_disponible' });
    // No se leyó ningún producto.
    assert.equal(llamadas.leer.length, 0);
  }
});

test('Q-05 campos desconocidos, líneas repetidas y cantidades fuera de rango responden 400 sin leer datos', async () => {
  // Monta el servicio.
  const { servicio, llamadas } = montar();
  // Casos inválidos.
  const invalidos = [
    // Un id_usuario enviado por el cliente.
    cuerpo({ id_usuario: '1' }),
    // Líneas repetidas.
    cuerpo({ detalles: [{ id_producto: '1', cantidad: 1 }, { id_producto: '1', cantidad: 1 }] }),
    // Cantidad cero.
    cuerpo({ detalles: [{ id_producto: '1', cantidad: 0 }] }),
    // Cantidad excesiva.
    cuerpo({ detalles: [{ id_producto: '1', cantidad: 1000 }] }),
    // Cantidad no entera.
    cuerpo({ detalles: [{ id_producto: '1', cantidad: 1.5 }] }),
    // Sin líneas.
    cuerpo({ detalles: [] }),
    // Una cotización anterior que no es cadena.
    cuerpo({ cotizacion_anterior: 5 }),
    // Cuerpo ausente.
    undefined
  ];
  // Recorre los casos inválidos.
  for (const entrada of invalidos) {
    // Cada uno responde 400.
    await assert.rejects(servicio.cotizar(entrada, '7'), { estado: 400, codigo: 'entrada_invalida' });
  }
  // Nunca se llegó a la lectura de productos.
  assert.equal(llamadas.leer.length, 0);
});

test('Q-05 un titular inválido se rechaza como sesión no válida', async () => {
  // Monta el servicio.
  const { servicio } = montar();
  // Recorre titulares que no son un identificador canónico en texto.
  for (const titular of [undefined, '', '07', 7, null]) {
    // Cada uno responde 401.
    await assert.rejects(servicio.cotizar(cuerpo(), titular), { estado: 401, codigo: 'sesion_no_valida' });
  }
});

test('Q-05 un producto inexistente o inactivo responde 409 producto_no_disponible', async () => {
  // El catálogo doble no incluye el producto 99, como si estuviera inactivo.
  const { servicio } = montar();
  // Una línea con un producto que el repositorio no devuelve responde 409.
  await assert.rejects(servicio.cotizar(cuerpo({ detalles: [{ id_producto: '1', cantidad: 1 }, { id_producto: '99', cantidad: 1 }] }), '7'), { estado: 409, codigo: 'producto_no_disponible' });
});

test('Q-05 un total cero o fuera de DECIMAL(12,2) responde 422 total_no_valido', async () => {
  // Monta un servicio con un producto gratuito.
  const gratis = montar({ productos: [{ id_producto: '1', nombre: 'Muestra', precio: '0.00', disponible: true }] });
  // El total cero no se admite porque pagos.monto exige mayor que cero.
  await assert.rejects(gratis.servicio.cotizar(cuerpo({ detalles: [{ id_producto: '1', cantidad: 1 }] }), '7'), { estado: 422, codigo: 'total_no_valido' });
  // Monta un servicio con un producto de precio máximo.
  const grande = montar({ productos: [{ id_producto: '1', nombre: 'Lujo', precio: '9999999999.99', disponible: true }] });
  // Dos unidades superan el máximo de DECIMAL(12,2).
  await assert.rejects(grande.servicio.cotizar(cuerpo({ detalles: [{ id_producto: '1', cantidad: 2 }] }), '7'), { estado: 422, codigo: 'total_no_valido' });
});

test('Q-05 el domicilio responde 409 cobertura_no_configurada sin leer datos', async () => {
  // Monta el servicio.
  const { servicio, llamadas } = montar();
  // El polígono de cobertura de Junín no existe: se rechaza igual que el contrato.
  await assert.rejects(servicio.cotizar(cuerpo({ modalidad_entrega: 'domicilio', id_direccion: '5' }), '7'), { estado: 409, codigo: 'cobertura_no_configurada' });
  // No se leyó ningún producto.
  assert.equal(llamadas.leer.length, 0);
});

test('Q-05 un fallo de lectura, una respuesta inesperada o un precio ilegible responden 503 sin detalles', async () => {
  // Monta un servicio cuya lectura lanza un error con datos internos.
  const falla = montar({ leer: async () => { throw new Error('SELECT secreto-interno'); } });
  // Se traduce a 503 sin propagar el mensaje.
  await assert.rejects(falla.servicio.cotizar(cuerpo(), '7'), (error) => error.estado === 503 && error.codigo === 'no_disponible' && !error.message.includes('secreto'));
  // Monta un servicio cuya lectura no devuelve una lista.
  const noLista = montar({ leer: async () => null });
  // Se rechaza como indisponibilidad.
  await assert.rejects(noLista.servicio.cotizar(cuerpo(), '7'), { estado: 503 });
  // Monta un servicio con un precio ilegible.
  const ilegible = montar({ productos: [{ id_producto: '1', nombre: 'Raro', precio: 'abc', disponible: true }] });
  // Un precio ilegible es un fallo de datos.
  await assert.rejects(ilegible.servicio.cotizar(cuerpo({ detalles: [{ id_producto: '1', cantidad: 1 }] }), '7'), { estado: 503 });
});

test('Q-05 un reloj defectuoso o un generador defectuoso responden 503', async () => {
  // Servicio con un reloj que devuelve un valor no entero.
  const relojMalo = crearCotizacionService({ configuracion: CONFIGURACION, leerProductosPorIds: async () => catalogo(), ahoraSegundos: () => 'hoy' });
  // Un reloj defectuoso impide cotizar.
  await assert.rejects(relojMalo.cotizar(cuerpo(), '7'), { estado: 503 });
  // Servicio con un generador que devuelve una forma inválida.
  const generadorMalo = montar({ ids: ['corto'] });
  // Un identificador inválido impide cotizar.
  await assert.rejects(generadorMalo.servicio.cotizar(cuerpo(), '7'), { estado: 503 });
});

test('la construcción exige las dependencias de lectura y de reloj', () => {
  // Sin lectura de productos se rechaza.
  assert.throws(() => crearCotizacionService({ configuracion: CONFIGURACION, ahoraSegundos: () => 1 }), TypeError);
  // Sin reloj se rechaza.
  assert.throws(() => crearCotizacionService({ configuracion: CONFIGURACION, leerProductosPorIds: async () => [] }), TypeError);
  // Una búsqueda de pedido que no es función se rechaza.
  assert.throws(() => crearCotizacionService({ configuracion: CONFIGURACION, leerProductosPorIds: async () => [], ahoraSegundos: () => 1, buscarPedidoPorCodigo: 5 }), TypeError);
  // Una lectura de existencias que no es función se rechaza.
  assert.throws(() => crearCotizacionService({ configuracion: CONFIGURACION, leerProductosPorIds: async () => [], ahoraSegundos: () => 1, leerExistenciasPorIds: 5 }), TypeError);
  // Sin argumentos se rechaza.
  assert.throws(() => crearCotizacionService(), TypeError);
});

test('Q-06 y Q-16 re-cotizar la misma compra hereda id_cotizacion e informa los cambios de precio', async () => {
  // Monta el servicio con una búsqueda de pedido que no encuentra nada.
  const { servicio, cola } = montar({ buscarPedido: async () => null });
  // Primera cotización.
  const primera = (await servicio.cotizar(cuerpo(), '7')).cotizacion;
  // Se consumió un identificador de los tres.
  assert.equal(cola.length, 2);
  // Catálogo con el producto 1 más caro y el 2 más barato.
  const nuevoCatalogo = [{ id_producto: '1', nombre: 'Vino ficticio', precio: '12.00', disponible: true }, { id_producto: '2', nombre: 'Ron ficticio', precio: '4.50', disponible: true }];
  // Segundo servicio con esos precios vivos.
  const { servicio: segundoServicio } = montar({ buscarPedido: async () => null, productos: nuevoCatalogo });
  // Re-cotiza con las líneas invertidas y la cotización anterior.
  const segunda = (await segundoServicio.cotizar(cuerpo({ detalles: [{ id_producto: '2', cantidad: 1 }, { id_producto: '1', cantidad: 2 }], cotizacion_anterior: primera.token }), '7')).cotizacion;
  // Hereda la identidad de la compra.
  assert.equal(segunda.identidad_compra, 'heredada');
  // El identificador es el mismo.
  assert.equal(segunda.id_cotizacion, primera.id_cotizacion);
  // Los precios son los vigentes: 2 x 12.00 + 1 x 4.50.
  assert.equal(segunda.total_cotizado, '28.50');
  // El token es distinto.
  assert.notEqual(segunda.token, primera.token);
  // Informa los cambios de precio frente a la anterior (única comparación con el precio vivo).
  assert.deepEqual(segunda.cambios_de_precio, [
    // El producto 1 subió.
    { id_producto: '1', precio_anterior: '10.50', precio_nuevo: '12.00' },
    // El producto 2 bajó.
    { id_producto: '2', precio_anterior: '5.00', precio_nuevo: '4.50' }
  ]);
});

test('Q-16 sin cambios de precio la lista de cambios queda vacía y la identidad se hereda sin consumir el generador', async () => {
  // Monta el servicio.
  const { servicio, cola } = montar({ buscarPedido: async () => null });
  // Primera cotización.
  const primera = (await servicio.cotizar(cuerpo(), '7')).cotizacion;
  // Segunda con la misma compra.
  const segunda = (await servicio.cotizar(cuerpo({ cotizacion_anterior: primera.token }), '7')).cotizacion;
  // Mismos importes: sin cambios.
  assert.deepEqual(segunda.cambios_de_precio, []);
  // La identidad se hereda.
  assert.equal(segunda.identidad_compra, 'heredada');
  // El generador solo se usó una vez: la herencia no consume identificadores.
  assert.equal(cola.length, 2);
});

test('Q-16 si cambian cantidades o líneas la identidad es nueva', async () => {
  // Monta el servicio.
  const { servicio } = montar({ buscarPedido: async () => null });
  // Primera cotización.
  const primera = (await servicio.cotizar(cuerpo(), '7')).cotizacion;
  // Cambia una cantidad respecto de la anterior.
  const otraCantidad = (await servicio.cotizar(cuerpo({ detalles: [{ id_producto: '1', cantidad: 3 }, { id_producto: '2', cantidad: 1 }], cotizacion_anterior: primera.token }), '7')).cotizacion;
  // Es una compra nueva.
  assert.equal(otraCantidad.identidad_compra, 'nueva');
  // Con el siguiente identificador del generador.
  assert.equal(otraCantidad.id_cotizacion, ID_2);
  // Cambia el conjunto de líneas respecto de la anterior.
  const otraLinea = (await servicio.cotizar(cuerpo({ detalles: [{ id_producto: '1', cantidad: 2 }], cotizacion_anterior: primera.token }), '7')).cotizacion;
  // También es nueva.
  assert.equal(otraLinea.identidad_compra, 'nueva');
  // Con el tercer identificador.
  assert.equal(otraLinea.id_cotizacion, ID_3);
  // El producto que sigue en ambas cotizaciones no cambió de precio.
  assert.deepEqual(otraLinea.cambios_de_precio, []);
});

test('Q-17 una cotización anterior ya caducada se admite', async () => {
  // Monta el servicio con una búsqueda que no encuentra pedido.
  const { servicio, reloj } = montar({ buscarPedido: async () => null });
  // Cotiza.
  const primera = (await servicio.cotizar(cuerpo(), '7')).cotizacion;
  // Avanza el reloj hasta exp: exactamente en exp la cotización está caducada.
  reloj.ahora = INICIO + 600;
  // Se admite como anterior.
  const segunda = (await servicio.cotizar(cuerpo({ cotizacion_anterior: primera.token }), '7')).cotizacion;
  // Hereda la identidad.
  assert.equal(segunda.identidad_compra, 'heredada');
  // Emite una vigencia nueva a partir del instante actual.
  assert.equal(segunda.vigente_hasta, new Date((INICIO + 1200) * 1000).toISOString());
});

test('Q-22 una cotización anterior con firma válida pero duración mayor que el tope responde 422', async () => {
  // Servicio emisor con duración de 1200 s y tope de 1800 s, firmado con la misma clave.
  const emisor = crearCotizacionService({ configuracion: { ...CONFIGURACION, duracionSegundos: 1200, topeSegundos: 1800 }, leerProductosPorIds: async () => catalogo(), ahoraSegundos: () => INICIO, generarIdCotizacion: () => ID_1 });
  // Token íntegro cuya vigencia es de 1200 s.
  const largo = (await emisor.cotizar(cuerpo(), '7')).cotizacion.token;
  // El gestor confirma que la firma y la coherencia son válidas sin tope.
  assert.equal(gestor().verificar(largo, { idUsuario: '7' }).valido, true);
  // Servicio receptor con duración de 300 s y tope de 600 s.
  const receptor = montar({ configuracion: { ...CONFIGURACION, duracionSegundos: 300, topeSegundos: 600 }, buscarPedido: async () => null });
  // Una anterior cuya duración supera el tope se rechaza como inválida aunque la firma sea correcta.
  await assert.rejects(receptor.servicio.cotizar(cuerpo({ cotizacion_anterior: largo }), '7'), { estado: 422, codigo: 'cotizacion_invalida' });
  // Servicio emisor con duración igual al tope del receptor.
  const justo = crearCotizacionService({ configuracion: { ...CONFIGURACION, duracionSegundos: 600, topeSegundos: 600 }, leerProductosPorIds: async () => catalogo(), ahoraSegundos: () => INICIO, generarIdCotizacion: () => ID_1 });
  // Token cuya duración es exactamente el tope.
  const igual = (await justo.cotizar(cuerpo(), '7')).cotizacion.token;
  // Una duración igual al tope sí se admite.
  assert.equal((await receptor.servicio.cotizar(cuerpo({ cotizacion_anterior: igual }), '7')).cotizacion.identidad_compra, 'heredada');
});

test('Q-17 una cotización anterior vacía o excesiva responde 422 cotizacion_invalida y no 400', async () => {
  // Monta el servicio.
  const { servicio, llamadas } = montar({ buscarPedido: async () => null });
  // Recorre valores que son cadenas pero no pueden ser un token.
  for (const anterior of ['', 'a', 'a'.repeat(7000), 'a'.repeat(9000)]) {
    // Cada uno es estructuralmente válido y se rechaza como token inválido.
    await assert.rejects(servicio.cotizar(cuerpo({ cotizacion_anterior: anterior }), '7'), { estado: 422, codigo: 'cotizacion_invalida' });
  }
  // Ninguno llegó a consultar pedidos ni productos.
  assert.deepEqual([llamadas.buscar.length, llamadas.leer.length], [0, 0]);
});

test('Q-17 una cotización anterior inválida, ajena o manipulada responde 422 cotizacion_invalida', async () => {
  // Monta el servicio.
  const { servicio, llamadas } = montar({ buscarPedido: async () => null });
  // Cotización del titular 7.
  const { token } = (await servicio.cotizar(cuerpo(), '7')).cotizacion;
  // Separa las dos partes del token.
  const [parteCarga, parteFirma] = token.split('.');
  // Casos inválidos como pares de token y titular.
  const casos = [
    // Otro titular intenta usar el token del 7.
    [token, '8'],
    // Texto cualquiera.
    ['esto-no-es-un-token', '7'],
    // Token alterado en la carga.
    [`${parteCarga.slice(0, -2)}AA.${parteFirma}`, '7'],
    // Token de tres partes.
    [`cabecera.${token}`, '7'],
    // Token truncado.
    [token.slice(0, 20), '7']
  ];
  // Recorre los casos.
  for (const [anterior, titular] of casos) {
    // Todos responden con el mismo código, sin pista sobre la causa.
    await assert.rejects(servicio.cotizar(cuerpo({ cotizacion_anterior: anterior }), titular), { estado: 422, codigo: 'cotizacion_invalida' });
  }
  // Servicio cuyo reloj está adelantado respecto del de pruebas.
  const adelantado = crearCotizacionService({ configuracion: CONFIGURACION, leerProductosPorIds: async () => catalogo(), ahoraSegundos: () => INICIO + 5000, generarIdCotizacion: () => ID_1 });
  // Token emitido en INICIO + 5000.
  const tokenFuturo = (await adelantado.cotizar(cuerpo(), '7')).cotizacion.token;
  // Una anterior emitida en el futuro respecto del reloj del servidor se rechaza.
  await assert.rejects(servicio.cotizar(cuerpo({ cotizacion_anterior: tokenFuturo }), '7'), { estado: 422, codigo: 'cotizacion_invalida' });
  // Los rechazos ocurren antes de consultar pedidos.
  assert.equal(llamadas.buscar.length, 0);
});

test('Q-17 una cotización anterior firmada con otra clave responde 422', async () => {
  // Otra clave de firma ficticia.
  const claveAjena = Buffer.from('otra-clave-ficticia-cotizacion-0002!', 'utf8');
  // Servicio con esa otra clave.
  const otro = crearCotizacionService({ configuracion: { ...CONFIGURACION, clave: claveAjena }, leerProductosPorIds: async () => catalogo(), ahoraSegundos: () => INICIO, generarIdCotizacion: () => ID_1 });
  // Token ajeno a la clave del servicio bajo prueba.
  const ajeno = (await otro.cotizar(cuerpo(), '7')).cotizacion.token;
  // Servicio bajo prueba.
  const { servicio } = montar({ buscarPedido: async () => null });
  // La firma no valida.
  await assert.rejects(servicio.cotizar(cuerpo({ cotizacion_anterior: ajeno }), '7'), { estado: 422, codigo: 'cotizacion_invalida' });
});

test('Q-17 si ya existe el pedido de la compra anterior responde pedido_existente sin cotización nueva', async () => {
  // Fecha ficticia del pedido existente.
  const fecha = new Date('2026-12-17T15:00:00.000Z');
  // Código que corresponde a la cotización ID_1 del titular 7.
  const codigoEsperado = derivarCodigoPedido({ clave: CLAVE_PEDIDOS, idUsuario: '7', idCotizacion: ID_1 });
  // Búsqueda doble que solo conoce ese código, con la forma que entregará el repositorio real en el incremento 2.
  const buscar = async (codigo) => (codigo === codigoEsperado ? { id_pedido: '55', id_usuario: '7', codigo, estado: 'pendiente', total: '26.00', fecha_pedido: fecha } : null);
  // Monta el servicio.
  const { servicio, llamadas, cola } = montar({ buscarPedido: buscar });
  // Cotiza por primera vez.
  const primera = (await servicio.cotizar(cuerpo(), '7')).cotizacion;
  // Limpia las lecturas para observar solo la segunda solicitud.
  llamadas.leer.length = 0;
  // Re-cotiza con la anterior: el pedido ya existe.
  const resultado = await servicio.cotizar(cuerpo({ cotizacion_anterior: primera.token }), '7');
  // Responde solo con el resumen del pedido existente.
  assert.deepEqual(resultado, { pedido_existente: { id_pedido: '55', codigo: codigoEsperado, estado: 'pendiente', total: '26.00', fecha_pedido: fecha.toISOString() } });
  // Consultó el código derivado.
  assert.deepEqual(llamadas.buscar, [codigoEsperado]);
  // El código mide 40 caracteres.
  assert.equal(codigoEsperado.length, 40);
  // No leyó productos.
  assert.equal(llamadas.leer.length, 0);
  // No emitió una cotización nueva.
  assert.equal('cotizacion' in resultado, false);
  // No consumió identificadores.
  assert.equal(cola.length, 2);
});

test('Q-17 un pedido de otro titular o inexistente deja cotizar normalmente', async () => {
  // Monta un servicio cuya búsqueda devuelve un pedido de otro titular.
  const ajeno = montar({ buscarPedido: async (codigo) => ({ id_pedido: '55', id_usuario: '99', codigo, estado: 'pendiente', total: '26.00', fecha_pedido: new Date() }) });
  // Cotización del titular 7.
  const primera = (await ajeno.servicio.cotizar(cuerpo(), '7')).cotizacion;
  // Con la anterior, el pedido ajeno se trata como inexistente.
  const segunda = (await ajeno.servicio.cotizar(cuerpo({ cotizacion_anterior: primera.token }), '7')).cotizacion;
  // Se emite una cotización normal con identidad heredada.
  assert.equal(segunda.identidad_compra, 'heredada');
});

test('Q-17 la búsqueda de pedido que falla, devuelve basura o no está inyectada responde 503', async () => {
  // Servicio base cuya búsqueda no encuentra nada.
  const base = montar({ buscarPedido: async () => null });
  // Token anterior válido del titular 7.
  const { token } = (await base.servicio.cotizar(cuerpo(), '7')).cotizacion;
  // Servicio cuya búsqueda lanza un error con datos internos.
  const falla = montar({ buscarPedido: async () => { throw new Error('SELECT secreto-interno'); } });
  // El error se traduce a 503 sin propagar el mensaje.
  await assert.rejects(falla.servicio.cotizar(cuerpo({ cotizacion_anterior: token }), '7'), (error) => error.estado === 503 && !error.message.includes('secreto'));
  // Servicio cuya búsqueda devuelve una fila con un estado fuera del ENUM.
  const basura = montar({ buscarPedido: async (codigo) => ({ id_pedido: '1', id_usuario: '7', codigo, estado: 'inventado', total: '1.00', fecha_pedido: new Date() }) });
  // Una fila incoherente se rechaza como indisponibilidad.
  await assert.rejects(basura.servicio.cotizar(cuerpo({ cotizacion_anterior: token }), '7'), { estado: 503 });
  // Servicio cuya búsqueda devuelve un código distinto del derivado.
  const otroCodigo = montar({ buscarPedido: async () => ({ id_pedido: '1', id_usuario: '7', codigo: 'PED-otro', estado: 'pendiente', total: '1.00', fecha_pedido: new Date() }) });
  // Un código distinto se rechaza como indisponibilidad.
  await assert.rejects(otroCodigo.servicio.cotizar(cuerpo({ cotizacion_anterior: token }), '7'), { estado: 503 });
  // LIMITACIÓN DEL INCREMENTO 1: servicio sin la dependencia inyectada.
  const sinDependencia = montar();
  // Sin ella no se puede saber si ya existe el pedido y se falla cerrado.
  await assert.rejects(sinDependencia.servicio.cotizar(cuerpo({ cotizacion_anterior: token }), '7'), { estado: 503, codigo: 'no_disponible' });
  // Sin cotización anterior la dependencia no se necesita.
  assert.equal((await sinDependencia.servicio.cotizar(cuerpo(), '7')).cotizacion.token.split('.').length, 2);
  // Recorre claves de pedidos defectuosas: ausente, corta o igual a la de firma.
  for (const clavePedidos of [undefined, Buffer.from('corta'), CLAVE]) {
    // Monta con la clave de pedidos defectuosa.
    const sinClave = montar({ configuracion: { ...CONFIGURACION, clavePedidos }, buscarPedido: async () => null });
    // Con cotización anterior responde 503.
    await assert.rejects(sinClave.servicio.cotizar(cuerpo({ cotizacion_anterior: token }), '7'), { estado: 503 });
    // Sin cotización anterior cotiza normalmente.
    assert.equal((await sinClave.servicio.cotizar(cuerpo(), '7')).cotizacion.token.split('.').length, 2);
  }
});

test('Q-10 el token y la clave no aparecen en los registros ni en los mensajes de error', async () => {
  // Captura todo lo que se escriba en los registros del proceso.
  const registros = [];
  // Guarda las funciones originales de registro.
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  // Sustituye cada función por un colector.
  for (const nombre of Object.keys(originales)) {
    // El colector une los argumentos en un texto.
    console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  }
  // Restaura siempre los registros originales.
  try {
    // Monta el servicio y ejecuta caminos de éxito y de error.
    const { servicio } = montar({ buscarPedido: async () => null });
    // Camino de éxito.
    const { token } = (await servicio.cotizar(cuerpo(), '7')).cotizacion;
    // Acumula los mensajes de los errores.
    const mensajes = [];
    // Error por token manipulado: conserva solo el mensaje y el código.
    await servicio.cotizar(cuerpo({ cotizacion_anterior: `${token}x` }), '7').catch((error) => mensajes.push(error.message, error.codigo));
    // Error por cuerpo inválido: conserva solo el mensaje y el código.
    await servicio.cotizar({ id_usuario: '1' }, '7').catch((error) => mensajes.push(error.message, error.codigo));
    // Revisa los registros y los mensajes.
    for (const texto of [...registros, ...mensajes]) {
      // Ninguno contiene el token emitido.
      assert.equal(texto.includes(token), false);
      // Ninguno contiene la clave de firma.
      assert.equal(texto.includes(CLAVE.toString('utf8')), false);
      // Ninguno contiene la clave del código de pedido.
      assert.equal(texto.includes(CLAVE_PEDIDOS.toString('utf8')), false);
    }
  } finally {
    // Devuelve las funciones originales.
    Object.assign(console, originales);
  }
});

test('el titular sale del argumento de sesión y queda firmado en el token, no del cuerpo', async () => {
  // Monta el servicio.
  const { servicio } = montar();
  // Cotiza para el titular 42.
  const { token } = (await servicio.cotizar(cuerpo(), '42')).cotizacion;
  // El token está ligado a ese titular.
  assert.equal(gestor().verificar(token, { idUsuario: '42' }).valido, true);
  // No sirve para otro titular.
  assert.equal(gestor().verificar(token, { idUsuario: '7' }).valido, false);
});

test('Q-09 el servicio de cotización no tiene operaciones de escritura ni de pedido', () => {
  // Servicio construido con dobles.
  const { servicio } = montar();
  // Solo expone cotizar.
  assert.deepEqual(Object.keys(servicio), ['cotizar']);
  // El objeto está congelado.
  assert.equal(Object.isFrozen(servicio), true);
});

test('Q-05 el retiro cotiza sin costo de entrega y el costo de domicilio inválido es un error de composición', async () => {
  const { servicio } = montar();
  const { cotizacion } = await servicio.cotizar(cuerpo(), '7');
  assert.deepEqual([cotizacion.costo_entrega, cotizacion.subtotal, cotizacion.total_cotizado], ['0.00', '26.00', '26.00']);
  for (const costoEntregaDomicilio of ['0.00', '', 'x', 5, '1.234']) assert.throws(() => crearCotizacionService({ configuracion: CONFIGURACION, leerProductosPorIds: async () => [], ahoraSegundos: () => 1, costoEntregaDomicilio }), TypeError);
});
