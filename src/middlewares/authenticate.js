// RF-013, RF-014, RF-228 y RNF-012: identidad y rol se comprueban en el servidor.
import { AppError } from '../utils/errors.js';

export function authenticate(authService) {
  return async (req, res, next) => {
    const match = /^Bearer ([^\s]+)$/.exec(req.headers.authorization ?? '');
    if (!match) throw new AppError(401, 'NO_AUTENTICADO', 'Se requiere una sesión válida.');
    req.user = await authService.authenticate(match[1]);
    req.token = match[1];
    next();
  };
}

// RF-187: sin una política explícita, el rol por sí solo no concede ninguna operación administrativa.
export const denyAll = () => false;

// Cada ruta declara su permiso; sin permiso declarado o sin un `true` explícito se deniega.
export function requirePermission(permission, authorize = denyAll) {
  return async (req, res, next) => {
    const granted = permission
      ? await authorize({ user: req.user, method: req.method, path: req.path, permission })
      : false;
    if (granted !== true) {
      throw new AppError(403, 'SIN_PERMISO', 'No tiene permiso para esta operación.');
    }
    next();
  };
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user?.rol)) {
      throw new AppError(403, 'SIN_PERMISO', 'No tiene permiso para esta operación.');
    }
    next();
  };
}
