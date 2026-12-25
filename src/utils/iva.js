import { centimosATexto, textoACentimos } from './centimos.js';

const DESPLAZAMIENTO_ECUADOR_MS = 5 * 3600000;
const CIEN_TARIFA = 10000n;
const MAXIMO_TARIFA = 10000n;

export function diaEcuadorDe(fecha) {
  if (!(fecha instanceof Date) || Number.isNaN(fecha.getTime())) throw new TypeError('Fecha no válida.');
  return new Date(fecha.getTime() - DESPLAZAMIENTO_ECUADOR_MS).toISOString().slice(0, 10);
}

export function tarifaACentesimas(tarifa) {
  const valor = textoACentimos(tarifa);
  return valor === null || valor > MAXIMO_TARIFA ? null : valor;
}

export function calcularIvaIncluido(subtotalLinea, tarifa) {
  const base = textoACentimos(subtotalLinea);
  const centesimas = tarifaACentesimas(tarifa);
  if (base === null || centesimas === null) throw new TypeError('Importe o tarifa no válidos.');
  const numerador = base * centesimas;
  const denominador = CIEN_TARIFA + centesimas;
  const monto = (2n * numerador + denominador) / (2n * denominador);
  return { iva_tarifa: centimosATexto(centesimas), iva_monto: centimosATexto(monto) };
}

export function ivaDeLinea(subtotalLinea, tarifaVigente) {
  if (tarifaVigente === null || tarifaVigente === undefined) return {};
  return calcularIvaIncluido(subtotalLinea, tarifaVigente.tarifa);
}
