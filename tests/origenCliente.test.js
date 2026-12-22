// TSK-112 (RNF-080). Origen real del cliente detras de Cloudflare: resolvedor y lectura de configuracion, sin red ni MySQL.

// Comparaciones estrictas.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';
// Framework HTTP real para la prueba de composicion en el bucle local.
import express from 'express';
// Composicion real de la aplicacion, que crea el resolvedor desde el entorno.
import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
// Apertura del servidor en un puerto efimero que fetch no bloquee.
import { abrirServidorLocal } from './dobles/servidorLocal.js';
// TSK-114: clave de revocación ficticia que la composición exige en el entorno.
import { ENTORNO_REVOCACION } from './dobles/revocacionDobles.js';
// Unidad bajo prueba.
import { crearResolvedorOrigen, leerConfiguracionOrigen, origenDirecto } from '../src/utils/origenCliente.js';
// Controladores que reciben el resolvedor por dependencia.
import { crearAdministracionController } from '../src/controllers/administracionController.js';
// Controlador de Usuario con el mismo contrato.
import { crearUsuarioController } from '../src/controllers/usuarioController.js';

// Rangos ficticios de documentacion (RFC 5737 y RFC 3849); la aplicacion no incluye ningun rango de fabrica.
const RANGOS = Object.freeze(['192.0.2.0/24', '2001:db8::/32']);
// Construye una solicitud falsa con la direccion de la conexion directa y cabeceras opcionales.
const peticion = (remoteAddress, cabeceras = {}) => ({ socket: { remoteAddress }, headers: cabeceras });
// Crea un resolvedor activado con los rangos ficticios.
const activado = (rangos = RANGOS) => crearResolvedorOrigen({ confiarCloudflare: true, rangosCloudflare: rangos });

// Sin configuracion, el comportamiento es el anterior y la cabecera se ignora aunque exista.
test('origen: desactivado por defecto ignora la cabecera aunque exista', () => {
  // Resolvedor sin opciones.
  const porDefecto = crearResolvedorOrigen();
  // Resolvedor con rangos pero sin activar la confianza.
  const sinActivar = crearResolvedorOrigen({ rangosCloudflare: RANGOS });
  // Resolvedor con la confianza en falso de forma explicita.
  const enFalso = crearResolvedorOrigen({ confiarCloudflare: false, rangosCloudflare: RANGOS });
  // La cabecera de un cliente cualquiera nunca se usa.
  for (const resolver of [porDefecto, sinActivar, enFalso]) assert.equal(resolver(peticion('192.0.2.10', { 'cf-connecting-ip': '203.0.113.7' })), '192.0.2.10');
  // Un valor distinto de `true` booleano tampoco activa la confianza.
  assert.equal(crearResolvedorOrigen({ confiarCloudflare: 'true', rangosCloudflare: RANGOS })(peticion('192.0.2.10', { 'cf-connecting-ip': '203.0.113.7' })), '192.0.2.10');
  // Sin direccion de socket se conserva el valor por defecto anterior.
  assert.equal(porDefecto({ socket: {}, headers: {} }), 'desconocido');
  // La cabecera ni siquiera se consulta: un objeto de cabeceras que falla al leerse no rompe el resolvedor.
  assert.equal(porDefecto({ socket: { remoteAddress: '10.0.0.1' }, get headers() { throw new Error('no debe leerse'); } }), '10.0.0.1');
});

// Con la confianza activada y la conexion directa dentro del rango, se usa la cabecera valida.
test('origen: activado con base dentro de un rango IPv4 usa la cabecera valida', () => {
  // Resolvedor activado.
  const resolver = activado();
  // La IP real del cliente reemplaza a la del borde de Cloudflare.
  assert.equal(resolver(peticion('192.0.2.10', { 'cf-connecting-ip': '203.0.113.7' })), '203.0.113.7');
  // Se recortan espacios alrededor del valor.
  assert.equal(resolver(peticion('192.0.2.10', { 'cf-connecting-ip': '  203.0.113.7  ' })), '203.0.113.7');
});

