// TSK-045 (paso 6). Registro de la ruta sobre un router doble; no demuestra compatibilidad con Express.
// Las pruebas de FRONTERA DE CONFIANZA documentan lo que el código NO puede impedir.

// Aserciones en modo estricto incluidas en Node.
import assert from 'node:assert/strict';
// Probador incluido en Node.
import test from 'node:test';

// Controlador real, para probar la cadena completa.
import { crearInicioSesionController } from '../src/controllers/inicioSesionController.js';
// Función que registra la ruta en el router recibido.
import { registrarRutaInicioSesion } from '../src/routes/inicioSesionRoutes.js';
// Router, respuesta, política y valores sintéticos de las pruebas.
import { crearPoliticaSintetica, crearRespuestaDoble, crearRouterDoble, ESTADOS_SINTETICOS, RUTA_SINTETICA } from './dobles/httpDoble.js';

// Construye una configuración válida y aplica cambios.
function configurar(cambios = {}) {
  // Crea un router nuevo.
  const doble = crearRouterDoble();
  // Opciones completas de partida.
  const opciones = {
    // Router en memoria que anota los registros sin abrir ningún puerto.
    router: doble.router,
    // Método necesario para el registro.
    metodo: 'post',
    // Dirección ficticia que no representa una ruta aprobada.
    ruta: RUTA_SINTETICA,
    // Lista explícita y vacía de pasos anteriores al controlador.
    previos: [],
    // Función vacía que basta para validar el registro.
    controlador: () => {},
    // Aplica los cambios del escenario.
    ...cambios
  };
  // Entrega opciones y doble.
  return { opciones, doble };
}

// Construye un controlador real cuyo servicio siempre rechaza y cuenta sus llamadas.
function crearControladorQueRechaza() {
  // Contador de llamadas al servicio.
  const uso = { llamadas: 0 };
  // Doble del servicio de acceso, que no consulta cuentas ni calcula hashes.
  const accesoService = {
    // Anota cada llamada y responde siempre con rechazo.
    async autenticar() {
      // Incrementa el contador para saber si se llegó al servicio.
      uso.llamadas += 1;
      // Devuelve únicamente la categoría de rechazo.
      return { resultado: 'rechazado' };
    }
  };
  // Controlador con dependencias favorables.
  const controlador = crearInicioSesionController({
    // Doble que cuenta las llamadas.
    accesoService,
    // Usa reglas inventadas que no representan un contrato.
    politicaRespuesta: crearPoliticaSintetica(),
    // No aporta entrada ni contexto porque el servicio es un doble.
    leerSolicitud: () => ({ entrada: undefined, contexto: undefined }),
    // Autoriza siempre la entrega en este escenario.
    puedeEntregar: () => true
  });
  // Entrega controlador y contador.
  return { controlador, uso };
}

// Verifica el registro y su orden.
test('rutas: registra una vez, con no-store antes de los previos y el controlador al final', async () => {
  // Acumula la secuencia en que se ejecutan los pasos.
  const orden = [];
  // Objeto que anota lo que se escribiría como respuesta.
  const { res, escrito } = crearRespuestaDoble();
  // Paso previo que comprueba la cabecera ya presente.
  const previo = (req, respuesta, next) => {
    // Anota la cabecera visible para el paso.
    orden.push(['previo', escrito.cabeceras['Cache-Control']]);
    // Pide ejecutar el siguiente paso de la cadena.
    next();
  };
  // Controlador que anota su ejecución.
  const controlador = () => {
    // Registra que llegó la cadena.
    orden.push(['controlador']);
  };
  // Prepara las opciones del registro con los pasos del escenario.
  const { opciones, doble } = configurar({ previos: [previo], controlador });
  // Registra la ruta en el router doble.
  registrarRutaInicioSesion(opciones);
  // Un único registro con la ruta y el método inyectados.
  assert.deepStrictEqual(doble.registros.map((registro) => [registro.metodo, registro.ruta, registro.pasos.length]), [['post', RUTA_SINTETICA, 3]]);
  // Conserva el contexto del router.
  assert.equal(doble.registros[0].contexto, doble.router);
  // El controlador es el último paso.
  assert.equal(doble.registros[0].pasos.at(-1), controlador);
  // Recorre la cadena sin errores.
  assert.deepStrictEqual(await doble.ejecutar({}, res), []);
  // La cabecera debe estar puesta antes del previo y el controlador ir al final.
  assert.deepStrictEqual(orden, [['previo', 'no-store'], ['controlador']]);
});

// Verifica que un fallo previo detenga el acceso.
test('rutas: si un previo falla o no puede marcarse la respuesta, no se llega al controlador', async () => {
  // Prueba el fallo del paso previo y el de la escritura de la cabecera.
  for (const falla of ['previo', 'set']) {
    // Controlador real que cuenta el uso del servicio.
    const { controlador, uso } = crearControladorQueRechaza();
    // Paso previo que rechaza en su caso.
    const previo = (req, res, next) => next(falla === 'previo' ? new Error('previo-sintetico') : undefined);
    // Prepara las opciones del registro con los pasos del escenario.
    const { opciones, doble } = configurar({ previos: [previo], controlador });
    // Registra la ruta en el router doble.
    registrarRutaInicioSesion(opciones);
    // Respuesta que falla al marcar cuando corresponde.
    const { res } = crearRespuestaDoble({ falla: falla === 'set' ? 'set' : null });
    // Recorre en memoria los pasos registrados.
    const errores = await doble.ejecutar({}, res);
    // Un error entregado a la continuación.
    assert.equal(errores.length, 1);
    // El servicio no se utilizó.
    assert.equal(uso.llamadas, 0);
  }
});

