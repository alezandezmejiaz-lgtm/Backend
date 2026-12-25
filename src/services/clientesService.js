import { ErrorAdministracion } from './administracionService.js';
import { esTextoDeColumna } from '../validators/registroValidator.js';
import { esIdentificadorValido } from '../utils/identificador.js';

export const PERMISOS_CLIENTES = Object.freeze({
  consultar: 'clientes.consultar',
  datosContacto: 'clientes.datos_contacto',
  modificar: 'clientes.modificar',
  notaConsultar: 'clientes.nota.consultar',
  notaModificar: 'clientes.nota.modificar'
});
export const MAXIMO_NOTA = 1000;
const ESTADO_COMPRA = 'entregado';
const CONTROL_NOTA = /[\p{Cc}]/u;

const ESTADOS_CUENTA = Object.freeze(['activo', 'inactivo', 'bloqueado']);
const ESTADOS_PEDIDO = Object.freeze(['pendiente', 'confirmado', 'en_preparacion', 'preparado', 'entregado', 'cancelado']);
const CAMPOS_EDITABLES = Object.freeze(['nombre_completo', 'telefono']);
const MAXIMO_NOMBRE = 150;
const MAXIMO_TELEFONO = 20;
const PEDIDOS_RECIENTES = 5;
const MAXIMO_INTENTOS = 3;
const ESPERA_REINTENTO_MS = 25;
const FORMATO_PAGINA = /^[1-9][0-9]{0,8}$/;
const FORMATO_LIMITE = /^[0-9]{1,3}$/;
const CONTROL = /\p{Cc}/u;
const OPERACIONES_REPOSITORIO = ['listarClientes', 'leerCliente', 'listarDirecciones', 'listarPedidos', 'leerClienteBloqueado', 'actualizarCliente', 'leerNota', 'leerNotaBloqueada', 'actualizarNota'];

const invalida = () => new ErrorAdministracion(400, 'entrada_invalida');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');
const noEncontrado = () => new ErrorAdministracion(404, 'no_encontrado');

function leerConsulta(consulta, permitidas) {
  if (consulta === null || typeof consulta !== 'object') throw invalida();
  const claves = Object.keys(consulta);
  if (!claves.every((clave) => permitidas.includes(clave) && typeof consulta[clave] === 'string')) throw invalida();
  const { estado, pagina, limite, q } = consulta;
  if (estado !== undefined && !(permitidas.includes('q') ? ESTADOS_CUENTA : ESTADOS_PEDIDO).includes(estado)) throw invalida();
  if (pagina !== undefined && !FORMATO_PAGINA.test(pagina)) throw invalida();
  if (limite !== undefined && (!FORMATO_LIMITE.test(limite) || Number(limite) < 1 || Number(limite) > 100)) throw invalida();
  if (q !== undefined && (!q.isWellFormed() || CONTROL.test(q) || Array.from(q).length < 1 || Array.from(q).length > 100)) throw invalida();
  return { estado, q, pagina: pagina === undefined ? 1 : Number(pagina), limite: limite === undefined ? 20 : Number(limite) };
}

function leerCuerpo(entrada) {
  try {
    if (entrada === null || typeof entrada !== 'object' || Array.isArray(entrada)) return null;
    const claves = Reflect.ownKeys(entrada);
    if (claves.length === 0 || !claves.every((clave) => CAMPOS_EDITABLES.includes(clave))) return null;
    return Object.fromEntries(claves.map((clave) => [clave, entrada[clave]]));
  } catch {
    return null;
  }
}

function leerNota(entrada) {
  try {
    if (entrada === null || typeof entrada !== 'object' || Array.isArray(entrada)) return null;
    const claves = Reflect.ownKeys(entrada);
    if (claves.length !== 1 || claves[0] !== 'nota') return null;
    const { nota } = entrada;
    if (typeof nota !== 'string' || nota.length > MAXIMO_NOTA * 2 || !nota.isWellFormed() || CONTROL_NOTA.test(nota.replace(/[\n\r]/g, ' '))) return null;
    const limpia = nota.trim();
    return Array.from(limpia).length > MAXIMO_NOTA ? null : limpia;
  } catch {
    return null;
  }
}

