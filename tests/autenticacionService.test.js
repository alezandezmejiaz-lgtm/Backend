// TSK-045 (M1). Criterios A-01 a A-11 del servicio de autenticación con dobles; no demuestran integración.

// Aserciones en modo estricto incluidas en Node.
import assert from 'node:assert/strict';
// Lectura asíncrona de archivos, usada solo para la revisión estática del código fuente de M1.
import { readFile } from 'node:fs/promises';
// Probador incluido en Node.
import test from 'node:test';
// Servicio sometido a prueba.
import { crearAutenticacionService } from '../src/services/autenticacionService.js';
// Datos ficticios y operaciones simuladas.
import {
  // Contraseña ficticia esperada en la comparación.
  CONTRASENA_SINTETICA,
  // Correo ficticio esperado en la búsqueda.
  CORREO_SINTETICO,
  // Credencial ficticia que entrega el emisor simulado.
  CREDENCIAL_SINTETICA,
  // Hash ficticio de la cuenta.
  HASH_SINTETICO,
  // Hash ficticio de referencia.
  HASH_REFERENCIA_SINTETICO,
  // Constructor de cuentas simuladas.
  crearCuenta,
  // Constructor de dependencias simuladas.
  crearDobles,
  // Constructor de entradas correctas.
  crearEntrada
// Indica el módulo propio de pruebas del que se toman los nombres anteriores, sin librerías externas.
} from './dobles/autenticacionDobles.js';

// Ejecuta un intento con el escenario indicado y devuelve la salida junto al historial de llamadas.
async function ejecutar(opciones, entrada = crearEntrada()) {
  // Prepara dobles independientes para este intento.
  const { dependencias, llamadas } = crearDobles(opciones);
  // Construye el servicio y espera su decisión.
  const salida = await crearAutenticacionService(dependencias).autenticar(entrada);
  // Entrega ambos datos a la prueba.
  return { salida, llamadas };
}

// Verifica el camino de éxito para los dos roles aprobados.
test('A-01: acepta una cuenta activa con rol Usuario o Administrador', async () => {
  // Recorre ambos roles reconocidos.
  for (const rol of ['Usuario', 'Administrador']) {
    // Ejecuta el acceso de una cuenta activa con ese rol.
    const { salida, llamadas } = await ejecutar({ cuenta: crearCuenta({ rol }) });
    // La salida debe contener exactamente resultado, datos mínimos y credencial.
    assert.deepEqual(salida, { resultado: 'aceptado', usuario: { id_usuario: '101', rol }, credencial: CREDENCIAL_SINTETICA });
    // La búsqueda debe recibir el correo sin cambios, una sola vez.
    assert.deepEqual(llamadas.buscar, [[CORREO_SINTETICO]]);
    // La comparación debe usar la contraseña recibida y el hash propio de la cuenta.
    assert.deepEqual(llamadas.verificar, [[CONTRASENA_SINTETICA, HASH_SINTETICO]]);
    // El emisor debe recibir únicamente identificador y rol.
    assert.deepEqual(llamadas.emitir, [[{ id_usuario: '101', rol }]]);
  }
});

