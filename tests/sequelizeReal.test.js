// TSK-045. Pruebas de los modelos y del repositorio con las librerías Sequelize y mysql2 reales.
// La conexión es un sustituto explícito: estas pruebas no demuestran nada sobre un servidor MySQL ni sobre su esquema.

// Importa las aserciones estrictas de Node para comparar resultados sin conversiones implícitas.
import assert from 'node:assert/strict';
// Importa el emisor de eventos para simular el objeto de conexión que entrega el controlador.
import { EventEmitter } from 'node:events';
// Importa createRequire para cargar librerías CommonJS y poder observar el uuid que recibe Sequelize.
import { createRequire } from 'node:module';
// Importa net para interceptar únicamente el método connect de net.Socket en este proceso.
import net from 'node:net';
// Importa el ejecutor de pruebas y el gancho que se ejecuta al terminar el archivo.
import test, { after } from 'node:test';
// Importa inspect para revisar todo el contenido que expondría un error.
import { inspect } from 'node:util';

// Importa la composición real de los modelos de identidad del proyecto.
import { definirModelosCuenta } from '../src/models/index.js';
// Importa el repositorio real de lectura de cuentas del proyecto.
import { crearCuentaRepository } from '../src/repositories/cuentaRepository.js';

// Crea una función require que resuelve paquetes desde la ubicación de este archivo.
const require = createRequire(import.meta.url);
// Conserva el método original para restaurarlo cuando terminen las pruebas del archivo.
const connectOriginal = net.Socket.prototype.connect;
// Cuenta solo las llamadas que lleguen al reemplazo de net.Socket.prototype.connect, no toda la actividad de red.
let intentosRed = 0;
// Reemplaza ese método como salvaguarda parcial: no cubre las importaciones estáticas ya evaluadas, DNS, UDP, otros procesos o hilos ni código nativo.
net.Socket.prototype.connect = function bloquear() {
  // Registra que alguien intentó conectar un socket.
  intentosRed += 1;
  // Detiene el intento con un error reconocible antes de que el socket se conecte.
  throw new Error('red-no-permitida');
};
// Programa la restauración para que el reemplazo no sobreviva a las pruebas de este archivo.
after(() => {
  // Devuelve a net.Socket su método original.
  net.Socket.prototype.connect = connectOriginal;
});

// Crea un require que resuelve igual que el módulo de utilidades de Sequelize, el cual carga uuid.
const requireDeSequelize = createRequire(require.resolve('sequelize/lib/utils'));
// Carga uuid antes que Sequelize para poder envolver sus funciones.
const uuid = requireDeSequelize('uuid');
// Acumula cuántas veces se invoca cada función de uuid a través de los envoltorios.
const llamadasUuid = {};
// Reunirá las funciones observadas y las constantes originales.
const uuidObservado = {};
// Recorre cada elemento que uuid exporta, con su nombre y su valor.
for (const [nombre, valor] of Object.entries(uuid)) {
  // Distingue las constantes, que se copian, de las funciones, que se envuelven.
  if (typeof valor !== 'function') {
    // Copia la constante sin modificarla.
    uuidObservado[nombre] = valor;
  } else {
    // Sustituye la función por un envoltorio que recibe los mismos argumentos.
    uuidObservado[nombre] = (...argumentos) => {
      // Suma una invocación a la función observada, empezando en cero.
      llamadasUuid[nombre] = (llamadasUuid[nombre] ?? 0) + 1;
      // Delega en la función original y devuelve su resultado.
      return valor(...argumentos);
    };
  }
}
// Coloca el objeto observado en la caché para que Sequelize lo reciba al requerir uuid.
require.cache[requireDeSequelize.resolve('uuid')].exports = uuidObservado;
// Carga la librería real después de preparar la observación y el reemplazo de connect.
const { Sequelize, DataTypes, Transaction } = require('sequelize');

