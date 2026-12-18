// TSK-092. Pruebas del MODO PRUEBAS AISLADAS: guardas de arranque, doble ficticio de verificación de edad, integración con E1 y E8 y separación del launcher real.
// Sin base de datos ni red. Todos los datos son ficticios. El doble solo existe en scripts/pruebasAisladas.js y nunca en src/.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';
// Lectura de archivos fuente para comprobar la separación entre launchers.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
// Unión de rutas del repositorio.
import { join } from 'node:path';
// Conversión de la URL del módulo en ruta de archivo.
import { fileURLToPath } from 'node:url';
// Controlador MySQL, solo para construir una instancia sin conexión.
import mysql2 from 'mysql2';
// ORM, solo para construir una instancia sin conexión.
import { Sequelize } from 'sequelize';

// Guardas y doble bajo prueba.
import { AVISO_MODO_PRUEBAS, DESTINO_AISLADO, METODO_DOBLE, MOMENTOS_APROBABLES, NODE_ENV_EXIGIDO, VALOR_ACTIVACION, VARIABLE_ACTIVACION, VARIABLE_IDS_USUARIO, comprobarCondicionesArranque, crearVerificadorEdadDoble, esCorreoFicticio, leerIdsAutorizados } from '../scripts/pruebasAisladas.js';
// Arranque común: arranque, guardas y construcción de la composición.
import { DIALECTO_EXIGIDO, ESCUCHA_LOCAL, ErrorModoPruebasAisladas, OPCIONES_DIALECTO_PERMITIDAS, USUARIO_MYSQL, arrancarServidor, conexionPuedeAlterarDestino, construirOpcionesComposicion, exigirGuardasVerificadorEdad, exigirServidorConectado, gestorDivergente, obtenerDestinoDeInstancia, obtenerDestinoPrevio } from '../scripts/arranqueServidor.js';
// Opciones reales de conexión del Backend, para construir instancias idénticas a las del launcher sin conectar.
import { opcionesSequelize } from '../src/utils/verificacionLecturaMysql.js';
// Destino MySQL del repositorio (en este worktree vale 3306).
import { DESTINO } from '../src/utils/verificacionLecturaMysql.js';
// Servicio real de registro de pedidos y su error esperado.
import { crearPedidoService, ErrorPedido } from '../src/services/pedidoService.js';
// Servicio real de confirmación de pedidos.
import { crearConfirmacionPedidoService } from '../src/services/pedidoConfirmacionService.js';
// Dobles de datos del registro: configuración, reloj, almacén y emisor de cotizaciones.
import { CONFIGURACION, INICIO, crearAlmacen, cuerpoPedido, emitirCotizacion } from './dobles/pedidoDobles.js';
// Dobles de datos de la confirmación: almacén y pedido ficticio.
import { crearAlmacenConfirmacion, pedidoBase } from './dobles/confirmacionDobles.js';

// Raíz del repositorio.
const RAIZ = fileURLToPath(new URL('..', import.meta.url));
// Lee un archivo del repositorio como texto.
const leer = (ruta) => readFileSync(join(RAIZ, ruta), 'utf8');
// Entorno completo y válido del modo aislado.
const ENTORNO_VALIDO = Object.freeze({ [VARIABLE_ACTIVACION]: VALOR_ACTIVACION, NODE_ENV: NODE_ENV_EXIGIDO });
// Destino EFECTIVO válido del modo aislado: copia aislada y la cuenta del launcher, con las dialectOptions legítimas del Backend.
const DESTINO_VALIDO = Object.freeze({ host: DESTINO_AISLADO.host, port: 3307, database: DESTINO_AISLADO.database, username: USUARIO_MYSQL, dialect: DIALECTO_EXIGIDO, dialectOptions: Object.freeze({ supportBigNumbers: true, bigNumberStrings: true, connectTimeout: 5000 }) });

// Evalúa las condiciones con los cambios indicados sobre el caso válido.
const evaluar = ({ entorno = {}, destino = {}, escucha = {} } = {}) => comprobarCondicionesArranque({ entorno: { ...ENTORNO_VALIDO, ...entorno }, destino: { ...DESTINO_VALIDO, ...destino }, escucha: { ...ESCUCHA_LOCAL, ...escucha } });

// Caso de prueba: todas las condiciones cumplidas.
test('con todas las condiciones cumplidas el arranque aislado está permitido', () => {
  // Evalúa el caso válido.
  assert.deepEqual(evaluar(), { permitido: true, motivos: [], mensajes: [] });
  // Las constantes del modo son las acordadas; NODE_ENV exige el valor explícito pruebas-aisladas.
  assert.deepEqual([VARIABLE_ACTIVACION, VALOR_ACTIVACION, VARIABLE_IDS_USUARIO, NODE_ENV_EXIGIDO, DESTINO_AISLADO.port, DESTINO_AISLADO.host, DESTINO_AISLADO.database], ['PRUEBAS_AISLADAS', 'SI_SOLO_DATOS_FICTICIOS', 'EDAD_DOBLE_IDS_USUARIO', 'pruebas-aisladas', 3307, '127.0.0.1', 'licoreria_junin_currinchero_v32']);
});

// Caso de prueba: NODE_ENV explícito y exacto.
test('NODE_ENV debe ser EXACTAMENTE pruebas-aisladas: ausente, vacío, production, mayúsculas y variantes se rechazan', () => {
  // Valores que ya no se aceptan: ausente, vacío, producción, desarrollo, prueba genérica, mayúsculas, espacios y saltos de línea.
  for (const NODE_ENV of [undefined, null, '', 'production', 'Production', 'PRODUCTION', ' production ', 'development', 'test', 'Pruebas-Aisladas', 'PRUEBAS-AISLADAS', ' pruebas-aisladas', 'pruebas-aisladas ', 'pruebas-aisladas\n', 'pruebas_aisladas', 'pruebas-aisladas-prod', 5]) assert.deepEqual(evaluar({ entorno: { NODE_ENV } }).motivos, ['entorno_no_permitido'], String(NODE_ENV));
  // Un entorno sin la clave NODE_ENV tampoco se acepta.
  const { NODE_ENV, ...sinNodeEnv } = ENTORNO_VALIDO;
  // Sin la clave.
  assert.deepEqual(comprobarCondicionesArranque({ entorno: sinNodeEnv, destino: DESTINO_VALIDO, escucha: ESCUCHA_LOCAL }).motivos, ['entorno_no_permitido']);
  // Solo el valor exacto lo permite.
  assert.equal(evaluar({ entorno: { NODE_ENV: 'pruebas-aisladas' } }).permitido, true);
});

// Caso de prueba: se niega a arrancar sin la variable de activación.
test('se niega a arrancar sin la variable explícita o con un valor distinto del exacto', () => {
  // Sin variable.
  assert.deepEqual(evaluar({ entorno: { [VARIABLE_ACTIVACION]: undefined } }).motivos, ['sin_activacion']);
  // Valores cercanos pero distintos.
  for (const valor of ['', '1', 'true', 'SI', 'si_solo_datos_ficticios', ` ${VALOR_ACTIVACION}`, `${VALOR_ACTIVACION} `, 'SI_SOLO_DATOS_FICTICIOS_']) assert.deepEqual(evaluar({ entorno: { [VARIABLE_ACTIVACION]: valor } }).motivos, ['sin_activacion']);
  // Un entorno ausente tampoco autoriza.
  assert.equal(comprobarCondicionesArranque({ entorno: undefined, destino: DESTINO_VALIDO, escucha: ESCUCHA_LOCAL }).permitido, false);
});

// Caso de prueba: se niega con el destino real 3306.
test('se niega a arrancar con el puerto real 3306, con otro host o con un puerto distinto de 3307', () => {
  // El destino de este repositorio vale 3306 y debe negarse.
  assert.equal(DESTINO.port, 3306);
  // Con el destino EFECTIVO real del repositorio (el que usaría la conexión).
  assert.deepEqual(comprobarCondicionesArranque({ entorno: ENTORNO_VALIDO, destino: obtenerDestinoPrevio(), escucha: ESCUCHA_LOCAL }).motivos, ['destino_no_aislado']);
  // Puertos y hosts distintos.
  for (const destino of [{ port: 3306 }, { port: 3308 }, { port: '3306' }, { port: undefined }, { port: null }, { port: '' }, { host: 'localhost' }, { host: '0.0.0.0' }, { host: '192.168.1.5' }]) assert.deepEqual(evaluar({ destino }).motivos, ['destino_no_aislado']);
  // Un destino ausente tampoco autoriza.
  assert.equal(comprobarCondicionesArranque({ entorno: ENTORNO_VALIDO, destino: undefined, escucha: ESCUCHA_LOCAL }).permitido, false);
});

// Caso de prueba: se niega con otra base.
test('se niega a arrancar con una base distinta de licoreria_junin_currinchero_v32', () => {
  // Bases distintas o con variaciones.
  for (const database of ['otra_base', 'licoreria_junin_currinchero_v32_prod', 'LICORERIA_JUNIN_CURRINCHERO_V32', '', undefined]) assert.deepEqual(evaluar({ destino: { database } }).motivos, ['base_distinta']);
});