// Una conexion que no viene de Cloudflare no puede suplantar la IP con la cabecera.
test('origen: base fuera de rango ignora la cabecera', () => {
  // Resolvedor activado.
  const resolver = activado();
  // Conexion directa ajena a Cloudflare.
  assert.equal(resolver(peticion('198.51.100.9', { 'cf-connecting-ip': '203.0.113.7' })), '198.51.100.9');
  // Base IPv6 fuera de rango.
  assert.equal(resolver(peticion('2001:db9::1', { 'cf-connecting-ip': '203.0.113.7' })), '2001:db9::1');
  // Sin direccion de socket no hay base confiable.
  assert.equal(resolver({ socket: {}, headers: { 'cf-connecting-ip': '203.0.113.7' } }), 'desconocido');
  // Una base que no es una IP valida tampoco es confiable.
  assert.equal(resolver(peticion('no-es-ip', { 'cf-connecting-ip': '203.0.113.7' })), 'no-es-ip');
});

// Cualquier cabecera dudosa se descarta y se conserva la direccion de la conexion.
test('origen: cabecera invalida, vacia, repetida o con comas se ignora', () => {
  // Resolvedor activado.
  const resolver = activado();
  // Valores no admisibles de la cabecera.
  const invalidos = ['', '   ', 'abc', '999.1.1.1', '203.0.113.7, 203.0.113.8', '203.0.113.7,', '203.0.113.7 203.0.113.8', '203.0.113.7/24', '[2001:db8::1]', 'fe80::1%eth0', '010.0.0.1', ['203.0.113.7', '203.0.113.8'], 42, null];
  // Cada caso devuelve la base.
  for (const valor of invalidos) assert.equal(resolver(peticion('192.0.2.10', { 'cf-connecting-ip': valor })), '192.0.2.10', `valor: ${JSON.stringify(valor)}`);
  // Cabecera ausente.
  assert.equal(resolver(peticion('192.0.2.10')), '192.0.2.10');
  // Solicitud sin objeto de cabeceras.
  assert.equal(resolver({ socket: { remoteAddress: '192.0.2.10' } }), '192.0.2.10');
});

// IPv6 en el rango y en la cabecera, con salida canonica.
test('origen: IPv6 en rango y cabecera IPv6', () => {
  // Resolvedor activado.
  const resolver = activado();
  // Base IPv6 dentro de 2001:db8::/32 y cabecera IPv6 comprimida.
  assert.equal(resolver(peticion('2001:db8::1', { 'cf-connecting-ip': '2001:db8:1234::5' })), '2001:db8:1234::5');
  // La misma IP escrita de otra forma produce el mismo texto canonico.
  assert.equal(resolver(peticion('2001:0db8:0000:0000:0000:0000:0000:0001', { 'cf-connecting-ip': '2001:0DB8:1234:0000:0000:0000:0000:0005' })), '2001:db8:1234::5');
  // Una sola secuencia de un cero no se comprime.
  assert.equal(resolver(peticion('2001:db8::1', { 'cf-connecting-ip': '2001:db8:0:1:1:1:1:1' })), '2001:db8:0:1:1:1:1:1');
  // Base IPv6 en rango con cabecera IPv4.
  assert.equal(resolver(peticion('2001:db8::1', { 'cf-connecting-ip': '203.0.113.7' })), '203.0.113.7');
  // Un rango IPv6 no cubre una base IPv4 y un rango IPv4 no cubre una base IPv6.
  assert.equal(resolver(peticion('203.0.113.9', { 'cf-connecting-ip': '2001:db8::5' })), '203.0.113.9');
  // Los limites del rango IPv6 se respetan: primera y ultima direccion dentro, la siguiente fuera.
  assert.equal(resolver(peticion('2001:db8::', { 'cf-connecting-ip': '203.0.113.7' })), '203.0.113.7');
  // Ultima direccion del /32.
  assert.equal(resolver(peticion('2001:db8:ffff:ffff:ffff:ffff:ffff:ffff', { 'cf-connecting-ip': '203.0.113.7' })), '203.0.113.7');
  // Primera direccion fuera del /32.
  assert.equal(resolver(peticion('2001:db9::', { 'cf-connecting-ip': '203.0.113.7' })), '2001:db9::');
  // La cabecera con zona de interfaz se rechaza.
  assert.equal(resolver(peticion('2001:db8::1', { 'cf-connecting-ip': 'fe80::1%eth0' })), '2001:db8::1');
});

