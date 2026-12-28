const CABECERAS_FLUJO = Object.freeze({
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no'
});
const REINTENTO_SEGUNDOS = '5';
const MAXIMO_BYTES_PENDIENTES = 65536;

export function crearCatalogoEventosController({ eventos, resolverOrigen } = {}) {
  if (typeof eventos?.suscribir !== 'function' || typeof resolverOrigen !== 'function') throw new TypeError('Dependencias de eventos incompletas.');

  const rechazar = (res, codigo) => res.set({ 'Cache-Control': 'no-store', 'Retry-After': REINTENTO_SEGUNDOS }).status(503).json({ error: codigo });

  function abrir(req, res) {
    if (req.method === 'HEAD') {
      res.writeHead(200, CABECERAS_FLUJO);
      res.end();
      return undefined;
    }
    let origen;
    try {
      origen = String(resolverOrigen(req));
    } catch {
      return rechazar(res, 'no_disponible');
    }
    let suscripcion;
    const cliente = {
      origen,
      escribir: (texto) => {
        if (res.destroyed || res.writableEnded) return false;
        return res.write(texto) || res.writableLength < MAXIMO_BYTES_PENDIENTES;
      },
      cerrar: () => {
        if (!res.writableEnded) res.end();
        res.socket?.destroySoon?.();
      }
    };
    try {
      suscripcion = eventos.suscribir(cliente);
    } catch (error) {
      if (error?.codigo === 'limite_total' || error?.codigo === 'limite_origen') return rechazar(res, 'demasiadas_conexiones');
      return rechazar(res, 'no_disponible');
    }
    req.socket?.setTimeout?.(0);
    req.socket?.setNoDelay?.(true);
    req.socket?.setKeepAlive?.(true);
    res.once('close', suscripcion.cancelar);
    res.writeHead(200, CABECERAS_FLUJO);
    res.flushHeaders();
    res.write(suscripcion.saludo);
    return undefined;
  }

  return Object.freeze({ abrir });
}
