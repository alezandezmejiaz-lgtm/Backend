// TSK-045 (paso 8). Pruebas de la validación estructural del registro; todos los datos son ficticios.

// Comparaciones estrictas: sin conversiones que den por iguales valores de distinto tipo.
import assert from 'node:assert/strict';
// Ejecutor integrado de Node que descubre y corre cada caso.
import test from 'node:test';

// Función cuya aceptación y rechazo se comprueban.
import { validarRegistro } from '../src/validators/registroValidator.js';

// Fabrica una solicitud válida; cada prueba altera con "cambios" solo lo que quiere examinar.
function entrada(cambios = {}) {
  // La base cumple todas las reglas, de modo que un rechazo se deba únicamente al cambio aplicado.
  return {
    // Nombre inventado que cabe en la columna.
    nombre_completo: 'Persona Ficticia',
    // Dominio reservado para pruebas: no pertenece a nadie.
    correo: 'ficticia@example.test',
    // Teléfono inventado de diez cifras.
    telefono: '0990000000',
    // Los espacios en los extremos permiten detectar si el validador recorta la contraseña.
    contrasena: ' clave ficticia ',
    // Casilla de términos marcada.
    acepta_terminos: true,
    // Las propiedades del caso sustituyen o amplían la base.
    ...cambios
  };
}

// Una solicitud correcta debe aceptarse sin que el validador transforme lo que escribió la persona.
test('registro validador: acepta y copia sin normalizar, con o sin fecha', () => {
  // Las mayúsculas del correo permiten detectar una normalización no aprobada.
  const original = entrada({ correo: 'Ficticia@Example.test' });
  // Ejecuta la validación sobre la solicitud.
  const copia = validarRegistro(original);
  // Cada valor, incluidos mayúsculas y espacios, debe permanecer igual.
  assert.deepEqual(copia, original);
  // Debe ser otro objeto, para que cambios posteriores en la solicitud no alteren lo validado.
  assert.notEqual(copia, original);
  // El 29 de febrero de un año bisiesto existe y debe conservarse.
  assert.equal(validarRegistro(entrada({ fecha_nacimiento: '2000-02-29' })).fecha_nacimiento, '2000-02-29');
  // Una fecha de una persona menor también pasa: deja constancia de que aquí no se verifica la edad.
  assert.notEqual(validarRegistro(entrada({ fecha_nacimiento: '2020-01-01' })), null);
});

// RF-014: el cliente no puede proponer privilegios ni columnas internas.
test('registro validador: rechaza rol, estado, hash y campos ocultos o heredados', () => {
  // Recorre nombres con los que se intentaría fijar rol, estado, clave, hash, permisos o la edad.
  for (const campo of ['rol', 'id_rol', 'estado', 'password_hash', 'id_usuario', 'permisos', 'edad_verificada']) {
    // Añadir cualquiera de ellos debe invalidar toda la solicitud; el nombre identifica el caso que falle.
    assert.equal(validarRegistro(entrada({ [campo]: 'Administrador' })), null, campo);
  }
  // defineProperty crea un campo no enumerable, invisible para Object.keys, que también debe detectarse.
  assert.equal(validarRegistro(Object.defineProperty(entrada(), 'rol', { value: 'Administrador' })), null);
  // Aquí los campos están solo en el prototipo; no deben contar como enviados.
  assert.equal(validarRegistro(Object.create(entrada())), null);
});

// RF-002, RF-003 y RF-005: faltantes y formas incorrectas se rechazan.
test('registro validador: rechaza faltantes, tipos, longitudes, controles y formatos', () => {
  // Quita por turno cada campo de la solicitud base.
  for (const campo of Object.keys(entrada())) {
    // Parte de una solicitud completa nueva en cada vuelta.
    const incompleta = entrada();
    // Retira un único campo obligatorio.
    delete incompleta[campo];
    // La ausencia de cualquiera debe producir rechazo.
    assert.equal(validarRegistro(incompleta), null, campo);
  }
  // Cada elemento introduce un solo defecto sobre la solicitud válida.
  const casos = [
    // Nombre en blanco, uno más largo que VARCHAR(150) y uno con carácter NUL.
    { nombre_completo: '   ' }, { nombre_completo: 'a'.repeat(151) }, { nombre_completo: 'a\u0000b' },
    // Correo sin arroba, con dos y con espacios en los extremos.
    { correo: 'sin-arroba' }, { correo: 'a@@b' }, { correo: ' a@b' }, { correo: 'a@b ' },
    // Correo de 151 caracteres: uno por encima de la columna.
    { correo: `${'a'.repeat(149)}@b` },
    // Teléfono vacío, como número y con 21 caracteres.
    { telefono: '' }, { telefono: 990000000 }, { telefono: '9'.repeat(21) },
    // Contraseña vacía, numérica y con un sustituto UTF-16 suelto.
    { contrasena: '' }, { contrasena: 12345678 }, { contrasena: '\ud800' },
    // Valores que parecen aceptar pero no son el booleano true.
    { acepta_terminos: false }, { acepta_terminos: 'true' }, { acepta_terminos: 1 },
    // Días o meses inexistentes.
    { fecha_nacimiento: '2001-02-29' }, { fecha_nacimiento: '2000-13-01' },
    // Orden distinto, año anterior al límite de DATE y valor nulo explícito.
    { fecha_nacimiento: '01-01-2000' }, { fecha_nacimiento: '0999-01-01' }, { fecha_nacimiento: null }
  ];
  // Todos deben rechazarse; el mensaje muestra el defecto ficticio que se haya colado.
  for (const cambio of casos) assert.equal(validarRegistro(entrada(cambio)), null, JSON.stringify(cambio));
});

// Los máximos exactos se aceptan y ninguna entrada hostil debe provocar una excepción.
test('registro validador: admite longitudes límite y no propaga errores hostiles', () => {
  // Cada emoji usa dos unidades UTF-16: 150 caben porque VARCHAR cuenta caracteres, igual que 150 y 20 en los otros campos.
  assert.notEqual(validarRegistro(entrada({ nombre_completo: '😀'.repeat(150), correo: `${'a'.repeat(148)}@b`, telefono: '9'.repeat(20) })), null);
  // Nulo, indefinido, primitivos y arreglos no son una solicitud.
  for (const valor of [null, undefined, 'texto', 5, []]) assert.equal(validarRegistro(valor), null);
  // El Proxy lanza al enumerar sus claves; se espera null y no la excepción con su contenido.
  assert.equal(validarRegistro(new Proxy({}, { ownKeys() { throw new Error('dato-privado'); } })), null);
});