// Las IPv4 que Node entrega mapeadas en IPv6 se tratan como IPv4.
test('origen: IPv4 mapeada ::ffff:a.b.c.d', () => {
  // Resolvedor activado.
  const resolver = activado();
  // La base mapeada se normaliza para comparar con el rango IPv4.
  assert.equal(resolver(peticion('::ffff:192.0.2.10', { 'cf-connecting-ip': '203.0.113.7' })), '203.0.113.7');
  // La forma hexadecimal equivalente tambien.
  assert.equal(resolver(peticion('::ffff:c000:20a', { 'cf-connecting-ip': '203.0.113.7' })), '203.0.113.7');
  // Una base mapeada fuera del rango se devuelve tal cual, como la entrega el socket.
  assert.equal(resolver(peticion('::ffff:198.51.100.9', { 'cf-connecting-ip': '203.0.113.7' })), '::ffff:198.51.100.9');
  // La cabecera mapeada se entrega como IPv4.
  assert.equal(resolver(peticion('192.0.2.10', { 'cf-connecting-ip': '::ffff:203.0.113.7' })), '203.0.113.7');
});

// Limites de los CIDR: primer y ultimo host, /32 exacto y /0 rechazado.
test('origen: limites de CIDR (primer y ultimo host, /32, /0 rechazado)', () => {
  // Rango /24 con cabecera valida de apoyo.
  const cabecera = { 'cf-connecting-ip': '203.0.113.7' };
  // Resolvedor del /24.
  const r24 = activado(['192.0.2.0/24']);
  // Primer host dentro.
  assert.equal(r24(peticion('192.0.2.0', cabecera)), '203.0.113.7');
  // Ultimo host dentro.
  assert.equal(r24(peticion('192.0.2.255', cabecera)), '203.0.113.7');
  // Anterior al primer host: fuera.
  assert.equal(r24(peticion('192.0.1.255', cabecera)), '192.0.1.255');
  // Posterior al ultimo host: fuera.
  assert.equal(r24(peticion('192.0.3.0', cabecera)), '192.0.3.0');
  // Un /32 cubre una sola direccion.
  const r32 = activado(['192.0.2.10/32']);
  // La direccion exacta confia.
  assert.equal(r32(peticion('192.0.2.10', cabecera)), '203.0.113.7');
  // La vecina no confia.
  assert.equal(r32(peticion('192.0.2.11', cabecera)), '192.0.2.11');
  // Un /128 cubre una sola direccion IPv6.
  const r128 = activado(['2001:db8::1/128']);
  // La direccion exacta confia.
  assert.equal(r128(peticion('2001:db8::1', cabecera)), '203.0.113.7');
  // La vecina no confia.
  assert.equal(r128(peticion('2001:db8::2', cabecera)), '2001:db8::2');
  // Decision documentada: /0 se rechaza porque confiaria en cualquier origen.
  assert.throws(() => activado(['0.0.0.0/0']), /Configuracion de origen invalida/);
  // Tambien en IPv6.
  assert.throws(() => activado(['::/0']), /Configuracion de origen invalida/);
  // Los bits de host se ignoran: el CIDR 192.0.2.77/24 equivale a 192.0.2.0/24.
  assert.equal(activado(['192.0.2.77/24'])(peticion('192.0.2.1', cabecera)), '203.0.113.7');
});

