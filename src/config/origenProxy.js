import { leerConfiguracionOrigen } from '../utils/origenCliente.js';

export const VARIABLE_RANGOS_PROXY = 'LICORERIA_PROXY_RANGOS';

export const VARIABLES_ORIGEN_PROXY = Object.freeze([VARIABLE_RANGOS_PROXY]);

const MENSAJE_RANGOS_PROXY_INVALIDOS = 'Configuracion de origen invalida: LICORERIA_PROXY_RANGOS exige CIDR IPv4 o IPv6 validos separados por comas';

export function leerConfiguracionProxy(entorno = process.env) {
  const valor = entorno?.[VARIABLE_RANGOS_PROXY];
  const texto = typeof valor === 'string' ? valor.trim() : '';
  if (texto === '') return leerConfiguracionOrigen(entorno);
  try {
    return leerConfiguracionOrigen({ CONFIAR_CLOUDFLARE: 'true', CLOUDFLARE_RANGOS: texto });
  } catch {
    throw new Error(MENSAJE_RANGOS_PROXY_INVALIDOS);
  }
}
