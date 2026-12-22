// TSK-112 (RNF-080). Resuelve el origen (IP) del cliente para los limitadores, con o sin Cloudflare delante del origen.
// Regla de seguridad: la cabecera cf-connecting-ip solo se lee si se activo la confianza Y la conexion directa viene de un rango configurado.

// Validacion de direcciones IP del modulo estandar de Node, sin dependencias nuevas.
import { isIP } from 'node:net';

// Mensaje fijo de falla cerrada: no incluye valores de configuracion ni datos sensibles.
const MENSAJE_CONFIGURACION_INVALIDA = 'Configuracion de origen invalida: CONFIAR_CLOUDFLARE=true exige CLOUDFLARE_RANGOS con CIDR IPv4 o IPv6 validos';
// Valor que se usa cuando el socket no entrega direccion (igual que el comportamiento anterior).
const ORIGEN_DESCONOCIDO = 'desconocido';
// Nombre de la cabecera con la IP real que agrega Cloudflare.
const CABECERA_CLOUDFLARE = 'cf-connecting-ip';
// Prefijo de 96 bits (::ffff:0:0/96) que identifica una IPv4 mapeada dentro de una IPv6, comparado tras desplazar 32 bits.
const PREFIJO_IPV4_MAPEADA = 0xffffn;
// Mascara de 32 bits para extraer la parte IPv4 de una direccion mapeada.
const MASCARA_32_BITS = 0xffffffffn;

// Comportamiento original: la direccion de la conexion directa o 'desconocido'; nunca lee cabeceras.
// Diferencia deliberada: sin socket (o sin direccion) devuelve 'desconocido' en lugar de fallar con un TypeError como el codigo anterior (req.socket.remoteAddress); esta cubierta por las pruebas.
export const origenDirecto = (req) => req.socket?.remoteAddress ?? ORIGEN_DESCONOCIDO;

// Convierte un texto IPv4 en { familia: 4, valor: BigInt } o devuelve null si no es una IPv4 valida.
function parsearIpv4(texto) {
  // Rechaza lo que Node no considera IPv4 valida (octetos fuera de rango, ceros a la izquierda, texto extra).
  if (isIP(texto) !== 4) return null;
  // Acumula los cuatro octetos en un entero de 32 bits.
  const valor = texto.split('.').reduce((acumulado, octeto) => (acumulado << 8n) | BigInt(octeto), 0n);
  // Entrega la direccion en su forma numerica.
  return { familia: 4, valor };
}

