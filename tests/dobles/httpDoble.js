// TSK-045 (paso 6). Dobles de router, respuesta y política. No son Express ni imitan todo su comportamiento.
// Los status y nombres de campos son sintéticos a propósito: no representan ningún contrato aprobado ni candidato.

// Status inventados para las pruebas, uno distinto por resultado.
export const ESTADOS_SINTETICOS = Object.freeze({
  // Status ficticio que identifica en las pruebas un acceso aceptado.
  aceptado: 299,
  // Status ficticio para credenciales o cuenta no aceptadas.
  rechazado: 491,
  // Valor del escenario para una entrada que no cumple la estructura esperada.
  entrada_invalida: 492,
  // Valor del escenario para el límite de intentos ya consumido.
  limitado: 493,
  // Valor del escenario para un servicio que no puede decidir con seguridad.
  no_disponible: 594
});

// Ruta inventada para las pruebas.
export const RUTA_SINTETICA = '/ruta-sintetica';

// Texto con la forma de tres segmentos de un JWT; no es un token firmado ni un secreto.
export const CREDENCIAL_CON_FORMA = 'cabecera-sintetica.carga-sintetica.firma-sintetica';

// Construye una política completa y permite sustituir reglas concretas.
export function crearPoliticaSintetica(cambios = {}) {
  // Fabrica la regla constante de una denegación.
  const denegacion = (resultado) => ({
    // Status sintético del resultado.
    estado: ESTADOS_SINTETICOS[resultado],
    // Cuerpo constante que solo nombra la categoría.
    cuerpo: { marca: resultado }
  });
  // Devuelve una regla por cada resultado.
  return {
    // El éxito referencia los datos permitidos bajo nombres ficticios.
    aceptado: {
      // Status sintético de éxito.
      estado: ESTADOS_SINTETICOS.aceptado,
      // Plantilla anidada de referencias.
      cuerpo: {
        // Ubicación ficticia de la credencial.
        credencialSintetica: 'credencial',
        // Agrupación ficticia de la identidad.
        usuarioSintetico: {
          // Nombre ficticio del identificador.
          idSintetico: 'id_usuario',
          // Nombre ficticio del rol.
          rolSintetico: 'rol'
        }
      }
    },
    // Regla constante para credenciales o cuenta no aceptadas.
    rechazado: denegacion('rechazado'),
    // Valor del escenario para una entrada que no cumple la estructura esperada.
    entrada_invalida: denegacion('entrada_invalida'),
    // Valor del escenario para el límite de intentos ya consumido.
    limitado: denegacion('limitado'),
    // Valor del escenario para un servicio que no puede decidir con seguridad.
    no_disponible: denegacion('no_disponible'),
    // Aplica las reglas alternativas de cada escenario.
    ...cambios
  };
}

// Marcador ficticio que ningún error, aviso o respuesta debe reproducir.
export const MARCADOR_SENSIBLE = 'MARCADOR-SENSIBLE-FICTICIO';

// Crea el error ficticio que lleva el marcador.
const fallarConMarcador = () => new Error(MARCADOR_SENSIBLE);

// Variantes asíncronas; se fabrican al usarse para que ningún rechazo exista antes de la prueba.
export const FABRICAS_ASINCRONAS = Object.freeze([
  // Promesa nativa rechazada.
  () => Promise.reject(fallarConMarcador()),
  // Promesa nativa que resuelve true, y aun así no debe autorizar.
  () => Promise.resolve(true),
  // Promesa nativa que adopta otra promesa rechazada.
  () => new Promise((resolver) => resolver(Promise.reject(fallarConMarcador()))),
  // Promesa nativa cuya continuación devuelve una promesa rechazada.
  () => Promise.resolve().then(() => Promise.reject(fallarConMarcador())),
  // Thenable que notifica un rechazo mediante su segundo argumento.
  () => ({ then: (resolver, rechazar) => rechazar(fallarConMarcador()) }),
  // Thenable que notifica éxito con true.
  () => ({ then: (resolver) => resolver(true) }),
  // Thenable cuyo propio then es asíncrono y rechaza sin llamar a ningún argumento.
  () => ({ then: async () => { throw fallarConMarcador(); } }),
  // Thenable cuyo then lanza de forma síncrona.
  () => ({ then: () => { throw fallarConMarcador(); } }),
  // Objeto cuyo acceso a then lanza.
  () => Object.defineProperty({}, 'then', { get: () => { throw fallarConMarcador(); } })
]);

// Crea thenables que anidan un rechazo o se resuelven a sí mismos y cuenta si alguien invoca su then.
export function crearThenablesVigilados() {
  // Contador compartido de invocaciones.
  const uso = { invocaciones: 0 };
  // Thenable que, solo si se invoca, crea una promesa rechazada y la entrega como resultado.
  const anidado = {
    // Método que el código bajo prueba no debe llamar.
    then(resolver) {
      // Registra la invocación.
      uso.invocaciones += 1;
      // Anida el rechazo dentro de una resolución aparentemente correcta.
      resolver(Promise.reject(fallarConMarcador()));
    }
  };
  // Thenable que, si se asimila, vuelve a entregarse a sí mismo.
  const ciclico = {
    // Método que el código bajo prueba no debe llamar.
    then(resolver) {
      // Registra la invocación.
      uso.invocaciones += 1;
      // Tope propio de la prueba para que una asimilación indebida termine en vez de colgarse.
      resolver(uso.invocaciones < 50 ? ciclico : undefined);
    }
  };
  // Entrega ambos thenables y su contador.
  return { thenables: [anidado, ciclico], uso };
}

