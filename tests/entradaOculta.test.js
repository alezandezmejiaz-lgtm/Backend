// TSK-045 (paso 7). Pruebas con dobles de la lectura oculta; usan textos ficticios y no una consola real.

// Importa las aserciones estrictas.
import assert from 'node:assert/strict';
// Importa el emisor de eventos que simula flujos y proceso.
import { EventEmitter } from 'node:events';
// Importa el flujo de escritura de Node para reproducir su forma real de emitir errores.
import { Writable } from 'node:stream';
// Importa el ejecutor de pruebas.
import test from 'node:test';

// Importa la función bajo prueba.
import { leerContrasenaOculta } from '../src/utils/entradaOculta.js';

// Crea una terminal simulada; fallos indica qué operaciones deben lanzar.
function terminal({ interactiva = true, fallos = [] } = {}) {
  // Simula el teclado.
  const entrada = new EventEmitter();
  // Simula la pantalla con eventos.
  const salida = new EventEmitter();
  // Simula el proceso que recibe señales.
  const proceso = new EventEmitter();
  // Registra los cambios de modo solicitados.
  const modos = [];
  // Acumula lo escrito.
  const escrito = [];
  // Lanza un error con un marcador cuando la operación está en la lista de fallos.
  const fallar = (nombre) => {
    // El marcador permite comprobar que el error original no se propaga.
    if (fallos.includes(nombre)) throw new Error('MARCADOR-INTERNO');
  };
  // Declara si la entrada es terminal.
  entrada.isTTY = interactiva;
  // Declara si la salida es terminal.
  salida.isTTY = interactiva;
  // Anota el modo pedido y falla si corresponde.
  entrada.setRawMode = (valor) => {
    // Registra el intento.
    modos.push(valor);
    // Distingue el fallo al activar del fallo al restaurar.
    fallar(valor ? 'activar' : 'restaurar');
  };
  // Simula la codificación.
  entrada.setEncoding = () => fallar('codificacion');
  // Simula la reanudación.
  entrada.resume = () => fallar('reanudar');
  // Simula la pausa.
  entrada.pause = () => fallar('pausar');
  // Simula la escritura, distinguiendo el mensaje del salto final.
  salida.write = (texto, retorno) => {
    // Falla según el texto.
    fallar(texto === '\n' ? 'salto' : 'mensaje');
    // Guarda lo escrito.
    escrito.push(texto);
    // Confirma la escritura cuando se pide confirmación.
    retorno?.();
  };
  // Inicia la lectura con los dobles.
  const lectura = () => leerContrasenaOculta({ entrada, salida, proceso, mensaje: 'clave: ' });
  // Cuenta las escuchas que quedan en los tres emisores.
  const escuchas = () => [entrada, salida, proceso].reduce((total, emisor) => total + emisor.eventNames().reduce((suma, nombre) => suma + emisor.listenerCount(nombre), 0), 0);
  // Entrega dobles y registros.
  return { entrada, salida, proceso, modos, escrito, lectura, escuchas };
}

// Comprueba la lectura correcta.
test('entrada oculta: entrega el valor, admite retroceso y no escribe lo tecleado', async () => {
  // Prepara la terminal.
  const { entrada, modos, escrito, lectura, escuchas } = terminal();
  // Inicia la lectura.
  const promesa = lectura();
  // Teclea un texto ficticio con un borrado y una letra no ASCII.
  entrada.emit('data', 'ficticiaX\u007f-ñ\r');
  // Comprueba el valor.
  assert.equal(await promesa, 'ficticia-ñ');
  // Solo deben verse el mensaje y el salto.
  assert.deepEqual(escrito, ['clave: ', '\n']);
  // El modo se activa y se restaura.
  assert.deepEqual(modos, [true, false]);
  // No quedan escuchas.
  assert.equal(escuchas(), 0);
});

