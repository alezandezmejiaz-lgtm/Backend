// TSK-045 (R1), capa repositories. Lee la identidad que consume la decisión de inicio de sesión (parte de RF-007, RF-008 y RF-012).
// No crea conexiones ni modifica datos: recibe los modelos y solo invoca findOne con opciones.
// El correo viaja como parámetro enlazado (RNF-013); el único fragmento SQL propio es el marcador constante $correo.
// Requiere que usuarioModel declare su asociación con rolModel mediante el alias 'rol' y la clave foránea usuarios.id_rol.

// Forma textual que puede tener un BIGINT con signo: un signo menos opcional seguido solo de cifras.
const TEXTO_DECIMAL = /^-?[0-9]+$/;

// Error propio del repositorio: lleva un código fijo y nunca la consulta, la fila ni el error original.
export class ErrorCuentaRepository extends Error {
  // Recibe el código interno que identifica la categoría del fallo.
  constructor(codigo) {
    // Usa siempre el mismo mensaje para no revelar datos personales ni detalles de la base de datos.
    super('No fue posible leer la cuenta.');
    // Asigna un nombre reconocible para distinguir este error durante un diagnóstico interno.
    this.name = 'ErrorCuentaRepository';
    // Conserva la categoría fija, que no contiene ningún valor recibido.
    this.codigo = codigo;
  }
}

// Crea el repositorio con modelos inyectados, lo que permite probarlo sin Sequelize ni base de datos.
export function crearCuentaRepository({ usuarioModel, rolModel } = {}) { // El objeto vacío por defecto lleva al error controlado.
  // Toma la instancia de Sequelize a la que pertenece el modelo, necesaria para declarar el marcador del parámetro.
  const sequelize = usuarioModel?.sequelize;
  // Obtiene el operador de igualdad de esa misma librería sin importarla en esta capa.
  const operadorIgual = sequelize?.constructor?.Op?.eq;
  // Comprueba la lectura, el modelo asociado y las dos piezas del enlace; sin ellas no se admite una vía alternativa con escape.
  if (typeof usuarioModel?.findOne !== 'function' || !rolModel || typeof sequelize?.literal !== 'function' || typeof operadorIgual !== 'symbol') {
    // Detiene una composición incompleta con un mensaje que no incluye lo recibido.
    throw new TypeError('Modelos de cuenta incompletos.');
  }

  // Busca por correo; resuelve con los cuatro datos de la cuenta o con null solo cuando no existe.
  async function buscarCuentaPorCorreo(correo) {
    // Exige texto: una lista u objeto dentro de where podría cambiar el sentido de la consulta.
    if (typeof correo !== 'string') {
      // Una llamada mal formada es un error y no equivale a una cuenta inexistente.
      throw new ErrorCuentaRepository('entrada_invalida');
    }

    // Declara la fila fuera del bloque protegido para interpretarla después.
    let fila;
    // Protege la consulta para que sus errores, que pueden contener SQL y parámetros, no se propaguen.
    try {
      // Espera una única lectura; findOne se invoca sobre el modelo para conservar su contexto.
      fila = await usuarioModel.findOne({
        // Pide solo las columnas de usuarios que necesita el inicio de sesión.
        attributes: ['id_usuario', 'estado', 'password_hash'],
        // Compara la columna correo con un marcador constante; nunca se incluye aquí el valor recibido ni se filtra por estado.
        where: { correo: { [operadorIgual]: sequelize.literal('$correo') } },
        // Entrega el correo aparte, sin normalizarlo, para que mysql2 lo envíe como parámetro de una sentencia preparada.
        bind: { correo },
        // Une con roles para obtener el nombre del rol en la misma lectura.
        include: [{
          // Indica el modelo asociado que representa la tabla roles.
          model: rolModel,
          // Usa el alias aprobado, que debe coincidir con el declarado en la asociación.
          as: 'rol',
          // Pide del rol únicamente su nombre.
          attributes: ['nombre'],
          // Fuerza LEFT JOIN: una unión obligatoria ocultaría un rol roto como si la cuenta no existiera.
          required: false
        }],
        // Solicita datos planos en lugar de una instancia con métodos de escritura.
        raw: true,
        // Agrupa las columnas unidas dentro de la propiedad rol.
        nest: true,
        // Impide que Sequelize escriba en su registro esta consulta o su parámetro, que es un dato personal.
        logging: false
      });
    } catch { // No captura el objeto del error para que no pueda adjuntarse ni registrarse.
      // Informa el fallo de lectura como error; nunca lo convierte en cuenta inexistente.
      throw new ErrorCuentaRepository('consulta_fallida');
    }

    // Solo la respuesta null de findOne significa que ninguna cuenta tiene ese correo.
    if (fila === null) return null;
    // Cualquier otra respuesta que no sea un objeto indica un modelo que no cumple lo esperado.
    if (typeof fila !== 'object') {
      // Rechaza la respuesta sin presentarla como ausencia.
      throw new ErrorCuentaRepository('respuesta_inesperada');
    }

    // Declara los valores fuera del bloque protegido para validarlos después con sus propios códigos.
    let valores;
    // Protege la lectura: un getter o un Proxy puede ejecutar código y lanzar un error con datos sensibles.
    try {
      // Lee una sola vez las columnas pedidas y la relación; cualquier otra propiedad se descarta.
      const { id_usuario, estado, password_hash, rol } = fila;
      // Lee una sola vez el nombre unido y copia los valores; sin rol coincidente, nombreRol queda indefinido o null.
      valores = { id_usuario, estado, password_hash, nombreRol: rol?.nombre };
    } catch { // No captura el objeto lanzado para que ni su causa ni sus valores puedan propagarse.
      // Sustituye cualquier fallo de lectura por un error fijo, sin presentarlo como cuenta inexistente.
      throw new ErrorCuentaRepository('fila_ilegible');
    }

    // Recupera las copias ya leídas, de modo que validar y devolver no vuelven a acceder a la fila.
    const { id_usuario, estado, password_hash, nombreRol } = valores;
    // roles.nombre es NOT NULL, así que la falta de texto indica una relación inconsistente.
    if (typeof nombreRol !== 'string' || nombreRol === '') {
      // Distingue internamente la relación rota de una cuenta inexistente.
      throw new ErrorCuentaRepository('rol_inconsistente');
    }
    // El identificador debe llegar ya como texto: convertir un número podría ocultar cifras perdidas.
    if (typeof id_usuario !== 'string' || !TEXTO_DECIMAL.test(id_usuario)) {
      // Detiene la lectura para hacer visible una conexión que no entrega BIGINT como texto.
      throw new ErrorCuentaRepository('identificador_no_textual');
    }
    // estado y password_hash son NOT NULL; si no son texto, la lectura está incompleta o mal definida.
    if (typeof estado !== 'string' || typeof password_hash !== 'string') {
      // Evita entregar una cuenta parcial; los textos vacíos sí pasan para que M1 los rechace.
      throw new ErrorCuentaRepository('datos_incompletos');
    }

    // Devuelve un objeto nuevo y mínimo; password_hash es sensible y su destinatario es solo el servicio M1.
    return { id_usuario, rol: nombreRol, estado, password_hash };
  }

  // Expone exclusivamente la lectura y congela el objeto para que no se le añadan operaciones de escritura.
  return Object.freeze({ buscarCuentaPorCorreo });
}
