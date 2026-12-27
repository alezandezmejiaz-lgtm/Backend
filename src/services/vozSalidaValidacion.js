import { AJENO_AL_NEGOCIO, MAXIMO_RESPUESTA, normalizarTexto } from './asistentesService.js';

export const UMBRAL_RETENCION_CARACTERES = 120;

const CONTROL = /\p{Cc}/u;
const URL_EXPLICITA = /\bhttps?\b|\bwww\b/i;
const DOMINIO = /\b[a-z0-9-]+\.(?:com|net|org|edu|gob|info|biz|ec|io|me|app|dev)\b/i;
const CORREO = /[^\s@]+@[^\s@]+\.[^\s@]+|\barroba\b/i;
const FECHA_ISO = /\b\d{4}-\d{2}-\d{2}\b/g;
const TELEFONO = /\+?\d(?:[\s().-]?\d){6,}/g;
const CODIGO_PEDIDO = /\bped-[a-z0-9]{2,}(?:-[a-z0-9]+)*\b/gi;

const cantidadDeCaracteres = (texto) => [...texto].length;

const sinSaltos = (texto) => texto.replace(/[\n\t]/g, '');

function tieneTelefono(texto) {
  const limpio = texto.replace(CODIGO_PEDIDO, ' ').replace(FECHA_ISO, ' ');
  return (limpio.match(TELEFONO) ?? []).some((candidato) => candidato.replace(/\D/g, '').length >= 7);
}

function pedidosNoAutorizados(texto, autorizados) {
  const permitidos = new Set([...autorizados].map((codigo) => String(codigo).toLowerCase()));
  return (texto.match(CODIGO_PEDIDO) ?? []).some((codigo) => !permitidos.has(codigo.toLowerCase()));
}

export const UMBRAL_FUNDAMENTACION = 0.7;

const LONGITUD_MINIMA_PALABRA = 4;

const PALABRAS_FUNCIONALES = new Set([
  'hola', 'gracias', 'claro', 'puede', 'puedes', 'pueden', 'podemos', 'puedo', 'favor', 'ayuda', 'ayudar', 'ayudarle', 'contacto', 'atencion', 'humana', 'humano',
  'buenas', 'buenos', 'tardes', 'noches', 'dias', 'saludos', 'bienvenido', 'bienvenida', 'disculpe', 'disculpa', 'lamento', 'lamentablemente', 'perdon', 'gusto',
  'amable', 'consulta', 'consultas', 'consulte', 'consultar', 'informacion', 'derivar', 'derivare', 'derivara', 'derivaremos', 'derivado', 'equipo', 'agente', 'personal',
  'soporte', 'asistente', 'licoreria', 'currinchero', 'para', 'pero', 'como', 'esta', 'estan', 'este', 'esto', 'estos', 'estas', 'estar', 'estamos', 'estoy', 'desde',
  'hasta', 'entre', 'sobre', 'tiene', 'tienen', 'tengo', 'tenemos', 'tambien', 'ademas', 'cuando', 'donde', 'porque', 'cual', 'cuales', 'quiero', 'hacer', 'somos',
  'desea', 'desean', 'algo', 'solo', 'aqui', 'alli', 'ahora', 'luego', 'todo', 'todos', 'toda', 'todas', 'cada', 'otro', 'otra', 'otros', 'otras', 'nuestro', 'nuestra',
  'nuestros', 'nuestras', 'usted', 'ustedes', 'sido', 'sera', 'seran', 'debe', 'deben', 'segun', 'siempre', 'nunca', 'sino', 'aunque', 'mientras', 'algun', 'alguna',
  'dentro', 'fuera', 'haber', 'hemos', 'ofrece', 'ofrecemos', 'necesita', 'necesitas', 'respuesta', 'duda', 'dudas', 'pregunta', 'preguntas', 'indicar', 'indica',
  'ellos', 'ellas', 'esas', 'esos', 'esta', 'unos', 'unas', 'cuyo', 'cuya', 'donde', 'tipo', 'tipos', 'parte', 'momento', 'manera', 'forma', 'formas',
  'ayudo', 'ayudamos', 'hora', 'horas', 'cuesta', 'cuestan', 'costo', 'costos', 'precio', 'precios', 'dolar', 'dolares', 'centavo', 'centavos'
]);

