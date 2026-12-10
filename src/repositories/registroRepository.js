// TSK-045 (paso 8), capa repositories. Inserta una cuenta con rol Usuario dentro de una transacción recibida.
// Compuesto desde TSK-077 por el registro de laboratorio: la edad es declarada, los terminos no tienen texto aprobado
// y ambos hechos los audita el servicio en la misma transaccion. No es apto para produccion.

// Forma textual del hash Argon2id aprobado: permite comprobar formato y parámetros, no quién ni cómo lo generó.
// Precondición: el servicio autorizado debe generar el hash a partir de la contraseña antes de llamar a este repositorio.
import { HASH_ADMITIDO } from '../utils/hashContrasena.js';
// Comprueba que un identificador BIGINT llegue como texto positivo y sin pérdida de cifras.
import { esIdentificadorValido } from '../utils/identificador.js';

// Nombre del único rol que asigna el registro público (RF-014); quien llama no puede cambiarlo.
const ROL_REGISTRO_PUBLICO = 'Usuario';

// Columnas que nombra el INSERT; se omite estado para que MySQL aplique su valor por defecto.
const COLUMNAS_INSERCION = Object.freeze(['id_rol', 'nombre_completo', 'correo', 'telefono', 'password_hash', 'fecha_nacimiento']);

// Error del repositorio: transporta solo una categoría, nunca datos de la cuenta, SQL ni la causa original.
export class ErrorRegistroRepository extends Error {
  // codigo permite a la capa superior decidir sin leer mensajes.
  constructor(codigo) {
    // El mensaje constante evita que un registro de errores revele el correo.
    super('No fue posible guardar la cuenta.');
    // Distingue este error de los de otras capas durante el diagnóstico.
    this.name = 'ErrorRegistroRepository';
    // correo_duplicado es información interna: no define ni autoriza la respuesta pública.
    this.codigo = codigo;
  }
}

// Decide si el fallo de inserción se debe a que el correo ya existe.
function esCorreoDuplicado(error) {
  // La inspección de un error de forma inesperada no debe producir otra excepción.
  try {
    // Sequelize usa esta clase cuando MySQL rechaza una clave única.
    return error?.name === 'SequelizeUniqueConstraintError'
      // Solo cuenta la clave del correo, que MySQL puede nombrar correo o usuarios.correo.
      && Object.keys(error.fields ?? {}).some((campo) => /(^|\.)correo$/.test(campo));
  } catch { // No conserva el fallo secundario.
    // Sin certeza se tratará como un fallo de escritura genérico.
    return false;
  }
}

// Construye el repositorio; los modelos inyectados permiten probarlo sin un servidor MySQL.
export function crearRegistroRepository({ usuarioModel, rolModel } = {}) { // Sin argumento se llega al error controlado.
  // Se necesita insertar usuarios y leer roles.
  if (typeof usuarioModel?.create !== 'function' || typeof rolModel?.findOne !== 'function') {
    // Falla al componer la aplicación, antes de recibir datos personales.
    throw new TypeError('Modelos de registro incompletos.');
  }

  // datos: valores ya validados con el hash; transaction: la abre y la cierra quien coordina el registro.
  async function crearUsuario(datos, { transaction } = {}) { // Sin opciones, transaction queda indefinida.
    // Una transacción abierta permite confirmar o revertir la cuenta junto con su futura evidencia.
    if (typeof transaction?.commit !== 'function' || transaction.finished) {
      // Rechaza escribir en modo autocommit o sobre una transacción ya cerrada.
      throw new ErrorRegistroRepository('transaccion_requerida');
    }

    // Recibirá solo los datos que pueden persistirse.
    let valores;
    // Desestructurar null o un getter hostil lanzaría una excepción.
    try {
      // Extrae las columnas permitidas y descarta cualquier rol o estado; sin fecha se guarda NULL.
      const { nombre_completo, correo, telefono, password_hash, fecha_nacimiento = null } = datos;
      // Agrupa los valores leídos una sola vez para validarlos y enviarlos sin releer el origen.
      valores = { nombre_completo, correo, telefono, password_hash, fecha_nacimiento };
    } catch { // El error original podría contener valores recibidos.
      // Se informa solo que la entrada no sirve.
      throw new ErrorRegistroRepository('entrada_invalida');
    }
    // Nombre, correo y teléfono deben ser textos no vacíos (RF-002); la forma completa la revisa el validador.
    const textos = [valores.nombre_completo, valores.correo, valores.telefono].every((valor) => typeof valor === 'string' && valor !== '');
    // La columna DATE admite NULL o una fecha en texto.
    const fechaAdmitida = valores.fecha_nacimiento === null || typeof valores.fecha_nacimiento === 'string';
    // Rechaza textos sin la forma y los parámetros Argon2id aprobados. No verifica su procedencia ni que provenga de
    // una contraseña: es precondición que el servicio autorizado genere el hash.
    if (!textos || !fechaAdmitida || typeof valores.password_hash !== 'string' || !HASH_ADMITIDO.test(valores.password_hash)) {
      // Se detiene antes de consultar o escribir.
      throw new ErrorRegistroRepository('entrada_invalida');
    }

    // Recibirá la fila del rol.
    let rol;
    // Los errores de consulta pueden incluir SQL.
    try {
      // SELECT del id_rol cuyo nombre es Usuario, dentro de la misma transacción y sin registrar la consulta.
      rol = await rolModel.findOne({ attributes: ['id_rol'], where: { nombre: ROL_REGISTRO_PUBLICO }, transaction, raw: true, logging: false });
    } catch { // No propaga la causa.
      // Distingue un fallo de lectura de la ausencia del rol.
      throw new ErrorRegistroRepository('consulta_fallida');
    }
    // El rol debe existir y su id llegar como texto; no se inventa un id ni se crea el rol.
    if (!esIdentificadorValido(rol?.id_rol)) {
      // Sin rol seguro no se inserta ninguna cuenta.
      throw new ErrorRegistroRepository('rol_no_disponible');
    }

    // Recibirá la instancia que devuelva Sequelize.
    let creado;
    // Un error de inserción de MySQL contiene el correo y la sentencia.
    try {
      // INSERT sin SELECT previo del correo: la restricción UNIQUE decide también entre solicitudes simultáneas.
      creado = await usuarioModel.create(
        // El id_rol leído de la base se añade a los valores permitidos.
        { ...valores, id_rol: rol.id_rol },
        // fields limita las columnas; la transacción permite revertir y logging false evita registrar datos.
        { fields: [...COLUMNAS_INSERCION], transaction, logging: false }
      );
    } catch (error) { // El error se examina solo para clasificarlo.
      // Se reemplaza por un código fijo que no arrastra valores.
      throw new ErrorRegistroRepository(esCorreoDuplicado(error) ? 'correo_duplicado' : 'escritura_fallida');
    }

    // Clave autoincremental que asignó la base.
    const generado = creado?.id_usuario;
    // mysql2 puede entregar un número pequeño; solo un entero seguro se convierte sin perder cifras.
    const id_usuario = Number.isSafeInteger(generado) ? String(generado) : generado;
    // Rechaza cero, ausencia o números que ya podrían estar redondeados.
    if (!esIdentificadorValido(id_usuario)) {
      // Al lanzar, quien coordina puede revertir una cuenta cuyo id no se conoce con certeza.
      throw new ErrorRegistroRepository('identificador_no_disponible');
    }
    // No se devuelve la instancia porque contiene password_hash y datos personales.
    return { id_usuario };
  }

  // El objeto congelado ofrece solo la inserción, sin operaciones de cambio o borrado.
  return Object.freeze({ crearUsuario });
}