// Caso de prueba: se niega con escucha no local.
test('se niega a arrancar si la escucha no es exclusivamente 127.0.0.1', () => {
  // Direcciones no locales o ambiguas.
  for (const host of ['0.0.0.0', 'localhost', '::', '::1', '192.168.1.5', '', undefined]) assert.deepEqual(evaluar({ escucha: { host } }).motivos, ['escucha_no_local']);
  // La escucha del arranque común es exactamente el bucle local IPv4.
  assert.equal(ESCUCHA_LOCAL.host, '127.0.0.1');
  // Sin escucha informada también se niega.
  assert.equal(comprobarCondicionesArranque({ entorno: ENTORNO_VALIDO, destino: DESTINO_VALIDO, escucha: undefined }).permitido, false);
});

// Caso de prueba: varias condiciones incumplidas a la vez.
test('informa todos los motivos incumplidos con mensajes fijos y sin valores del entorno', () => {
  // Entorno completamente incorrecto con un valor «secreto» que no debe aparecer.
  const r = comprobarCondicionesArranque({ entorno: { NODE_ENV: 'production', [VARIABLE_ACTIVACION]: 'valor-secreto-xyz' }, destino: { host: '10.0.0.1', port: 3306, database: 'x' }, escucha: { host: '0.0.0.0' } });
  // No permitido y con los cinco motivos.
  assert.deepEqual([r.permitido, r.motivos], [false, ['sin_activacion', 'destino_no_aislado', 'base_distinta', 'usuario_distinto', 'dialecto_distinto', 'entorno_no_permitido', 'escucha_no_local']]);
  // Los mensajes no reflejan ningún valor recibido.
  assert.equal(JSON.stringify(r.mensajes).includes('secreto'), false);
});

// Caso de prueba: lectura de ids autorizados con validación de la lista completa.
test('leerIdsAutorizados: valida la lista COMPLETA; cualquier elemento inválido deja el conjunto vacío', () => {
  // Lee la variable con un texto dado.
  const leer = (texto) => [...leerIdsAutorizados({ [VARIABLE_IDS_USUARIO]: texto })];
  // Sin variable o con un valor no textual.
  for (const entorno of [{}, undefined, { [VARIABLE_IDS_USUARIO]: undefined }, { [VARIABLE_IDS_USUARIO]: 7 }, { [VARIABLE_IDS_USUARIO]: null }, { [VARIABLE_IDS_USUARIO]: '' }]) assert.equal(leerIdsAutorizados(entorno).size, 0);
  // Listas válidas, con espacios y duplicados.
  assert.deepEqual(leer('7'), ['7']);
  // Con espacios alrededor de las comas.
  assert.deepEqual(leer('7, 8 ,9'), ['7', '8', '9']);
  // Con duplicados.
  assert.deepEqual(leer('7,7,8'), ['7', '8']);
  // Mezclas con un solo elemento inválido: ninguna cuenta queda autorizada, ni siquiera las válidas.
  for (const mezcla of ['abc,,7', '7,,8', '7,', ',7', ',', '7,abc', 'abc,7', '7,0', '7,07', '7,-1', '7,+8', '7,1.5', '7,1e3', '7,8x', '7, ,8', '7,*', '7,٣', '7,0x10', '07,8']) assert.deepEqual(leer(mezcla), [], mezcla);
  // Límites del máximo BIGINT con signo: el máximo vale y el siguiente invalida toda la lista.
  assert.deepEqual(leer('9223372036854775807'), ['9223372036854775807']);
  // Un valor mayor que el máximo.
  assert.deepEqual(leer('7,9223372036854775808'), []);
  // Un valor de veinte dígitos.
  assert.deepEqual(leer('7,10000000000000000000'), []);
  // Hasta 50 identificadores se aceptan y 51 invalidan la lista completa (no se trunca).
  assert.equal(leerIdsAutorizados({ [VARIABLE_IDS_USUARIO]: Array.from({ length: 50 }, (_, i) => String(i + 1)).join(',') }).size, 50);
  // Cincuenta y uno.
  assert.equal(leerIdsAutorizados({ [VARIABLE_IDS_USUARIO]: Array.from({ length: 51 }, (_, i) => String(i + 1)).join(',') }).size, 0);
});

// Caso de prueba: correo ficticio canónico.
test('esCorreoFicticio exige coincidencia completa, canónica y en minúsculas con el sufijo @example.test', () => {
  // Correos canónicos válidos.
  for (const correo of ['ana@example.test', 'ana.perez+1@example.test', 'a@example.test']) assert.equal(esCorreoFicticio(correo), true, correo);
  // Mayúsculas en cualquier parte, saltos de línea o espacios en cualquier posición, sufijos y subdominios parecidos, y formas vacías.
  const invalidos = ['ANA@EXAMPLE.TEST', 'ana@EXAMPLE.test', 'ana@Example.test', 'Ana@example.test', 'ana@example.test\n', 'ana@example.test\r\n', '\nana@example.test', 'ana@example.test ', ' ana@example.test', 'ana @example.test', 'an\na@example.test', 'ana@example.test\t', 'ana@example.test.evil.com', 'ana@example.testing', 'ana@sub.example.test', 'ana@evil-example.test', 'ana@example.test@evil.com', 'ana@@example.test', 'ana@evil.com@example.test', '@example.test', 'example.test', 'ana@example,test', 'ana@example.tes', '', 'a'.repeat(250) + '@example.test', null, undefined, 5, {}, ['ana@example.test']];
  // Todos se rechazan.
  for (const correo of invalidos) assert.equal(esCorreoFicticio(correo), false, JSON.stringify(correo));
});

// Caso de prueba: el doble aprueba solo al autorizado en los momentos permitidos.
test('el doble aprueba solo a la cuenta @example.test autorizada y solo en registro y confirmacion, con el marcador de prueba', async () => {
  // Registro de consultas de correo.
  const consultas = [];
  // Doble con la cuenta 7 autorizada.
  const verificar = crearVerificadorEdadDoble({ idsAutorizados: new Set(['7']), obtenerCorreo: async (id) => { consultas.push(id); return { 7: 'ana@example.test', 8: 'beto@example.test', 9: 'real@gmail.com' }[id] ?? null; } });
  // Formato exacto del puerto: resultado verificada y marcador explícito.
  for (const momento of MOMENTOS_APROBABLES) assert.deepEqual(await verificar({ idUsuario: '7', momento }), { resultado: 'verificada', metodo: 'doble_de_prueba' });
  // Los momentos aprobables son exactamente dos.
  assert.deepEqual(MOMENTOS_APROBABLES, ['registro', 'confirmacion']);
  // El marcador cumple el formato que el servicio acepta.
  assert.match(METODO_DOBLE, /^[A-Za-z0-9_-]{1,40}$/);
  // Cualquier otro momento responde como el puerto real sin verificación.
  for (const momento of ['entrega', 'otro', '', undefined, 'REGISTRO']) assert.deepEqual(await verificar({ idUsuario: '7', momento }), { resultado: 'no_verificada' });
  // Otro usuario del mismo dominio ficticio pero fuera de la lista: no se aprueba ni siquiera se consulta su correo.
  consultas.length = 0;
  // Beto no está autorizado.
  assert.deepEqual(await verificar({ idUsuario: '8', momento: 'registro' }), { resultado: 'no_verificada' });
  // No hubo consulta de correo para él.
  assert.deepEqual(consultas, []);
  // Entradas inválidas.
  for (const entrada of [undefined, {}, { idUsuario: 7, momento: 'registro' }, { idUsuario: null, momento: 'registro' }]) assert.deepEqual(await verificar(entrada), { resultado: 'no_verificada' });
});

// Caso de prueba: correos reales y errores.
test('el doble rechaza correos reales o parecidos, fallos de lectura y la ausencia de lista o de lectura de correo', async () => {
  // Correos que no son del dominio ficticio exacto.
  for (const correo of ['real@gmail.com', 'x@example.test.com', 'x@example.test.evil.com', 'x@evil.com@example.test', 'x@sub.example.test', 'example.test', '@example.test', ' x@example.test', 'x @example.test', 'x@example.test\n', 'x@example.test ', 'X@EXAMPLE.TEST', 'x@EXAMPLE.TEST', null, undefined, 5]) {
    // Doble con la cuenta 7 autorizada y ese correo.
    const verificar = crearVerificadorEdadDoble({ idsAutorizados: new Set(['7']), obtenerCorreo: async () => correo });
    // No se aprueba.
    assert.deepEqual(await verificar({ idUsuario: '7', momento: 'registro' }), { resultado: 'no_verificada' }, String(correo));
  }
  // Un correo canónico del dominio ficticio sí se aprueba en confirmación; con mayúsculas ya no.
  assert.equal((await crearVerificadorEdadDoble({ idsAutorizados: new Set(['7']), obtenerCorreo: async () => 'ana@example.test' })({ idUsuario: '7', momento: 'confirmacion' })).resultado, 'verificada');
  // Una lectura de correo que falla no aprueba y no filtra el error.
  const roto = crearVerificadorEdadDoble({ idsAutorizados: new Set(['7']), obtenerCorreo: async () => { throw new Error('SELECT secreto'); } });
  // Responde sin verificación.
  assert.deepEqual(await roto({ idUsuario: '7', momento: 'registro' }), { resultado: 'no_verificada' });
  // Sin variable de ids (conjunto vacío) no aprueba a nadie.
  const sinIds = crearVerificadorEdadDoble({ idsAutorizados: leerIdsAutorizados({}), obtenerCorreo: async () => 'ana@example.test' });
  // Responde sin verificación.
  assert.deepEqual(await sinIds({ idUsuario: '7', momento: 'registro' }), { resultado: 'no_verificada' });
  // Sin conjunto o sin lectura de correo tampoco.
  assert.deepEqual(await crearVerificadorEdadDoble()({ idUsuario: '7', momento: 'registro' }), { resultado: 'no_verificada' });
  // Con ids pero sin función de lectura de correo.
  assert.deepEqual(await crearVerificadorEdadDoble({ idsAutorizados: new Set(['7']) })({ idUsuario: '7', momento: 'registro' }), { resultado: 'no_verificada' });
});

