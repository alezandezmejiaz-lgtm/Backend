import { WebSocketServer } from 'ws';

import { MAXIMO_BYTES_MENSAJE_CLIENTE } from '../services/vozReleService.js';

const RUTA_CONEXION = /^\/api\/asistentes\/(aac-00[123])\/voz\/sesiones\/([0-9a-f]{32})\/conexion$/;
const PREFIJO_TICKET = 'ticket.';
const PROTOCOLO_FIJO = 'voz.v1';
const TEXTOS_ESTADO = Object.freeze({ 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found' });

function responderYCerrar(socket, estado) {
  const texto = TEXTOS_ESTADO[estado] ?? TEXTOS_ESTADO[404];
  const respuesta = `HTTP/1.1 ${TEXTOS_ESTADO[estado] === undefined ? 404 : estado} ${texto}\r\nConnection: close\r\nContent-Length: 0\r\nCache-Control: no-store\r\n\r\n`;
  try {
    socket.write(respuesta, () => socket.destroy());
  } catch {
    socket.destroy();
  }
}

function leerTicket(cabecera) {
  if (typeof cabecera !== 'string' || cabecera.length > 512) return null;
  const protocolo = cabecera.split(',').map((valor) => valor.trim()).find((valor) => valor.startsWith(PREFIJO_TICKET));
  return protocolo === undefined ? null : protocolo.slice(PREFIJO_TICKET.length);
}

function leerRuta(direccion) {
  if (typeof direccion !== 'string' || direccion.length > 200 || direccion.includes('?') || direccion.includes('#')) return null;
  return RUTA_CONEXION.exec(direccion);
}

export function crearVozReleController({ rele, origenesCors, maximoBytesMensaje = MAXIMO_BYTES_MENSAJE_CLIENTE } = {}) {
  if (typeof rele?.autorizar !== 'function' || typeof rele?.atender !== 'function' || typeof rele?.liberar !== 'function' || typeof rele?.detener !== 'function' || !Array.isArray(origenesCors) || !Number.isSafeInteger(maximoBytesMensaje) || maximoBytesMensaje < 1) throw new TypeError('Dependencias de la conexión de voz incompletas.');

  const servidorWs = new WebSocketServer({
    noServer: true,
    maxPayload: maximoBytesMensaje,
    perMessageDeflate: false,
    handleProtocols: (protocolos) => (protocolos.has(PROTOCOLO_FIJO) ? PROTOCOLO_FIJO : [...protocolos].find((protocolo) => protocolo.startsWith(PREFIJO_TICKET)) ?? false)
  });

  async function alActualizar(req, socket, head) {
    socket.on('error', () => {});
    try {
      const coincidencia = req.method === 'GET' ? leerRuta(req.url) : null;
      if (coincidencia === null || String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket') return responderYCerrar(socket, 404);
      if (typeof req.headers.origin !== 'string' || !origenesCors.includes(req.headers.origin)) return responderYCerrar(socket, 403);
      if (req.headers['sec-websocket-version'] !== '13' || typeof req.headers['sec-websocket-key'] !== 'string') return responderYCerrar(socket, 400);
      const ticket = leerTicket(req.headers['sec-websocket-protocol']);
      if (ticket === null) return responderYCerrar(socket, 401);
      const [, asistente, idSesion] = coincidencia;
      try {
        await rele.autorizar({ asistente, idSesion, ticket });
      } catch (error) {
        return responderYCerrar(socket, [401, 403, 404].includes(error?.estado) ? error.estado : 404);
      }
      if (socket.destroyed) return rele.liberar(idSesion);
      return servidorWs.handleUpgrade(req, socket, head, (ws) => { rele.atender({ socket: ws, idSesion }).catch(() => {}); });
    } catch {
      return responderYCerrar(socket, 404);
    }
  }

  async function detener() {
    await rele.detener();
  }

  return Object.freeze({ alActualizar, detener });
}
