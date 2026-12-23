const FORMATO_FECHA = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const ANIO_MINIMO = 2000;
const ANIO_MAXIMO = 2100;
const DESPLAZAMIENTO_ECUADOR_HORAS = 5;
const MS_HORA = 3600000;
const MS_DIA = 24 * MS_HORA;

export function esFechaCalendario(texto) {
  const partes = typeof texto === 'string' ? FORMATO_FECHA.exec(texto) : null;
  if (partes === null) return false;
  const [anio, mes, dia] = partes.slice(1).map(Number);
  if (anio < ANIO_MINIMO || anio > ANIO_MAXIMO) return false;
  const fecha = new Date(Date.UTC(anio, mes - 1, dia));
  return fecha.getUTCFullYear() === anio && fecha.getUTCMonth() === mes - 1 && fecha.getUTCDate() === dia;
}

export function inicioDiaEcuador(texto) {
  if (!esFechaCalendario(texto)) throw new TypeError('Fecha no válida.');
  return new Date(Date.parse(`${texto}T00:00:00.000Z`) + DESPLAZAMIENTO_ECUADOR_HORAS * MS_HORA);
}

export function inicioDiaSiguienteEcuador(texto) {
  return new Date(inicioDiaEcuador(texto).getTime() + MS_DIA);
}