// Caso de prueba: integración con E1.
test('E1 con el doble: registra al titular autorizado (auditoría con el marcador) y rechaza con 422 a otro usuario', async () => {
  // Doble con la cuenta 7 autorizada.
  const verificarEdad = crearVerificadorEdadDoble({ idsAutorizados: new Set(['7']), obtenerCorreo: async (id) => `u${id}@example.test` });
  // Almacén doble y servicio real de registro con el doble inyectado.
  const almacen = crearAlmacen();
  // Servicio.
  const servicio = crearPedidoService({ configuracion: CONFIGURACION, repositorio: almacen.repositorio, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => INICIO, verificarEdad, esperar: async () => {} });
  // El titular autorizado registra su pedido.
  const ok = await servicio.registrar(cuerpoPedido(emitirCotizacion({ sub: '7' }).token), '7');
  // Se crea el pedido.
  assert.equal(ok.idempotente, false);
  // La auditoría de edad lleva el marcador explícito de prueba.
  assert.deepEqual(almacen.confirmado.auditorias[0].detalle, { resultado: 'verificada', momento: 'registro', metodo: 'doble_de_prueba' });
  // Otro usuario, aunque tenga correo ficticio, queda bloqueado con 422.
  const error = await servicio.registrar(cuerpoPedido(emitirCotizacion({ sub: '8', id_cotizacion: 'BBBBBBBBBBBBBBBBBBBBBB' }).token), '8').catch((e) => e);
  // Es el error esperado.
  assert.ok(error instanceof ErrorPedido);
  // 422 edad_no_verificada y sin pedidos nuevos.
  assert.deepEqual([error.estado, error.codigo, almacen.confirmado.pedidos.length], [422, 'edad_no_verificada', 1]);
});

// Caso de prueba: integración con E8.
test('E8 con el doble: confirma el pedido del titular autorizado y rechaza con 422 el de otro titular', async () => {
  // Doble con la cuenta 7 autorizada.
  const verificarEdad = crearVerificadorEdadDoble({ idsAutorizados: new Set(['7']), obtenerCorreo: async (id) => `u${id}@example.test` });
  // Pedido del titular autorizado.
  const propio = crearAlmacenConfirmacion();
  // Servicio de confirmación con el doble.
  const servicio = crearConfirmacionPedidoService({ repositorio: propio.repositorio, enTransaccion: propio.enTransaccion, ahoraSegundos: () => INICIO, verificarEdad, esperar: async () => {} });
  // Confirma.
  assert.equal((await servicio.confirmar('5', undefined, '1')).pedido.estado, 'confirmado');
  // Pedido de otro titular no autorizado.
  const ajeno = crearAlmacenConfirmacion({ pedido: { ...pedidoBase(), id_usuario: '8' } });
  // Servicio sobre ese almacén.
  const otro = crearConfirmacionPedidoService({ repositorio: ajeno.repositorio, enTransaccion: ajeno.enTransaccion, ahoraSegundos: () => INICIO, verificarEdad, esperar: async () => {} });
  // Se rechaza con 422 y no se descuenta stock.
  const error = await otro.confirmar('5', undefined, '1').catch((e) => e);
  // 422 edad_no_verificada.
  assert.deepEqual([error.estado, error.codigo, [...ajeno.estado().inventarios.entries()]], [422, 'edad_no_verificada', [['1', 10], ['2', 3]]]);
});

// Caso de prueba: la composición real no lleva verificador.
test('la composición REAL (sin fábrica de edad) no incluye verificarEdad en pedidos ni pedidosAdmin; con la fábrica del modo aislado sí', async () => {
  // Instancia de Sequelize sin conexión: definir modelos no abre ningún socket.
  const sequelize = new Sequelize({ dialect: 'mysql', dialectModule: mysql2, logging: false });
  // Cierra al terminar.
  try {
    // Composición como la del launcher real.
    const real = await construirOpcionesComposicion({ sequelize, entorno: {} });
    // Ni E1 ni E8 llevan la clave verificarEdad: los pedidos reales siguen bloqueados.
    assert.deepEqual(['verificarEdad' in real.pedidos, 'verificarEdad' in real.pedidosAdmin, real.pedidos.verificarEdad, real.pedidosAdmin.verificarEdad], [false, false, undefined, undefined]);
    // Con la fábrica pero SIN cumplir las guardas (variable ausente y destino 3306), la composición falla cerrado y la fábrica nunca se invoca.
    let invocada = 0;
    // Fábrica espía.
    const fabrica = () => { invocada += 1; return async () => ({ resultado: 'verificada', metodo: 'doble_de_prueba' }); };
    // Se rechaza.
    await assert.rejects(construirOpcionesComposicion({ sequelize, entorno: {}, crearVerificadorEdad: fabrica }), ErrorModoPruebasAisladas);
    // La fábrica no se invocó.
    assert.equal(invocada, 0);
  } finally {
    // Libera la instancia.
    await sequelize.close();
  }
});

// Ejecuta una función asíncrona con variables de entorno temporales y las restaura siempre.
async function conEntorno(variables, funcion) {
  // Valores originales para restaurar.
  const originales = Object.fromEntries(Object.keys(variables).map((nombre) => [nombre, process.env[nombre]]));
  // Aplica los valores; undefined elimina la variable.
  for (const [nombre, valor] of Object.entries(variables)) { if (valor === undefined) delete process.env[nombre]; else process.env[nombre] = valor; }
  // Ejecuta y restaura.
  try {
    // Ejecuta la función.
    return await funcion();
  } finally {
    // Restaura cada variable a su valor original.
    for (const [nombre, valor] of Object.entries(originales)) { if (valor === undefined) delete process.env[nombre]; else process.env[nombre] = valor; }
  }
}

// Crea una instancia de Sequelize SIN conexión con las opciones reales del Backend, el puerto de la copia aislada y los cambios indicados.
const instancia = (cambios) => new Sequelize({ ...opcionesSequelize({ password: undefined, controlador: mysql2 }), username: USUARIO_MYSQL, port: DESTINO_AISLADO.port, ...cambios });

// Respuesta del servidor aislado correcto a la consulta de la capa 2.
const FILA_SERVIDOR = Object.freeze({ puerto: 3307, base: DESTINO_AISLADO.database, cuenta: 'currinchero_demo@localhost' });

// Simula el servidor realmente conectado en una instancia SIN abrir conexiones: sustituye query por una respuesta fija y cuenta los cierres.
// Devuelve el registro de consultas y cierres; el cierre real se ejecuta una sola vez aunque se pida varias.
function simularServidor(sequelize, fila = {}) {
  // Registro observable de lo ocurrido.
  const registro = { consultas: [], cierres: 0 };
  // Consulta simulada: anota la sentencia y devuelve la fila del servidor (con los cambios de la prueba).
  sequelize.query = async (sql, opciones) => { registro.consultas.push([sql, opciones]); return [{ ...FILA_SERVIDOR, ...fila }]; };
  // Guarda el cierre real para delegar en él una sola vez.
  const cerrarReal = sequelize.close.bind(sequelize);
  // Indica si ya se cerró de verdad.
  let cerrada = false;
  // Cierre contado: anota cada petición y cierra de verdad solo la primera vez.
  sequelize.close = async () => { registro.cierres += 1; if (cerrada) return undefined; cerrada = true; return cerrarReal(); };
  // Entrega el registro.
  return registro;
}

