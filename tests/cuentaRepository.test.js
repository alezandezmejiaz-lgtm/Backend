// TSK-045 (R1). Pruebas del repositorio de lectura de identidad con dobles: no demuestran el comportamiento de Sequelize ni de MySQL.

// Importa las aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Importa la lectura de archivos para revisar el código fuente del repositorio.
import { readFile } from 'node:fs/promises';
// Importa el ejecutor de pruebas incluido en Node.
import test from 'node:test';
// Importa inspect para revisar todo lo que un error expondría al mostrarse.
import { inspect } from 'node:util';

// Importa la fábrica y el error que se están verificando.
import { crearCuentaRepository, ErrorCuentaRepository } from '../src/repositories/cuentaRepository.js';
// Importa el servicio M1, consumidor real del contrato.
import { crearAutenticacionService } from '../src/services/autenticacionService.js';
// Importa entradas, marcadores y operaciones simuladas del servicio.
import { CORREO_SINTETICO, HASH_SINTETICO, HASH_REFERENCIA_SINTETICO, crearDobles, crearEntrada } from './dobles/autenticacionDobles.js';
// Importa los modelos simulados.
import { crearFila, crearFilaConColumnasAjenas, crearFilaDefectuosa, crearModelosDoble, SequelizeSimulado } from './dobles/modelosDoble.js';

// Monta el repositorio sobre dobles configurados para cada escenario.
function montar(opciones) {
  // Crea los modelos simulados.
  const modelos = crearModelosDoble(opciones);
  // Devuelve el repositorio junto con los modelos que observa la prueba.
  return { ...modelos, repositorio: crearCuentaRepository(modelos) };
}

// Describe el error controlado que se espera para un código.
function errorEsperado(codigo) {
  // Exige clase, mensaje fijo y categoría.
  return { name: 'ErrorCuentaRepository', message: 'No fue posible leer la cuenta.', codigo };
}

// Construye un modelo de usuarios mínimo con la lectura que necesite cada prueba.
function modeloConLectura(findOne) {
  // Añade la instancia simulada que el repositorio exige para enlazar el correo.
  return { findOne, sequelize: new SequelizeSimulado() };
}

// Verifica que no pueda componerse sin modelos utilizables.
test('R1: exige el modelo de usuarios con findOne y el modelo de roles', () => {
  // Obtiene modelos válidos para retirar piezas.
  const { usuarioModel, rolModel } = crearModelosDoble();
  // Obtiene una lectura cualquiera para construir modelos que no permiten enlazar parámetros.
  const { findOne } = usuarioModel;
  // Reúne modelos sin instancia, sin literal y sin operador de igualdad.
  const sinEnlace = [{ findOne }, { findOne, sequelize: { constructor: SequelizeSimulado } }, { findOne, sequelize: { literal: () => ({}) } }];
  // Recorre composiciones incompletas.
  for (const modelos of [undefined, {}, { usuarioModel }, { rolModel }, { usuarioModel: {}, rolModel }, ...sinEnlace.map((incompleto) => ({ usuarioModel: incompleto, rolModel }))]) {
    // Cada una falla al construir con un mensaje fijo.
    assert.throws(() => crearCuentaRepository(modelos), { name: 'TypeError', message: 'Modelos de cuenta incompletos.' });
  }
});

// Verifica la superficie pública.
test('R1: expone únicamente la lectura y no admite añadir operaciones', () => {
  // Crea el repositorio.
  const { repositorio } = montar();
  // Solo existe la operación de búsqueda.
  assert.deepEqual(Object.keys(repositorio), ['buscarCuentaPorCorreo']);
  // El objeto no puede modificarse.
  assert.equal(Object.isFrozen(repositorio), true);
});

