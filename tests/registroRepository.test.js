// TSK-045 (paso 8). Pruebas del repositorio de registro con Sequelize real y una conexión sustituida.
// No usan MySQL: no demuestran permisos, restricciones, colación ni atomicidad del servidor.

// Comparaciones estrictas para resultados, errores y sentencias.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';
// Muestra también propiedades ocultas, para buscar datos filtrados dentro de un error.
import { inspect } from 'node:util';
// ORM real, para observar el SQL y las transacciones que generaría.
import { Sequelize, DataTypes } from 'sequelize';

// Modelos del proyecto sobre los que opera el repositorio.
import { definirModelosCuenta } from '../src/models/index.js';
// Repositorio cuya escritura se examina.
import { crearRegistroRepository } from '../src/repositories/registroRepository.js';
// Comparador de contraseñas que comparte la forma de hash admitida.
import { verificarContrasena } from '../src/utils/hashContrasena.js';

// Texto con la forma Argon2id aprobada pero formado por letras repetidas: no procede de ninguna contraseña.
const HASH_FICTICIO = `$argon2id$v=19$m=19456,t=2,p=1$${'A'.repeat(22)}$${'B'.repeat(43)}`;

// Cuenta inventada, ya validada y con hash; congelada para que un caso no altere a otro.
const DATOS = Object.freeze({ nombre_completo: 'Persona Ficticia', correo: 'ficticia@example.test', telefono: '0990000000', password_hash: HASH_FICTICIO });

// Prepara el repositorio; roles simula el SELECT, insertId la clave generada y errorInsercion un rechazo de MySQL.
function montar({ roles = [{ id_rol: '2' }], insertId = 41, errorInsercion = null } = {}) {
  // Instancia sin credenciales: nunca llega a abrir una conexión real.
  const sequelize = new Sequelize({ dialect: 'mysql', logging: false });
  // Textos SQL en el orden emitido, para comprobar transacción y ausencia de consultas indebidas.
  const sentencias = [];
  // Valores enlazados del INSERT, que viajan separados del texto.
  const parametros = [];
  // Simula la respuesta del controlador a una sentencia mediante su función de retorno.
  const responder = (sql, retorno) => {
    // Anota la sentencia antes de responder.
    sentencias.push(sql);
    // La respuesta aplazada reproduce que el controlador contesta de forma asíncrona.
    queueMicrotask(() => {
      // El INSERT devuelve el rechazo elegido o la cabecera con la clave generada.
      if (sql.startsWith('INSERT')) retorno(errorInsercion, errorInsercion ? undefined : { insertId, affectedRows: 1 });
      // El único SELECT previsto es el del rol.
      else if (sql.startsWith('SELECT')) retorno(null, roles);
      // START TRANSACTION, COMMIT y ROLLBACK se dan por correctos.
      else retorno(null, []);
    });
    // Sequelize llama a setMaxListeners sobre lo que devuelve el controlador.
    return { setMaxListeners() {} };
  };
  // Ocupa el lugar de la conexión mysql2.
  const conexion = {
    // Vía usada para el SELECT y el control de la transacción.
    query: ({ sql }, retorno) => responder(sql, retorno),
    // Vía de sentencias preparadas que Sequelize usa para el INSERT.
    execute(sql, valores, retorno) {
      // Guarda los valores para comprobar qué se habría escrito.
      parametros.push(valores);
      // Responde con la misma lógica que las consultas de texto.
      return responder(sql, retorno);
    }
  };
  // Hace que Sequelize use la conexión sustituida en lugar del grupo real.
  sequelize.connectionManager.getConnection = async () => conexion;
  // No hay conexión real que devolver al terminar la transacción.
  sequelize.connectionManager.releaseConnection = () => {};
  // Aplica las definiciones y la asociación reales del proyecto.
  const modelos = definirModelosCuenta({ sequelize, DataTypes });
  // Entrega la instancia, lo observado y el repositorio ya construido.
  return { sequelize, sentencias, parametros, repositorio: crearRegistroRepository(modelos) };
}

// Llama al repositorio como lo haría un servicio: dentro de una transacción administrada.
function registrar({ sequelize, repositorio }, datos = DATOS) {
  // Sequelize confirma si la promesa se cumple y revierte si se rechaza.
  return sequelize.transaction((transaction) => repositorio.crearUsuario(datos, { transaction }));
}