// Caso de prueba: composición con las guardas cumplidas sobre el destino efectivo de la instancia.
test('construirOpcionesComposicion acepta la fábrica solo con las guardas cumplidas sobre el destino EFECTIVO de la instancia', async () => {
  // Instancia con la configuración LEGÍTIMA del Backend (opcionesSequelize y la cuenta del launcher) y solo el puerto de la copia aislada.
  const aislada = instancia({});
  // Instancias con un solo dato incorrecto: puerto real, base distinta y host distinto.
  const puertoReal = instancia({ port: 3306 });
  // Base distinta.
  const baseOtra = instancia({ database: 'otra_base' });
  // Host distinto.
  const hostOtro = instancia({ host: 'localhost' });
  // Cierra todo al terminar.
  try {
    // Entorno completo y válido.
    const valido = { [VARIABLE_ACTIVACION]: VALOR_ACTIVACION, NODE_ENV: NODE_ENV_EXIGIDO };
    // Con todo cumplido la fábrica recibe el modelo de usuarios y su resultado llega a E1 y E8.
    await conEntorno(valido, async () => {
      // Modelo recibido por la fábrica.
      let recibido;
      // El servidor realmente conectado es el aislado correcto (simulado, sin abrir conexiones).
      simularServidor(aislada);
      // Composición del modo aislado.
      const composicion = await construirOpcionesComposicion({ sequelize: aislada, entorno: {}, crearVerificadorEdad: ({ usuarioModel }) => { recibido = usuarioModel; return async () => ({ resultado: 'verificada', metodo: 'doble_de_prueba' }); } });
      // Ambos reciben una función y la fábrica recibió el modelo con findOne.
      assert.deepEqual([typeof composicion.pedidos.verificarEdad, typeof composicion.pedidosAdmin.verificarEdad, typeof recibido.findOne], ['function', 'function', 'function']);
      // Con un solo dato del destino incorrecto, falla cerrado y la fábrica no se invoca.
      for (const instancia of [puertoReal, baseOtra, hostOtro]) {
        // Contador de invocaciones.
        let invocada = 0;
        // Se rechaza con el error de guardas.
        await assert.rejects(construirOpcionesComposicion({ sequelize: instancia, crearVerificadorEdad: () => { invocada += 1; return async () => null; } }), ErrorModoPruebasAisladas);
        // La fábrica no se invocó.
        assert.equal(invocada, 0);
      }
    });
    // Variaciones del entorno con el destino correcto: cada una falla cerrado.
    for (const variables of [{ [VARIABLE_ACTIVACION]: undefined }, { [VARIABLE_ACTIVACION]: 'SI' }, { NODE_ENV: 'production' }, { NODE_ENV: undefined }, { NODE_ENV: '' }, { NODE_ENV: 'test' }, { NODE_ENV: 'Pruebas-Aisladas' }]) {
      // Aplica el entorno válido con la variación.
      await conEntorno({ ...valido, ...variables }, async () => {
        // Contador de invocaciones.
        let invocada = 0;
        // Se rechaza.
        await assert.rejects(construirOpcionesComposicion({ sequelize: aislada, crearVerificadorEdad: () => { invocada += 1; return async () => null; } }), ErrorModoPruebasAisladas);
        // La fábrica no se invocó.
        assert.equal(invocada, 0);
      });
    }
    // Una fábrica que no es función no equivale a «sin fábrica»: se rechaza.
    await assert.rejects(construirOpcionesComposicion({ sequelize: aislada, crearVerificadorEdad: 'si' }), TypeError);
  } finally {
    // Libera las instancias.
    await Promise.all([aislada.close(), puertoReal.close(), baseOtra.close(), hostOtro.close()]);
  }
});

// Caso de prueba: invocación directa de arrancarServidor con fábrica, sin pasar por el launcher aislado.
test('arrancarServidor con una fábrica incumpliendo cualquier guarda lanza error, no pide la clave, no crea evidencias y no invoca la fábrica', async () => {
  // Carpeta de evidencias del modo aislado: no debe crearse por una invocación rechazada.
  const carpeta = fileURLToPath(new URL('../../.evidencias/TSK-092-directo', import.meta.url));
  // Estado previo de la carpeta.
  const existiaAntes = existsSync(carpeta);
  // Contador de invocaciones de la fábrica.
  let invocada = 0;
  // Fábrica espía.
  const crearVerificadorEdad = () => { invocada += 1; return async () => ({ resultado: 'verificada', metodo: 'doble_de_prueba' }); };
  // Entorno completo y válido, que cada caso degrada.
  const valido = { [VARIABLE_ACTIVACION]: VALOR_ACTIVACION, NODE_ENV: NODE_ENV_EXIGIDO };
  // Casos de incumplimiento y el motivo que debe figurar.
  const casos = [
    // Sin la variable de activación.
    [{ [VARIABLE_ACTIVACION]: undefined }, 'sin_activacion'],
    // Valor distinto en la variable de activación.
    [{ [VARIABLE_ACTIVACION]: 'true' }, 'sin_activacion'],
    // NODE_ENV en producción.
    [{ NODE_ENV: 'production' }, 'entorno_no_permitido'],
    // NODE_ENV ausente.
    [{ NODE_ENV: undefined }, 'entorno_no_permitido'],
    // NODE_ENV vacío.
    [{ NODE_ENV: '' }, 'entorno_no_permitido']
  ];
  // Cada caso rechaza antes de pedir la clave (si la pidiera, la prueba se quedaría esperando teclado).
  for (const [variables, motivo] of casos) {
    // Aplica el entorno degradado.
    await conEntorno({ ...valido, ...variables }, async () => {
      // El arranque se rechaza con el error de guardas y el motivo esperado.
      await assert.rejects(arrancarServidor({ crearVerificadorEdad, nombreLog: 'TSK-092-directo' }), (error) => error instanceof ErrorModoPruebasAisladas && error.motivos.includes(motivo));
    });
  }
  // Con variable y NODE_ENV correctos pero el destino REAL de este repositorio (3306) también se rechaza; si el puerto ya fuera 3307 este caso no aplica.
  if (DESTINO.port !== DESTINO_AISLADO.port) {
    // Aplica el entorno válido.
    await conEntorno(valido, async () => {
      // El único motivo es el destino efectivo no aislado.
      await assert.rejects(arrancarServidor({ crearVerificadorEdad, nombreLog: 'TSK-092-directo' }), (error) => error instanceof ErrorModoPruebasAisladas && error.motivos.join() === 'destino_no_aislado');
    });
  }
  // Una fábrica que no es función se rechaza sin arrancar.
  await assert.rejects(arrancarServidor({ crearVerificadorEdad: 'si', nombreLog: 'TSK-092-directo' }), TypeError);
  // La fábrica nunca se invocó.
  assert.equal(invocada, 0);
  // No se creó la carpeta de evidencias: el rechazo ocurre antes de cualquier efecto.
  assert.equal(existsSync(carpeta), existiaAntes);
  // Los mensajes del error son fijos y no contienen valores del entorno.
  await conEntorno({ ...valido, [VARIABLE_ACTIVACION]: 'valor-secreto-xyz' }, async () => {
    // Captura el error.
    const error = await arrancarServidor({ crearVerificadorEdad, nombreLog: 'TSK-092-directo' }).catch((e) => e);
    // No refleja el valor recibido.
    assert.equal(JSON.stringify([error.message, error.mensajes]).includes('secreto'), false);
  });
});

// Caso de prueba: la lista blanca es exactamente lo que el Backend usa hoy.
test('la lista blanca de dialectOptions es EXACTAMENTE la que usa opcionesSequelize y el destino previo no lleva clave ni replicación', () => {
  // Opciones reales del Backend sin clave.
  const reales = opcionesSequelize({ password: undefined, controlador: mysql2 });
  // Las claves de dialectOptions coinciden con la lista blanca, ni más ni menos.
  assert.deepEqual(Object.keys(reales.dialectOptions).sort(), [...OPCIONES_DIALECTO_PERMITIDAS].sort());
  // La lista blanca es de tres opciones inocuas.
  assert.deepEqual([...OPCIONES_DIALECTO_PERMITIDAS], ['supportBigNumbers', 'bigNumberStrings', 'connectTimeout']);
  // El destino previo es el efectivo: cuenta del launcher, sin replicación y sin la clave.
  const previo = obtenerDestinoPrevio();
  // Datos del destino previo.
  assert.deepEqual([previo.username, previo.replication, 'password' in previo, previo.database, previo.host], [USUARIO_MYSQL, undefined, false, DESTINO_AISLADO.database, DESTINO_AISLADO.host]);
  // La configuración legítima del Backend no altera el destino.
  assert.equal(conexionPuedeAlterarDestino(previo), false);
});

// Caso de prueba: configuraciones que alteran la conexión.
test('conexionPuedeAlterarDestino rechaza replicación, socketPath, host o puerto en dialectOptions, opciones no permitidas y vías alternas', () => {
  // Opciones de dialecto legítimas.
  const legitimas = { supportBigNumbers: true, bigNumberStrings: true, connectTimeout: 5000 };
  // Configuraciones legítimas: completa, parcial y sin opciones.
  for (const destino of [{ dialectOptions: legitimas }, { dialectOptions: { connectTimeout: 1 } }, { dialectOptions: {} }, {}, { replication: false, ssl: false, native: false, protocol: 'tcp', dialectOptions: undefined }]) assert.equal(conexionPuedeAlterarDestino(destino), false, JSON.stringify(destino));
  // Replicación en cualquier forma.
  for (const replication of [{ read: [{ host: '10.0.0.5' }], write: { host: '10.0.0.5' } }, { write: { host: '10.0.0.5', port: 3306 } }, { read: [] }, true, 'si', 1, {}]) assert.equal(conexionPuedeAlterarDestino({ dialectOptions: legitimas, replication }), true, JSON.stringify(replication));
  // Opciones de dialecto que cambian la conexión o no están en la lista blanca.
  for (const extra of [{ socketPath: '/tmp/mysql.sock' }, { host: '10.0.0.5' }, { port: 3306 }, { localAddress: '10.0.0.9' }, { stream: () => null }, { flags: '-FOUND_ROWS' }, { ssl: { rejectUnauthorized: false } }, { multipleStatements: true }, { user: 'root' }, { password: 'x' }, { database: 'otra' }, { charset: 'utf8' }, { insecureAuth: true }]) assert.equal(conexionPuedeAlterarDestino({ dialectOptions: { ...legitimas, ...extra } }), true, JSON.stringify(Object.keys(extra)));
  // Una clave simbólica o no enumerable también cuenta.
  assert.equal(conexionPuedeAlterarDestino({ dialectOptions: { ...legitimas, [Symbol('x')]: 1 } }), true);
  // No enumerable.
  assert.equal(conexionPuedeAlterarDestino({ dialectOptions: Object.defineProperty({ ...legitimas }, 'oculta', { value: 1, enumerable: false }) }), true);
  // Valores de tipo incorrecto dentro de las opciones permitidas.
  for (const mala of [{ connectTimeout: '5000' }, { connectTimeout: 0 }, { connectTimeout: 1.5 }, { connectTimeout: {} }, { supportBigNumbers: 'si' }, { bigNumberStrings: 1 }]) assert.equal(conexionPuedeAlterarDestino({ dialectOptions: mala }), true, JSON.stringify(mala));
  // dialectOptions que no es un objeto literal.
  for (const mala of [[], 'texto', 5, true, new Map()]) assert.equal(conexionPuedeAlterarDestino({ dialectOptions: mala }), true);
  // Vías alternas de conexión en la configuración de nivel superior.
  for (const alterno of [{ ssl: true }, { ssl: {} }, { native: true }, { dialectModulePath: '/tmp/modulo.js' }, { socketPath: '/tmp/mysql.sock' }, { url: 'mysql://root@10.0.0.5/x' }, { protocol: 'unix' }, { protocol: '' }]) assert.equal(conexionPuedeAlterarDestino(alterno), true, JSON.stringify(alterno));
  // Un Proxy hostil se considera alterado sin lanzar.
  assert.equal(conexionPuedeAlterarDestino({ dialectOptions: new Proxy({}, { ownKeys() { throw new Error('hostil'); } }) }), true);
});

