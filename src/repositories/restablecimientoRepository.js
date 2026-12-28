// TSK-118 (11.1.3 sección 4, DEC02), capa repositories. Acceso a datos del restablecimiento asistido sobre tablas aprobadas (usuarios, roles y auditorias).
// No crea tablas ni columnas. La fila de auditoría se inserta con crearAuditoria del repositorio de altas; aquí solo hay lecturas y la actualización condicionada del hash.
// Los identificadores viajan como parámetros enlazados (RNF-013) y ningún error propaga SQL, valores ni la causa original.

// Valida que el identificador BIGINT llegue como texto canónico antes de usarlo en una consulta.
import { esIdentificadorValido } from '../utils/identificador.js';
// Forma del hash Argon2id aprobado: la actualización solo admite un hash nuevo con esa forma.
import { HASH_ADMITIDO } from '../utils/hashContrasena.js';

// Acción de la fila que registra cada emisión; invalida los códigos anteriores del titular.
export const ACCION_EMISION = 'codigo_restablecimiento_emitido';
// Acción de la fila que registra un canje correcto.
export const ACCION_CANJE = 'restablecimiento_canjeado';
// Acción de la fila que registra el rechazo uniforme de un canje.
export const ACCION_RECHAZO = 'restablecimiento_rechazado';

// Error propio del repositorio: lleva un código fijo y nunca la consulta, la fila ni el error original.
export class ErrorRestablecimientoRepository extends Error {
  // Recibe solo la categoría interna del fallo.
  constructor(codigo) {
    // Mensaje constante que no revela datos personales ni detalles de la base.
    super('No fue posible completar la operación de restablecimiento.');
    // Permite reconocer la clase durante un diagnóstico interno.
    this.name = 'ErrorRestablecimientoRepository';
    // Categoría fija, sin valores recibidos.
    this.codigo = codigo;
  }
}

// Exige que la transacción sea un objeto, como la que entrega sequelize.transaction.
function exigirTransaccion(transaction) {
  // Una escritura sin transacción rompería la atomicidad del restablecimiento.
  if (transaction === null || typeof transaction !== 'object') throw new ErrorRestablecimientoRepository('transaccion_requerida');
}