// Decision documentada: un CIDR IPv6 mapeado se convierte a su IPv4 equivalente (prefijo N-96) y se rechaza si N <= 96.
test('origen: CIDR IPv6 mapeado ::ffff:a.b.c.d/N se normaliza a IPv4 o se rechaza', () => {
  // Cabecera valida de apoyo.
  const cabecera = { 'cf-connecting-ip': '203.0.113.7' };
  // Forma decimal: ::ffff:192.0.2.0/120 equivale a 192.0.2.0/24.
  const decimal = activado(['::ffff:192.0.2.0/120']);
  // Forma hexadecimal equivalente: ::ffff:c000:200/120.
  const hexadecimal = activado(['::ffff:c000:200/120']);
  // Ambas formas deben comportarse igual con el socket normalizado a IPv4 y con el socket mapeado.
  for (const resolver of [decimal, hexadecimal]) {
    // Primer host del rango dentro.
    assert.equal(resolver(peticion('192.0.2.0', cabecera)), '203.0.113.7');
    // Ultimo host del rango dentro.
    assert.equal(resolver(peticion('192.0.2.255', cabecera)), '203.0.113.7');
    // El socket entregado como IPv4 mapeada tambien coincide.
    assert.equal(resolver(peticion('::ffff:192.0.2.10', cabecera)), '203.0.113.7');
    // Anterior al primer host: fuera.
    assert.equal(resolver(peticion('192.0.1.255', cabecera)), '192.0.1.255');
    // Posterior al ultimo host: fuera.
    assert.equal(resolver(peticion('192.0.3.0', cabecera)), '192.0.3.0');
  }
  // /128 mapeado equivale a un /32 IPv4: una sola direccion.
  const unica = activado(['::ffff:192.0.2.10/128']);
  // La direccion exacta confia.
  assert.equal(unica(peticion('192.0.2.10', cabecera)), '203.0.113.7');
  // La vecina no confia.
  assert.equal(unica(peticion('192.0.2.11', cabecera)), '192.0.2.11');
  // Primer prefijo admitido (/97 equivale a un /1 IPv4): 128.0.0.0/1 cubre de 128.0.0.0 a 255.255.255.255.
  const medio = activado(['::ffff:128.0.0.0/97']);
  // Dentro del rango.
  assert.equal(medio(peticion('192.0.2.10', cabecera)), '203.0.113.7');
  // Justo debajo del rango.
  assert.equal(medio(peticion('127.255.255.255', cabecera)), '127.255.255.255');
  // Prefijos de 96 o menos no delimitan IPv4 mapeadas (equivalen a /0 IPv4 o abarcan direcciones no mapeadas): se rechazan.
  for (const cidr of ['::ffff:0:0/96', '::ffff:192.0.2.0/96', '::ffff:192.0.2.0/64', '::ffff:192.0.2.0/1', '::ffff:192.0.2.0/0', '::ffff:192.0.2.0/129']) assert.throws(() => activado([cidr]), /Configuracion de origen invalida/, `cidr: ${cidr}`);
});

// Sin socket el origen es 'desconocido' (diferencia deliberada frente al codigo anterior, que fallaba con TypeError).
test('origen: origenDirecto sin socket ni direccion devuelve desconocido', () => {
  // Solicitud sin socket.
  assert.equal(origenDirecto({}), 'desconocido');
  // Solicitud con socket sin direccion.
  assert.equal(origenDirecto({ socket: {} }), 'desconocido');
  // Solicitud con direccion.
  assert.equal(origenDirecto({ socket: { remoteAddress: '10.0.0.1' } }), '10.0.0.1');
});

// Falla cerrada: nunca se confia en la cabecera sin rangos validos.
test('origen: CIDR invalido y activado sin rangos lanzan error fijo', () => {
  // CIDR mal formados.
  const invalidos = ['192.0.2.0', '192.0.2.0/33', '192.0.2.0/-1', '192.0.2.0/24/1', '192.0.2.0/', '/24', '192.0.2.0/ab', '192.0.2.0/ 24', '192.0.2.0/1e1', '300.0.2.0/24', '2001:db8::/129', 'zzzz::/32', 'texto', '', '   '];
  // Cada CIDR invalido provoca el error de configuracion.
  for (const cidr of invalidos) assert.throws(() => activado([cidr]), /^Error: Configuracion de origen invalida/, `cidr: ${cidr}`);
  // Un CIDR invalido junto a uno valido tambien invalida toda la configuracion.
  assert.throws(() => activado(['192.0.2.0/24', 'basura']), /Configuracion de origen invalida/);
  // Activado sin rangos (vacio, omitido o no es lista).
  assert.throws(() => activado([]), /Configuracion de origen invalida/);
  // Rangos omitidos.
  assert.throws(() => crearResolvedorOrigen({ confiarCloudflare: true }), /Configuracion de origen invalida/);
  // Rangos que no son una lista.
  assert.throws(() => crearResolvedorOrigen({ confiarCloudflare: true, rangosCloudflare: '192.0.2.0/24' }), /Configuracion de origen invalida/);
  // El mensaje es fijo y no repite el valor recibido.
  assert.throws(() => activado(['valor-secreto-xyz']), (error) => !error.message.includes('valor-secreto-xyz'));
});

