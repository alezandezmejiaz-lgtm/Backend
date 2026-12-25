import { diaEcuadorDe } from './iva.js';

const FORMATO_MES = /^([0-9]{4})-(0[1-9]|1[0-2])$/;
const ANIO_MINIMO = 2000;
const ANIO_MAXIMO = 2100;
const DESPLAZAMIENTO_ECUADOR_HORAS = 5;

const dos = (numero) => String(numero).padStart(2, '0');

export function leerMes(texto) {
  const partes = typeof texto === 'string' ? FORMATO_MES.exec(texto) : null;
  if (partes === null) return null;
  const anio = Number(partes[1]);
  const mes = Number(partes[2]);
  if (anio < ANIO_MINIMO || anio > ANIO_MAXIMO) return null;
  const ultimoDia = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  return {
    mes: texto,
    periodo_inicio: `${texto}-01`,
    periodo_fin: `${texto}-${dos(ultimoDia)}`,
    inicio: new Date(Date.UTC(anio, mes - 1, 1, DESPLAZAMIENTO_ECUADOR_HORAS)),
    fin: new Date(Date.UTC(anio, mes, 1, DESPLAZAMIENTO_ECUADOR_HORAS))
  };
}

export function mesActualEcuador(fecha) {
  return diaEcuadorDe(fecha).slice(0, 7);
}