// Verifica que todas las causas de denegación sean indistinguibles en la salida.
test('A-02, A-03 y A-04: todo rechazo es igual, compara una vez y no emite', async () => {
  // Describe cada escenario con las opciones del doble y el hash que debe compararse.
  const escenarios = [
    // Correo inexistente: se compara el hash de referencia aunque el doble responda true.
    ['inexistente', { cuenta: null }, HASH_REFERENCIA_SINTETICO],
    // Contraseña errónea.
    ['contraseña errónea', { coincide: false }, HASH_SINTETICO],
    // Cuenta inactiva.
    ['inactivo', { cuenta: crearCuenta({ estado: 'inactivo' }) }, HASH_SINTETICO],
    // Cuenta bloqueada.
    ['bloqueado', { cuenta: crearCuenta({ estado: 'bloqueado' }) }, HASH_SINTETICO],
    // Estado ajeno al ENUM, que tampoco habilita.
    ['estado desconocido', { cuenta: crearCuenta({ estado: 'ACTIVO' }) }, HASH_SINTETICO],
    // Rol que no es ninguno de los dos aprobados.
    ['rol desconocido', { cuenta: crearCuenta({ rol: 'Cliente' }) }, HASH_SINTETICO],
    // Variante de mayúsculas de un rol aprobado.
    ['rol con otra grafía', { cuenta: crearCuenta({ rol: 'usuario' }) }, HASH_SINTETICO],
    // Cuenta sin rol.
    ['sin rol', { cuenta: crearCuenta({ rol: undefined }) }, HASH_SINTETICO],
    // Cuenta sin hash utilizable: se compara la referencia y no se acepta.
    ['sin hash', { cuenta: crearCuenta({ password_hash: '' }) }, HASH_REFERENCIA_SINTETICO]
  ];
  // Ejecuta cada escenario por separado.
  for (const [nombre, opciones, hashEsperado] of escenarios) {
    // Obtiene la decisión y las llamadas realizadas.
    const { salida, llamadas } = await ejecutar(opciones);
    // La salida debe ser el mismo objeto de rechazo, sin causa ni campos adicionales.
    assert.deepEqual(salida, { resultado: 'rechazado' }, nombre);
    // Debe haber exactamente una comparación, con el hash que corresponde.
    assert.deepEqual(llamadas.verificar, [[CONTRASENA_SINTETICA, hashEsperado]], nombre);
    // Nunca se solicita credencial en un rechazo.
    assert.equal(llamadas.emitir.length, 0, nombre);
  }
});

// Verifica que valores solo "parecidos" a verdadero no autoricen.
test('A-05: solo el booleano true confirma la contraseña', async () => {
  // Recorre valores de otro tipo que una condición laxa daría por buenos o ambiguos.
  for (const coincide of [1, 'true', {}, [], new Boolean(true), null]) {
    // Ejecuta el intento con esa respuesta de comparación.
    const { salida, llamadas } = await ejecutar({ coincide });
    // El acceso debe rechazarse.
    assert.deepEqual(salida, { resultado: 'rechazado' });
    // No debe emitirse credencial.
    assert.equal(llamadas.emitir.length, 0);
  }
});

// Verifica el comportamiento ante fallos de cada operación externa.
test('A-06: un fallo de búsqueda, comparación o emisión no expone detalle ni credencial', async () => {
  // Asocia cada operación fallida con el resultado y las llamadas esperadas en comparación y emisión.
  const escenarios = [
    // Si falla la búsqueda no se compara ni se emite.
    ['buscar', 'no_disponible', 0, 0],
    // Si el comparador falla siempre, se intenta el respaldo y no se emite.
    ['verificar', 'no_disponible', 2, 0],
    // Si falla la emisión se responde como un rechazo, para no confirmar la contraseña.
    ['emitir', 'rechazado', 1, 1]
  ];
  // Ejecuta cada punto de fallo.
  for (const [falla, resultado, comparaciones, emisiones] of escenarios) {
    // Obtiene la decisión; la promesa no debe rechazarse.
    const { salida, llamadas } = await ejecutar({ falla });
    // La salida solo lleva la categoría esperada, sin el texto del error ni credencial.
    assert.deepEqual(salida, { resultado }, falla);
    // Comprueba cuántas comparaciones llegaron a hacerse.
    assert.equal(llamadas.verificar.length, comparaciones, falla);
    // Comprueba cuántas emisiones llegaron a pedirse.
    assert.equal(llamadas.emitir.length, emisiones, falla);
  }
});