const NUMEROS_EN_LETRAS = Object.freeze({
  cero: '0', dos: '2', tres: '3', cuatro: '4', cinco: '5', seis: '6', siete: '7', ocho: '8', nueve: '9', diez: '10', once: '11', doce: '12', trece: '13', catorce: '14',
  quince: '15', dieciseis: '16', diecisiete: '17', dieciocho: '18', diecinueve: '19', veinte: '20', veintiuno: '21', veintidos: '22', veintitres: '23', veinticuatro: '24',
  veinticinco: '25', veintiseis: '26', veintisiete: '27', veintiocho: '28', veintinueve: '29', treinta: '30', cuarenta: '40', cincuenta: '50', sesenta: '60', setenta: '70',
  ochenta: '80', noventa: '90', cien: '100', ciento: '100', mil: '1000'
});

const MARCA_DEL_NEGOCIO = /\blicoreria junin currinchero\b/g;
const NUMERO = /\d+(?:[.,:]\d+)*/g;

const VOCABULARIO_PAGO = Object.freeze(['tarjeta', 'credito', 'debito', 'paypal', 'cheque', 'criptomoneda', 'cripto', 'bitcoin', 'payphone', 'datafast', 'visa', 'mastercard', 'deuna', 'pasarela', 'contraentrega', 'contra entrega', 'deposito', 'efectivo', 'transferencia', 'banca', 'movil', 'abono', 'cuota', 'fiado', 'contado', 'giro', 'billetera']);
const VOCABULARIO_HORARIO = Object.freeze(['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo', 'madrugada', 'medianoche', 'mediodia', 'feriado', 'festivo', 'fin de semana', 'fines de semana', 'semana', 'diario', 'diariamente', 'quincena']);
const VOCABULARIO_COSTO = Object.freeze(['gratis', 'gratuito', 'gratuita', 'gratuitamente', 'descuento', 'promocion', 'oferta', 'cupon', 'recargo', 'tarifa', 'iva', 'impuesto', 'comision', 'propina']);
const VOCABULARIO_ZONA = Object.freeze(['junin', 'manabi', 'ecuador', 'manta', 'portoviejo', 'guayaquil', 'quito', 'chone', 'montecristi', 'calceta', 'bahia', 'jipijapa', 'sucre', 'rocafuerte', 'tosagua', 'quevedo', 'santo domingo', 'esmeraldas', 'cuenca', 'loja', 'ambato', 'machala', 'babahoyo', 'daule', 'samborondon', 'pedernales', 'flavio alfaro', 'el carmen', 'pajan', 'pichincha', 'olmedo', 'santa ana', 'veinticuatro de mayo', 'bolivar', 'puerto lopez', 'paute', 'latacunga', 'ibarra', 'riobamba', 'tulcan', 'azogues', 'milagro', 'duran', 'salinas', 'la libertad', 'santa elena']);
const ZONA_NOMBRADA = /\b(?:canton|parroquia|ciudad|provincia|sector|barrio|recinto|comunidad|zona)\s+(?:(?:de|del|la|el|los|las)\s+)*([a-z]{3,})\b/g;
const NOMBRES_GENERICOS_DE_ZONA = new Set(['horaria', 'horario', 'cobertura', 'entrega', 'entregas', 'atencion', 'aprobada', 'aprobado', 'correspondiente', 'indicada', 'indicado', 'publicada', 'publicado', 'configurada', 'configurado', 'local', 'cubierta', 'que', 'donde', 'segun', 'como']);

