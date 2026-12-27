import { fileURLToPath } from 'node:url';
import { ErrorCorreo, crearEnviadorCorreo, leerConfiguracionCorreo } from '../src/config/correoConfiguracion.js';
import { esCorreoValido } from '../src/validators/registroValidator.js';

export const ASUNTO_PRUEBA = 'Prueba de correo de Licoreria Junin Currinchero';
export const TEXTO_PRUEBA = 'Mensaje de prueba de Licoreria Junin Currinchero. No requiere respuesta.';

const FORMATO_REMITENTE = /<([^<>\s@]+@[^<>\s@]+)>\s*$/u;

export async function ejecutarCorreoPrueba({ entorno = process.env, argumentos = [], crearTransporte, escribir = console.log } = {}) {
  const configuracion = leerConfiguracionCorreo(entorno);
  if (configuracion === null) {
    escribir('fallo: correo_no_configurado');
    return false;
  }
  const destino = argumentos[0] ?? FORMATO_REMITENTE.exec(configuracion.remitente)?.[1] ?? configuracion.remitente;
  if (!esCorreoValido(destino)) {
    escribir('fallo: destino_invalido');
    return false;
  }
  try {
    await crearEnviadorCorreo({ configuracion, crearTransporte }).enviar({ destino, asunto: ASUNTO_PRUEBA, texto: TEXTO_PRUEBA });
    escribir('enviado');
    return true;
  } catch (error) {
    escribir(`fallo: ${error instanceof ErrorCorreo ? error.codigo : 'envio_fallido'}`);
    return false;
  }
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = (await ejecutarCorreoPrueba({ argumentos: process.argv.slice(2, 3) })) ? 0 : 1;
}
