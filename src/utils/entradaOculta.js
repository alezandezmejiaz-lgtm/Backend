// TSK-045 (paso 7). Lee una contraseña desde una terminal interactiva sin mostrarla.
// Este módulo no la escribe ni la guarda. Las cadenas de JavaScript no pueden borrarse de memoria con garantía.

// Límite de elementos que evita acumular sin fin una entrada pegada por error.
const LONGITUD_MAXIMA = 1024;

// Señales que Node puede entregar al proceso; SIGKILL o un cierre forzado no se pueden atender.
const SENALES = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];

// Error propio de la lectura: lleva un código fijo y nunca lo que se haya tecleado.
export class ErrorEntradaOculta extends Error {
  // Recibe el código que identifica por qué no se obtuvo la contraseña.
  constructor(codigo) {
    // Usa un mensaje constante que no puede contener caracteres de la contraseña.
    super('No se obtuvo la contraseña.');
    // Asigna un nombre reconocible para distinguir este error.
    this.name = 'ErrorEntradaOculta';
    // Conserva la categoría fija del fallo.
    this.codigo = codigo;
  }
}

// Ejecuta una acción de limpieza y devuelve si terminó sin lanzar, para que un fallo no impida las siguientes.
function intentar(accion) {
  // Aísla la acción.
  try {
    // Ejecuta la limpieza solicitada.
    accion();
    // Indica que se completó.
    return true;
  } catch { // No conserva el error, que no debe llegar a la salida.
    // Indica que no se completó.
    return false;
  }
}

