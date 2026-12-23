import { ErrorDireccionUsuarioRepository } from '../../src/repositories/direccionUsuarioRepository.js';

export function crearAlmacenDirecciones({ cuentas, direcciones, pedidos = [], auditorias, fallos = {} }) {
  let cola = Promise.resolve();
  let numero = 0;
  let siguienteId = 100;
  const contadores = { bloqueos: 0, lecturas: 0 };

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

  const proyectar = (d) => ({ id_direccion: d.id_direccion, direccion: d.direccion, referencia: d.referencia, latitud: d.latitud, longitud: d.longitud, principal: d.principal });
  const propias = (idUsuario) => direcciones.filter((d) => d.id_usuario === idUsuario);

  const repositorio = {
    async listar(idUsuario) {
      contadores.lecturas += 1;
      if (fallos.lectura) throw new ErrorDireccionUsuarioRepository('consulta_fallida');
      return propias(idUsuario).sort((a, b) => Number(b.principal) - Number(a.principal) || Number(a.id_direccion) - Number(b.id_direccion)).map(proyectar);
    },
    async bloquearUsuario(idUsuario) {
      contadores.bloqueos += 1;
      if (fallos.interbloqueos > 0) {
        fallos.interbloqueos -= 1;
        throw new ErrorDireccionUsuarioRepository('interbloqueo');
      }
      if (fallos.lectura) throw new ErrorDireccionUsuarioRepository('consulta_fallida');
      const c = cuentas.find((x) => x.id_usuario === idUsuario);
      return c === undefined ? null : { estado: c.estado };
    },
    async contar(idUsuario) {
      return propias(idUsuario).length;
    },
    async leerBloqueada(idDireccion, idUsuario) {
      const d = direcciones.find((x) => x.id_direccion === idDireccion && x.id_usuario === idUsuario);
      return d === undefined ? null : proyectar(d);
    },
    async crear({ idUsuario, direccion, referencia, latitud, longitud, principal, fecha }, t) {
      if (fallos.escritura) throw new ErrorDireccionUsuarioRepository('escritura_fallida');
      const nueva = { id_direccion: String(++siguienteId), id_usuario: idUsuario, direccion, referencia, latitud, longitud, principal, created_at: fecha, updated_at: fecha };
      direcciones.push(nueva);
      t.deshacer.push(() => { direcciones.splice(direcciones.indexOf(nueva), 1); });
      return { id_direccion: nueva.id_direccion };
    },
    async actualizar({ idDireccion, idUsuario, valores, fecha }, t) {
      if (fallos.escritura) throw new ErrorDireccionUsuarioRepository('escritura_fallida');
      const d = direcciones.find((x) => x.id_direccion === idDireccion && x.id_usuario === idUsuario);
      if (d === undefined) return 0;
      const previo = { ...d };
      Object.assign(d, valores, { updated_at: fecha });
      t.deshacer.push(() => Object.assign(d, previo));
      return 1;
    },
    async quitarPrincipal({ idUsuario, fecha }, t) {
      const afectadas = propias(idUsuario).filter((d) => d.principal);
      for (const d of afectadas) {
        const previo = { principal: d.principal, updated_at: d.updated_at };
        Object.assign(d, { principal: false, updated_at: fecha });
        t.deshacer.push(() => Object.assign(d, previo));
      }
      return afectadas.length;
    },
    async existeReferenciaPedido(idDireccion) {
      return pedidos.some((p) => p.id_direccion === idDireccion);
    },
    async eliminar({ idDireccion, idUsuario }, t) {
      if (fallos.eliminarEnUso) throw new ErrorDireccionUsuarioRepository('en_uso');
      const indice = direcciones.findIndex((x) => x.id_direccion === idDireccion && x.id_usuario === idUsuario);
      if (indice < 0) return 0;
      const [fila] = direcciones.splice(indice, 1);
      t.deshacer.push(() => { direcciones.splice(indice, 0, fila); });
      return 1;
    }
  };

  const crearAuditoria = async (datos, t) => {
    if (typeof fallos.auditar === 'function' && fallos.auditar(datos)) throw new Error('INSERT secreto-interno');
    (t?.pendientes ?? auditorias).push(datos);
  };

  return { enTransaccion, repositorio, crearAuditoria, contadores };
}
