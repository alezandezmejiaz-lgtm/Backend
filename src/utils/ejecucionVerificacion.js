// TSK-045 (paso 7). Flujo de la verificación y su salida saneada, con dependencias inyectadas para probarlo sin base de datos.

// Importa la composición de los modelos de roles y usuarios.
import { definirModelosCuenta } from '../models/index.js';
// Importa el destino, la restricción de sentencias, las opciones y las comprobaciones.
import { DESTINO, crearControladorRestringido, opcionesSequelize, verificarLectura } from './verificacionLecturaMysql.js';

// Mensajes fijos por causa conocida; un Map evita que nombres como constructor devuelvan propiedades heredadas.
const MENSAJES = new Map([
  // Falta una terminal interactiva.
  ['sin_terminal', 'No hay terminal interactiva. Ejecute el comando directamente en PowerShell, sin tuberías.'],
  // La persona canceló o llegó una señal.
  ['cancelada', 'Lectura cancelada.'],
  // No se tecleó nada.
  ['vacia', 'No se escribió ninguna contraseña.'],
  // Se recibieron controles o demasiado texto.
  ['entrada_no_valida', 'La entrada contiene teclas no admitidas.'],
  // La entrada se cerró antes de terminar.
  ['entrada_interrumpida', 'La entrada se interrumpió.'],
  // Falló una operación de la terminal.
  ['terminal_fallida', 'La terminal falló al pedir la contraseña.'],
  // No se pudo volver al modo normal.
  ['terminal_no_restaurada', 'No se pudo restaurar la terminal. Cierre esta ventana.'],
  // El servidor rechazó la cuenta o la contraseña.
  ['SequelizeAccessDeniedError', 'MySQL rechazó el acceso. No se prueba ninguna otra cuenta.'],
  // No hay servidor escuchando en el destino.
  ['SequelizeConnectionRefusedError', 'No se pudo conectar con MySQL en el puerto local indicado.']
]);

// Mensaje para cualquier causa no reconocida.
const MENSAJE_GENERICO = 'La verificación falló. Se omite el detalle por seguridad.';

// Elige un mensaje fijo a partir del error sin imprimir ninguna de sus propiedades.
export function mensajeSeguro(error) {
  // Protege la lectura, porque un error manipulado podría lanzar al consultar sus propiedades.
  try {
    // Busca por código propio y después por nombre de clase.
    return MENSAJES.get(error?.codigo) ?? MENSAJES.get(error?.name) ?? MENSAJE_GENERICO;
  } catch { // No conserva el fallo secundario.
    // Devuelve el texto genérico.
    return MENSAJE_GENERICO;
  }
}

// Coordina la verificación y devuelve el código de salida: 0 cumple, 1 falla y 2 no se inicia.
export async function ejecutarVerificacion({ env, execArgv, argv, leerContrasena, Sequelize, DataTypes, QueryTypes, controlador, salida, errores }) {
  // Detecta depuración u opciones adicionales que podrían exponer datos internos.
  const depuracion = env.DEBUG || env.NODE_DEBUG || env.NODE_OPTIONS || execArgv.length > 0;
  // Con depuración o argumentos adicionales no se pide la contraseña.
  if (depuracion || argv.length > 2) {
    // Explica la condición sin mostrar ningún valor.
    errores.write('No se ejecuta: quite DEBUG, NODE_DEBUG, NODE_OPTIONS y cualquier opción o argumento.\n');
    // Indica que la verificación no se realizó.
    return 2;
  }

  // Mantiene la instancia accesible para cerrarla al final.
  let sequelize;
  // Recuerda la última fase para ubicar un fallo.
  let fase = 'contraseña';
  // Guarda el código de salida para poder corregirlo si falla el cierre.
  let codigo = 1;
  // Recuerda si algún cierre de conexión informó un fallo.
  let cierreFallido = false;
  // Traduce cualquier error del proceso a un mensaje fijo.
  try {
    // Muestra el destino no secreto.
    salida.write(`Verificación de solo lectura en ${DESTINO.host}:${DESTINO.port}, base ${DESTINO.database}.\n`);
    // Pide la contraseña; si no hay terminal falla antes de crear cualquier conexión.
    const password = await leerContrasena();
    // Marca la preparación del acceso.
    fase = 'preparación';
    // Restringe el controlador y registra los fallos de cierre.
    const restringido = crearControladorRestringido(controlador, { alFallarCierre: () => { cierreFallido = true; } });
    // Crea la instancia; la conexión se abre con la primera consulta.
    sequelize = new Sequelize(opcionesSequelize({ password, controlador: restringido }));
    // Define los modelos sin sincronizar ni migrar.
    const modelos = definirModelosCuenta({ sequelize, DataTypes });
    // Ejecuta las comprobaciones y actualiza la fase mientras avanzan.
    const resultados = await verificarLectura({ sequelize, QueryTypes, modelos, alAvanzar: (nueva) => { fase = nueva; } });
    // Recorre los resultados.
    for (const { nombre, cumple, detalle } of resultados) {
      // Escribe estado, nombre fijo y detalle compuesto con conteos y nombres oficiales.
      salida.write(`${cumple ? 'CUMPLE   ' : 'NO CUMPLE'} ${nombre}${detalle ? ` (${detalle})` : ''}\n`);
    }
    // Cuenta las comprobaciones fallidas.
    const fallidas = resultados.filter((resultado) => !resultado.cumple).length;
    // Escribe el resumen.
    salida.write(`Resultado: ${resultados.length - fallidas} cumplen, ${fallidas} no cumplen.\n`);
    // Declara lo que esta verificación no ejercita.
    salida.write('No verificado: consulta del repositorio de cuentas ni filas de usuarios.\n');
    // Aclara el alcance: la visibilidad depende de los permisos y no se revisa toda la estructura.
    salida.write('Alcance: tablas, columnas y ENUM son solo los visibles para la cuenta; no se descartan objetos ocultos.\n');
    // Enumera lo que no queda garantizado.
    salida.write('No se garantizan claves, índices, CHECK, claves foráneas, valores por defecto ni colaciones.\n');
    // Prevé éxito solo si no falló ninguna; el cierre todavía puede cambiarlo.
    codigo = fallidas === 0 ? 0 : 1;
  } catch (error) { // El error solo sirve para elegir un mensaje fijo.
    // Informa fase y mensaje, nunca el error, la pila ni el SQL.
    errores.write(`NO COMPLETADA en la fase ${fase}: ${mensajeSeguro(error)}\n`);
  } finally { // Se ejecuta con éxito o con fallo.
    // Aísla el cierre para que su error no se imprima.
    try {
      // Cierra la instancia si llegó a crearse.
      await sequelize?.close();
    } catch { // No conserva el detalle del cierre.
      // Registra que el cierre no se confirmó.
      cierreFallido = true;
    }
  }

  // Un cierre no confirmado impide dar la verificación por completada, aunque las comprobaciones cumplieran.
  if (cierreFallido) {
    // Informa con un texto fijo.
    errores.write('NO COMPLETADA en la fase cierre: no se confirmó el cierre de la conexión.\n');
    // Devuelve un código de fallo.
    return 1;
  }
  // Devuelve el resultado de las comprobaciones.
  return codigo;
}
