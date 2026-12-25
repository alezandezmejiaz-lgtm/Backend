import { ErrorClientesRepository } from '../../src/repositories/clientesRepository.js';
import { crearAlmacenCuentasAdmin } from './cuentasAdminDobles.js';
import { centimosATexto, textoACentimos } from '../../src/utils/centimos.js';

export function crearAlmacenClientes({ cuentas, permisos, rolPermisos, auditorias, direcciones, pedidos, fallos = {} }) {
  const base = crearAlmacenCuentasAdmin({ cuentas, permisos, rolPermisos, auditorias, fallos });
  const contadores = { lecturas: 0, bloqueos: 0, escrituras: 0, lecturasNota: 0 };

  const clientes = () => cuentas.filter((c) => c.rol === 'Usuario');
  const revisarLectura = () => {
    contadores.lecturas += 1;
    if (fallos.lecturaClientes) throw new ErrorClientesRepository('consulta_fallida');
  };
  const numeroPedidos = (id) => pedidos.filter((p) => p.id_usuario === id && p.estado === 'entregado').length;
  const monto = (id) => centimosATexto(pedidos.filter((p) => p.id_usuario === id && p.estado === 'entregado').reduce((suma, p) => suma + textoACentimos(p.total), 0n));
  const contacto = (c) => ({ correo: c.correo, telefono: c.telefono ?? null });

  const repositorio = {
    async listarClientes({ estado, q, pagina, limite, contacto: conContacto }) {
      revisarLectura();
      const buscado = q?.toLowerCase();
      const filtradas = clientes()
        .filter((c) => (estado === undefined || c.estado === estado) && (buscado === undefined || c.nombre_completo.toLowerCase().includes(buscado) || (conContacto && c.correo.toLowerCase().includes(buscado))))
        .sort((a, b) => Number(a.id_usuario) - Number(b.id_usuario));
      return {
        total: filtradas.length,
        filas: filtradas.slice((pagina - 1) * limite, pagina * limite).map((c) => ({ id_usuario: c.id_usuario, nombre_completo: c.nombre_completo, estado: c.estado, fecha_registro: c.created_at.toISOString(), numero_pedidos: pedidos.filter((p) => p.id_usuario === c.id_usuario).length, ...(conContacto ? contacto(c) : {}) }))
      };
    },
    async leerCliente(id, { contacto: conContacto = false } = {}) {
      revisarLectura();
      const c = clientes().find((x) => x.id_usuario === id);
      return c === undefined ? null : { id_usuario: c.id_usuario, nombre_completo: c.nombre_completo, estado: c.estado, fecha_registro: c.created_at.toISOString(), actualizado_en: c.updated_at.toISOString(), numero_pedidos: numeroPedidos(id), monto_total_pedidos: monto(id), ...(conContacto ? contacto(c) : {}) };
    },
    async listarDirecciones(id, { coordenadas = false } = {}) {
      revisarLectura();
      return direcciones.filter((d) => d.id_usuario === id).map((d) => ({ id_direccion: d.id_direccion, direccion: d.direccion, referencia: d.referencia, principal: d.principal, ...(coordenadas ? { latitud: d.latitud, longitud: d.longitud } : { tiene_ubicacion: d.latitud !== null }) }));
    },
    async listarPedidos({ idUsuario, estado, pagina, limite }) {
      revisarLectura();
      const filtrados = pedidos.filter((p) => p.id_usuario === idUsuario && (estado === undefined || p.estado === estado)).sort((a, b) => b.fecha_pedido - a.fecha_pedido || Number(b.id_pedido) - Number(a.id_pedido));
      return { total: filtrados.length, filas: filtrados.slice((pagina - 1) * limite, pagina * limite).map((p) => ({ id_pedido: p.id_pedido, codigo: p.codigo, estado: p.estado, modalidad_entrega: p.modalidad_entrega, fecha_pedido: p.fecha_pedido.toISOString(), total: p.total })) };
    },
    async leerClienteBloqueado(id) {
      contadores.bloqueos += 1;
      if (fallos.interbloqueos > 0) {
        fallos.interbloqueos -= 1;
        throw new ErrorClientesRepository('interbloqueo');
      }
      if (fallos.lecturaClientes) throw new ErrorClientesRepository('consulta_fallida');
      const c = clientes().find((x) => x.id_usuario === id);
      return c === undefined ? null : { id_usuario: c.id_usuario, nombre_completo: c.nombre_completo, telefono: c.telefono ?? null, estado: c.estado };
    },
    async leerNota(id) {
      contadores.lecturasNota += 1;
      if (fallos.sinColumnaNota) throw new ErrorClientesRepository('consulta_fallida');
      const c = clientes().find((x) => x.id_usuario === id);
      return c === undefined ? null : { nota: c.nota_administrativa ?? null };
    },
    async leerNotaBloqueada(id) {
      contadores.bloqueos += 1;
      if (fallos.interbloqueos > 0) {
        fallos.interbloqueos -= 1;
        throw new ErrorClientesRepository('interbloqueo');
      }
      if (fallos.sinColumnaNota) throw new ErrorClientesRepository('consulta_fallida');
      const c = clientes().find((x) => x.id_usuario === id);
      return c === undefined ? null : { id_usuario: c.id_usuario, nota: c.nota_administrativa ?? null };
    },
    async actualizarNota({ idUsuario, nota, fecha }, t) {
      if (fallos.escritura) throw new ErrorClientesRepository('escritura_fallida');
      if (fallos.sinFilasAfectadas) return 0;
      const c = clientes().find((x) => x.id_usuario === idUsuario);
      if (c === undefined) return 0;
      const previo = { ...c };
      Object.assign(c, { nota_administrativa: nota, updated_at: fecha });
      contadores.escrituras += 1;
      t.deshacer.push(() => Object.assign(c, previo));
      return 1;
    },
    async actualizarCliente({ idUsuario, valores, fecha }, t) {
      if (fallos.escritura) throw new ErrorClientesRepository('escritura_fallida');
      if (fallos.sinFilasAfectadas) return 0;
      const c = clientes().find((x) => x.id_usuario === idUsuario);
      if (c === undefined) return 0;
      const previo = { ...c };
      Object.assign(c, valores, { updated_at: fecha });
      contadores.escrituras += 1;
      t.deshacer.push(() => Object.assign(c, previo));
      return 1;
    }
  };

  return { ...base, repositorio, contadores };
}