// Lectura del entorno: solo el texto exacto "true" activa y no hay rangos de fabrica.
test('configuracion: leerConfiguracionOrigen solo activa con el texto exacto true', () => {
  // Valores que no activan la confianza, con rangos presentes para comprobar que se ignoran.
  for (const valor of ['TRUE', 'True', 'true ', ' true', '1', 'yes', 'false', '', undefined]) {
    // Entorno con el valor probado.
    const entorno = { CLOUDFLARE_RANGOS: '192.0.2.0/24', ...(valor === undefined ? {} : { CONFIAR_CLOUDFLARE: valor }) };
    // No activa y no entrega rangos.
    assert.deepEqual(leerConfiguracionOrigen(entorno), { confiarCloudflare: false, rangosCloudflare: [] }, `valor: ${JSON.stringify(valor)}`);
  }
  // Entorno vacio: desactivado y sin rangos de fabrica.
  assert.deepEqual(leerConfiguracionOrigen({}), { confiarCloudflare: false, rangosCloudflare: [] });
  // Un CIDR invalido se ignora mientras la confianza este desactivada.
  assert.deepEqual(leerConfiguracionOrigen({ CLOUDFLARE_RANGOS: 'basura' }), { confiarCloudflare: false, rangosCloudflare: [] });
  // Activado con rangos IPv4 e IPv6 separados por comas y espacios.
  assert.deepEqual(leerConfiguracionOrigen({ CONFIAR_CLOUDFLARE: 'true', CLOUDFLARE_RANGOS: ' 192.0.2.0/24 , 2001:db8::/32 ' }), { confiarCloudflare: true, rangosCloudflare: ['192.0.2.0/24', '2001:db8::/32'] });
  // El resultado se puede entregar directamente al resolvedor.
  assert.equal(crearResolvedorOrigen(leerConfiguracionOrigen({ CONFIAR_CLOUDFLARE: 'true', CLOUDFLARE_RANGOS: '192.0.2.0/24' }))(peticion('192.0.2.10', { 'cf-connecting-ip': '203.0.113.7' })), '203.0.113.7');
  // Si se omite el parametro se usa process.env; en esta prueba solo se comprueba que devuelve una configuracion con la forma esperada.
  assert.equal(typeof leerConfiguracionOrigen().confiarCloudflare, 'boolean');
});

// Falla cerrada al leer el entorno: activado sin rangos validos impide el arranque.
test('configuracion: activado sin rangos o con CIDR invalido lanza error', () => {
  // Rangos ausentes.
  assert.throws(() => leerConfiguracionOrigen({ CONFIAR_CLOUDFLARE: 'true' }), /Configuracion de origen invalida/);
  // Rangos vacios.
  assert.throws(() => leerConfiguracionOrigen({ CONFIAR_CLOUDFLARE: 'true', CLOUDFLARE_RANGOS: '' }), /Configuracion de origen invalida/);
  // Rangos solo con espacios.
  assert.throws(() => leerConfiguracionOrigen({ CONFIAR_CLOUDFLARE: 'true', CLOUDFLARE_RANGOS: '   ' }), /Configuracion de origen invalida/);
  // Un CIDR invalido en la lista.
  assert.throws(() => leerConfiguracionOrigen({ CONFIAR_CLOUDFLARE: 'true', CLOUDFLARE_RANGOS: '192.0.2.0/24,basura' }), /Configuracion de origen invalida/);
  // Una coma sobrante deja un elemento vacio, que es invalido.
  assert.throws(() => leerConfiguracionOrigen({ CONFIAR_CLOUDFLARE: 'true', CLOUDFLARE_RANGOS: '192.0.2.0/24,' }), /Configuracion de origen invalida/);
  // El mensaje no incluye el contenido configurado.
  assert.throws(() => leerConfiguracionOrigen({ CONFIAR_CLOUDFLARE: 'true', CLOUDFLARE_RANGOS: 'secreto-xyz' }), (error) => !error.message.includes('secreto-xyz'));
});

