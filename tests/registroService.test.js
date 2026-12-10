// TSK-045 y TSK-077. Sin composicion de laboratorio el registro permanece inhabilitado; no usan base de datos ni red.

// Comparaciones estrictas: un resultado con propiedades de más haría fallar la prueba.
import assert from 'node:assert/strict';
// Permite leer el código fuente del servicio para revisar sus dependencias.
import { readFile } from 'node:fs/promises';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Servicio cuya negativa a registrar se verifica.
import { crearRegistroService } from '../src/services/registroService.js';

// Solicitud bien formada con datos inventados, para demostrar que ni siquiera ella crea una cuenta.
const SOLICITUD = Object.freeze({
  // Nombre ficticio.
  nombre_completo: 'Persona Ficticia',
  // Dominio reservado para pruebas.
  correo: 'ficticia@example.test',
  // Teléfono inventado.
  telefono: '0990000000',
  // Marcador que delataría cualquier devolución de la contraseña.
  contrasena: 'MARCADOR-CLAVE',
  // Casilla marcada: aceptarla no deja evidencia ni habilita el registro.
  acepta_terminos: true
});

// El camino de éxito no debe existir.
test('registro servicio: una solicitud válida devuelve solo registro_inhabilitado', async () => {
  // Construye el servicio tal como podría hacerlo la aplicación.
  const servicio = crearRegistroService();
  // Una fecha adulta declarada no debe cambiar la respuesta, porque no acredita la edad.
  for (const solicitud of [SOLICITUD, { ...SOLICITUD, fecha_nacimiento: '1980-01-01' }]) {
    // No hay identificador, estado de éxito ni datos de la persona en el resultado.
    assert.deepEqual(await servicio.registrar(solicitud), { resultado: 'registro_inhabilitado' });
  }
});

// Un llamador no puede reactivar la creación aportando dobles que digan que todo salió bien.
test('registro servicio: dependencias que simulan éxito se ignoran y nunca se invocan', async () => {
  // Contará cualquier invocación indebida.
  let invocaciones = 0;
  // Imita una política o un ejecutor que confirma sin haber hecho nada.
  const complaciente = async () => {
    // Deja rastro de que fue llamado.
    invocaciones += 1;
    // Devuelve la confirmación que antes bastaba para continuar.
    return true;
  };
  // Se entregan los nombres de las dependencias de una orquestación, aunque la fábrica no declare ninguna.
  const servicio = crearRegistroService({ verificarEdad: complaciente, auditarResultadoEdad: complaciente, vincularAuditoriaEdad: complaciente, registrarAceptacionTerminos: complaciente, generarHash: complaciente, crearUsuario: complaciente, ejecutarTransaccion: complaciente });
  // La respuesta sigue siendo la negativa.
  assert.deepEqual(await servicio.registrar(SOLICITUD), { resultado: 'registro_inhabilitado' });
  // Ningún doble llegó a ejecutarse.
  assert.equal(invocaciones, 0);
  // Tampoco puede sustituirse la operación en la instancia ya creada.
  assert.throws(() => { servicio.registrar = complaciente; }, TypeError);
});

// La inhabilitación no elimina el rechazo de solicitudes mal formadas o con privilegios.
test('registro servicio: entradas inválidas u hostiles se rechazan sin devolver sus datos', async () => {
  // Instancia a examinar.
  const servicio = crearRegistroService();
  // Rol enviado, aceptación ausente, valor nulo y objeto que lanza al inspeccionarse.
  const casos = [{ ...SOLICITUD, rol: 'Administrador' }, { ...SOLICITUD, acepta_terminos: false }, null, new Proxy({}, { ownKeys() { throw new Error('MARCADOR-HOSTIL'); } })];
  // Cada caso debe producir exactamente el mismo resultado cerrado.
  for (const caso of casos) assert.deepEqual(await servicio.registrar(caso), { resultado: 'entrada_invalida' });
});

// Guarda textual contra añadidos accidentales de dependencias. Es una comprobación limitada, no un análisis del módulo:
// no interpreta la sintaxis, no sigue las importaciones del validador y no detecta accesos sin esas palabras,
// como globales, eval, Function o process.getBuiltinModule, ni nombres escritos con secuencias de escape.
test('registro servicio: las palabras import, require y from solo aparecen en la línea del validador', async () => {
  // Lee el código fuente del servicio como texto, sin ejecutarlo de nuevo.
  const fuente = await readFile(new URL('../src/services/registroService.js', import.meta.url), 'utf8');
  // Examina línea por línea, admitiendo finales LF o CRLF.
  const lineas = fuente.split(/\r?\n/)
    // Excluye las líneas que son íntegramente un comentario //, cuyo texto puede usar esas palabras.
    .filter((linea) => !linea.trim().startsWith('//'))
    // Conserva las que contienen la palabra: abarca import estático o dinámico, require y reexportaciones con from.
    .filter((linea) => /\b(import|require|from)\b/.test(linea));
  // Cualquier línea adicional, o un cambio en esta, hace fallar la guarda y obliga a revisarla.
  assert.deepEqual(lineas, ["import { validarRegistro } from '../validators/registroValidator.js';"]);
});
