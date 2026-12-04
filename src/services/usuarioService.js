// RF-183, RF-185, RF-189, RF-190 y RF-193.
import { notFound, validationError } from '../utils/errors.js';

const STATUSES = ['activo', 'inactivo', 'bloqueado'];

const view = (user) => ({
  id: user.id,
  nombreCompleto: user.nombreCompleto,
  correo: user.correo,
  telefono: user.telefono ?? null,
  rol: user.rol.nombre,
  estado: user.estado
});

export function createUsuarioService({ usuarios, sesiones, auditorias, runInTransaction }) {
  return {
    async list(filters) {
      const { rows, count } = await usuarios.list(filters);
      return { datos: rows.map(view), paginacion: { pagina: filters.pagina, limite: filters.limite, total: count } };
    },

    // Única vía admitida para activar, desactivar o bloquear: el estado y la invalidación de las
    // sesiones anteriores se guardan juntos, de modo que reactivar no revive ningún token.
    // Sin ruta HTTP: todavía no hay un permiso autorizado para gestionar usuarios.
    async changeStatus(actorId, idUsuario, estado) {
      if (!STATUSES.includes(estado)) throw validationError('estado', `Valores permitidos: ${STATUSES.join(', ')}.`);

      await runInTransaction(async (transaction) => {
        const user = await usuarios.lockById(idUsuario, { transaction });
        if (!user) throw notFound('La cuenta no existe.');

        const previous = user.estado;
        if (previous !== estado) {
          await usuarios.updateStatus(user, estado, { transaction });
          await auditorias.create(
            {
              idUsuario: actorId,
              accion: 'estado_cuenta_actualizado',
              entidad: 'usuarios',
              idRegistro: idUsuario,
              detalle: { anterior: previous, nuevo: estado }
            },
            { transaction }
          );
        }
        // Se invalida aunque el estado no cambie: cubre una modificación previa hecha fuera del Backend.
        await sesiones.invalidate(idUsuario, { motivo: 'cambio_estado', transaction });
      });
    }
  };
}
