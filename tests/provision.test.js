// Aprovisionamiento de prueba (TSK-033) con repositorios en memoria. No requiere MySQL.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { PERMISSIONS } from '../src/config/permissions.js';
import { createProvisionService } from '../src/services/provisionService.js';
import { verifyPassword } from '../src/utils/passwordHash.js';

const credentials = {
  nombreCompleto: 'Administrador Ficticio',
  correo: 'admin@example.test',
  password: 'Clave-Ficticia-123',
  fechaNacimiento: '1990-01-01'
};

let permissions;
let assignments;
let users;
let audits;
let requested;

const service = createProvisionService({
  usuarios: {
    findRoleByName: async () => ({ id: 1 }),
    countByRole: async (idRol) => users.filter((user) => user.idRol === idRol).length,
    create: async (data) => {
      const user = { id: users.length + 1, ...data };
      users.push(user);
      return user;
    }
  },
  permisos: {
    findByCode: async (codigo) => permissions.find((p) => p.codigo === codigo) ?? null,
    create: async (data) => {
      const permission = { id: permissions.length + 1, ...data };
      permissions.push(permission);
      return permission;
    },
    isAssigned: async (idRol, idPermiso) => assignments.has(`${idRol}:${idPermiso}`),
    assign: async (idRol, idPermiso) => assignments.add(`${idRol}:${idPermiso}`)
  },
  auditorias: { create: async (entry) => audits.push(entry) },
  runInTransaction: (work) => work({})
});

const provision = () =>
  service.provisionTestAdmin({
    newCredentials: () => {
      requested += 1;
      return credentials;
    }
  });

describe('aprovisionamiento de prueba (RF-184, RF-187, RF-193)', () => {
  beforeEach(() => {
    permissions = [];
    assignments = new Set();
    users = [];
    audits = [];
    requested = 0;
  });

  it('registra los siete permisos, crea un solo Administrador y guarda solo el hash', async () => {
    const first = await provision();
    assert.deepEqual(first.permisosAsignados.sort(), Object.values(PERMISSIONS).sort());
    assert.equal(first.administradorCreado, true);
    assert.equal(permissions.length, 7);
    assert.equal(users[0].idRol, 1);
    assert.equal(await verifyPassword(credentials.password, users[0].passwordHash), true);
    assert.ok(!JSON.stringify([users, audits, first]).includes(credentials.password));
  });

  it('es idempotente: repetirlo no escribe ni genera credenciales', async () => {
    await provision();
    const before = [permissions.length, assignments.size, users.length, audits.length];
    const second = await provision();
    assert.deepEqual(second, { permisosCreados: [], permisosAsignados: [], administradorCreado: false });
    assert.deepEqual([permissions.length, assignments.size, users.length, audits.length], before);
    assert.equal(requested, 1);
  });

  it('no crea otra cuenta cuando ya existe un Administrador', async () => {
    users.push({ id: 1, idRol: 1 });
    assert.equal((await provision()).administradorCreado, false);
    assert.equal(users.length, 1);
    assert.equal(requested, 0);
  });
});