// Verifica que un error lanzado antes de devolver una promesa también quede contenido.
test('A-06: contiene errores síncronos de una dependencia', async () => {
  // Parte de dependencias correctas.
  const { dependencias, llamadas } = crearDobles();
  // Sustituye la búsqueda por una función no asíncrona que lanza al invocarse.
  dependencias.buscarCuentaPorCorreo = () => { throw new Error('detalle-interno-sintetico'); };
  // Ejecuta el intento.
  const salida = await crearAutenticacionService(dependencias).autenticar(crearEntrada());
  // El resultado debe ser la indisponibilidad controlada.
  assert.deepEqual(salida, { resultado: 'no_disponible' });
  // No debe haberse emitido nada.
  assert.equal(llamadas.emitir.length, 0);
});

// Verifica que no se declare éxito sin una credencial utilizable.
test('A-06: una credencial vacía o de otro tipo no produce aceptación', async () => {
  // Recorre respuestas incorrectas del emisor.
  for (const credencial of ['', null, 123, {}]) {
    // Ejecuta el intento con esa respuesta.
    const { salida } = await ejecutar({ credencial });
    // Se responde como un rechazo y la salida no incluye la respuesta del emisor.
    assert.deepEqual(salida, { resultado: 'rechazado' });
  }
});

// Verifica que una entrada inválida no llegue a ninguna dependencia.
test('A-07: una entrada inválida no consulta, compara ni emite', async () => {
  // Recorre ausencia, campo faltante, campo extra y tipo incorrecto.
  for (const entrada of [null, { correo: CORREO_SINTETICO }, { ...crearEntrada(), rol: 'Administrador' }, { ...crearEntrada(), contrasena: 1 }]) {
    // Ejecuta el intento con la entrada incorrecta.
    const { salida, llamadas } = await ejecutar({}, entrada);
    // El resultado distingue un error de estructura.
    assert.deepEqual(salida, { resultado: 'entrada_invalida' });
    // Las tres operaciones deben permanecer sin invocar.
    assert.deepEqual(llamadas, { buscar: [], verificar: [], emitir: [] });
  }
});

// Verifica que datos adicionales de la cuenta no se propaguen.
test('A-08: la salida y la emisión no incluyen hash, correo, estado ni datos extra', async () => {
  // Simula una cuenta que trae columnas que no deben salir del servicio.
  const cuenta = crearCuenta({ correo: CORREO_SINTETICO, nombre_completo: 'Persona Sintetica', telefono: '0000000' });
  // Ejecuta un acceso correcto con esa cuenta.
  const { salida, llamadas } = await ejecutar({ cuenta });
  // El nivel superior tiene solo los tres campos permitidos.
  assert.deepEqual(Object.keys(salida), ['resultado', 'usuario', 'credencial']);
  // El usuario tiene solo identificador y rol.
  assert.deepEqual(Object.keys(salida.usuario), ['id_usuario', 'rol']);
  // El texto serializado no contiene hash ni correo.
  assert.doesNotMatch(JSON.stringify(salida), /hash-|example\.test/);
  // El emisor tampoco recibe columnas adicionales.
  assert.deepEqual(llamadas.emitir, [[{ id_usuario: '101', rol: 'Usuario' }]]);
});

// Verifica la integración de la regla BIGINT en la decisión.
test('A-09: acepta el máximo BIGINT y no emite con un identificador inválido', async () => {
  // Ejecuta un acceso con el mayor identificador posible.
  const maximo = await ejecutar({ cuenta: crearCuenta({ id_usuario: '9223372036854775807' }) });
  // El identificador debe salir como el mismo texto, sin pérdida de cifras.
  assert.equal(maximo.salida.usuario?.id_usuario, '9223372036854775807');
  // Recorre desbordamiento, cero, número y ausencia.
  for (const id_usuario of ['9223372036854775808', '0', 101, undefined]) {
    // Ejecuta el acceso con la cuenta inconsistente.
    const { salida, llamadas } = await ejecutar({ cuenta: crearCuenta({ id_usuario }) });
    // Se responde como un rechazo, para no confirmar que la contraseña era correcta.
    assert.deepEqual(salida, { resultado: 'rechazado' }, String(id_usuario));
    // No se solicita credencial.
    assert.equal(llamadas.emitir.length, 0, String(id_usuario));
  }
});

