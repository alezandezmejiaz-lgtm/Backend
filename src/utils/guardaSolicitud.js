// TSK-045 (M2a). Lector validado de reloj y guarda de solicitud: indica si puede avanzar según cancelación, plazo y controles.
// Solo observa lo que el propio proceso conoce; no detecta pérdidas de TLS, de proxy ni de protección externa.

// Registro privado de cancelaciones creadas aquí; consultarlo no ejecuta getters, trampas de Proxy ni otro código ajeno.
const CANCELACIONES = new WeakMap();

// Crea una cancelación propia: el futuro llamante la activará, por ejemplo al cerrarse una conexión.
export function crearCancelacion() {
  // Estado inaccesible desde fuera: marca definitiva y funciones que deben reaccionar.
  const estado = { cancelada: false, observadores: new Set() };

  // Activa la cancelación una sola vez y avisa a quienes la observan.
  function cancelar() {
    // Las llamadas repetidas no vuelven a avisar.
    if (estado.cancelada) return;
    // Marca antes de avisar, para que cualquier revisión posterior ya la vea.
    estado.cancelada = true;
    // Copia los observadores porque sus reacciones pueden modificar el conjunto.
    const pendientes = [...estado.observadores];
    // Ninguno volverá a ser llamado.
    estado.observadores.clear();
    // Recorre los observadores registrados.
    for (const observador of pendientes) {
      // Aísla cada reacción para que un fallo no impida las siguientes.
      try {
        // Ejecuta la reacción registrada.
        observador();
      } catch { // El fallo de un observador no altera la marca de cancelación, que ya está fijada.
      }
    }
  }

  // El objeto público solo permite cancelar y no puede modificarse.
  const cancelacion = Object.freeze({ cancelar });
  // Lo reconoce como propio y le asocia su estado.
  CANCELACIONES.set(cancelacion, estado);
  // Entrega la cancelación al llamante.
  return cancelacion;
}

// Indica si el valor es exactamente una cancelación creada por este módulo.
export const esCancelacionPropia = (valor) => CANCELACIONES.has(valor);

// Lee la marca privada; para una ausencia o un valor ajeno devuelve false sin tocar sus propiedades.
export const estaCancelada = (cancelacion) => CANCELACIONES.get(cancelacion)?.cancelada === true;

// Registra una reacción y devuelve la función que la retira.
export function observarCancelacion(cancelacion, observador) {
  // Obtiene el estado solo si la cancelación es propia.
  const estado = CANCELACIONES.get(cancelacion);
  // Sin cancelación, o ya activada, no se registra nada; la activada se detecta al revisar la guarda.
  if (!estado || estado.cancelada) return () => {};
  // Guarda la reacción.
  estado.observadores.add(observador);
  // Permite retirarla al cerrar la solicitud.
  return () => estado.observadores.delete(observador);
}

// Informa cuántas reacciones siguen registradas, para comprobar que no queden huérfanas.
export const contarObservadores = (cancelacion) => CANCELACIONES.get(cancelacion)?.observadores.size ?? 0;

// Envuelve un reloj inyectado y solo entrega milisegundos enteros seguros, no negativos, sin retroceso y con margen para sumar.
export function crearLectorMonotonico(ahora, margenMs) {
  // Última lectura aceptada; empieza en cero, por lo que cualquier valor negativo se rechaza.
  let ultima = 0;

  // Devuelve la lectura actual o null si no puede confiarse en ella; nunca lanza.
  function leer() {
    // Declara la lectura fuera del bloque protegido.
    let lectura;
    // Aísla un reloj que falle.
    try {
      // Consulta el reloj inyectado.
      lectura = ahora();
    } catch { // No conserva el error del reloj.
      // Informa que no hay hora utilizable.
      return null;
    }
    // Exige un entero seguro: excluye otros tipos, NaN, infinitos y fracciones, que podrían redondear un vencimiento.
    if (!Number.isSafeInteger(lectura) || lectura < ultima) return null;
    // Exige que la suma con el margen siga siendo un entero exacto, para no acortar plazos ni ventanas por redondeo.
    if (lectura > Number.MAX_SAFE_INTEGER - margenMs) return null;
    // Acepta y recuerda la lectura para detectar retrocesos posteriores.
    ultima = lectura;
    // Entrega la hora validada.
    return lectura;
  }

  // Expone la lectura y la última hora válida, útil para cerrar contabilidades si el reloj falla.
  return Object.freeze({ leer, ultima: () => ultima });
}

