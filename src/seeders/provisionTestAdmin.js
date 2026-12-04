// TSK-033: `npm run provision:prueba` (agregar `-- --revisar` para solo consultar).
// Nunca imprime contraseñas, secretos ni hashes. No altera el esquema.
import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { isProvisionalRevocationAllowed, loadAuthConfig } from '../config/auth.js';
import { sequelize } from '../models/index.js';
import auditorias from '../repositories/auditoriaRepository.js';
import permisos from '../repositories/permisoRepository.js';
import usuarios from '../repositories/usuarioRepository.js';
import { createProvisionService } from '../services/provisionService.js';
import { describeError } from '../utils/safeError.js';

const DATABASE = 'licoreria_junin_currinchero_v32';
const ENV_FILE = fileURLToPath(new URL('../../.env', import.meta.url));
// Cubierto por `.env.*` en .gitignore.
const CREDENTIAL_FILE = fileURLToPath(new URL('../../.env.admin-prueba', import.meta.url));
const TABLES = [
  'roles',
  'permisos',
  'rol_permisos',
  'usuarios',
  'auditorias',
  'categorias',
  'productos',
  'inventarios',
  'movimientos_inventario'
];

const abort = (message) => {
  throw Object.assign(new Error(message), { expected: true });
};

function assertLocalTestEnvironment() {
  if (!isProvisionalRevocationAllowed()) abort('Requiere NODE_ENV test o development y DB_HOST local.');
  if (process.env.DB_NAME !== DATABASE) abort(`DB_NAME debe ser ${DATABASE}.`);
}

async function review() {
  const database = await sequelize.transaction(async (transaction) => {
    const select = async (sql) => (await sequelize.query(sql, { transaction }))[0];
    // MySQL 8 conserva en caché AUTO_INCREMENT salvo que la sesión pida el valor actual.
    await sequelize.query('SET SESSION information_schema_stats_expiry = 0', { transaction });

    const counts = {};
    for (const table of TABLES) counts[table] = (await select(`SELECT COUNT(*) AS total FROM ${table}`))[0].total;

    return {
      tablasEnElEsquema: (
        await select(
          "SELECT COUNT(*) AS total FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'"
        )
      )[0].total,
      filas: counts,
      auditoriasPorAccion: Object.fromEntries(
        (await select('SELECT accion, COUNT(*) AS total FROM auditorias GROUP BY accion ORDER BY accion')).map(
          (row) => [row.accion, row.total]
        )
      ),
      autoIncrement: Object.fromEntries(
        (
          await select(
            "SELECT table_name AS tabla, auto_increment AS siguiente FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN ('permisos','usuarios','auditorias','categorias','productos','inventarios','movimientos_inventario')"
          )
        ).map((row) => [row.tabla, row.siguiente])
      ),
      roles: (await select('SELECT nombre FROM roles ORDER BY id_rol')).map((row) => row.nombre),
      administradores: (
        await select(
          "SELECT COUNT(*) AS total FROM usuarios u JOIN roles r ON r.id_rol = u.id_rol WHERE r.nombre = 'Administrador'"
        )
      )[0].total,
      asignaciones: (
        await select(
          'SELECT r.nombre AS rol, p.codigo FROM rol_permisos rp JOIN roles r ON r.id_rol = rp.id_rol JOIN permisos p ON p.id_permiso = rp.id_permiso ORDER BY r.nombre, p.codigo'
        )
      ).map((row) => `${row.rol}:${row.codigo}`)
    };
  });

  console.log(
    JSON.stringify(
      {
        ...database,
        jwtSecretValido: loadAuthConfig().secret !== null,
        archivoDeCredenciales: existsSync(CREDENTIAL_FILE)
      },
      null,
      2
    )
  );
}

// Agrega JWT_SECRET al final de .env sin reescribir su contenido; no reemplaza uno existente.
function ensureJwtSecret() {
  const current = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, 'utf8') : '';
  if (/^\s*(export\s+)?JWT_SECRET\s*=/m.test(current) || process.env.JWT_SECRET !== undefined) {
    if (loadAuthConfig().secret === null) abort('JWT_SECRET existe pero es insuficiente; no se reemplaza.');
    return 'existente';
  }
  const separator = current === '' || current.endsWith('\n') ? '' : '\n';
  appendFileSync(ENV_FILE, `${separator}JWT_SECRET=${randomBytes(48).toString('base64url')}\n`);
  return 'generado';
}

// El archivo se restringe antes de escribir la contraseña.
function createCredentialFile(content) {
  writeFileSync(CREDENTIAL_FILE, '', { flag: 'wx', mode: 0o600 });
  try {
    if (process.platform === 'win32') {
      const owner = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
      execFileSync('icacls', [CREDENTIAL_FILE, '/inheritance:r', '/grant:r', `${owner}:(F)`, '*S-1-5-18:(F)'], {
        stdio: 'ignore'
      });
    } else {
      chmodSync(CREDENTIAL_FILE, 0o600);
    }
    writeFileSync(CREDENTIAL_FILE, content);
  } catch (error) {
    unlinkSync(CREDENTIAL_FILE);
    throw error;
  }
}

async function provision() {
  console.log(`JWT_SECRET: ${ensureJwtSecret()}`);

  let wroteFile = false;
  const newCredentials = () => {
    if (existsSync(CREDENTIAL_FILE)) abort('Ya existe .env.admin-prueba sin un Administrador; revísalo manualmente.');
    const correo = 'admin-prueba@example.test';
    const password = randomBytes(24).toString('base64url');
    createCredentialFile(`ADMIN_PRUEBA_CORREO=${correo}\nADMIN_PRUEBA_PASSWORD=${password}\n`);
    wroteFile = true;
    return { nombreCompleto: 'Administrador De Prueba', correo, password, fechaNacimiento: '1990-01-01' };
  };

  const service = createProvisionService({
    usuarios,
    permisos,
    auditorias,
    runInTransaction: (work) => sequelize.transaction(work)
  });

  try {
    console.log(JSON.stringify(await service.provisionTestAdmin({ newCredentials }), null, 2));
  } catch (error) {
    // La transacción se revirtió: la contraseña escrita no corresponde a ninguna cuenta.
    if (wroteFile) unlinkSync(CREDENTIAL_FILE);
    throw error;
  }
}

try {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--revisar')) abort('Argumento no reconocido.');
  assertLocalTestEnvironment();
  await (args.includes('--revisar') ? review() : provision());
} catch (error) {
  console.error('Aprovisionamiento no completado:', error.expected ? error.message : describeError(error));
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