// Camino correcto: columnas limitadas, rol fijo, datos enlazados y confirmación.
test('registro repositorio: inserta como Usuario en una transacción y devuelve solo el id', async () => {
  // Rol disponible e inserción sin errores.
  const montaje = montar();
  // Se mezclan privilegios no permitidos para comprobar que el repositorio los ignora.
  const resultado = await registrar(montaje, { ...DATOS, id_rol: '1', estado: 'bloqueado', rol: 'Administrador' });
  // El resultado no incluye hash ni datos personales, solo la clave como texto.
  assert.deepEqual(resultado, { id_usuario: '41' });
  // Aísla el SELECT emitido.
  const [consulta] = montaje.sentencias.filter((sql) => sql.startsWith('SELECT'));
  // Aísla el INSERT emitido.
  const [insercion] = montaje.sentencias.filter((sql) => sql.startsWith('INSERT'));
  // El rol debe obtenerse por el nombre Usuario y no por un id enviado por el cliente.
  assert.match(consulta, /^SELECT `id_rol` FROM `roles` AS `Rol` WHERE `Rol`\.`nombre` = 'Usuario'/);
  // Solo estas seis columnas requieren privilegio INSERT; ni estado ni marcas de tiempo.
  assert.match(insercion, /^INSERT INTO `usuarios` \(`id_rol`,`nombre_completo`,`correo`,`telefono`,`password_hash`,`fecha_nacimiento`\) VALUES /);
  // Marcadores en lugar de valores: los datos no se concatenan en el SQL.
  assert.match(insercion, /VALUES \(\?,\?,\?,\?,\?,\?\);$/);
  // El id_rol enlazado es el leído ('2'), no el enviado ('1'), y la fecha ausente se guarda como NULL.
  assert.deepEqual(montaje.parametros, [['2', DATOS.nombre_completo, DATOS.correo, DATOS.telefono, HASH_FICTICIO, null]]);
  // La transacción debe abrirse antes de cualquier lectura o escritura.
  assert.equal(montaje.sentencias[0], 'START TRANSACTION;');
  // Al no haber errores, lo último es la confirmación.
  assert.equal(montaje.sentencias.at(-1), 'COMMIT;');
});

// Guardas previas: sin transacción o con datos inseguros no se llega a la base.
test('registro repositorio: sin transacción o con datos inválidos no consulta', async () => {
  // Montaje normal cuyo registro de sentencias debe quedar sin lecturas ni escrituras.
  const { repositorio, sequelize, sentencias } = montar();
  // Llamar sin transacción dejaría la cuenta confirmada sin posibilidad de revertirla.
  await assert.rejects(repositorio.crearUsuario(DATOS), { codigo: 'transaccion_requerida' });
  // Una transacción marcada como terminada ya no puede proteger la escritura.
  await assert.rejects(repositorio.crearUsuario(DATOS, { transaction: { commit() {}, finished: 'commit' } }), { codigo: 'transaccion_requerida' });
  // Ninguno de los dos intentos envió sentencias.
  assert.deepEqual(sentencias, []);
  // Contraseña en claro, correo vacío, fecha numérica y ausencia total de datos.
  for (const datos of [{ ...DATOS, password_hash: 'texto-plano' }, { ...DATOS, correo: '' }, { ...DATOS, fecha_nacimiento: 5 }, null]) {
    // Cada uno se rechaza como entrada inválida dentro de una transacción real.
    await assert.rejects(registrar({ sequelize, repositorio }, datos), { codigo: 'entrada_invalida' });
  }
  // Pudo abrirse y revertirse la transacción, pero sin SELECT ni INSERT.
  assert.equal(sentencias.some((sql) => /^(SELECT|INSERT)/.test(sql)), false);
});