// Convierte un texto IPv6 en { familia: 6, valor: BigInt } o devuelve null si no es una IPv6 valida.
function parsearIpv6(texto) {
  // Rechaza lo que no es IPv6 y los identificadores de zona (%eth0), que no son parte de la direccion.
  if (isIP(texto) !== 6 || texto.includes('%')) return null;
  // Texto que se descompone en grupos; una IPv4 incrustada al final se convierte en dos grupos hexadecimales.
  let cuerpo = texto;
  // Detecta la forma con IPv4 incrustada, por ejemplo ::ffff:192.0.2.1.
  if (cuerpo.includes('.')) {
    // Posicion del ultimo separador, que precede a la IPv4.
    const corte = cuerpo.lastIndexOf(':');
    // La IPv4 incrustada ya fue validada por isIP, por lo que se convierte con seguridad.
    const { valor: v4 } = parsearIpv4(cuerpo.slice(corte + 1));
    // Sustituye la IPv4 por sus dos grupos de 16 bits en hexadecimal.
    cuerpo = `${cuerpo.slice(0, corte + 1)}${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
  }
  // Separa en la parte anterior y posterior a "::" (como maximo una aparicion en una IPv6 valida).
  const [cabeza, cola] = cuerpo.split('::');
  // Grupos antes de "::" (vacio si el texto empieza por "::").
  const gruposCabeza = cabeza === '' ? [] : cabeza.split(':');
  // Grupos despues de "::" (vacio si no existe "::" o si termina en "::").
  const gruposCola = cola === undefined || cola === '' ? [] : cola.split(':');
  // Cantidad de grupos de ceros que representa "::" (0 si no hay compresion).
  const faltantes = 8 - gruposCabeza.length - gruposCola.length;
  // Una direccion sin "::" debe traer exactamente 8 grupos; con "::" debe omitir al menos uno.
  if (cola === undefined ? faltantes !== 0 : faltantes < 1) return null;
  // Completa los 8 grupos con ceros donde estaba "::".
  const grupos = [...gruposCabeza, ...Array(cola === undefined ? 0 : faltantes).fill('0'), ...gruposCola];
  // Acumula los 8 grupos de 16 bits en un entero de 128 bits.
  const valor = grupos.reduce((acumulado, grupo) => (acumulado << 16n) | BigInt(`0x${grupo}`), 0n);
  // Entrega la direccion en su forma numerica.
  return { familia: 6, valor };
}

// Convierte un texto IP en su forma numerica; una IPv4 mapeada en IPv6 se reduce a IPv4. Devuelve null si no es una IP valida.
function parsearIp(texto) {
  // Solo se aceptan textos; cualquier otro tipo (arreglos, undefined) no es una IP.
  if (typeof texto !== 'string') return null;
  // Intenta primero como IPv4 y luego como IPv6.
  const ip = parsearIpv4(texto) ?? parsearIpv6(texto);
  // Texto que no es una IP valida.
  if (ip === null) return null;
  // Normaliza ::ffff:a.b.c.d (y su forma hexadecimal) a la IPv4 equivalente.
  if (ip.familia === 6 && ip.valor >> 32n === PREFIJO_IPV4_MAPEADA) return { familia: 4, valor: ip.valor & MASCARA_32_BITS };
  // IP ya normalizada.
  return ip;
}

// Da formato canonico al texto de una IP numerica para que una misma IP produzca siempre la misma clave de limitador.
function formatearIp({ familia, valor }) {
  // IPv4: cuatro octetos separados por puntos.
  if (familia === 4) return [24n, 16n, 8n, 0n].map((desplazamiento) => String((valor >> desplazamiento) & 0xffn)).join('.');
  // IPv6: ocho grupos de 16 bits en hexadecimal minuscula, de izquierda a derecha.
  const grupos = Array.from({ length: 8 }, (_, i) => ((valor >> BigInt(16 * (7 - i))) & 0xffffn).toString(16));
  // Inicio y largo de la mejor secuencia de grupos en cero (la primera si hay empate).
  let mejorInicio = -1;
  // Largo de la mejor secuencia encontrada.
  let mejorLargo = 0;
  // Recorre los grupos buscando secuencias de ceros.
  for (let i = 0; i < 8; i += 1) {
    // Solo interesa el comienzo de una secuencia de ceros.
    if (grupos[i] !== '0') continue;
    // Mide cuantos ceros consecutivos hay desde esta posicion.
    let largo = 0;
    // Avanza mientras haya ceros.
    while (i + largo < 8 && grupos[i + largo] === '0') largo += 1;
    // Conserva la secuencia mas larga.
    if (largo > mejorLargo) { mejorInicio = i; mejorLargo = largo; }
    // Salta la secuencia ya medida.
    i += largo - 1;
  }
  // Sin secuencia comprimible (menos de dos ceros seguidos) se devuelven los ocho grupos.
  if (mejorLargo < 2) return grupos.join(':');
  // Comprime la mejor secuencia con "::" segun RFC 5952.
  return `${grupos.slice(0, mejorInicio).join(':')}::${grupos.slice(mejorInicio + mejorLargo).join(':')}`;
}

// Convierte un CIDR en { familia, inicio, fin } o devuelve null si es invalido.
// Decision documentada: el prefijo /0 se rechaza porque confiaria en cualquier origen; los bits de host se ponen en cero (se usa la red).
// Decision documentada (CIDR IPv6 mapeado ::ffff:a.b.c.d/N): la base del socket se normaliza a IPv4, por lo que un CIDR mapeado nunca coincidiria si se conservara como IPv6.
// Por eso se convierte a su IPv4 equivalente con prefijo N-96; si N es menor o igual que 96 se rechaza, porque abarcaria direcciones no mapeadas o equivaldria a un /0 IPv4.
function parsearCidr(texto) {
  // Solo se aceptan textos.
  if (typeof texto !== 'string') return null;
  // Separa direccion y prefijo; debe haber exactamente una barra.
  const partes = texto.split('/');
  // Formato distinto de "direccion/prefijo".
  if (partes.length !== 2) return null;
  // Direccion de la red tal como se declaro; las IPv4 mapeadas en IPv6 se convierten mas abajo.
  let base = parsearIpv4(partes[0]) ?? parsearIpv6(partes[0]);
  // Direccion invalida.
  if (base === null) return null;
  // El prefijo debe ser solo digitos decimales (sin signo, espacios ni exponentes).
  if (!/^[0-9]{1,3}$/.test(partes[1])) return null;
  // Prefijo numerico; puede ajustarse mas abajo si el CIDR es una IPv4 mapeada.
  let prefijo = Number(partes[1]);
  // Un CIDR IPv6 cuya direccion es una IPv4 mapeada se convierte a IPv4 para poder coincidir con el origen normalizado.
  if (base.familia === 6 && base.valor >> 32n === PREFIJO_IPV4_MAPEADA) {
    // Un prefijo de 96 o menos no delimita un rango de IPv4 mapeadas (equivale a /0 IPv4 o abarca direcciones no mapeadas): se rechaza.
    if (prefijo <= 96) return null;
    // La direccion pasa a ser la IPv4 contenida en los 32 bits bajos.
    base = { familia: 4, valor: base.valor & MASCARA_32_BITS };
    // El prefijo IPv4 descuenta los 96 bits fijos del prefijo de IPv4 mapeada.
    prefijo -= 96;
  }
  // Bits totales de la familia de direcciones.
  const bits = base.familia === 4 ? 32 : 128;
  // Rechaza /0 y prefijos mayores al ancho de la direccion.
  if (prefijo < 1 || prefijo > bits) return null;
  // Cantidad de bits de host que quedan libres en el rango.
  const bitsHost = BigInt(bits - prefijo);
  // Primera direccion del rango: bits de host en cero.
  const inicio = (base.valor >> bitsHost) << bitsHost;
  // Ultima direccion del rango: bits de host en uno.
  const fin = inicio | ((1n << bitsHost) - 1n);
  // Rango numerico listo para comparar.
  return { familia: base.familia, inicio, fin };
}

// Convierte la lista de CIDR en rangos numericos o lanza el error fijo si la lista esta vacia o algun CIDR es invalido.
function compilarRangos(rangosCloudflare) {
  // Sin lista valida no hay forma segura de confiar en la cabecera.
  if (!Array.isArray(rangosCloudflare) || rangosCloudflare.length === 0) throw new Error(MENSAJE_CONFIGURACION_INVALIDA);
  // Cada CIDR se valida; un solo invalido invalida toda la configuracion.
  return rangosCloudflare.map((cidr) => {
    // Convierte el CIDR a rango numerico.
    const rango = parsearCidr(typeof cidr === 'string' ? cidr.trim() : cidr);
    // Falla cerrada con mensaje fijo, sin incluir el valor recibido.
    if (rango === null) throw new Error(MENSAJE_CONFIGURACION_INVALIDA);
    // Rango valido.
    return rango;
  });
}

// Indica si una IP numerica pertenece a alguno de los rangos compilados.
const perteneceARangos = (ip, rangos) => rangos.some((rango) => rango.familia === ip.familia && ip.valor >= rango.inicio && ip.valor <= rango.fin);

// Crea la funcion (req) => string que entrega el origen del cliente; por defecto no confia en ninguna cabecera.
export function crearResolvedorOrigen({ confiarCloudflare = false, rangosCloudflare = [] } = {}) {
  // Sin confianza activada (solo `true` la activa) se conserva exactamente el comportamiento anterior y no se leen cabeceras.
  if (confiarCloudflare !== true) return origenDirecto;
  // Con confianza activada los rangos deben ser validos; si no, lanza y el arranque falla de forma explicita.
  const rangos = compilarRangos(rangosCloudflare);
  // Resolvedor que solo acepta la cabecera cuando la conexion directa viene de Cloudflare.
  return (req) => {
    // Direccion de la conexion directa (en un origen detras de Cloudflare es la del borde de Cloudflare).
    const base = origenDirecto(req);
    // Version numerica y normalizada de la base (quita ::ffff: de IPv4 mapeadas).
    const ipBase = parsearIp(base);
    // Base que no es una IP valida o no pertenece a Cloudflare: la cabecera se ignora.
    if (ipBase === null || !perteneceARangos(ipBase, rangos)) return base;
    // Valor crudo de la cabecera; Node une las cabeceras repetidas con comas, lo que se rechaza abajo.
    const crudo = req.headers?.[CABECERA_CLOUDFLARE];
    // Solo un unico valor de texto sin comas es admisible (cabecera ausente, repetida o lista se ignoran).
    if (typeof crudo !== 'string' || crudo.includes(',')) return base;
    // Quita espacios alrededor del valor.
    const ipCliente = parsearIp(crudo.trim());
    // Cabecera vacia o con una IP invalida: se conserva la base.
    if (ipCliente === null) return base;
    // IP real del cliente en formato canonico.
    return formatearIp(ipCliente);
  };
}

// Lee CONFIAR_CLOUDFLARE y CLOUDFLARE_RANGOS del entorno; ningun rango se incluye de fabrica.
export function leerConfiguracionOrigen(entorno = process.env) {
  // Solo el texto exacto 'true' activa la confianza ('TRUE', 'true ' y '1' no la activan).
  const confiarCloudflare = entorno?.CONFIAR_CLOUDFLARE === 'true';
  // Desactivado: no hay rangos y no se valida nada.
  if (!confiarCloudflare) return { confiarCloudflare: false, rangosCloudflare: [] };
  // Texto de rangos; ausente se trata como vacio.
  const texto = typeof entorno.CLOUDFLARE_RANGOS === 'string' ? entorno.CLOUDFLARE_RANGOS.trim() : '';
  // Lista separada por comas con recorte de espacios; un elemento vacio (coma sobrante) produce un CIDR invalido.
  const rangosCloudflare = texto === '' ? [] : texto.split(',').map((cidr) => cidr.trim());
  // Valida de inmediato para que el arranque falle de forma explicita ante rangos ausentes o invalidos.
  compilarRangos(rangosCloudflare);
  // Configuracion lista para crearResolvedorOrigen.
  return { confiarCloudflare: true, rangosCloudflare };
}
