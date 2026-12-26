import { ErrorSoporteRepository } from '../../src/repositories/soporteRepository.js';

export function crearAlmacenSoporte({ fallos = {}, pedidos = [{ id_pedido: '50', id_usuario: '7' }, { id_pedido: '51', id_usuario: '8' }], usuarios = [{ id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno' }, { id_usuario: '2', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Dos' }, { id_usuario: '3', rol: 'Administrador', estado: 'inactivo', nombre_completo: 'Admin Inactivo' }, { id_usuario: '7', rol: 'Usuario', estado: 'activo', nombre_completo: 'Ana Ficticia' }, { id_usuario: '8', rol: 'Usuario', estado: 'activo', nombre_completo: 'Beto Ficticio' }], solicitudes = [], respuestas = [] } = {}) {
  let bd = { solicitudes: structuredClone(solicitudes), respuestas: structuredClone(respuestas), notificaciones: [], auditorias: [], siguientes: { solicitud: solicitudes.length + 100, respuesta: respuestas.length + 500 } };
  let copia = null;
  let actual = null;
  let cola = Promise.resolve();
  const eventos = [];
  const llamadas = [];

  const pasar = (nombre, argumentos = []) => {
    llamadas.push(nombre);
    const pendientes = fallos[nombre];
    if (Array.isArray(pendientes) && pendientes.length > 0) {
      const siguiente = pendientes.shift();
      if (siguiente !== null) throw siguiente;
    }
  };
  const exigir = (t, nombre) => {
    if (t !== actual || copia === null) throw new Error(`fuera-de-transaccion:${nombre}`);
  };
  const aIso = (fecha) => fecha.toISOString();

  async function enTransaccion(trabajo) {
    const anterior = cola;
    let liberar;
    cola = new Promise((resolver) => { liberar = resolver; });
    await anterior;
    actual = { id: eventos.length + 1 };
    copia = structuredClone(bd);
    eventos.push(`begin:${actual.id}`);
    try {
      const resultado = await trabajo(actual);
      bd = copia;
      eventos.push(`commit:${actual.id}`);
      return resultado;
    } catch (error) {
      eventos.push(`rollback:${actual.id}`);
      throw error;
    } finally {
      copia = null;
      actual = null;
      liberar();
    }
  }

  const crearAuditoria = async (datos, t) => {
    exigir(t, 'crearAuditoria');
    pasar('crearAuditoria');
    copia.auditorias.push(structuredClone(datos));
  };

  const fila = (s) => ({ ...s });
  const orden = (a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : Number(b.id_solicitud) - Number(a.id_solicitud));

  const repositorio = {
    async existePedidoPropio({ idPedido, idUsuario }, t) { exigir(t, 'existePedidoPropio'); pasar('existePedidoPropio'); return pedidos.some((p) => p.id_pedido === idPedido && p.id_usuario === idUsuario); },
    async listarAdministradoresActivos(t) { exigir(t, 'listarAdministradoresActivos'); pasar('listarAdministradoresActivos'); return usuarios.filter((u) => u.rol === 'Administrador' && u.estado === 'activo').map((u) => u.id_usuario); },
    async crearSolicitud({ idUsuario, idPedido, asunto, descripcion, fecha }, t) {
      exigir(t, 'crearSolicitud');
      pasar('crearSolicitud');
      const id = String(++copia.siguientes.solicitud);
      copia.solicitudes.push({ id_solicitud: id, id_usuario: idUsuario, id_pedido: idPedido, asunto, descripcion, estado: 'pendiente', id_asignado: null, created_at: aIso(fecha), updated_at: aIso(fecha) });
      return { id_solicitud: id };
    },
    async bloquearSolicitud(idSolicitud, t) { exigir(t, 'bloquearSolicitud'); pasar('bloquearSolicitud'); const s = copia.solicitudes.find((x) => x.id_solicitud === idSolicitud); return s === undefined ? null : fila(s); },
    async actualizarSolicitud({ idSolicitud, desde, hacia, idAsignado = null, fecha }, t) {
      exigir(t, 'actualizarSolicitud');
      pasar('actualizarSolicitud');
      const s = copia.solicitudes.find((x) => x.id_solicitud === idSolicitud && x.estado === desde);
      if (s === undefined) return 0;
      s.estado = hacia;
      s.id_asignado = s.id_asignado ?? idAsignado;
      s.updated_at = aIso(fecha);
      return 1;
    },
    async listarAsignables() { pasar('listarAsignables'); return usuarios.filter((u) => u.rol === 'Administrador' && u.estado === 'activo' && u.atender !== false).sort((a, b) => (a.nombre_completo < b.nombre_completo ? -1 : a.nombre_completo > b.nombre_completo ? 1 : Number(a.id_usuario) - Number(b.id_usuario))).map((u) => ({ id_usuario: u.id_usuario, nombre_completo: u.nombre_completo })); },
    async leerAsignable(idUsuario, t) { exigir(t, 'leerAsignable'); pasar('leerAsignable'); return usuarios.some((u) => u.id_usuario === idUsuario && u.rol === 'Administrador' && u.estado === 'activo' && u.atender !== false); },
    async asignarSolicitud({ idSolicitud, idAsignado, estado, fecha }, t) {
      exigir(t, 'asignarSolicitud');
      pasar('asignarSolicitud');
      const s = copia.solicitudes.find((x) => x.id_solicitud === idSolicitud && x.estado === estado && x.id_asignado !== idAsignado);
      if (s === undefined) return 0;
      s.id_asignado = idAsignado;
      s.updated_at = aIso(fecha);
      return 1;
    },
    async crearRespuesta({ idSolicitud, idUsuario, mensaje, fecha }, t) {
      exigir(t, 'crearRespuesta');
      pasar('crearRespuesta');
      const id = String(++copia.siguientes.respuesta);
      copia.respuestas.push({ id_respuesta: id, id_solicitud: idSolicitud, id_usuario: idUsuario, mensaje, fecha: aIso(fecha) });
      return { id_respuesta: id };
    },
    async crearNotificaciones(filas, t) {
      exigir(t, 'crearNotificaciones');
      pasar('crearNotificaciones');
      copia.notificaciones.push(...filas.map((f) => ({ id_usuario: f.id_usuario, titulo: f.titulo, mensaje: f.mensaje, tipo: f.tipo, leida: false, fecha: aIso(f.fecha) })));
      return filas.length;
    },
    async listarSolicitudesPropias({ idUsuario, estado, pagina, limite }) {
      pasar('listarSolicitudesPropias');
      const filtradas = bd.solicitudes.filter((s) => s.id_usuario === idUsuario && (estado === undefined || s.estado === estado)).sort(orden);
      return { total: filtradas.length, filas: filtradas.slice((pagina - 1) * limite, pagina * limite).map(fila) };
    },
    async leerSolicitudPropia({ idSolicitud, idUsuario }) { pasar('leerSolicitudPropia'); const s = bd.solicitudes.find((x) => x.id_solicitud === idSolicitud && x.id_usuario === idUsuario); return s === undefined ? null : fila(s); },
    async leerSolicitudAdmin({ idSolicitud, conCliente = false }) {
      pasar('leerSolicitudAdmin');
      const s = bd.solicitudes.find((x) => x.id_solicitud === idSolicitud);
      if (s === undefined) return null;
      return { ...fila(s), asignado_nombre: usuarios.find((u) => u.id_usuario === s.id_asignado)?.nombre_completo ?? null, ...(conCliente ? { cliente: usuarios.find((u) => u.id_usuario === s.id_usuario)?.nombre_completo ?? null } : {}) };
    },
    async listarRespuestas({ idSolicitud }) { pasar('listarRespuestas'); return bd.respuestas.filter((r) => r.id_solicitud === idSolicitud).sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : Number(a.id_respuesta) - Number(b.id_respuesta))).map(fila); },
    async listarSolicitudesAdmin({ estado, idAsignado, inicio, fin, pagina, limite, conCliente = false }) {
      pasar('listarSolicitudesAdmin');
      if (!Number.isSafeInteger(pagina) || limite > 50) throw new ErrorSoporteRepository('entrada_invalida');
      const filtradas = bd.solicitudes.filter((s) => (estado === undefined || s.estado === estado) && (idAsignado === undefined || s.id_asignado === idAsignado) && (inicio === undefined || (new Date(s.created_at) >= inicio && new Date(s.created_at) < fin))).sort(orden);
      return { total: filtradas.length, filas: filtradas.slice((pagina - 1) * limite, pagina * limite).map((s) => ({ ...fila(s), asignado_nombre: usuarios.find((u) => u.id_usuario === s.id_asignado)?.nombre_completo ?? null, ...(conCliente ? { cliente: usuarios.find((u) => u.id_usuario === s.id_usuario)?.nombre_completo ?? null } : {}) })) };
    }
  };

  return { repositorio, enTransaccion, crearAuditoria, estado: () => bd, eventos, llamadas, usuarios };
}