// Caso de prueba: destino efectivo de instancias reales de Sequelize, sin conexión.
test('las guardas validan el destino EFECTIVO de la instancia: replicación, socketPath, host o puerto en dialectOptions, opción no permitida y cuenta distinta fallan cerrado', async () => {
  // Opciones de dialecto legítimas.
  const legitimas = { supportBigNumbers: true, bigNumberStrings: true, connectTimeout: 5000 };
  // Entorno completo y válido.
  const valido = { [VARIABLE_ACTIVACION]: VALOR_ACTIVACION, NODE_ENV: NODE_ENV_EXIGIDO };
  // Instancias a rechazar con el motivo esperado.
  const negativas = [
    // Replicación configurada: Sequelize usaría replication.write y read.
    ['replicación', instancia({ replication: { read: [{ host: '10.0.0.5', port: 3306, username: 'x', password: 'x', database: 'otra' }], write: { host: '10.0.0.5', port: 3306, username: 'x', password: 'x', database: 'otra' } } }), 'conexion_alterada'],
    // Socket de unix en dialectOptions.
    ['socketPath', instancia({ dialectOptions: { ...legitimas, socketPath: '/tmp/mysql.sock' } }), 'conexion_alterada'],
    // Host en dialectOptions, que sobrescribe el de la configuración.
    ['host en dialectOptions', instancia({ dialectOptions: { ...legitimas, host: '10.0.0.5' } }), 'conexion_alterada'],
    // Puerto en dialectOptions, que sobrescribe el de la configuración.
    ['puerto en dialectOptions', instancia({ dialectOptions: { ...legitimas, port: 3306 } }), 'conexion_alterada'],
    // Opción no incluida en la lista blanca.
    ['opción no permitida', instancia({ dialectOptions: { ...legitimas, multipleStatements: true } }), 'conexion_alterada'],
    // Dirección local de salida.
    ['localAddress', instancia({ dialectOptions: { ...legitimas, localAddress: '10.0.0.9' } }), 'conexion_alterada'],
    // SSL de nivel superior no previsto.
    ['ssl', instancia({ ssl: true }), 'conexion_alterada'],
    // Cuenta MySQL distinta de la del launcher.
    ['cuenta distinta', instancia({ username: 'root' }), 'usuario_distinto']
  ];
  // Cierra todo al terminar.
  const legitima = instancia({});
  // Ejecuta con el entorno válido.
  try {
    // Con todo válido, el destino efectivo de la instancia legítima cumple las guardas.
    assert.equal(comprobarCondicionesArranque({ entorno: valido, destino: obtenerDestinoDeInstancia(legitima), escucha: ESCUCHA_LOCAL }).permitido, true);
    // Cada instancia alterada se rechaza, con el motivo esperado, sin invocar la fábrica.
    await conEntorno(valido, async () => {
      // Recorre las negativas.
      for (const [nombre, sequelize, motivo] of negativas) {
        // El destino efectivo ya muestra el motivo.
        assert.equal(comprobarCondicionesArranque({ entorno: valido, destino: obtenerDestinoDeInstancia(sequelize), escucha: ESCUCHA_LOCAL }).motivos.includes(motivo), true, nombre);
        // Contador de invocaciones de la fábrica.
        let invocada = 0;
        // La composición falla cerrado.
        await assert.rejects(() => construirOpcionesComposicion({ sequelize, crearVerificadorEdad: () => { invocada += 1; return async () => null; } }), (error) => error instanceof ErrorModoPruebasAisladas && error.motivos.includes(motivo), nombre);
        // La fábrica no se invocó.
        assert.equal(invocada, 0, nombre);
      }
    });
  } finally {
    // Libera todas las instancias.
    await Promise.all([legitima, ...negativas.map(([, sequelize]) => sequelize)].map((sequelize) => sequelize.close()));
  }
});

// Caso de prueba: capa 1, la copia propia del gestor de conexiones.
test('capa 1: el gestor de conexiones debe coincidir con sequelize.config; reescribir config tras crear la instancia, o alterar el gestor, se rechaza', async () => {
  // Entorno completo y válido.
  const valido = { [VARIABLE_ACTIVACION]: VALOR_ACTIVACION, NODE_ENV: NODE_ENV_EXIGIDO };
  // Opciones de dialecto legítimas.
  const legitimas = { supportBigNumbers: true, bigNumberStrings: true, connectTimeout: 5000 };
  // Controlador falso que no debe usarse nunca.
  const falso = { createConnection() { throw new Error('no debe conectar'); } };
  // Instancia legítima, instancia creada con el destino real y luego reescrita, y alteraciones solo del gestor.
  const legitima = instancia({});
  // Creada con el puerto real 3306.
  const reescrita = instancia({ port: 3306 });
  // Creada con la base real y luego reescrita.
  const baseReescrita = instancia({ database: 'otra_base', host: 'localhost' });
  // Gestor con un socket añadido solo en su copia.
  const conSocket = instancia({});
  // Gestor con replicación añadida solo en su copia.
  const conReplicacion = instancia({});
  // Gestor con otro módulo cargado.
  const conLibFalsa = instancia({});
  // Gestor con otra cuenta.
  const conOtraCuenta = instancia({});
  // Cierra todo al terminar.
  try {
    // Reescribe sequelize.config al destino permitido DESPUÉS de crear la instancia: el gestor conserva su propia copia.
    reescrita.config.port = DESTINO_AISLADO.port;
    // Reescribe host y base de la otra instancia.
    Object.assign(baseReescrita.config, { host: DESTINO_AISLADO.host, database: DESTINO_AISLADO.database });
    // Altera solo la copia del gestor.
    conSocket.connectionManager.config.dialectOptions = { ...legitimas, socketPath: '/tmp/mysql.sock' };
    // Replicación solo en el gestor.
    conReplicacion.connectionManager.config.replication = { read: [], write: { host: '10.0.0.5' } };
    // Módulo distinto solo en el gestor.
    conLibFalsa.connectionManager.lib = falso;
    // Cuenta distinta solo en el gestor.
    conOtraCuenta.connectionManager.config.username = 'root';
    // Motivos de cada instancia con el entorno válido.
    const motivos = (sequelize) => comprobarCondicionesArranque({ entorno: valido, destino: obtenerDestinoDeInstancia(sequelize), escucha: ESCUCHA_LOCAL }).motivos;
    // Positiva: la instancia legítima coincide con su gestor y cumple todo.
    assert.deepEqual([motivos(legitima), gestorDivergente(obtenerDestinoDeInstancia(legitima))], [[], false]);
    // El config reescrito parece válido, pero el gestor conserva el destino original: se rechaza por el gestor y solo por él.
    assert.deepEqual(motivos(reescrita), ['gestor_divergente']);
    // Igual con host y base reescritos.
    assert.deepEqual(motivos(baseReescrita), ['gestor_divergente']);
    // Alteraciones solo del gestor.
    for (const [nombre, sequelize] of [['socket', conSocket], ['replicación', conReplicacion], ['módulo', conLibFalsa], ['cuenta', conOtraCuenta]]) assert.deepEqual(motivos(sequelize), ['gestor_divergente'], nombre);
    // Una instancia sin gestor (objeto simulado) también diverge: la ausencia no se interpreta como válida.
    assert.deepEqual(motivos({ config: { ...legitima.config }, options: { ...legitima.options } }), ['gestor_divergente']);
    // La composición rechaza todas, sin invocar la fábrica.
    await conEntorno(valido, async () => {
      // Contador de invocaciones de la fábrica.
      let invocada = 0;
      // Rechaza cada instancia divergente.
      for (const sequelize of [reescrita, baseReescrita, conSocket, conReplicacion, conLibFalsa, conOtraCuenta]) await assert.rejects(() => construirOpcionesComposicion({ sequelize, crearVerificadorEdad: () => { invocada += 1; return async () => null; } }), (error) => error instanceof ErrorModoPruebasAisladas && error.motivos.includes('gestor_divergente'));
      // La fábrica no se invocó.
      assert.equal(invocada, 0);
    });
  } finally {
    // Libera las instancias.
    await Promise.all([legitima, reescrita, baseReescrita, conSocket, conReplicacion, conLibFalsa, conOtraCuenta].map((sequelize) => sequelize.close()));
  }
});

