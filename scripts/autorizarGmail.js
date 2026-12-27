import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { ALCANCE_GMAIL_SEND, URL_TOKEN_GOOGLE } from '../src/config/correoGmailApi.js';

const [rutaCliente, rutaSalida] = process.argv.slice(2);
if (!rutaCliente || !rutaSalida) {
  console.log('uso: node scripts/autorizarGmail.js <gmail-oauth-client.json> <archivo-de-salida-del-token>');
  process.exit(1);
}
const cliente = JSON.parse(fs.readFileSync(rutaCliente, 'utf8')).installed;
const verificador = crypto.randomBytes(48).toString('base64url');
const desafio = crypto.createHash('sha256').update(verificador).digest('base64url');
const estado = crypto.randomBytes(16).toString('hex');
const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname !== '/') { res.statusCode = 404; res.end(); return; }
  if (url.searchParams.get('state') !== estado || !url.searchParams.get('code')) { res.statusCode = 400; res.end('Autorizacion no valida.'); return; }
  const redireccion = `http://127.0.0.1:${servidor.address().port}`;
  const cuerpo = new URLSearchParams({ code: url.searchParams.get('code'), client_id: cliente.client_id, client_secret: cliente.client_secret, redirect_uri: redireccion, grant_type: 'authorization_code', code_verifier: verificador });
  const respuesta = await fetch(URL_TOKEN_GOOGLE, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: cuerpo });
  const datos = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok || typeof datos.refresh_token !== 'string') {
    res.end('No se obtuvo el token de actualizacion. Revise la consola.');
    console.log(`fallo: http_${respuesta.status} ${typeof datos.error === 'string' ? datos.error : ''}`);
    servidor.close();
    process.exitCode = 1;
    return;
  }
  fs.writeFileSync(rutaSalida, JSON.stringify({ refresh_token: datos.refresh_token, scope: datos.scope }), { mode: 0o600 });
  res.end('Autorizacion completada. Puede cerrar esta ventana.');
  console.log('autorizado: token de actualizacion guardado en el archivo indicado');
  servidor.close();
});
servidor.listen(0, '127.0.0.1', () => {
  const redireccion = `http://127.0.0.1:${servidor.address().port}`;
  const parametros = new URLSearchParams({ client_id: cliente.client_id, redirect_uri: redireccion, response_type: 'code', scope: ALCANCE_GMAIL_SEND, access_type: 'offline', prompt: 'consent', state: estado, code_challenge: desafio, code_challenge_method: 'S256' });
  const direccion = `${cliente.auth_uri}?${parametros}`;
  console.log('Abra este enlace en el navegador e inicie sesion con la cuenta remitente:');
  console.log(direccion);
  spawn('cmd', ['/c', 'start', '""', direccion.replace(/&/g, '^&')], { stdio: 'ignore', detached: true }).unref();
});
