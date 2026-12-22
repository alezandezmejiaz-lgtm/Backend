// TSK-116 (DEC03 opcion A, DERCAS 14.2), capa repositories. Lecturas de la verificacion de edad presencial sobre tablas aprobadas.
// Lee usuarios (con su rol) y auditorias; no crea tablas ni columnas y NO escribe: la fila de verificacion se inserta con crearAuditoria del repositorio de altas.
// Los identificadores viajan como parametros enlazados (RNF-013) y ningun error propaga SQL, valores ni la causa original.

// Valida que el identificador BIGINT llegue como texto canonico antes de usarlo en una consulta.
import { esIdentificadorValido } from '../utils/identificador.js';

// Accion con la que se registra la verificacion presencial; el servicio escribe y este repositorio consulta con el mismo valor.
export const ACCION_VERIFICACION_PRESENCIAL = 'verificacion_edad_presencial';
// Entidad auditada: la cuenta del Usuario verificado.
export const ENTIDAD_VERIFICACION = 'usuarios';

// Forma AAAA-MM-DD de la fecha de nacimiento declarada.
const FECHA_DECLARADA = /^\d{4}-\d{2}-\d{2}$/;

// Error propio del repositorio: lleva un codigo fijo y nunca la consulta, la fila ni el error original.
export class ErrorEdadRepository extends Error {
  // Recibe solo la categoria interna del fallo.
  constructor(codigo) {
    // Mensaje constante que no revela datos personales ni detalles de la base.
    super('No fue posible consultar la verificacion de edad.');
    // Permite reconocer la clase durante un diagnostico interno.
    this.name = 'ErrorEdadRepository';
    // Categoria fija, sin valores recibidos.
    this.codigo = codigo;
  }
}

// Normaliza la fecha de nacimiento a AAAA-MM-DD; devuelve null si no existe y lanza si tiene una forma inesperada.
function aFechaDeclarada(valor) {
  // La columna admite NULL: sin fecha declarada no hay edad que comprobar.
  if (valor === null || valor === undefined) return null;
  // Con DATEONLY el controlador entrega el texto AAAA-MM-DD.
  if (typeof valor === 'string' && FECHA_DECLARADA.test(valor)) return valor;
  // Un objeto Date valido se reduce a su dia UTC, porque DATEONLY no tiene hora.
  if (valor instanceof Date && !Number.isNaN(valor.getTime())) return valor.toISOString().slice(0, 10);
  // Cualquier otra forma indica una lectura inconsistente.
  throw new TypeError('Fecha inconsistente.');
}

