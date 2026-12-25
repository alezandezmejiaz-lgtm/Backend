import { esIdentificadorValido } from '../utils/identificador.js';
import { centimosATexto, textoACentimos } from '../utils/centimos.js';

const ERRNO_INTERBLOQUEO = 1213;
const ERRNO_ESPERA = 1205;
const ROL_CLIENTE = 'Usuario';
const ESTADOS_CUENTA = Object.freeze(['activo', 'inactivo', 'bloqueado']);
const ESTADOS_PEDIDO = Object.freeze(['pendiente', 'confirmado', 'en_preparacion', 'preparado', 'entregado', 'cancelado']);
const COLUMNAS_EDITABLES = Object.freeze(['nombre_completo', 'telefono']);
const MAXIMO_DIRECCIONES = 20;
const MAXIMO_NOTA_SQL = 4000;

export class ErrorClientesRepository extends Error {
  constructor(codigo) {
    super('No fue posible completar la operación de clientes.');
    this.name = 'ErrorClientesRepository';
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

async function ejecutar(operacion, base) {
  try {
    return await operacion();
  } catch (error) {
    if (error instanceof ErrorClientesRepository) throw error;
    throw new ErrorClientesRepository(clasificar(error, base));
  }
}

const exigirTransaccion = (transaction) => {
  if (transaction === null || typeof transaction !== 'object') throw new ErrorClientesRepository('transaccion_requerida');
};
const exigirIdentificador = (valor) => {
  if (!esIdentificadorValido(valor)) throw new ErrorClientesRepository('entrada_invalida');
};
const paginaValida = (pagina, limite) => Number.isSafeInteger(pagina) && pagina >= 1 && Number.isSafeInteger(limite) && limite >= 1 && limite <= 100;
const aTexto = (valor) => (valor === null || valor === undefined ? null : String(valor));
const aFecha = (valor) => {
  if (valor === null || valor === undefined) return null;
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? null : valor.toISOString();
  return String(valor);
};
const aEntero = (valor) => {
  const numero = Number(valor ?? 0);
  if (!Number.isSafeInteger(numero) || numero < 0) throw new TypeError('Entero inconsistente.');
  return numero;
};
const aImporte = (valor) => {
  const centimos = textoACentimos(valor === null || valor === undefined ? '0' : String(valor));
  if (centimos === null) throw new TypeError('Importe inconsistente.');
  return centimosATexto(centimos);
};
const escaparLike = (texto) => texto.replace(/[\\%_]/g, (caracter) => `\\${caracter}`);

export function crearClientesRepository({ sequelize } = {}) {
  if (typeof sequelize?.query !== 'function') throw new TypeError('Dependencias de clientes incompletas.');

  const consultar = (sql, bind, transaction, tipo = 'SELECT') => sequelize.query(sql, { bind, type: tipo, transaction, logging: false });
  const base = ' FROM usuarios u JOIN roles r ON r.id_rol = u.id_rol';

  async function listarClientes({ estado, q, pagina, limite, contacto = false } = {}) {
    if (!paginaValida(pagina, limite) || (estado !== undefined && !ESTADOS_CUENTA.includes(estado)) || (q !== undefined && typeof q !== 'string')) throw new ErrorClientesRepository('entrada_invalida');
    return ejecutar(async () => {
      const condiciones = ['r.nombre = $rol'];
      const bind = { rol: ROL_CLIENTE };
      if (estado !== undefined) {
        condiciones.push('u.estado = $estado');
        bind.estado = estado;
      }
      if (q !== undefined) {
        condiciones.push(contacto ? "(u.nombre_completo LIKE $q ESCAPE '\\\\' OR u.correo LIKE $q ESCAPE '\\\\')" : "u.nombre_completo LIKE $q ESCAPE '\\\\'");
        bind.q = `%${escaparLike(q)}%`;
      }
      const donde = ` WHERE ${condiciones.join(' AND ')}`;
      const columnas = contacto ? ', u.correo, u.telefono' : '';
      const filas = await consultar(`SELECT u.id_usuario, u.nombre_completo, u.estado, u.created_at, (SELECT COUNT(*) FROM pedidos p WHERE p.id_usuario = u.id_usuario AND p.estado = 'entregado') AS numero_pedidos${columnas}${base}${donde} ORDER BY u.id_usuario ASC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total${base}${donde}`, bind);
      return {
        total: aEntero(conteo[0]?.total),
        filas: filas.map((fila) => ({
          id_usuario: String(fila.id_usuario),
          nombre_completo: fila.nombre_completo,
          estado: fila.estado,
          fecha_registro: aFecha(fila.created_at),
          numero_pedidos: aEntero(fila.numero_pedidos),
          ...(contacto ? { correo: fila.correo, telefono: aTexto(fila.telefono) } : {})
        }))
      };
    }, 'consulta_fallida');
  }

  async function leerCliente(idUsuario, { contacto = false } = {}) {
    exigirIdentificador(idUsuario);
    return ejecutar(async () => {
      const columnas = contacto ? ', u.correo, u.telefono' : '';
      const filas = await consultar(`SELECT u.id_usuario, u.nombre_completo, u.estado, u.created_at, u.updated_at, (SELECT COUNT(*) FROM pedidos p WHERE p.id_usuario = u.id_usuario AND p.estado = 'entregado') AS numero_pedidos, (SELECT COALESCE(SUM(p.total), 0) FROM pedidos p WHERE p.id_usuario = u.id_usuario AND p.estado = 'entregado') AS monto_total${columnas}${base} WHERE u.id_usuario = CAST($idUsuario AS SIGNED) AND r.nombre = $rol`, { idUsuario, rol: ROL_CLIENTE });
      const fila = filas[0];
      if (fila === undefined) return null;
      return {
        id_usuario: String(fila.id_usuario),
        nombre_completo: fila.nombre_completo,
        estado: fila.estado,
        fecha_registro: aFecha(fila.created_at),
        actualizado_en: aFecha(fila.updated_at),
        numero_pedidos: aEntero(fila.numero_pedidos),
        monto_total_pedidos: aImporte(fila.monto_total),
        ...(contacto ? { correo: fila.correo, telefono: aTexto(fila.telefono) } : {})
      };
    }, 'consulta_fallida');
  }

  async function listarDirecciones(idUsuario, { coordenadas = false } = {}) {
    exigirIdentificador(idUsuario);
    return ejecutar(async () => {
      const columnas = coordenadas ? ', d.latitud, d.longitud' : ', (d.latitud IS NOT NULL) AS tiene_ubicacion';
      const filas = await consultar(`SELECT d.id_direccion, d.direccion, d.referencia, d.principal${columnas} FROM direcciones d WHERE d.id_usuario = CAST($idUsuario AS SIGNED) ORDER BY d.principal DESC, d.id_direccion ASC LIMIT ${MAXIMO_DIRECCIONES}`, { idUsuario });
      return filas.map((fila) => ({
        id_direccion: String(fila.id_direccion),
        direccion: fila.direccion,
        referencia: aTexto(fila.referencia),
        principal: fila.principal === true || Number(fila.principal) === 1,
        ...(coordenadas ? { latitud: aTexto(fila.latitud), longitud: aTexto(fila.longitud) } : { tiene_ubicacion: fila.tiene_ubicacion === true || Number(fila.tiene_ubicacion) === 1 })
      }));
    }, 'consulta_fallida');
  }

  async function listarPedidos({ idUsuario, estado, pagina, limite } = {}) {
    exigirIdentificador(idUsuario);
    if (!paginaValida(pagina, limite) || (estado !== undefined && !ESTADOS_PEDIDO.includes(estado))) throw new ErrorClientesRepository('entrada_invalida');
    return ejecutar(async () => {
      const bind = { idUsuario };
      let donde = ' WHERE p.id_usuario = CAST($idUsuario AS SIGNED)';
      if (estado !== undefined) {
        donde += ' AND p.estado = $estado';
        bind.estado = estado;
      }
      const filas = await consultar(`SELECT p.id_pedido, p.codigo, p.estado, p.modalidad_entrega, p.fecha_pedido, p.total FROM pedidos p${donde} ORDER BY p.fecha_pedido DESC, p.id_pedido DESC LIMIT ${limite} OFFSET ${(pagina - 1) * limite}`, bind);
      const conteo = await consultar(`SELECT COUNT(*) AS total FROM pedidos p${donde}`, bind);
      return {
        total: aEntero(conteo[0]?.total),
        filas: filas.map((fila) => ({ id_pedido: String(fila.id_pedido), codigo: fila.codigo, estado: fila.estado, modalidad_entrega: fila.modalidad_entrega, fecha_pedido: aFecha(fila.fecha_pedido), total: aImporte(fila.total) }))
      };
    }, 'consulta_fallida');
  }

  async function leerClienteBloqueado(idUsuario, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idUsuario);
    return ejecutar(async () => {
      const filas = await consultar(`SELECT u.id_usuario, u.nombre_completo, u.telefono, u.estado${base} WHERE u.id_usuario = CAST($idUsuario AS SIGNED) AND r.nombre = $rol FOR UPDATE`, { idUsuario, rol: ROL_CLIENTE }, transaction);
      const fila = filas[0];
      return fila === undefined ? null : { id_usuario: String(fila.id_usuario), nombre_completo: fila.nombre_completo, telefono: aTexto(fila.telefono), estado: fila.estado };
    }, 'consulta_fallida');
  }

  async function actualizarCliente({ idUsuario, valores, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idUsuario);
    const columnas = valores === null || typeof valores !== 'object' ? [] : Object.keys(valores);
    if (columnas.length === 0 || !columnas.every((columna) => COLUMNAS_EDITABLES.includes(columna) && typeof valores[columna] === 'string' && valores[columna] !== '') || !(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new ErrorClientesRepository('entrada_invalida');
    return ejecutar(async () => {
      const asignaciones = columnas.map((columna) => `${columna} = $${columna}`).join(', ');
      const afectadas = await consultar(`UPDATE usuarios SET ${asignaciones}, updated_at = $fecha WHERE id_usuario = CAST($idUsuario AS SIGNED) AND id_rol = (SELECT id_rol FROM roles WHERE nombre = $rol)`, { ...valores, fecha, idUsuario, rol: ROL_CLIENTE }, transaction, 'BULKUPDATE');
      return Number(afectadas);
    }, 'escritura_fallida');
  }

  async function leerNota(idUsuario) {
    exigirIdentificador(idUsuario);
    return ejecutar(async () => {
      const filas = await consultar(`SELECT u.nota_administrativa${base} WHERE u.id_usuario = CAST($idUsuario AS SIGNED) AND r.nombre = $rol`, { idUsuario, rol: ROL_CLIENTE });
      return filas[0] === undefined ? null : { nota: aTexto(filas[0].nota_administrativa) };
    }, 'consulta_fallida');
  }

  async function leerNotaBloqueada(idUsuario, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idUsuario);
    return ejecutar(async () => {
      const filas = await consultar(`SELECT u.id_usuario, u.nota_administrativa${base} WHERE u.id_usuario = CAST($idUsuario AS SIGNED) AND r.nombre = $rol FOR UPDATE`, { idUsuario, rol: ROL_CLIENTE }, transaction);
      return filas[0] === undefined ? null : { id_usuario: String(filas[0].id_usuario), nota: aTexto(filas[0].nota_administrativa) };
    }, 'consulta_fallida');
  }

  async function actualizarNota({ idUsuario, nota, fecha } = {}, transaction) {
    exigirTransaccion(transaction);
    exigirIdentificador(idUsuario);
    if ((nota !== null && (typeof nota !== 'string' || nota === '' || nota.length > MAXIMO_NOTA_SQL)) || !(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new ErrorClientesRepository('entrada_invalida');
    return ejecutar(async () => {
      const afectadas = await consultar('UPDATE usuarios SET nota_administrativa = $nota, updated_at = $fecha WHERE id_usuario = CAST($idUsuario AS SIGNED) AND id_rol = (SELECT id_rol FROM roles WHERE nombre = $rol)', { nota, fecha, idUsuario, rol: ROL_CLIENTE }, transaction, 'BULKUPDATE');
      return Number(afectadas);
    }, 'escritura_fallida');
  }

  return Object.freeze({ listarClientes, leerCliente, listarDirecciones, listarPedidos, leerClienteBloqueado, actualizarCliente, leerNota, leerNotaBloqueada, actualizarNota });
}
