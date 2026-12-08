// TSK-045 (paso 7). Comprobaciones de solo lectura de la base aprobada (DERCAS 7.4.3).
// No abre conexiones por sí mismo, no lee configuración y no imprime: recibe dependencias y devuelve resultados.

// Datos no secretos de la conexión confirmada por el propietario.
export const DESTINO = Object.freeze({
  // Dirección de bucle local: la conexión no sale del equipo.
  host: '127.0.0.1',
  // Puerto del servidor MySQL local indicado.
  port: 3306,
  // Nombre de la base aprobada.
  database: 'licoreria_junin_currinchero_v32',
  // Cuenta de solo lectura autorizada; el nombre no es la contraseña.
  username: 'currinchero_lect'
});

// Nombres de las 21 tablas del SQL oficial, escritos juntos y separados por espacios.
export const TABLAS_ESPERADAS = Object.freeze([
  // Identidad, permisos y catálogo.
  'roles', 'usuarios', 'permisos', 'rol_permisos', 'categorias', 'productos',
  // Inventario, direcciones y pedidos.
  'inventarios', 'movimientos_inventario', 'direcciones', 'pedidos', 'pedido_detalles',
  // Ventas y pagos.
  'ventas', 'venta_detalles', 'pagos', 'comprobantes_pago', 'historial_estados_pedido',
  // Avisos, soporte, configuración y auditoría.
  'notificaciones', 'solicitudes_soporte', 'respuestas_soporte', 'configuracion_negocio', 'auditorias'
]);

// Las 8 columnas ENUM del SQL oficial con sus valores en el mismo orden.
export const ENUM_ESPERADOS = Object.freeze({
  // Estado de la cuenta.
  'usuarios.estado': "enum('activo','inactivo','bloqueado')",
  // Tipo de movimiento de inventario.
  'movimientos_inventario.tipo': "enum('entrada','salida','ajuste','venta','reversion')",
  // Estado del pedido.
  'pedidos.estado': "enum('pendiente','confirmado','en_preparacion','preparado','entregado','cancelado')",
  // Forma de entrega del pedido.
  'pedidos.modalidad_entrega': "enum('retiro','domicilio')",
  // Estado de la venta.
  'ventas.estado': "enum('registrada','anulada')",
  // Método de pago permitido.
  'pagos.metodo': "enum('efectivo','banca_movil')",
  // Estado del pago.
  'pagos.estado': "enum('pendiente','en_verificacion','confirmado','rechazado')",
  // Estado de la solicitud de soporte.
  'solicitudes_soporte.estado': "enum('pendiente','en_atencion','resuelta')"
});

// Consulta la identidad efectiva (CURRENT_USER), la declarada (USER) y la base seleccionada.
const SQL_IDENTIDAD = 'SELECT CURRENT_USER() AS cuenta, USER() AS sesion, DATABASE() AS base';
// Lista solo los nombres de las tablas base visibles de la base seleccionada, sin leer filas del negocio.
const SQL_TABLAS = "SELECT table_name AS tabla FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'";
// Obtiene la definición de las columnas visibles de la base seleccionada, también sin leer filas del negocio.
const SQL_COLUMNAS = 'SELECT table_name AS tabla, column_name AS columna, column_type AS tipo, is_nullable AS nulo FROM information_schema.columns WHERE table_schema = DATABASE()';
// Pide un entero mayor que el máximo exacto de JavaScript para comprobar que llega como texto; no usa tablas.
const SQL_BIGINT = 'SELECT CAST(9007199254740993 AS SIGNED) AS valor';

// Lista cerrada de textos que este verificador puede enviar por query; la comparación es exacta.
export const SENTENCIAS_PERMITIDAS = Object.freeze([
  // Consulta de versión que Sequelize 6.37.8 genera al abrir la primera conexión.
  'SELECT VERSION() as `version`',
  // Identidad y base seleccionada.
  SQL_IDENTIDAD,
  // Nombres de tablas.
  SQL_TABLAS,
  // Definición de columnas.
  SQL_COLUMNAS,
  // Texto que Sequelize 6.37.8 genera para leer el catálogo de roles.
  'SELECT `id_rol`, `nombre` FROM `roles` AS `Rol` LIMIT 3;',
  // Constante de precisión numérica.
  SQL_BIGINT
]);