// Crea una instancia real de Sequelize cuya conexión responde con las filas o el error que elija la prueba.
function montar({
  // Filas que devolverá la conexión sustituida; por defecto ninguna.
  filas = [],
  // Error que devolverá la conexión sustituida; por defecto no hay fallo.
  error = null,
  // Opciones adicionales para el constructor de Sequelize.
  opciones = {}
} = {}) {
  // Construye Sequelize para MySQL sin credenciales, sin servidor y sin registro de consultas salvo que se pida.
  const sequelize = new Sequelize({ dialect: 'mysql', logging: false, ...opciones });
  // Guardará las sentencias SQL que Sequelize intente ejecutar.
  const sentencias = [];
  // Guardará los parámetros que acompañen a cada sentencia preparada.
  const enlazados = [];
  // Define el objeto que ocupa el lugar de una conexión MySQL.
  const conexion = {
    // Recibe la sentencia generada y la función con la que se devuelve el resultado.
    query({ sql }, retorno) {
      // Registra la sentencia para que la prueba pueda examinarla.
      sentencias.push(sql);
      // Responde de forma asíncrona, como haría un controlador, sin consultar nada.
      queueMicrotask(() => retorno(error, filas));
      // Ofrece el método que Sequelize invoca sobre el objeto devuelto por query.
      return { setMaxListeners() {} };
    },
    // Recibe por separado el texto con marcadores, los parámetros y la función de retorno, como mysql2.execute.
    execute(sql, parametros, retorno) {
      // Registra la sentencia preparada en el mismo historial.
      sentencias.push(sql);
      // Registra los parámetros tal como los entregó Sequelize.
      enlazados.push(parametros);
      // Responde de forma asíncrona sin consultar nada.
      queueMicrotask(() => retorno(error, filas));
      // Ofrece el método que Sequelize invoca sobre el objeto devuelto por execute.
      return { setMaxListeners() {} };
    }
  };
  // Entrega el sustituto en lugar de abrir una conexión del grupo.
  sequelize.connectionManager.getConnection = async () => conexion;
  // Anula la liberación porque no existe ninguna conexión real que devolver.
  sequelize.connectionManager.releaseConnection = () => {};
  // Define los modelos del proyecto sobre la librería real.
  const modelos = definirModelosCuenta({ sequelize, DataTypes });
  // Construye el repositorio real con esos modelos.
  const repositorio = crearCuentaRepository(modelos);
  // Devuelve todo lo que las pruebas necesitan observar.
  return { sequelize, modelos, sentencias, enlazados, repositorio };
}

// Construye una fila ficticia con los nombres de columna que Sequelize pide en la unión.
function fila(cambios = {}) {
  // Devuelve valores sintéticos y aplica al final los cambios solicitados por la prueba.
  return {
    // Usa el mayor BIGINT firmado, como texto, para comprobar que no pierde cifras.
    id_usuario: '9223372036854775807',
    // Indica un estado de cuenta permitido por el modelo.
    estado: 'activo',
    // Usa un texto que no es un hash ni una credencial real.
    password_hash: 'hash-ficticio',
    // Representa el nombre del rol obtenido mediante la unión.
    'rol.nombre': 'Usuario',
    // Sobrescribe las columnas que la prueba quiera alterar.
    ...cambios
  };
}

// Genera como texto, sin ejecutarla, la sentencia de creación que Sequelize derivaría de un modelo.
function ddl(sequelize, modelo) {
  // Obtiene el generador de consultas del dialecto MySQL.
  const generador = sequelize.getQueryInterface().queryGenerator;
  // Indica la tabla y el contexto que necesita el generador de columnas.
  const contexto = { table: modelo.getTableName(), context: 'createTable' };
  // Traduce los atributos del modelo a definiciones de columna.
  const columnas = generador.attributesToSQL(modelo.rawAttributes, contexto);
  // Devuelve el texto SQL compuesto; no se envía a ninguna parte.
  return generador.createTableQuery(modelo.getTableName(), columnas, modelo.options);
}

// Comprueba que Sequelize acepte las definiciones de los modelos y su asociación.
test('real: acepta modelos, no añade columnas y asocia Usuario con Rol', () => {
  // Monta la instancia y extrae los modelos y el registro de sentencias.
  const { modelos: { usuarioModel, rolModel }, sentencias } = montar();
  // Confirma que Roles conserva exactamente sus cinco columnas.
  assert.deepEqual(Object.keys(rolModel.rawAttributes), ['id_rol', 'nombre', 'descripcion', 'created_at', 'updated_at']);
  // Confirma que Usuarios conserva exactamente sus diez columnas.
  assert.deepEqual(Object.keys(usuarioModel.rawAttributes), ['id_usuario', 'id_rol', 'nombre_completo', 'correo', 'telefono', 'password_hash', 'fecha_nacimiento', 'estado', 'nota_administrativa', 'created_at', 'updated_at']);
  // Comprueba que la asociación sea de pertenencia: cada usuario tiene un rol.
  assert.equal(usuarioModel.associations.rol.associationType, 'BelongsTo');
  // Comprueba que la asociación use la clave foránea prevista.
  assert.equal(usuarioModel.associations.rol.foreignKey, 'id_rol');
  // Verifica que definir los modelos no emitiera ninguna sentencia por la conexión sustituida.
  assert.equal(sentencias.length, 0);
});