// Los controladores siguen funcionando sin resolvedor y usan el recibido cuando se entrega.
test('controladores: origen por defecto igual al anterior y resolvedor inyectable', async () => {
  // Origenes que reciben las sesiones falsas.
  const recibidos = [];
  // Sesion administrativa falsa que registra el origen.
  const sesionAdmin = { iniciar: async (cuerpo, origen) => { recibidos.push(origen); return { ok: true }; } };
  // Sesion de Usuario falsa con el mismo comportamiento.
  const sesionUsuario = { iniciar: async (cuerpo, origen) => { recibidos.push(origen); return { ok: true }; } };
  // Registro falso que registra el origen y responde como alta exitosa.
  const registro = { registrar: async (cuerpo, origen) => { recibidos.push(origen); return { resultado: 'registrado' }; } };
  // Respuesta falsa con encadenamiento minimo.
  const res = { json() { return this; }, status() { return this; }, end() { return this; } };
  // Solicitud con la conexion directa y una cabecera que sin resolvedor debe ignorarse.
  const req = peticion('192.0.2.10', { 'cf-connecting-ip': '203.0.113.7' });
  // Controladores sin resolvedor: comportamiento anterior.
  await crearAdministracionController({ sesion: sesionAdmin, administracion: {} }).iniciarSesion({ ...req, body: {} }, res);
  // Controlador de Usuario sin resolvedor: inicio de sesion.
  const porDefecto = crearUsuarioController({ registro, sesion: sesionUsuario });
  // Inicio de sesion y registro de Usuario sin resolvedor.
  await porDefecto.iniciarSesion({ ...req, body: {} }, res);
  // Registro de Usuario sin resolvedor.
  await porDefecto.registrar({ ...req, body: {} }, res);
  // Sin resolvedor todos los puntos usan la direccion de la conexion directa.
  assert.deepEqual(recibidos.splice(0), ['192.0.2.10', '192.0.2.10', '192.0.2.10']);
  // El origen por defecto exportado coincide con el comportamiento anterior.
  assert.equal(origenDirecto({ socket: {} }), 'desconocido');
  // Resolvedor activado e inyectado en ambos controladores.
  const resolverOrigen = activado();
  // Panel administrativo con el resolvedor.
  await crearAdministracionController({ sesion: sesionAdmin, administracion: {}, resolverOrigen }).iniciarSesion({ ...req, body: {} }, res);
  // Usuario con el resolvedor.
  const conResolvedor = crearUsuarioController({ registro, sesion: sesionUsuario, resolverOrigen });
  // Inicio de sesion de Usuario.
  await conResolvedor.iniciarSesion({ ...req, body: {} }, res);
  // Registro de Usuario.
  await conResolvedor.registrar({ ...req, body: {} }, res);
  // Con el resolvedor todos los puntos reciben la IP real del cliente.
  assert.deepEqual(recibidos, ['203.0.113.7', '203.0.113.7', '203.0.113.7']);
});

// Repositorios dobles en memoria: la composicion los exige, pero estas pruebas no llegan a usarlos (sin MySQL).
const repositoriosDobles = () => ({ registro: { crearUsuario: async () => ({ id_usuario: '1' }) }, cuentas: { buscarCuentaPorCorreo: async () => null }, identidades: { buscarIdentidadPorId: async () => null, buscarHashPorId: async () => null }, permisos: { codigosDeRol: async () => [] }, altas: { crearAuditoria: async () => {}, existeSesionCerrada: async () => false }, listados: {} });
// Compone la aplicacion real con el entorno inyectado y la abre en el bucle local (socket de origen 127.0.0.1).
const componerYAbrir = async (entorno, t) => {
  // Aplicacion compuesta sin MySQL y con el entorno recibido en lugar de process.env.
  const app = await componerServidorLocal({ express, repositorios: repositoriosDobles(), catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, entorno: { ...ENTORNO_REVOCACION, ...entorno } });
  // Servidor en un puerto efimero permitido, cerrado al terminar la prueba.
  const servidor = await abrirServidorLocal(app, t);
  // Devuelve una funcion que consulta una ruta inexistente (404 si se admite, 429 si el limite de volumen la rechaza) con la cabecera opcional.
  return async (ipCliente) => (await fetch(`http://127.0.0.1:${servidor.address().port}/ruta-inexistente`, { headers: ipCliente === undefined ? {} : { 'cf-connecting-ip': ipCliente } })).status;
};
// Maximo de solicitudes por origen y ventana que fija la composicion (maximoVolumenPorOrigen).
const LIMITE_VOLUMEN = 300;

