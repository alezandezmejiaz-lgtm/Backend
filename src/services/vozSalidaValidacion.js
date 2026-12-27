import { AJENO_AL_NEGOCIO, MAXIMO_RESPUESTA, normalizarTexto } from './asistentesService.js';

export const UMBRAL_RETENCION_CARACTERES = 120;

const CONTROL = /\p{Cc}/u;
const URL_EXPLICITA = /\bhttps?\b|\bwww\b/i;
const DOMINIO = /\b[a-z0-9-]+\.(?:com|net|org|edu|gob|info|biz|ec|io|me|app|dev)\b/i;
const CORREO = /[^\s@]+@[^\s@]+\.[^\s@]+|\barroba\b/i;
const FECHA_ISO = /\b\d{4}-\d{2}-\d{2}\b/g;
const TELEFONO = /\+?\d(?:[\s().-]?\d){6,}/g;
const CODIGO_PEDIDO = /\bped-[a-z0-9]{2,}(?:-[a-z0-9]+)*\b/gi;

const cantidadDeCaracteres = (texto) => [...texto].length;

const sinSaltos = (texto) => texto.replace(/[\n\t]/g, '');

function tieneTelefono(texto) {
  const limpio = texto.replace(CODIGO_PEDIDO, ' ').replace(FECHA_ISO, ' ');
  return (limpio.match(TELEFONO) ?? []).some((candidato) => candidato.replace(/\D/g, '').length >= 7);
}

function pedidosNoAutorizados(texto, autorizados) {
  const permitidos = new Set([...autorizados].map((codigo) => String(codigo).toLowerCase()));
  return (texto.match(CODIGO_PEDIDO) ?? []).some((codigo) => !permitidos.has(codigo.toLowerCase()));
}

export function evaluarSalidaVoz({ texto, pedidosAutorizados = [] } = {}) {
  if (typeof texto !== 'string') return { conforme: false, motivo: 'mal_formada' };
  if (!texto.isWellFormed() || CONTROL.test(sinSaltos(texto))) return { conforme: false, motivo: 'caracteres_invalidos' };
  if (cantidadDeCaracteres(texto) > MAXIMO_RESPUESTA) return { conforme: false, motivo: 'excede_maximo' };
  if (URL_EXPLICITA.test(texto) || DOMINIO.test(texto)) return { conforme: false, motivo: 'url' };
  if (CORREO.test(texto)) return { conforme: false, motivo: 'correo' };
  if (tieneTelefono(texto)) return { conforme: false, motivo: 'telefono' };
  if (AJENO_AL_NEGOCIO.test(normalizarTexto(texto))) return { conforme: false, motivo: 'fuera_de_dominio' };
  if (pedidosNoAutorizados(texto, pedidosAutorizados)) return { conforme: false, motivo: 'pedido_no_autorizado' };
  return { conforme: true, motivo: null };
}