// Ejecuta una acción y cuenta los rechazos que el proceso detecte sin manejar.
export async function contarRechazosSinManejar(accion) {
  // Acumula los avisos del proceso.
  const rechazos = [];
  // Anota cada rechazo no manejado.
  const anotar = (motivo) => rechazos.push(motivo);
  // Empieza a observar antes de ejecutar la acción.
  process.on('unhandledRejection', anotar);
  // Garantiza que la observación se retire aunque la acción falle.
  try {
    // Espera la acción bajo observación.
    await accion();
    // Cede un turno completo para que Node detecte los rechazos pendientes.
    await new Promise((resolver) => setImmediate(resolver));
  } finally { // Se ejecuta tanto si la acción termina como si falla.
    // Retira el observador para no afectar a otras pruebas.
    process.off('unhandledRejection', anotar);
  }
  // Entrega la cantidad observada.
  return rechazos.length;
}

// Crea una respuesta simulada que anota cabeceras, status y cuerpo.
export function crearRespuestaDoble({
  // Nombre del método que debe fallar: set, status o json; null si ninguno.
  falla = null
} = {}) { // Permite pedir una respuesta sana sin opciones.
  // Reúne lo escrito sobre la respuesta.
  const escrito = { cabeceras: {}, estado: null, cuerpos: [] };

  // Provoca el fallo pedido para el método indicado.
  function comprobar(metodo) {
    // Solo falla el método elegido por la prueba.
    if (falla === metodo) {
      // Usa un marcador que no debe propagarse.
      throw new Error('detalle-interno-sintetico');
    }
  }

  // Define los tres métodos que usa el código.
  const res = {
    // Simula la escritura de una cabecera.
    set(nombre, valor) {
      // Aplica el fallo si corresponde.
      comprobar('set');
      // Anota o sustituye la cabecera.
      escrito.cabeceras[nombre] = valor;
      // Devuelve la misma respuesta doble para encadenar status y json.
      return this;
    },
    // Simula la elección del status.
    status(estado) {
      // Aplica el fallo si corresponde.
      comprobar('status');
      // Guarda el status elegido para que la prueba lo compruebe.
      escrito.estado = estado;
      // Devuelve la misma respuesta doble para encadenar status y json.
      return this;
    },
    // Simula el envío del cuerpo.
    json(cuerpo) {
      // Aplica el fallo si corresponde.
      comprobar('json');
      // Anota el cuerpo recibido.
      escrito.cuerpos.push(cuerpo);
      // Devuelve la misma respuesta doble para encadenar status y json.
      return this;
    }
  };
  // Entrega la respuesta y su registro.
  return { res, escrito };
}

// Crea un router simulado que guarda los registros y puede recorrer su cadena en memoria.
export function crearRouterDoble() {
  // Acumula cada registro realizado.
  const registros = [];
  // Fabrica el método de registro para un verbo.
  const registrar = (metodo) => function registrarPasos(ruta, ...pasos) {
    // Guarda el verbo, la ruta, los pasos y el objeto sobre el que se invocó.
    registros.push({ metodo, ruta, pasos, contexto: this });
  };
  // Ofrece los verbos que usan las pruebas.
  const router = {
    // Verbo sin cuerpo, para comprobar que se rechaza.
    get: registrar('get'),
    // Verbo de la lista candidata cuyo registro el doble puede anotar.
    post: registrar('post'),
    // Verbo de la lista candidata cuyo registro el doble puede anotar.
    put: registrar('put'),
    // Verbo de la lista candidata cuyo registro el doble puede anotar.
    patch: registrar('patch')
  };

  // Recorre los pasos del primer registro sin red ni servidor.
  async function ejecutar(req, res) {
    // Acumula los errores entregados a la continuación.
    const errores = [];
    // Toma la cadena registrada.
    const { pasos } = registros[0];
    // Avanza paso a paso mientras cada uno pida continuar.
    for (const paso of pasos) {
      // Indica si el paso pidió seguir.
      let continuar = false;
      // Continuación que recibe cada paso.
      const siguiente = (error) => {
        // Distingue un error de una petición de avance.
        if (error) {
          // Anota el error entregado.
          errores.push(error);
        } else { // Una llamada sin argumento pide continuar.
          // Permite ejecutar el paso siguiente.
          continuar = true;
        }
      };
      // Ejecuta el paso y espera si es asíncrono.
      await paso(req, res, siguiente);
      // Detiene el recorrido si respondió o falló.
      if (!continuar) break;
    }
    // Entrega los errores observados.
    return errores;
  }

  // Entrega el router, los registros y el recorrido.
  return { router, registros, ejecutar };
}
