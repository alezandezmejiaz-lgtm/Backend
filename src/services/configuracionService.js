import { ErrorAdministracion } from './administracionService.js';
import { esTextoDeColumna } from '../validators/registroValidator.js';
import { interpretarBanderas, interpretarConfiguracionNegocio, interpretarHorario, interpretarModalidades } from '../utils/horarioNegocio.js';

export const PERMISOS_CONFIGURACION = Object.freeze({ consultar: 'configuracion.consultar', modificar: 'configuracion.modificar' });
export const DATOS_REDACTADOS = '[redactado]';

const MAXIMO_NOMBRE = 150;
const MAXIMO_DIRECCION = 255;
const MAXIMO_TELEFONO = 20;
const MAXIMO_INT = 2147483647;
const MAXIMO_INTENTOS = 3;
const ESPERA_REINTENTO_MS = 25;
const FORMATO_TELEFONO = /^\+?[0-9][0-9 ()-]*$/;
const CAMPOS = Object.freeze({
  nombre_comercial: 'nombre_comercial',
  direccion: 'direccion',
  telefono: 'telefono',
  horarios: 'horarios_json',
  modalidades: 'modalidades_json',
  metodos_pago: 'metodos_pago_json',
  stock_minimo_default: 'stock_minimo_default'
});
const OPERACIONES_REPOSITORIO = ['leerConfiguracion', 'leerConfiguracionBloqueada', 'actualizarConfiguracion'];

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');
const noEncontrada = () => new ErrorAdministracion(404, 'no_encontrado');

const esObjetoPlano = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor) && Object.getPrototypeOf(valor) === Object.prototype;

function comoObjeto(valor) {
  if (typeof valor !== 'string') return valor ?? null;
  try {
    return JSON.parse(valor);
  } catch {
    return null;
  }
}

function canonico(valor) {
  if (Array.isArray(valor)) return `[${valor.map(canonico).join(',')}]`;
  if (valor !== null && typeof valor === 'object') return `{${Object.keys(valor).sort().map((clave) => `${JSON.stringify(clave)}:${canonico(valor[clave])}`).join(',')}}`;
  return JSON.stringify(valor ?? null);
}

const ordenarDias = (columna, valor) => (columna === 'horarios_json' && esObjetoPlano(valor) && Array.isArray(valor.dias) ? { ...valor, dias: [...valor.dias].sort((a, b) => (a?.dia ?? 0) - (b?.dia ?? 0)) } : valor);

const hhmm = (segundos) => `${String(Math.floor(segundos / 3600)).padStart(2, '0')}:${String(Math.floor((segundos % 3600) / 60)).padStart(2, '0')}`;

function leerCuerpo(entrada) {
  try {
    if (!esObjetoPlano(entrada)) return null;
    const claves = Reflect.ownKeys(entrada);
    if (claves.length === 0 || !claves.every((clave) => Object.hasOwn(CAMPOS, clave))) return null;
    return Object.fromEntries(claves.map((clave) => [clave, entrada[clave]]));
  } catch {
    return null;
  }
}

function telefonoValido(valor) {
  if (!esTextoDeColumna(valor, MAXIMO_TELEFONO) || !FORMATO_TELEFONO.test(valor)) return false;
  const digitos = valor.replace(/[^0-9]/g, '').length;
  return digitos >= 7 && digitos <= 15;
}

function validarCampos(cuerpo) {
  const valores = {};
  for (const [campo, valor] of Object.entries(cuerpo)) {
    if (campo === 'nombre_comercial') {
      if (!esTextoDeColumna(valor, MAXIMO_NOMBRE)) throw invalida();
    } else if (campo === 'direccion') {
      if (valor !== null && !esTextoDeColumna(valor, MAXIMO_DIRECCION)) throw invalida();
    } else if (campo === 'telefono') {
      if (valor !== null && !telefonoValido(valor)) throw invalida();
    } else if (campo === 'horarios') {
      if (!esObjetoPlano(valor) || interpretarHorario(valor) === null) throw invalida();
    } else if (campo === 'modalidades') {
      if (!esObjetoPlano(valor) || interpretarModalidades(sinDestacados(valor)) === null) throw invalida();
      valores[CAMPOS[campo]] = sinDestacados(valor);
      continue;
    } else if (campo === 'metodos_pago') {
      if (!esObjetoPlano(valor) || interpretarBanderas(valor, ['efectivo', 'banca_movil']) === null) throw invalida();
    } else if (valor !== null && (!Number.isSafeInteger(valor) || valor < 0 || valor > MAXIMO_INT)) throw invalida();
    valores[CAMPOS[campo]] = valor;
  }
  return valores;
}

const sinDestacados = (valor) => Object.fromEntries(Object.entries(valor).filter(([clave]) => clave !== 'destacados'));

function modalidadesVisibles(valor) {
  const objeto = comoObjeto(valor);
  return esObjetoPlano(objeto) ? sinDestacados(objeto) : objeto;
}

function proyectarAdministrativa(fila) {
  return {
    nombre_comercial: fila.nombre_comercial,
    direccion: fila.direccion,
    telefono: fila.telefono,
    horarios: comoObjeto(fila.horarios_json),
    modalidades: modalidadesVisibles(fila.modalidades_json),
    metodos_pago: comoObjeto(fila.metodos_pago_json),
    datos_bancarios: fila.datos_bancarios_configurado ? DATOS_REDACTADOS : null,
    stock_minimo_default: fila.stock_minimo_default,
    actualizada_en: fila.updated_at instanceof Date ? fila.updated_at.toISOString() : fila.updated_at
  };
}