// Crea un doble de Sequelize para la comprobación en tiempo de ejecución: devuelve las filas dadas (o falla) y cuenta los cierres.
function servidorDoble(filas, { falla = false, fallaCierre = false } = {}) {
  // Estado observable.
  const estado = { cerrado: 0, consultas: [] };
  // Doble con solo query y close.
  const sequelize = {
    // Consulta de solo lectura.
    query: async (sql, opciones) => { estado.consultas.push([sql, opciones]); if (falla) throw new Error('SELECT secreto-interno'); return filas; },
    // Cierre de la conexión.
    close: async () => { estado.cerrado += 1; if (fallaCierre) throw new Error('cierre roto'); }
  };
  // Entrega ambos.
  return { estado, sequelize };
}

// Caso de prueba: capa 2, comprobación contra el servidor realmente conectado.
test('capa 2: el servidor conectado debe ser el puerto 3307, la base aislada y la cuenta currinchero_demo; si no, cierra y lanza', async () => {
  // Fila correcta.
  const buena = { puerto: 3307, base: DESTINO_AISLADO.database, cuenta: 'currinchero_demo@localhost' };
  // Positivas: puerto como número o texto y distintos hosts de la cuenta.
  for (const cambios of [{}, { puerto: '3307' }, { cuenta: 'currinchero_demo@%' }, { cuenta: 'currinchero_demo@127.0.0.1' }]) {
    // Doble con la fila correcta.
    const { estado, sequelize } = servidorDoble([{ ...buena, ...cambios }]);
    // No lanza.
    await exigirServidorConectado({ sequelize });
    // No se cerró la conexión.
    assert.equal(estado.cerrado, 0);
    // Una sola consulta, de solo lectura y exactamente la esperada.
    assert.deepEqual(estado.consultas, [['SELECT @@port AS puerto, DATABASE() AS base, CURRENT_USER() AS cuenta', { type: 'SELECT', logging: false }]]);
    // La sentencia no contiene verbos de escritura ni de sesión.
    assert.equal(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|GRANT|SET|TRUNCATE)\b/i.test(estado.consultas[0][0]), false);
  }
  // Negativas: puerto real o distinto, base distinta o con mayúsculas, cuentas distintas, formas inválidas y respuestas vacías.
  const negativas = [
    // Puerto real 3306 y otros.
    [{ puerto: 3306 }], [{ puerto: '3306' }], [{ puerto: 3308 }], [{ puerto: undefined }], [{ puerto: null }],
    // Base distinta.
    [{ base: 'licoreria_junin_currinchero' }], [{ base: 'LICORERIA_JUNIN_CURRINCHERO_V32' }], [{ base: null }], [{ base: 'licoreria_junin_currinchero_v32 ' }],
    // Cuenta distinta o mal formada.
    [{ cuenta: 'root@localhost' }], [{ cuenta: 'currinchero_lect@localhost' }], [{ cuenta: 'currinchero_demo' }], [{ cuenta: 'currinchero_demo@' }], [{ cuenta: 'xcurrinchero_demo@localhost' }], [{ cuenta: 'currinchero_demo@a@b' }], [{ cuenta: '@localhost' }], [{ cuenta: null }], [{ cuenta: 5 }]
  ];
  // Cada negativa cierra y lanza.
  for (const [cambios] of negativas) {
    // Doble con la fila alterada.
    const { estado, sequelize } = servidorDoble([{ ...buena, ...cambios }]);
    // Lanza el error de guardas con el motivo fijo.
    await assert.rejects(exigirServidorConectado({ sequelize }), (error) => error instanceof ErrorModoPruebasAisladas && error.motivos.join() === 'servidor_no_aislado', JSON.stringify(cambios));
    // La conexión se cerró una vez.
    assert.equal(estado.cerrado, 1, JSON.stringify(cambios));
  }
  // Respuestas vacías o inválidas.
  for (const filas of [[], undefined, null, 'texto', {}, [null]]) {
    // Doble con esa respuesta.
    const { estado, sequelize } = servidorDoble(filas);
    // Lanza y cierra.
    await assert.rejects(exigirServidorConectado({ sequelize }), ErrorModoPruebasAisladas);
    // Cierre único.
    assert.equal(estado.cerrado, 1);
  }
  // Una consulta que falla no aprueba, cierra y no filtra el mensaje interno.
  const roto = servidorDoble([buena], { falla: true });
  // Captura el error.
  const error = await exigirServidorConectado({ sequelize: roto.sequelize }).catch((e) => e);
  // Es el error de guardas, con cierre y sin SQL.
  assert.deepEqual([error instanceof ErrorModoPruebasAisladas, roto.estado.cerrado, JSON.stringify([error.message, error.mensajes]).includes('secreto')], [true, 1, false]);
  // Un cierre que también falla no cambia el rechazo.
  const cierreRoto = servidorDoble([{ ...buena, puerto: 3306 }], { fallaCierre: true });
  // Sigue siendo el error de guardas.
  await assert.rejects(exigirServidorConectado({ sequelize: cierreRoto.sequelize }), ErrorModoPruebasAisladas);
  // Sin instancia tampoco aprueba.
  await assert.rejects(exigirServidorConectado({}), ErrorModoPruebasAisladas);
  // Fuente del arranque común.
  const comun = leer('scripts/arranqueServidor.js');
  // Hay UNA sola ejecución de la comprobación (la definición no lleva «await» delante), por cualquier vía.
  assert.equal((comun.match(/await exigirServidorConectado\(/g) ?? []).length, 1);
  // Esa única llamada está dentro de construirOpcionesComposicion, que es asíncrona.
  const inicio = comun.indexOf('export async function construirOpcionesComposicion');
  // Posición de la llamada.
  const posicion = comun.indexOf('await exigirServidorConectado({ sequelize })');
  // La función existe y no hay una versión síncrona exportada.
  assert.deepEqual([inicio > 0, comun.includes('export function construirOpcionesComposicion')], [true, false]);
  // La llamada va después del inicio de la función, antes de crear ningún modelo y antes de invocar la fábrica.
  assert.deepEqual([posicion > inicio, posicion < comun.indexOf('definirModelosCatalogo({ sequelize', inicio), posicion < comun.indexOf('crearVerificadorEdad({ usuarioModel', inicio)], [true, true, true]);
  // Se condiciona a que exista fábrica: el launcher real no ejecuta nada nuevo.
  assert.match(comun, /if \(crearVerificadorEdad !== undefined\) await exigirServidorConectado\(\{ sequelize \}\);/);
  // arrancarServidor espera la composición (y por tanto la comprobación) antes de componer la aplicación y de escuchar.
  assert.match(comun, /\.\.\.\(await construirOpcionesComposicion\(\{ sequelize, entorno: process\.env, crearVerificadorEdad \}\)\)/);
  // La escucha va después de la composición.
  assert.equal(comun.indexOf('await construirOpcionesComposicion({ sequelize, entorno: process.env') < comun.indexOf('app.listen('), true);
});