// Comprueba el rechazo sin terminal.
test('entrada oculta: sin terminal rechaza sin leer ni cambiar el modo', async () => {
  // Prepara flujos no interactivos.
  const { modos, escrito, lectura, escuchas } = terminal({ interactiva: false });
  // Espera el código específico.
  await assert.rejects(lectura(), { codigo: 'sin_terminal' });
  // No cambia el modo.
  assert.deepEqual(modos, []);
  // No escribe.
  assert.deepEqual(escrito, []);
  // No registra escuchas.
  assert.equal(escuchas(), 0);
});

// Comprueba finales no válidos provocados por la entrada o la pantalla.
test('entrada oculta: cancelación, vacío, controles, cierres y errores restauran el modo', async () => {
  // Reúne emisor, evento, contenido y código esperado.
  const casos = [['entrada', 'data', 'abc\u0003', 'cancelada'], ['entrada', 'data', '\r', 'vacia'], ['entrada', 'data', 'a\u001b[A', 'entrada_no_valida'], ['entrada', 'data', 'x'.repeat(1025), 'entrada_no_valida'], ['entrada', 'end', undefined, 'entrada_interrumpida'], ['entrada', 'close', undefined, 'entrada_interrumpida'], ['entrada', 'error', new Error('x'), 'entrada_interrumpida'], ['salida', 'error', new Error('x'), 'entrada_interrumpida']];
  // Recorre los casos.
  for (const [emisor, evento, contenido, codigo] of casos) {
    // Prepara dobles nuevos.
    const dobles = terminal();
    // Inicia la lectura.
    const promesa = dobles.lectura();
    // Provoca el evento.
    dobles[emisor].emit(evento, contenido);
    // Espera el código.
    await assert.rejects(promesa, { codigo });
    // El modo queda restaurado.
    assert.deepEqual(dobles.modos, [true, false]);
    // No quedan escuchas.
    assert.equal(dobles.escuchas(), 0);
  }
});

// Comprueba que cada operación que falle durante la preparación o el cierre intente restaurar.
test('entrada oculta: fallos de terminal rechazan con código fijo e intentan restaurar', async () => {
  // Recorre fallos de preparación.
  for (const fallo of ['activar', 'codificacion', 'mensaje', 'reanudar']) {
    // Prepara el doble que falla.
    const { modos, lectura, escuchas } = terminal({ fallos: [fallo] });
    // Espera el código fijo.
    await assert.rejects(lectura(), { codigo: 'terminal_fallida' });
    // El último intento es desactivar el modo sin eco.
    assert.equal(modos.at(-1), false);
    // No quedan escuchas.
    assert.equal(escuchas(), 0);
  }
  // Recorre fallos durante el cierre con su resultado esperado.
  for (const [fallo, codigo] of [['salto', 'terminal_fallida'], ['restaurar', 'terminal_no_restaurada']]) {
    // Prepara el doble.
    const { entrada, modos, lectura, escuchas } = terminal({ fallos: [fallo] });
    // Inicia la lectura.
    const promesa = lectura();
    // Confirma un texto ficticio.
    entrada.emit('data', 'ficticia\r');
    // No entrega el valor y usa el código esperado.
    await assert.rejects(promesa, (error) => error.codigo === codigo && !error.message.includes('MARCADOR'));
    // Se intentó restaurar.
    assert.deepEqual(modos, [true, false]);
    // Solo permanece la escucha protectora cuando fue la pantalla la que falló.
    assert.equal(escuchas(), fallo === 'salto' ? 1 : 0);
  }
  // Un fallo al pausar no impide completar una lectura ya restaurada.
  const { entrada, lectura } = terminal({ fallos: ['pausar'] });
  // Inicia la lectura.
  const promesa = lectura();
  // Confirma el texto.
  entrada.emit('data', 'ficticia\r');
  // Entrega el valor.
  assert.equal(await promesa, 'ficticia');
});

