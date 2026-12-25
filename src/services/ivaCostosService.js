import { ErrorAdministracion } from './administracionService.js';
import { esFechaCalendario } from '../utils/fechaEcuador.js';
import { centimosATexto, textoACentimos } from '../utils/centimos.js';
import { esIdentificadorValido } from '../utils/identificador.js';
import { tarifaACentesimas } from '../utils/iva.js';

export const PERMISOS_IVA_COSTOS = Object.freeze({ consultarTarifas: 'iva.tarifas.consultar', gestionarTarifas: 'iva.tarifas.gestionar', modificarCosto: 'productos.costo.modificar' });

const MAXIMO_DESCRIPCION = 150;
const MAXIMO_PROCEDENCIA = 100;
const MAXIMO_INTENTOS = 3;
const ESPERA_REINTENTO_MS = 25;
const FORMATO_TARIFA = /^(0|[1-9][0-9]{0,2})(\.[0-9]{1,2})?$/;
const FORMATO_COSTO = /^[0-9]{1,10}(\.[0-9]{1,2})?$/;
const CONTROL = /\p{Cc}/u;
const OPERACIONES = ['listarTarifas', 'crearTarifa', 'bloquearProducto', 'actualizarCostoProducto'];

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');

function clavesDe(cuerpo) {
  try {
    if (cuerpo === null || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return null;
    const prototipo = Object.getPrototypeOf(cuerpo);
    if (prototipo !== Object.prototype && prototipo !== null) return null;
    return Reflect.ownKeys(cuerpo);
  } catch {
    return null;
  }
}

const textoValido = (valor, maximo) => typeof valor === 'string' && valor.isWellFormed() && !CONTROL.test(valor) && valor.trim() !== '' && Array.from(valor.trim()).length <= maximo;

function leerTarifa(cuerpo) {
  const claves = clavesDe(cuerpo);
  if (claves === null || !claves.every((clave) => ['tarifa', 'vigente_desde', 'descripcion'].includes(clave)) || !claves.includes('tarifa') || !claves.includes('vigente_desde')) throw invalida();
  const { tarifa, vigente_desde: vigenteDesde, descripcion } = cuerpo;
  if (typeof tarifa !== 'string' || !FORMATO_TARIFA.test(tarifa) || tarifaACentesimas(tarifa) === null || !esFechaCalendario(vigenteDesde)) throw invalida();
  if (descripcion !== undefined && descripcion !== null && !textoValido(descripcion, MAXIMO_DESCRIPCION)) throw invalida();
  return { tarifa: centimosATexto(textoACentimos(tarifa)), vigenteDesde, descripcion: descripcion === undefined || descripcion === null ? null : descripcion.trim() };
}

function leerCosto(cuerpo) {
  const claves = clavesDe(cuerpo);
  if (claves === null || !claves.every((clave) => ['costo_adquisicion', 'procedencia'].includes(clave)) || !claves.includes('costo_adquisicion')) throw invalida();
  const { costo_adquisicion: costo, procedencia } = cuerpo;
  if (typeof costo !== 'string' || !FORMATO_COSTO.test(costo) || textoACentimos(costo) === null) throw invalida();
  if (claves.includes('procedencia') && procedencia !== null && !textoValido(procedencia, MAXIMO_PROCEDENCIA)) throw invalida();
  return { costo: centimosATexto(textoACentimos(costo)), procedencia: claves.includes('procedencia') ? (procedencia === null ? null : procedencia.trim()) : undefined };
}

export function crearIvaCostosService({ repositorio, autorizarPermisos, enTransaccion, crearAuditoria, ahora = () => new Date(), esperar = (ms) => new Promise((resolver) => { setTimeout(resolver, ms); }) } = {}) {
  if (!OPERACIONES.every((nombre) => typeof repositorio?.[nombre] === 'function') || ![autorizarPermisos, enTransaccion, crearAuditoria, ahora, esperar].every((operacion) => typeof operacion === 'function')) throw new TypeError('Dependencias de IVA y costos incompletas.');

  const reintentable = (error) => ['interbloqueo', 'espera_bloqueo'].includes(error?.codigo) || [error?.original?.errno, error?.parent?.errno, error?.errno].some((errno) => errno === 1213 || errno === 1205);

  function exigirActor(actor) {
    if (!esIdentificadorValido(actor?.id_usuario)) throw new ErrorAdministracion(401, 'sesion_no_valida');
  }

  function instante() {
    let valor;
    try {
      valor = ahora();
    } catch {
      throw noDisponible();
    }
    if (!(valor instanceof Date) || Number.isNaN(valor.getTime())) throw noDisponible();
    return valor;
  }

  async function transaccionar(trabajo) {
    for (let intento = 1; ; intento += 1) {
      try {
        return await enTransaccion(trabajo);
      } catch (error) {
        if (error instanceof ErrorAdministracion) throw error;
        if (!reintentable(error)) throw noDisponible();
        if (intento >= MAXIMO_INTENTOS) throw new ErrorAdministracion(503, 'conflicto_concurrencia');
        await esperar(ESPERA_REINTENTO_MS * intento);
      }
    }
  }

  async function listarTarifas(actor, consulta) {
    exigirActor(actor);
    if (consulta !== undefined && clavesDe(consulta)?.length !== 0) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_IVA_COSTOS.consultarTarifas]);
    try {
      return { datos: await repositorio.listarTarifas() };
    } catch {
      throw noDisponible();
    }
  }

  async function crearTarifa(actor, cuerpo) {
    exigirActor(actor);
    const datos = leerTarifa(cuerpo);
    await autorizarPermisos(actor, [PERMISOS_IVA_COSTOS.gestionarTarifas]);
    return transaccionar(async (t) => {
      const fecha = instante();
      let id;
      try {
        id = await repositorio.crearTarifa({ ...datos, fecha }, t);
      } catch (error) {
        if (error?.codigo === 'duplicado') throw new ErrorAdministracion(409, 'tarifa_duplicada');
        throw error;
      }
      await crearAuditoria({ id_usuario: actor.id_usuario, accion: 'crear_tarifa_iva', entidad: 'tarifas_iva', id_registro: id, fecha, detalle: { tarifa: datos.tarifa, vigente_desde: datos.vigenteDesde }, created_at: fecha, updated_at: fecha }, t);
      return { tarifa: { id_tarifa_iva: id, tarifa: datos.tarifa, vigente_desde: datos.vigenteDesde, descripcion: datos.descripcion } };
    });
  }

  async function actualizarCosto(actor, idProducto, cuerpo) {
    exigirActor(actor);
    if (!esIdentificadorValido(idProducto)) throw invalida();
    const datos = leerCosto(cuerpo);
    await autorizarPermisos(actor, [PERMISOS_IVA_COSTOS.modificarCosto]);
    return transaccionar(async (t) => {
      const actual = await repositorio.bloquearProducto(idProducto, t);
      if (actual === null) throw new ErrorAdministracion(404, 'no_encontrado');
      const procedencia = datos.procedencia === undefined ? actual.procedencia : datos.procedencia;
      const producto = { id_producto: actual.id_producto, costo_adquisicion: datos.costo, procedencia };
      if (actual.costo_adquisicion === datos.costo && actual.procedencia === procedencia) return { cambio: false, producto };
      const fecha = instante();
      if ((await repositorio.actualizarCostoProducto({ idProducto, costo: datos.costo, procedencia, fecha }, t)) !== 1) throw noDisponible();
      await crearAuditoria({ id_usuario: actor.id_usuario, accion: 'actualizar_costo_producto', entidad: 'productos', id_registro: idProducto, fecha, detalle: { costo_anterior: actual.costo_adquisicion, costo_nuevo: datos.costo }, created_at: fecha, updated_at: fecha }, t);
      return { cambio: true, producto };
    });
  }

  return Object.freeze({ listarTarifas, crearTarifa, actualizarCosto });
}
