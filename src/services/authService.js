// RF-001 a RF-009, RF-012, RF-014; RNF-008 y RNF-010; DERCAS 14.2.
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { AppError } from '../utils/errors.js';
import { hashPassword, verifyPassword } from '../utils/passwordHash.js';

export const MINIMUM_AGE = 18;
const BUSINESS_TIME_ZONE = 'America/Guayaquil';
const PUBLIC_ROLE = 'Usuario';

// Compara fechas YYYY-MM-DD según el día vigente en Ecuador.
export function isOfAge(birthDate, now = new Date()) {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(now);
  const limit = `${Number(today.slice(0, 4)) - MINIMUM_AGE}${today.slice(4)}`;
  return birthDate <= limit;
}

const publicUser = (user, roleName) => ({
  id: user.id,
  nombreCompleto: user.nombreCompleto,
  correo: user.correo,
  telefono: user.telefono,
  rol: roleName
});

const duplicatedEmail = () => new AppError(409, 'CORREO_REGISTRADO', 'El correo ya está registrado.');
const invalidCredentials = () => new AppError(401, 'CREDENCIALES_INVALIDAS', 'Correo o contraseña incorrectos.');
const invalidToken = () => new AppError(401, 'NO_AUTENTICADO', 'Se requiere una sesión válida.');
const disabledAccount = () => new AppError(403, 'CUENTA_NO_HABILITADA', 'La cuenta no está habilitada.');

export function createAuthService({
  usuarios,
  sesiones,
  auditorias,
  runInTransaction,
  config,
  now = () => new Date()
}) {
  // Hash de relleno: iguala el costo cuando el correo no existe.
  let dummyHash;
  const getDummyHash = () => (dummyHash ??= hashPassword('credencial-inexistente'));

  const requireConfig = () => {
    if (!config.secret) {
      throw new AppError(503, 'AUTENTICACION_NO_CONFIGURADA', 'La autenticación no está disponible.');
    }
  };

  const invalidateDisabled = (idUsuario) => sesiones.invalidate(idUsuario, { motivo: 'cuenta_no_habilitada' });

  // Firma, vigencia, revocación, versión de sesión y estado de la cuenta. El rol y el estado se leen
  // de la base en cada petición, nunca del token. Si la revocación no puede consultarse, no hay acceso.
  const resolveSession = async (token) => {
    requireConfig();
    let payload;
    try {
      payload = jwt.verify(token, config.secret, {
        algorithms: ['HS256'],
        issuer: config.issuer,
        audience: config.audience
      });
    } catch {
      throw invalidToken();
    }
    if (!payload.exp || !/^[1-9]\d*$/.test(payload.sub ?? '')) throw invalidToken();
    if (typeof payload.jti !== 'string' || !/^[0-9a-f-]{36}$/.test(payload.jti)) throw invalidToken();

    if (!Number.isSafeInteger(payload.sver) || payload.sver < 0) throw invalidToken();

    const idUsuario = Number(payload.sub);
    if ((await sesiones.isRevoked(idUsuario, payload.jti)) !== false) throw invalidToken();

    const user = await usuarios.findById(idUsuario);
    if (!user) throw invalidToken();
    const current = payload.sver === (await sesiones.version(idUsuario));
    if (user.estado !== 'activo') {
      // Cubre una desactivación hecha fuera del servicio: el token visto así no revive después.
      if (current) await invalidateDisabled(idUsuario);
      throw disabledAccount();
    }
    if (!current) throw invalidToken();

    return { user, payload };
  };

  return {
    async register({ nombreCompleto, correo, telefono, password, fechaNacimiento }) {
      if (!isOfAge(fechaNacimiento, now())) {
        await auditorias.create({
          accion: 'verificacion_edad',
          entidad: 'usuarios',
          detalle: { contexto: 'registro', resultado: 'rechazado', metodo: 'fecha_nacimiento_declarada' }
        });
        throw new AppError(422, 'EDAD_NO_PERMITIDA', `Debe tener al menos ${MINIMUM_AGE} años para registrarse.`);
      }

      if (await usuarios.findByEmail(correo)) throw duplicatedEmail();
      const passwordHash = await hashPassword(password);

      try {
        return await runInTransaction(async (transaction) => {
          const role = await usuarios.findRoleByName(PUBLIC_ROLE, { transaction });
          if (!role) throw new Error('Rol público no inicializado');

          const user = await usuarios.create(
            { idRol: role.id, nombreCompleto, correo, telefono, passwordHash, fechaNacimiento, estado: 'activo' },
            { transaction }
          );
          await auditorias.create(
            {
              idUsuario: user.id,
              accion: 'verificacion_edad',
              entidad: 'usuarios',
              idRegistro: user.id,
              detalle: {
                contexto: 'registro',
                resultado: 'aprobado',
                metodo: 'fecha_nacimiento_declarada',
                aceptaTerminos: true
              }
            },
            { transaction }
          );

          return publicUser(user, PUBLIC_ROLE);
        });
      } catch (error) {
        if (error.name === 'SequelizeUniqueConstraintError') throw duplicatedEmail();
        throw error;
      }
    },

    async login({ correo, password }) {
      requireConfig();
      const user = await usuarios.findByEmail(correo);
      const matches = await verifyPassword(password, user ? user.passwordHash : await getDummyHash());
      if (!user || !matches) throw invalidCredentials();

      // La versión se lee antes que el estado vigente: un cambio intermedio deja el token sin efecto.
      const sver = await sesiones.version(user.id);
      const account = await usuarios.findById(user.id);
      if (!account) throw invalidCredentials();
      if (account.estado !== 'activo') {
        await invalidateDisabled(account.id);
        throw disabledAccount();
      }

      const token = jwt.sign({ sver }, config.secret, {
        algorithm: 'HS256',
        subject: String(user.id),
        jwtid: randomUUID(),
        expiresIn: config.expiresInSeconds,
        issuer: config.issuer,
        audience: config.audience
      });

      return {
        token,
        tipo: 'Bearer',
        expiraEnSegundos: config.expiresInSeconds,
        usuario: publicUser(account, account.rol.nombre)
      };
    },

    async authenticate(token) {
      const { user } = await resolveSession(token);
      return publicUser(user, user.rol.nombre);
    },

    // RF-011 y RF-089: revoca solo la sesión presentada.
    async logout(token) {
      const { user, payload } = await resolveSession(token);
      await sesiones.revoke({ idUsuario: user.id, jti: payload.jti, exp: payload.exp });
    }
  };
}
