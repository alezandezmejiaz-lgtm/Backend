import { estimarCostoOpenAI } from '../services/openaiAdaptadoresService.js';

export function opcionesPresupuestoIa(adaptadores) {
  return adaptadores === undefined || adaptadores === null ? {} : { estimarCosto: estimarCostoOpenAI };
}
