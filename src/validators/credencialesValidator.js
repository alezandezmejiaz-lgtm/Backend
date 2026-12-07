// TSK-045 (M1). Validación estructural de la entrada interna de autenticación (parte estructural de RF-003).
// No recorta, no cambia mayúsculas, no normaliza ni limita la contraseña: esas reglas no están aprobadas.

// Máximo de caracteres de la columna usuarios.correo del SQL aprobado, definida como VARCHAR(150).
export const MAXIMO_CARACTERES_CORREO = 150;

// Nombres exactos de los dos únicos campos que admite la entrada.
const CAMPOS_PERMITIDOS = ['correo', 'contrasena'];

// Recibe una entrada de forma desconocida y devuelve una copia con los dos campos, o null si no es válida.
export function validarCredenciales(entrada) {
  // Protege la inspección: un objeto hostil puede lanzar errores al leer sus propiedades.
  try {
    // Descarta ausencia de valor, valores primitivos y arreglos antes de revisar propiedades.
    if (entrada === null || typeof entrada !== 'object' || Array.isArray(entrada)) return null;
    // Obtiene todas las propiedades propias, también las no enumerables y las identificadas por símbolo.
    const claves = Reflect.ownKeys(entrada);
    // Exige tantas propiedades como campos permitidos, de modo que no se cuelen extras como rol o estado.
    if (claves.length !== CAMPOS_PERMITIDOS.length) return null;
    // Exige que cada campo sea propio del objeto, para no aceptar valores heredados de su prototipo.
    if (!CAMPOS_PERMITIDOS.every((campo) => claves.includes(campo))) return null;
    // Lee cada campo una sola vez, para validar y devolver exactamente el mismo valor.
    const { correo, contrasena } = entrada;
    // El correo debe ser un texto con al menos un carácter.
    if (typeof correo !== 'string' || correo.length === 0) return null;
    // La contraseña debe ser un texto con al menos un carácter; su contenido no se modifica.
    if (typeof contrasena !== 'string' || contrasena.length === 0) return null;
    // Un punto de código ocupa como máximo dos unidades: si se supera el doble, se rechaza sin crear el arreglo.
    if (correo.length > MAXIMO_CARACTERES_CORREO * 2) return null;
    // Cuenta puntos de código, como VARCHAR cuenta caracteres, en vez de unidades UTF-16 de JavaScript.
    if (Array.from(correo).length > MAXIMO_CARACTERES_CORREO) return null;
    // Entrega una copia independiente, que ya no depende del objeto recibido.
    return { correo, contrasena };
  } catch { // Intercepta cualquier fallo de inspección sin conservar el error, que podría contener datos de entrada.
    // La entrada que no puede inspeccionarse se considera no válida.
    return null;
  }
}
