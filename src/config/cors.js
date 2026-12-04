// Solo los orígenes de esta lista pueden leer las respuestas desde un navegador.
// CORS no sustituye la autenticación ni limita clientes que no sean navegadores.
import { isProvisionalRevocationAllowed } from './auth.js';

// Desarrollo local: `ng serve` (Frontend y AdminWeb), `ionic serve` y Capacitor en Android.
export const LOCAL_ORIGINS = Object.freeze([
  'http://localhost:4200',
  'http://localhost:4201',
  'http://127.0.0.1:4200',
  'http://127.0.0.1:4201',
  'http://localhost:8100',
  'https://localhost'
]);

// Un origen exacto: esquema, host y puerto, sin ruta ni barra final. `*` y `null` no son válidos.
const isOrigin = (value) =>
  URL.canParse(value) && /^https?:$/.test(new URL(value).protocol) && new URL(value).origin === value;

// `CORS_ORIGINS` (separados por comas) reemplaza la lista local. Sin ella, fuera del entorno local
// autorizado no se permite ningún origen.
export function loadCorsOptions(env = process.env) {
  const configured = (env.CORS_ORIGINS ?? '').trim();
  let origin = [];
  if (configured) origin = configured.split(',').map((value) => value.trim()).filter(isOrigin);
  else if (isProvisionalRevocationAllowed(env)) origin = [...LOCAL_ORIGINS];

  return {
    origin,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    exposedHeaders: ['Retry-After'],
    maxAge: 600
  };
}
