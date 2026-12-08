// TSK-045 (paso 7). Pruebas con Sequelize real y un controlador simulado, sin servidor MySQL.
// Las respuestas simuladas no demuestran nada sobre el servidor, su esquema ni el controlador mysql2 real.

// Importa las aserciones estrictas.
import assert from 'node:assert/strict';
// Importa el emisor de eventos para simular conexiones.
import { EventEmitter } from 'node:events';
// Importa el ejecutor de pruebas.
import test from 'node:test';
// Importa Sequelize real y sus tipos.
import { Sequelize, DataTypes, QueryTypes } from 'sequelize';

// Importa la composición de modelos.
import { definirModelosCuenta } from '../src/models/index.js';
// Importa el flujo con salida saneada.
import { ejecutarVerificacion, mensajeSeguro } from '../src/utils/ejecucionVerificacion.js';
// Importa los elementos de verificación.
import { ENUM_ESPERADOS, SENTENCIAS_PERMITIDAS, TABLAS_ESPERADAS, crearControladorRestringido, tipoMysql } from '../src/utils/verificacionLecturaMysql.js';

// Texto ficticio que representa una contraseña y no debe aparecer en la salida.
const CLAVE_FICTICIA = 'MARCADOR-CLAVE';

// Crea un controlador falso; responder decide las filas y fallos simula errores.
function controladorFalso(responder, { errorConexion, errorCierre } = {}) {
  // Guarda lo que recibe query.
  const sentencias = [];
  // Guarda las configuraciones de conexión.
  const configuraciones = [];
  // Cuenta los cierres para poder hacer fallar solo los posteriores al primero.
  let cierres = 0;
  // Imita la parte de mysql2 que usa Sequelize.
  const controlador = {
    // Simula la apertura sin red.
    createConnection(configuracion) {
      // Conserva la configuración.
      configuraciones.push(configuracion);
      // Crea la conexión simulada.
      const conexion = new EventEmitter();
      // Responde a cada sentencia.
      conexion.query = ({ sql }, retorno) => {
        // Registra el texto.
        sentencias.push(sql);
        // Calcula la respuesta de forma asíncrona.
        queueMicrotask(() => {
          // Obtiene filas o un error simulado.
          const respuesta = responder(sql);
          // Entrega el error como primer argumento o las filas como segundo.
          if (respuesta instanceof Error) retorno(respuesta);
          // Respuesta correcta.
          else retorno(null, respuesta);
        });
        // Ofrece el método que Sequelize invoca.
        return { setMaxListeners() {} };
      };
      // Simula el cierre; el primero corresponde a la consulta de versión y siempre funciona.
      conexion.end = (retorno) => {
        // Suma el cierre.
        cierres += 1;
        // El error opcional afecta al cierre final.
        retorno(cierres > 1 ? errorCierre ?? null : null);
      };
      // Canal disponible.
      conexion.stream = { destroyed: false };
      // Emite el resultado de la conexión cuando Sequelize ya escucha.
      queueMicrotask(() => (errorConexion ? conexion.emit('error', errorConexion) : conexion.emit('connect')));
      // Entrega la conexión.
      return conexion;
    }
  };
  // Devuelve controlador y registros.
  return { controlador, sentencias, configuraciones };
}

// Fabrica columnas simuladas desde los modelos y los ENUM esperados.
function columnasSimuladas() {
  // Crea una instancia sin conexión solo para obtener los atributos.
  const modelos = definirModelosCuenta({ sequelize: new Sequelize({ dialect: 'mysql', logging: false }), DataTypes });
  // Traduce las columnas de ambos modelos.
  const propias = [modelos.rolModel, modelos.usuarioModel].flatMap((modelo) => Object.entries(modelo.rawAttributes).map(
    // Usa la forma de information_schema.
    ([columna, atributo]) => ({ tabla: modelo.tableName, columna, tipo: tipoMysql(atributo), nulo: atributo.allowNull === false ? 'NO' : 'YES' })
  ));
  // Añade los ENUM de otras tablas.
  const otros = Object.entries(ENUM_ESPERADOS).filter(([nombre]) => nombre !== 'usuarios.estado').map(([nombre, tipo]) => {
    // Separa tabla y columna.
    const [tabla, columna] = nombre.split('.');
    // Crea la fila.
    return { tabla, columna, tipo, nulo: 'NO' };
  });
  // Une las listas.
  return [...propias, ...otros];
}