// Verifica exactamente qué se pide al modelo.
test('R1: hace una sola consulta mínima, con alias rol, LEFT JOIN y sin registro', async () => {
  // Monta el escenario de cuenta existente.
  const { repositorio, usuarioModel, rolModel, registro } = montar();
  // Ejecuta la búsqueda.
  await repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO);
  // Hubo una única consulta.
  assert.equal(registro.consultas.length, 1);
  // Las opciones son exactamente las previstas, sin filtro por estado.
  assert.deepStrictEqual(registro.consultas[0], {
    // Columnas mínimas de usuarios.
    attributes: ['id_usuario', 'estado', 'password_hash'],
    // El correo es el único criterio y se compara con el marcador constante.
    where: { correo: { [SequelizeSimulado.Op.eq]: { literal: '$correo' } } },
    // El valor viaja separado como parámetro.
    bind: { correo: CORREO_SINTETICO },
    // Unión opcional con el nombre del rol.
    include: [{ model: rolModel, as: 'rol', attributes: ['nombre'], required: false }],
    // Datos planos.
    raw: true,
    // Datos anidados.
    nest: true,
    // Sin registro de la consulta.
    logging: false
  });
  // El modelo de la unión es la misma referencia inyectada.
  assert.equal(registro.consultas[0].include[0].model, rolModel);
  // findOne conservó su modelo como contexto.
  assert.equal(registro.contextos[0], usuarioModel);
  // No se invocó ninguna operación de escritura, sincronización o listado.
  assert.deepEqual(registro.prohibidas, []);
});

// Verifica que el correo no se transforme ni forme parte de las opciones que generan el texto SQL.
test('R1: entrega el correo tal cual en bind, sin normalizarlo ni concatenarlo', async () => {
  // Reúne mayúsculas, espacios, acentos, comodines, comillas, barras, marcadores y sintaxis SQL ficticia.
  const correos = ['  Persona.Sintetica@Example.TEST ', 'persoña@example.test', 'é@example.test', "a' OR '1'='1", "\\' OR 1=1 -- ", '"$correo$1$$', '%@example.test', ''];
  // Recorre cada texto.
  for (const correo of correos) {
    // Monta una búsqueda sin coincidencias.
    const { repositorio, registro } = montar({ fila: null });
    // La respuesta es ausencia.
    assert.equal(await repositorio.buscarCuentaPorCorreo(correo), null);
    // El valor llega idéntico y aislado como parámetro.
    assert.deepStrictEqual(registro.consultas[0].bind, { correo });
    // El criterio no cambia según el valor recibido.
    assert.deepStrictEqual(registro.consultas[0].where, { correo: { [SequelizeSimulado.Op.eq]: { literal: '$correo' } } });
  }
});

// Verifica que los valores que no son texto no lleguen a la consulta.
test('R1: un correo que no es texto es un error y no consulta', async () => {
  // Recorre ausencias, números, listas y objetos.
  for (const correo of [undefined, null, 7, true, [CORREO_SINTETICO], { valor: CORREO_SINTETICO }]) {
    // Monta el escenario.
    const { repositorio, registro } = montar();
    // La llamada falla de forma controlada.
    await assert.rejects(repositorio.buscarCuentaPorCorreo(correo), errorEsperado('entrada_invalida'));
    // El modelo no se consultó.
    assert.equal(registro.consultas.length, 0);
  }
});

// Verifica el resultado de una cuenta existente.
test('R1: devuelve exactamente los cuatro datos y descarta columnas ajenas', async () => {
  // Monta una fila con columnas sobrantes.
  const { repositorio } = montar({ fila: crearFilaConColumnasAjenas() });
  // Compara la salida completa.
  assert.deepStrictEqual(await repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO), { id_usuario: '101', rol: 'Usuario', estado: 'activo', password_hash: HASH_SINTETICO });
});

// Verifica la única situación que produce null.
test('R1: devuelve null cuando findOne responde null', async () => {
  // Monta una búsqueda sin coincidencias.
  const { repositorio } = montar({ fila: null });
  // La respuesta es null.
  assert.equal(await repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO), null);
});