export function crearClientesService({ repositorio, autorizarPermisos, enTransaccion, crearAuditoria, ahora = () => new Date(), esperar = (ms) => new Promise((resolver) => setTimeout(resolver, ms)) } = {}) {
  const completo = OPERACIONES_REPOSITORIO.every((nombre) => typeof repositorio?.[nombre] === 'function')
    && [autorizarPermisos, enTransaccion, crearAuditoria, ahora, esperar].every((operacion) => typeof operacion === 'function');
  if (!completo) throw new TypeError('Dependencias de clientes incompletas.');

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

  async function leer(trabajo) {
    try {
      return await trabajo();
    } catch (error) {
      if (error instanceof ErrorAdministracion) throw error;
      throw noDisponible();
    }
  }

  const identificadorOInvalido = (valor) => { if (!esIdentificadorValido(valor)) throw invalida(); return valor; };
  const auditoria = (actor, accion, idRegistro, detalle, fecha, t) => crearAuditoria({ id_usuario: actor.id_usuario, accion, entidad: 'usuarios', id_registro: idRegistro, fecha, detalle, created_at: fecha }, t);

  async function listar(actor, consulta) {
    const filtros = leerConsulta(consulta, ['estado', 'q', 'pagina', 'limite']);
    const asignados = await autorizarPermisos(actor, [PERMISOS_CLIENTES.consultar]);
    const contacto = asignados.includes(PERMISOS_CLIENTES.datosContacto);
    const { filas, total } = await leer(() => repositorio.listarClientes({ ...filtros, contacto }));
    if (contacto) {
      await transaccionar(async (t) => {
        await auditoria(actor, 'consultar_datos_contacto', null, { resultado: 'exito', alcance: 'lista', cantidad: filas.length }, ahora(), t);
      });
    }
    return { clientes: filas, pagina: filtros.pagina, limite: filtros.limite, total };
  }

  async function detalle(actor, idUsuario) {
    identificadorOInvalido(idUsuario);
    const asignados = await autorizarPermisos(actor, [PERMISOS_CLIENTES.consultar]);
    const contacto = asignados.includes(PERMISOS_CLIENTES.datosContacto);
    const cliente = await leer(() => repositorio.leerCliente(idUsuario, { contacto }));
    if (cliente === null) throw noEncontrado();
    const direcciones = await leer(() => repositorio.listarDirecciones(idUsuario, { coordenadas: contacto }));
    const recientes = await leer(() => repositorio.listarPedidos({ idUsuario, estado: ESTADO_COMPRA, pagina: 1, limite: PEDIDOS_RECIENTES }));
    let nota = {};
    if (asignados.includes(PERMISOS_CLIENTES.notaConsultar)) {
      try {
        const leida = await repositorio.leerNota(idUsuario);
        nota = leida === null ? {} : { nota_administrativa: leida.nota };
      } catch {
        nota = { nota_administrativa_disponible: false };
      }
    }
    if (contacto) {
      await transaccionar(async (t) => {
        await auditoria(actor, 'consultar_datos_contacto', idUsuario, { resultado: 'exito', alcance: 'detalle' }, ahora(), t);
      });
    }
    return { ...cliente, ...nota, direcciones, pedidos_recientes: recientes.filas };
  }

  async function establecerNota(actor, idUsuario, entrada) {
    identificadorOInvalido(idUsuario);
    const texto = leerNota(entrada);
    if (texto === null) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_CLIENTES.notaModificar]);
    const nueva = texto === '' ? null : texto;
    const longitud = Array.from(texto).length;
    return transaccionar(async (t) => {
      const actual = await repositorio.leerNotaBloqueada(idUsuario, t);
      if (actual === null) throw noEncontrado();
      const cambio = actual.nota !== nueva;
      const fecha = ahora();
      if (cambio && (await repositorio.actualizarNota({ idUsuario, nota: nueva, fecha }, t)) !== 1) throw new ErrorAdministracion(409, 'conflicto');
      await auditoria(actor, 'nota_cliente', idUsuario, { resultado: 'exito', longitud, cambio }, fecha, t);
      return { id_usuario: idUsuario, cambio, longitud };
    });
  }

  async function listarPedidos(actor, idUsuario, consulta) {
    identificadorOInvalido(idUsuario);
    const filtros = leerConsulta(consulta, ['estado', 'pagina', 'limite']);
    if (filtros.estado !== undefined && filtros.estado !== ESTADO_COMPRA) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_CLIENTES.consultar]);
    const cliente = await leer(() => repositorio.leerCliente(idUsuario));
    if (cliente === null) throw noEncontrado();
    const { filas, total } = await leer(() => repositorio.listarPedidos({ idUsuario, estado: ESTADO_COMPRA, pagina: filtros.pagina, limite: filtros.limite }));
    return { id_usuario: idUsuario, pedidos: filas, pagina: filtros.pagina, limite: filtros.limite, total };
  }

  async function actualizar(actor, idUsuario, entrada) {
    identificadorOInvalido(idUsuario);
    const cuerpo = leerCuerpo(entrada);
    if (cuerpo === null) throw invalida();
    if (cuerpo.nombre_completo !== undefined && !esTextoDeColumna(cuerpo.nombre_completo, MAXIMO_NOMBRE)) throw invalida();
    if (cuerpo.telefono !== undefined && !esTextoDeColumna(cuerpo.telefono, MAXIMO_TELEFONO)) throw invalida();
    await autorizarPermisos(actor, [PERMISOS_CLIENTES.modificar]);
    return transaccionar(async (t) => {
      const cliente = await repositorio.leerClienteBloqueado(idUsuario, t);
      if (cliente === null) throw noEncontrado();
      const campos = CAMPOS_EDITABLES.filter((campo) => cuerpo[campo] !== undefined && cuerpo[campo] !== cliente[campo]);
      if (campos.length === 0) return { id_usuario: idUsuario, cambio: false, campos: [] };
      const fecha = ahora();
      if ((await repositorio.actualizarCliente({ idUsuario, valores: Object.fromEntries(campos.map((campo) => [campo, cuerpo[campo]])), fecha }, t)) !== 1) throw new ErrorAdministracion(409, 'conflicto');
      await auditoria(actor, 'actualizar_cliente', idUsuario, { resultado: 'exito', campos }, fecha, t);
      return { id_usuario: idUsuario, cambio: true, campos };
    });
  }

  return Object.freeze({ listar, detalle, listarPedidos, actualizar, establecerNota });
}
