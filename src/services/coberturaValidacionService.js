import { ErrorAdministracion } from './administracionService.js';
import { leerPunto } from '../utils/coordenadas.js';

export const ATRIBUCION_OSM = 'OpenStreetMap contributors';

export function crearCoberturaValidacionService({ cobertura } = {}) {
  if (typeof cobertura?.evaluar !== 'function') throw new TypeError('Dependencias de validación de cobertura incompletas.');

  function validar(entrada) {
    let claves;
    try {
      claves = entrada === null || typeof entrada !== 'object' || Array.isArray(entrada) ? null : Reflect.ownKeys(entrada);
    } catch {
      claves = null;
    }
    if (claves === null || claves.length !== 2 || !claves.includes('latitud') || !claves.includes('longitud')) throw new ErrorAdministracion(400, 'entrada_invalida');
    const punto = leerPunto(entrada.latitud, entrada.longitud);
    if (punto === null) throw new ErrorAdministracion(400, 'entrada_invalida');
    const { resultado } = cobertura.evaluar(punto);
    if (resultado === 'no_configurada') throw new ErrorAdministracion(409, 'cobertura_no_configurada');
    if (resultado !== 'dentro' && resultado !== 'fuera') throw new ErrorAdministracion(503, 'no_disponible');
    return { dentro: resultado === 'dentro', atribucion: ATRIBUCION_OSM };
  }

  return Object.freeze({ validar });
}