// Regresión: un hash con caracteres añadidos al final no puede pasar la expresión compartida.
test('registro repositorio: un hash con salto de línea final se rechaza al guardar y al comparar', async () => {
  // Prueba los finales de línea habituales y los separadores Unicode que JavaScript también considera de línea.
  for (const sufijo of ['\n', '\r', '\r\n', ' ', ' ']) {
    // Construye el hash alterado a partir del que sí tiene la forma aprobada.
    const alterado = `${HASH_FICTICIO}${sufijo}`;
    // Montaje nuevo para observar solo este intento.
    const montaje = montar();
    // El repositorio debe negarse a persistirlo.
    await assert.rejects(registrar(montaje, { ...DATOS, password_hash: alterado }), { codigo: 'entrada_invalida' });
    // No debe haber llegado a leer el rol ni a insertar.
    assert.equal(montaje.sentencias.some((sql) => /^(SELECT|INSERT)/.test(sql)), false);
    // El comparador debe rechazar el formato antes de ejecutar Argon2id.
    await assert.rejects(verificarContrasena('clave ficticia', alterado), { name: 'TypeError', message: 'Hash almacenado no admitido.' });
  }
});

// Sin el rol Usuario utilizable no puede crearse una cuenta.
test('registro repositorio: sin rol Usuario válido no inserta y revierte', async () => {
  // Rol inexistente y rol cuyo id llega como número en vez de texto.
  for (const roles of [[], [{ id_rol: 2 }]]) {
    // Simula esa respuesta del SELECT.
    const montaje = montar({ roles });
    // El fallo identifica que el rol no está disponible.
    await assert.rejects(registrar(montaje), { codigo: 'rol_no_disponible' });
    // No se intentó escribir un usuario.
    assert.equal(montaje.sentencias.some((sql) => sql.startsWith('INSERT')), false);
    // La transacción administrada termina revirtiendo.
    assert.equal(montaje.sentencias.at(-1), 'ROLLBACK;');
  }
});

// RF-004 y saneamiento: el duplicado se distingue internamente sin exponer datos.
test('registro repositorio: el duplicado de correo y otros errores se sanean y revierten', async () => {
  // Imita el error 1062 de mysql2 para la clave indicada, con correo y SQL dentro como el real.
  const duplicado = (clave) => Object.assign(new Error(`Duplicate entry 'ficticia@example.test' for key '${clave}'`), { code: 'ER_DUP_ENTRY', errno: 1062, sqlState: '23000', sql: 'INSERT MARCADOR' });
  // Dos nombres posibles de la clave del correo, otra clave única y un fallo cualquiera.
  const casos = [[duplicado('usuarios.correo'), 'correo_duplicado'], [duplicado('correo'), 'correo_duplicado'], [duplicado('PRIMARY'), 'escritura_fallida'], [new Error('MARCADOR'), 'escritura_fallida']];
  // Examina cada rechazo con su categoría esperada.
  for (const [errorInsercion, codigo] of casos) {
    // El INSERT simulado fallará con ese error.
    const montaje = montar({ errorInsercion });
    // Obtiene el error que llega a quien llama y falla la prueba si hubiera éxito.
    const error = await registrar(montaje).then(() => assert.fail('debió fallar'), (fallo) => fallo);
    // Solo la clave del correo se clasifica como duplicado.
    assert.equal(error.codigo, codigo);
    // El error entregado no arrastra correo, hash, SQL ni el mensaje de MySQL.
    assert.equal(/ficticia@|argon2|MARCADOR|Duplicate/.test(inspect(error, { depth: 5, showHidden: true })), false);
    // El fallo de escritura revierte la transacción.
    assert.equal(montaje.sentencias.at(-1), 'ROLLBACK;');
    // No existe un SELECT de usuarios previo, que abriría una carrera y exigiría más permisos.
    assert.equal(montaje.sentencias.some((sql) => sql.startsWith('SELECT') && sql.includes('usuarios')), false);
  }
});

// Una clave generada que no sea fiable no debe confirmarse ni devolverse.
test('registro repositorio: un identificador no disponible revierte', async () => {
  // Cero y un número por encima del entero seguro de JavaScript.
  for (const insertId of [0, 9007199254740992]) {
    // El INSERT simulado entrega esa clave.
    const montaje = montar({ insertId });
    // Se rechaza el identificador.
    await assert.rejects(registrar(montaje), { codigo: 'identificador_no_disponible' });
    // La cuenta se revierte.
    assert.equal(montaje.sentencias.at(-1), 'ROLLBACK;');
  }
  // El máximo BIGINT recibido como texto debe conservar todas sus cifras.
  assert.deepEqual(await registrar(montar({ insertId: '9223372036854775807' })), { id_usuario: '9223372036854775807' });
});
