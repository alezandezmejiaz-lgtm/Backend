const MIN_SECRET_BYTES = 32;
const DEFAULT_EXPIRES_SECONDS = 3600;
const MAX_EXPIRES_SECONDS = 86400;

// La revocación en `auditorias` es provisional y está autorizada solo en un entorno local de prueba.
// Listas cerradas y coincidencia exacta: un valor omitido o distinto no habilita nada.
const AUTHORIZED_ENVIRONMENTS = Object.freeze(['test', 'development']);
const LOCAL_DB_HOSTS = Object.freeze(['localhost', '127.0.0.1', '::1']);

export const isProvisionalRevocationAllowed = (env = process.env) =>
  AUTHORIZED_ENVIRONMENTS.includes(env.NODE_ENV) && LOCAL_DB_HOSTS.includes(env.DB_HOST);

// Fuera del entorno autorizado, o sin un JWT_SECRET suficiente, no se entrega secreto: no se
// emiten ni se aceptan tokens. No existe secreto por defecto.
export function loadAuthConfig(env = process.env) {
  const secret = isProvisionalRevocationAllowed(env) ? (env.JWT_SECRET ?? '') : '';
  const requested = Number(env.JWT_EXPIRES_IN_SECONDS);
  const expiresInSeconds =
    Number.isInteger(requested) && requested > 0 && requested <= MAX_EXPIRES_SECONDS
      ? requested
      : DEFAULT_EXPIRES_SECONDS;

  return {
    secret: Buffer.byteLength(secret, 'utf8') >= MIN_SECRET_BYTES ? secret : null,
    expiresInSeconds,
    issuer: 'licoreria-junin-backend',
    audience: 'licoreria-junin-clientes'
  };
}
