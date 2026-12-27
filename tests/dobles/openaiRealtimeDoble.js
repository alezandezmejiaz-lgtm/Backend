import { WebSocket, WebSocketServer } from 'ws';

export async function esperarHasta(condicion, { tiempoMs = 3000, mensaje = 'condicion no cumplida' } = {}) {
  const limite = Date.now() + tiempoMs;
  while (Date.now() < limite) {
    if (await condicion()) return;
    await new Promise((resolver) => { setTimeout(resolver, 5); });
  }
  throw new Error(`Tiempo agotado: ${mensaje}`);
}

export const pausa = (ms) => new Promise((resolver) => { setTimeout(resolver, ms); });

export async function abrirOpenAIDoble(t, { rechazarConexion = false } = {}) {
  const servidor = new WebSocketServer({ port: 0, host: '127.0.0.1', verifyClient: () => !rechazarConexion });
  await new Promise((resolver) => servidor.once('listening', resolver));
  const doble = { sockets: [], recibidos: [], cabeceras: [], urls: [], conexiones: 0 };
  servidor.on('connection', (socket, req) => {
    doble.conexiones += 1;
    doble.sockets.push(socket);
    doble.cabeceras.push(req.headers);
    doble.urls.push(req.url);
    socket.on('message', (datos) => { doble.recibidos.push(JSON.parse(datos.toString('utf8'))); });
    socket.on('error', () => {});
  });
  doble.url = `ws://127.0.0.1:${servidor.address().port}/v1/realtime`;
  doble.puerto = servidor.address().port;
  doble.ultimo = () => doble.sockets.at(-1);
  doble.emitir = (evento) => doble.ultimo().send(JSON.stringify(evento));
  doble.tipos = () => doble.recibidos.map((evento) => evento.type);
  doble.de = (tipo) => doble.recibidos.filter((evento) => evento.type === tipo);
  doble.caerUpstream = () => doble.ultimo().terminate();
  doble.cerrar = async () => {
    for (const socket of doble.sockets) socket.terminate();
    await new Promise((resolver) => { servidor.close(() => resolver()); });
  };
  t.after(() => doble.cerrar());
  return doble;
}

export async function conectarCliente({ puerto, ruta, ticket, origen = 'https://localhost', protocolos, cabeceras = {} }) {
  const lista = protocolos ?? (ticket === undefined ? [] : [`ticket.${ticket}`]);
  const socket = new WebSocket(`ws://127.0.0.1:${puerto}${ruta}`, lista, { headers: { ...(origen === null ? {} : { Origin: origen }), ...cabeceras } });
  const mensajes = [];
  const cliente = { socket, mensajes, cierre: null, estadoHttp: null, abierto: false };
  socket.on('message', (datos) => { mensajes.push(JSON.parse(datos.toString('utf8'))); });
  socket.on('close', (codigo) => { cliente.cierre = codigo; });
  socket.on('unexpected-response', (_req, respuesta) => { cliente.estadoHttp = respuesta.statusCode; respuesta.resume(); });
  socket.on('error', () => {});
  cliente.resultado = await new Promise((resolver) => {
    socket.once('open', () => { cliente.abierto = true; resolver('abierto'); });
    socket.once('unexpected-response', (_req, respuesta) => { resolver(`http_${respuesta.statusCode}`); });
    socket.once('error', () => { setTimeout(() => resolver(cliente.estadoHttp === null ? 'error' : `http_${cliente.estadoHttp}`), 20); });
  });
  cliente.enviar = (evento) => socket.send(typeof evento === 'string' ? evento : JSON.stringify(evento));
  cliente.tipos = () => mensajes.map((mensaje) => mensaje.type);
  cliente.de = (tipo) => mensajes.filter((mensaje) => mensaje.type === tipo);
  cliente.cerrar = () => new Promise((resolver) => { if (socket.readyState === WebSocket.CLOSED) resolver(); else { socket.once('close', () => resolver()); socket.terminate(); } });
  return cliente;
}