// Construye el repositorio con los modelos inyectados, lo que permite probarlo sin Sequelize ni base de datos.
export function crearRestablecimientoRepository({ usuarioModel, rolModel, auditoriaModel } = {}) { // El objeto vacío lleva al error de composición.
  // Toma la instancia de Sequelize necesaria para declarar los marcadores enlazados.
  const sequelize = usuarioModel?.sequelize;
  // Obtiene el operador de igualdad de la misma librería sin importarla en esta capa.
  const operadorIgual = sequelize?.constructor?.Op?.eq;
  // Exige lecturas, escritura, modelo asociado y piezas del enlace; sin ellas no hay vía alternativa con valores incrustados.
  if (typeof usuarioModel?.findOne !== 'function' || typeof usuarioModel?.update !== 'function' || typeof auditoriaModel?.findOne !== 'function' || !rolModel || typeof sequelize?.literal !== 'function' || typeof operadorIgual !== 'symbol') {
    // Detiene una composición incompleta con un mensaje que no incluye lo recibido.
    throw new TypeError('Modelos de restablecimiento incompletos.');
  }

  // Lee la cuenta del titular con su rol, estado y hash vigente; con transacción bloquea la fila (FOR UPDATE) para serializar emisiones y canjes.
  async function leerCuentaParaRestablecer(idUsuario, transaction) {
    // Rechaza identificadores con otra forma antes de consultar.
    if (!esIdentificadorValido(idUsuario)) throw new ErrorRestablecimientoRepository('entrada_invalida');
    // Protege la consulta y la lectura de la fila, cuyos errores podrían incluir SQL o datos.
    try {
      // Una sola lectura con el rol unido.
      const fila = await usuarioModel.findOne({
        // Solo las columnas necesarias; el hash es sensible y su único destinatario es el servicio.
        attributes: ['id_usuario', 'estado', 'password_hash'],
        // Compara con un marcador constante; CAST AS SIGNED pide a MySQL comparar el texto como entero BIGINT.
        where: { id_usuario: { [operadorIgual]: sequelize.literal('CAST($idUsuario AS SIGNED)') } },
        // Envía el identificador aparte, como texto para conservar sus cifras.
        bind: { idUsuario },
        // Une con roles para leer el nombre vigente; LEFT JOIN permite detectar una relación rota.
        include: [{ model: rolModel, as: 'rol', attributes: ['nombre'], required: false }],
        // Bloquea la fila solo dentro de una transacción.
        lock: transaction?.LOCK?.UPDATE,
        // Participa en la transacción recibida, si la hay.
        transaction,
        // Datos planos y columnas unidas anidadas.
        raw: true,
        // Agrupa la columna unida bajo la propiedad rol.
        nest: true,
        // Evita registrar la consulta, que identifica a una persona.
        logging: false
      });
      // null significa que no hay ninguna cuenta con ese identificador.
      if (fila === null) return null;
      // Lee una sola vez cada valor.
      const { id_usuario, estado, password_hash, rol } = fila;
      // Todas las columnas son NOT NULL; otra cosa indica una lectura inconsistente.
      if (typeof estado !== 'string' || typeof password_hash !== 'string' || typeof rol?.nombre !== 'string' || (typeof id_usuario !== 'string' && typeof id_usuario !== 'number')) throw new TypeError('Fila inconsistente.');
      // Entrega una copia mínima.
      return { id_usuario: String(id_usuario), rol: rol.nombre, estado, password_hash };
    } catch { // No conserva el error original.
      // Un fallo nunca se presenta como cuenta inexistente.
      throw new ErrorRestablecimientoRepository('consulta_fallida');
    }
  }

  // Lee la ÚLTIMA fila de emisión del titular (id_auditoria descendente, índice por la clave foránea id_usuario); null si nunca se emitió un código.
  async function leerUltimaEmision(idUsuario, transaction) {
    // Rechaza identificadores con otra forma antes de consultar.
    if (!esIdentificadorValido(idUsuario)) throw new ErrorRestablecimientoRepository('entrada_invalida');
    // Protege la consulta y la lectura de la fila.
    try {
      // findOne con orden descendente devuelve la emisión más reciente.
      const fila = await auditoriaModel.findOne({
        // Solo el detalle, que lleva la huella del nonce y la expiración.
        attributes: ['detalle'],
        // Filtra por titular (marcador enlazado) y por la acción de emisión.
        where: { id_usuario: { [operadorIgual]: sequelize.literal('CAST($idUsuario AS SIGNED)') }, accion: ACCION_EMISION },
        // Envía el identificador aparte, como texto para conservar sus cifras.
        bind: { idUsuario },
        // La emisión más reciente primero.
        order: [['id_auditoria', 'DESC']],
        // Participa en la transacción recibida, si la hay.
        transaction,
        // Datos planos.
        raw: true,
        // Evita registrar la consulta.
        logging: false
      });
      // Sin fila no hubo ninguna emisión.
      if (fila === null) return null;
      // El conector puede entregar el JSON ya interpretado o como texto.
      const detalle = typeof fila.detalle === 'string' ? JSON.parse(fila.detalle) : fila.detalle;
      // Exige la forma que escribe la emisión: huella de nonce de 64 hexadecimales y expiración entera.
      if (detalle === null || typeof detalle !== 'object' || typeof detalle.nonce_huella !== 'string' || !Number.isSafeInteger(detalle.exp)) throw new TypeError('Detalle inconsistente.');
      // Entrega solo lo necesario para comparar.
      return { nonce_huella: detalle.nonce_huella, exp: detalle.exp, ...(typeof detalle.id_emision === 'string' && typeof detalle.codigo_huella === 'string' ? { id_emision: detalle.id_emision, codigo_huella: detalle.codigo_huella } : {}) };
    } catch { // No conserva el error original.
      // Un fallo nunca se presenta como «sin emisión».
      throw new ErrorRestablecimientoRepository('consulta_fallida');
    }
  }

  // Cambia el hash solo si sigue siendo el leído (uso único) y la cuenta sigue activa; devuelve el número de filas afectadas (0 o 1).
  async function actualizarPasswordHash({ idUsuario, hashAnterior, hashNuevo, fecha } = {}, transaction) {
    // La escritura exige una transacción abierta.
    exigirTransaccion(transaction);
    // Valida las entradas antes de escribir: identificador, hashes con la forma aprobada y fecha válida.
    if (!esIdentificadorValido(idUsuario) || typeof hashAnterior !== 'string' || hashAnterior === '' || typeof hashNuevo !== 'string' || !HASH_ADMITIDO.test(hashNuevo) || !(fecha instanceof Date) || Number.isNaN(fecha.getTime())) {
      // Se detiene sin escribir.
      throw new ErrorRestablecimientoRepository('entrada_invalida');
    }
    // Protege la escritura, cuyos errores podrían incluir SQL o el hash.
    try {
      // UPDATE ... WHERE id_usuario = ? AND password_hash = <leído> AND estado = 'activo', con los valores enlazados por Sequelize.
      const [afectadas] = await usuarioModel.update({ password_hash: hashNuevo, updated_at: fecha }, { where: { id_usuario: idUsuario, password_hash: hashAnterior, estado: 'activo' }, transaction, logging: false });
      // Solo un entero 0 o 1 es una respuesta coherente.
      if (afectadas !== 0 && afectadas !== 1) throw new TypeError('Respuesta inesperada.');
      // Entrega el conteo para que el servicio decida el rechazo uniforme.
      return afectadas;
    } catch { // No conserva el error original.
      // Un fallo de escritura se informa con un código fijo.
      throw new ErrorRestablecimientoRepository('escritura_fallida');
    }
  }

  // Expone solo estas tres operaciones en un objeto congelado.
  return Object.freeze({ leerCuentaParaRestablecer, leerUltimaEmision, actualizarPasswordHash });
}
