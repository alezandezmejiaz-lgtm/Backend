// TSK-045 (M2a), capa services. Aplica límites, plazo, cancelación y cupo alrededor de la decisión de M1.
// Sin rutas ni red. No cancela operaciones en curso: solo impide iniciar las siguientes y entregar resultados tardíos.
// Confianza: solo admite limitador y cancelación propios. El reloj debe dar la hora real y no modificar los controles;
// reloj, controles, temporizador y dependencias de acceso son configuración de confianza que no puede verificarse aquí.

// Importa la decisión de acceso y el envío seguro de avisos.
import { crearAutenticacionService, crearAvisoSeguro } from './autenticacionService.js';
// Importa la guarda de solicitud y las operaciones sobre cancelaciones propias.
import { crearGuardaSolicitud, esCancelacionPropia, estaCancelada, observarCancelacion } from '../utils/guardaSolicitud.js';
// Importa la comprobación que solo reconoce limitadores creados por su módulo.
import { esLimitadorPropio } from '../utils/limitadorIntentos.js';
// Importa la validación estructural para no reservar presupuesto a entradas mal formadas.
import { validarCredenciales } from '../validators/credencialesValidator.js';

// Crea el servicio controlado; salvo el receptor de avisos, ningún parámetro tiene valor por defecto.
export function crearAccesoControladoService({
  // Búsqueda de la cuenta por correo.
  buscarCuentaPorCorreo,
  // Comparación de contraseña y hash.
  verificarContrasena,
  // Emisión de la credencial.
  emitirCredencial,
  // Hash sin cuenta asociada.
  hashReferencia,
  // Receptor opcional de códigos internos.
  registrarAviso = () => {},
  // Limitador propio de volumen, fallos y cupos; su reloj es la única fuente de hora del servicio.
  limitador,
  // Función que convierte el correo en la clave de presupuesto de la cuenta.
  claveCorreo,
  // Comprobación síncrona de los controles observables; dependencia de configuración considerada de confianza.
  controlesDisponibles,
  // No admitido: se declara solo para rechazar un reloj distinto del reloj del limitador.
  ahora: relojAjeno,
  // Programa una acción diferida y devuelve la función que la anula.
  programar,
  // Plazo máximo de respuesta en milisegundos.
  plazoMs
} = {}) { // Un objeto vacío permite fallar con el error controlado cuando no hay argumentos.
  // Reúne las funciones de acceso que deben existir.
  const deAcceso = [buscarCuentaPorCorreo, verificarContrasena, emitirCredencial, registrarAviso];
  // Reúne las funciones de control que deben existir.
  const deControl = [claveCorreo, controlesDisponibles, programar];
  // Detecta cualquier función ausente.
  const faltaFuncion = [...deAcceso, ...deControl].some((funcion) => typeof funcion !== 'function');
  // Detecta un hash de referencia ausente o un plazo inválido.
  const faltaValor = typeof hashReferencia !== 'string' || hashReferencia === '' || !Number.isSafeInteger(plazoMs) || plazoMs <= 0;
  // Detecta un limitador que no sea propio o un reloj adicional, que romperían las garantías de cierre y coherencia.
  const fueraDeConfianza = !esLimitadorPropio(limitador) || relojAjeno !== undefined;
  // Impide construir el servicio con garantías incompletas.
  if (faltaFuncion || faltaValor || fueraDeConfianza) {
    // Mensaje fijo sin valores recibidos.
    throw new TypeError('Dependencias del acceso controlado incompletas.');
  }
  // Prepara el envío seguro de avisos.
  const avisar = crearAvisoSeguro(registrarAviso);

  // Confirma que los controles observables están disponibles.
  function controlesActivos() {
    // Un error de la comprobación no debe interpretarse como disponibilidad.
    try {
      // Solo el booleano true permite continuar.
      return controlesDisponibles() === true;
    } catch { // No conserva el error de la comprobación.
      // Deniega ante la duda.
      return false;
    }
  }

  // Ejecuta la decisión ya admitida y resuelve una sola vez, a tiempo o con denegación.
  function ejecutarProtegido(credenciales, reserva, guarda, cancelacion) {
    // Crea la respuesta, que puede resolverse antes de que terminen las operaciones subyacentes.
    return new Promise((resolver) => {
      // Indica que la guarda impidió iniciar alguna operación.
      let bloqueada = false;
      // Guardará la función que anula el temporizador del plazo.
      let anularPlazo;
      // Retirará la observación de la cancelación; hasta registrarla no hace nada.
      let dejarDeObservar = () => {};

      // Anula el temporizador y retira la observación; devuelve false si el anulador inyectado falló.
      function retirarVigilancia() {
        // Supone una retirada completa mientras no ocurra un error.
        let completa = true;
        // Aísla el anulador inyectado, para que su fallo no impida retirar la observación.
        try {
          // Anula el temporizador si llegó a programarse.
          anularPlazo?.();
        } catch { // No conserva el error del anulador.
          // Recuerda que la retirada quedó incompleta.
          completa = false;
        }
        // Retira la reacción mediante código propio del módulo de cancelación.
        dejarDeObservar();
        // Informa el resultado.
        return completa;
      }

      // Cierra la solicitud una sola vez. La guarda se cierra primero y no vuelve a abrirse.
      function finalizar(salida, esFallo) {
        // Si otro desenlace llegó antes, o esta llamada es reentrante desde el propio cierre, no hace nada.
        if (!guarda.cerrar()) return false;
        // Ejecuta primero el anulador inyectado, que podría avanzar el reloj o cancelar.
        const retirada = retirarVigilancia();
        // Prepara la contabilidad antes de la revisión final, porque lee el reloj inyectado.
        const preparado = reserva.prepararCierre();
        // El cierre es íntegro solo si se retiró la vigilancia y el limitador obtuvo una hora válida.
        const integro = retirada && preparado.horaValida;
        // Guardará el motivo observado en la revisión final.
        let tardio;
        // Defensa para no dejar la respuesta sin resolver ante un fallo inesperado.
        try {
          // PUNTO DE LINEALIZACIÓN: revisa controles, reloj y cancelación propia; tras la lectura del reloj solo corre código de estos módulos.
          tardio = guarda.motivoDeBloqueo();
        } catch { // Si no puede revisarse, se trata como controles no disponibles.
          // Deniega ante la duda.
          tardio = 'controles';
        }
        // Determina si hubo cancelación o pérdida de controles, que invalidan cualquier decisión.
        const invalidada = tardio === 'cancelada' || tardio === 'controles';
        // Parte de la salida calculada antes del cierre.
        let entregada = salida;
        // Una cancelación observada siempre cuenta como fallo.
        let contar = esFallo || tardio === 'cancelada';
        // Una aceptación que ya no está vigente nunca entrega la credencial.
        if (salida.resultado === 'aceptado' && tardio !== null) {
          // Por plazo se presenta como rechazo, igual que una contraseña errónea; en otro caso, como indisponibilidad.
          entregada = { resultado: invalidada ? 'no_disponible' : 'rechazado' };
          // El intento sin resultado utilizable cuenta.
          contar = true;
        } else if (salida.resultado === 'rechazado' && invalidada) { // Iguala el rechazo con la aceptación invalidada.
          // Cancelación y controles producen la misma salida con contraseña correcta o errónea.
          entregada = { resultado: 'no_disponible' };
        }
        // Un cierre incompleto, o con hora no válida al contabilizar, se resuelve igual sean o no correctas las credenciales.
        if (!integro) {
          // No se entrega ninguna credencial ni se indica si la contraseña coincidía.
          entregada = { resultado: 'no_disponible' };
          // Cuenta siempre como fallo, para que el presupuesto disponible después no revele el resultado de las credenciales.
          contar = true;
        }
        // Aplica la contabilidad definitiva con la función del limitador propio; no toca el cupo de trabajo.
        preparado.aplicar(contar);
        // Entrega la única respuesta; cancelaciones o vencimientos posteriores ya no la modifican.
        resolver(entregada);
        // Avisa después de resolver, para que el receptor no pueda intervenir antes de la entrega.
        if (!integro) avisar('cierre_incompleto');
        // Informa que este desenlace fue el efectivo.
        return true;
      }

      // Cierra una solicitud que no puede continuar por cancelación, plazo o controles.
      function interrumpir(motivo) {
        // Consulta hasta dónde llegó la solicitud.
        const fase = guarda.fase();
        // Cuenta toda cancelación y cualquier interrupción posterior al inicio de la comparación.
        const esFallo = motivo === 'cancelada' || fase !== 'admitida';
        // Un plazo agotado durante la emisión equivale a un fallo de emisión y se presenta como rechazo.
        const resultado = motivo === 'plazo' && fase === 'emitiendo' ? 'rechazado' : 'no_disponible';
        // Avisa solo si esta interrupción fue la que cerró la solicitud.
        if (finalizar({ resultado }, esFallo)) avisar(`solicitud_${motivo}`);
      }

      // Procesa el resultado cuando terminan las operaciones subyacentes.
      function completar(salida) {
        // Revisa las condiciones al terminar las operaciones; la revisión definitiva ocurre dentro de finalizar.
        const motivo = guarda.motivoDeBloqueo() ?? (bloqueada ? 'controles' : null);
        // Un resultado tardío o bloqueado nunca se entrega tal como llegó.
        if (motivo !== null) {
          // Cierra según el motivo; no tiene efecto si ya estaba cerrada.
          interrumpir(motivo);
          // Detiene el procesamiento del resultado.
          return;
        }
        // Un acceso aceptado libera presupuesto; un rechazo cuenta; una indisponibilidad cuenta solo si ya se comparaba.
        const esFallo = salida.resultado === 'rechazado' || (salida.resultado === 'no_disponible' && guarda.fase() !== 'admitida');
        // Pasa al cierre, que ejecuta las funciones inyectadas y vuelve a revisar antes de entregar.
        finalizar(salida, esFallo);
      }

      // Sin temporizador utilizable no se garantiza el plazo de respuesta, así que no se inicia trabajo.
      try {
        // Programa el vencimiento; el callback podría ejecutarse antes de que esta llamada retorne.
        const anulador = programar(() => interrumpir('plazo'), plazoMs);
        // Exige poder anular la programación.
        if (typeof anulador !== 'function') throw new TypeError('Temporizador no utilizable.');
        // Conserva el anulador para usarlo en el cierre.
        anularPlazo = anulador;
        // Si la solicitud ya se cerró de forma síncrona no observa; si sigue abierta reaccionará a la cancelación.
        if (guarda.estaAbierta()) dejarDeObservar = observarCancelacion(cancelacion, () => interrumpir('cancelada'));
      } catch { // No conserva el error de programación.
        // No hay operaciones iniciadas, por lo que el cupo puede devolverse.
        reserva.liberarCupo();
        // Cierra sin contar un fallo atribuible a quien solicita y registra el problema si esta rama cerró.
        if (finalizar({ resultado: 'no_disponible' }, false)) avisar('temporizador_no_disponible');
        // Anula también un temporizador cuyo anulador se obtuvo después de un cierre síncrono.
        retirarVigilancia();
        // No continúa.
        return;
      }
      // Guardará la condición que impida iniciar, si la hay.
      let impedimento;
      // La revisión previa no debe rechazar la promesa ni dejar la reserva sin cerrar.
      try {
        // Revisa si la preparación dejó alguna condición que impida iniciar; si ya cerró, no vuelve a consultar.
        impedimento = guarda.estaAbierta() ? guarda.motivoDeBloqueo() : null;
      } catch { // Un fallo inesperado se trata como controles no disponibles.
        // Deniega y permite la limpieza siguiente.
        impedimento = 'controles';
      }
      // No se inicia ninguna operación si ya está cerrada, cancelada, vencida o sin controles.
      if (!guarda.estaAbierta() || impedimento !== null) {
        // Devuelve el cupo, pues no existe ninguna operación en curso.
        reserva.liberarCupo();
        // Cierra según el impedimento si todavía seguía abierta.
        if (impedimento !== null) interrumpir(impedimento);
        // Retira el temporizador y la observación que se hubieran registrado después de un cierre síncrono.
        retirarVigilancia();
        // No continúa.
        return;
      }

      // Compone la decisión de M1 con dependencias protegidas por la guarda de esta solicitud.
      const decision = crearAutenticacionService({
        // La búsqueda se inicia inmediatamente después de la admisión, sin protección adicional.
        buscarCuentaPorCorreo,
        // Conserva el hash de referencia.
        hashReferencia,
        // Omite los avisos causados por el propio bloqueo de la guarda, que no son fallos del proveedor.
        registrarAviso: (codigo) => { if (!bloqueada) avisar(codigo); },
        // Protege el inicio de la comparación.
        verificarContrasena: async (contrasena, hash) => {
          // Un bloqueo previo es permanente; además comprueba la vigencia en el mismo tramo síncrono que la invocación.
          if (bloqueada || !guarda.iniciarComparacion()) {
            // Recuerda que se impidió una operación.
            bloqueada = true;
            // Interrumpe la decisión sin invocar al comparador.
            throw new Error('Solicitud no vigente.');
          }
          // Invoca el comparador real sin ningún await intermedio.
          return verificarContrasena(contrasena, hash);
        },
        // Protege el inicio de la emisión.
        emitirCredencial: async (datos) => {
          // Respeta un bloqueo previo y comprueba la vigencia en el mismo tramo síncrono que la invocación.
          if (bloqueada || !guarda.iniciarEmision()) {
            // Recuerda que se impidió la emisión.
            bloqueada = true;
            // Interrumpe sin solicitar ninguna credencial.
            throw new Error('Solicitud no vigente.');
          }
          // Invoca el emisor real sin ningún await intermedio.
          return emitirCredencial(datos);
        }
      });

      // Inicia la decisión; su promesa termina cuando acaban búsqueda, comparación y emisión iniciadas.
      decision.autenticar(credenciales).then((salida) => {
        // Solo ahora se devuelve el cupo, aunque la respuesta se hubiera entregado antes.
        reserva.liberarCupo();
        // Entrega o descarta el resultado según la vigencia.
        completar(salida);
      }).catch(() => { // Cubre un fallo inesperado al procesar el desenlace, sin conservar el error.
        // Garantiza la devolución del cupo si aún estaba ocupado.
        reserva.liberarCupo();
        // Cierra con indisponibilidad y cuenta de forma conservadora.
        if (finalizar({ resultado: 'no_disponible' }, true)) avisar('desenlace_no_procesado');
      });
    });
  }

  // Admite o deniega un intento; el contexto aporta el origen y, opcionalmente, una cancelación propia.
  async function autenticar(entrada, contexto) {
    // Declara los datos que se obtienen durante las comprobaciones previas.
    let credenciales;
    // Declara la reserva de presupuesto y cupo.
    let reserva;
    // Declara la guarda de la solicitud.
    let guarda;
    // Declara la cancelación recibida.
    let cancelacion;
    // Cualquier fallo de las comprobaciones previas deniega sin iniciar trabajo.
    try {
      // Sin controles observables no se admite ninguna solicitud.
      if (!controlesActivos()) {
        // Registra la causa interna.
        avisar('controles_no_disponibles');
        // Deniega sin tocar contadores.
        return { resultado: 'no_disponible' };
      }
      // Lee el origen; el servicio no decide si esa dirección es confiable.
      const origen = contexto?.origen;
      // Lee una sola vez la cancelación opcional.
      cancelacion = contexto?.cancelacion;
      // Una señal de otro tipo, o una cancelación ajena, no se ignora en silencio: se deniega sin leer sus propiedades.
      if (contexto?.senal !== undefined || (cancelacion !== undefined && !esCancelacionPropia(cancelacion))) {
        // Registra el error de integración sin datos.
        avisar('cancelacion_no_admitida');
        // Deniega antes de reservar o contar.
        return { resultado: 'no_disponible' };
      }
      // Sin origen o con cancelación previa no se crea reserva ni se cuenta.
      if (typeof origen !== 'string' || origen === '' || estaCancelada(cancelacion)) return { resultado: 'no_disponible' };
      // Cuenta el volumen antes de examinar el contenido.
      const volumen = limitador.registrarVolumen(origen);
      // Informa el exceso de solicitudes.
      if (volumen === 'limitado') return { resultado: 'limitado' };
      // Cualquier otra respuesta distinta de la admisión indica falta de capacidad.
      if (volumen !== 'admitido') return { resultado: 'no_disponible' };
      // Valida la estructura y copia los campos.
      credenciales = validarCredenciales(entrada);
      // Una entrada mal formada no consume presupuesto de fallos.
      if (credenciales === null) return { resultado: 'entrada_invalida' };
      // Calcula la clave de presupuesto de la cuenta.
      const clave = claveCorreo(credenciales.correo);
      // Sin una clave utilizable no puede limitarse por cuenta.
      if (typeof clave !== 'string' || clave === '') return { resultado: 'no_disponible' };
      // Crea la guarda antes de reservar, para que un fallo aquí no deje reservas abiertas.
      guarda = crearGuardaSolicitud({ ahora: limitador.leerReloj, plazoMs, controlesDisponibles, cancelacion });
      // Reserva presupuestos y cupo de forma conjunta.
      const admision = limitador.reservar(origen, clave);
      // Informa el presupuesto agotado.
      if (admision.estado === 'limitado') return { resultado: 'limitado' };
      // Deniega por falta de capacidad.
      if (admision.estado !== 'admitido') return { resultado: 'no_disponible' };
      // Conserva la reserva obtenida.
      reserva = admision.reserva;
    } catch { // No conserva el error de las comprobaciones previas.
      // Registra únicamente la categoría.
      avisar('control_previo_fallido');
      // Deniega sin detalle.
      return { resultado: 'no_disponible' };
    }
    // Ejecuta la decisión protegida sin ningún await entre la reserva y su inicio.
    return ejecutarProtegido(credenciales, reserva, guarda, cancelacion);
  }

  // Expone únicamente la operación de autenticación.
  return Object.freeze({ autenticar });
}
