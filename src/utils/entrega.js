import { MAXIMO_CENTIMOS, textoACentimos } from './centimos.js';

export const COSTO_ENTREGA_DOMICILIO = '5.00';
export const COSTO_ENTREGA_RETIRO = '0.00';

export function leerCostoDomicilio(costo = COSTO_ENTREGA_DOMICILIO) {
  const centimos = textoACentimos(costo);
  if (centimos === null || centimos <= 0n || centimos > MAXIMO_CENTIMOS) throw new TypeError('Costo de entrega a domicilio no válido.');
  return centimos;
}

export function costoEntregaCentimos(modalidad, costoDomicilioCentimos) {
  return modalidad === 'domicilio' ? costoDomicilioCentimos : 0n;
}