// Verifica que el servicio no pueda construirse incompleto.
test('rechaza construir el servicio sin todas sus dependencias', () => {
  // Recorre cada una de las cuatro dependencias obligatorias.
  for (const nombre of ['buscarCuentaPorCorreo', 'verificarContrasena', 'emitirCredencial', 'hashReferencia']) {
    // Obtiene un conjunto completo de dependencias.
    const { dependencias } = crearDobles();
    // Retira la dependencia que se está evaluando.
    delete dependencias[nombre];
    // La construcción debe fallar con un error de tipo.
    assert.throws(() => crearAutenticacionService(dependencias), TypeError, nombre);
  }
  // Tampoco puede construirse sin argumentos.
  assert.throws(() => crearAutenticacionService(), TypeError);
});

// Ejecuta un intento acumulando los argumentos que reciba el receptor de avisos.
async function ejecutarConAvisos(opciones, cambios = {}) {
  // Prepara dobles independientes.
  const { dependencias, llamadas } = crearDobles(opciones);
  // Acumula cada aviso con todos sus argumentos.
  const avisos = [];
  // Añade el receptor y las sustituciones del escenario.
  const servicio = crearAutenticacionService({ ...dependencias, registrarAviso: (...argumentos) => avisos.push(argumentos), ...cambios });
  // Espera la decisión.
  const salida = await servicio.autenticar(crearEntrada());
  // Entrega los observables.
  return { salida, llamadas, avisos };
}

// Verifica la uniformidad tras una contraseña correcta y la clasificación interna.
test('B-01: fallos de emisión o de identificador se ven como un rechazo y se clasifican sin datos', async () => {
  // Describe cada causa con las opciones del doble y el código interno esperado.
  const escenarios = [
    // El emisor lanza.
    [{ falla: 'emitir' }, 'emision_fallida'],
    // El emisor devuelve un valor inutilizable.
    [{ credencial: '' }, 'emision_invalida'],
    // El identificador no es válido.
    [{ cuenta: crearCuenta({ id_usuario: '0' }) }, 'identificador_inconsistente']
  ];
  // Obtiene como referencia el rechazo por contraseña errónea.
  const referencia = await ejecutarConAvisos({ coincide: false });
  // Un rechazo corriente no genera avisos.
  assert.deepEqual(referencia.avisos, []);
  // Ejecuta cada causa.
  for (const [opciones, codigo] of escenarios) {
    // Obtiene salida y avisos.
    const { salida, avisos } = await ejecutarConAvisos(opciones);
    // La salida es idéntica a la de una contraseña errónea.
    assert.deepEqual(salida, referencia.salida, codigo);
    // El aviso tiene un único argumento: el código fijo.
    assert.deepEqual(avisos, [[codigo]]);
  }
});

// Verifica que un fallo del comparador no distinga cuentas existentes.
test('B-02: un fallo aislado de comparación es un rechazo, también sin cuenta', async () => {
  // Recorre una cuenta existente y una inexistente.
  for (const cuenta of [crearCuenta(), null]) {
    // Cuenta las invocaciones del comparador sustituto.
    let invocaciones = 0;
    // Falla solo la primera comparación; la de respaldo responde true y no debe autorizar.
    const verificarContrasena = async () => { invocaciones += 1; if (invocaciones === 1) throw new Error('detalle-interno-sintetico'); return true; };
    // Ejecuta con ese comparador.
    const { salida, llamadas, avisos } = await ejecutarConAvisos({ cuenta }, { verificarContrasena });
    // Es un rechazo común.
    assert.deepEqual(salida, { resultado: 'rechazado' });
    // Hubo comparación y respaldo.
    assert.equal(invocaciones, 2);
    // Nunca se emite.
    assert.equal(llamadas.emitir.length, 0);
    // Queda un código interno sin datos.
    assert.deepEqual(avisos, [['comparacion_fallida_aislada']]);
  }
});