// Caso de prueba: invocación directa de construirOpcionesComposicion con fábrica y servidor distinto del aislado.
test('construirOpcionesComposicion con fábrica comprueba el servidor conectado: 3306, base o cuenta distintos, o consulta fallida rechazan sin invocar la fábrica y cierran; con 3307 correcto acepta; sin fábrica no consulta', async () => {
  // Entorno completo y válido.
  const valido = { [VARIABLE_ACTIVACION]: VALOR_ACTIVACION, NODE_ENV: NODE_ENV_EXIGIDO };
  // Servidores incorrectos: puerto real, base distinta y cuenta distinta (también la de solo lectura).
  const incorrectos = [{ puerto: 3306 }, { puerto: '3306' }, { base: 'otra_base' }, { cuenta: 'root@localhost' }, { cuenta: 'currinchero_lect@localhost' }];
  // Instancias legítimas (sin conexión) para cada caso.
  const instancias = [];
  // Crea una instancia legítima y la registra para cerrarla al final.
  const nueva = () => { const sequelize = instancia({}); instancias.push(sequelize); return sequelize; };
  // Ejecuta con el entorno válido y cierra todo al terminar.
  try {
    // Con el entorno válido.
    await conEntorno(valido, async () => {
      // Servidores incorrectos: rechaza, cierra una vez, consulta una vez y no invoca la fábrica.
      for (const fila of incorrectos) {
        // Instancia con un servidor simulado incorrecto.
        const sequelize = nueva();
        // Registro del servidor simulado.
        const registro = simularServidor(sequelize, fila);
        // Contador de invocaciones de la fábrica.
        let invocada = 0;
        // La composición rechaza con el motivo fijo.
        await assert.rejects(() => construirOpcionesComposicion({ sequelize, crearVerificadorEdad: () => { invocada += 1; return async () => null; } }), (error) => error instanceof ErrorModoPruebasAisladas && error.motivos.join() === 'servidor_no_aislado', JSON.stringify(fila));
        // La fábrica no se invocó, hubo una sola consulta y la conexión se cerró.
        assert.deepEqual([invocada, registro.consultas.length, registro.cierres], [0, 1, 1], JSON.stringify(fila));
      }
      // Sin conexión comprobada (la consulta falla): rechaza, cierra y no invoca la fábrica ni filtra el mensaje.
      const sinConexion = nueva();
      // Consulta que falla con un mensaje interno.
      sinConexion.query = async () => { throw new Error('ECONNREFUSED secreto-interno'); };
      // Cierre contado.
      let cierres = 0;
      // Sustituye el cierre por uno contado.
      sinConexion.close = async () => { cierres += 1; };
      // Contador de invocaciones de la fábrica.
      let invocadaSin = 0;
      // Captura el error.
      const error = await construirOpcionesComposicion({ sequelize: sinConexion, crearVerificadorEdad: () => { invocadaSin += 1; return async () => null; } }).catch((e) => e);
      // Es el error de guardas, sin SQL ni mensaje interno, con cierre y sin fábrica.
      assert.deepEqual([error instanceof ErrorModoPruebasAisladas, JSON.stringify([error.message, error.mensajes]).includes('secreto'), cierres, invocadaSin], [true, false, 1, 0]);
      // Positiva: servidor correcto (puerto numérico o texto y distintos hosts de la cuenta): acepta, invoca la fábrica una vez, consulta una vez y no cierra.
      for (const fila of [{}, { puerto: '3307' }, { cuenta: 'currinchero_demo@%' }, { cuenta: 'currinchero_demo@127.0.0.1' }]) {
        // Instancia con el servidor aislado correcto.
        const sequelize = nueva();
        // Registro del servidor simulado.
        const registro = simularServidor(sequelize, fila);
        // Contador de invocaciones de la fábrica.
        let invocada = 0;
        // La composición se construye y la fábrica entrega el verificador a E1 y E8.
        const composicion = await construirOpcionesComposicion({ sequelize, crearVerificadorEdad: () => { invocada += 1; return async () => ({ resultado: 'verificada', metodo: 'doble_de_prueba' }); } });
        // Fábrica invocada una vez, una consulta y sin cierre.
        assert.deepEqual([invocada, registro.consultas.length, registro.cierres, typeof composicion.pedidos.verificarEdad, typeof composicion.pedidosAdmin.verificarEdad], [1, 1, 0, 'function', 'function'], JSON.stringify(fila));
      }
      // Las guardas estáticas se evalúan antes: sin la variable de activación no se consulta nada.
      await conEntorno({ [VARIABLE_ACTIVACION]: undefined }, async () => {
        // Instancia con servidor correcto.
        const sequelize = nueva();
        // Registro del servidor simulado.
        const registro = simularServidor(sequelize);
        // Se rechaza sin consultar.
        await assert.rejects(construirOpcionesComposicion({ sequelize, crearVerificadorEdad: () => async () => null }), ErrorModoPruebasAisladas);
        // Ninguna consulta.
        assert.equal(registro.consultas.length, 0);
      });
    });
    // Sin fábrica no se consulta el servidor ni se exige nada: ni siquiera con un servidor «incorrecto» o sin entorno de pruebas.
    const real = nueva();
    // Servidor simulado con puerto real.
    const registroReal = simularServidor(real, { puerto: 3306 });
    // Composición del launcher real: sin fábrica y sin las variables del modo aislado.
    const composicionReal = await conEntorno({ [VARIABLE_ACTIVACION]: undefined, NODE_ENV: undefined }, () => construirOpcionesComposicion({ sequelize: real, entorno: {} }));
    // No hubo consulta ni cierre, y la composición no lleva verificador.
    assert.deepEqual([registroReal.consultas.length, registroReal.cierres, 'verificarEdad' in composicionReal.pedidos, 'verificarEdad' in composicionReal.pedidosAdmin], [0, 0, false, false]);
  } finally {
    // Libera todas las instancias.
    await Promise.all(instancias.map((sequelize) => sequelize.close()));
  }
});

// Caso de prueba: el dialecto efectivo debe ser exactamente mysql.
test('el dialecto efectivo debe ser exactamente mysql: ausente, otro valor o mayúsculas fallan cerrado antes de invocar la fábrica; el legítimo se acepta', async () => {
  // Entorno completo y válido.
  const valido = { [VARIABLE_ACTIVACION]: VALOR_ACTIVACION, NODE_ENV: NODE_ENV_EXIGIDO };
  // Instancia legítima: Sequelize con dialecto mysql y sin conexión.
  const legitima = instancia({});
  // Cierra al terminar.
  try {
    // Positiva: el destino efectivo previo y el de la instancia legítima llevan exactamente mysql y cumplen todas las guardas.
    assert.deepEqual([DIALECTO_EXIGIDO, obtenerDestinoPrevio().dialect, obtenerDestinoDeInstancia(legitima).dialect], ['mysql', 'mysql', 'mysql']);
    // Con la instancia legítima no hay ningún motivo incumplido.
    assert.deepEqual(comprobarCondicionesArranque({ entorno: valido, destino: obtenerDestinoDeInstancia(legitima), escucha: ESCUCHA_LOCAL }).motivos, []);
    // Negativas: dialecto ausente, vacío, con mayúsculas, con espacios o de otro motor.
    for (const dialect of [undefined, null, '', 'MySQL', 'MYSQL', 'Mysql', ' mysql', 'mysql ', 'mariadb', 'postgres', 'sqlite', 'mssql', 5]) assert.deepEqual(comprobarCondicionesArranque({ entorno: valido, destino: { ...DESTINO_VALIDO, dialect }, escucha: ESCUCHA_LOCAL }).motivos, ['dialecto_distinto'], String(dialect));
    // La composición lo rechaza sin invocar la fábrica ni tocar la instancia, con una instancia simulada de otro dialecto.
    await conEntorno(valido, async () => {
      // Contador de invocaciones de la fábrica.
      let invocada = 0;
      // Instancias simuladas con el resto de datos legítimos y un dialecto incorrecto.
      for (const dialect of [undefined, 'MYSQL', 'postgres']) {
        // Instancia simulada derivada de la legítima.
        const simulada = { config: { ...legitima.config }, options: { ...legitima.options, dialect } };
        // Falla cerrado con el motivo del dialecto.
        await assert.rejects(() => construirOpcionesComposicion({ sequelize: simulada, crearVerificadorEdad: () => { invocada += 1; return async () => null; } }), (error) => error instanceof ErrorModoPruebasAisladas && error.motivos.includes('dialecto_distinto'));
      }
      // La fábrica no se invocó.
      assert.equal(invocada, 0);
      // La instancia legítima sí se acepta.
      simularServidor(legitima);
      // Con el servidor aislado correcto, la composición se construye.
      await construirOpcionesComposicion({ sequelize: legitima, crearVerificadorEdad: () => async () => null });
    });
  } finally {
    // Libera la instancia.
    await legitima.close();
  }
});