const sinAcentos = (texto) => String(texto ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const soloLetras = (texto) => texto.replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();

const entero = (valor) => valor.replace(/^0+(?=\d)/, '');

function formasDeNumero(crudo, conComponentes) {
  if (crudo.includes(':')) return conComponentes ? [crudo, ...crudo.split(':').map(entero)] : [crudo];
  const partes = crudo.split(/[.,]/);
  if (partes.length === 1) return [entero(partes[0])];
  if (partes.length === 2) {
    const decimal = partes[1].replace(/0+$/, '');
    const forma = decimal === '' ? entero(partes[0]) : `${entero(partes[0])}.${decimal}`;
    return partes[1].length === 3 ? [forma, entero(partes.join(''))] : [forma];
  }
  return [entero(partes.join(''))];
}

function numerosDe(base, conComponentes = false) {
  const cifras = (base.match(NUMERO) ?? []).map((crudo) => formasDeNumero(crudo, conComponentes));
  const letras = (soloLetras(base).match(/[a-z]+/g) ?? []).filter((palabra) => Object.hasOwn(NUMEROS_EN_LETRAS, palabra)).map((palabra) => [NUMEROS_EN_LETRAS[palabra]]);
  return [...cifras, ...letras];
}

const formasDePalabra = (palabra) => [palabra, palabra.replace(/s$/, ''), palabra.replace(/es$/, '')];

const palabrasSignificativas = (base) => (soloLetras(base).match(/[a-z]+/g) ?? []).filter((palabra) => palabra.length >= LONGITUD_MINIMA_PALABRA && !PALABRAS_FUNCIONALES.has(palabra) && !Object.hasOwn(NUMEROS_EN_LETRAS, palabra));

const contiene = (letras, termino) => new RegExp(`\\b${termino}(?:s|es)?\\b`).test(letras);

const afirmaNoAprobado = (vocabulario, letrasRespuesta, letrasContenido) => vocabulario.some((termino) => contiene(letrasRespuesta, termino) && !contiene(letrasContenido, termino));

function zonaNoAprobada(letrasRespuesta, conjuntoContenido) {
  for (const coincidencia of letrasRespuesta.matchAll(ZONA_NOMBRADA)) {
    const nombre = coincidencia[1];
    if (NOMBRES_GENERICOS_DE_ZONA.has(nombre) || PALABRAS_FUNCIONALES.has(nombre)) continue;
    if (!formasDePalabra(nombre).some((forma) => conjuntoContenido.has(forma))) return true;
  }
  return false;
}

export function evaluarFundamentacion({ texto, contenidoAprobado } = {}) {
  if (typeof texto !== 'string') return { conforme: false, motivo: 'mal_formada' };
  if (typeof contenidoAprobado !== 'string' || contenidoAprobado.trim() === '') return { conforme: false, motivo: 'contenido_vacio' };
  const baseRespuesta = sinAcentos(texto).replace(MARCA_DEL_NEGOCIO, ' ');
  const baseContenido = sinAcentos(contenidoAprobado);
  const letrasRespuesta = soloLetras(baseRespuesta);
  const letrasContenido = soloLetras(baseContenido);
  const numerosContenido = new Set(numerosDe(baseContenido, true).flat());
  if (numerosDe(baseRespuesta).some((formas) => !formas.some((forma) => numerosContenido.has(forma)))) return { conforme: false, motivo: 'numero_no_aprobado' };
  const conjuntoContenido = new Set((letrasContenido.match(/[a-z]+/g) ?? []).flatMap(formasDePalabra));
  if (afirmaNoAprobado(VOCABULARIO_PAGO, letrasRespuesta, letrasContenido)) return { conforme: false, motivo: 'pago_no_aprobado' };
  if (afirmaNoAprobado(VOCABULARIO_HORARIO, letrasRespuesta, letrasContenido)) return { conforme: false, motivo: 'horario_no_aprobado' };
  if (afirmaNoAprobado(VOCABULARIO_COSTO, letrasRespuesta, letrasContenido)) return { conforme: false, motivo: 'costo_no_aprobado' };
  if (afirmaNoAprobado(VOCABULARIO_ZONA, letrasRespuesta, letrasContenido) || zonaNoAprobada(letrasRespuesta, conjuntoContenido)) return { conforme: false, motivo: 'zona_no_aprobada' };
  const palabras = palabrasSignificativas(baseRespuesta);
  if (palabras.length === 0) return { conforme: true, motivo: null };
  const aprobadas = palabras.filter((palabra) => formasDePalabra(palabra).some((forma) => conjuntoContenido.has(forma))).length;
  if (aprobadas / palabras.length < UMBRAL_FUNDAMENTACION) return { conforme: false, motivo: 'palabras_fuera_del_contenido' };
  return { conforme: true, motivo: null };
}

export function evaluarSalidaVoz({ texto, pedidosAutorizados = [] } = {}) {
  if (typeof texto !== 'string') return { conforme: false, motivo: 'mal_formada' };
  if (!texto.isWellFormed() || CONTROL.test(sinSaltos(texto))) return { conforme: false, motivo: 'caracteres_invalidos' };
  if (cantidadDeCaracteres(texto) > MAXIMO_RESPUESTA) return { conforme: false, motivo: 'excede_maximo' };
  if (URL_EXPLICITA.test(texto) || DOMINIO.test(texto)) return { conforme: false, motivo: 'url' };
  if (CORREO.test(texto)) return { conforme: false, motivo: 'correo' };
  if (tieneTelefono(texto)) return { conforme: false, motivo: 'telefono' };
  if (AJENO_AL_NEGOCIO.test(normalizarTexto(texto))) return { conforme: false, motivo: 'fuera_de_dominio' };
  if (pedidosNoAutorizados(texto, pedidosAutorizados)) return { conforme: false, motivo: 'pedido_no_autorizado' };
  return { conforme: true, motivo: null };
}