// Pide la contraseña; los flujos y el emisor de señales se reciben para poder probar con dobles.
export function leerContrasenaOculta({ entrada, salida, mensaje, proceso = process }) {
  // Devuelve una promesa que se cumple con la contraseña o se rechaza con un código fijo.
  return new Promise((resolver, rechazar) => {
    // Exige que ambos flujos se declaren terminal y que exista el control del eco.
    if (!entrada.isTTY || !salida.isTTY || typeof entrada.setRawMode !== 'function') {
      // Rechaza antes de leer: sin terminal, el texto podría verse o venir de un archivo o tubería.
      rechazar(new ErrorEntradaOculta('sin_terminal'));
      // Termina sin registrar escuchas ni cambiar el modo de la entrada.
      return;
    }

    // Acumula los caracteres tecleados.
    let caracteres = [];
    // Evita cerrar dos veces cuando coinciden varios eventos.
    let terminado = false;

    // Cierra la lectura; recibe el código de fallo o null cuando fue correcta.
    function terminar(codigo) {
      // Ignora cualquier llamada posterior a la primera.
      if (terminado) return;
      // Marca la lectura como cerrada.
      terminado = true;
      // Intenta primero restaurar el modo normal, que es la limpieza más importante.
      const restaurada = intentar(() => entrada.setRawMode(false));
      // Deja de recibir teclas.
      intentar(() => entrada.removeListener('data', alRecibir));
      // Retira la escucha del fin de la entrada.
      intentar(() => entrada.removeListener('end', alCerrar));
      // Retira la escucha del cierre de la entrada.
      intentar(() => entrada.removeListener('close', alCerrar));
      // Retira la escucha de errores de la entrada.
      intentar(() => entrada.removeListener('error', alCerrar));
      // Recuerda si la pantalla informó un fallo durante el salto de línea final.
      let salidaFallida = false;
      // Evita resolver o rechazar dos veces.
      let concluida = false;
      // Atiende un error de la pantalla sin conservar ni mostrar su detalle.
      const alFallarSalida = () => {
        // Registra el fallo.
        salidaFallida = true;
        // Entrega el resultado; esta escucha permanece para absorber errores repetidos del flujo averiado.
        concluir();
      };
      // Instala la nueva escucha antes de retirar la anterior, para no dejar la pantalla sin atender.
      intentar(() => salida.on?.('error', alFallarSalida));
      // Retira la escucha de errores usada durante la lectura.
      intentar(() => salida.removeListener?.('error', alCerrar));
      // Retira cada escucha de señal.
      for (const senal of SENALES) intentar(() => proceso.removeListener(senal, alInterrumpir));
      // Retira la restauración programada para la salida del proceso.
      intentar(() => proceso.removeListener('exit', alSalir));
      // Detiene el flujo para que no mantenga abierto el proceso.
      intentar(() => entrada.pause());
      // Une los caracteres solo en el momento de entregarlos.
      const valor = caracteres.join('');
      // Suelta la referencia a la lista; esto no borra la memoria de forma segura.
      caracteres = [];

      // Entrega el resultado una sola vez.
      function concluir() {
        // Ignora llamadas repetidas.
        if (concluida) return;
        // Marca el resultado como entregado.
        concluida = true;
        // Si no se pudo restaurar la terminal, se informa con prioridad.
        if (!restaurada) rechazar(new ErrorEntradaOculta('terminal_no_restaurada'));
        // Si la lectura ya había fallado, usa su código fijo.
        else if (codigo) rechazar(new ErrorEntradaOculta(codigo));
        // Un fallo de la pantalla impide continuar.
        else if (salidaFallida) rechazar(new ErrorEntradaOculta('terminal_fallida'));
        // Una contraseña vacía se rechaza para no intentar la conexión sin ella.
        else if (valor === '') rechazar(new ErrorEntradaOculta('vacia'));
        // En el caso correcto entrega el valor.
        else resolver(valor);
      }

      // Avanza de línea y espera a que el flujo confirme la escritura.
      const escrita = intentar(() => salida.write('\n', (error) => {
        // Un error entregado al retorno se trata igual que el evento error.
        if (error) {
          // Registra el fallo y conserva la escucha para el evento que Node emite después.
          alFallarSalida();
          // No programa la retirada de la escucha.
          return;
        }
        // Espera una vuelta del bucle por si el error se emite justo después del retorno.
        setImmediate(() => {
          // Retira la escucha solo si no hubo fallo; errores posteriores quedan fuera de este módulo.
          if (!salidaFallida) intentar(() => salida.removeListener?.('error', alFallarSalida));
          // Entrega el resultado.
          concluir();
        });
      }));
      // Si write lanzó de inmediato, no habrá retorno que esperar.
      if (!escrita) alFallarSalida();
    }

    // Trata el fin, cierre o error de un flujo como una lectura incompleta.
    function alCerrar() {
      // Finaliza con un código fijo sin examinar lo recibido.
      terminar('entrada_interrumpida');
    }

    // Atiende una señal recibida mientras se pide la contraseña.
    function alInterrumpir() {
      // Restaura la terminal y rechaza como cancelación.
      terminar('cancelada');
    }

    // Restaura el modo si el proceso termina mientras la lectura sigue abierta.
    function alSalir() {
      // En la salida solo caben operaciones síncronas como esta.
      intentar(() => entrada.setRawMode(false));
    }

    // Procesa cada bloque de texto, que puede traer una tecla o un pegado completo.
    function alRecibir(bloque) {
      // Recorre el bloque carácter a carácter respetando los puntos de código Unicode.
      for (const caracter of String(bloque)) {
        // Intro confirma la contraseña.
        if (caracter === '\r' || caracter === '\n') {
          // Finaliza correctamente e ignora lo que venga después.
          terminar(null);
          // Sale del recorrido y de la función.
          return;
        }
        // Ctrl+C y Ctrl+D cancelan, porque en modo sin eco llegan como caracteres.
        if (caracter === '\u0003' || caracter === '\u0004') {
          // Finaliza indicando cancelación.
          terminar('cancelada');
          // Deja de procesar el bloque.
          return;
        }
        // Retroceso borra el último carácter tecleado.
        if (caracter === '\u0008' || caracter === '\u007f') {
          // Elimina un elemento; con la lista vacía no ocurre nada.
          caracteres.pop();
          // Continúa con el siguiente carácter.
          continue;
        }
        // Otros controles, como Escape o flechas, o un exceso de longitud invalidan la lectura.
        if (caracter < ' ' || caracteres.length >= LONGITUD_MAXIMA) {
          // Falla en lugar de usar en silencio una contraseña alterada.
          terminar('entrada_no_valida');
          // Deja de procesar el bloque.
          return;
        }
        // Guarda el carácter válido sin mostrarlo.
        caracteres.push(caracter);
      }
    }

    // Protege la preparación: cualquier operación sobre la terminal puede fallar.
    try {
      // Programa la restauración antes de cambiar el modo.
      proceso.on('exit', alSalir);
      // Escucha cada señal atendible.
      for (const senal of SENALES) proceso.on(senal, alInterrumpir);
      // Escucha los errores asíncronos de la pantalla.
      salida.on?.('error', alCerrar);
      // Escucha el fin de la entrada.
      entrada.on('end', alCerrar);
      // Escucha el cierre de la entrada.
      entrada.on('close', alCerrar);
      // Escucha los errores de la entrada.
      entrada.on('error', alCerrar);
      // Desactiva el eco antes de mostrar el mensaje.
      entrada.setRawMode(true);
      // Interpreta los bytes como UTF-8 para admitir letras como la eñe.
      entrada.setEncoding('utf8');
      // Muestra solo el texto de petición.
      salida.write(mensaje);
      // Escucha las teclas.
      entrada.on('data', alRecibir);
      // Inicia el flujo de lectura.
      entrada.resume();
    } catch { // No conserva el error original.
      // Restaura la terminal y rechaza con un código fijo.
      terminar('terminal_fallida');
    }
  });
}