// Verifica que otras respuestas vacías no se confundan con ausencia.
test('R1: una respuesta que no es fila ni null produce error, no ausencia', async () => {
  // Recorre respuestas impropias; se usa un modelo propio porque pasar undefined al doble activaría su valor por defecto.
  for (const respuesta of [undefined, false, 0, '']) {
    // Prepara modelos cuyo findOne devuelve la respuesta impropia.
    const repositorio = crearCuentaRepository({ usuarioModel: modeloConLectura(async () => respuesta), rolModel: {} });
    // La operación falla.
    await assert.rejects(repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO), errorEsperado('respuesta_inesperada'));
  }
});

// Verifica que el repositorio no decida sobre estado ni nombre de rol.
test('R1: entrega los tres estados y los dos roles sin filtrar', async () => {
  // Recorre los valores del ENUM usuarios.estado.
  for (const estado of ['activo', 'inactivo', 'bloqueado']) {
    // Recorre los dos roles sembrados en el SQL.
    for (const nombre of ['Usuario', 'Administrador']) {
      // Monta la combinación.
      const { repositorio } = montar({ fila: crearFila({ estado, rol: { nombre } }) });
      // Lee la cuenta.
      const cuenta = await repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO);
      // Conserva ambos valores.
      assert.deepEqual([cuenta.estado, cuenta.rol], [estado, nombre]);
    }
  }
});

// Verifica la distinción entre relación rota y cuenta inexistente.
test('R1: una relación de rol inconsistente produce un error controlado y nunca null', async () => {
  // Recorre las formas en que puede faltar el rol o su nombre.
  for (const rol of [null, undefined, {}, { nombre: null }, { nombre: '' }, { nombre: 5 }]) {
    // Monta una cuenta con la relación defectuosa.
    const { repositorio } = montar({ fila: crearFila({ rol }) });
    // La búsqueda falla con la categoría específica.
    await assert.rejects(repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO), errorEsperado('rol_inconsistente'));
  }
});

// Verifica que las cifras de claves grandes se conserven.
test('R1: conserva identificadores BIGINT como el mismo texto', async () => {
  // Incluye el máximo, un valor no representable con exactitud como Number y extremos con signo.
  for (const id_usuario of ['1', '9007199254740993', '9223372036854775807', '0', '-9223372036854775808']) {
    // Monta la cuenta.
    const { repositorio } = montar({ fila: crearFila({ id_usuario }) });
    // El texto no cambia; decidir si es positivo corresponde a M1.
    assert.equal((await repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO)).id_usuario, id_usuario);
  }
});

// Verifica que no se conviertan otros tipos.
test('R1: un identificador que no llega como texto decimal falla sin convertirse', async () => {
  // Recorre número, BigInt, ausencias y textos no decimales.
  for (const id_usuario of [101, 101n, null, undefined, '', ' 101', '101.0', '1e3', 'abc']) {
    // Monta la cuenta.
    const { repositorio } = montar({ fila: crearFila({ id_usuario }) });
    // La búsqueda falla.
    await assert.rejects(repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO), errorEsperado('identificador_no_textual'));
  }
});

// Verifica que no se entreguen cuentas parciales.
test('R1: estado o hash que no son texto fallan; los textos vacíos se entregan a M1', async () => {
  // Recorre las dos columnas obligatorias.
  for (const cambio of [{ estado: null }, { estado: undefined }, { password_hash: null }, { password_hash: undefined }]) {
    // Monta la fila incompleta.
    const { repositorio } = montar({ fila: crearFila(cambio) });
    // La búsqueda falla.
    await assert.rejects(repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO), errorEsperado('datos_incompletos'));
  }
  // Monta una fila con textos vacíos.
  const { repositorio } = montar({ fila: crearFila({ estado: '', password_hash: '' }) });
  // Se entrega sin error para que el servicio aplique su rechazo uniforme.
  assert.deepStrictEqual(await repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO), { id_usuario: '101', rol: 'Usuario', estado: '', password_hash: '' });
});

