import { ErrorAdministracion } from './administracionService.js';
import { TEXTO_NO_CONFORME } from './asistentesService.js';
import { evaluarFundamentacion, evaluarSalidaVoz } from './vozSalidaValidacion.js';

export const MAXIMO_BYTES_MENSAJE_CLIENTE = 65536;
export const MAXIMO_MENSAJES_POR_VENTANA = 200;
export const VENTANA_MENSAJES_MS = 1000;
export const INTERVALO_PRESUPUESTO_PREDETERMINADO_MS = 10000;
export const BYTES_POR_MILISEGUNDO_PCM16_24K = 48;

const ABIERTO = 1;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAXIMO_DELTA = 1048576;
const MAXIMO_TEXTO_SALIDA = 4000;
const MAXIMO_BYTES_RETENIDOS = 8388608;
const nuevaSalida = () => ({ acumulada: '', final: null, retenidos: [], bytesRetenidos: 0, liberada: false, rechazada: false });
const ESTADOS_RESPUESTA = Object.freeze(['completed', 'cancelled', 'failed', 'incomplete']);
const MENSAJE_NO_PERMITIDO = Object.freeze({ type: 'backend.error', codigo: 'mensaje_no_permitido' });

const programarPredeterminado = (accion, ms) => {
  const temporizador = setTimeout(accion, ms);
  temporizador.unref?.();
  return temporizador;
};

const cancelarPredeterminado = (temporizador) => clearTimeout(temporizador);

const esObjetoPlano = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor) && [Object.prototype, null].includes(Object.getPrototypeOf(valor));

const soloClaves = (evento, claves) => {
  const propias = Reflect.ownKeys(evento);
  return propias.length === claves.length && claves.every((clave) => propias.includes(clave));
};

const bytesDeBase64 = (texto) => {
  const relleno = texto.endsWith('==') ? 2 : texto.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((texto.length * 3) / 4) - relleno);
};

const textoDe = (datos) => (Buffer.isBuffer(datos) ? datos : Array.isArray(datos) ? Buffer.concat(datos) : Buffer.from(datos));