// Comprueba errores asíncronos de la pantalla en el salto de línea final.
test('entrada oculta: un error asíncrono del salto final rechaza sin quedar sin atender ni filtrar', async () => {
  // Registra excepciones o rechazos que nadie atienda durante la prueba.
  const sinAtender = [];
  // Anota cada caso sin atender.
  const anotar = (error) => sinAtender.push(error);
  // Observa excepciones no capturadas.
  process.on('uncaughtException', anotar);
  // Observa rechazos no tratados.
  process.on('unhandledRejection', anotar);
  // Garantiza que las escuchas de la prueba se retiren.
  try {
    // Crea una entrada simulada.
    const { entrada, proceso } = terminal();
    // Usa un flujo real de Node que falla más tarde solo al escribir el salto.
    const salida = new Writable({
      // Recibe el bloque y el retorno interno del flujo.
      write(bloque, codificacion, listo) {
        // Aplaza la respuesta para que el error sea asíncrono.
        setImmediate(() => listo(String(bloque) === '\n' ? new Error('MARCADOR-PANTALLA') : null));
      }
    });
    // Declara el flujo como terminal.
    salida.isTTY = true;
    // Inicia la lectura.
    const promesa = leerContrasenaOculta({ entrada, salida, proceso, mensaje: 'clave: ' });
    // Confirma un texto ficticio.
    entrada.emit('data', 'ficticia\r');
    // Espera el código fijo sin el detalle original.
    await assert.rejects(promesa, (error) => error.codigo === 'terminal_fallida' && !/MARCADOR|ficticia/.test(`${error.message}${error.stack}`));
    // Da tiempo a que el flujo emita su evento error.
    await new Promise((seguir) => setImmediate(seguir));
    // Prueba también un evento emitido justo después de una confirmación sin error.
    const otra = terminal();
    // Sustituye la escritura para emitir el error mediante process.nextTick, después de la confirmación.
    otra.salida.write = (texto, retorno) => {
      // El mensaje inicial no falla.
      if (texto !== '\n') return;
      // Confirma la escritura.
      retorno();
      // Emite después el error.
      process.nextTick(() => otra.salida.emit('error', new Error('MARCADOR-TARDIO')));
    };
    // Inicia la segunda lectura.
    const segunda = otra.lectura();
    // Confirma el texto.
    otra.entrada.emit('data', 'ficticia\r');
    // No entrega el valor.
    await assert.rejects(segunda, { codigo: 'terminal_fallida' });
    // Nada quedó sin atender.
    assert.deepEqual(sinAtender, []);
  } finally { // Limpieza de la prueba.
    // Retira la observación de excepciones.
    process.removeListener('uncaughtException', anotar);
    // Retira la observación de rechazos.
    process.removeListener('unhandledRejection', anotar);
  }
});

// Comprueba las señales simuladas y la salida del proceso.
test('entrada oculta: señales cancelan y el evento exit restaura', async () => {
  // Recorre las señales atendidas.
  for (const senal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    // Prepara dobles.
    const { proceso, modos, lectura, escuchas } = terminal();
    // Inicia la lectura.
    const promesa = lectura();
    // Emite la señal simulada; no se envía una señal real del sistema.
    proceso.emit(senal);
    // Espera la cancelación.
    await assert.rejects(promesa, { codigo: 'cancelada' });
    // Modo restaurado.
    assert.deepEqual(modos, [true, false]);
    // Sin escuchas.
    assert.equal(escuchas(), 0);
  }
  // Prepara una lectura abierta.
  const { entrada, proceso, modos, lectura } = terminal();
  // Inicia la lectura.
  const promesa = lectura();
  // Simula la salida del proceso.
  proceso.emit('exit');
  // Se pidió restaurar sin esperar más teclas.
  assert.deepEqual(modos, [true, false]);
  // Cierra la lectura pendiente para terminar la prueba.
  entrada.emit('end');
  // Consume el rechazo.
  await assert.rejects(promesa, { codigo: 'entrada_interrumpida' });
});
