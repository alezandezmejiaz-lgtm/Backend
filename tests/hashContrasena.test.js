// TSK-045 (M2b). Pruebas del adaptador Argon2id con contraseñas sintéticas; no miden tiempos ni usan cuentas.

// Aserciones en modo estricto incluidas en Node.
import assert from 'node:assert/strict';
// Lectura de archivos para revisar las importaciones de los módulos nuevos.
import { readFile } from 'node:fs/promises';
// Probador incluido en Node.
import test from 'node:test';
// Objeto de la librería, observado para comprobar cuándo se invoca.
import argon2 from 'argon2';
// Operaciones del adaptador sometidas a prueba.
import { crearHashReferencia, generarHash, PARAMETROS_ARGON2ID, verificarContrasena } from '../src/utils/hashContrasena.js';

// Texto ficticio usado como contraseña en las pruebas.
const SINTETICA = 'frase-sintetica-de-prueba';

// Verifica parámetros aprobados, formato y sal.
test('M2b: genera Argon2id con 19456 KiB, 2 iteraciones, paralelismo 1 y sal distinta cada vez', async () => {
  // Comprueba la constante aprobada.
  assert.deepEqual(PARAMETROS_ARGON2ID, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1, hashLength: 32 });
  // Genera dos hashes de la misma contraseña.
  const [uno, dos] = [await generarHash(SINTETICA), await generarHash(SINTETICA)];
  // El formato declara variante, versión y costes.
  assert.match(uno, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  // La sal codificada ocupa 22 caracteres (16 bytes).
  assert.equal(uno.split('$')[4].length, 22);
  // Cada llamada usa una sal diferente.
  assert.notEqual(uno.split('$')[4], dos.split('$')[4]);
  // El hash no contiene la contraseña.
  assert.equal(uno.includes(SINTETICA), false);
  // Ambos verifican la contraseña original.
  assert.deepEqual([await verificarContrasena(SINTETICA, uno), await verificarContrasena(SINTETICA, dos)], [true, true]);
});

// Verifica aciertos y fallos sin transformar la contraseña.
test('M2b: no trunca, no normaliza ni recorta la contraseña', async () => {
  // Contraseña de más de 72 bytes, con espacios en los extremos.
  const larga = ` ${'x'.repeat(200)} `;
  // Genera su hash.
  const hash = await generarHash(larga);
  // Coincide exactamente.
  assert.equal(await verificarContrasena(larga, hash), true);
  // Cambiar solo el último carácter, mucho después del byte 72, no coincide.
  assert.equal(await verificarContrasena(`${larga.slice(0, -1)}y`, hash), false);
  // Quitar los espacios no coincide.
  assert.equal(await verificarContrasena(larga.trim(), hash), false);
  // La forma compuesta de una vocal acentuada no equivale a la descompuesta.
  assert.equal(await verificarContrasena('clave-é', await generarHash('clave-é')), false);
  // Tampoco al revés: así se detecta una normalización aplicada solo al generar o solo al comparar.
  assert.equal(await verificarContrasena('clave-é', await generarHash('clave-é')), false);
  // Cada forma sí coincide consigo misma.
  assert.equal(await verificarContrasena('clave-é', await generarHash('clave-é')), true);
  // Un carácter nulo no corta la contraseña.
  assert.equal(await verificarContrasena('a', await generarHash('a\u0000b')), false);
});

// Verifica entradas que no pueden codificarse sin pérdida.
test('M2b: entradas no codificables no coinciden ni generan hash', async (contexto) => {
  // Hash válido contra el que comparar.
  const hash = await generarHash(SINTETICA);
  // Observa la librería para comprobar que no se invoca.
  const verificacion = contexto.mock.method(argon2, 'verify');
  // Recorre texto vacío, sustituto suelto y tipos que no son texto.
  for (const entrada of ['', 'a\ud800', undefined, null, 12]) {
    // La comparación devuelve false.
    assert.equal(await verificarContrasena(entrada, hash), false);
    // La generación se rechaza.
    await assert.rejects(generarHash(entrada), TypeError);
  }
  // No se procesó ninguna.
  assert.equal(verificacion.mock.callCount(), 0);
});

// Verifica la validación previa de hashes guardados.
test('M2b: rechaza hashes con otros parámetros antes de procesarlos', async (contexto) => {
  // Hash válido usado como base de las alteraciones.
  const valido = await generarHash(SINTETICA);
  // Observa la librería.
  const verificacion = contexto.mock.method(argon2, 'verify');
  // Reúne alteraciones de coste, variante, versión y forma.
  const alterados = [
    // Memoria desmesurada.
    valido.replace('m=19456', 'm=4294967295'),
    // Memoria inferior.
    valido.replace('m=19456', 'm=8'),
    // Otras iteraciones.
    valido.replace('t=2', 't=100000'),
    // Otro paralelismo.
    valido.replace('p=1', 'p=64'),
    // Otras variantes.
    valido.replace('argon2id', 'argon2i'), valido.replace('argon2id', 'argon2d'),
    // Otra versión.
    valido.replace('v=19', 'v=16'),
    // Truncado, con texto añadido y con salto de línea final.
    valido.slice(0, -1), `${valido}A`, `${valido}\n`,
    // Marcador con aspecto de bcrypt, texto cualquiera, vacío y tipos no textuales.
    '$2b$12$formato-sintetico-no-admitido', 'texto', '', null, undefined, 5
  ];
  // Evalúa cada alteración.
  for (const hash of alterados) {
    // Se rechaza con un error de tipo.
    await assert.rejects(verificarContrasena(SINTETICA, hash), TypeError, String(hash));
  }
  // La librería nunca llegó a ejecutarse.
  assert.equal(verificacion.mock.callCount(), 0);
});

// Verifica el hash de referencia.
test('M2b: el hash de referencia es válido, aleatorio y con el mismo coste', async () => {
  // Genera dos referencias.
  const [uno, dos] = [await crearHashReferencia(), await crearHashReferencia()];
  // Tienen la forma y los costes admitidos.
  assert.match(uno, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  // Son distintas entre sí.
  assert.notEqual(uno, dos);
  // Se pueden verificar sin error y no coinciden con la contraseña sintética.
  assert.equal(await verificarContrasena(SINTETICA, uno), false);
});

// Revisa las importaciones y accesos de los módulos nuevos.
test('M2b: los adaptadores solo usan las dependencias autorizadas y no leen entorno ni consola', async () => {
  // Importaciones externas o de Node permitidas.
  const permitidas = new Set(['node:crypto', 'argon2', 'jose/jwt/sign', 'jose/jwt/verify']);
  // Revisa los dos adaptadores.
  for (const modulo of ['../src/utils/hashContrasena.js', '../src/utils/credencialJwt.js']) {
    // Lee su código.
    const fuente = await readFile(new URL(modulo, import.meta.url), 'utf8');
    // Descarta las líneas que son solo comentario.
    const codigo = fuente.split('\n').filter((linea) => !linea.trim().startsWith('//')).join('\n');
    // Prohíbe consola, objeto del proceso, fetch e importaciones dinámicas.
    assert.doesNotMatch(codigo, /\bconsole\b|\bprocess\b|\bfetch\b|\brequire\s*\(|\bimport\s*\(/, modulo);
    // Extrae los destinos importados.
    const destinos = [...codigo.matchAll(/(?:from|^import)\s+['"]([^'"]+)['"]/gm)].map((coincidencia) => coincidencia[1]);
    // Cada destino es propio o está en la lista permitida.
    assert.ok(destinos.every((destino) => destino.startsWith('.') || permitidas.has(destino)), modulo);
  }
});
