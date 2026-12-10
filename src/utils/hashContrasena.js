// TSK-045 (M2b). Adaptador de contraseñas con Argon2id (RNF-008). No registra, no persiste ni normaliza contraseñas.
// Solo admite hashes con los parámetros aprobados; la compatibilidad con cuentas reales sigue pendiente.

// Generador aleatorio criptográfico de Node, usado para el contenido del hash de referencia.
import { randomBytes } from 'node:crypto';
// Librería Argon2 con binario precompilado; se conserva su objeto para invocar hash y verify.
import argon2 from 'argon2';

// Parámetros aprobados: variante Argon2id, 19456 KiB de memoria, 2 iteraciones, paralelismo 1 y resumen de 32 bytes.
export const PARAMETROS_ARGON2ID = Object.freeze({ type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1, hashLength: 32 });

// Única forma admitida: versión 19, esos costes, sal de 16 bytes y resumen de 32 bytes en Base64 sin relleno.
// Se exporta para que el registro rechace antes de guardar lo que el inicio de sesión no podría verificar.
// ^ y $ sin la bandera m exigen el texto completo: en JavaScript $ no admite un salto de línea final.
export const HASH_ADMITIDO = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/;

// Indica si la contraseña puede pasar a UTF-8 sin que ningún carácter se sustituya.
function esContrasenaCodificable(contrasena) {
  // Exige texto no vacío y sin sustitutos UTF-16 sueltos, que la codificación reemplazaría en silencio.
  return typeof contrasena === 'string' && contrasena.length > 0 && contrasena.isWellFormed();
}

// Genera el hash codificado de una contraseña, conservándola exactamente como se recibe.
export async function generarHash(contrasena) {
  // Rechaza antes de procesar lo que no pueda codificarse sin pérdida.
  if (!esContrasenaCodificable(contrasena)) {
    // El mensaje es fijo y no incluye la contraseña.
    throw new TypeError('Contraseña no codificable.');
  }
  // Calcula el hash en segundo plano; la librería genera una sal aleatoria nueva de 16 bytes en cada llamada.
  return argon2.hash(contrasena, { ...PARAMETROS_ARGON2ID });
}

// Compara una contraseña con un hash guardado y devuelve true solo si coinciden exactamente.
export async function verificarContrasena(contrasena, hashGuardado) {
  // Una entrada no codificable no coincide con nada; la decisión depende solo de lo recibido, no de la cuenta.
  if (!esContrasenaCodificable(contrasena)) return false;
  // Valida formato y costes ANTES de procesar, para que un hash alterado no imponga memoria ni tiempo arbitrarios.
  if (typeof hashGuardado !== 'string' || !HASH_ADMITIDO.test(hashGuardado)) {
    // Lanza en vez de devolver false: el servicio de acceso hace entonces su comparación de referencia.
    throw new TypeError('Hash almacenado no admitido.');
  }
  // Recalcula con la sal guardada; la librería compara en tiempo constante y solo se acepta el booleano true.
  return (await argon2.verify(hashGuardado, contrasena)) === true;
}

// Crea un hash válido sin contraseña conocida, para comparar cuando no exista una cuenta.
export async function crearHashReferencia() {
  // Usa 32 bytes aleatorios que no se conservan, con el mismo coste que un hash real.
  return generarHash(randomBytes(32).toString('base64url'));
}
