// TSK-045 y TSK-077, capa services. Registro cerrado por defecto; solo la composicion de laboratorio lo habilita.
// La edad es DECLARADA (no verificada) y los terminos no tienen texto aprobado: ambos hechos quedan auditados.
// La verificacion presencial y los terminos versionados siguen pendientes; no es apto para produccion.

// Comprueba la forma de la solicitud (RF-002, RF-003, RF-005 y RF-014) sin consultar ni guardar datos.
import { validarRegistro } from '../validators/registroValidator.js';

// Edad minima exigida para registrarse (DERCAS: mayoria de edad).
const EDAD_MINIMA = 18;
// Longitud minima de la contrasena, en caracteres.
const MINIMO_CONTRASENA = 8;
// Longitud maxima de la contrasena, que tambien acota el trabajo de Argon2id.
const MAXIMO_CONTRASENA = 128;
// Ecuador continental usa UTC-5 todo el anio, sin horario de verano.
const DESFASE_ECUADOR_MS = 5 * 60 * 60 * 1000;

// Indica si la fecha AAAA-MM-DD ya cumplio la edad minima en el dia actual de Ecuador.
// TSK-116: se exporta para que la verificacion de edad presencial aplique exactamente el mismo calculo sin duplicarlo.
export function cumpleEdadMinima(fechaNacimiento, instanteMs) {
  // Obtiene el dia local de Ecuador como texto AAAA-MM-DD.
  const hoy = new Date(instanteMs - DESFASE_ECUADOR_MS).toISOString().slice(0, 10);
  // Calcula la ultima fecha de nacimiento admitida restando los anios al dia actual.
  const limite = `${Number(hoy.slice(0, 4)) - EDAD_MINIMA}${hoy.slice(4)}`;
  // El formato fijo permite comparar fechas como texto.
  return fechaNacimiento <= limite;
}

// Construye el servicio; sin la clave explicita "laboratorio" ninguna dependencia activa la creacion de cuentas.
export function crearRegistroService({ laboratorio } = {}) {
  // Recibe el cuerpo desconocido y el origen, y resuelve con un resultado interno, no con una respuesta HTTP.
  async function registrar(entrada, origen) {
    // Una forma incorrecta, incluido un intento de enviar rol o estado, se informa sin devolver lo recibido.
    const datos = validarRegistro(entrada);
    // Detiene la solicitud mal formada.
    if (datos === null) return { resultado: 'entrada_invalida' };
    // Sin composicion de laboratorio el registro permanece cerrado.
    if (!laboratorio) return { resultado: 'registro_inhabilitado' };
    // La fecha de nacimiento es obligatoria para declarar la edad.
    if (datos.fecha_nacimiento === undefined) return { resultado: 'entrada_invalida' };
    // Rechaza menores de edad y fechas futuras antes de calcular hashes o escribir.
    if (!cumpleEdadMinima(datos.fecha_nacimiento, laboratorio.ahora())) return { resultado: 'edad_no_permitida' };
    // Cuenta caracteres reales y no unidades UTF-16.
    const largo = [...datos.contrasena].length;
    // Exige la longitud acordada en el contrato.
    if (largo < MINIMO_CONTRASENA || largo > MAXIMO_CONTRASENA) return { resultado: 'contrasena_debil' };
    // El correo se guarda y se compara en minusculas.
    const correo = datos.correo.toLowerCase();
    // Reserva un intento por origen y correo antes del trabajo costoso (RNF-014).
    const { estado, reserva } = laboratorio.limitador.reservar(origen, correo);
    // Deniega el exceso de intentos o de trabajos simultaneos.
    if (estado !== 'admitido') return { resultado: 'demasiados_intentos' };
    // Garantiza que la reserva se cierre siempre.
    try {
      // Todo intento valido consume presupuesto, para frenar altas masivas y sondeo de correos.
      reserva.contarFallo();
      // Calcula Argon2id fuera de la transaccion para no mantenerla abierta.
      const password_hash = await laboratorio.generarHash(datos.contrasena);
      // Cuenta y auditoria se confirman juntas o se revierten juntas.
      await laboratorio.enTransaccion(async (transaction) => {
        // Inserta la cuenta; el repositorio fija el rol Usuario.
        const { id_usuario } = await laboratorio.crearUsuario({ nombre_completo: datos.nombre_completo, correo, telefono: datos.telefono, password_hash, fecha_nacimiento: datos.fecha_nacimiento }, { transaction });
        // Un unico instante para las columnas de tiempo de la auditoria.
        const fecha = new Date(laboratorio.ahora());
        // Deja constancia de los limites de la aceptacion y de la edad, sin datos personales.
        await laboratorio.crearAuditoria({ id_usuario, accion: 'registrar_usuario', entidad: 'usuarios', id_registro: id_usuario, fecha, created_at: fecha, detalle: { terminos: 'sin_texto_aprobado', edad: 'declarada' } }, transaction);
        // TSK-116 (DERCAS 14.2): deja constancia del resultado de la comprobacion de edad aceptada en la misma transaccion del alta; el detalle no lleva la fecha de nacimiento.
        await laboratorio.crearAuditoria({ id_usuario, accion: 'verificacion_edad_registro', entidad: 'usuarios', id_registro: id_usuario, fecha, created_at: fecha, detalle: { resultado: 'verificada', metodo: 'fecha_declarada' } }, transaction);
      });
      // La transaccion quedo confirmada.
      return { resultado: 'registrado' };
    } catch (error) {
      // Solo el codigo fijo del repositorio distingue el correo repetido; no se propaga la causa.
      return { resultado: error?.codigo === 'correo_duplicado' ? 'correo_duplicado' : 'no_disponible' };
    } finally {
      // Devuelve el cupo de trabajo.
      reserva.liberarCupo();
    }
  }

  // El objeto congelado impide sustituir la operacion por otra que omita los controles.
  return Object.freeze({ registrar });
}
