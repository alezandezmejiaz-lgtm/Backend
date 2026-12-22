// TSK-114: valida el identificador BIGINT del titular antes de usarlo en la consulta de cierres de sesión.
import { esIdentificadorValido } from '../utils/identificador.js';

// TSK-114: forma canónica de un UUID versión 4 en minúsculas, igual que el jti que emite la credencial.
const FORMATO_JTI = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Acceso a datos de la carga de prueba: solo consulta e inserta, nunca actualiza ni elimina.
export function crearDatosPruebaRepository({ categoriaModel, productoModel, inventarioModel, movimientoModel, auditoriaModel }) {
  // TSK-114: indica si el titular tiene un cierre de sesión 'sesion_cerrada' con ese jti desde el instante indicado; ante cualquier duda lanza y quien llama falla cerrado.
  async function existeSesionCerrada({ idUsuario, jti, desde } = {}) {
    // Toma la instancia de Sequelize del modelo, necesaria para declarar el marcador del parámetro enlazado.
    const sequelize = auditoriaModel?.sequelize;
    // Obtiene los operadores de la misma librería sin importarla en esta capa.
    const operadores = sequelize?.constructor?.Op;
    // Exige lectura, literal y operadores; sin ellos no existe una vía alternativa con valores incrustados.
    if (typeof auditoriaModel?.findOne !== 'function' || typeof sequelize?.literal !== 'function' || typeof operadores?.eq !== 'symbol' || typeof operadores?.gte !== 'symbol') {
      // Un repositorio incompleto es un error y nunca equivale a «sin cierre».
      throw new TypeError('Modelo de auditoría incompleto.');
    }
    // Rechaza identificadores, jti o instantes con otra forma antes de consultar.
    if (!esIdentificadorValido(idUsuario) || typeof jti !== 'string' || !FORMATO_JTI.test(jti) || !(desde instanceof Date) || Number.isNaN(desde.getTime())) {
      // Mensaje fijo que no incluye los valores recibidos.
      throw new TypeError('Consulta de cierre de sesión no válida.');
    }
    // Declara la fila fuera del bloque protegido para interpretarla después.
    let fila;
    // Protege la consulta para que sus errores, que pueden contener SQL y el jti, no se propaguen.
    try {
      // Una fila que cumpla todas las condiciones prueba el cierre; la ausencia de fila prueba que no hay cierre.
      fila = await auditoriaModel.findOne({
        // Solo se necesita saber si existe una fila.
        attributes: ['id_auditoria'],
        // Filtra por titular (índice de la clave foránea), acción, entidad, vigencia de la credencial y jti del detalle.
        where: {
          // Compara con un marcador constante; CAST AS SIGNED pide a MySQL comparar el texto como entero BIGINT.
          id_usuario: { [operadores.eq]: sequelize.literal('CAST($idUsuario AS SIGNED)') },
          // Acción fija del cierre persistente.
          accion: 'sesion_cerrada',
          // Entidad fija del cierre persistente.
          entidad: 'sesiones',
          // Solo cuentan los cierres ocurridos desde la emisión de la credencial; uno anterior no la afecta.
          fecha: { [operadores.gte]: desde },
          // Identificador de la credencial cerrada, guardado en el detalle JSON.
          detalle: { jti }
        },
        // Envía el identificador aparte, como texto para conservar sus cifras.
        bind: { idUsuario },
        // Pide datos planos, sin instancia con métodos de escritura.
        raw: true,
        // Evita registrar la consulta, que identifica a una persona.
        logging: false
      });
    } catch { // No conserva el error original, que podría incluir SQL o el jti.
      // Un fallo de lectura nunca se presenta como «sin cierre»; quien llama debe fallar cerrado.
      throw new Error('No fue posible consultar el cierre de sesión.');
    }
    // Solo la respuesta null de findOne significa que no hay cierre.
    return fila !== null;
  }
  // Devuelve las operaciones disponibles, congeladas para que no puedan sustituirse.
  return Object.freeze({
    // Busca una categoria por su nombre unico dentro de la transaccion.
    buscarCategoria: (nombre, transaction) => categoriaModel.findOne({ attributes: ['id_categoria'], where: { nombre }, raw: true, transaction }),
    // Inserta una categoria nueva y devuelve su identificador.
    crearCategoria: async (datos, transaction) => (await categoriaModel.create(datos, { transaction })).id_categoria,
    // Busca un producto por nombre para no duplicarlo al repetir la carga.
    buscarProducto: (nombre, transaction) => productoModel.findOne({ attributes: ['id_producto'], where: { nombre }, raw: true, transaction }),
    // Inserta un producto y devuelve su identificador.
    crearProducto: async (datos, transaction) => (await productoModel.create(datos, { transaction })).id_producto,
    // Inserta las existencias iniciales del producto.
    crearInventario: (datos, transaction) => inventarioModel.create(datos, { transaction }),
    // Registra la entrada de inventario que justifica esas existencias.
    crearMovimiento: (datos, transaction) => movimientoModel.create(datos, { transaction }),
    // Registra la auditoria de la operacion.
    crearAuditoria: (datos, transaction) => auditoriaModel.create(datos, { transaction }),
    // TSK-114: consulta si existe el cierre persistente de una credencial; solo lee.
    existeSesionCerrada,
  });
}
