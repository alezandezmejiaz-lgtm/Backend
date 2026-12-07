// TSK-045 (M2b). Emisión y verificación de JWT HS256 (RNF-010). Solo autenticación: no autoriza ni revoca.
// El identificador jti no permite cerrar sesión: no existe ninguna lista de tokens revocados.

// Crea la clave simétrica opaca y los identificadores aleatorios con las primitivas de Node.
import { createSecretKey, randomUUID } from 'node:crypto';
// Constructor de JWT firmados de jose; se importa solo el submódulo necesario.
import { SignJWT } from 'jose/jwt/sign';
// Verificador de firma y claims de jose; se importa solo el submódulo necesario.
import { jwtVerify } from 'jose/jwt/verify';
// Validación del identificador BIGINT expresado como texto.
import { esIdentificadorValido } from './identificador.js';

// Longitud mínima de la clave: 32 bytes, es decir, 256 bits.
const BYTES_MINIMOS_CLAVE = 32;
// Tolerancia de reloj aprobada: ninguna.
const TOLERANCIA_SEGUNDOS = 0;
// Conjunto exacto de claims de un token, en orden alfabético para compararlo.
const CLAIMS = ['aud', 'exp', 'iat', 'iss', 'jti', 'sub'];
// Los dos roles aprobados, que determinan la duración al emitir; el rol no viaja en el token.
const ROLES = ['Usuario', 'Administrador'];
// Forma canónica de un UUID versión 4 en minúsculas.
const FORMATO_JTI = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Crea el emisor y verificador; todos los parámetros se inyectan y ninguno tiene valor por defecto.
export function crearCredencialJwt({ clave, emisor, audiencia, duracionesSegundos, ahoraSegundos } = {}) {
  // Exige una clave binaria de al menos 256 bits; su aleatoriedad es responsabilidad de quien la crea.
  const claveValida = clave instanceof Uint8Array && clave.byteLength >= BYTES_MINIMOS_CLAVE;
  // Exige emisor y audiencia como textos con contenido.
  const nombresValidos = [emisor, audiencia].every((nombre) => typeof nombre === 'string' && nombre !== '');
  // Exige una duración entera positiva para cada rol aprobado.
  const duracionesValidas = ROLES.every((rol) => Number.isSafeInteger(duracionesSegundos?.[rol]) && duracionesSegundos[rol] > 0);
  // Impide construir con una configuración incompleta o débil.
  if (!claveValida || !nombresValidos || !duracionesValidas || typeof ahoraSegundos !== 'function') {
    // Mensaje fijo que no revela la clave ni otros valores.
    throw new TypeError('Configuración de credenciales incompleta.');
  }
  // Copia la clave en un objeto opaco, que no se ve afectado si el llamante modifica su arreglo.
  const llave = createSecretKey(clave);
  // Copia las duraciones para que no puedan alterarse después de construir.
  const duraciones = Object.freeze({ Usuario: duracionesSegundos.Usuario, Administrador: duracionesSegundos.Administrador });

  // Lee la hora de época en segundos, distinta del reloj monotónico usado para plazos y límites.
  function leerEpoca() {
    // Consulta el reloj inyectado.
    const segundos = ahoraSegundos();
    // Solo admite enteros seguros no negativos.
    if (!Number.isSafeInteger(segundos) || segundos < 0) {
      // Un reloj no válido impide emitir y verificar.
      throw new TypeError('Hora de época no válida.');
    }
    // Entrega la hora validada.
    return segundos;
  }

  // Emite un token para una identidad ya comprobada por el servicio de autenticación.
  async function emitir({ id_usuario, rol } = {}) {
    // Exige un identificador válido y un rol con duración propia, sin consultar propiedades heredadas.
    if (!esIdentificadorValido(id_usuario) || !Object.hasOwn(duraciones, rol)) {
      // No emite ante datos inconsistentes.
      throw new TypeError('Identidad no válida para emitir.');
    }
    // Instante de emisión.
    const iat = leerEpoca();
    // Instante de expiración según el rol.
    const exp = iat + duraciones[rol];
    // Rechaza una suma que pierda precisión entera.
    if (!Number.isSafeInteger(exp)) throw new TypeError('Expiración no representable.');
    // Parte de una carga vacía que solo tendrá los claims siguientes; sub es un identificador seudónimo que puede identificar a una persona.
    const token = new SignJWT({})
      // Declara el algoritmo HS256 y el tipo JWT.
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      // Guarda el identificador como texto, sin perder precisión.
      .setSubject(id_usuario)
      // Identifica quién emite.
      .setIssuer(emisor)
      // Identifica a quién va destinado.
      .setAudience(audiencia)
      // Fija el instante de emisión.
      .setIssuedAt(iat)
      // Fija el instante exacto de expiración.
      .setExpirationTime(exp)
      // Añade un identificador aleatorio del token, que no sirve para revocarlo.
      .setJti(randomUUID());
    // Firma de forma asíncrona; la firma iniciada no puede interrumpirse.
    return token.sign(llave);
  }

  // Verifica un token y devuelve sus datos, o null ante cualquier fallo sin indicar la causa.
  async function verificar(token) {
    // Todo error de formato, firma, claims o reloj se convierte en rechazo.
    try {
      // Comprueba firma, algoritmo, emisor, audiencia, claims obligatorios y expiración sin tolerancia.
      const { payload, protectedHeader } = await jwtVerify(token, llave, {
        // Fija el algoritmo para impedir "none" u otros.
        algorithms: ['HS256'],
        // Emisor esperado.
        issuer: emisor,
        // Audiencia esperada.
        audience: audiencia,
        // Claims que deben existir.
        requiredClaims: CLAIMS,
        // Sin margen de reloj.
        clockTolerance: TOLERANCIA_SEGUNDOS,
        // Usa la hora inyectada en lugar de la del sistema.
        currentDate: new Date(leerEpoca() * 1000)
      });
      // No se pidió a la librería comprobar el tipo, así que aquí se exige exactamente JWT en la cabecera.
      if (protectedHeader.typ !== 'JWT') return null;
      // Rechaza claims de más o de menos.
      if (Object.keys(payload).sort().join() !== CLAIMS.join()) return null;
      // Toma los valores ya firmados.
      const { sub, iat, exp, jti, iss, aud } = payload;
      // Exige coincidencia exacta; no admite una audiencia en forma de lista.
      if (iss !== emisor || aud !== audiencia) return null;
      // Exige instantes enteros y una expiración posterior a la emisión.
      if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp) || iat < 0 || exp <= iat) return null;
      // Vuelve a leer la hora porque la verificación fue asíncrona.
      const instante = leerEpoca();
      // Rechaza una emisión futura o un token que ya alcanzó su expiración.
      if (iat > instante || instante >= exp) return null;
      // Exige sujeto BIGINT válido e identificador de token con forma UUID versión 4.
      if (!esIdentificadorValido(sub) || typeof jti !== 'string' || !FORMATO_JTI.test(jti)) return null;
      // Entrega solo datos de autenticación; el rol y los permisos deben consultarse aparte.
      return Object.freeze({ id_usuario: sub, jti, iat, exp });
    } catch { // No conserva ni registra el error, que podría describir el token.
      // Rechazo uniforme.
      return null;
    }
  }

  // Expone solo las dos operaciones; la clave queda encapsulada.
  return Object.freeze({ emitir, verificar });
}
