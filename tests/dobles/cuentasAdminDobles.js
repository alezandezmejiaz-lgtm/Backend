import { ErrorCuentasAdminRepository } from '../../src/repositories/cuentasAdminRepository.js';

export const ROLES_BASE = Object.freeze([{ id_rol: '1', nombre: 'Administrador' }, { id_rol: '2', nombre: 'Usuario' }]);

export function crearAlmacenCuentasAdmin({ cuentas, roles = ROLES_BASE.map((r) => ({ ...r })), permisos, rolPermisos, auditorias, fallos = {} }) {
  let cola = Promise.resolve();
  let numero = 0;
  let siguienteId = 100;
  const eventos = [];
  const contadores = { listas: 0, busquedasQ: 0, bloqueosAdmins: 0 };

  const enTransaccion = (trabajo) => {
    const ejecucion = cola.then(async () => {
      const t = { id: ++numero, pendientes: [], deshacer: [] };
      try {
        const resultado = await trabajo(t);
        auditorias.push(...t.pendientes);
        eventos.push(`commit:${t.id}`);
        return resultado;
      } catch (error) {
        for (const deshacer of [...t.deshacer].reverse()) deshacer();
        eventos.push(`rollback:${t.id}`);
        throw error;
      }
    });
    cola = ejecucion.catch(() => {});
    return ejecucion;
  };

  const rolDe = (nombre) => roles.find((r) => r.nombre === nombre);
  const comprobarLectura = () => { if (fallos.lectura) throw new Error('SELECT secreto-interno'); };
  const proyectar = (c, datosPersonales) => ({ id_usuario: c.id_usuario, rol: c.rol, estado: c.estado, ...(datosPersonales ? { nombre_completo: c.nombre_completo, correo: c.correo, telefono: c.telefono ?? null, fecha_nacimiento: c.fecha_nacimiento ?? null } : {}) });

  const repositorio = {
    async listarCuentas({ estado, rol, q, pagina, limite, datosPersonales }) {
      comprobarLectura();
      contadores.listas += 1;
      if (q !== undefined) contadores.busquedasQ += 1;
      const filtradas = cuentas
        .filter((c) => (estado === undefined || c.estado === estado) && (rol === undefined || c.rol === rol) && (q === undefined || `${c.nombre_completo}\n${c.correo}`.toLowerCase().includes(q.toLowerCase())))
        .sort((a, b) => Number(a.id_usuario) - Number(b.id_usuario));
      return { total: filtradas.length, filas: filtradas.slice((pagina - 1) * limite, pagina * limite).map((c) => proyectar(c, datosPersonales)) };
    },
    async buscarCuenta(id, { datosPersonales = false } = {}) {
      comprobarLectura();
      const c = cuentas.find((x) => x.id_usuario === id);
      return c === undefined ? null : { ...proyectar(c, datosPersonales), created_at: c.created_at ?? null, updated_at: c.updated_at ?? null };
    },
    async bloquearAdministradoresActivos() {
      comprobarLectura();
      contadores.bloqueosAdmins += 1;
      if (fallos.interbloqueos > 0) {
        fallos.interbloqueos -= 1;
        throw new ErrorCuentasAdminRepository('interbloqueo');
      }
      return cuentas.filter((c) => c.rol === 'Administrador' && c.estado === 'activo').map((c) => c.id_usuario).sort((a, b) => Number(a) - Number(b));
    },
    async leerCuentaBloqueada(id) {
      comprobarLectura();
      const c = cuentas.find((x) => x.id_usuario === id);
      return c === undefined ? null : { id_usuario: c.id_usuario, rol: c.rol, estado: c.estado };
    },
    async cambiarRol({ idUsuario, rol, fecha }, t) {
      const c = cuentas.find((x) => x.id_usuario === idUsuario);
      const previo = { rol: c.rol, updated_at: c.updated_at };
      Object.assign(c, { rol, updated_at: fecha });
      t.deshacer.push(() => Object.assign(c, previo));
      return 1;
    },
    async cambiarEstado({ idUsuario, estado, fecha }, t) {
      const c = cuentas.find((x) => x.id_usuario === idUsuario);
      const previo = { estado: c.estado, updated_at: c.updated_at };
      Object.assign(c, { estado, updated_at: fecha });
      t.deshacer.push(() => Object.assign(c, previo));
      return 1;
    },
    async crearCuentaAdministrativa({ nombre_completo, correo, telefono, password_hash, fecha }, t) {
      if (cuentas.some((c) => c.correo.toLowerCase() === correo.toLowerCase())) throw new ErrorCuentasAdminRepository('correo_duplicado');
      const nueva = { id_usuario: String(++siguienteId), rol: 'Administrador', estado: 'activo', nombre_completo, correo, telefono, password_hash, fecha_nacimiento: null, created_at: fecha, updated_at: fecha };
      cuentas.push(nueva);
      t.deshacer.push(() => { cuentas.splice(cuentas.indexOf(nueva), 1); });
      return { id_usuario: nueva.id_usuario };
    },
    async listarPermisosDeRol(nombre) {
      comprobarLectura();
      const rol = rolDe(nombre);
      if (rol === undefined) return null;
      return [...permisos].sort((a, b) => a.codigo.localeCompare(b.codigo)).map((p) => ({ codigo: p.codigo, descripcion: p.descripcion ?? null, asignado: rolPermisos.some((rp) => rp.id_rol === rol.id_rol && rp.id_permiso === p.id_permiso) }));
    },
    async bloquearRol(nombre) {
      comprobarLectura();
      const rol = rolDe(nombre);
      return rol === undefined ? null : { id_rol: rol.id_rol };
    },
    async buscarPermiso(codigo) {
      comprobarLectura();
      const p = permisos.find((x) => x.codigo === codigo);
      return p === undefined ? null : { id_permiso: p.id_permiso };
    },
    async existeAsignacion({ idRol, idPermiso }) {
      return rolPermisos.some((rp) => rp.id_rol === idRol && rp.id_permiso === idPermiso);
    },
    async retirarAsignacion({ idRol, idPermiso }, t) {
      const indice = rolPermisos.findIndex((rp) => rp.id_rol === idRol && rp.id_permiso === idPermiso);
      if (indice < 0) return 0;
      const [fila] = rolPermisos.splice(indice, 1);
      t.deshacer.push(() => { rolPermisos.splice(indice, 0, fila); });
      return 1;
    }
  };

  const crearAuditoria = async (datos, t) => {
    if (typeof fallos.auditar === 'function' && fallos.auditar(datos)) throw new Error('INSERT secreto-interno');
    (t?.pendientes ?? auditorias).push(datos);
  };

  const codigosDeRol = async (nombre) => {
    if (fallos.permisos) throw new Error('SELECT secreto-interno');
    const rol = rolDe(nombre);
    return rolPermisos.filter((rp) => rp.id_rol === rol?.id_rol).map((rp) => permisos.find((p) => p.id_permiso === rp.id_permiso).codigo);
  };

  return { enTransaccion, repositorio, crearAuditoria, codigosDeRol, eventos, contadores };
}

export function catalogoPermisos(codigos) {
  return codigos.map((codigo, indice) => ({ id_permiso: String(indice + 1), codigo, descripcion: `Permiso ${codigo}` }));
}