// Envuelve el controlador para rechazar en query todo texto ajeno a la lista cerrada.
// Es una restricción del programa; no sustituye los permisos de la cuenta en MySQL ni cubre otros métodos del controlador.
export function crearControladorRestringido(controlador, { alFallarCierre = () => {} } = {}) { // alFallarCierre avisa de un cierre erróneo.
  // Devuelve un objeto con la única operación que Sequelize necesita para conectar.
  return {
    // Crea la conexión con la configuración que entregue Sequelize.
    createConnection(configuracion) {
      // Delega la creación en el controlador real o en el doble de las pruebas.
      const conexion = controlador.createConnection(configuracion);
      // Conserva la operación original enlazada a su conexión.
      const consultar = conexion.query.bind(conexion);
      // Sustituye query por una versión que revisa la forma y el texto antes de enviarlo.
      conexion.query = (sentencia, retorno, ...sobrantes) => {
        // Admite la forma de texto y la forma de objeto cuya única propiedad es sql.
        const soloTexto = typeof sentencia === 'string' || Object.keys(sentencia ?? {}).join() === 'sql';
        // Lee el texto una sola vez para enviar exactamente lo que se revisó.
        const texto = typeof sentencia === 'string' ? sentencia : sentencia?.sql;
        // Rechaza opciones o valores añadidos y cualquier texto que no esté en la lista.
        if (!soloTexto || sobrantes.length > 0 || typeof retorno !== 'function' || !SENTENCIAS_PERMITIDAS.includes(texto)) {
          // Bloquea sin copiar la sentencia en el mensaje.
          throw new Error('sentencia_no_permitida');
        }
        // Envía un objeto nuevo que contiene solo el texto revisado.
        return consultar({ sql: texto }, retorno);
      };
      // Anula las sentencias preparadas, que este verificador no utiliza.
      conexion.execute = () => {
        // Falla para que no exista una segunda vía sin revisión.
        throw new Error('sentencia_no_permitida');
      };
      // Conserva el cierre original; se observa aquí porque el grupo de Sequelize puede absorber sus errores.
      const cerrar = conexion.end?.bind(conexion);
      // Envuelve el cierre solo si el controlador lo ofrece.
      if (cerrar) {
        // Sustituye end por una versión que avisa de los fallos.
        conexion.end = (retorno) => {
          // Cubre el fallo que se lanza de inmediato.
          try {
            // Cierra y revisa el resultado entregado al retorno.
            return cerrar((error) => {
              // Avisa sin transmitir el detalle del error.
              if (error) alFallarCierre();
              // Mantiene el comportamiento esperado por quien pidió el cierre.
              retorno?.(error);
            });
          } catch (error) { // El cierre lanzó antes de usar el retorno.
            // Avisa del fallo.
            alFallarCierre();
            // Propaga para que Sequelize lo trate como siempre.
            throw error;
          }
        };
      }
      // Entrega a Sequelize la conexión protegida.
      return conexion;
    }
  };
}

// Construye las opciones de Sequelize; recibe la contraseña y el controlador ya protegido.
export function opcionesSequelize({ password, controlador }) {
  // Devuelve un objeto nuevo en cada llamada.
  return {
    // Añade host, puerto, base y usuario no secretos.
    ...DESTINO,
    // Entrega la contraseña solo en memoria al constructor.
    password,
    // Selecciona el dialecto MySQL.
    dialect: 'mysql',
    // Usa el controlador restringido a la lista cerrada de sentencias.
    dialectModule: controlador,
    // Desactiva el registro de SQL.
    logging: false,
    // Evita la sentencia SET time_zone que Sequelize enviaría al conectar.
    keepDefaultTimezone: true,
    // Limita el grupo a una conexión y acota las esperas en milisegundos.
    pool: { max: 1, min: 0, acquire: 10000, idle: 1000 },
    // No repite intentos, para no insistir con una credencial rechazada.
    retry: { max: 1 },
    // Pide BIGINT como texto y limita la espera de conexión.
    dialectOptions: { supportBigNumbers: true, bigNumberStrings: true, connectTimeout: 5000 }
  };
}