// Ejecuta el flujo completo con valores simulados que cada caso puede alterar.
async function ejecutar({
  // Cuenta que responde el servidor simulado.
  cuenta = 'currinchero_lect@localhost',
  // Usuario de sesión simulado.
  sesion = cuenta,
  // Base seleccionada simulada.
  base = 'licoreria_junin_currinchero_v32',
  // Tablas visibles.
  tablas = TABLAS_ESPERADAS,
  // Columnas visibles.
  columnas = columnasSimuladas(),
  // Filas de roles.
  roles = [{ id_rol: '1', nombre: 'Administrador' }, { id_rol: '2', nombre: 'Usuario' }],
  // Valor del entero grande.
  numero = '9007199254740993',
  // Fragmento de la sentencia que debe fallar.
  fallaEn,
  // Fallos de conexión o cierre.
  fallos,
  // Lectura de contraseña simulada.
  leerContrasena = async () => CLAVE_FICTICIA,
  // Entorno simulado.
  env = {},
  // Opciones de Node simuladas.
  execArgv = [],
  // Argumentos simulados.
  argv = ['node', 'script'],
  // Constructor de Sequelize, sustituible para simular un cierre rechazado.
  Constructor = Sequelize
} = {}) {
  // Elige la respuesta según la sentencia.
  const falso = controladorFalso((sql) => {
    // Provoca un error de consulta con datos que no deben imprimirse.
    if (fallaEn && sql.includes(fallaEn)) return new Error(`MARCADOR-ERROR ${CLAVE_FICTICIA}`);
    // Versión simulada.
    if (sql.includes('VERSION()')) return [{ version: '8.0.36' }];
    // Identidad simulada.
    if (sql.includes('CURRENT_USER()')) return [{ cuenta, sesion, base }];
    // Tablas.
    if (sql.includes('information_schema.tables')) return tablas.map((tabla) => ({ tabla }));
    // Columnas.
    if (sql.includes('information_schema.columns')) return columnas;
    // Entero grande.
    if (sql.includes('9007199254740993')) return [{ valor: numero }];
    // Roles.
    return roles;
  }, fallos);
  // Texto de salida normal.
  let salida = '';
  // Texto de errores.
  let errores = '';
  // Ejecuta el flujo real.
  const codigo = await ejecutarVerificacion({
    // Dependencias simuladas y reales.
    env, execArgv, argv, leerContrasena, Sequelize: Constructor, DataTypes, QueryTypes, controlador: falso.controlador,
    // Captura la salida.
    salida: { write: (texto) => { salida += texto; } },
    // Captura los errores.
    errores: { write: (texto) => { errores += texto; } }
  });
  // Devuelve todo lo observable.
  return { codigo, salida, errores, todo: salida + errores, sentencias: falso.sentencias, configuraciones: falso.configuraciones };
}

// Comprueba el recorrido correcto.
test('verificador: respuestas simuladas correctas, solo sentencias de la lista y sin leer usuarios', async () => {
  // Ejecuta el caso base.
  const { codigo, salida, errores, sentencias, configuraciones } = await ejecutar();
  // Éxito.
  assert.equal(codigo, 0);
  // Ocho comprobaciones.
  assert.match(salida, /Resultado: 8 cumplen, 0 no cumplen\./);
  // Declara lo no verificado.
  assert.match(salida, /No verificado: consulta del repositorio/);
  // Advierte que solo se evalúa lo visible.
  assert.match(salida, /tablas, columnas y ENUM son solo los visibles.*no se descartan objetos ocultos/);
  // Advierte lo que no se garantiza.
  assert.match(salida, /No se garantizan claves, índices, CHECK/);
  // Sin errores.
  assert.equal(errores, '');
  // Cada sentencia de la lista se emite y ninguna ajena.
  assert.deepEqual([...new Set(sentencias)].sort(), [...SENTENCIAS_PERMITIDAS].sort());
  // Ninguna consulta de filas de usuarios ni de hashes.
  assert.equal(sentencias.some((sql) => /`usuarios`|password_hash|correo/.test(sql)), false);
  // BIGINT como texto.
  assert.ok(configuraciones.every((configuracion) => configuracion.bigNumberStrings === true));
  // La clave ficticia no aparece.
  assert.equal(salida.includes(CLAVE_FICTICIA), false);
});

// Comprueba identidades incorrectas.
test('verificador: cuenta, sesión o base distintas detienen antes de metadatos', async () => {
  // Recorre cada alteración.
  for (const cambio of [{ cuenta: 'MARCADOR@localhost' }, { sesion: 'MARCADOR@localhost' }, { base: 'MARCADOR' }]) {
    // Ejecuta.
    const { codigo, sentencias, todo } = await ejecutar(cambio);
    // Falla.
    assert.equal(codigo, 1);
    // No consulta metadatos ni roles.
    assert.equal(sentencias.some((sql) => /information_schema|`roles`/.test(sql)), false);
    // No imprime el valor recibido.
    assert.equal(todo.includes('MARCADOR'), false);
  }
});

