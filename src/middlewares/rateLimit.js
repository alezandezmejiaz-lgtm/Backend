// RNF-014: ventana fija en memoria. Válida para una sola instancia; se reinicia con el proceso.
import { AppError } from '../utils/errors.js';

const MAX_KEYS = 10000;

export function rateLimit({ max, windowMs, key = (req) => req.ip, now = Date.now }) {
  const hits = new Map();

  return (req, res, next) => {
    const time = now();
    const id = key(req);
    let entry = hits.get(id);

    if (!entry || entry.resetAt <= time) {
      if (hits.size >= MAX_KEYS) {
        for (const [storedKey, stored] of hits) {
          if (stored.resetAt <= time) hits.delete(storedKey);
        }
        if (hits.size >= MAX_KEYS) hits.delete(hits.keys().next().value);
      }
      entry = { count: 0, resetAt: time + windowMs };
      hits.set(id, entry);
    }

    entry.count += 1;
    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - time) / 1000)));
      throw new AppError(429, 'DEMASIADAS_SOLICITUDES', 'Demasiados intentos. Inténtelo más tarde.');
    }
    next();
  };
}