// Traduce un atributo del modelo al texto de tipo que MySQL publica en information_schema.
export function tipoMysql(atributo) {
  // Obtiene el nombre interno del tipo declarado en Sequelize.
  const clave = atributo.type.key;
  // BIGINT se publica sin longitud.
  if (clave === 'BIGINT') return 'bigint';
  // STRING corresponde a VARCHAR con su longitud.
  if (clave === 'STRING') return `varchar(${atributo.type.options.length})`;
  // DATEONLY corresponde a una columna DATE.
  if (clave === 'DATEONLY') return 'date';
  // DATE de Sequelize corresponde a DATETIME en MySQL.
  if (clave === 'DATE') return 'datetime';
  // ENUM conserva la lista de valores en orden.
  if (clave === 'ENUM') return `enum(${atributo.type.values.map((valor) => `'${valor}'`).join(',')})`;
  // Un tipo no previsto no coincide con ninguna columna y hace fallar la comprobación.
  return 'tipo_no_previsto';
}

// Compara las columnas visibles de una tabla con un modelo: nombres, tipos y admisión de nulos.
function modeloCoincide(modelo, columnas) {
  // Conserva solo las columnas de la tabla que declara el modelo.
  const reales = columnas.filter((columna) => columna.tabla === modelo.tableName);
  // Obtiene los atributos declarados como pares de nombre y definición.
  const atributos = Object.entries(modelo.rawAttributes);
  // Exige la misma cantidad de columnas que de atributos.
  if (reales.length !== atributos.length) return false;
  // Exige que cada atributo tenga una columna equivalente.
  return atributos.every(([nombre, atributo]) => reales.some((columna) => (
    // El nombre de la columna debe ser el del atributo.
    columna.columna === nombre
    // El tipo debe coincidir, ignorando la anchura que versiones antiguas añaden a bigint.
    && String(columna.tipo).replace(/^bigint\(\d+\)$/, 'bigint') === tipoMysql(atributo)
    // La admisión de nulos debe coincidir con allowNull.
    && columna.nulo === (atributo.allowNull === false ? 'NO' : 'YES')
  )));
}