// Comprueba fragmentos concretos del DDL derivado, solo como texto; no compara el esquema completo.
test('real: fragmentos del DDL derivado muestran tipos, nulos, valores por defecto y clave foránea esperados', () => {
  // Monta la instancia con sus modelos.
  const { sequelize, modelos, sentencias } = montar();
  // Genera el texto de creación de la tabla de roles.
  const roles = ddl(sequelize, modelos.rolModel);
  // Genera el texto de creación de la tabla de usuarios.
  const usuarios = ddl(sequelize, modelos.usuarioModel);
  // Comprueba que ninguna columna se declare sin signo.
  assert.equal(/UNSIGNED/.test(roles + usuarios), false);
  // Comprueba que el estado conserve el ENUM, la obligatoriedad y el valor por defecto.
  assert.match(usuarios, /`estado` ENUM\('activo', 'inactivo', 'bloqueado'\) NOT NULL DEFAULT 'activo'/);
  // Comprueba que la fecha de nacimiento sea una columna DATE.
  assert.match(usuarios, /`fecha_nacimiento` DATE,/);
  // Comprueba que las marcas de tiempo sean DATETIME sin NOT NULL ni DEFAULT.
  assert.match(usuarios, /`created_at` DATETIME, `updated_at` DATETIME,/);
  // Comprueba que la clave foránea hacia roles no aplique cascadas.
  assert.match(usuarios, /FOREIGN KEY \(`id_rol`\) REFERENCES `roles` \(`id_rol`\) ON DELETE NO ACTION ON UPDATE NO ACTION/);
  // Verifica que generar el texto no ejecutara ninguna sentencia por la conexión sustituida.
  assert.equal(sentencias.length, 0);
});

// Comprueba la consulta que genera el repositorio y su respuesta cuando no existe la cuenta.
test('real: la consulta del repositorio usa LEFT JOIN, pide solo lo necesario y sin filas da null', async () => {
  // Monta una conexión que no devuelve filas.
  const { repositorio, sentencias, enlazados } = montar({ filas: [] });
  // Espera la búsqueda y comprueba que la ausencia de cuenta se entregue como null.
  assert.equal(await repositorio.buscarCuentaPorCorreo('persona.sintetica@example.test'), null);
  // Comprueba que la búsqueda generara una única sentencia.
  assert.equal(sentencias.length, 1);
  // Comprueba que la unión con roles sea izquierda y use el alias aprobado.
  assert.match(sentencias[0], /LEFT OUTER JOIN `roles` AS `rol` ON `Usuario`\.`id_rol` = `rol`\.`id_rol`/);
  // Comprueba que pida el hash de forma expresa, necesario para verificar la contraseña.
  assert.match(sentencias[0], /`Usuario`\.`password_hash`/);
  // Comprueba la minimización de datos: no pide datos personales innecesarios.
  assert.equal(/nombre_completo|telefono|fecha_nacimiento/.test(sentencias[0]), false);
  // Comprueba que filtre solo por correo con un marcador; LIMIT 1 aparece porque el criterio ya no es un valor primitivo.
  assert.match(sentencias[0], /WHERE `Usuario`\.`correo` = \? LIMIT 1;$/);
  // Comprueba que el correo viaje como único parámetro.
  assert.deepStrictEqual(enlazados, [['persona.sintetica@example.test']]);
});

// Comprueba la separación entre SQL y valor que Sequelize entrega al controlador; no ejecuta MySQL ni activa ningún sql_mode.
test('real: comillas, barras y marcadores van como parámetro y no alteran el texto SQL', async () => {
  // Monta una conexión sin filas y una referencia con un correo corriente.
  const { repositorio, sentencias, enlazados } = montar();
  // Genera la sentencia de referencia.
  await repositorio.buscarCuentaPorCorreo('referencia@example.test');
  // Reúne valores que afectarían a un literal escapado, con o sin NO_BACKSLASH_ESCAPES, o a la sustitución de marcadores.
  const valores = ["a' OR '1'='1\\", "\\' OR 1=1 -- ", "a'';--@example.test", '"@example.test', '$correo', '$1$$?:correo', ''];
  // Recorre cada valor.
  for (const valor of valores) {
    // Ejecuta la búsqueda con el valor ficticio.
    await repositorio.buscarCuentaPorCorreo(valor);
    // El texto SQL es idéntico al de referencia: no depende del valor ni de cómo el servidor interprete las barras.
    assert.equal(sentencias.at(-1), sentencias[0]);
    // El valor llega sin escapes ni cambios como único parámetro.
    assert.deepStrictEqual(enlazados.at(-1), [valor]);
  }
  // La sentencia contiene exactamente un marcador posicional.
  assert.equal(sentencias[0].split('?').length, 2);
  // Todas las búsquedas usaron la vía preparada, que es la única que registra parámetros.
  assert.equal(enlazados.length, sentencias.length);
});

