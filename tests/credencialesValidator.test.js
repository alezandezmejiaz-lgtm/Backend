// TSK-045 (M1). Pruebas de la validación estructural de credenciales (base de A-07), solo con datos sintéticos.

// Aserciones en modo estricto incluidas en Node.
import assert from 'node:assert/strict';
// Probador incluido en Node.
import test from 'node:test';
// Validador y límite de longitud sometidos a prueba.
import { MAXIMO_CARACTERES_CORREO, validarCredenciales } from '../src/validators/credencialesValidator.js';
// Entrada correcta compartida con las pruebas del servicio.
import { crearEntrada } from './dobles/autenticacionDobles.js';

// Comprueba el caso correcto y que la salida sea una copia.
test('acepta exactamente los dos campos y devuelve una copia', () => {
  // Prepara una entrada sintética correcta.
  const entrada = crearEntrada();
  // Ejecuta la validación sobre ella.
  const salida = validarCredenciales(entrada);
  // La salida debe conservar los mismos dos valores.
  assert.deepEqual(salida, entrada);
  // La salida no debe ser el mismo objeto que se recibió.
  assert.notEqual(salida, entrada);
});

// M1 no decide normalización; esta prueba deberá revisarse si se aprueba una regla.
test('no modifica espacios ni mayúsculas, porque M1 no normaliza', () => {
  // Usa valores con espacios y mayúsculas que una normalización alteraría.
  const entrada = { correo: ' Persona@Example.test ', contrasena: '  contrasena-sintetica  ' };
  // Ambos textos deben salir idénticos a como entraron.
  assert.deepEqual(validarCredenciales(entrada), entrada);
});

// Comprueba que solo un objeto pueda contener credenciales.
test('rechaza entradas que no son un objeto', () => {
  // Recorre ausencias, primitivos y arreglos.
  for (const entrada of [null, undefined, 'texto', 5, true, [], ['correo', 'contrasena']]) {
    // Cada forma incorrecta debe producir null.
    assert.equal(validarCredenciales(entrada), null);
  }
});

// Comprueba que el conjunto de campos sea exacto y propio.
test('rechaza campos ausentes, adicionales o heredados', () => {
  // Prepara una propiedad adicional no enumerable, invisible para Object.keys.
  const oculta = Object.defineProperty(crearEntrada(), 'rol', { value: 'Administrador', enumerable: false });
  // Reúne las composiciones de campos que deben rechazarse.
  const casos = [
    // Falta la contraseña.
    { correo: 'persona.sintetica@example.test' },
    // Falta el correo.
    { contrasena: 'contrasena-sintetica' },
    // Intenta añadir un rol.
    { ...crearEntrada(), rol: 'Administrador' },
    // Intenta añadir una propiedad identificada por símbolo.
    { ...crearEntrada(), [Symbol('extra')]: true },
    // Incluye la propiedad adicional no enumerable.
    oculta,
    // Los dos campos solo existen en el prototipo.
    Object.create(crearEntrada()),
    // Un nombre de campo alternativo no sustituye al esperado.
    { correo: 'persona.sintetica@example.test', password: 'contrasena-sintetica' },
    // JSON puede crear una propiedad propia llamada __proto__, que también es un campo adicional.
    JSON.parse('{"correo":"a@example.test","contrasena":"x","__proto__":{}}')
  ];
  // Evalúa cada composición.
  for (const entrada of casos) {
    // Ninguna debe aceptarse.
    assert.equal(validarCredenciales(entrada), null);
  }
});

// Comprueba tipo y contenido mínimo de cada campo.
test('rechaza campos vacíos o que no son texto', () => {
  // Recorre los dos campos del contrato.
  for (const campo of ['correo', 'contrasena']) {
    // Prueba en ese campo el texto vacío y varios valores que no son texto.
    for (const valor of ['', null, undefined, 1, true, {}, []]) {
      // Sustituye solo el campo evaluado en una entrada por lo demás correcta y espera el rechazo.
      assert.equal(validarCredenciales({ ...crearEntrada(), [campo]: valor }), null, campo);
    }
  }
});

// Comprueba el límite de la columna del SQL en el borde exacto.
test('limita el correo a 150 caracteres contados como puntos de código', () => {
  // Confirma que la constante coincide con VARCHAR(150).
  assert.equal(MAXIMO_CARACTERES_CORREO, 150);
  // Acepta justo 150 caracteres.
  assert.notEqual(validarCredenciales({ ...crearEntrada(), correo: 'a'.repeat(150) }), null);
  // Rechaza 151 caracteres.
  assert.equal(validarCredenciales({ ...crearEntrada(), correo: 'a'.repeat(151) }), null);
  // Acepta 150 caracteres suplementarios, aunque ocupen 300 unidades UTF-16.
  assert.notEqual(validarCredenciales({ ...crearEntrada(), correo: '😀'.repeat(150) }), null);
});

// Comprueba que un texto masivo no obligue a reservar un arreglo de su tamaño.
test('H4: un correo masivo se rechaza sin convertirlo en arreglo', (contexto) => {
  // Prepara las entradas largas antes de observar Array.from.
  const masiva = { ...crearEntrada(), correo: 'a'.repeat(5000000) };
  // Entrada con una unidad más que el doble del máximo.
  const justa = { ...crearEntrada(), correo: 'a'.repeat(301) };
  // Observa Array.from conservando su comportamiento.
  const observador = contexto.mock.method(Array, 'from');
  // El texto masivo se rechaza.
  const salidaMasiva = validarCredenciales(masiva);
  // El de 301 unidades también.
  const salidaJusta = validarCredenciales(justa);
  // Anota las llamadas antes de restaurar.
  const llamadas = observador.mock.callCount();
  // Restaura la función original.
  observador.mock.restore();
  // Ambos fueron rechazados.
  assert.deepEqual([salidaMasiva, salidaJusta], [null, null]);
  // No se creó ningún arreglo.
  assert.equal(llamadas, 0);
});

// Comprueba que un objeto hostil no provoque una excepción.
test('devuelve null si leer la entrada lanza un error', () => {
  // Define un correo cuyo acceso falla y una contraseña normal.
  const entrada = { get correo() { throw new Error('detalle-interno-sintetico'); }, contrasena: 'x' };
  // El validador debe absorber el fallo y rechazar la entrada.
  assert.equal(validarCredenciales(entrada), null);
});