// Crea la guarda de una única solicitud; todos los parámetros se inyectan y no hay valores por defecto.
export function crearGuardaSolicitud({ ahora, plazoMs, controlesDisponibles, cancelacion } = {}) {
  // Exige un reloj monotónico y una comprobación de controles que puedan invocarse.
  const faltaFuncion = typeof ahora !== 'function' || typeof controlesDisponibles !== 'function';
  // Detecta un objeto de cancelación que no fue creado por este módulo, sin leer sus propiedades.
  const cancelacionAjena = cancelacion !== undefined && !esCancelacionPropia(cancelacion);
  // Rechaza la configuración incompleta, una cancelación ajena o un plazo que no sea un entero positivo exacto.
  if (faltaFuncion || cancelacionAjena || !Number.isSafeInteger(plazoMs) || plazoMs <= 0) {
    // Mensaje fijo, sin incluir los valores recibidos.
    throw new TypeError('Parámetros de la guarda incompletos.');
  }
  // Valida las lecturas del reloj durante toda la vida de la solicitud.
  const reloj = crearLectorMonotonico(ahora, plazoMs);
  // Toma la hora inicial; null significa que el reloj no es utilizable.
  const inicio = reloj.leer();
  // Instante de vencimiento; sin hora inicial válida no existe.
  const limite = inicio === null ? null : inicio + plazoMs;
  // Recuerda de forma permanente que el reloj dejó de ser fiable para esta solicitud.
  let relojInvalido = inicio === null;
  // Última fase alcanzada: admitida, comparando o emitiendo; se conserva después del cierre.
  let fase = 'admitida';
  // Marca definitiva de que la solicitud ya obtuvo su desenlace.
  let cerrada = false;

  // Devuelve la razón que impide continuar, o null. Consulta controles, después reloj y por último la cancelación propia.
  // Condición de confianza: el reloj no debe modificar los controles; no puede verificarse en ejecución.
  function motivoDeBloqueo() {
    // Supone que los controles no están disponibles hasta confirmarlo.
    let controlesActivos = false;
    // Protege la consulta de controles, porque no poder comprobarlos equivale a no tenerlos.
    try {
      // Solo el booleano true se admite como confirmación de disponibilidad.
      controlesActivos = controlesDisponibles() === true;
    } catch { // Un fallo de la comprobación deja los controles como no disponibles, sin conservar el error.
      // Mantiene la denegación.
      controlesActivos = false;
    }
    // Lee la hora aunque el temporizador aún no se haya ejecutado, salvo que el reloj ya se haya descartado.
    const instante = relojInvalido ? null : reloj.leer();
    // Una sola lectura inválida descarta el reloj para el resto de la solicitud.
    if (instante === null) relojInvalido = true;
    // Lee la marca privada después de controles y reloj: refleja cancelaciones que estos hayan provocado y no ejecuta código ajeno.
    if (estaCancelada(cancelacion)) return 'cancelada';
    // Sin hora fiable no puede garantizarse el plazo: se trata como un control ausente.
    if (instante === null) return 'controles';
    // El instante límite ya cuenta como vencido.
    if (instante >= limite) return 'plazo';
    // Sin otras causas, decide según los controles.
    return controlesActivos ? null : 'controles';
  }

  // Cambia de fase solo si la solicitud sigue abierta, parte de una fase permitida y no hay bloqueo.
  function avanzar(fasesDeOrigen, faseNueva) {
    // Descarta de entrada una solicitud cerrada o una transición no permitida.
    if (cerrada || !fasesDeOrigen.includes(fase)) return false;
    // Revisa en el mismo tramo síncrono y vuelve a mirar el cierre, que el código inyectado pudo provocar.
    if (motivoDeBloqueo() !== null || cerrada) return false;
    // Registra la nueva fase antes de que quien llama invoque la operación correspondiente.
    fase = faseNueva;
    // Autoriza la invocación inmediata.
    return true;
  }

  // Marca el desenlace y devuelve true solamente a quien lo consigue primero.
  function cerrar() {
    // Un segundo intento de cierre no tiene efecto.
    if (cerrada) return false;
    // Fija el cierre definitivo.
    cerrada = true;
    // Informa que este llamante es el responsable de cerrar la contabilidad.
    return true;
  }

  // Expone operaciones inmutables sin permitir modificar directamente el estado interno.
  return Object.freeze({
    // Permite consultar por qué no puede continuar.
    motivoDeBloqueo,
    // Autoriza comparar desde la admisión o repetir la comparación de respaldo.
    iniciarComparacion: () => avanzar(['admitida', 'comparando'], 'comparando'),
    // Autoriza emitir únicamente después de haber comparado.
    iniciarEmision: () => avanzar(['comparando'], 'emitiendo'),
    // Permite cerrar una sola vez.
    cerrar,
    // Informa si todavía no existe desenlace.
    estaAbierta: () => !cerrada,
    // Informa la última fase alcanzada, necesaria para contabilizar.
    fase: () => fase
  });
}
