// TSK-088 (4.2.2, incremento 3). Validación estructural de E8 POST /api/admin/pedidos/:id/confirmacion (contrato 4.1.3 Rev. 4 §1.8 y §3.1).
// El contrato fija «Cuerpo: ninguno»: se acepta la ausencia de cuerpo o un objeto vacío y cualquier campo (incluidos id_usuario, estado, motivo) invalida la solicitud.
// No consulta datos ni decide permisos: solo comprueba la forma del identificador de la ruta y del cuerpo.

// Validación del identificador BIGINT expresado como texto canónico (solo dígitos, hasta 19, sin ceros iniciales).
import { esIdentificadorValido } from '../utils/identificador.js';

// Indica si un valor es un objeto literal (el que produce express.json) y no una lista ni otra instancia.
function esObjetoPlano(valor) {
  // Descarta null, primitivos y listas.
  if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) return false;
  // Acepta Object.prototype y también objetos sin prototipo.
  const prototipo = Object.getPrototypeOf(valor);
  // Comprueba el prototipo.
  return prototipo === Object.prototype || prototipo === null;
}

// Recibe el identificador de la ruta y el cuerpo sin confiar en ellos; devuelve {idPedido} o null, sin explicar con datos el rechazo.
export function validarConfirmacion(idPedido, cuerpo) {
  // Un getter o Proxy hostil puede lanzar al inspeccionarse; cualquier fallo equivale a entrada inválida.
  try {
    // El identificador debe ser un BIGINT canónico en texto.
    if (!esIdentificadorValido(idPedido)) return null;
    // La ausencia de cuerpo es válida (Express lo deja indefinido o vacío según la versión).
    if (cuerpo === undefined) return { idPedido };
    // Si hay cuerpo debe ser un objeto literal.
    if (!esObjetoPlano(cuerpo)) return null;
    // Incluye propiedades no enumerables y símbolos, para que ningún campo adicional pase inadvertido.
    if (Reflect.ownKeys(cuerpo).length > 0) return null;
    // Entrega solo el identificador validado.
    return { idPedido };
  } catch { // No conserva el error, que podría contener datos de la entrada.
    // Lo que no puede inspeccionarse se rechaza.
    return null;
  }
}
