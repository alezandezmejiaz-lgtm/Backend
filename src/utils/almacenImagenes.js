// Guarda fotografias WEBP en una carpeta local propia del Backend.
// Operaciones de archivo asincronas.
import { mkdir, unlink, writeFile } from 'node:fs/promises';
// Genera nombres no adivinables.
import { randomUUID } from 'node:crypto';
// Une rutas de forma segura.
import { join } from 'node:path';

// Tamano maximo admitido por fotografia: 500 KB.
export const MAXIMO_BYTES_IMAGEN = 500 * 1024;
// Forma unica de los nombres generados; impide rutas arbitrarias.
export const NOMBRE_IMAGEN = /^[0-9a-f-]{36}\.webp$/;

// Convierte el texto base64 en bytes solo si es un WEBP dentro del limite.
export function decodificarWebp(base64) {
  // Rechaza tipos, tamanos o caracteres que no correspondan a base64.
  if (typeof base64 !== 'string' || base64.length > MAXIMO_BYTES_IMAGEN * 2 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
  // Decodifica el contenido.
  const bytes = Buffer.from(base64, 'base64');
  // Comprueba tamano y la firma del formato (RIFF....WEBP), no la extension declarada.
  const valido = bytes.length > 12 && bytes.length <= MAXIMO_BYTES_IMAGEN && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
  // Devuelve los bytes o nada.
  return valido ? bytes : null;
}

// Crea el almacen sobre la carpeta indicada.
export function crearAlmacenImagenes(carpeta) {
  // Escribe los bytes y devuelve el nombre generado.
  async function guardar(bytes) {
    // Crea la carpeta si falta.
    await mkdir(carpeta, { recursive: true });
    // El nombre lo decide el servidor, nunca el cliente.
    const nombre = `${randomUUID()}.webp`;
    // Escribe sin sobrescribir archivos existentes.
    await writeFile(join(carpeta, nombre), bytes, { flag: 'wx' });
    // Entrega el nombre.
    return nombre;
  }
  // Retira el archivo recien creado cuando la transaccion falla.
  const descartar = (nombre) => unlink(join(carpeta, nombre)).catch(() => {});
  // Expone las operaciones y la carpeta para servirla.
  return Object.freeze({ guardar, descartar, carpeta });
}
