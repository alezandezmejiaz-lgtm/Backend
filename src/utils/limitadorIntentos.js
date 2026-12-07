// TSK-045 (M2a). Limitador en memoria de un solo proceso: volumen, fallos con reservas y cupos de trabajo.
// Pierde su estado al reiniciar, no coordina varias instancias y no acredita RNF-014 ni RNF-080.

// Importa la validación de lecturas del reloj, compartida con la guarda de solicitud.
import { crearLectorMonotonico } from './guardaSolicitud.js';

// Registro privado de los limitadores creados por este módulo, únicos admitidos por el servicio controlado.
const LIMITADORES_PROPIOS = new WeakSet();

// Indica si el valor es exactamente un limitador propio; copias, herederos y Proxy no lo son.
export const esLimitadorPropio = (valor) => LIMITADORES_PROPIOS.has(valor);

// Nombres de los límites obligatorios; ninguno tiene valor por defecto.
const LIMITES_OBLIGATORIOS = [
  // Duración de la ventana de fallos, en milisegundos.
  'ventanaFallosMs',
  // Fallos más intentos en curso admitidos por origen.
  'maximoFallosPorOrigen',
  // Fallos más intentos en curso admitidos por combinación de cuenta y origen.
  'maximoFallosPorCuentaYOrigen',
  // Duración de la ventana de volumen, en milisegundos.
  'ventanaVolumenMs',
  // Solicitudes de cualquier tipo admitidas por origen en la ventana de volumen.
  'maximoVolumenPorOrigen',
  // Máximo de claves que puede retener cada tabla.
  'maximoClaves',
  // Máximo de trabajos simultáneos con operaciones pendientes.
  'maximoTrabajos',
  // Longitud máxima, en unidades UTF-16, de cada origen o clave de cuenta que se acepta retener.
  'maximoUnidadesClave'
];

