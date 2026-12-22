// TSK-045 (M2b). Emisión y verificación de JWT HS256 (RNF-010). Solo autenticación: no autoriza ni revoca.
// Este módulo no guarda ninguna lista de tokens revocados: el cierre de sesión se persiste en los servicios de sesión (TSK-114).
// TSK-114: la credencial puede llevar la reclamación opcional «ph» (huella del hash de contraseña) para invalidar todas las sesiones al cambiar la contraseña.

// Crea la clave simétrica opaca, los identificadores aleatorios, el HMAC de la huella y su comparación de tiempo constante con las primitivas de Node.
import { createHmac, createSecretKey, randomUUID, timingSafeEqual } from 'node:crypto';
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
// TSK-114: conjunto exacto de claims de un token con huella, en orden alfabético para compararlo.
const CLAIMS_CON_HUELLA = ['aud', 'exp', 'iat', 'iss', 'jti', 'ph', 'sub'];
// TSK-114: la huella son los primeros 32 caracteres hexadecimales en minúsculas de un HMAC-SHA256.
const FORMATO_HUELLA = /^[0-9a-f]{32}$/;
// TSK-114: longitud mínima, en caracteres, de la clave de revocación que se lee de la configuración.
const CARACTERES_MINIMOS_CLAVE_REVOCACION = 32;
// TSK-114: longitud mínima, en bytes, de la clave de revocación que recibe el calculador de huellas.
const BYTES_MINIMOS_CLAVE_REVOCACION = 32;

// TSK-114-C1: longitud mínima, en caracteres Unicode, de cada clave de firma JWT estable.
const CARACTERES_MINIMOS_CLAVE_JWT = 32;

// TSK-114-C1: cuenta caracteres Unicode (puntos de código) y no unidades UTF-16, de modo que un carácter fuera del plano básico cuenta como uno.
const contarCaracteres = (valor) => Array.from(valor).length;

// TSK-114-C1: lee una variable del entorno solo como propiedad propia, sin consultar propiedades heredadas; devuelve undefined si no existe.
function leerVariable(entorno, nombre) {
  // Solo un objeto no nulo puede aportar la variable, y solo si es propia.
  return entorno !== null && typeof entorno === 'object' && Object.hasOwn(entorno, nombre) ? entorno[nombre] : undefined;
}

// TSK-114: lee REVOCACION_CLAVE del entorno inyectado y falla cerrado si falta o es corta; nunca muestra su valor.
export function leerClaveRevocacion(entorno) {
  // Toma la variable solo como propiedad propia, sin consultar propiedades heredadas.
  const valor = leerVariable(entorno, 'REVOCACION_CLAVE');
  // Exige un texto con la longitud mínima en caracteres Unicode; una clave ausente o débil impide componer la aplicación.
  if (typeof valor !== 'string' || contarCaracteres(valor) < CARACTERES_MINIMOS_CLAVE_REVOCACION) {
    // Mensaje fijo que no revela el valor recibido.
    throw new TypeError('Configuración de revocación incompleta.');
  }
  // Entrega los bytes UTF-8 de la clave, que solo se usan como clave del HMAC.
  return Buffer.from(valor, 'utf8');
}

// TSK-114-C1: lee las claves de firma JWT estables y opcionales JWT_CLAVE_USUARIO y JWT_CLAVE_ADMIN; una clave ausente queda undefined (el llamante usa una aleatoria por proceso).
// Una clave presente debe ser texto de al menos 32 caracteres Unicode, distinta de la otra y de REVOCACION_CLAVE; si no, falla cerrado con un mensaje fijo que no revela ningún valor.
export function leerClavesJwt(entorno) {
  // Lee las dos variables y la clave de revocación como propiedades propias.
  const usuario = leerVariable(entorno, 'JWT_CLAVE_USUARIO');
  // Clave de firma del panel administrativo.
  const admin = leerVariable(entorno, 'JWT_CLAVE_ADMIN');
  // Clave de revocación, que no puede reutilizarse como clave de firma.
  const revocacion = leerVariable(entorno, 'REVOCACION_CLAVE');
  // Reúne solo las claves presentes; una variable definida pero vacía o no textual cuenta como presente e inválida.
  const presentes = [usuario, admin].filter((valor) => valor !== undefined);
  // Cada clave presente debe ser texto con la longitud mínima en caracteres Unicode.
  const validas = presentes.every((valor) => typeof valor === 'string' && contarCaracteres(valor) >= CARACTERES_MINIMOS_CLAVE_JWT);
  // Las claves presentes deben ser distintas entre sí y de la clave de revocación.
  const distintas = new Set([...presentes, ...(typeof revocacion === 'string' ? [revocacion] : [])]).size === presentes.length + (typeof revocacion === 'string' ? 1 : 0);
  // Cualquier incumplimiento impide componer la aplicación.
  if (!validas || !distintas) {
    // Mensaje fijo que no revela los valores recibidos.
    throw new TypeError('Configuración de claves JWT no válida.');
  }
  // Entrega los bytes UTF-8 de cada clave presente, o undefined si falta.
  return Object.freeze({ usuario: usuario === undefined ? undefined : Buffer.from(usuario, 'utf8'), admin: admin === undefined ? undefined : Buffer.from(admin, 'utf8') });
}

