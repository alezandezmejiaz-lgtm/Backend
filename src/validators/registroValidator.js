// TSK-045 (paso 8). Validación estructural de la entrada de registro (parte de RF-002, RF-003, RF-005 y RF-014).
// No verifica la mayoría de edad, no registra la aceptación de términos, no consulta datos y no crea cuentas.

// Tope de usuarios.nombre_completo (VARCHAR 150): rechazar aquí evita que la base falle o trunque el nombre.
const MAXIMO_NOMBRE = 150;
// Tope de usuarios.correo (VARCHAR 150), el mismo que aplica la validación del inicio de sesión.
const MAXIMO_CORREO = 150;
// Tope de usuarios.telefono (VARCHAR 20).
const MAXIMO_TELEFONO = 20;

// Lista cerrada de campos exigidos: los cuatro datos de RF-002 y la casilla de términos de RF-005.
const CAMPOS_OBLIGATORIOS = ['nombre_completo', 'correo', 'telefono', 'contrasena', 'acepta_terminos'];
// Único campo adicional tolerado y no exigido (la columna admite NULL); la fecha declarada no acredita la edad.
// Está aprobada la verificación presencial por personal autorizado sin guardar documentos; siguen pendientes
// su implementación segura, la autenticación del personal, el vínculo con el solicitante y la auditoría.
const CAMPO_OPCIONAL = 'fecha_nacimiento';

// Regla provisional, pendiente de aprobación: texto sin espacios a cada lado de una única arroba.
const FORMATO_CORREO = /^[^\s@]+@[^\s@]+$/u;
// Exige cuatro cifras de año y dos de mes y día; no comprueba todavía que el día exista.
const FORMATO_FECHA = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
// Reconoce caracteres de control Unicode (NUL, saltos, tabuladores) para no guardarlos en datos visibles.
const CARACTER_DE_CONTROL = /\p{Cc}/u;

// Decide si valor puede guardarse en una columna de texto de como máximo "maximo" caracteres.
export function esTextoDeColumna(valor, maximo) {
  // Un carácter ocupa una o dos unidades UTF-16: más del doble no cabe y se descarta sin recorrerlo.
  if (typeof valor !== 'string' || valor.length > maximo * 2) return false;
  // Un sustituto suelto se alteraría al codificar en UTF-8; un control no es un dato legítimo.
  if (!valor.isWellFormed() || CARACTER_DE_CONTROL.test(valor)) return false;
  // Rechaza lo que solo tiene espacios y cuenta caracteres como VARCHAR; el valor se conserva sin recortar.
  return valor.trim() !== '' && Array.from(valor).length <= maximo;
}

export function esCorreoValido(correo) {
  return esTextoDeColumna(correo, MAXIMO_CORREO) && FORMATO_CORREO.test(correo);
}

// Decide si valor es un día existente del calendario, escrito AAAA-MM-DD, que una columna DATE admite.
function esFechaReal(valor) {
  // Descarta otras formas y años anteriores a 1000, el límite inferior documentado de DATE en MySQL.
  if (typeof valor !== 'string' || !FORMATO_FECHA.test(valor) || valor < '1000') return false;
  // Fija medianoche UTC para que la zona horaria del equipo no cambie el día interpretado.
  const fecha = new Date(`${valor}T00:00:00Z`);
  // Fechas como 30 de febrero resultan inválidas o saltan a otro día; la ida y vuelta lo detecta.
  return !Number.isNaN(fecha.getTime()) && fecha.toISOString().slice(0, 10) === valor;
}

// Recibe el cuerpo de forma desconocida; devuelve una copia validada o null, sin explicar con datos el rechazo.
export function validarRegistro(entrada) {
  // Un getter o Proxy hostil puede lanzar al ser inspeccionado.
  try {
    // Solo un objeto que no sea arreglo puede contener los campos por nombre.
    if (entrada === null || typeof entrada !== 'object' || Array.isArray(entrada)) return null;
    // Incluye propiedades no enumerables y símbolos, para que ningún campo adicional pase inadvertido.
    const claves = Reflect.ownKeys(entrada);
    // Exigir propiedades propias impide completar la solicitud con valores heredados del prototipo.
    if (!CAMPOS_OBLIGATORIOS.every((campo) => claves.includes(campo))) return null;
    // La lista cerrada impide que el cliente proponga rol, id_rol, estado o password_hash (RF-014).
    if (!claves.every((clave) => CAMPOS_OBLIGATORIOS.includes(clave) || clave === CAMPO_OPCIONAL)) return null;
    // Una sola lectura garantiza que se devuelva el mismo valor que se validó.
    const { nombre_completo, correo, telefono, contrasena, acepta_terminos } = entrada;
    // El nombre es obligatorio y debe caber en su columna.
    if (!esTextoDeColumna(nombre_completo, MAXIMO_NOMBRE)) return null;
    // El correo debe caber y tener la forma provisional; no se cambian mayúsculas ni se recortan espacios.
    if (!esTextoDeColumna(correo, MAXIMO_CORREO) || !FORMATO_CORREO.test(correo)) return null;
    // Del teléfono solo se controla la longitud y el contenido visible: su formato no está aprobado.
    if (!esTextoDeColumna(telefono, MAXIMO_TELEFONO)) return null;
    // La contraseña debe poder pasar a Argon2id sin pérdida; no hay mínimo ni máximo aprobados.
    if (typeof contrasena !== 'string' || contrasena === '' || !contrasena.isWellFormed()) return null;
    // Solo el booleano true expresa aceptación; "true" o 1 podrían ser valores no marcados por la persona.
    if (acepta_terminos !== true) return null;
    // La copia desvincula el resultado del objeto recibido; no deja constancia persistida de la aceptación.
    const copia = { nombre_completo, correo, telefono, contrasena, acepta_terminos };
    // La fecha declarada se revisa únicamente cuando el cliente la envía.
    if (claves.includes(CAMPO_OPCIONAL)) {
      // Se lee una vez para validar y copiar el mismo valor.
      const fechaNacimiento = entrada[CAMPO_OPCIONAL];
      // Solo se comprueba que el día exista: ni acredita la edad ni rechaza fechas futuras.
      if (!esFechaReal(fechaNacimiento)) return null;
      // Añade el dato declarado para que pueda persistirse más adelante.
      copia.fecha_nacimiento = fechaNacimiento;
    }
    // Entrega los datos con forma correcta, todavía sin autorizar la creación de la cuenta.
    return copia;
  } catch { // No captura el error, que podría incluir datos personales de la entrada.
    // Lo que no puede inspeccionarse se rechaza.
    return null;
  }
}
