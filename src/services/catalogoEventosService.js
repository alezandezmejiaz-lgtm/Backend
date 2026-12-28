export const RECURSOS_EVENTO = Object.freeze(['catalogo', 'negocio']);
export const LATIDO_MS = 20000;
export const COALESCENCIA_MS = 300;
export const REINTENTO_CLIENTE_MS = 2000;
export const MAXIMO_CONEXIONES = 300;
export const MAXIMO_POR_ORIGEN = 5;

const FRAME_LATIDO = ': ping\n\n';

export class ErrorEventosCatalogo extends Error {
  constructor(codigo) {
    super(codigo);
    this.name = 'ErrorEventosCatalogo';
    this.codigo = codigo;
  }
}

function enteroPositivo(valor, predeterminado) {
  if (valor === undefined) return predeterminado;
  if (!Number.isSafeInteger(valor) || valor < 1) throw new TypeError('Configuración de eventos no válida.');
  return valor;
}

export function crearCatalogoEventos({
  latidoMs,
  coalescenciaMs,
  reintentoMs,
  maximoConexiones,
  maximoPorOrigen,
  temporizadores
} = {}) {
  const latido = enteroPositivo(latidoMs, LATIDO_MS);
  const coalescencia = enteroPositivo(coalescenciaMs, COALESCENCIA_MS);
  const reintento = enteroPositivo(reintentoMs, REINTENTO_CLIENTE_MS);
  const limiteTotal = enteroPositivo(maximoConexiones, MAXIMO_CONEXIONES);
  const limiteOrigen = enteroPositivo(maximoPorOrigen, MAXIMO_POR_ORIGEN);
  const reloj = {
    setTimeout: temporizadores?.setTimeout ?? setTimeout,
    clearTimeout: temporizadores?.clearTimeout ?? clearTimeout,
    setInterval: temporizadores?.setInterval ?? setInterval,
    clearInterval: temporizadores?.clearInterval ?? clearInterval
  };

  const versiones = { catalogo: 0, negocio: 0 };
  const pendientes = new Map();
  const clientes = new Set();
  const porOrigen = new Map();
  let intervalo;
  let cerrado = false;

  const sinTemporizador = (temporizador) => {
    temporizador?.unref?.();
    return temporizador;
  };

  function olvidar(cliente) {
    if (!clientes.delete(cliente)) return false;
    const restantes = (porOrigen.get(cliente.origen) ?? 1) - 1;
    if (restantes <= 0) porOrigen.delete(cliente.origen);
    else porOrigen.set(cliente.origen, restantes);
    if (clientes.size === 0 && intervalo !== undefined) {
      reloj.clearInterval(intervalo);
      intervalo = undefined;
    }
    return true;
  }

  function cerrarCliente(cliente) {
    olvidar(cliente);
    try {
      cliente.cerrar();
    } catch {
      return;
    }
  }

  function difundir(texto) {
    for (const cliente of [...clientes]) {
      let entregado = false;
      try {
        entregado = cliente.escribir(texto) !== false;
      } catch {
        entregado = false;
      }
      if (!entregado) cerrarCliente(cliente);
    }
  }

  function vaciar(recurso) {
    pendientes.delete(recurso);
    if (cerrado) return;
    versiones[recurso] += 1;
    difundir(`event: cambio\ndata: ${JSON.stringify({ recurso, v: versiones[recurso] })}\n\n`);
  }

  function publicar(recurso) {
    if (cerrado || !RECURSOS_EVENTO.includes(recurso) || pendientes.has(recurso)) return;
    pendientes.set(recurso, sinTemporizador(reloj.setTimeout(() => vaciar(recurso), coalescencia)));
  }

  function suscribir(cliente) {
    if (cerrado) throw new ErrorEventosCatalogo('servicio_cerrado');
    if (typeof cliente?.escribir !== 'function' || typeof cliente?.cerrar !== 'function' || typeof cliente?.origen !== 'string') throw new TypeError('Cliente de eventos no válido.');
    if (clientes.size >= limiteTotal) throw new ErrorEventosCatalogo('limite_total');
    if ((porOrigen.get(cliente.origen) ?? 0) >= limiteOrigen) throw new ErrorEventosCatalogo('limite_origen');
    clientes.add(cliente);
    porOrigen.set(cliente.origen, (porOrigen.get(cliente.origen) ?? 0) + 1);
    if (intervalo === undefined) intervalo = sinTemporizador(reloj.setInterval(() => difundir(FRAME_LATIDO), latido));
    return Object.freeze({
      saludo: `retry: ${reintento}\nevent: hola\ndata: ${JSON.stringify({ catalogo: versiones.catalogo, negocio: versiones.negocio })}\n\n`,
      cancelar: () => olvidar(cliente)
    });
  }

  function cerrar() {
    if (cerrado) return;
    cerrado = true;
    for (const temporizador of pendientes.values()) reloj.clearTimeout(temporizador);
    pendientes.clear();
    for (const cliente of [...clientes]) cerrarCliente(cliente);
    if (intervalo !== undefined) {
      reloj.clearInterval(intervalo);
      intervalo = undefined;
    }
  }

  return Object.freeze({
    publicar,
    suscribir,
    cerrar,
    conexiones: () => clientes.size,
    versiones: () => ({ catalogo: versiones.catalogo, negocio: versiones.negocio })
  });
}