export function crearVozReleService({ asistentes, verificarUsuarioActivo, programar = programarPredeterminado, cancelar = cancelarPredeterminado, ahora = () => Date.now(), intervaloPresupuestoMs = INTERVALO_PRESUPUESTO_PREDETERMINADO_MS, maximoBytesMensaje = MAXIMO_BYTES_MENSAJE_CLIENTE, maximoMensajes = MAXIMO_MENSAJES_POR_VENTANA, ventanaMensajesMs = VENTANA_MENSAJES_MS } = {}) {
  const metodos = ['autorizarConexionVoz', 'conectarProveedorVoz', 'registrarReleVoz', 'limitesVoz', 'presupuestoAgotadoVoz', 'evaluarIntervencionVoz', 'cerrarConexionVoz'];
  if (!metodos.every((nombre) => typeof asistentes?.[nombre] === 'function') || (verificarUsuarioActivo !== undefined && typeof verificarUsuarioActivo !== 'function') || ![programar, cancelar, ahora].every((operacion) => typeof operacion === 'function') || ![intervaloPresupuestoMs, maximoBytesMensaje, maximoMensajes, ventanaMensajesMs].every((valor) => Number.isSafeInteger(valor) && valor >= 1)) throw new TypeError('Dependencias del relé de voz incompletas.');

  const abiertos = new Map();

  async function liberar(idSesion) {
    await Promise.resolve().then(() => asistentes.cerrarConexionVoz(idSesion, 'conexion')).catch(() => {});
  }

  async function autorizar({ asistente, idSesion, ticket } = {}) {
    const autorizacion = await asistentes.autorizarConexionVoz({ asistente, idSesion, ticket });
    if (verificarUsuarioActivo === undefined) return autorizacion;
    let activo = false;
    try {
      activo = (await verificarUsuarioActivo(autorizacion.idUsuario)) === true;
    } catch {
      activo = false;
    }
    if (activo) return autorizacion;
    await liberar(idSesion);
    throw new ErrorAdministracion(403, 'sin_permiso');
  }

  async function atender({ socket, idSesion } = {}) {
    let cerrado = false;
    let listo = false;
    let upstream = null;
    let respuestaEnCurso = false;
    let descartarSalida = false;
    let itemSalida = null;
    let bytesSalida = 0;
    let salida = nuevaSalida();
    let pedidosAutorizados = [];
    let contenidoAprobado = null;
    let temporizadorDuracion;
    let temporizadorPresupuesto;
    let inicioVentana = ahora();
    let mensajesVentana = 0;

    const enviar = (evento) => {
      if (socket.readyState !== ABIERTO) return;
      try {
        socket.send(JSON.stringify(evento));
      } catch {
        return;
      }
    };
    const aProveedor = (evento) => {
      if (upstream === null) return false;
      try {
        return upstream.enviar(evento) !== false;
      } catch {
        return false;
      }
    };
    const rechazarMensaje = () => enviar(MENSAJE_NO_PERMITIDO);

    function finalizar(motivo) {
      if (cerrado) return;
      cerrado = true;
      cancelar(temporizadorDuracion);
      cancelar(temporizadorPresupuesto);
      abiertos.delete(idSesion);
      enviar({ type: 'backend.estado', estado: 'cerrada', motivo });
      try {
        upstream?.cerrar();
      } catch {
        upstream = null;
      }
      try {
        socket.close(1000);
      } catch {
        try {
          socket.terminate();
        } catch {
          return;
        }
      }
      programar(() => { try { socket.terminate(); } catch { return; } }, 1000);
    }

    async function cerrarSesion(motivo) {
      await Promise.resolve().then(() => asistentes.cerrarConexionVoz(idSesion, motivo)).catch(() => {});
      finalizar(motivo);
    }

    function reiniciarSalida() {
      descartarSalida = false;
      itemSalida = null;
      bytesSalida = 0;
      salida = nuevaSalida();
    }

    function recordarItem(evento) {
      if (itemSalida === null && typeof evento.item_id === 'string' && evento.item_id !== '' && evento.item_id.length <= 256) itemSalida = evento.item_id;
    }

    function entregar(evento) {
      if (evento.type === 'response.output_audio.delta') bytesSalida += bytesDeBase64(evento.delta);
      enviar(evento);
    }

    function liberarSalida() {
      salida.liberada = true;
      const pendientes = salida.retenidos;
      salida.retenidos = [];
      salida.bytesRetenidos = 0;
      for (const evento of pendientes) entregar(evento);
    }

    function rechazarSalida(motivo = 'respuesta_no_conforme') {
      if (salida.rechazada) return;
      salida.rechazada = true;
      salida.retenidos = [];
      salida.bytesRetenidos = 0;
      descartarSalida = true;
      respuestaEnCurso = false;
      aProveedor({ type: 'response.cancel' });
      if (itemSalida !== null) aProveedor({ type: 'conversation.item.delete', item_id: itemSalida });
      enviar({ type: 'response.cancelled' });
      enviar({ type: 'backend.rechazo', motivo: 'respuesta_no_conforme', texto: TEXTO_NO_CONFORME });
      Promise.resolve().then(() => asistentes.registrarRespuestaNoConforme?.(idSesion, motivo)).catch(() => {});
    }

    const salidaConforme = (texto) => evaluarSalidaVoz({ texto, pedidosAutorizados }).conforme === true;

    const salidaFundamentada = (texto) => contenidoAprobado === null || evaluarFundamentacion({ texto, contenidoAprobado }).conforme === true;

    function validarTranscripcion() {
      const { acumulada, final } = salida;
      const hayFinal = typeof final === 'string';
      if (hayFinal && acumulada !== '' && final !== acumulada) {
        rechazarSalida('transcripcion_inconsistente');
        return false;
      }
      if ((hayFinal && !salidaConforme(final)) || !salidaConforme(acumulada)) {
        rechazarSalida();
        return false;
      }
      if (!salidaFundamentada(hayFinal ? final : acumulada)) {
        rechazarSalida();
        return false;
      }
      return true;
    }

    function concluirSalida() {
      if (salida.rechazada) return false;
      if (salida.liberada) return true;
      if (!validarTranscripcion()) return false;
      const texto = typeof salida.final === 'string' ? salida.final : salida.acumulada;
      if (salida.retenidos.length > 0 && texto.trim() === '') {
        rechazarSalida();
        return false;
      }
      liberarSalida();
      return true;
    }

    function cancelarRespuesta() {
      if (!respuestaEnCurso) return;
      respuestaEnCurso = false;
      descartarSalida = true;
      salida.retenidos = [];
      salida.bytesRetenidos = 0;
      aProveedor({ type: 'response.cancel' });
      if (itemSalida !== null && bytesSalida > 0) aProveedor({ type: 'conversation.item.truncate', item_id: itemSalida, content_index: 0, audio_end_ms: Math.floor(bytesSalida / BYTES_POR_MILISEGUNDO_PCM16_24K) });
    }

    function vigilarPresupuesto() {
      temporizadorPresupuesto = programar(async () => {
        if (cerrado) return;
        let agotado = false;
        try {
          agotado = (await asistentes.presupuestoAgotadoVoz(idSesion)) === true;
        } catch {
          agotado = false;
        }
        if (cerrado) return;
        if (agotado) await cerrarSesion('presupuesto');
        else vigilarPresupuesto();
      }, intervaloPresupuestoMs);
    }

    async function tratarTranscripcion(evento) {
      const idItem = typeof evento.item_id === 'string' && evento.item_id !== '' && evento.item_id.length <= 256 ? evento.item_id : null;
      const borrar = () => { if (idItem !== null) aProveedor({ type: 'conversation.item.delete', item_id: idItem }); };
      let decision;
      try {
        decision = await asistentes.evaluarIntervencionVoz({ idSesion, transcripcion: evento.transcript });
      } catch {
        decision = { accion: 'error', codigo: 'no_disponible' };
      }
      if (cerrado) return;
      if (decision?.accion === 'responder' && typeof decision.instrucciones === 'string') {
        if (respuestaEnCurso) {
          borrar();
          enviar({ type: 'backend.error', codigo: 'respuesta_en_curso' });
          return;
        }
        respuestaEnCurso = true;
        reiniciarSalida();
        pedidosAutorizados = Array.isArray(decision.pedidosAutorizados) ? decision.pedidosAutorizados : [];
        contenidoAprobado = typeof decision.contenidoAprobado === 'string' ? decision.contenidoAprobado : null;
        if (!aProveedor({ type: 'response.create', response: { instructions: decision.instrucciones } })) respuestaEnCurso = false;
      } else if (decision?.accion === 'rechazar') {
        enviar({ type: 'backend.rechazo', motivo: decision.motivo === 'sin_contexto' ? 'sin_contexto' : 'fuera_de_dominio', texto: decision.texto });
        borrar();
      } else if (decision?.accion === 'error') {
        enviar({ type: 'backend.error', codigo: 'no_disponible' });
        borrar();
      }
    }

    function manejarProveedor(evento) {
      if (cerrado) return;
      switch (evento.type) {
        case 'input_audio_buffer.speech_started':
          cancelarRespuesta();
          enviar({ type: evento.type });
          break;
        case 'input_audio_buffer.speech_stopped':
          enviar({ type: evento.type });
          break;
        case 'response.created':
          respuestaEnCurso = true;
          reiniciarSalida();
          break;
        case 'response.output_audio.delta': {
          if (descartarSalida || salida.liberada || typeof evento.delta !== 'string' || evento.delta === '' || evento.delta.length > MAXIMO_DELTA || !BASE64.test(evento.delta)) break;
          respuestaEnCurso = true;
          recordarItem(evento);
          const delta = { type: evento.type, delta: evento.delta };
          salida.bytesRetenidos += evento.delta.length;
          if (salida.bytesRetenidos > MAXIMO_BYTES_RETENIDOS) {
            rechazarSalida();
            break;
          }
          salida.retenidos.push(delta);
          break;
        }
        case 'response.output_audio_transcript.delta': {
          if (descartarSalida || salida.liberada || typeof evento.delta !== 'string' || evento.delta.length > MAXIMO_TEXTO_SALIDA) break;
          recordarItem(evento);
          salida.acumulada += evento.delta;
          if (!salidaConforme(salida.acumulada)) {
            rechazarSalida();
            break;
          }
          salida.retenidos.push({ type: evento.type, delta: evento.delta });
          break;
        }
        case 'response.output_audio_transcript.done':
          if (descartarSalida || salida.liberada) break;
          recordarItem(evento);
          if (typeof evento.transcript === 'string') {
            salida.final = evento.transcript;
            salida.bytesRetenidos += evento.transcript.length;
            if (salida.bytesRetenidos > MAXIMO_BYTES_RETENIDOS) {
              rechazarSalida();
              break;
            }
            salida.retenidos.push({ type: evento.type, transcript: evento.transcript });
            validarTranscripcion();
          }
          break;
        case 'response.done': {
          if (salida.rechazada) break;
          respuestaEnCurso = false;
          if (!descartarSalida && !concluirSalida()) break;
          const estado = evento.response?.status;
          enviar(ESTADOS_RESPUESTA.includes(estado) ? { type: evento.type, response: { status: estado } } : { type: evento.type });
          break;
        }
        case 'response.cancelled':
          if (salida.rechazada) break;
          respuestaEnCurso = false;
          enviar({ type: evento.type });
          break;
        case 'conversation.item.input_audio_transcription.completed':
          tratarTranscripcion(evento).catch(() => {});
          break;
        case 'conversation.item.input_audio_transcription.failed':
          if (typeof evento.item_id === 'string' && evento.item_id !== '' && evento.item_id.length <= 256) aProveedor({ type: 'conversation.item.delete', item_id: evento.item_id });
          enviar({ type: 'backend.error', codigo: 'transcripcion_no_valida' });
          break;
        case 'error':
          respuestaEnCurso = false;
          break;
        default:
          break;
      }
    }

    function manejarCliente(datos, esBinario) {
      if (cerrado) return;
      const instante = ahora();
      if (instante - inicioVentana >= ventanaMensajesMs) {
        inicioVentana = instante;
        mensajesVentana = 0;
      }
      mensajesVentana += 1;
      if (mensajesVentana > maximoMensajes) {
        enviar({ type: 'backend.error', codigo: 'frecuencia_excedida' });
        cerrarSesion('conexion').catch(() => {});
        return;
      }
      if (esBinario === true) return rechazarMensaje();
      const crudo = textoDe(datos);
      if (crudo.length > maximoBytesMensaje) return rechazarMensaje();
      let evento;
      try {
        evento = JSON.parse(crudo.toString('utf8'));
      } catch {
        return rechazarMensaje();
      }
      if (!esObjetoPlano(evento) || typeof evento.type !== 'string') return rechazarMensaje();
      if (evento.type === 'cliente.finalizar' && soloClaves(evento, ['type'])) {
        cerrarSesion('usuario').catch(() => {});
        return undefined;
      }
      if (!['input_audio_buffer.append', 'input_audio_buffer.commit', 'response.cancel'].includes(evento.type)) return rechazarMensaje();
      if (!listo) return enviar({ type: 'backend.error', codigo: 'sesion_no_lista' });
      if (evento.type === 'input_audio_buffer.append') {
        if (!soloClaves(evento, ['type', 'audio']) || typeof evento.audio !== 'string' || evento.audio === '' || evento.audio.length > maximoBytesMensaje || !BASE64.test(evento.audio)) return rechazarMensaje();
        aProveedor({ type: evento.type, audio: evento.audio });
        return undefined;
      }
      if (!soloClaves(evento, ['type'])) return rechazarMensaje();
      if (evento.type === 'input_audio_buffer.commit') aProveedor({ type: evento.type });
      else cancelarRespuesta();
      return undefined;
    }

    abiertos.set(idSesion, cerrarSesion);
    socket.on('error', () => {});
    socket.on('close', () => { if (!cerrado) cerrarSesion('conexion').catch(() => {}); });
    socket.on('message', (datos, esBinario) => {
      try {
        manejarCliente(datos, esBinario);
      } catch {
        rechazarMensaje();
      }
    });
    if (asistentes.registrarReleVoz(idSesion, { alCerrar: (motivo) => finalizar(motivo) }) !== true) {
      finalizar('conexion');
      return;
    }
    try {
      upstream = await asistentes.conectarProveedorVoz(idSesion);
    } catch {
      await cerrarSesion('proveedor');
      return;
    }
    if (cerrado) {
      try {
        upstream.cerrar();
      } catch {
        upstream = null;
      }
      return;
    }
    upstream.alEvento(manejarProveedor);
    upstream.alCerrar(() => { if (!cerrado) cerrarSesion('proveedor').catch(() => {}); });
    const limites = asistentes.limitesVoz(idSesion);
    if (limites === null) {
      await cerrarSesion('conexion');
      return;
    }
    temporizadorDuracion = programar(() => { cerrarSesion('duracion').catch(() => {}); }, limites.restanteMs);
    vigilarPresupuesto();
    listo = true;
    enviar({ type: 'backend.estado', estado: 'lista' });
  }

  async function detener() {
    await Promise.all([...abiertos.values()].map((cerrarSesion) => cerrarSesion('conexion').catch(() => {})));
  }

  return Object.freeze({ autorizar, atender, liberar, detener });
}
