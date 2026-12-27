import { createHash, createHmac, createSecretKey, randomInt, timingSafeEqual } from 'node:crypto';
import { SignJWT } from 'jose/jwt/sign';
import { jwtVerify } from 'jose/jwt/verify';
import { esIdentificadorValido } from './identificador.js';

export const VIGENCIA_SEGUNDOS = 900;
const BYTES_MINIMOS_CLAVE = 32;
const EMISOR = 'currinchero-local';
const AUDIENCIA = 'currinchero-cambio-correo';
const FORMATO_CODIGO = /^[0-9]{6}$/;
const FORMATO_MAC = /^[A-Za-z0-9_-]{43}$/;
const MAXIMO_CARACTERES = 1024;

export const generarCodigoSeisDigitos = () => String(randomInt(0, 1000000)).padStart(6, '0');

export const huellaSolicitud = (solicitud) => createHash('sha256').update(String(solicitud), 'utf8').digest('hex');

export function crearSolicitudCorreo({ clave, ahoraSegundos }) {
  if (!(clave instanceof Uint8Array) || clave.byteLength < BYTES_MINIMOS_CLAVE || typeof ahoraSegundos !== 'function') throw new TypeError('Configuración de cambio de correo no válida.');
  const maestra = createSecretKey(clave);
  const derivar = (proposito) => createHmac('sha256', maestra).update(proposito, 'utf8').digest();
  const llaveFirma = createSecretKey(derivar('cambio-correo:firma'));
  const llaveCodigo = createSecretKey(derivar('cambio-correo:codigo'));

  function leerEpoca() {
    const segundos = ahoraSegundos();
    if (!Number.isSafeInteger(segundos) || segundos < 0) throw new TypeError('Hora de época no válida.');
    return segundos;
  }

  function calcularMac({ idUsuario, correoNuevo, correoActual, exp, codigo }) {
    return createHmac('sha256', llaveCodigo).update(['codigo', idUsuario, correoNuevo, correoActual, String(exp), codigo].join('\n'), 'utf8').digest();
  }

  async function emitir({ idUsuario, correoNuevo, correoActual, codigo }) {
    if (!esIdentificadorValido(idUsuario) || typeof correoNuevo !== 'string' || typeof correoActual !== 'string' || typeof codigo !== 'string' || !FORMATO_CODIGO.test(codigo)) throw new TypeError('Datos no válidos para emitir.');
    const emision = leerEpoca();
    const exp = emision + VIGENCIA_SEGUNDOS;
    const mac = calcularMac({ idUsuario, correoNuevo, correoActual, exp, codigo }).toString('base64url');
    return new SignJWT({ ce: correoNuevo, ch: mac })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(EMISOR)
      .setAudience(AUDIENCIA)
      .setSubject(idUsuario)
      .setIssuedAt(emision)
      .setExpirationTime(exp)
      .sign(llaveFirma);
  }

  async function leer(solicitud) {
    if (typeof solicitud !== 'string' || solicitud === '' || solicitud.length > MAXIMO_CARACTERES) return null;
    try {
      const { payload } = await jwtVerify(solicitud, llaveFirma, { algorithms: ['HS256'], issuer: EMISOR, audience: AUDIENCIA, clockTolerance: 0, currentDate: new Date(leerEpoca() * 1000) });
      const { sub, ce, ch, exp, iat } = payload;
      if (!esIdentificadorValido(sub) || typeof ce !== 'string' || typeof ch !== 'string' || !FORMATO_MAC.test(ch) || !Number.isSafeInteger(exp) || !Number.isSafeInteger(iat) || exp - iat !== VIGENCIA_SEGUNDOS) return null;
      return Object.freeze({ idUsuario: sub, correoNuevo: ce, mac: ch, exp });
    } catch {
      return null;
    }
  }

  function codigoCoincide({ datos, correoActual, codigo }) {
    const esperado = calcularMac({ idUsuario: datos.idUsuario, correoNuevo: datos.correoNuevo, correoActual: typeof correoActual === 'string' ? correoActual : '', exp: datos.exp, codigo: typeof codigo === 'string' ? codigo : '' });
    const recibido = Buffer.from(datos.mac, 'base64url');
    return typeof codigo === 'string' && FORMATO_CODIGO.test(codigo) && recibido.byteLength === esperado.byteLength && timingSafeEqual(recibido, esperado);
  }

  return Object.freeze({ emitir, leer, codigoCoincide });
}
