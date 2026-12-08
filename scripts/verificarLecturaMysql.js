// TSK-045 (paso 7). Programa que el propietario ejecuta en su terminal privada para verificar la base en solo lectura.
// No lee .env, no recibe la contraseña por argumentos ni variables de entorno y no escribe archivos.

// Importa el controlador MySQL instalado.
import mysql2 from 'mysql2';
// Importa Sequelize, sus tipos de datos y los tipos de consulta.
import { Sequelize, DataTypes, QueryTypes } from 'sequelize';

// Importa la lectura de contraseña sin eco.
import { leerContrasenaOculta } from '../src/utils/entradaOculta.js';
// Importa el flujo con salida saneada.
import { ejecutarVerificacion } from '../src/utils/ejecucionVerificacion.js';

// Escribe un aviso fijo ante un fallo fuera del flujo previsto y termina.
function fallarSinDetalle() {
  // No imprime el error, que podría incluir la configuración de la conexión.
  process.stderr.write('Fallo inesperado. Se omite el detalle por seguridad.\n');
  // Termina con error; la lectura oculta restaura la terminal en el evento exit.
  process.exit(1);
}

// Sustituye la salida por defecto de excepciones no capturadas.
process.on('uncaughtException', fallarSinDetalle);
// Sustituye la salida por defecto de rechazos sin tratar.
process.on('unhandledRejection', fallarSinDetalle);

// Ejecuta el flujo con las dependencias reales y asigna el código de salida.
process.exitCode = await ejecutarVerificacion({
  // Entorno, usado solo para detectar variables de depuración.
  env: process.env,
  // Opciones dadas a Node.
  execArgv: process.execArgv,
  // Argumentos dados al programa.
  argv: process.argv,
  // Lectura sin eco sobre la terminal real.
  leerContrasena: () => leerContrasenaOculta({ entrada: process.stdin, salida: process.stdout, mensaje: 'Contraseña de la cuenta de lectura: ' }),
  // Constructor de Sequelize.
  Sequelize,
  // Tipos de columnas.
  DataTypes,
  // Tipos de consulta.
  QueryTypes,
  // Controlador que se restringirá antes de usarse.
  controlador: mysql2,
  // Salida normal.
  salida: process.stdout,
  // Salida de errores.
  errores: process.stderr
});
