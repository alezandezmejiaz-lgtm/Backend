// TSK-045 (M2b). Pruebas de JWT HS256 con claves aleatorias en memoria; emisor y audiencia son sintéticos.

// Aserciones en modo estricto incluidas en Node.
import assert from 'node:assert/strict';
// Genera claves e identificadores sintéticos que nunca se guardan.
import { randomBytes, randomUUID } from 'node:crypto';
// Probador incluido en Node.
import test from 'node:test';
// Constructor usado para fabricar tokens adversarios.
import { SignJWT } from 'jose/jwt/sign';
// Adaptador sometido a prueba.
import { crearCredencialJwt } from '../src/utils/credencialJwt.js';

// Instante de época fijo usado como "ahora".
const AHORA = 1_800_000_000;
// Emisor sintético.
const EMISOR = 'emisor-sintetico';
// Audiencia sintética.
const AUDIENCIA = 'audiencia-sintetica';
// Duraciones aprobadas para las pruebas: 60 minutos Usuario y 30 Administrador.
const DURACIONES = { Usuario: 3600, Administrador: 1800 };

// Construye un adaptador con clave nueva y reloj modificable.
function crear(cambios = {}) {
  // Clave aleatoria de 32 bytes, solo en memoria.
  const clave = randomBytes(32);
  // Hora modificable por la prueba.
  const reloj = { segundos: AHORA };
  // Configuración completa, con las sustituciones del escenario.
  const opciones = { clave, emisor: EMISOR, audiencia: AUDIENCIA, duracionesSegundos: DURACIONES, ahoraSegundos: () => reloj.segundos, ...cambios };
  // Entrega el adaptador y sus piezas.
  return { jwt: crearCredencialJwt(opciones), clave, reloj, opciones };
}

// Decodifica una parte Base64URL de un token como objeto.
const parte = (token, indice) => JSON.parse(Buffer.from(token.split('.')[indice], 'base64url').toString('utf8'));

// Firma con la clave indicada una carga y cabecera arbitrarias.
function firmar(clave, carga, cabecera = { alg: 'HS256', typ: 'JWT' }) {
  // Usa directamente jose para saltarse las reglas del emisor propio.
  return new SignJWT(carga).setProtectedHeader(cabecera).sign(clave);
}

// Devuelve una carga correcta sobre la que introducir un defecto.
function cargaValida(cambios = {}) {
  // Contiene exactamente los seis claims.
  return { sub: '101', iat: AHORA, exp: AHORA + 3600, jti: randomUUID(), iss: EMISOR, aud: AUDIENCIA, ...cambios };
}

// Verifica cabecera, claims y duración por rol.
test('M2b: emite HS256 con los seis claims y duración según el rol', async () => {
  // Prepara el adaptador.
  const { jwt } = crear();
  // Recorre ambos roles.
  for (const [rol, duracion] of Object.entries(DURACIONES)) {
    // Emite un token.
    const token = await jwt.emitir({ id_usuario: '101', rol });
    // La cabecera declara algoritmo y tipo.
    assert.deepEqual(parte(token, 0), { alg: 'HS256', typ: 'JWT' });
    // Obtiene la carga.
    const carga = parte(token, 1);
    // Contiene solo los seis claims y ningún rol; sub es un identificador seudónimo que puede identificar a una persona.
    assert.deepEqual(Object.keys(carga).sort(), ['aud', 'exp', 'iat', 'iss', 'jti', 'sub']);
    // Los valores corresponden a la configuración.
    assert.deepEqual([carga.sub, carga.iss, carga.aud, carga.iat, carga.exp - carga.iat], ['101', EMISOR, AUDIENCIA, AHORA, duracion]);
    // La verificación devuelve solo datos de autenticación.
    assert.deepEqual(await jwt.verificar(token), { id_usuario: '101', jti: carga.jti, iat: carga.iat, exp: carga.exp });
  }
});

