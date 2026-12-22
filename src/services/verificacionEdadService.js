// TSK-116 (DEC03 opcion A, DERCAS 14.2, RF-264), capa services. Verificacion de edad presencial respaldada por auditorias.
// El Administrador comprueba el documento en persona y registra SOLO el resultado: una fila en auditorias sin imagenes, sin tipo ni numero
// de documento y sin fecha de nacimiento. El puerto verificarEdad la consulta y falla cerrado ante cualquier duda.

// Mismo calculo de mayoria de edad que el registro (dia de Ecuador), sin duplicarlo.
import { cumpleEdadMinima } from './registroService.js';
// Error con estado HTTP y codigo fijo, igual que el resto de operaciones administrativas.
import { ErrorAdministracion } from './administracionService.js';
// Comprueba que un identificador BIGINT llegue como texto canonico.
import { esIdentificadorValido } from '../utils/identificador.js';
// Valores compartidos con el repositorio para escribir y consultar la misma fila.
import { ACCION_VERIFICACION_PRESENCIAL, ENTIDAD_VERIFICACION } from '../repositories/edadRepository.js';

// Rol unico que puede ser verificado: la persona que compra.
const ROL_USUARIO = 'Usuario';
// Estado que debe tener la cuenta para que la verificacion valga.
const ESTADO_ACTIVO = 'activo';
// Metodo que reporta el puerto; cumple el formato que exigen los servicios de pedidos.
const METODO_PRESENCIAL = 'presencial';
// Tope de identificadores positivos recordados en memoria.
const MAXIMO_CACHE = 1000;