// Construye el repositorio con los modelos inyectados, lo que permite probarlo sin Sequelize ni base de datos.
export function crearEdadRepository({ usuarioModel, rolModel, auditoriaModel } = {}) { // El objeto vacio lleva al error de composicion.
  // Toma la instancia de Sequelize necesaria para declarar los marcadores enlazados.
  const sequelize = usuarioModel?.sequelize;
  // Obtiene el operador de igualdad de la misma libreria sin importarla en esta capa.
  const operadorIgual = sequelize?.constructor?.Op?.eq;
  // Exige las dos lecturas, el modelo asociado y las piezas del enlace; sin ellas no hay via alternativa con valores incrustados.
  if (typeof usuarioModel?.findOne !== 'function' || typeof auditoriaModel?.findOne !== 'function' || !rolModel || typeof sequelize?.literal !== 'function' || typeof operadorIgual !== 'symbol') {
    // Detiene una composicion incompleta con un mensaje que no incluye lo recibido.
    throw new TypeError('Modelos de verificacion de edad incompletos.');
  }

  // Lee el Usuario destino: identificador, rol, estado y fecha declarada; devuelve null solo cuando la cuenta no existe.
  // Con una transaccion recibida bloquea la fila (FOR UPDATE) para serializar verificaciones simultaneas del mismo titular.
  async function buscarUsuarioDestino(idUsuario, transaction) {
    // Rechaza identificadores con otra forma antes de consultar.
    if (!esIdentificadorValido(idUsuario)) throw new ErrorEdadRepository('entrada_invalida');
    // Protege la consulta y la lectura de la fila, cuyos errores podrian incluir SQL o datos personales.
    try {
      // Una sola lectura con el rol unido; la fecha de nacimiento es dato personal y no sale de este modulo.
      const fila = await usuarioModel.findOne({
        // Solo las columnas que necesita la comprobacion; nunca el hash ni el correo.
        attributes: ['id_usuario', 'estado', 'fecha_nacimiento'],
        // Compara con un marcador constante; CAST AS SIGNED pide a MySQL comparar el texto como entero BIGINT.
        where: { id_usuario: { [operadorIgual]: sequelize.literal('CAST($idUsuario AS SIGNED)') } },
        // Envia el identificador aparte, como texto para conservar sus cifras.
        bind: { idUsuario },
        // Une con roles para leer el nombre vigente; LEFT JOIN permite detectar una relacion rota.
        include: [{ model: rolModel, as: 'rol', attributes: ['nombre'], required: false }],
        // Bloquea la fila solo dentro de una transaccion; fuera de ella la lectura es simple.
        lock: transaction?.LOCK?.UPDATE,
        // Participa en la transaccion recibida, si la hay.
        transaction,
        // Datos planos, sin instancia con metodos de escritura.
        raw: true,
        // Agrupa la columna unida bajo la propiedad rol.
        nest: true,
        // Evita registrar la consulta, que identifica a una persona.
        logging: false
      });
      // null significa que no hay ninguna cuenta con ese identificador.
      if (fila === null) return null;
      // Lee una sola vez cada valor.
      const { id_usuario, estado, fecha_nacimiento, rol } = fila;
      // Identificador, estado y nombre del rol son NOT NULL; otra cosa indica una lectura inconsistente.
      if (typeof estado !== 'string' || typeof rol?.nombre !== 'string' || (typeof id_usuario !== 'string' && typeof id_usuario !== 'number')) throw new TypeError('Fila inconsistente.');
      // Entrega una copia minima con la fecha normalizada.
      return { id_usuario: String(id_usuario), rol: rol.nombre, estado, fecha_nacimiento: aFechaDeclarada(fecha_nacimiento) };
    } catch { // No conserva el error original.
      // Un fallo nunca se presenta como cuenta inexistente.
      throw new ErrorEdadRepository('consulta_fallida');
    }
  }

  // Indica si ya existe la fila de verificacion presencial del Usuario (accion, entidad e id_registro enlazados).
  async function existeVerificacionPresencial(idUsuario, transaction) {
    // Rechaza identificadores con otra forma antes de consultar.
    if (!esIdentificadorValido(idUsuario)) throw new ErrorEdadRepository('entrada_invalida');
    // Protege la consulta para que sus errores no se propaguen.
    try {
      // Una fila que cumpla las tres condiciones prueba la verificacion; la ausencia de fila prueba que no existe.
      const fila = await auditoriaModel.findOne({
        // Solo se necesita saber si existe una fila.
        attributes: ['id_auditoria'],
        // La tabla no tiene indice por id_registro: por eso el servicio memoriza los resultados positivos.
        where: { accion: ACCION_VERIFICACION_PRESENCIAL, entidad: ENTIDAD_VERIFICACION, id_registro: { [operadorIgual]: sequelize.literal('CAST($idUsuario AS SIGNED)') } },
        // Envia el identificador aparte, como texto para conservar sus cifras.
        bind: { idUsuario },
        // Participa en la transaccion recibida, si la hay.
        transaction,
        // Datos planos.
        raw: true,
        // Evita registrar la consulta.
        logging: false
      });
      // Solo la respuesta null de findOne significa que no hay verificacion.
      if (fila === null) return false;
      // Cualquier respuesta que no sea una fila indica un modelo defectuoso y nunca se interpreta como verificacion (falla cerrada).
      if (typeof fila !== 'object') throw new TypeError('Respuesta inesperada.');
      // Una fila encontrada prueba la verificacion presencial.
      return true;
    } catch { // No conserva el error original.
      // Un fallo de lectura nunca se presenta como «sin verificacion» para quien debe fallar cerrado.
      throw new ErrorEdadRepository('consulta_fallida');
    }
  }

  // Expone solo lecturas en un objeto congelado.
  return Object.freeze({ buscarUsuarioDestino, existeVerificacionPresencial });
}