// Documenta que un paso previo puede responder sin pasar por el filtrado.
test('FRONTERA DE CONFIANZA: un previo que responde por sí mismo evita el filtrado y cambia no-store', async () => {
  // Usa el controlador del proyecto con un servicio que rechaza.
  const { controlador, uso } = crearControladorQueRechaza();
  // Previo que responde por su cuenta y nunca continúa.
  const previo = (req, res) => {
    // Sustituye la cabecera de caché.
    res.set('Cache-Control', 'public');
    // Escribe un dato que el controlador nunca habría permitido.
    res.status(200).json({ password_hash: 'hash-ficticio' });
  };
  // Configura y entrega el router.
  const { opciones, doble } = configurar({ previos: [previo], controlador });
  // Registra la ruta en el router doble.
  registrarRutaInicioSesion(opciones);
  // Objeto que anota lo que se escribiría como respuesta.
  const { res, escrito } = crearRespuestaDoble();
  // Recorre en memoria los pasos registrados.
  await doble.ejecutar({}, res);
  // El código no lo impidió.
  assert.deepStrictEqual(escrito, { cabeceras: { 'Cache-Control': 'public' }, estado: 200, cuerpos: [{ password_hash: 'hash-ficticio' }] });
  // El controlador no llegó a ejecutarse.
  assert.equal(uso.llamadas, 0);
});

// Documenta qué corrige y qué no corrige el controlador cuando el previo continúa.
test('FRONTERA DE CONFIANZA: si el previo continúa, se restaura no-store pero sus cookies permanecen', async () => {
  // Usa el controlador del proyecto con un servicio que rechaza.
  const { controlador } = crearControladorQueRechaza();
  // Paso previo que altera cabeceras y continúa.
  const previo = (req, res, next) => {
    // Cambia la política de caché.
    res.set('Cache-Control', 'public');
    // Añade una cookie ficticia.
    res.set('Set-Cookie', 'ficticia=1');
    // Pide ejecutar el siguiente paso de la cadena.
    next();
  };
  // Prepara las opciones del registro con los pasos del escenario.
  const { opciones, doble } = configurar({ previos: [previo], controlador });
  // Registra la ruta en el router doble.
  registrarRutaInicioSesion(opciones);
  // Objeto que anota lo que se escribiría como respuesta.
  const { res, escrito } = crearRespuestaDoble();
  // Recorre en memoria los pasos registrados.
  await doble.ejecutar({}, res);
  // El controlador vuelve a poner no-store y no elimina la cookie ajena.
  assert.deepStrictEqual(escrito.cabeceras, { 'Cache-Control': 'no-store', 'Set-Cookie': 'ficticia=1' });
  // El status corresponde al rechazo escrito por el controlador.
  assert.equal(escrito.estado, ESTADOS_SINTETICOS.rechazado);
});

// Documenta que el error de un previo llega a la continuación sin transformarse.
test('FRONTERA DE CONFIANZA: next(error) de un previo no se sanea; su respuesta la decide otro manejador', async () => {
  // Error ficticio con un detalle.
  const original = new Error('detalle-del-previo');
  // Configura un previo que lo entrega.
  const { opciones, doble } = configurar({ previos: [(req, res, next) => next(original)] });
  // Registra la ruta en el router doble.
  registrarRutaInicioSesion(opciones);
  // Objeto que anota lo que se escribiría como respuesta.
  const { res, escrito } = crearRespuestaDoble();
  // Recorre en memoria los pasos registrados.
  const errores = await doble.ejecutar({}, res);
  // Es el mismo objeto, sin saneamiento.
  assert.equal(errores[0], original);
  // Estas capas no escribieron status ni cuerpo.
  assert.deepStrictEqual([escrito.estado, escrito.cuerpos], [null, []]);
});

// Verifica que la configuración incompleta no publique nada.
test('rutas: una configuración incompleta o fuera de la lista candidata no registra nada', () => {
  // Configuraciones que no deben producir ningún registro.
  const casos = [
    // Omite el objeto donde registrar.
    { router: undefined },
    // Omite el método, que no tiene valor por defecto.
    { metodo: undefined },
    // Método fuera de la lista candidata.
    { metodo: 'get' },
    // Nombre heredado de Object que no es un método HTTP.
    { metodo: 'toString' },
    // Omite la dirección, que no tiene valor por defecto.
    { ruta: undefined },
    // Ruta que no comienza en la raíz.
    { ruta: 'relativa' },
    // La lista de pasos previos debe declararse expresamente.
    { previos: undefined },
    // La lista contiene un texto en lugar de una función.
    { previos: ['x'] },
    // Previos con un hueco.
    { previos: new Array(1) },
    // Omite el manejador final.
    { controlador: undefined }
  ];
  // Comprueba por separado cada configuración inválida.
  for (const cambios of casos) {
    // Prepara las opciones del registro con los pasos del escenario.
    const { opciones, doble } = configurar(cambios);
    // Debe rechazar con mensaje fijo.
    assert.throws(() => registrarRutaInicioSesion(opciones), { message: 'Configuración de la ruta incompleta.' });
    // El router no debe haber recibido ningún registro.
    assert.equal(doble.registros.length, 0);
  }
  // Sin argumentos también falla.
  assert.throws(() => registrarRutaInicioSesion(), TypeError);
});