// Comprueba visibilidad parcial y diferencias sin imprimir valores ajenos.
test('verificador: visibilidad parcial y estructuras distintas no cumplen ni filtran valores', async () => {
  // Columnas de referencia.
  const completas = columnasSimuladas();
  // Casos con el texto que debe aparecer.
  const casos = [
    // Solo dos tablas.
    [{ tablas: ['roles', 'usuarios'] }, /NO CUMPLE 21 tablas oficiales visibles \(visibles: 2;/],
    // Ninguna tabla.
    [{ tablas: [] }, /NO CUMPLE 21 tablas oficiales visibles \(visibles: 0;/],
    // Una tabla adicional con nombre que no debe mostrarse.
    [{ tablas: [...TABLAS_ESPERADAS, 'MARCADOR_TABLA'] }, /adicionales: 1\)/],
    // Solo columnas de los modelos.
    [{ columnas: completas.filter((columna) => ['roles', 'usuarios'].includes(columna.tabla)) }, /NO CUMPLE 8 columnas ENUM oficiales visibles \(visibles: 1;/],
    // Sin columnas.
    [{ columnas: [] }, /NO CUMPLE Modelo de usuarios/],
    // Un ENUM con otros valores.
    [{ columnas: completas.map((columna) => (columna.tabla === 'pagos' && columna.columna === 'metodo' ? { ...columna, tipo: "enum('MARCADOR')" } : columna)) }, /sin coincidencia: pagos\.metodo\)/],
    // Sin roles visibles.
    [{ roles: [] }, /NO CUMPLE BIGINT de roles llega como texto/],
    // Un tercer rol.
    [{ roles: [{ id_rol: '1', nombre: 'Administrador' }, { id_rol: '2', nombre: 'Usuario' }, { id_rol: '3', nombre: 'MARCADOR' }] }, /NO CUMPLE Lectura de roles/],
    // Identificador numérico.
    [{ roles: [{ id_rol: 1, nombre: 'Administrador' }, { id_rol: 2, nombre: 'Usuario' }] }, /NO CUMPLE BIGINT de roles/],
    // Pérdida de precisión.
    [{ numero: '9007199254740992' }, /NO CUMPLE BIGINT grande/]
  ];
  // Recorre los casos.
  for (const [cambio, esperado] of casos) {
    // Ejecuta.
    const { codigo, salida, todo } = await ejecutar(cambio);
    // Falla.
    assert.equal(codigo, 1);
    // Muestra el incumplimiento.
    assert.match(salida, esperado);
    // No filtra valores recibidos.
    assert.equal(todo.includes('MARCADOR'), false);
  }
});

// Comprueba que un cierre fallido tras comprobaciones correctas no se presente como éxito.
test('verificador: un cierre fallido tras cumplir todo informa no completado y devuelve 1', async () => {
  // Constructor cuyo close rechaza.
  class CierreRechazado extends Sequelize {
    // Simula un fallo del cierre de la instancia.
    async close() {
      // Cierra de verdad el grupo simulado antes de fallar.
      await super.close();
      // Lanza un error con un marcador que no debe imprimirse.
      throw new Error('MARCADOR-CIERRE');
    }
  }
  // Cubre el error del controlador, que el grupo absorbe, y el rechazo de close.
  for (const cambio of [{ fallos: { errorCierre: new Error('MARCADOR-CIERRE') } }, { Constructor: CierreRechazado }]) {
    // Ejecuta con todas las comprobaciones correctas.
    const { codigo, salida, errores, todo } = await ejecutar(cambio);
    // Las comprobaciones llegaron a cumplirse.
    assert.match(salida, /Resultado: 8 cumplen, 0 no cumplen\./);
    // Aun así el código no es de éxito.
    assert.equal(codigo, 1);
    // Informa que no se completó.
    assert.match(errores, /^NO COMPLETADA en la fase cierre/);
    // Sin detalle original.
    assert.equal(todo.includes('MARCADOR'), false);
  }
});

// Comprueba errores en conexión, consultas y contraseña.
test('verificador: los errores producen mensajes fijos sin detalle ni clave', async () => {
  // Error de acceso con datos sensibles simulados.
  const denegado = Object.assign(new Error(`MARCADOR ${CLAVE_FICTICIA}`), { code: 'ER_ACCESS_DENIED_ERROR' });
  // Casos con su mensaje esperado.
  const casos = [
    // Acceso rechazado.
    [{ fallos: { errorConexion: denegado } }, /MySQL rechazó el acceso/],
    // Fallo de identidad.
    [{ fallaEn: 'CURRENT_USER' }, /fase identidad: La verificación falló/],
    // Fallo de metadatos.
    [{ fallaEn: 'information_schema.columns' }, /fase metadatos: La verificación falló/],
    // Fallo del modelo.
    [{ fallaEn: 'FROM `roles`' }, /fase modelos: La verificación falló/],
    // Fallo de la contraseña con código heredado de Object.
    [{ leerContrasena: async () => { throw Object.assign(new Error(CLAVE_FICTICIA), { codigo: 'constructor' }); } }, /fase contraseña: La verificación falló/]
  ];
  // Recorre.
  for (const [cambio, esperado] of casos) {
    // Ejecuta.
    const { codigo, errores, todo } = await ejecutar(cambio);
    // Falla.
    assert.equal(codigo, 1);
    // Mensaje fijo.
    assert.match(errores, esperado);
    // Sin marcadores, SQL ni funciones impresas.
    assert.equal(/MARCADOR|SELECT|function|\bat /.test(todo), false, todo);
  }
  // Un error cuyas propiedades lanzan usa el mensaje genérico.
  assert.match(mensajeSeguro({ get codigo() { throw new Error('MARCADOR'); } }), /^La verificación falló/);
});

// Comprueba que la depuración o los argumentos impidan pedir la contraseña.
test('verificador: depuración o argumentos devuelven 2 sin pedir clave ni conectar', async () => {
  // Recorre cada condición.
  for (const cambio of [{ env: { DEBUG: 'MARCADOR' } }, { env: { NODE_DEBUG: 'MARCADOR' } }, { env: { NODE_OPTIONS: 'MARCADOR' } }, { execArgv: ['--inspect'] }, { argv: ['node', 'script', 'MARCADOR'] }]) {
    // Registra si se pidió la clave.
    let pedida = false;
    // Ejecuta.
    const { codigo, todo, configuraciones } = await ejecutar({ ...cambio, leerContrasena: async () => { pedida = true; return CLAVE_FICTICIA; } });
    // Código de no ejecución.
    assert.equal(codigo, 2);
    // Sin petición.
    assert.equal(pedida, false);
    // Sin conexión.
    assert.equal(configuraciones.length, 0);
    // Sin valores en la salida.
    assert.equal(todo.includes('MARCADOR'), false);
  }
});

// Comprueba la restricción de sentencias.
test('verificador: el controlador restringido rechaza textos y formas fuera de la lista', () => {
  // Prepara el controlador falso.
  const { controlador, sentencias } = controladorFalso(() => []);
  // Abre una conexión restringida.
  const conexion = crearControladorRestringido(controlador).createConnection({});
  // Función de retorno sin efectos.
  const retorno = () => {};
  // Texto permitido que sirve de base.
  const permitido = SENTENCIAS_PERMITIDAS[1];
  // Textos que deben rechazarse, incluidos varios que empiezan por SELECT.
  const textos = ['SELECT SLEEP(10)', "SELECT * FROM usuarios INTO OUTFILE 'x'", 'SELECT password_hash FROM usuarios', 'SELECT GET_LOCK(\'a\', 1)', `${permitido}; DROP TABLE x`, `${permitido} FOR UPDATE`, ` ${permitido}`, permitido.toLowerCase(), 'DELETE FROM x', "SET time_zone = '+00:00'", 'SHOW GRANTS'];
  // Recorre los textos.
  for (const sql of textos) assert.throws(() => conexion.query({ sql }, retorno), /sentencia_no_permitida/, sql);
  // Rechaza valores añadidos en el objeto.
  assert.throws(() => conexion.query({ sql: permitido, values: [1] }, retorno), /sentencia_no_permitida/);
  // Rechaza valores como segundo argumento.
  assert.throws(() => conexion.query(permitido, [1], retorno), /sentencia_no_permitida/);
  // Rechaza la ausencia de sentencia.
  assert.throws(() => conexion.query(undefined, retorno), /sentencia_no_permitida/);
  // Rechaza las sentencias preparadas.
  assert.throws(() => conexion.execute(permitido), /sentencia_no_permitida/);
  // Nada llegó al controlador.
  assert.deepEqual(sentencias, []);
});
