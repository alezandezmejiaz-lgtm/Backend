// TSK-087 (4.2.2, incremento 2). Interpretación estricta de configuracion_negocio (M13) con CIERRE POR DEFECTO.
// Si falta la fila o cualquier valor es inválido, devuelve null y el registro se rechaza: nunca se asume que el negocio está abierto.
// HORARIO OFICIAL (decisión del propietario del 2026-12-25, que sustituye a las anteriores; documentación complementaria docs/modulos/M13/13.2.2-horario-oficial.md; el DERCAS 3 y 7.6.5 no se modifica):
// lunes a SÁBADO de 00:00 a 24:00 (00:00 del día siguiente) en America/Guayaquil; el domingo está cerrado y no es un día válido en la configuración.
// La configuración solo puede ESTRECHAR esa ventana, nunca ampliarla ni salir de 00:00–24:00: se rechaza (cierre por defecto) cualquier valor inválido
// y, como defensa adicional, estaAbierto intersecta siempre con la ventana oficial aunque reciba un mapa construido por otro medio.
// FORMATO PROVISIONAL (DP-12 sigue pendiente de aprobación; el propietario aporta los valores reales y no se inventan):
//   horarios_json     = { "zona": "America/Guayaquil", "dias": [ { "dia": 1, "abre": "08:00", "cierra": "20:00" }, ... ] }  (dia: 1 lunes a 6 sábado; el domingo, 0, no se admite y siempre está cerrado)
//   modalidades_json  = { "retiro": true, "domicilio": false }
//   metodos_pago_json = { "efectivo": true, "banca_movil": false }
// Un día ausente de la lista está cerrado; el intervalo es semiabierto [abre, cierra). No lee la base ni registra nada.

import { esIdentificadorValido } from './identificador.js';