export function crearConfiguracionService({ repositorio, autorizarPermisos, enTransaccion, crearAuditoria, ahora = () => new Date(), esperar = (ms) => new Promise((resolver) => setTimeout(resolver, ms)), bancaMovil } = {}) {
  const completo = OPERACIONES_REPOSITORIO.every((nombre) => typeof repositorio?.[nombre] === 'function')
    && [autorizarPermisos, enTransaccion, crearAuditoria, ahora, esperar].every((operacion) => typeof operacion === 'function')
    && (bancaMovil === undefined || (typeof bancaMovil?.almacen?.disponible === 'function' && typeof bancaMovil?.datosBancarios?.leer === 'function'));
  if (!completo) throw new TypeError('Dependencias de configuración incompletas.');

  async function bancaDisponible() {
    if (bancaMovil === undefined) return false;
    try {
      if ((await bancaMovil.almacen.disponible()) !== true) return false;
      await bancaMovil.datosBancarios.leer();
      return true;
    } catch {
      return false;
    }
  }

  const esReintentable = (error) => ['interbloqueo', 'espera_bloqueo'].includes(error?.codigo) || [error?.original?.errno, error?.parent?.errno, error?.errno].some((errno) => errno === 1213 || errno === 1205);

  async function transaccionar(trabajo) {
    for (let intento = 1; ; intento += 1) {
      try {
        return await enTransaccion(trabajo);
      } catch (error) {
        if (error instanceof ErrorAdministracion) throw error;
        if (!esReintentable(error)) throw noDisponible();
        if (intento >= MAXIMO_INTENTOS) throw new ErrorAdministracion(503, 'conflicto_concurrencia');
        await esperar(ESPERA_REINTENTO_MS * intento);
      }
    }
  }

  async function leerFila() {
    let fila;
    try {
      fila = await repositorio.leerConfiguracion();
    } catch {
      throw noDisponible();
    }
    if (fila === null) throw noEncontrada();
    return fila;
  }

  async function leerPublica() {
    const fila = await leerFila();
    const negocio = interpretarConfiguracionNegocio(fila);
    if (negocio === null) throw noDisponible();
    return {
      nombre_comercial: fila.nombre_comercial,
      direccion: fila.direccion,
      telefono: fila.telefono,
      horarios: { zona: 'America/Guayaquil', dias: [...negocio.horario].sort(([a], [b]) => a - b).map(([dia, [abre, cierra]]) => ({ dia, abre: hhmm(abre), cierra: hhmm(cierra) })) },
      modalidades: { retiro: negocio.modalidades.retiro, domicilio: negocio.modalidades.domicilio !== false },
      metodos_pago: { efectivo: negocio.metodos.efectivo, banca_movil: negocio.metodos.banca_movil === true && await bancaDisponible() }
    };
  }

  async function leerAdministrativa(actor) {
    await autorizarPermisos(actor, [PERMISOS_CONFIGURACION.consultar]);
    return proyectarAdministrativa(await leerFila());
  }

  async function actualizar(actor, entrada) {
    const cuerpo = leerCuerpo(entrada);
    if (cuerpo === null) throw invalida();
    const valores = validarCampos(cuerpo);
    await autorizarPermisos(actor, [PERMISOS_CONFIGURACION.modificar]);
    return transaccionar(async (t) => {
      const actual = await repositorio.leerConfiguracionBloqueada(t);
      if (actual === null) throw noEncontrada();
      if (valores.metodos_pago_json?.banca_movil === true && !(await bancaDisponible())) throw new ErrorAdministracion(409, 'metodo_pago_no_habilitado');
      const cambios = {};
      const anteriores = {};
      for (const [columna, propuesto] of Object.entries(valores)) {
        const previo = columna.endsWith('_json') ? comoObjeto(actual[columna]) : actual[columna];
        const nuevo = columna === 'modalidades_json' && esObjetoPlano(previo) && Object.hasOwn(previo, 'destacados') ? { ...propuesto, destacados: previo.destacados } : propuesto;
        if (canonico(ordenarDias(columna, previo)) !== canonico(ordenarDias(columna, nuevo))) {
          cambios[columna] = nuevo;
          anteriores[columna] = previo;
        }
      }
      if (Object.keys(cambios).length === 0) return { cambio: false, configuracion: proyectarAdministrativa(actual) };
      const fecha = ahora();
      if ((await repositorio.actualizarConfiguracion({ idConfiguracion: actual.id_configuracion, valores: cambios, fecha }, t)) !== 1) throw noDisponible();
      const nombres = Object.keys(CAMPOS).filter((campo) => Object.hasOwn(cambios, CAMPOS[campo]));
      const detalle = { resultado: 'exito', campos: nombres, cambios: Object.fromEntries(nombres.map((campo) => [campo, { anterior: anteriores[CAMPOS[campo]] ?? null, nuevo: cambios[CAMPOS[campo]] }])) };
      await crearAuditoria({ id_usuario: actor.id_usuario, accion: 'actualizar_configuracion', entidad: 'configuracion_negocio', id_registro: actual.id_configuracion, fecha, detalle, created_at: fecha }, t);
      return { cambio: true, configuracion: proyectarAdministrativa({ ...actual, ...cambios, updated_at: fecha }) };
    });
  }

  return Object.freeze({ leerPublica, leerAdministrativa, actualizar });
}