// Crea el servicio con sus dependencias inyectadas.
// "repositorio" expone buscarUsuarioDestino y existeVerificacionPresencial; "crearAuditoria" inserta en auditorias dentro de una transaccion.
export function crearVerificacionEdadService({ repositorio, enTransaccion, crearAuditoria, ahora = () => Date.now(), maximoCache = MAXIMO_CACHE } = {}) { // El objeto vacio lleva al error de composicion.
  // Sin las tres operaciones no se puede garantizar atomicidad ni consulta: no se compone (falla cerrada).
  if (typeof repositorio?.buscarUsuarioDestino !== 'function' || typeof repositorio?.existeVerificacionPresencial !== 'function' || typeof enTransaccion !== 'function' || typeof crearAuditoria !== 'function') {
    // Mensaje fijo que no incluye ningun valor recibido.
    throw new TypeError('Dependencias de verificacion de edad incompletas.');
  }
  // Titulares cuya fila de verificacion ya se encontro; auditorias no tiene indice por id_registro y la fila nunca se borra, asi que solo se memoriza lo positivo.
  const verificados = new Set();

  // Memoriza un resultado positivo respetando el limite de tamano (se descarta el mas antiguo).
  function recordar(idUsuario) {
    // Con el cupo lleno elimina el identificador insertado primero.
    if (verificados.size >= maximoCache && !verificados.has(idUsuario)) verificados.delete(verificados.values().next().value);
    // Guarda el titular verificado.
    verificados.add(idUsuario);
  }

  // Indica si la cuenta leida puede considerarse verificable: Usuario activo con fecha declarada que cumple la mayoria de edad hoy.
  const cuentaVigente = (usuario) => usuario !== null && usuario.rol === ROL_USUARIO && usuario.estado === ESTADO_ACTIVO && typeof usuario.fecha_nacimiento === 'string' && cumpleEdadMinima(usuario.fecha_nacimiento, ahora());

  // Registra la verificacion presencial hecha por el Administrador; es idempotente (no escribe una segunda fila).
  async function registrarPresencial({ idAdministrador, idUsuario } = {}) {
    // El actor sale de la sesion y el destinatario de la ruta; ambos deben ser identificadores validos.
    if (!esIdentificadorValido(idAdministrador) || !esIdentificadorValido(idUsuario)) throw new ErrorAdministracion(400, 'entrada_invalida');
    // Protege la transaccion: cualquier fallo no esperado se convierte en un 503 sin detalles.
    try {
      // Lectura, comprobaciones y escritura se confirman juntas o se revierten juntas.
      const resultado = await enTransaccion(async (t) => {
        // Lee la cuenta destino bloqueando su fila para que dos verificaciones simultaneas no escriban dos filas.
        const usuario = await repositorio.buscarUsuarioDestino(idUsuario, t);
        // Una cuenta inexistente o que no es de Usuario (por ejemplo un Administrador) no se distingue una de otra.
        if (usuario === null || usuario.rol !== ROL_USUARIO) throw new ErrorAdministracion(404, 'cuenta_no_encontrada');
        // Solo una cuenta activa puede verificarse.
        if (usuario.estado !== ESTADO_ACTIVO) throw new ErrorAdministracion(409, 'cuenta_no_activa');
        // La fecha declarada debe existir y cumplir la mayoria de edad; el calculo es el del registro.
        if (typeof usuario.fecha_nacimiento !== 'string' || !cumpleEdadMinima(usuario.fecha_nacimiento, ahora())) throw new ErrorAdministracion(409, 'edad_no_permitida');
        // Si ya existe la fila no se escribe otra.
        if (await repositorio.existeVerificacionPresencial(idUsuario, t)) {
          // Informa que la verificacion ya estaba registrada.
          return { verificada: true, nueva: false };
        }
        // Un unico instante para las columnas de tiempo.
        const fecha = new Date(ahora());
        // Fila de auditoria: actor = Administrador; el detalle solo lleva resultado y metodo.
        await crearAuditoria({ id_usuario: idAdministrador, accion: ACCION_VERIFICACION_PRESENCIAL, entidad: ENTIDAD_VERIFICACION, id_registro: idUsuario, fecha, detalle: { resultado: 'verificada', metodo: METODO_PRESENCIAL }, created_at: fecha }, t);
        // Informa que se escribio la fila.
        return { verificada: true, nueva: true };
      });
      // La transaccion se confirmo: la fila existe y puede memorizarse como resultado positivo.
      recordar(idUsuario);
      // Entrega el resultado de la transaccion.
      return resultado;
    } catch (error) {
      // Los errores esperados conservan su estado y codigo.
      if (error instanceof ErrorAdministracion) throw error;
      // Cualquier otro fallo se informa sin SQL ni valores.
      throw new ErrorAdministracion(503, 'no_disponible');
    }
  }

  // Puerto que consumen pedidos y confirmacion: {resultado:'verificada', metodo} solo con fila de verificacion y cuenta vigente.
  async function verificarEdad({ idUsuario } = {}) {
    // Un identificador invalido nunca esta verificado.
    if (!esIdentificadorValido(idUsuario)) return { resultado: 'no_verificada' };
    // Protege las lecturas: un fallo de consulta devuelve no_disponible y los pedidos bloquean.
    try {
      // Lee siempre la cuenta (clave primaria): una baja o un cambio de fecha invalida la verificacion aunque exista la fila.
      const usuario = await repositorio.buscarUsuarioDestino(idUsuario);
      // La cuenta debe seguir cumpliendo todas las condiciones.
      if (!cuentaVigente(usuario)) return { resultado: 'no_verificada' };
      // Un resultado positivo ya conocido evita la consulta sin indice a auditorias.
      if (verificados.has(idUsuario)) return { resultado: 'verificada', metodo: METODO_PRESENCIAL };
      // Consulta la fila de verificacion presencial.
      if (!await repositorio.existeVerificacionPresencial(idUsuario)) return { resultado: 'no_verificada' };
      // Memoriza solo el resultado positivo.
      recordar(idUsuario);
      // La cuenta esta verificada.
      return { resultado: 'verificada', metodo: METODO_PRESENCIAL };
    } catch { // No conserva el error original, que podria incluir SQL o datos personales.
      // Falla cerrada: el servicio de pedidos trata este resultado como edad no verificada.
      return { resultado: 'no_disponible' };
    }
  }

  // Objeto congelado: impide sustituir las operaciones por otras que omitan los controles.
  return Object.freeze({ registrarPresencial, verificarEdad });
}