// Demuestra por HTTP que el limitador global de volumen cuenta por el origen resuelto y no por el socket.
test('composicion: el limitador global de volumen usa el origen resuelto', async (t) => {
  // Entorno con confianza activada; 127.0.0.1/32 representa al borde de Cloudflare porque el socket local de la prueba es el bucle local, y el rango ficticio RFC 5737 completa la lista.
  const confiable = await componerYAbrir({ CONFIAR_CLOUDFLARE: 'true', CLOUDFLARE_RANGOS: '192.0.2.0/24,127.0.0.1/32' }, t);
  // Entorno con confianza activada pero sin el socket local en los rangos: el socket no es confiable.
  const noConfiable = await componerYAbrir({ CONFIAR_CLOUDFLARE: 'true', CLOUDFLARE_RANGOS: '192.0.2.0/24' }, t);
  // Entorno sin configuracion: comportamiento anterior.
  const sinConfiar = await componerYAbrir({}, t);

  // Socket confiable con IPs de cliente distintas: cada una tiene su propio contador y ninguna se limita.
  for (let i = 1; i <= LIMITE_VOLUMEN + 5; i += 1) assert.equal(await confiable(`100.64.${i >> 8}.${i & 255}`), 404, `cliente distinto ${i}`);
  // Socket confiable con la misma IP de cliente: se admiten exactamente LIMITE_VOLUMEN solicitudes.
  for (let i = 1; i <= LIMITE_VOLUMEN; i += 1) assert.equal(await confiable('203.0.113.7'), 404, `misma IP ${i}`);
  // La siguiente solicitud de esa IP real se rechaza por volumen.
  assert.equal(await confiable('203.0.113.7'), 429);
  // Otra IP real distinta sigue admitida: el rechazo es por cliente y no por el borde.
  assert.equal(await confiable('203.0.113.8'), 404);

  // Socket no confiable: la cabecera se ignora, todo cuenta contra la direccion del socket aunque cambie la IP declarada.
  for (let i = 1; i <= LIMITE_VOLUMEN; i += 1) assert.equal(await noConfiable(`100.64.${i >> 8}.${i & 255}`), 404, `no confiable ${i}`);
  // La siguiente solicitud se rechaza aunque declare una IP nueva.
  assert.equal(await noConfiable('203.0.113.99'), 429);

  // Sin configuracion ocurre lo mismo: la cabecera nunca se usa.
  for (let i = 1; i <= LIMITE_VOLUMEN; i += 1) assert.equal(await sinConfiar(`100.64.${i >> 8}.${i & 255}`), 404, `sin configurar ${i}`);
  // La siguiente solicitud se rechaza aunque declare una IP nueva.
  assert.equal(await sinConfiar('203.0.113.99'), 429);
});

// Falla cerrada en el arranque: una configuracion invalida impide componer la aplicacion.
test('composicion: configuracion de origen invalida hace fallar la composicion', async () => {
  // Parametros comunes de la composicion, sin abrir ningun puerto.
  const base = { express, repositorios: repositoriosDobles(), catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' } };
  // Activado sin rangos.
  await assert.rejects(componerServidorLocal({ ...base, entorno: { ...ENTORNO_REVOCACION, CONFIAR_CLOUDFLARE: 'true' } }), /Configuracion de origen invalida/);
  // Activado con un CIDR invalido.
  await assert.rejects(componerServidorLocal({ ...base, entorno: { ...ENTORNO_REVOCACION, CONFIAR_CLOUDFLARE: 'true', CLOUDFLARE_RANGOS: '192.0.2.0/24,basura' } }), /Configuracion de origen invalida/);
  // Activado con /0, rechazado por decision documentada.
  await assert.rejects(componerServidorLocal({ ...base, entorno: { ...ENTORNO_REVOCACION, CONFIAR_CLOUDFLARE: 'true', CLOUDFLARE_RANGOS: '0.0.0.0/0' } }), /Configuracion de origen invalida/);
  // Desactivado, un valor invalido de rangos no impide componer.
  assert.equal(typeof (await componerServidorLocal({ ...base, entorno: { ...ENTORNO_REVOCACION, CLOUDFLARE_RANGOS: 'basura' } })), 'function');
});