// Verifica que los fallos de consulta se propaguen saneados.
test('R1: un fallo de consulta lanza un error sin la causa ni datos de la consulta', async () => {
  // Marcador que simula SQL y parámetros dentro del error de la librería.
  const marcador = 'MARCADOR-SQL-NO-SENSIBLE';
  // Crea el error original con el marcador en mensaje y propiedades.
  const original = Object.assign(new Error(marcador), { sql: marcador, parameters: [marcador] });
  // Prepara una lectura que rechaza y otra que lanza antes de devolver una promesa.
  const lecturas = [async () => { throw original; }, () => { throw original; }];
  // Recorre ambas formas.
  for (const findOne of lecturas) {
    // Crea el repositorio sobre la lectura defectuosa.
    const repositorio = crearCuentaRepository({ usuarioModel: modeloConLectura(findOne), rolModel: {} });
    // Captura el error entregado.
    const error = await repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO).then(() => assert.fail('debió fallar'), (fallo) => fallo);
    // Es el error propio y no el original.
    assert.ok(error instanceof ErrorCuentaRepository);
    // Indica la categoría de consulta.
    assert.equal(error.codigo, 'consulta_fallida');
    // No encadena la causa.
    assert.equal('cause' in error, false);
    // Al inspeccionarlo no aparecen el marcador ni el correo.
    const visible = inspect(error, { showHidden: true, depth: 5 });
    // Comprueba el marcador.
    assert.equal(visible.includes(marcador), false);
    // Comprueba el correo.
    assert.equal(visible.includes(CORREO_SINTETICO), false);
  }
});

// Verifica que los errores por datos de la fila tampoco expongan valores.
test('R1: los errores por fila inconsistente no incluyen el hash ni el correo', async () => {
  // Monta una relación rota en una fila con columnas ajenas.
  const { repositorio } = montar({ fila: { ...crearFilaConColumnasAjenas(), rol: null } });
  // Captura el error.
  const error = await repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO).then(() => assert.fail('debió fallar'), (fallo) => fallo);
  // Obtiene su representación completa.
  const visible = inspect(error, { showHidden: true, depth: 5 });
  // Comprueba que no aparezcan los valores de la fila.
  for (const valor of [HASH_SINTETICO, CORREO_SINTETICO, 'Nombre Sintetico']) assert.equal(visible.includes(valor), false);
});

// Genera una prueba por cada propiedad que el repositorio lee de la respuesta del modelo.
for (const propiedad of ['id_usuario', 'estado', 'password_hash', 'rol', 'rol.nombre']) {
  // Comprueba el saneamiento cuando esa lectura falla mediante getter o Proxy.
  test(`R1: un getter o Proxy que falla al leer ${propiedad} produce un error fijo sin causa ni valor`, async (contexto) => {
    // Texto ficticio y reconocible que representa un dato que no debe propagarse.
    const marcador = 'MARCADOR-LECTURA-NO-SENSIBLE';
    // Observa los métodos de consola durante las lecturas defectuosas.
    const observadores = ['log', 'info', 'warn', 'error', 'debug', 'trace'].map((metodo) => contexto.mock.method(console, metodo, () => {}));
    // Valores lanzados: un error de librería, un texto suelto y un error que imita al propio del repositorio.
    const lanzados = [new Error(marcador, { cause: marcador }), marcador, Object.assign(new ErrorCuentaRepository('rol_inconsistente'), { detalle: marcador })];
    // Recorre los dos mecanismos.
    for (const mecanismo of ['getter', 'proxy']) {
      // Recorre cada tipo de valor lanzado.
      for (const lanzado of lanzados) {
        // Cuenta las veces que se alcanza la lectura defectuosa.
        let lecturas = 0;
        // Anota la lectura y lanza el valor preparado.
        const fallar = () => { lecturas += 1; throw lanzado; };
        // Monta el repositorio con la fila defectuosa.
        const { repositorio } = montar({ fila: crearFilaDefectuosa(propiedad, mecanismo, fallar) });
        // Captura el error entregado y falla si la búsqueda resuelve, también si resuelve con null.
        const error = await repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO).then(() => assert.fail('debió fallar'), (fallo) => fallo);
        // La propiedad defectuosa se leyó exactamente una vez.
        assert.equal(lecturas, 1);
        // El error entregado es nuevo y no el valor lanzado.
        assert.notEqual(error, lanzado);
        // Pertenece al tipo propio del repositorio.
        assert.ok(error instanceof ErrorCuentaRepository);
        // Usa el mensaje fijo.
        assert.equal(error.message, 'No fue posible leer la cuenta.');
        // Usa la categoría de lectura, aunque el valor lanzado imitara otra.
        assert.equal(error.codigo, 'fila_ilegible');
        // No encadena ninguna causa.
        assert.equal('cause' in error, false);
        // Su representación completa no contiene el marcador.
        assert.equal(inspect(error, { showHidden: true, depth: 5 }).includes(marcador), false);
      }
    }
    // El repositorio no escribió en los canales de consola observados.
    assert.equal(observadores.reduce((total, observador) => total + observador.mock.callCount(), 0), 0);
  });
}

