import { ErrorPerfilUsuarioRepository } from '../../src/repositories/perfilUsuarioRepository.js';

export function crearAlmacenPerfil({ cuentas, auditorias, fallos = {} }) {
  let cola = Promise.resolve();
  let numero = 0;
  const contadores = { lecturasBloqueadas: 0, actualizacionesHash: 0 };

  const enTransaccion = (trabajo) => {
    const ejecucion = cola.then(async () => {
      const t = { id: ++numero, pendientes: [], deshacer: [] };
      try {
        const resultado = await trabajo(t);
        auditorias.push(...t.pendientes);
        return resultado;
      } catch (error) {
        for (const deshacer of [...t.deshacer].reverse()) deshacer();
        throw error;
      }
    });
    cola = ejecucion.catch(() => {});
    return ejecucion;
  };

  const repositorio = {
    async leerPerfil(id) {
      if (fallos.lecturaPerfil) throw new Error('SELECT secreto-interno');
      contadores.lecturasPerfil = (contadores.lecturasPerfil ?? 0) + 1;
      const c = cuentas.find((x) => x.id_usuario === id);
      return c === undefined ? null : { id_usuario: c.id_usuario, rol: c.rol, estado: c.estado, nombre_completo: c.nombre_completo, telefono: c.telefono ?? null, correo: c.correo };
    },
    async leerCuentaBloqueada(id) {
      if (fallos.lectura) throw new Error('SELECT secreto-interno');
      contadores.lecturasBloqueadas += 1;
      const c = cuentas.find((x) => x.id_usuario === id);
      return c === undefined ? null : { id_usuario: c.id_usuario, rol: c.rol, estado: c.estado, nombre_completo: c.nombre_completo, telefono: c.telefono ?? null, password_hash: c.password_hash };
    },
    async actualizarPasswordHash({ idUsuario, hashAnterior, hashNuevo, fecha }, t) {
      if (fallos.actualizar) throw new Error('UPDATE secreto-interno');
      const c = cuentas.find((x) => x.id_usuario === idUsuario);
      if (c === undefined || c.password_hash !== hashAnterior || c.estado !== 'activo') return 0;
      const previo = { password_hash: c.password_hash, updated_at: c.updated_at };
      Object.assign(c, { password_hash: hashNuevo, updated_at: fecha });
      contadores.actualizacionesHash += 1;
      t.deshacer.push(() => Object.assign(c, previo));
      return 1;
    },
    async actualizarPerfil({ idUsuario, nombre_completo, telefono, fecha }, t) {
      if (fallos.actualizarPerfil) throw new Error('UPDATE secreto-interno');
      const c = cuentas.find((x) => x.id_usuario === idUsuario);
      if (c === undefined || c.estado !== 'activo') return 0;
      const previo = { nombre_completo: c.nombre_completo, telefono: c.telefono, updated_at: c.updated_at };
      Object.assign(c, { ...(nombre_completo === undefined ? {} : { nombre_completo }), ...(telefono === undefined ? {} : { telefono }), updated_at: fecha });
      t.deshacer.push(() => Object.assign(c, previo));
      return 1;
    },
    async actualizarCorreo({ idUsuario, correoAnterior, correoNuevo, fecha }, t) {
      if (fallos.actualizarCorreo) throw new Error('UPDATE secreto-interno');
      const c = cuentas.find((x) => x.id_usuario === idUsuario);
      if (c === undefined || c.estado !== 'activo' || c.correo !== correoAnterior) return 0;
      if (cuentas.some((x) => x.id_usuario !== idUsuario && x.correo.toLowerCase() === correoNuevo.toLowerCase())) throw new ErrorPerfilUsuarioRepository('correo_duplicado');
      const previo = { correo: c.correo, updated_at: c.updated_at };
      Object.assign(c, { correo: correoNuevo, updated_at: fecha });
      t.deshacer.push(() => Object.assign(c, previo));
      return 1;
    }
  };

  const crearAuditoria = async (datos, t) => {
    if (typeof fallos.auditar === 'function' && fallos.auditar(datos)) throw new Error('INSERT secreto-interno');
    (t?.pendientes ?? auditorias).push(datos);
  };

  return { enTransaccion, repositorio, crearAuditoria, contadores };
}