// Ejecuta las comprobaciones y devuelve una lista de resultados sin datos de la base.
export async function verificarLectura({ sequelize, QueryTypes, modelos, alAvanzar = () => {} }) {
  // Reunirá un resultado por comprobación.
  const resultados = [];
  // Añade un resultado con su nombre fijo, si se cumple y un detalle sin datos sensibles.
  const anotar = (nombre, cumple, detalle = '') => resultados.push({ nombre, cumple, detalle });
  // Ejecuta una sentencia fija y devuelve sus filas sin registrarla.
  const leer = (sql) => sequelize.query(sql, { type: QueryTypes.SELECT, logging: false });

  // Informa la fase para poder ubicar un fallo sin mostrar el error.
  alAvanzar('identidad');
  // Espera la fila de identidad.
  const [identidad] = await leer(SQL_IDENTIDAD);
  // Compone la cuenta local esperada.
  const cuentaEsperada = `${DESTINO.username}@localhost`;
  // La identidad es válida solo si cuenta efectiva, usuario de sesión y base son los autorizados.
  const identidadValida = identidad?.cuenta === cuentaEsperada
    // El texto de USER debe empezar por el mismo nombre de cuenta.
    && String(identidad?.sesion).startsWith(`${DESTINO.username}@`)
    // La base seleccionada debe ser la aprobada.
    && identidad?.base === DESTINO.database;
  // Registra solo el sí o no, nunca los valores recibidos.
  anotar('Identidad y base autorizadas', identidadValida);
  // Si la identidad no es la autorizada, no se hace ninguna consulta más.
  if (!identidadValida) return resultados;

  // Marca el inicio de la lectura de metadatos.
  alAvanzar('metadatos');
  // Espera la lista de tablas visibles.
  const tablas = (await leer(SQL_TABLAS)).map((fila) => String(fila.tabla));
  // Calcula qué tablas oficiales no se ven.
  const faltantes = TABLAS_ESPERADAS.filter((tabla) => !tablas.includes(tabla));
  // Cuenta las tablas visibles que no son oficiales, sin nombrarlas.
  const sobrantes = tablas.filter((tabla) => !TABLAS_ESPERADAS.includes(tabla)).length;
  // Exige que lo visible sean las 21 tablas; no descarta objetos ocultos y una ausencia puede deberse a permisos.
  anotar('21 tablas oficiales visibles', faltantes.length === 0 && sobrantes === 0,
    // El detalle usa conteos y nombres tomados de la lista oficial.
    `visibles: ${tablas.length}; no visibles: ${faltantes.join(', ') || 'ninguna'}; adicionales: ${sobrantes}`);

  // Espera la definición de las columnas visibles.
  const columnas = await leer(SQL_COLUMNAS);
  // Conserva las columnas cuyo tipo es ENUM.
  const enumReales = columnas.filter((columna) => String(columna.tipo).startsWith('enum('));
  // Determina qué ENUM oficiales faltan o tienen otros valores.
  const enumDistintos = Object.entries(ENUM_ESPERADOS).filter(([nombre, tipo]) => !enumReales.some(
    // Compara la ubicación y la definición completa.
    (columna) => `${columna.tabla}.${columna.columna}` === nombre && String(columna.tipo) === tipo
  )).map(([nombre]) => nombre);
  // Exige 8 columnas ENUM visibles que coincidan con las oficiales; no descarta columnas ocultas por permisos.
  anotar('8 columnas ENUM oficiales visibles', enumReales.length === 8 && enumDistintos.length === 0,
    // Informa el conteo y los nombres oficiales que no coinciden.
    `visibles: ${enumReales.length}; sin coincidencia: ${enumDistintos.join(', ') || 'ninguna'}`);

  // Compara únicamente los dos modelos que existen en el proyecto.
  for (const modelo of [modelos.rolModel, modelos.usuarioModel]) {
    // Registra la coincidencia de las columnas visibles; no comprueba claves, índices ni restricciones.
    anotar(`Modelo de ${modelo.tableName}: columnas visibles, tipos y nulos`, modeloCoincide(modelo, columnas));
  }

  // Marca el inicio de la única lectura de filas, hecha con el modelo de roles; no se leen filas de usuarios.
  alAvanzar('modelos');
  // Lee el catálogo de roles, que no contiene datos personales, con un límite que permite detectar un tercero.
  const roles = await modelos.rolModel.findAll({ attributes: ['id_rol', 'nombre'], limit: 3, raw: true, logging: false });
  // Ordena los nombres para compararlos sin depender del orden de la base.
  const nombres = roles.map((rol) => rol.nombre).sort().join(',');
  // Exige exactamente los dos roles aprobados sin mostrar lo leído.
  anotar('Lectura de roles: solo Administrador y Usuario', nombres === 'Administrador,Usuario');
  // Exige que cada identificador leído llegue como texto y que exista al menos uno.
  anotar('BIGINT de roles llega como texto', roles.length > 0 && roles.every((rol) => typeof rol.id_rol === 'string'));

  // Marca la comprobación de precisión numérica.
  alAvanzar('bigint');
  // Espera la fila con el entero de prueba.
  const [numero] = await leer(SQL_BIGINT);
  // La igualdad estricta con texto demuestra que no se perdió precisión.
  anotar('BIGINT grande conserva precisión', numero?.valor === '9007199254740993');

  // Entrega los resultados al programa de arranque.
  return resultados;
}