// TSK-118: lee RESTABLECIMIENTO_CLAVE, la clave con la que se firman los códigos de restablecimiento asistido (RF-010, RF-191).
// Debe ser texto de al menos 32 caracteres Unicode y distinta de REVOCACION_CLAVE, JWT_CLAVE_USUARIO y JWT_CLAVE_ADMIN; si no, falla cerrado con un mensaje fijo que no revela ningún valor.
export function leerClaveRestablecimiento(entorno) {
  // Toma la variable solo como propiedad propia, sin consultar propiedades heredadas.
  const valor = leerVariable(entorno, 'RESTABLECIMIENTO_CLAVE');
  // Lee las demás claves de la aplicación para exigir que ninguna se reutilice.
  const otras = ['REVOCACION_CLAVE', 'JWT_CLAVE_USUARIO', 'JWT_CLAVE_ADMIN'].map((nombre) => leerVariable(entorno, nombre));
  // Exige un texto con la longitud mínima en caracteres Unicode y distinto de cada una de las otras claves.
  if (typeof valor !== 'string' || contarCaracteres(valor) < CARACTERES_MINIMOS_CLAVE_REVOCACION || otras.some((otra) => otra === valor)) {
    // Mensaje fijo que no revela el valor recibido.
    throw new TypeError('Configuración de restablecimiento no válida.');
  }
  // Entrega los bytes UTF-8 de la clave, que solo se usan como clave de HMAC.
  return Buffer.from(valor, 'utf8');
}

// TSK-114: crea el calculador de huellas a partir de la clave de revocación; la clave queda encapsulada.
export function crearCalculadorHuella(claveRevocacion) {
  // Exige una clave binaria de al menos 256 bits.
  if (!(claveRevocacion instanceof Uint8Array) || claveRevocacion.byteLength < BYTES_MINIMOS_CLAVE_REVOCACION) {
    // Mensaje fijo que no revela la clave.
    throw new TypeError('Configuración de revocación incompleta.');
  }
  // Copia la clave en un objeto opaco, que no se ve afectado si el llamante modifica su arreglo.
  const llave = createSecretKey(claveRevocacion);
  // Devuelve la función que calcula la huella de un hash de contraseña.
  return function calcularHuella(passwordHash) {
    // Sin un hash utilizable no existe huella: nunca se firma una huella de un valor vacío.
    if (typeof passwordHash !== 'string' || passwordHash === '') throw new TypeError('Hash no válido para la huella.');
    // Calcula el HMAC-SHA256 del hash y conserva solo los primeros 32 hexadecimales; el hash no se devuelve ni se registra.
    return createHmac('sha256', llave).update(passwordHash, 'utf8').digest('hex').slice(0, 32);
  };
}

// TSK-114: compara dos huellas en tiempo constante; cualquier valor que no tenga la forma de una huella no coincide.
export function huellasIguales(a, b) {
  // Ambas deben ser textos con la forma exacta de una huella antes de compararse.
  if (typeof a !== 'string' || typeof b !== 'string' || !FORMATO_HUELLA.test(a) || !FORMATO_HUELLA.test(b)) return false;
  // Compara los bytes de las dos huellas, que tienen la misma longitud por el formato exigido.
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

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
  // TSK-114: «huella» es opcional; con ella la credencial lleva la reclamación «ph», y sin ella conserva los seis claims originales.
  async function emitir({ id_usuario, rol, huella } = {}) {
    // Exige un identificador válido y un rol con duración propia, sin consultar propiedades heredadas.
    if (!esIdentificadorValido(id_usuario) || !Object.hasOwn(duraciones, rol)) {
      // No emite ante datos inconsistentes.
      throw new TypeError('Identidad no válida para emitir.');
    }
    // TSK-114: una huella presente debe tener la forma exacta; una malformada no se firma.
    if (huella !== undefined && (typeof huella !== 'string' || !FORMATO_HUELLA.test(huella))) {
      // Mensaje fijo que no incluye la huella recibida.
      throw new TypeError('Huella no válida para emitir.');
    }
    // Instante de emisión.
    const iat = leerEpoca();
    // Instante de expiración según el rol.
    const exp = iat + duraciones[rol];
    // Rechaza una suma que pierda precisión entera.
    if (!Number.isSafeInteger(exp)) throw new TypeError('Expiración no representable.');
    // Parte de una carga vacía (o solo con la huella «ph» cuando se entregó) que tendrá además los claims siguientes; sub es un identificador seudónimo que puede identificar a una persona.
    const token = new SignJWT(huella === undefined ? {} : { ph: huella })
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
      // Añade un identificador aleatorio del token; los servicios de sesión lo usan para registrar su cierre (TSK-114).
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
      // Obtiene los nombres de los claims en orden alfabético para compararlos con los conjuntos aprobados.
      const claves = Object.keys(payload).sort().join();
      // Rechaza claims de más o de menos; solo se admiten los seis originales o esos seis más «ph».
      if (claves !== CLAIMS.join() && claves !== CLAIMS_CON_HUELLA.join()) return null;
      // Toma los valores ya firmados.
      const { sub, iat, exp, jti, iss, aud, ph } = payload;
      // TSK-114: una huella presente debe ser un texto con la forma exacta de una huella.
      if (ph !== undefined && (typeof ph !== 'string' || !FORMATO_HUELLA.test(ph))) return null;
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
      // Entrega solo datos de autenticación; el rol y los permisos deben consultarse aparte. La huella solo aparece si la credencial la llevaba.
      return Object.freeze(ph === undefined ? { id_usuario: sub, jti, iat, exp } : { id_usuario: sub, jti, iat, exp, huella: ph });
    } catch { // No conserva ni registra el error, que podría describir el token.
      // Rechazo uniforme.
      return null;
    }
  }

  // Expone solo las dos operaciones; la clave queda encapsulada.
  return Object.freeze({ emitir, verificar });
}
