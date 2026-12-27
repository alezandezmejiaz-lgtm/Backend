import assert from 'node:assert/strict';
import test from 'node:test';
import { ErrorCorreo, crearEnviadorCorreo, leerConfiguracionCorreo } from '../src/config/correoConfiguracion.js';
import { ErrorGmailApi, URL_ENVIO_GMAIL, URL_TOKEN_GOOGLE, crearTransporteGmailApi } from '../src/config/correoGmailApi.js';

const ENTORNO = Object.freeze({ CORREO_PROVEEDOR: 'gmail_api', GMAIL_CLIENT_ID: 'id-ficticio', GMAIL_CLIENT_SECRET: 'clave-ficticia-gmail', GMAIL_REFRESH_TOKEN: 'refresco-ficticio-gmail', GMAIL_REMITENTE: 'Licoreria <no-responder@ejemplo.test>' });
const ENTORNO_SMTP = Object.freeze({ SMTP_HOST: 'smtp.ejemplo.test', SMTP_PUERTO: '587', SMTP_USUARIO: 'u', SMTP_CLAVE: 'c', SMTP_REMITENTE: 'no-responder@ejemplo.test' });

function crearFetch({ estadoToken = 200, estadoEnvio = 200 } = {}) {
  const llamadas = [];
  const fetchFn = async (url, opciones) => {
    llamadas.push({ url, opciones });
    if (url === URL_TOKEN_GOOGLE) return { ok: estadoToken === 200, status: estadoToken, json: async () => ({ access_token: 'acceso-ficticio', expires_in: 3600 }) };
    return { ok: estadoEnvio === 200, status: estadoEnvio, json: async () => ({ id: 'm1' }) };
  };
  return { fetchFn, llamadas };
}

test('configuración: CORREO_PROVEEDOR=gmail_api exige las cuatro variables y sin él se conserva SMTP', () => {
  const configuracion = leerConfiguracionCorreo(ENTORNO);
  assert.equal(configuracion.proveedor, 'gmail_api');
  for (const faltante of ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN', 'GMAIL_REMITENTE']) assert.equal(leerConfiguracionCorreo({ ...ENTORNO, [faltante]: undefined }), null, faltante);
  assert.equal(leerConfiguracionCorreo({ ...ENTORNO, GMAIL_REMITENTE: 'sin-arroba' }), null);
  assert.equal(leerConfiguracionCorreo({ ...ENTORNO_SMTP }).proveedor, undefined);
  assert.equal(leerConfiguracionCorreo({ ...ENTORNO_SMTP, CORREO_PROVEEDOR: 'smtp' }).host, 'smtp.ejemplo.test');
  assert.equal(leerConfiguracionCorreo({ ...ENTORNO_SMTP, CORREO_PROVEEDOR: 'gmail_api' }), null);
});

test('transporte Gmail API: renueva el token una vez, envía el mensaje codificado en base64url por HTTPS y reutiliza el token', async () => {
  const { fetchFn, llamadas } = crearFetch();
  const transporte = crearTransporteGmailApi(leerConfiguracionCorreo(ENTORNO), { fetchFn });
  await transporte.sendMail({ from: 'Licoreria <no-responder@ejemplo.test>', to: 'destino@example.test', subject: 'Código', text: 'hola 123456' });
  await transporte.sendMail({ from: 'no-responder@ejemplo.test', to: 'destino@example.test', subject: 'Otro', text: 'x' });
  assert.deepEqual(llamadas.map((l) => l.url), [URL_TOKEN_GOOGLE, URL_ENVIO_GMAIL, URL_ENVIO_GMAIL]);
  assert.equal(llamadas.every((l) => l.url.startsWith('https://')), true);
  assert.equal(llamadas[1].opciones.headers.Authorization, 'Bearer acceso-ficticio');
  const crudo = Buffer.from(JSON.parse(llamadas[1].opciones.body).raw, 'base64url').toString('utf8');
  assert.match(crudo, /To: destino@example\.test/);
  assert.match(crudo, /hola 123456/);
  assert.match(llamadas[0].opciones.body.toString(), /grant_type=refresh_token/);
});

test('transporte Gmail API: vuelve a renovar el token vencido', async () => {
  const { fetchFn, llamadas } = crearFetch();
  let ahora = 0;
  const transporte = crearTransporteGmailApi(leerConfiguracionCorreo(ENTORNO), { fetchFn, ahoraMs: () => ahora });
  await transporte.sendMail({ from: 'a@ejemplo.test', to: 'b@example.test', subject: 's', text: 't' });
  ahora = 3600 * 1000;
  await transporte.sendMail({ from: 'a@ejemplo.test', to: 'b@example.test', subject: 's', text: 't' });
  assert.equal(llamadas.filter((l) => l.url === URL_TOKEN_GOOGLE).length, 2);
});

test('enviador con Gmail API: oculta credenciales y detalles en los fallos y respeta el contrato de ErrorCorreo', async () => {
  const configuracion = leerConfiguracionCorreo(ENTORNO);
  const mensaje = { destino: 'destino@example.test', asunto: 'x', texto: 'y' };
  const { fetchFn } = crearFetch();
  const bueno = crearEnviadorCorreo({ configuracion, crearTransporte: (c) => crearTransporteGmailApi(c, { fetchFn }) });
  assert.equal(bueno.configurado, true);
  await bueno.enviar(mensaje);
  for (const opciones of [{ estadoToken: 401 }, { estadoEnvio: 403 }]) {
    const { fetchFn: malo } = crearFetch(opciones);
    const enviador = crearEnviadorCorreo({ configuracion, crearTransporte: (c) => crearTransporteGmailApi(c, { fetchFn: malo }) });
    await assert.rejects(enviador.enviar(mensaje), (e) => e instanceof ErrorCorreo && e.codigo === 'envio_fallido' && !/ficticio|401|403/.test(e.message) && e.cause === undefined);
  }
  assert.equal(new ErrorGmailApi('x').codigo, 'x');
});