// Única zona horaria aprobada para el negocio (DERCAS 7.6.5).
const ZONA_NEGOCIO = 'America/Guayaquil';
// Forma de una hora del día: HH:MM con 24:00 permitido solo como cierre.
const FORMATO_HORA = /^([01][0-9]|2[0-4]):([0-5][0-9])$/;
// Segundos que tiene un día completo.
const SEGUNDOS_DIA = 86400;
// Máximo valor absoluto de segundos que Date puede representar (8.64e15 milisegundos); más allá, new Date produce una fecha inválida y formatToParts lanza.
const LIMITE_SEGUNDOS_DATE = 8.64e12;
// Apertura oficial en segundos desde la medianoche: las 00:00.
const APERTURA_OFICIAL = 0;
// Cierre oficial en segundos desde la medianoche: las 24:00, es decir, las 00:00 del día siguiente.
const CIERRE_OFICIAL = SEGUNDOS_DIA;
// Correspondencia entre el día de la semana abreviado en inglés y el número usado en la configuración (0 = domingo, 1 = lunes … 6 = sábado).
const DIAS = Object.freeze({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 });
// Formateador de la zona del negocio, creado una sola vez porque su construcción es costosa.
const FORMATEADOR = new Intl.DateTimeFormat('en-US', { timeZone: ZONA_NEGOCIO, weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

// Devuelve el valor como objeto: las columnas JSON pueden llegar ya interpretadas o como texto.
function leerJson(valor) {
  // Un texto se interpreta como JSON; cualquier fallo equivale a un valor inválido.
  if (typeof valor === 'string') {
    // Protege el análisis del texto.
    try {
      // Interpreta el JSON.
      return JSON.parse(valor);
    } catch { // No conserva el error.
      // Un JSON ilegible se trata como ausente.
      return null;
    }
  }
  // Un valor ya interpretado se entrega tal cual.
  return valor;
}

// Indica si un valor es un objeto literal y no una lista, null u otra instancia.
function esObjeto(valor) {
  // Descarta null, primitivos y listas.
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

// Convierte "HH:MM" en segundos desde la medianoche; null si no es válida.
function aSegundos(texto, admite24) {
  // Solo se aceptan textos con la forma exacta.
  const coincidencia = typeof texto === 'string' ? FORMATO_HORA.exec(texto) : null;
  // Una forma inválida no se interpreta.
  if (coincidencia === null) return null;
  // Calcula las horas.
  const horas = Number(coincidencia[1]);
  // Calcula los minutos.
  const minutos = Number(coincidencia[2]);
  // 24 solo es válido como 24:00 y solo para el cierre.
  if (horas === 24 && (minutos !== 0 || !admite24)) return null;
  // Convierte a segundos.
  return horas * 3600 + minutos * 60;
}

// Interpreta horarios_json; devuelve un mapa día → [abre, cierra) en segundos o null si no es válido o amplía el horario oficial.
export function interpretarHorario(valor) {
  // Lee el JSON.
  const objeto = leerJson(valor);
  // Debe ser un objeto con exactamente las claves zona y dias.
  if (!esObjeto(objeto) || Object.keys(objeto).length !== 2 || objeto.zona !== ZONA_NEGOCIO || !Array.isArray(objeto.dias)) return null;
  // Debe haber entre 1 y 6 días (lunes a sábado), sin más elementos que los días comerciales.
  if (objeto.dias.length < 1 || objeto.dias.length > 6) return null;
  // Acumula los intervalos por día.
  const intervalos = new Map();
  // Revisa cada día.
  for (const dia of objeto.dias) {
    // Cada día es un objeto con exactamente tres claves.
    if (!esObjeto(dia) || Object.keys(dia).length !== 3) return null;
    // El número de día es un entero de 1 a 6 (1 lunes, 6 sábado), sin repetirse; cualquier otro valor (0 domingo, -1, 7, decimal, texto) invalida toda la configuración.
    if (!Number.isInteger(dia.dia) || dia.dia < 1 || dia.dia > 6 || intervalos.has(dia.dia)) return null;
    // Convierte la apertura.
    const abre = aSegundos(dia.abre, false);
    // Convierte el cierre.
    const cierra = aSegundos(dia.cierra, true);
    // Ambas horas deben ser válidas y la apertura anterior al cierre.
    if (abre === null || cierra === null || abre >= cierra) return null;
    // La configuración no puede abrir antes de las 00:00 ni cerrar después de las 24:00: salir de la ventana oficial invalida todo.
    if (abre < APERTURA_OFICIAL || cierra > CIERRE_OFICIAL) return null;
    // Guarda el intervalo del día.
    intervalos.set(dia.dia, [abre, cierra]);
  }
  // Entrega el mapa de intervalos.
  return intervalos;
}

// Interpreta un objeto con exactamente las claves booleanas indicadas; null si no es válido.
export function interpretarBanderas(valor, claves) {
  // Lee el JSON.
  const objeto = leerJson(valor);
  // Debe ser un objeto con exactamente esas claves.
  if (!esObjeto(objeto) || Object.keys(objeto).length !== claves.length || !claves.every((clave) => typeof objeto[clave] === 'boolean')) return null;
  // Entrega una copia.
  return Object.fromEntries(claves.map((clave) => [clave, objeto[clave]]));
}

export const MAXIMO_DESTACADOS = 8;

export function destacadosValidos(valor) {
  return Array.isArray(valor) && valor.length <= MAXIMO_DESTACADOS && valor.every((id) => esIdentificadorValido(id)) && new Set(valor).size === valor.length;
}

export function interpretarModalidades(valor) {
  const objeto = leerJson(valor);
  if (!esObjeto(objeto) || typeof objeto.retiro !== 'boolean') return null;
  const claves = Object.keys(objeto);
  if (claves.some((clave) => clave !== 'retiro' && clave !== 'domicilio' && clave !== 'destacados')) return null;
  if (Object.hasOwn(objeto, 'domicilio') && typeof objeto.domicilio !== 'boolean') return null;
  if (Object.hasOwn(objeto, 'destacados') && !destacadosValidos(objeto.destacados)) return null;
  return { retiro: objeto.retiro, domicilio: Object.hasOwn(objeto, 'domicilio') ? objeto.domicilio : null };
}

// Interpreta la fila completa de configuracion_negocio; devuelve null ante cualquier ausencia o invalidez (cierre por defecto).
export function interpretarConfiguracionNegocio(fila) {
  // Sin fila no hay configuración.
  if (fila === null || fila === undefined) return null;
  // Interpreta el horario.
  const horario = interpretarHorario(fila.horarios_json);
  // Interpreta las modalidades.
  const modalidades = interpretarModalidades(fila.modalidades_json);
  // Interpreta los métodos de pago.
  const metodos = interpretarBanderas(fila.metodos_pago_json, ['efectivo', 'banca_movil']);
  // Si cualquiera es inválida, toda la configuración lo es.
  if (horario === null || modalidades === null || metodos === null) return null;
  // Entrega la configuración interpretada.
  return { horario, modalidades, metodos };
}

// Indica si el negocio está abierto en un instante (segundos UTC) según el horario interpretado, la zona America/Guayaquil y la ventana oficial.
export function estaAbierto(horario, instanteSegundos) {
  // Un instante que no sea entero o un horario ausente se trata como cerrado.
  if (!(horario instanceof Map) || !Number.isSafeInteger(instanteSegundos)) return false;
  // Un instante fuera del rango representable por Date (±8.64e15 ms) se trata como cerrado: nunca lanza RangeError.
  if (Math.abs(instanteSegundos) > LIMITE_SEGUNDOS_DATE) return false;
  // Obtiene las partes de la fecha en la zona del negocio.
  const partes = Object.fromEntries(FORMATEADOR.formatToParts(new Date(instanteSegundos * 1000)).map((parte) => [parte.type, parte.value]));
  // Convierte el día de la semana a número.
  const dia = DIAS[partes.weekday];
  // Un día de la semana no reconocido se trata como cerrado (el domingo, 0, está siempre cerrado, aunque llegue en un mapa construido por otro medio).
  if (dia === undefined || dia === 0) return false;
  // Calcula los segundos transcurridos del día local.
  const segundosDelDia = Number(partes.hour) * 3600 + Number(partes.minute) * 60 + Number(partes.second);
  // Busca el intervalo configurado del día.
  const intervalo = horario.get(dia);
  // Un día sin intervalo está cerrado.
  if (intervalo === undefined) return false;
  // Intersecta con la ventana oficial: nunca abre antes de las 00:00.
  const abre = Math.max(intervalo[0], APERTURA_OFICIAL);
  // Intersecta con la ventana oficial: nunca cierra después de las 24:00.
  const cierra = Math.min(intervalo[1], CIERRE_OFICIAL);
  // Abre incluido y cierra excluido.
  return segundosDelDia >= abre && segundosDelDia < cierra;
}