// Verifica el identificador del token y el máximo del sujeto.
test('M2b: jti es distinto en cada emisión, no revoca, y sub conserva el máximo BIGINT', async () => {
  // Prepara el adaptador.
  const { jwt } = crear();
  // Emite dos tokens iguales en lo demás.
  const [uno, dos] = [await jwt.emitir({ id_usuario: '9223372036854775807', rol: 'Usuario' }), await jwt.emitir({ id_usuario: '9223372036854775807', rol: 'Usuario' })];
  // Los identificadores difieren.
  assert.notEqual(parte(uno, 1).jti, parte(dos, 1).jti);
  // El sujeto no pierde precisión.
  assert.equal((await jwt.verificar(uno)).id_usuario, '9223372036854775807');
  // Un token ya verificado sigue aceptándose: jti no implementa revocación.
  assert.notEqual(await jwt.verificar(uno), null);
});

// Verifica los bordes temporales sin tolerancia.
test('M2b: la tolerancia es cero en los bordes de emisión y expiración', async () => {
  // Prepara el adaptador.
  const { jwt, reloj } = crear();
  // Emite en el instante inicial.
  const token = await jwt.emitir({ id_usuario: '101', rol: 'Usuario' });
  // Un segundo antes de expirar se acepta.
  reloj.segundos = AHORA + 3599;
  // Comprueba la aceptación.
  assert.notEqual(await jwt.verificar(token), null);
  // En el instante de expiración se rechaza.
  reloj.segundos = AHORA + 3600;
  // Comprueba el rechazo.
  assert.equal(await jwt.verificar(token), null);
  // Un segundo antes de la emisión se rechaza.
  reloj.segundos = AHORA - 1;
  // Comprueba el rechazo de la emisión futura.
  assert.equal(await jwt.verificar(token), null);
});

// Verifica claims erróneos firmados con la clave correcta.
test('M2b: rechaza claims ausentes, adicionales o erróneos', async () => {
  // Prepara el adaptador.
  const { jwt, clave } = crear();
  // Confirma que la carga base es aceptada, para que cada defecto sea la causa del rechazo.
  assert.notEqual(await jwt.verificar(await firmar(clave, cargaValida())), null);
  // Recorre la ausencia de cada claim.
  for (const claim of ['sub', 'iat', 'exp', 'jti', 'iss', 'aud']) {
    // Parte de la carga correcta.
    const carga = cargaValida();
    // Elimina el claim.
    delete carga[claim];
    // Debe rechazarse.
    assert.equal(await jwt.verificar(await firmar(clave, carga)), null, claim);
  }
  // Reúne valores erróneos.
  const defectos = [
    // Emisor y audiencia distintos o con otra grafía.
    { iss: 'otro' }, { iss: 'Emisor-sintetico' }, { aud: 'otra' }, { aud: [AUDIENCIA] }, { aud: [AUDIENCIA, 'otra'] },
    // Sujeto no canónico, fuera de rango o numérico.
    { sub: '0' }, { sub: '0101' }, { sub: '9223372036854775808' }, { sub: 101 },
    // Identificador de token no válido.
    { jti: 'no-es-uuid' }, { jti: 5 },
    // Instantes no enteros, de otro tipo o incoherentes.
    { iat: AHORA - 0.5 }, { exp: AHORA + 10.5 }, { exp: `${AHORA + 10}` }, { iat: AHORA + 1 }, { exp: AHORA }, { iat: -1 },
    // Claim adicional.
    { rol: 'Administrador' }, { nbf: AHORA }
  ];
  // Evalúa cada defecto.
  for (const defecto of defectos) {
    // Debe rechazarse.
    assert.equal(await jwt.verificar(await firmar(clave, cargaValida(defecto))), null, JSON.stringify(defecto));
  }
});