// Comprueba la conversión de una fila con rol y la respuesta ante una fila sin rol.
test('real: raw con nest entrega el rol anidado y una unión vacía produce rol_inconsistente', async () => {
  // Monta una conexión que devuelve una fila completa.
  const completa = montar({ filas: [fila()] });
  // Busca la cuenta a través del repositorio real.
  const cuenta = await completa.repositorio.buscarCuentaPorCorreo('x@example.test');
  // Comprueba que devuelva solo cuatro datos y que el identificador conserve todas sus cifras.
  assert.deepStrictEqual(cuenta, { id_usuario: '9223372036854775807', rol: 'Usuario', estado: 'activo', password_hash: 'hash-ficticio' });
  // Monta una fila cuya unión izquierda no encontró ningún rol.
  const rota = montar({ filas: [fila({ 'rol.nombre': null })] });
  // Espera el rechazo con el código propio de relación inconsistente.
  await assert.rejects(rota.repositorio.buscarCuentaPorCorreo('x@example.test'), { codigo: 'rol_inconsistente' });
});

// Documenta qué ocurre si el controlador entrega el identificador como número en lugar de texto.
test('real: si el controlador entrega BIGINT como número, el repositorio falla cerrado', async () => {
  // Monta una fila con identificador numérico.
  const { repositorio } = montar({ filas: [fila({ id_usuario: 101 })] });
  // Espera el rechazo: el repositorio no convierte números que podrían haber perdido precisión.
  await assert.rejects(repositorio.buscarCuentaPorCorreo('x@example.test'), { codigo: 'identificador_no_textual' });
});

// Comprueba el alcance por defecto del modelo Usuario.
test('real: defaultScope omite password_hash salvo petición expresa o unscoped', async () => {
  // Monta una conexión sin filas y extrae el modelo.
  const { modelos: { usuarioModel }, sentencias } = montar();
  // Ejecuta una lectura corriente sin indicar columnas.
  await usuarioModel.findOne({ where: { id_usuario: '1' } });
  // Comprueba que esa lectura no pida el hash.
  assert.equal(sentencias[0].includes('password_hash'), false);
  // Ejecuta otra lectura retirando el alcance por defecto.
  await usuarioModel.unscoped().findOne({ where: { id_usuario: '1' } });
  // Comprueba que entonces sí lo pida: el alcance reduce exposición accidental, no es un control de acceso.
  assert.equal(sentencias[1].includes('password_hash'), true);
});

// Comprueba el saneamiento de errores y la supresión del registro con la librería real.
test('real: un error del controlador se sanea y logging false evita registrar la consulta', async () => {
  // Reunirá los mensajes que Sequelize intente registrar.
  const registrado = [];
  // Crea un error de controlador ficticio con un marcador que no debe salir del repositorio.
  const falloControlador = Object.assign(new Error('MARCADOR-CONTROLADOR'), { code: 'ER_FICTICIO' });
  // Define un registro activo en la instancia para comprobar que la consulta lo anula.
  const opciones = { logging: (texto) => registrado.push(texto) };
  // Monta la instancia con el error y el registro preparados.
  const { repositorio, sentencias } = montar({ error: falloControlador, opciones });
  // Captura el error que entrega el repositorio y falla la prueba si la búsqueda tuviera éxito.
  const entregado = await repositorio.buscarCuentaPorCorreo('persona.sintetica@example.test').then(() => assert.fail('debió fallar'), (fallo) => fallo);
  // Comprueba que sea el error fijo de consulta fallida.
  assert.equal(entregado.codigo, 'consulta_fallida');
  // Comprueba que el error, incluso con propiedades ocultas, no revele el correo ni el marcador.
  assert.equal(/persona\.sintetica|MARCADOR/.test(inspect(entregado, { showHidden: true, depth: 5 })), false);
  // Comprueba que la consulta sí se intentara, para que la prueba no sea vacía.
  assert.equal(sentencias.length, 1);
  // Comprueba que la opción de la consulta impidiera registrar el SQL con el correo.
  assert.deepEqual(registrado, []);
});

