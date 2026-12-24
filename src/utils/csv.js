const BOM = '﻿';
const FIN_DE_LINEA = '\r\n';
const INICIOS_DE_FORMULA = ['=', '+', '-', '@', '\t', '\r'];
const REQUIERE_COMILLAS = /[",\r\n]/;

export function escaparFormula(texto) {
  return texto !== '' && INICIOS_DE_FORMULA.includes(texto[0]) ? `'${texto}` : texto;
}

export function celdaCsv(valor, tipo = 'texto') {
  if (valor === null || valor === undefined) return '';
  const base = typeof valor === 'string' && tipo === 'texto' ? escaparFormula(valor) : String(valor);
  return REQUIERE_COMILLAS.test(base) ? `"${base.replaceAll('"', '""')}"` : base;
}

export function generarCsv(columnas, filas) {
  const encabezado = columnas.map((columna) => columna.clave).join(',');
  const cuerpo = filas.map((fila) => columnas.map((columna) => celdaCsv(fila[columna.clave], columna.tipo)).join(','));
  return `${BOM}${[encabezado, ...cuerpo].join(FIN_DE_LINEA)}${FIN_DE_LINEA}`;
}

export function nombreArchivoSeguro(...partes) {
  return `${partes.map((parte) => String(parte).toLowerCase().replace(/[^a-z0-9-]/g, '-')).join('-')}.csv`;
}