// Verifica firma, algoritmo, tipo y formato.
test('M2b: rechaza otra clave, otro algoritmo, none, otro tipo y tokens alterados', async () => {
  // Usa una clave de 64 bytes para poder firmar también con HS512.
  const clave = randomBytes(64);
  // Prepara el adaptador con ella.
  const { jwt } = crear({ clave });
  // Emite un token correcto.
  const token = await jwt.emitir({ id_usuario: '101', rol: 'Usuario' });
  // Separa sus tres partes.
  const [cabecera, , firma] = token.split('.');
  // Carga modificada conservando la firma original.
  const alterada = Buffer.from(JSON.stringify({ ...parte(token, 1), sub: '102' })).toString('base64url');
  // Token sin firma que declara el algoritmo none.
  const sinFirma = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${token.split('.')[1]}.`;
  // Reúne los tokens inaceptables.
  const tokens = [
    // Firmado con otra clave.
    await firmar(randomBytes(64), cargaValida()),
    // Firmado con otro algoritmo y la misma clave.
    await firmar(clave, cargaValida(), { alg: 'HS512', typ: 'JWT' }),
    // Sin tipo, con otro tipo y con el tipo en minúsculas.
    await firmar(clave, cargaValida(), { alg: 'HS256' }), await firmar(clave, cargaValida(), { alg: 'HS256', typ: 'otro' }), await firmar(clave, cargaValida(), { alg: 'HS256', typ: 'jwt' }),
    // Sin firma, carga alterada y formas rotas.
    sinFirma, `${cabecera}.${alterada}.${firma}`, 'no-es-token', '', null, undefined
  ];
  // Evalúa cada uno.
  for (const candidato of tokens) {
    // Debe rechazarse sin lanzar.
    assert.equal(await jwt.verificar(candidato), null);
  }
});

// Verifica la configuración mínima y la copia de la clave.
test('M2b: exige clave de 256 bits y configuración completa, y no depende del arreglo recibido', async () => {
  // Recorre configuraciones inválidas.
  for (const cambios of [{ clave: randomBytes(31) }, { clave: 'x'.repeat(64) }, { clave: undefined }, { emisor: '' }, { audiencia: undefined }, { duracionesSegundos: { Usuario: 3600 } }, { duracionesSegundos: { Usuario: 0, Administrador: 1800 } }, { ahoraSegundos: undefined }]) {
    // La construcción falla.
    assert.throws(() => crear(cambios), TypeError);
  }
  // Sin argumentos también falla.
  assert.throws(() => crearCredencialJwt(), TypeError);
  // Construye un adaptador válido.
  const { jwt, clave } = crear();
  // Emite antes de modificar el arreglo original.
  const token = await jwt.emitir({ id_usuario: '101', rol: 'Usuario' });
  // Borra el contenido del arreglo del llamante.
  clave.fill(0);
  // El adaptador conserva su propia copia.
  assert.notEqual(await jwt.verificar(token), null);
});

// Verifica fallos al emitir y del reloj.
test('M2b: no emite con identidad o rol no válidos ni con reloj no válido', async () => {
  // Prepara el adaptador.
  const { jwt, reloj } = crear();
  // Recorre identidades inválidas, incluidas claves heredadas de los objetos.
  for (const identidad of [{ id_usuario: '0', rol: 'Usuario' }, { id_usuario: 101, rol: 'Usuario' }, { id_usuario: '101', rol: 'Cliente' }, { id_usuario: '101', rol: '__proto__' }, { id_usuario: '101', rol: 'toString' }, {}]) {
    // La emisión se rechaza.
    await assert.rejects(jwt.emitir(identidad), TypeError);
  }
  // Emite un token correcto antes de averiar el reloj.
  const token = await jwt.emitir({ id_usuario: '101', rol: 'Usuario' });
  // Recorre lecturas no válidas.
  for (const segundos of [Number.NaN, -1, 1.5, Infinity]) {
    // Introduce la lectura.
    reloj.segundos = segundos;
    // No se puede emitir.
    await assert.rejects(jwt.emitir({ id_usuario: '101', rol: 'Usuario' }), TypeError);
    // No se puede verificar.
    assert.equal(await jwt.verificar(token), null);
  }
});
