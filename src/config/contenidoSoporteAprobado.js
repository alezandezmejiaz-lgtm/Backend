const MAXIMO_COINCIDENCIAS = 2;
const MAXIMO_COINCIDENCIAS_POLITICAS = 5;
const NO_CONFIGURADO = 'No configurado por el negocio todavía';
const NOMBRES_DIA = Object.freeze(['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']);
const FORMATO_HORA = /^(?:[01][0-9]|2[0-4]):[0-5][0-9]$/;

const normalizar = (texto) => String(texto ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

const entrada = (id, tipo, titulo, respuesta, claves, dinamico = null) => Object.freeze({ id, tipo, titulo, respuesta, claves: Object.freeze(claves), dinamico });

export const PREGUNTAS_FRECUENTES_APROBADAS = Object.freeze([
  entrada('horario', 'pregunta', '¿Cuál es el horario de atención?', 'Consulte los horarios publicados en Contacto y ubicación. Los domingos el negocio está cerrado.', [/\b(horario|horarios)\b/, /\b(abren|abre|abierto|abiertos|cierran|cierra|atienden|atiende)\b/, /\b(domingo|domingos)\b/, /\ba que hora\b/], 'horario'),
  entrada('pagos', 'pregunta', '¿Qué formas de pago se aceptan?', 'Efectivo o banca móvil por transferencia. No se aceptan abonos.', [/\b(pago|pagos|pagar|pagan|pagarlo)\b/, /\b(efectivo|transferencia|transferencias|banca|movil|abono|abonos)\b/]),
  entrada('comprobante', 'pregunta', '¿La carga del comprobante confirma mi pago?', 'No. El comprobante de transferencia está sujeto a verificación administrativa; cargarlo no confirma el pago.', [/\b(comprobante|comprobantes)\b/, /\bverific\w*/, /\bconfirma\w*\b.*\bpago\b/]),
  entrada('domicilio', 'pregunta', '¿Dónde se hacen entregas a domicilio?', 'Solo dentro del cantón Junín. La entrega a domicilio tiene un costo fijo de USD 5.00; el Backend valida la cobertura.', [/\b(domicilio|domicilios|entrega|entregas|entregan|envio|envios|envian|delivery)\b/, /\b(cobertura|junin|canton)\b/]),
  entrada('retiro', 'pregunta', '¿Puedo retirar mi pedido en el local?', 'Sí, puede elegir retiro en el establecimiento al confirmar su pedido.', [/\b(retiro|retirar|retiran|retirarlo|recoger|recojo|recogerlo)\b/, /\ben el local\b/]),
  entrada('edad', 'pregunta', '¿Se verifica la mayoría de edad al recibir?', 'La venta es solo para mayores de 18 años. Se comprueba el documento y la identidad del receptor presencialmente y al entregar; sin verificación no se entrega.', [/\b(edad|mayor|mayores|mayoria|menor|menores|18)\b/, /\b(documento|cedula|identidad|receptor)\b/]),
  entrada('cancelar_seguir', 'pregunta', '¿Cómo cancelo o sigo un pedido?', 'Consulte el estado de sus pedidos en Seguimiento. Si la opción de cancelación está disponible para el pedido, solicítela allí; el Backend confirma si procede.', [/\b(cancelo|cancelar|cancelacion|cancelan|cancelarlo)\b/, /\b(seguir|sigo|seguimiento)\b/]),
  entrada('contacto', 'pregunta', '¿Cómo contacto al negocio?', 'Consulte el teléfono y la dirección en Contacto y ubicación, o envíe una solicitud de soporte en esta vista. WhatsApp solo se ofrece si hay un número configurado.', [/\b(telefono|telefonos|llamar|llamo)\b/, /\b(contacto|contactar|contactarlos|contactarme)\b/, /\b(direccion|ubicacion|ubicados|ubicado)\b/, /\bdonde (estan|queda|quedan|se ubican)\b/], 'contacto'),
  entrada('asistentes_ia', 'pregunta', '¿Qué hacen los asistentes de IA con mis consultas?', 'Los asistentes ayudan con catálogo, pedidos propios y soporte mediante el Backend. Hay texto y, cuando están disponibles y se concede permiso, voz grabada y voz en tiempo real; no se guardan grabaciones ni conversaciones. Sus respuestas no sustituyen estas políticas.', [/\b(asistente|asistentes|inteligencia artificial|ia)\b/, /\b(grabacion|grabaciones|privacidad|conversaciones|audio|voz)\b/])
]);

export const POLITICAS_APROBADAS = Object.freeze([
  entrada('politica_pedidos', 'politica', 'Pedidos', 'Retiro en el local o entrega a domicilio solo dentro del cantón Junín; domicilio con costo fijo de USD 5.00. La cobertura se valida en el Backend.', [/\bpoliticas?\b/, /\b(pedido|pedidos)\b/]),
  entrada('politica_pagos', 'politica', 'Pagos', 'Efectivo o banca móvil por transferencia, con comprobante sujeto a verificación administrativa. No se aceptan abonos; cargar el comprobante no confirma el pago.', [/\bpoliticas?\b/]),
  entrada('politica_edad', 'politica', 'Edad', 'Venta solo a mayores de 18 años. La identidad y la edad se verifican presencialmente y al entregar.', [/\bpoliticas?\b/]),
  entrada('politica_entrega', 'politica', 'Entrega', 'Se comprueba el documento y la identidad del receptor; si no se verifica, no se entrega.', [/\bpoliticas?\b/]),
  entrada('politica_horario', 'politica', 'Horario', 'Según el horario publicado en Contacto y ubicación.', [/\bpoliticas?\b/], 'horario')
]);

export const CONTENIDO_APROBADO = Object.freeze([...PREGUNTAS_FRECUENTES_APROBADAS, ...POLITICAS_APROBADAS]);

const puntuar = (entradas, texto) => entradas
  .map((candidata, orden) => ({ candidata, orden, puntos: candidata.claves.filter((clave) => clave.test(texto)).length }))
  .filter((resultado) => resultado.puntos > 0)
  .sort((a, b) => b.puntos - a.puntos || a.orden - b.orden);

export function coincidirContenidoAprobado(mensaje) {
  const texto = normalizar(mensaje);
  if (texto === '') return [];
  const preguntas = puntuar(PREGUNTAS_FRECUENTES_APROBADAS, texto).slice(0, MAXIMO_COINCIDENCIAS).map((resultado) => resultado.candidata);
  if (preguntas.length > 0) return preguntas;
  return puntuar(POLITICAS_APROBADAS, texto).slice(0, MAXIMO_COINCIDENCIAS_POLITICAS).map((resultado) => resultado.candidata);
}

const textoConfigurado = (valor) => (typeof valor === 'string' && valor.trim() !== '' ? valor.trim() : null);

const horaValida = (valor) => typeof valor === 'string' && FORMATO_HORA.test(valor);

function textoHorario(negocio) {
  const dias = negocio?.horarios?.dias;
  if (!Array.isArray(dias) || dias.length === 0) return null;
  const porDia = new Map();
  for (const dia of dias) {
    if (Number.isInteger(dia?.dia) && dia.dia >= 1 && dia.dia <= 6 && horaValida(dia.abre) && horaValida(dia.cierra) && !porDia.has(dia.dia)) porDia.set(dia.dia, `${dia.abre} a ${dia.cierra}`);
  }
  if (porDia.size === 0) return null;
  const zona = textoConfigurado(negocio?.horarios?.zona) ?? 'America/Guayaquil';
  const lista = [1, 2, 3, 4, 5, 6, 0].map((dia) => `${NOMBRES_DIA[dia]}: ${porDia.get(dia) ?? 'cerrado'}`);
  return `Horarios de atención (zona ${zona}): ${lista.join('; ')}.`;
}

function textoContacto(negocio) {
  const telefono = textoConfigurado(negocio?.telefono);
  const direccion = textoConfigurado(negocio?.direccion);
  if (telefono === null && direccion === null) return null;
  return `Teléfono: ${telefono ?? NO_CONFIGURADO}. Dirección del local: ${direccion ?? NO_CONFIGURADO}.`;
}

export function resolverRespuestaAprobada(coincidencia, negocio) {
  const dinamico = coincidencia.dinamico === 'horario' ? textoHorario(negocio) : coincidencia.dinamico === 'contacto' ? textoContacto(negocio) : null;
  const respuesta = dinamico ?? coincidencia.respuesta;
  return coincidencia.tipo === 'politica' ? `${coincidencia.titulo}: ${respuesta}` : respuesta;
}

export function negocioDesdeFila(fila) {
  if (fila === null || typeof fila !== 'object') return null;
  let horarios = fila.horarios_json;
  if (typeof horarios === 'string') {
    try {
      horarios = JSON.parse(horarios);
    } catch {
      horarios = null;
    }
  }
  return { telefono: fila.telefono ?? null, direccion: fila.direccion ?? null, horarios: horarios !== null && typeof horarios === 'object' ? horarios : null };
}

export function crearContextoSoporteAprobado({ leerNegocio } = {}) {
  return async function soporte({ mensaje }) {
    const coincidencias = coincidirContenidoAprobado(mensaje);
    if (coincidencias.length === 0) return null;
    let negocio = null;
    if (typeof leerNegocio === 'function' && coincidencias.some((coincidencia) => coincidencia.dinamico !== null)) {
      try {
        negocio = (await leerNegocio()) ?? null;
      } catch {
        negocio = null;
      }
    }
    return { contenido_aprobado: coincidencias.map((coincidencia) => ({ tema: coincidencia.titulo, respuesta: resolverRespuestaAprobada(coincidencia, negocio) })) };
  };
}

export function textoDeContenidoAprobado(contexto) {
  const lista = contexto?.contenido_aprobado;
  if (!Array.isArray(lista) || lista.length === 0) return null;
  const respuestas = lista.map((elemento) => elemento?.respuesta);
  if (!respuestas.every((respuesta) => typeof respuesta === 'string' && respuesta.trim() !== '')) return null;
  return respuestas.join(' ');
}