// Crea un limitador independiente a partir de un reloj monotónico y de los límites indicados.
export function crearLimitadorIntentos({ ahora, ...limites } = {}) {
  // Comprueba que cada límite sea un entero positivo exacto.
  const limitesValidos = LIMITES_OBLIGATORIOS.every((nombre) => Number.isSafeInteger(limites[nombre]) && limites[nombre] > 0);
  // Impide construir un limitador sin reloj o con algún límite ausente o inválido.
  if (typeof ahora !== 'function' || !limitesValidos) {
    // Mensaje fijo sin valores de configuración.
    throw new TypeError('Parámetros del limitador incompletos.');
  }
  // Extrae los límites de la ventana de fallos.
  const { ventanaFallosMs, maximoFallosPorOrigen, maximoFallosPorCuentaYOrigen } = limites;
  // Extrae los límites de volumen, capacidad de claves y trabajos.
  const { ventanaVolumenMs, maximoVolumenPorOrigen, maximoClaves, maximoTrabajos } = limites;
  // Extrae la longitud máxima de las claves.
  const { maximoUnidadesClave } = limites;
  // Valida el reloj exigiendo que quepa sumar la ventana más larga sin perder precisión.
  const reloj = crearLectorMonotonico(ahora, Math.max(ventanaFallosMs, ventanaVolumenMs));
  // Comprueba longitud en tiempo constante, antes de copiar o almacenar el texto recibido.
  const esClaveAcotada = (valor) => typeof valor === 'string' && valor.length > 0 && valor.length <= maximoUnidadesClave;
  // Asocia cada origen con su conteo de solicitudes y el fin de su ventana.
  const volumen = new Map();
  // Asocia cada clave de presupuesto con sus fallos, intentos en curso y fin de ventana.
  const fallos = new Map();
  // Número de trabajos cuyas operaciones todavía no terminaron.
  let trabajos = 0;

  // Elimina de una tabla solo las entradas vencidas que no tengan intentos en curso.
  function purgar(tabla, instante) {
    // Recorre todas las entradas; Map permite borrar durante su propio recorrido.
    for (const [clave, entrada] of tabla) {
      // Las entradas vigentes o en curso nunca se expulsan, aunque la tabla esté llena.
      if (instante >= entrada.fin && !(entrada.enCurso > 0)) tabla.delete(clave);
    }
  }

  // Cuenta toda solicitud de un origen, antes de saber si su contenido es válido.
  function registrarVolumen(origen) {
    // Un origen ausente o demasiado largo se deniega sin guardar nada.
    if (!esClaveAcotada(origen)) return 'saturado';
    // Toma una sola lectura validada del reloj para toda la operación.
    const instante = reloj.leer();
    // Sin hora fiable se deniega sin modificar contadores.
    if (instante === null) return 'saturado';
    // Busca el conteo existente del origen.
    let entrada = volumen.get(origen);
    // Abre una ventana nueva si el origen no existe o su ventana terminó.
    if (!entrada || instante >= entrada.fin) {
      // Una clave nueva requiere espacio; primero se intenta recuperar entradas vencidas.
      if (!entrada && volumen.size >= maximoClaves) purgar(volumen, instante);
      // Si la tabla sigue llena, deniega al origen nuevo sin expulsar a otros.
      if (!entrada && volumen.size >= maximoClaves) return 'saturado';
      // Inicia el conteo de la nueva ventana.
      entrada = { conteo: 0, fin: instante + ventanaVolumenMs };
      // Guarda o reemplaza la entrada del origen.
      volumen.set(origen, entrada);
    }
    // Al alcanzar el máximo, rechaza sin seguir incrementando.
    if (entrada.conteo >= maximoVolumenPorOrigen) return 'limitado';
    // Registra esta solicitud.
    entrada.conteo += 1;
    // Permite continuar.
    return 'admitido';
  }

  // Reserva presupuestos y un cupo en un único tramo síncrono: o se toma todo o no se toma nada.
  function reservar(origen, cuenta) {
    // Deniega textos ausentes o demasiado largos antes de construir claves compuestas con ellos.
    if (!esClaveAcotada(origen) || !esClaveAcotada(cuenta)) return { estado: 'saturado' };
    // Fija el instante validado de la decisión.
    const instante = reloj.leer();
    // Sin hora fiable no se admite ninguna reserva ni se modifica el estado.
    if (instante === null) return { estado: 'saturado' };
    // Libera entradas vencidas si podrían faltar las dos claves de esta reserva.
    if (fallos.size + 2 > maximoClaves) purgar(fallos, instante);
    // Asocia cada clave con su máximo; JSON.stringify evita colisiones al concatenar textos.
    const presupuestos = [
      // Presupuesto compartido por todas las cuentas intentadas desde el origen.
      [JSON.stringify(['origen', origen]), maximoFallosPorOrigen],
      // Presupuesto de una cuenta concreta desde ese origen.
      [JSON.stringify(['cuenta', cuenta, origen]), maximoFallosPorCuentaYOrigen]
    ];
    // Evalúa ambos presupuestos antes de modificar nada.
    for (const [clave, maximo] of presupuestos) {
      // Recupera el estado actual de la clave.
      const entrada = fallos.get(clave);
      // Los fallos de una ventana vencida ya no cuentan; los intentos en curso siguen contando.
      if (entrada && (instante >= entrada.fin ? 0 : entrada.fallos) + entrada.enCurso >= maximo) return { estado: 'limitado' };
    }
    // Calcula cuántas claves habría que crear.
    const nuevas = presupuestos.filter(([clave]) => !fallos.has(clave)).length;
    // Deniega por capacidad si no quedan cupos o no caben las claves nuevas.
    if (trabajos >= maximoTrabajos || fallos.size + nuevas > maximoClaves) return { estado: 'saturado' };

    // Aplica la reserva en cada presupuesto.
    for (const [clave] of presupuestos) {
      // Reutiliza la entrada o prepara una nueva.
      const entrada = fallos.get(clave) ?? { fallos: 0, enCurso: 0, fin: instante + ventanaFallosMs };
      // Si la ventana venció, reinicia sus fallos y abre otra.
      if (instante >= entrada.fin) Object.assign(entrada, { fallos: 0, fin: instante + ventanaFallosMs });
      // Marca un intento en curso, que consume presupuesto hasta su cierre.
      entrada.enCurso += 1;
      // Conserva la entrada actualizada.
      fallos.set(clave, entrada);
    }
    // Ocupa un cupo de trabajo.
    trabajos += 1;

    // Indica que la contabilidad de esta reserva aún no se cerró.
    let contabilidadAbierta = true;
    // Indica que el cupo de esta reserva sigue ocupado.
    let cupoOcupado = true;

    // Lee el reloj antes de tocar contadores; devuelve si la hora fue válida y la aplicación del cierre.
    function prepararCierre() {
      // Toma la lectura validada, que será null si el reloj falla, retrocede o no es un entero seguro.
      const lectura = reloj.leer();
      // Sin lectura válida cierra con la última hora buena, para no dejar intentos huérfanos ni abrir otra ventana.
      const momento = lectura ?? reloj.ultima();

      // Aplica el cierre una sola vez, contando o no un fallo; solo ejecuta código de este módulo.
      const aplicar = (esFallo) => {
        // Un segundo cierre no modifica contadores, aunque se hubiera preparado antes.
        if (!contabilidadAbierta) return false;
        // Actualiza los dos presupuestos reservados.
        for (const [clave] of presupuestos) {
          // La entrada existe porque purgar no elimina las que tienen intentos en curso.
          const entrada = fallos.get(clave);
          // Un cierre tardío cae en una ventana nueva, sin producir valores negativos.
          if (momento >= entrada.fin) Object.assign(entrada, { fallos: 0, fin: momento + ventanaFallosMs });
          // Retira el intento en curso.
          entrada.enCurso -= 1;
          // Añade el fallo solo cuando corresponde.
          if (esFallo) entrada.fallos += 1;
          // Descarta entradas sin información, para que los accesos correctos no ocupen la tabla.
          if (entrada.fallos === 0 && entrada.enCurso === 0) fallos.delete(clave);
        }
        // Marca el cierre solo cuando ambos presupuestos quedaron actualizados.
        contabilidadAbierta = false;
        // Confirma que este llamante cerró la contabilidad.
        return true;
      };

      // Informa la validez de la hora para que quien entrega pueda denegar, junto con la aplicación inmutable.
      return Object.freeze({ horaValida: lectura !== null, aplicar });
    }

    // Libera el cupo una sola vez; debe llamarse cuando las operaciones hayan terminado de verdad.
    function liberarCupo() {
      // Evita descontar dos veces la misma reserva.
      if (!cupoOcupado) return false;
      // Marca el cupo como devuelto.
      cupoOcupado = false;
      // Reduce el número de trabajos activos.
      trabajos -= 1;
      // Confirma la liberación.
      return true;
    }

    // Entrega la reserva con la contabilidad y el cupo como cierres independientes.
    return {
      // Informa que se admitió el intento.
      estado: 'admitido',
      // Agrupa las operaciones de cierre: preparación separada, atajos para contar o liberar y retorno del cupo.
      reserva: Object.freeze({ prepararCierre, contarFallo: () => prepararCierre().aplicar(true), liberar: () => prepararCierre().aplicar(false), liberarCupo })
    };
  }

  // Reúne las operaciones, el contador de capacidad y la lectura validada que comparte el servicio controlado.
  const limitador = Object.freeze({ registrarVolumen, reservar, trabajosActivos: () => trabajos, leerReloj: () => reloj.leer() });
  // Lo registra como propio.
  LIMITADORES_PROPIOS.add(limitador);
  // Entrega el limitador congelado.
  return limitador;
}
