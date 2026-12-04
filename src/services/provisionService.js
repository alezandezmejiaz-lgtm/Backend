// RF-184, RF-186, RF-187 y RF-193: aprovisionamiento de prueba autorizado en TSK-033.
// Solo agrega lo que falta; nunca modifica ni elimina cuentas, permisos o asignaciones existentes.
import { PERMISSION_DESCRIPTIONS, PERMISSIONS } from '../config/permissions.js';
import { hashPassword } from '../utils/passwordHash.js';

const ADMIN_ROLE = 'Administrador';
const ORIGIN = 'aprovisionamiento_prueba';

export function createProvisionService({ usuarios, permisos, auditorias, runInTransaction }) {
  return {
    // `newCredentials` solo se invoca si hay que crear el primer Administrador.
    async provisionTestAdmin({ newCredentials }) {
      return runInTransaction(async (transaction) => {
        // El bloqueo de la fila del rol serializa ejecuciones simultáneas.
        const role = await usuarios.findRoleByName(ADMIN_ROLE, { transaction, lock: true });
        if (!role) throw new Error('Rol Administrador no inicializado');

        const created = [];
        const assigned = [];
        for (const codigo of Object.values(PERMISSIONS)) {
          let permission = await permisos.findByCode(codigo, { transaction });
          if (!permission) {
            permission = await permisos.create(
              { codigo, descripcion: PERMISSION_DESCRIPTIONS[codigo] },
              { transaction }
            );
            created.push(codigo);
          }
          if (!(await permisos.isAssigned(role.id, permission.id, { transaction }))) {
            await permisos.assign(role.id, permission.id, { transaction });
            assigned.push(codigo);
          }
        }
        if (assigned.length > 0) {
          await auditorias.create(
            {
              accion: 'permisos_asignados',
              entidad: 'rol_permisos',
              idRegistro: role.id,
              detalle: { codigos: assigned, origen: ORIGIN }
            },
            { transaction }
          );
        }

        let adminCreated = false;
        if ((await usuarios.countByRole(role.id, { transaction })) === 0) {
          const { nombreCompleto, correo, password, fechaNacimiento } = await newCredentials();
          const user = await usuarios.create(
            {
              idRol: role.id,
              nombreCompleto,
              correo,
              passwordHash: await hashPassword(password),
              fechaNacimiento,
              estado: 'activo'
            },
            { transaction }
          );
          await auditorias.create(
            {
              accion: 'cuenta_administrativa_creada',
              entidad: 'usuarios',
              idRegistro: user.id,
              detalle: { origen: ORIGIN }
            },
            { transaction }
          );
          adminCreated = true;
        }

        return { permisosCreados: created, permisosAsignados: assigned, administradorCreado: adminCreated };
      });
    }
  };
}
