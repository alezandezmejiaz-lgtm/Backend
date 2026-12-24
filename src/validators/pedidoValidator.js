// TSK-087 (4.2.2, incremento 2). Validación estructural del cuerpo de E1 POST /api/pedidos (contrato 4.1.3 Rev. 4 §1.3).
// Lista cerrada de campos: cualquier campo no documentado (id_usuario, clave_idempotencia, detalles, total_esperado, precios...) invalida la solicitud completa.
// No verifica el token, no consulta datos y no calcula importes: solo comprueba forma, tipos y rangos.

// Validación del identificador BIGINT expresado como texto.
import { esIdentificadorValido } from '../utils/identificador.js';
// Conversión exacta de importes para validar la forma de total_cotizado.
import { textoACentimos } from '../utils/centimos.js';

// Campos que puede enviar el cliente; la lista es cerrada.
const CAMPOS_PERMITIDOS = ['cotizacion', 'total_cotizado', 'metodo_pago', 'observaciones', 'id_direccion'];
// Campos obligatorios.
const CAMPOS_OBLIGATORIOS = ['cotizacion', 'total_cotizado', 'metodo_pago'];
// Métodos de pago del ENUM aprobado.
const METODOS_PAGO = ['efectivo', 'banca_movil'];
// Longitud máxima de las observaciones (propuesta del contrato, DP-21).
const MAXIMO_OBSERVACIONES = 500;
const MAXIMO_REFERENCIA = 100;
// Caracteres de control Unicode, que no se guardan en datos visibles.
const CARACTER_DE_CONTROL = /\p{Cc}/u;

// Indica si un valor es un objeto literal (el que produce express.json) y no una lista ni otra instancia.
function esObjetoPlano(valor) {
  // Descarta null, primitivos y listas.
  if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) return false;
  // Acepta Object.prototype y también objetos sin prototipo.
  const prototipo = Object.getPrototypeOf(valor);
  // Comprueba el prototipo.
  return prototipo === Object.prototype || prototipo === null;
}

// Recibe el cuerpo sin confiar en él; devuelve una copia validada o null, sin explicar con datos el rechazo.
export function validarPedido(entrada, { multipart = false } = {}) {
  // Un getter o Proxy hostil puede lanzar al inspeccionarse; cualquier fallo equivale a entrada inválida.
  try {
    // El cuerpo debe ser un objeto literal.
    if (!esObjetoPlano(entrada)) return null;
    // Incluye propiedades no enumerables y símbolos, para que ningún campo adicional pase inadvertido.
    const claves = Reflect.ownKeys(entrada);
    // Todos los campos obligatorios deben existir como propiedades propias.
    if (!CAMPOS_OBLIGATORIOS.every((campo) => claves.includes(campo))) return null;
    // Ninguna clave puede quedar fuera de la lista cerrada.
    if (!claves.every((clave) => CAMPOS_PERMITIDOS.includes(clave) || (multipart && clave === 'referencia'))) return null;
    // Lee cada campo una sola vez para validar y copiar el mismo valor.
    const { cotizacion, total_cotizado, metodo_pago, observaciones, id_direccion, referencia } = entrada;
    // El token solo debe ser una cadena aquí; su validez la decide el servicio con 422.
    if (typeof cotizacion !== 'string') return null;
    // El total aceptado debe ser un importe en texto.
    if (typeof total_cotizado !== 'string' || textoACentimos(total_cotizado) === null) return null;
    // El método de pago debe ser uno del ENUM.
    if (typeof metodo_pago !== 'string' || !METODOS_PAGO.includes(metodo_pago)) return null;
    // Prepara la copia validada.
    const copia = { cotizacion, total_cotizado, metodo_pago, observaciones: null };
    if (multipart) {
      if (metodo_pago === 'banca_movil') {
        if (typeof referencia !== 'string' || !referencia.isWellFormed() || CARACTER_DE_CONTROL.test(referencia) || referencia.trim() === '' || [...referencia.trim()].length > MAXIMO_REFERENCIA) return null;
        copia.referencia = referencia.trim();
      } else if (claves.includes('referencia')) return null;
    }
    // Las observaciones son opcionales.
    if (claves.includes('observaciones')) {
      // Deben ser texto bien formado, sin caracteres de control y de hasta 500 caracteres.
      if (typeof observaciones !== 'string' || !observaciones.isWellFormed() || CARACTER_DE_CONTROL.test(observaciones) || [...observaciones].length > MAXIMO_OBSERVACIONES) return null;
      // Un texto en blanco se normaliza a null; el resto se recorta.
      copia.observaciones = observaciones.trim() === '' ? null : observaciones.trim();
    }
    // La dirección es opcional y debe ser un identificador canónico; su coherencia con la cotización la decide el servicio.
    if (claves.includes('id_direccion')) {
      // Rechaza cualquier forma que no sea un identificador BIGINT en texto.
      if (!esIdentificadorValido(id_direccion)) return null;
      // Conserva la dirección validada.
      copia.id_direccion = id_direccion;
    }
    // Entrega la copia, desvinculada del objeto recibido.
    return copia;
  } catch { // No conserva el error, que podría contener datos de la entrada.
    // Lo que no puede inspeccionarse se rechaza.
    return null;
  }
}
