// TSK-045 (M1). Dobles del servicio de autenticación. Todos los valores son ficticios: no hay cuentas ni secretos.

// Correo sintético bajo un dominio reservado para ejemplos.
export const CORREO_SINTETICO = 'persona.sintetica@example.test';
// Texto ficticio que representa lo escrito como contraseña; no pertenece a ninguna cuenta.
export const CONTRASENA_SINTETICA = 'contrasena-sintetica';
// Marcador del hash almacenado; deliberadamente no tiene el formato de un hash real.
export const HASH_SINTETICO = 'hash-ficticio-no-valido';
// Marcador del hash de referencia, distinto del anterior para saber cuál se comparó.
export const HASH_REFERENCIA_SINTETICO = 'hash-referencia-ficticio-no-valido';
// Marcador de la credencial emitida; no es un token firmado.
export const CREDENCIAL_SINTETICA = 'credencial-sintetica';

// Genera una entrada nueva en cada prueba para que no compartan estado.
export function crearEntrada() {
  // Devuelve exactamente los dos campos del contrato interno.
  return { correo: CORREO_SINTETICO, contrasena: CONTRASENA_SINTETICA };
}

// Genera una cuenta simulada y permite sustituir los campos propios de cada escenario.
export function crearCuenta(cambios = {}) {
  // Parte de una cuenta activa con identificador textual y aplica encima los cambios pedidos.
  return { id_usuario: '101', rol: 'Usuario', estado: 'activo', password_hash: HASH_SINTETICO, ...cambios };
}

// Construye las tres operaciones simuladas y registra los argumentos con que se invocan.
export function crearDobles({
  // Respuesta de la búsqueda; null representa un correo inexistente.
  cuenta = crearCuenta(),
  // Respuesta de la comparación; admite valores no booleanos para probar la comprobación estricta.
  coincide = true,
  // Respuesta del emisor de credenciales.
  credencial = CREDENCIAL_SINTETICA,
  // Operación que debe fallar (buscar, verificar o emitir); null si ninguna falla.
  falla = null
} = {}) { // Permite llamar sin opciones para obtener el escenario de acceso correcto.
  // Historial de argumentos por operación, usado para comprobar cuántas veces y cómo se llamó.
  const llamadas = { buscar: [], verificar: [], emitir: [] };

  // Fabrica una operación asíncrona simulada identificada por nombre y con respuesta fija.
  const simular = (nombre, respuesta) => async (...argumentos) => {
    // Anota los argumentos antes de responder o fallar.
    llamadas[nombre].push(argumentos);
    // Provoca el fallo pedido con un texto reconocible, para verificar que no llegue a la salida.
    if (falla === nombre) throw new Error('detalle-interno-sintetico');
    // Devuelve la respuesta configurada sin consultar ningún sistema.
    return respuesta;
  };

  // Reúne las dependencias con los nombres que espera el servicio.
  const dependencias = {
    // Sustituye la consulta de cuentas.
    buscarCuentaPorCorreo: simular('buscar', cuenta),
    // Sustituye la comparación de hash.
    verificarContrasena: simular('verificar', coincide),
    // Sustituye la emisión de la credencial.
    emitirCredencial: simular('emitir', credencial),
    // Aporta el hash ficticio de referencia.
    hashReferencia: HASH_REFERENCIA_SINTETICO
  };

  // Entrega las dependencias y el historial para que cada prueba pueda inspeccionarlo.
  return { dependencias, llamadas };
}