// Verifica los Proxy revocados, que fallan ante cualquier lectura.
test('R1: un Proxy revocado como fila o como rol produce un error controlado y nunca null', async () => {
  // Crea una fila revocable.
  const filaRevocada = Proxy.revocable(crearFila(), {});
  // La revoca antes de usarla.
  filaRevocada.revoke();
  // La entrega mediante una función normal para que la promesa se resuelva dentro de la consulta.
  const porFila = crearCuentaRepository({ usuarioModel: modeloConLectura(async () => filaRevocada.proxy), rolModel: {} });
  // Al esperar la respuesta se lee then, por lo que el fallo se clasifica como consulta fallida.
  await assert.rejects(porFila.buscarCuentaPorCorreo(CORREO_SINTETICO), errorEsperado('consulta_fallida'));
  // Crea un rol revocable.
  const rolRevocado = Proxy.revocable({ nombre: 'Usuario' }, {});
  // Revoca el rol.
  rolRevocado.revoke();
  // Monta una fila cuya relación ya no puede leerse.
  const { repositorio } = montar({ fila: crearFila({ rol: rolRevocado.proxy }) });
  // La lectura se convierte en el error fijo.
  await assert.rejects(repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO), errorEsperado('fila_ilegible'));
});

// Verifica el silencio en la consola.
test('R1: no escribe en la consola en éxito, ausencia ni error', async (contexto) => {
  // Observa los métodos habituales de consola.
  const observadores = ['log', 'info', 'warn', 'error', 'debug', 'trace'].map((metodo) => contexto.mock.method(console, metodo, () => {}));
  // Recorre éxito, ausencia, relación rota y caída.
  for (const opciones of [{}, { fila: null }, { fila: crearFila({ rol: null }) }, { error: new Error('detalle-sintetico') }]) {
    // Ejecuta y absorbe el resultado esperado de cada caso.
    await montar(opciones).repositorio.buscarCuentaPorCorreo(CORREO_SINTETICO).catch(() => {});
  }
  // Ningún método observado fue invocado.
  assert.equal(observadores.reduce((total, observador) => total + observador.mock.callCount(), 0), 0);
});

