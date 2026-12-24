const ERRNO_INTERBLOQUEO = 1213;
const ERRNO_ESPERA = 1205;
const COLUMNAS = ['id_configuracion', 'nombre_comercial', 'direccion', 'telefono', 'horarios_json', 'modalidades_json', 'metodos_pago_json', 'stock_minimo_default', 'updated_at'];
const COLUMNAS_EDITABLES = ['nombre_comercial', 'direccion', 'telefono', 'horarios_json', 'modalidades_json', 'metodos_pago_json', 'stock_minimo_default'];

export class ErrorConfiguracionRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación de configuración.');
    this.name = 'ErrorConfiguracionRepository';
    this.codigo = codigo;
  }
}

function clasificar(error, base) {
  const errno = error?.original?.errno ?? error?.parent?.errno ?? error?.errno;
  const codigo = error?.original?.code ?? error?.parent?.code ?? error?.code;
  if (errno === ERRNO_INTERBLOQUEO || codigo === 'ER_LOCK_DEADLOCK') return 'interbloqueo';
  if (errno === ERRNO_ESPERA || codigo === 'ER_LOCK_WAIT_TIMEOUT') return 'espera_bloqueo';
  return base;
}

const exigirTransaccion = (transaction) => {
  if (transaction === null || typeof transaction !== 'object') throw new ErrorConfiguracionRepository('transaccion_requerida');
};

function aConfiguracion(fila) {
  const { id_configuracion, nombre_comercial, direccion, telefono, horarios_json, modalidades_json, metodos_pago_json, stock_minimo_default, updated_at, datos_bancarios_configurado } = fila ?? {};
  if ((typeof id_configuracion !== 'string' && typeof id_configuracion !== 'number') || typeof nombre_comercial !== 'string' || (stock_minimo_default !== null && stock_minimo_default !== undefined && !Number.isSafeInteger(Number(stock_minimo_default)))) throw new TypeError('Fila inconsistente.');
  return {
    id_configuracion: String(id_configuracion),
    nombre_comercial,
    direccion: direccion ?? null,
    telefono: telefono ?? null,
    horarios_json: horarios_json ?? null,
    modalidades_json: modalidades_json ?? null,
    metodos_pago_json: metodos_pago_json ?? null,
    stock_minimo_default: stock_minimo_default === null || stock_minimo_default === undefined ? null : Number(stock_minimo_default),
    datos_bancarios_configurado: datos_bancarios_configurado === true || datos_bancarios_configurado === 1 || datos_bancarios_configurado === '1',
    updated_at: updated_at ?? null
  };
}

export function crearConfiguracionRepository({ configuracionModel } = {}) {
  const sequelize = configuracionModel?.sequelize;
  if (typeof configuracionModel?.findOne !== 'function' || typeof configuracionModel?.update !== 'function' || typeof sequelize?.literal !== 'function') throw new TypeError('Modelo de configuración incompleto.');

  async function leer(opciones, base) {
    try {
      const fila = await configuracionModel.findOne({ attributes: [...COLUMNAS, [sequelize.literal('(datos_bancarios_json IS NOT NULL)'), 'datos_bancarios_configurado']], order: [['id_configuracion', 'ASC']], raw: true, logging: false, ...opciones });
      return fila === null || fila === undefined ? null : aConfiguracion(fila);
    } catch (error) {
      throw new ErrorConfiguracionRepository(clasificar(error, base));
    }
  }

  const leerConfiguracion = () => leer({}, 'consulta_fallida');

  async function leerDatosBancarios() {
    try {
      const fila = await configuracionModel.findOne({ attributes: ['datos_bancarios_json'], order: [['id_configuracion', 'ASC']], raw: true, logging: false });
      return fila === null || fila === undefined ? null : { datos: fila.datos_bancarios_json ?? null };
    } catch (error) {
      throw new ErrorConfiguracionRepository(clasificar(error, 'consulta_fallida'));
    }
  }

  async function leerConfiguracionBloqueada(transaction) {
    exigirTransaccion(transaction);
    return leer({ lock: transaction.LOCK?.UPDATE, transaction }, 'consulta_fallida');
  }

  async function actualizarConfiguracion({ idConfiguracion, valores, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    if (typeof idConfiguracion !== 'string' || !/^[1-9][0-9]{0,18}$/.test(idConfiguracion) || valores === null || typeof valores !== 'object' || Object.keys(valores).length === 0 || !Object.keys(valores).every((columna) => COLUMNAS_EDITABLES.includes(columna)) || !(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new ErrorConfiguracionRepository('entrada_invalida');
    try {
      const [afectadas] = await configuracionModel.update({ ...valores, updated_at: fecha }, { where: { id_configuracion: idConfiguracion }, transaction, logging: false });
      if (afectadas !== 0 && afectadas !== 1) throw new TypeError('Respuesta inesperada.');
      return afectadas;
    } catch (error) {
      throw new ErrorConfiguracionRepository(clasificar(error, 'escritura_fallida'));
    }
  }

  return Object.freeze({ leerConfiguracion, leerConfiguracionBloqueada, actualizarConfiguracion, leerDatosBancarios });
}