// Caso de prueba: el controlador efectivo debe ser exactamente el mysql2 autorizado.
test('un dialectModule o dialectModulePath distinto del mysql2 autorizado se rechaza antes de conectar o invocar la fábrica; el legítimo y el ausente se aceptan', async () => {
  // Controlador falso que fallaría la prueba si alguien intentara conectar con él.
  const falso = { createConnection() { throw new Error('no debe conectar'); }, createPool() { throw new Error('no debe conectar'); } };
  // Entorno completo y válido.
  const valido = { [VARIABLE_ACTIVACION]: VALOR_ACTIVACION, NODE_ENV: NODE_ENV_EXIGIDO };
  // Instancia legítima: el mysql2 que usa el Backend real; y una con el módulo ausente (Sequelize usa su mysql2 predeterminado).
  const legitima = instancia({});
  // Sin dialectModule explícito.
  const { dialectModule, ...sinModulo } = opcionesSequelize({ password: undefined, controlador: mysql2 });
  // Instancia con el módulo ausente.
  const ausenteModulo = new Sequelize({ ...sinModulo, username: USUARIO_MYSQL, port: DESTINO_AISLADO.port });
  // Instancia con un controlador alternativo (una ruta de módulo alterna no se puede construir sin cargar el archivo, así que se prueba con la configuración pura).
  const moduloFalso = instancia({ dialectModule: falso });
  // Cierra todo al terminar.
  try {
    // Destinos efectivos de cada instancia.
    const motivos = (sequelize) => comprobarCondicionesArranque({ entorno: valido, destino: obtenerDestinoDeInstancia(sequelize), escucha: ESCUCHA_LOCAL }).motivos;
    // La legítima y la de módulo ausente cumplen todas las guardas.
    assert.deepEqual([motivos(legitima), motivos(ausenteModulo)], [[], []]);
    // El módulo efectivo de la legítima es exactamente el mysql2 autorizado.
    assert.equal(obtenerDestinoDeInstancia(legitima).dialectModule, mysql2);
    // Un módulo falso falla cerrado; también una ruta de módulo alterna en la configuración final de una instancia simulada, en config o en options.
    assert.deepEqual([motivos(moduloFalso), motivos({ config: { ...obtenerDestinoDeInstancia(legitima), dialectModulePath: '/tmp/modulo-falso.js' }, options: { dialect: 'mysql' }, connectionManager: legitima.connectionManager }), motivos({ config: { ...obtenerDestinoDeInstancia(legitima) }, options: { dialect: 'mysql', dialectModulePath: '/tmp/modulo-falso.js' }, connectionManager: legitima.connectionManager })], [['conexion_alterada', 'gestor_divergente'], ['conexion_alterada'], ['conexion_alterada']]);
    // La composición lo rechaza sin invocar la fábrica ni conectar; la legítima se acepta.
    await conEntorno(valido, async () => {
      // Contador de invocaciones de la fábrica.
      let invocada = 0;
      // Fábrica espía.
      const fabrica = () => { invocada += 1; return async () => null; };
      // Las instancias alteradas se rechazan.
      for (const sequelize of [moduloFalso]) await assert.rejects(() => construirOpcionesComposicion({ sequelize, crearVerificadorEdad: fabrica }), (error) => error instanceof ErrorModoPruebasAisladas && error.motivos.includes('conexion_alterada'));
      // La fábrica no se invocó.
      assert.equal(invocada, 0);
      // Las legítimas se aceptan y la fábrica se invoca una vez cada una.
      for (const sequelize of [legitima, ausenteModulo]) { simularServidor(sequelize); await construirOpcionesComposicion({ sequelize, crearVerificadorEdad: fabrica }); }
      // Dos invocaciones, una por instancia aceptada.
      assert.equal(invocada, 2);
    });
    // Casos puros: módulo alternativo en config u options, tipos extraños y los datos del destino previo.
    for (const destino of [{ dialectModule: falso }, { dialectModuleOpciones: falso }, { dialectModule: mysql2, dialectModuleOpciones: falso }, { dialectModule: {} }, { dialectModule: 'mysql2' }, { dialectModule: () => mysql2 }]) assert.equal(conexionPuedeAlterarDestino(destino), true);
    // Autorizado, ausente o nulo no alteran.
    for (const destino of [{ dialectModule: mysql2 }, { dialectModule: undefined }, { dialectModule: null }, { dialectModule: mysql2, dialectModuleOpciones: mysql2 }]) assert.equal(conexionPuedeAlterarDestino(destino), false);
    // El destino previo del Backend real lleva exactamente el mysql2 autorizado.
    assert.equal(obtenerDestinoPrevio().dialectModule, mysql2);
    // Un objeto con config legítima y options con módulo alternativo también se detecta.
    assert.equal(conexionPuedeAlterarDestino(obtenerDestinoDeInstancia({ config: { host: DESTINO_AISLADO.host, dialectModule: mysql2 }, options: { dialectModule: falso } })), true);
  } finally {
    // Libera las instancias.
    await Promise.all([legitima, ausenteModulo, moduloFalso].map((sequelize) => sequelize.close()));
  }
  // El encabezado del arranque común documenta el modelo de amenaza.
  const encabezado = leer('scripts/arranqueServidor.js').slice(0, 4500);
  // Contiene el título y los dos límites explícitos.
  assert.match(encabezado, /MODELO DE AMENAZA/);
  // Protege contra la activación accidental y la inyección de llamantes.
  assert.match(encabezado, /activacion ACCIDENTAL/);
  // No protege contra código malicioso con escritura en el repositorio.
  assert.match(encabezado, /NO protegen contra codigo malicioso con escritura en el repositorio/);
});

// Caso de prueba: guardas contra el destino efectivo, caso base distinta.
test('exigirGuardasVerificadorEdad rechaza la base distinta, el puerto 3306 y el host distinto aunque lo demás sea correcto', () => {
  // Entorno completo y válido.
  const entorno = { [VARIABLE_ACTIVACION]: VALOR_ACTIVACION, NODE_ENV: NODE_ENV_EXIGIDO };
  // Con el destino efectivo aislado completo no lanza.
  assert.doesNotThrow(() => exigirGuardasVerificadorEdad({ destino: DESTINO_VALIDO, entorno }));
  // Cada dato incorrecto lanza con su motivo.
  for (const [destino, motivo] of [[{ ...DESTINO_VALIDO, database: 'otra_base' }, 'base_distinta'], [{ ...DESTINO_VALIDO, port: 3306 }, 'destino_no_aislado'], [{ ...DESTINO_VALIDO, host: 'localhost' }, 'destino_no_aislado'], [{ ...DESTINO_VALIDO, username: 'root' }, 'usuario_distinto'], [obtenerDestinoPrevio(), 'destino_no_aislado']]) {
    // Debe lanzar el error de guardas con el motivo.
    assert.throws(() => exigirGuardasVerificadorEdad({ destino, entorno }), (error) => error instanceof ErrorModoPruebasAisladas && error.motivos.includes(motivo));
  }
});

// Lista recursivamente los archivos .js de una carpeta del repositorio.
function listarJs(carpeta) {
  // Acumula las rutas.
  const rutas = [];
  // Recorre la carpeta.
  for (const nombre of readdirSync(join(RAIZ, carpeta))) {
    // Ruta relativa.
    const ruta = `${carpeta}/${nombre}`;
    // Entra en subcarpetas y recoge los .js.
    if (statSync(join(RAIZ, ruta)).isDirectory()) rutas.push(...listarJs(ruta)); else if (nombre.endsWith('.js')) rutas.push(ruta);
  }
  // Entrega las rutas.
  return rutas;
}

// Caso de prueba: separación entre launchers.
test('el launcher real y el arranque común no cargan el modo aislado, y el modo aislado no carga el launcher real', () => {
  // Fuentes del launcher real y del arranque común.
  const real = leer('scripts/servidorCatalogo.js');
  // Arranque común.
  const comun = leer('scripts/arranqueServidor.js');
  // Ninguno importa el módulo de pruebas aisladas ni el launcher aislado.
  for (const fuente of [real, comun]) assert.equal(/^import[^\n]*from\s+'[^']*(pruebasAisladas|servidorPruebasAisladas)[^']*'/m.test(fuente), false);
  // El launcher real no contiene el marcador, la variable de activación ni la de ids.
  assert.equal(/doble_de_prueba|PRUEBAS_AISLADAS|EDAD_DOBLE_IDS_USUARIO|SI_SOLO_DATOS_FICTICIOS|pruebas-aisladas/.test(real), false);
  // El arranque común contiene SOLO las guardas (variable y valor de activación) y nunca el doble, su marcador ni la lista de ids.
  assert.equal(/doble_de_prueba|EDAD_DOBLE_IDS_USUARIO|crearVerificadorEdadDoble/.test(comun), false);
  // Las guardas se aplican en el punto que acepta la fábrica: antes de crear carpetas y de pedir la clave, con el destino efectivo de la conexión.
  assert.equal(comun.indexOf('exigirGuardasVerificadorEdad({ destino: obtenerDestinoPrevio()') < comun.indexOf('await leerContrasenaOculta'), true);
  // También antes de crear la carpeta de evidencias.
  assert.equal(comun.indexOf('exigirGuardasVerificadorEdad({ destino: obtenerDestinoPrevio()') < comun.indexOf('mkdirSync(CARPETA_LOG'), true);
  // Y la composición las exige sobre la instancia antes de invocar la fábrica.
  assert.equal(comun.indexOf('exigirGuardasVerificadorEdad({ destino: obtenerDestinoDeInstancia(sequelize)') < comun.indexOf('crearVerificadorEdad({ usuarioModel'), true);
  // El launcher real no menciona ningún verificador de edad: la composición real queda sin él.
  assert.equal(/verificarEdad|crearVerificadorEdad/.test(real), false);
  // El launcher real solo delega en el arranque común, sin argumentos.
  assert.match(real, /await arrancarServidor\(\);/);
  // Ningún archivo de src/ conoce el modo aislado ni el marcador del doble.
  for (const ruta of listarJs('src')) assert.equal(/pruebasAisladas|doble_de_prueba|PRUEBAS_AISLADAS|EDAD_DOBLE_IDS_USUARIO/.test(leer(ruta)), false, ruta);
  // El módulo de pruebas no importa el launcher real (sí reexporta las guardas del arranque común).
  assert.equal(/^(import|export)[^\n]*from\s+'[^']*servidorCatalogo[^']*'/m.test(leer('scripts/pruebasAisladas.js')), false);
  // El launcher aislado no importa el launcher real.
  assert.equal(/^import[^\n]*from\s+'[^']*servidorCatalogo[^']*'/m.test(leer('scripts/servidorPruebasAisladas.js')), false);
  // El launcher aislado evalúa las guardas antes de arrancar y antes de pedir la clave.
  const aislado = leer('scripts/servidorPruebasAisladas.js');
  // La guarda aparece antes de la llamada al arranque común.
  assert.equal(aislado.indexOf('comprobarCondicionesArranque({') < aislado.indexOf('await arrancarServidor('), true);
  // La negativa termina el proceso con código de error.
  assert.match(aislado, /process\.exit\(1\)/);
  // El aviso obligatorio existe con el texto exacto.
  assert.equal(AVISO_MODO_PRUEBAS, 'MODO PRUEBAS AISLADAS: la edad NO se verifica realmente (DP-17 / RF-264 pendientes)');
  // El launcher lo imprime y lo repite junto a la escucha.
  assert.match(aislado, /console\.log\(AVISO_MODO_PRUEBAS\)/);
  // La clave de MySQL se sigue pidiendo por teclado en el arranque común y no hay secretos nuevos en los archivos.
  assert.match(comun, /leerContrasenaOculta/);
  // Ningún archivo del modo aislado contiene contraseñas literales.
  for (const fuente of [aislado, leer('scripts/pruebasAisladas.js')]) assert.equal(/password\s*[:=]\s*['"`]/i.test(fuente), false);
});