// Revisa estáticamente los límites del módulo.
test('R1: el repositorio no importa librerías, no convierte con Number y su único SQL es el marcador', async () => {
  // Lee el código fuente.
  const fuente = await readFile(new URL('../src/repositories/cuentaRepository.js', import.meta.url), 'utf8');
  // Retira los comentarios para revisar solo instrucciones.
  const codigo = fuente.replace(/\/\/.*$/gm, '');
  // Extrae cada llamada a literal junto con su argumento.
  const literales = [...codigo.matchAll(/\bliteral\(([^)]*)\)/g)].map((coincidencia) => coincidencia[1]);
  // Solo se admite una llamada y su argumento es el texto constante del marcador.
  assert.deepStrictEqual(literales, ["'$correo'"]);
  // Busca construcciones fuera del alcance de R1, incluido el reemplazo textual de valores.
  for (const prohibido of [/\bimport\b/, /\brequire\(/, /\bNumber\b/, /parseInt/, /\bconsole\b/, /\bprocess\b/, /\.query\(/, /\breplacements\b/, /\.escape\(/, /\bSELECT\b/i, /`/]) {
    // Ninguna debe aparecer.
    assert.equal(prohibido.test(codigo), false, `no debe contener ${prohibido}`);
  }
});

// Compone el servicio M1 con el repositorio real y comparación y emisión simuladas.
function montarServicio(opciones, coincide = true) {
  // Crea el repositorio sobre dobles.
  const { repositorio } = montar(opciones);
  // Obtiene las operaciones simuladas del servicio.
  const { dependencias, llamadas } = crearDobles({ coincide });
  // Registra los códigos internos.
  const avisos = [];
  // Sustituye la búsqueda simulada por la del repositorio.
  const servicio = crearAutenticacionService({ ...dependencias, buscarCuentaPorCorreo: repositorio.buscarCuentaPorCorreo, registrarAviso: (codigo) => avisos.push(codigo) });
  // Entrega lo necesario para comprobar.
  return { servicio, llamadas, avisos };
}

// Verifica el acceso correcto de extremo a extremo entre las dos capas.
test('R1 con M1: una cuenta activa se acepta y la salida no incluye el hash', async () => {
  // Monta un administrador con identificador máximo.
  const { servicio, llamadas } = montarServicio({ fila: crearFila({ id_usuario: '9223372036854775807', rol: { nombre: 'Administrador' } }) });
  // Ejecuta el acceso.
  const salida = await servicio.autenticar(crearEntrada());
  // Acepta con identidad mínima.
  assert.deepStrictEqual(salida.usuario, { id_usuario: '9223372036854775807', rol: 'Administrador' });
  // Comparó el hash leído por el repositorio.
  assert.equal(llamadas.verificar[0][1], HASH_SINTETICO);
  // El hash no sale del servicio.
  assert.equal(JSON.stringify(salida).includes(HASH_SINTETICO), false);
  // El emisor tampoco lo recibe.
  assert.equal(JSON.stringify(llamadas.emitir).includes(HASH_SINTETICO), false);
});

// Verifica los rechazos uniformes.
test('R1 con M1: inexistente, inactiva, bloqueada o rol no reconocido se rechazan sin emitir', async () => {
  // Recorre los escenarios denegados.
  for (const fila of [null, crearFila({ estado: 'inactivo' }), crearFila({ estado: 'bloqueado' }), crearFila({ rol: { nombre: 'Otro' } })]) {
    // Monta el servicio.
    const { servicio, llamadas } = montarServicio({ fila });
    // La respuesta es el rechazo común.
    assert.deepStrictEqual(await servicio.autenticar(crearEntrada()), { resultado: 'rechazado' });
    // Hubo una comparación.
    assert.equal(llamadas.verificar.length, 1);
    // No se emitió credencial.
    assert.equal(llamadas.emitir.length, 0);
    // Sin cuenta se usa el hash de referencia.
    if (fila === null) assert.equal(llamadas.verificar[0][1], HASH_REFERENCIA_SINTETICO);
  }
});

// Deja constancia del comportamiento actual ante errores del repositorio.
test('R1 con M1: caída de consulta o rol roto dan no_disponible sin comparar ni emitir', async () => {
  // Recorre un fallo general y una inconsistencia propia de una cuenta.
  for (const opciones of [{ error: new Error('detalle-sintetico') }, { fila: crearFila({ rol: null }) }]) {
    // La contraseña simulada es incorrecta: el resultado no depende de ella.
    const { servicio, llamadas, avisos } = montarServicio(opciones, false);
    // Responde indisponibilidad, que es distinta del rechazo de una cuenta inexistente.
    assert.deepStrictEqual(await servicio.autenticar(crearEntrada()), { resultado: 'no_disponible' });
    // No hubo comparación.
    assert.equal(llamadas.verificar.length, 0);
    // No hubo emisión.
    assert.equal(llamadas.emitir.length, 0);
    // Solo queda el código fijo del servicio.
    assert.deepEqual(avisos, ['busqueda_no_disponible']);
  }
});