// Verifica la clasificación de caídas y una cuenta ilegible.
test('B-09: caídas y cuentas ilegibles producen códigos fijos sin datos', async () => {
  // Provoca la caída de la búsqueda.
  assert.deepEqual((await ejecutarConAvisos({ falla: 'buscar' })).avisos, [['busqueda_no_disponible']]);
  // Provoca la caída total del comparador.
  assert.deepEqual((await ejecutarConAvisos({ falla: 'verificar' })).avisos, [['comparacion_no_disponible']]);
  // Define una cuenta cuyo campo falla al leerse.
  const cuenta = { get rol() { throw new Error('detalle-interno-sintetico'); } };
  // Ejecuta con la cuenta ilegible.
  const { salida, avisos } = await ejecutarConAvisos({ cuenta });
  // Se ve como un rechazo.
  assert.deepEqual(salida, { resultado: 'rechazado' });
  // Se clasifica internamente.
  assert.deepEqual(avisos, [['cuenta_ilegible']]);
});

// Verifica que el receptor sea opcional pero no pueda ser de otro tipo ni decidir.
test('el receptor de avisos no altera la decisión y debe ser una función si se indica', async () => {
  // Un valor que no es función impide construir.
  assert.throws(() => crearAutenticacionService({ ...crearDobles().dependencias, registrarAviso: null }), TypeError);
  // Usa un receptor que lanza.
  const { salida } = await ejecutarConAvisos({ falla: 'emitir' }, { registrarAviso: () => { throw new Error('detalle-interno-sintetico'); } });
  // La decisión no cambia.
  assert.deepEqual(salida, { resultado: 'rechazado' });
});

// Observa la consola durante un éxito, un fallo y una entrada inválida.
test('A-10: no escribe en la consola', async (contexto) => {
  // Sustituye cada método de consola por un observador que el probador restaura al terminar.
  const observadores = ['log', 'info', 'warn', 'error', 'debug', 'trace'].map((metodo) => contexto.mock.method(console, metodo, () => {}));
  // Provoca el camino de éxito.
  await ejecutar();
  // Provoca un fallo interno.
  await ejecutar({ falla: 'verificar' });
  // Provoca el rechazo por estructura.
  await ejecutar({}, null);
  // Ningún método debe haber sido invocado.
  assert.equal(observadores.reduce((total, observador) => total + observador.mock.callCount(), 0), 0);
});

// Revisa el texto de los tres módulos de M1 para detectar dependencias o accesos no permitidos.
test('A-10 y A-11: el código de M1 solo importa módulos propios y no lee entorno ni archivos', async () => {
  // Enumera los módulos de producción incluidos en M1.
  const modulos = ['../src/services/autenticacionService.js', '../src/validators/credencialesValidator.js', '../src/utils/identificador.js'];
  // Revisa cada módulo.
  for (const modulo of modulos) {
    // Lee su código fuente como texto UTF-8.
    const fuente = await readFile(new URL(modulo, import.meta.url), 'utf8');
    // Descarta las líneas que son solo comentario; los comentarios al final de una instrucción permanecen.
    const codigo = fuente.split('\n').filter((linea) => !linea.trim().startsWith('//')).join('\n');
    // Prohíbe usar consola, objeto del proceso, fetch e importaciones dinámicas o CommonJS.
    assert.doesNotMatch(codigo, /\bconsole\b|\bprocess\b|\bfetch\b|\brequire\s*\(|\bimport\s*\(/, modulo);
    // Extrae los destinos de todas las importaciones o reexportaciones estáticas.
    const destinos = [...codigo.matchAll(/(?:from|^import)\s+['"]([^'"]+)['"]/gm)].map((coincidencia) => coincidencia[1]);
    // Cada destino debe ser una ruta relativa propia: ni módulos de Node ni paquetes externos.
    assert.ok(destinos.every((destino) => destino.startsWith('.')), modulo);
  }
});
