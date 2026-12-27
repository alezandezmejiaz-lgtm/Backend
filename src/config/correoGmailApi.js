import nodemailer from 'nodemailer';

export const URL_TOKEN_GOOGLE = 'https://oauth2.googleapis.com/token';
export const URL_ENVIO_GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
export const ALCANCE_GMAIL_SEND = 'https://www.googleapis.com/auth/gmail.send';
const MARGEN_EXPIRACION_MS = 60000;
const TIEMPO_PREDETERMINADO_MS = 10000;

export class ErrorGmailApi extends Error {
  constructor(codigo) {
    super(codigo);
    this.name = 'ErrorGmailApi';
    this.codigo = codigo;
  }
}

export function crearTransporteGmailApi(configuracion, { fetchFn = globalThis.fetch, ahoraMs = () => Date.now(), tiempoMaximoMs = TIEMPO_PREDETERMINADO_MS } = {}) {
  if (typeof fetchFn !== 'function') throw new TypeError('Cliente HTTP no válido.');
  let acceso = null;
  const solicitar = async (url, opciones) => {
    const respuesta = await fetchFn(url, { ...opciones, signal: AbortSignal.timeout(tiempoMaximoMs) });
    if (!respuesta.ok) throw new ErrorGmailApi(`http_${respuesta.status}`);
    return respuesta.json();
  };
  const obtenerToken = async () => {
    if (acceso !== null && acceso.venceMs - MARGEN_EXPIRACION_MS > ahoraMs()) return acceso.valor;
    const cuerpo = new URLSearchParams({ client_id: configuracion.clienteId, client_secret: configuracion.clienteClave, refresh_token: configuracion.tokenRefresco, grant_type: 'refresh_token' });
    const datos = await solicitar(URL_TOKEN_GOOGLE, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: cuerpo });
    if (typeof datos?.access_token !== 'string' || datos.access_token === '') throw new ErrorGmailApi('token_invalido');
    const segundos = Number.isFinite(datos.expires_in) ? datos.expires_in : 300;
    acceso = { valor: datos.access_token, venceMs: ahoraMs() + segundos * 1000 };
    return acceso.valor;
  };
  const armador = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows', disableFileAccess: true, disableUrlAccess: true });
  async function sendMail(mensaje) {
    const { message } = await armador.sendMail(mensaje);
    const raw = message.toString('base64url');
    const token = await obtenerToken();
    await solicitar(URL_ENVIO_GMAIL, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw }) });
  }
  return Object.freeze({ sendMail });
}