// Comprueba qué conversión aplica Sequelize a los valores que lee mysql2.
test('real: Sequelize conserva DATE como texto y deja BIGINT al controlador', () => {
  // Monta la instancia.
  const { sequelize } = montar();
  // Obtiene la función interna de conversión que Sequelize entrega a mysql2; puede cambiar entre versiones.
  const convertir = sequelize.connectionManager.constructor._typecast.bind(sequelize.connectionManager);
  // Convierte un campo DATE simulado e identifica si se delega en el controlador.
  const fecha = convertir({ type: 'DATE', string: () => '2000-01-31' }, () => 'por-controlador');
  // Comprueba que la fecha siga como texto, sin transformarse en un objeto Date.
  assert.equal(fecha, '2000-01-31');
  // Convierte un campo BIGINT simulado, que el protocolo llama LONGLONG.
  const entero = convertir({ type: 'LONGLONG', string: () => '101' }, () => 'por-controlador');
  // Comprueba que su conversión quede en manos de mysql2.
  assert.equal(entero, 'por-controlador');
});

// Comprueba la configuración que recibiría mysql2, sustituyendo el controlador para no crear conexiones reales.
test('real: bigNumberStrings es false por defecto y dialectOptions puede activarlo', async () => {
  // Reúne la configuración por defecto y la ajustada, cada una con el valor esperado.
  const casos = [[undefined, false], [{ bigNumberStrings: true }, true]];
  // Recorre ambos casos.
  for (const [dialectOptions, esperado] of casos) {
    // Monta la instancia añadiendo dialectOptions solo cuando el caso las define.
    const { sequelize } = montar({ opciones: dialectOptions ? { dialectOptions } : {} });
    // Guardará la configuración que reciba el controlador.
    let recibida;
    // Sustituye la librería del controlador por una que solo anota los datos.
    sequelize.connectionManager.lib = {
      // Recibe la configuración efectiva que Sequelize habría usado para conectar.
      createConnection(configuracion) {
        // Conserva la configuración para examinarla.
        recibida = configuracion;
        // Crea un objeto con eventos que hace de conexión.
        const falsa = new EventEmitter();
        // Responde sin error a la sentencia de zona horaria, sin ejecutarla.
        falsa.query = (sql, retorno) => retorno(null);
        // Anuncia la conexión simulada después de que Sequelize registre sus escuchas.
        queueMicrotask(() => falsa.emit('connect'));
        // Entrega el objeto simulado.
        return falsa;
      }
    };
    // Ejecuta la preparación real de la conexión sobre el controlador sustituido.
    await sequelize.connectionManager.connect(sequelize.config);
    // Comprueba que Sequelize pida soporte de números grandes.
    assert.equal(recibida.supportBigNumbers, true);
    // Comprueba que la entrega de números grandes como texto dependa de la opción indicada.
    assert.equal(recibida.bigNumberStrings, esperado);
  }
});

// Revisa las llamadas observadas a uuid y el contador de connect; no certifica un aislamiento de red total.
test('real: sin llamadas observadas a v3/v5 de uuid ni a Socket.connect', () => {
  // Anota las llamadas a v4 registradas hasta ahora, tratando la ausencia como cero.
  const previas = llamadasUuid.v4 ?? 0;
  // Crea una instancia sin credenciales para generar un identificador interno.
  const sequelize = new Sequelize({ dialect: 'mysql', logging: false });
  // Construye una transacción en memoria, sin iniciarla, lo que hace que Sequelize invoque v4.
  new Transaction(sequelize, {});
  // Comprueba que la observación funcione, para que la ausencia de v3 y v5 no sea un resultado vacío.
  assert.ok(llamadasUuid.v4 > previas);
  // Comprueba que el envoltorio de v3 no registrara llamadas; otras vías de acceso no se observan.
  assert.equal(llamadasUuid.v3, undefined);
  // Comprueba lo mismo para el envoltorio de v5.
  assert.equal(llamadasUuid.v5, undefined);
  // Comprueba que el reemplazo de connect no registrara llamadas; un cero no demuestra que no existiera actividad de red por otras vías.
  assert.equal(intentosRed, 0);
});
