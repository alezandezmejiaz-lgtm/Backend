import { ErrorPresupuestoAsistentesRepository } from '../../src/repositories/presupuestoAsistentesRepository.js';

const MAXIMO_EVENTOS = 100;

export function crearLibroIa({ sinConfiguracion = false, fallos = {} } = {}) {
  const filas = [];
  const llamadas = [];
  let consecutivo = 0;
  let cola = Promise.resolve();

  const enTransaccion = (trabajo) => {
    const ejecucion = cola.then(async () => {
      const t = { pendientes: [] };
      const resultado = await trabajo(t);
      filas.push(...t.pendientes);
      return resultado;
    });
    cola = ejecucion.catch(() => {});
    return ejecucion;
  };

  const crearAuditoria = async (datos, t) => {
    if (typeof fallos.auditar === 'function' && fallos.auditar(datos)) throw new Error('INSERT secreto-interno');
    consecutivo += 1;
    (t?.pendientes ?? filas).push({ ...datos, id_auditoria: String(consecutivo) });
  };

  const visibles = (t) => [...filas, ...(t?.pendientes ?? [])];
  const enRango = (fila, inicio, fin) => fila.fecha >= inicio && fila.fecha < fin;
  const idReserva = (fila) => fila.detalle?.id_reserva;
  const cierres = (t) => visibles(t).filter((f) => f.entidad === 'ia' && ['ia_consumo', 'ia_liberacion'].includes(f.accion));

  const pasar = (nombre, argumentos) => {
    llamadas.push({ nombre, argumentos });
    if (Array.isArray(fallos[nombre]) && fallos[nombre].length > 0) {
      const siguiente = fallos[nombre].shift();
      if (siguiente !== null) throw siguiente;
    }
  };

  const repositorio = {
    async bloquearConfiguracion(t) {
      pasar('bloquearConfiguracion', []);
      return sinConfiguracion ? null : '1';
    },
    async resumirMes({ inicio, fin }, t) {
      pasar('resumirMes', [{ inicio, fin }]);
      let consumido = 0n;
      let reservado = 0n;
      const cerradas = new Set(cierres(t).map(idReserva));
      for (const fila of visibles(t).filter((f) => f.entidad === 'ia' && enRango(f, inicio, fin))) {
        if (fila.accion === 'ia_consumo') consumido += BigInt(fila.detalle.micro);
        if (fila.accion === 'ia_reserva' && !cerradas.has(idReserva(fila))) reservado += BigInt(fila.detalle.micro);
      }
      return { consumido, reservado };
    },
    async existeAlerta({ inicio, fin }, t) {
      pasar('existeAlerta', []);
      return visibles(t).some((f) => f.entidad === 'ia' && f.accion === 'ia_alerta_presupuesto' && enRango(f, inicio, fin));
    },
    async leerReserva({ idReserva: id }, t) {
      pasar('leerReserva', [{ idReserva: id }]);
      const reserva = visibles(t).find((f) => f.entidad === 'ia' && f.accion === 'ia_reserva' && idReserva(f) === id);
      if (reserva === undefined) return null;
      return { idUsuario: reserva.id_usuario === null ? null : String(reserva.id_usuario), micro: BigInt(reserva.detalle.micro), modalidad: reserva.detalle.modalidad, asistente: reserva.detalle.asistente, ttlMs: reserva.detalle.ttl_ms ?? null, cerrada: cierres(t).some((c) => idReserva(c) === id) };
    },
    async listarReservasVencibles({ hasta, limite }, t) {
      pasar('listarReservasVencibles', [{ hasta, limite }]);
      const cerradas = new Set(cierres(t).map(idReserva));
      return visibles(t)
        .filter((f) => f.entidad === 'ia' && f.accion === 'ia_reserva' && f.fecha <= hasta && !cerradas.has(idReserva(f)))
        .sort((a, b) => a.fecha - b.fecha || Number(a.id_auditoria) - Number(b.id_auditoria))
        .slice(0, limite)
        .map((f) => ({ idReserva: idReserva(f), idUsuario: f.id_usuario === null ? null : String(f.id_usuario), fecha: f.fecha, micro: BigInt(f.detalle.micro), modalidad: f.detalle.modalidad, asistente: f.detalle.asistente, ttlMs: f.detalle.ttl_ms ?? null }));
    },
    async contarConsultasPorAsistente({ inicio, fin }) {
      pasar('contarConsultasPorAsistente', []);
      const conteo = new Map();
      for (const f of filas.filter((x) => x.entidad === 'ia' && x.accion === 'consulta_asistente' && enRango(x, inicio, fin))) conteo.set(f.detalle.asistente, (conteo.get(f.detalle.asistente) ?? 0) + 1);
      return [...conteo].sort(([a], [b]) => (a < b ? -1 : 1)).map(([asistente, consultas]) => ({ asistente, consultas }));
    },
    async listarConsultasUsuario({ idUsuario, desde, maximo }) {
      pasar('listarConsultasUsuario', [{ idUsuario, desde, maximo }]);
      if (!Number.isSafeInteger(maximo) || maximo < 1 || maximo > MAXIMO_EVENTOS) throw new ErrorPresupuestoAsistentesRepository('entrada_invalida');
      return filas.filter((f) => f.entidad === 'ia' && f.accion === 'consulta_asistente' && f.id_usuario === idUsuario && f.fecha > desde).map((f) => f.fecha).sort((a, b) => b - a).slice(0, maximo);
    }
  };

  const sembrar = (fila) => { consecutivo += 1; filas.push({ id_usuario: null, entidad: 'ia', id_registro: null, ...fila, id_auditoria: String(consecutivo) }); };
  const sembrarConsumo = (micro, iso, idUsuario = '7') => sembrar({ id_usuario: idUsuario, accion: 'ia_consumo', fecha: new Date(iso), detalle: { id_reserva: String(consecutivo + 1).padStart(32, '0'), modalidad: 'texto', asistente: 'aac-001', micro } });
  const sembrarConsulta = (idUsuario, iso, asistente = 'aac-001') => sembrar({ id_usuario: idUsuario, accion: 'consulta_asistente', fecha: new Date(iso), detalle: { modalidad: 'texto', asistente, resultado: 'generada' } });
  const por = (accion) => filas.filter((f) => f.accion === accion);

  return { filas, llamadas, enTransaccion, crearAuditoria, repositorio, sembrarConsumo, sembrarConsulta, por };
}

export const estimadorDePrueba = (modalidad, tamano) => tamano * (modalidad === 'texto' ? 100 : 10);
