import { ErrorAdministracion } from './administracionService.js';

const CONTROL = /\p{Cc}/u;
const FORMATO_CUENTA = /^[0-9]{6,30}$/;

const noEncontrado = () => new ErrorAdministracion(404, 'no_encontrado');
const noDisponible = () => new ErrorAdministracion(503, 'no_disponible');

function texto(valor, maximo) {
  return typeof valor === 'string' && valor.isWellFormed() && !CONTROL.test(valor) && valor.trim() !== '' && Array.from(valor).length <= maximo ? valor.trim() : null;
}

function interpretar(crudo) {
  let objeto = crudo;
  if (typeof objeto === 'string') {
    try {
      objeto = JSON.parse(objeto);
    } catch {
      return null;
    }
  }
  if (objeto === null || typeof objeto !== 'object' || Array.isArray(objeto)) return null;
  const banco = texto(objeto.banco, 100);
  const titular = texto(objeto.titular ?? objeto.beneficiario, 150);
  const tipo = objeto.tipo_cuenta === undefined || objeto.tipo_cuenta === null ? null : texto(objeto.tipo_cuenta, 50);
  const numero = typeof objeto.numero_cuenta === 'string' ? objeto.numero_cuenta.trim() : null;
  if (banco === null || titular === null || (objeto.tipo_cuenta !== undefined && objeto.tipo_cuenta !== null && tipo === null) || numero === null || !FORMATO_CUENTA.test(numero)) return null;
  return { banco, titular, tipo_cuenta: tipo, numero_cuenta: numero };
}

export function crearDatosBancariosService({ repositorio } = {}) {
  if (typeof repositorio?.leerDatosBancarios !== 'function') throw new TypeError('Dependencias de datos bancarios incompletas.');

  async function leer() {
    let fila;
    try {
      fila = await repositorio.leerDatosBancarios();
    } catch {
      throw noDisponible();
    }
    if (fila === null || typeof fila !== 'object') throw noEncontrado();
    if (fila.datos === null || fila.datos === undefined) throw noEncontrado();
    const datos = interpretar(fila.datos);
    if (datos === null) throw noDisponible();
    return datos;
  }

  return Object.freeze({ leer });
}
