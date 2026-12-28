// TSK-118 (tareas 1.3.3 y 11.2.3; 11.1.3 OP7, OP8 y sección 4; DEC02), capa services. Recuperación asistida de contraseña.
// OP7: el Administrador, tras verificar presencialmente al titular y reautenticarse, emite un código de un solo uso con vigencia de 900 s.
// OP8: el titular canjea el código y fija su propia contraseña; el Administrador nunca la conoce.
// El código no se guarda: es un HMAC ligado al password_hash vigente. La re-emisión invalida el código anterior mediante la ÚLTIMA fila de auditoría del titular.
// Nunca se registra ni se audita el código, el nonce, la contraseña ni los hashes; el cambio de password_hash invalida las sesiones por la huella «ph» (TSK-114).

// Error con estado HTTP y código fijo, igual que el resto de operaciones administrativas.
import { ErrorAdministracion } from './administracionService.js';
// Valida que un identificador BIGINT llegue como texto canónico.
import { esIdentificadorValido } from '../utils/identificador.js';
// Vigencia, huella del nonce y comparación en tiempo constante de huellas.
import { VIGENCIA_SEGUNDOS, huellaNonce, huellasNonceIguales, normalizarCodigoCorto } from '../utils/codigoRestablecimiento.js';
import { crearIntentosEmision } from '../utils/intentosEmision.js';
// Acciones de auditoría compartidas con el repositorio.
import { ACCION_CANJE, ACCION_EMISION, ACCION_RECHAZO } from '../repositories/restablecimientoRepository.js';

import { createHash } from 'node:crypto';
import { esCorreoValido } from '../validators/registroValidator.js';
import { crearLimiteVentanas } from '../utils/limiteVentanas.js';

const ASUNTO_RECUPERACION = 'Código para restablecer su contraseña - Licorería Junín Currinchero';
const MAXIMO_TAREAS_RECUPERACION = 20;
const MAXIMO_UNIDADES_ORIGEN = 100;
const ORIGEN_DESCONOCIDO = 'origen-desconocido';
const REGLAS_RECUPERACION_CORREO = Object.freeze([Object.freeze({ ventanaSegundos: 900, maximo: 3 }), Object.freeze({ ventanaSegundos: 86400, maximo: 10 })]);
const REGLAS_RECUPERACION_ORIGEN = Object.freeze([Object.freeze({ ventanaSegundos: 3600, maximo: 10 })]);

const textoCorreoRecuperacion = (codigo) => `Licorería Junín Currinchero\n\nSe solicitó restablecer la contraseña de su cuenta.\n\nSu código de recuperación es:\n\n${codigo}\n\nEscríbalo en la aplicación (las letras pueden ir en mayúsculas o minúsculas). Tiene una vigencia de 15 minutos y solo puede usarse una vez. Si solicita otro código, solo el más reciente es válido.\n\nSi usted no lo solicitó, ignore este mensaje: su contraseña actual no cambiará. Nunca comparta este código con nadie.\n`;

const huellaCorreo = (correo) => createHash('sha256').update(correo, 'utf8').digest('hex');

const esEmisionCorta = (emision) => emision !== null && typeof emision === 'object' && typeof emision.id_emision === 'string' && typeof emision.codigo_huella === 'string';

const programarEnSegundoPlano = (tarea) => { setImmediate(tarea); };

const registrarFalloRecuperacion = (motivo) => { console.log(`Recuperacion de contrasena: ${motivo}`); };

// Longitud mínima de la contraseña nueva, en caracteres (igual que el registro).
const MINIMO_CONTRASENA = 8;
// Longitud máxima de la contraseña nueva, en caracteres (igual que el registro).
const MAXIMO_CONTRASENA = 128;
// Tope de usuarios.correo (VARCHAR 150).
const MAXIMO_CORREO = 150;
// Forma provisional del correo, la misma del validador de registro.
const FORMATO_CORREO = /^[^\s@]+@[^\s@]+$/u;
// Rol único al que se emiten códigos y cuyas cuentas pueden canjearlos.
const ROLES_ELEGIBLES = Object.freeze(['Usuario', 'Administrador']);
// Estado que debe tener la cuenta.
const ESTADO_ACTIVO = 'activo';
// Longitud máxima, en unidades UTF-16, que se usa como clave de cuenta en el limitador (el limitador admite hasta 400).
const MAXIMO_CLAVE_LIMITADOR = 300;

// Lee los campos de un cuerpo con lista cerrada; devuelve null si no es un objeto simple con exactamente esas claves propias.
function leerCuerpoCerrado(entrada, campos) {
  // Un getter o Proxy hostil puede lanzar al ser inspeccionado.
  try {
    // Solo un objeto que no sea arreglo puede contener los campos por nombre.
    if (entrada === null || typeof entrada !== 'object' || Array.isArray(entrada)) return null;
    // Incluye propiedades no enumerables y símbolos, para que ningún campo adicional pase inadvertido.
    const claves = Reflect.ownKeys(entrada);
    // La lista debe ser exactamente la esperada: ni faltan ni sobran campos.
    if (claves.length !== campos.length || !campos.every((campo) => claves.includes(campo))) return null;
    // Una sola lectura garantiza que se devuelve el mismo valor que se validó.
    return Object.fromEntries(campos.map((campo) => [campo, entrada[campo]]));
  } catch { // No conserva el error, que podría incluir datos de la entrada.
    // Lo que no puede inspeccionarse se rechaza.
    return null;
  }
}

// TSK-118-C2: mensaje con el que verificarContrasena (hashContrasena.js) lanza un TypeError ante un hash guardado de formato no admitido, antes de ejecutar Argon2id.
const MENSAJE_HASH_NO_ADMITIDO = 'Hash almacenado no admitido.';
// TSK-118-C2: distingue el error de formato de un hash guardado (se respalda con la referencia) de cualquier otro fallo, que es de infraestructura.
const esErrorFormatoHash = (error) => error instanceof TypeError && error.message === MENSAJE_HASH_NO_ADMITIDO;

// Indica si un valor es un texto bien formado (sin sustitutos sueltos) que Argon2id puede procesar sin pérdida.
const esTextoCodificable = (valor) => typeof valor === 'string' && valor.isWellFormed();

// Crea el servicio; todas las dependencias se inyectan y ninguna tiene valor por defecto.
// "cuentaRepository" busca por correo; "identidadRepository" lee el hash del Administrador; "repositorio" es el de restablecimiento.
// TSK-118-C1: "hashReferencia" es un hash Argon2id sin cuenta asociada (patrón de autenticacionService.js) que iguala el trabajo del canje cuando no hay hash propio que comparar.
export function crearRestablecimientoService({ repositorio, cuentaRepository, identidadRepository, enTransaccion, crearAuditoria, verificarContrasena, generarHash, hashReferencia, codigos, limitadorEmision, limitadorReautenticacion, limitadorCanje, ahoraSegundos, enviador, programar = programarEnSegundoPlano, registrarFallo = registrarFalloRecuperacion } = {}) { // El objeto vacío lleva al error de composición.
  // Sin todas las operaciones no se puede garantizar atomicidad, uso único ni límites: no se compone (falla cerrada).
  const completo =
    // Las tres operaciones del repositorio de restablecimiento deben ser funciones: lecturas bloqueadas, última emisión y cambio condicionado.
    ['leerCuentaParaRestablecer', 'leerUltimaEmision', 'actualizarPasswordHash'].every((nombre) => typeof repositorio?.[nombre] === 'function')
    // La búsqueda de cuentas por correo debe ser una función.
    && typeof cuentaRepository?.buscarCuentaPorCorreo === 'function'
    // La lectura del hash del Administrador (reautenticación) debe ser una función.
    && typeof identidadRepository?.buscarHashPorId === 'function'
    // La transacción, la escritura de auditoría, las dos operaciones Argon2id y el reloj deben ser funciones.
    && [enTransaccion, crearAuditoria, verificarContrasena, generarHash, ahoraSegundos].every((operacion) => typeof operacion === 'function')
    // El hash de referencia debe ser un texto con contenido.
    && typeof hashReferencia === 'string' && hashReferencia !== ''
    // El código firmado debe poder emitirse, analizarse y verificarse.
    && ['emitir', 'analizar', 'verificar'].every((nombre) => typeof codigos?.[nombre] === 'function')
    // Los tres limitadores (emisión, reautenticación y canje) deben poder reservar intentos.
    && [limitadorEmision, limitadorReautenticacion, limitadorCanje].every((limitador) => typeof limitador?.reservar === 'function');
  // Un servicio incompleto no se compone.
  if (!completo) throw new TypeError('Dependencias de restablecimiento incompletas.');

  // Instante actual como fecha para las columnas de tiempo.
  const ahoraFecha = () => new Date(ahoraSegundos() * 1000);

  // OP7: emite un código para el titular indicado por el Administrador autenticado y con permiso (la sesión y el permiso los comprueba la ruta).
  async function emitir({ idAdministrador, idUsuario, entrada } = {}) {
    // El actor sale de la sesión y el destinatario de la ruta; ambos deben ser identificadores válidos.
    if (!esIdentificadorValido(idAdministrador) || !esIdentificadorValido(idUsuario)) throw new ErrorAdministracion(400, 'entrada_invalida');
    // Lista cerrada: identidad_verificada debe ser exactamente true y contrasena_actual un texto no vacío, sin recortar ni normalizar.
    const cuerpo = leerCuerpoCerrado(entrada, ['identidad_verificada', 'contrasena_actual']);
    // Cualquier otra forma es entrada inválida.
    if (cuerpo === null || cuerpo.identidad_verificada !== true || typeof cuerpo.contrasena_actual !== 'string' || cuerpo.contrasena_actual === '') throw new ErrorAdministracion(400, 'entrada_invalida');
    // Clave del Administrador para los dos limitadores por cuenta.
    const clave = `admin:${idAdministrador}`;
    // Reserva el cupo de emisión (10 por Administrador cada 15 minutos) antes de cualquier trabajo costoso.
    const emision = limitadorEmision.reservar(clave, 'emision');
    // Superado el límite o saturado el limitador, se rechaza sin trabajo.
    if (emision.estado !== 'admitido') throw new ErrorAdministracion(429, 'demasiadas_solicitudes');
    // Reserva el presupuesto de fallos de reautenticación (5 por Administrador cada 15 minutos).
    const reautenticacion = limitadorReautenticacion.reservar(clave, 'reautenticacion');
    // Si no se admite, devuelve la reserva de emisión y rechaza.
    if (reautenticacion.estado !== 'admitido') {
      // Cierra sin contar la reserva de emisión.
      emision.reserva.liberar();
      // Libera el cupo de trabajo.
      emision.reserva.liberarCupo();
      // Límite de fallos de reautenticación superado.
      throw new ErrorAdministracion(429, 'demasiadas_solicitudes');
    }
    // Garantiza que las dos reservas se cierren siempre.
    try {
      // Lee el hash del Administrador; un fallo de lectura es una indisponibilidad y no una reautenticación incorrecta.
      let hashAdministrador;
      // Protege la lectura, cuyos errores podrían incluir SQL.
      try { hashAdministrador = await identidadRepository.buscarHashPorId(idAdministrador); } catch { throw new ErrorAdministracion(503, 'no_disponible'); }
      // Compara la contraseña con el hash Argon2id; un hash ausente o no admitido equivale a una contraseña incorrecta.
      let correcta = false;
      // Protege la comparación, que lanza ante un hash de formato no admitido.
      try { correcta = typeof hashAdministrador === 'string' && await verificarContrasena(cuerpo.contrasena_actual, hashAdministrador); } catch { correcta = false; }
      // Una contraseña incorrecta cuenta contra el presupuesto de fallos del Administrador.
      if (!correcta) {
        // Suma el fallo.
        reautenticacion.reserva.contarFallo();
        // 403 y no 401, para que el cliente no confunda el fallo con el fin de la sesión.
        throw new ErrorAdministracion(403, 'reautenticacion_invalida');
      }
      // Una reautenticación correcta no cuenta como fallo.
      reautenticacion.reserva.liberar();
      // El Administrador no puede emitir para su propia cuenta.
      if (idAdministrador === idUsuario) throw new ErrorAdministracion(403, 'operacion_sobre_si_mismo');
      // La lectura de la cuenta, la generación del código y la fila de auditoría se confirman juntas o se revierten juntas.
      const emitido = await enTransaccion(async (t) => {
        // Lee y bloquea la cuenta del titular para serializar emisiones y canjes concurrentes.
        const cuenta = await repositorio.leerCuentaParaRestablecer(idUsuario, t);
        // Una cuenta inexistente o que no es de Usuario (otro Administrador) no se distingue una de otra.
        if (cuenta === null || !ROLES_ELEGIBLES.includes(cuenta.rol)) throw new ErrorAdministracion(404, 'no_encontrado');
        // Solo una cuenta activa puede recibir un código.
        if (cuenta.estado !== ESTADO_ACTIVO) throw new ErrorAdministracion(409, 'cuenta_no_apta');
        // Genera el código ligado al hash vigente; el nonce es nuevo en cada emisión, incluso dentro del mismo segundo.
        const generado = codigos.emitir({ idUsuario, passwordHash: cuenta.password_hash });
        // Un unico instante para las columnas de tiempo.
        const fecha = ahoraFecha();
        // Fila de emisión: id_usuario es el TITULAR (columna con índice) para encontrar la última emisión; el actor va en id_registro. Solo la huella del nonce, nunca el código.
        await crearAuditoria({ id_usuario: idUsuario, accion: ACCION_EMISION, entidad: 'usuarios', id_registro: idAdministrador, fecha, detalle: { resultado: 'exito', rol_destino: cuenta.rol, identidad_verificada: true, vigencia_segundos: VIGENCIA_SEGUNDOS, nonce_huella: generado.nonceHuella, exp: generado.exp }, created_at: fecha }, t);
        // El código solo sale de la transacción si la fila quedó escrita.
        return generado;
      });
      // La emisión cuenta contra el límite de 10 por Administrador en 15 minutos.
      emision.reserva.contarFallo();
      // Entrega el código una sola vez, junto con su vigencia.
      return { codigo: emitido.codigo, vigencia_segundos: VIGENCIA_SEGUNDOS, vigente_hasta: new Date(emitido.exp * 1000).toISOString() };
    } catch (error) {
      // Los errores esperados conservan su estado y código.
      if (error instanceof ErrorAdministracion) throw error;
      // Cualquier otro fallo (base, auditoría) se informa sin SQL ni valores y sin entregar el código.
      throw new ErrorAdministracion(503, 'no_disponible');
    } finally {
      // Una emisión no realizada no cuenta; cerrar dos veces no tiene efecto.
      emision.reserva.liberar();
      // Cierra la contabilidad de reautenticación si no se contó un fallo.
      reautenticacion.reserva.liberar();
      // Devuelve el cupo de trabajo de cada reserva.
      emision.reserva.liberarCupo();
      // Devuelve el cupo de trabajo de la reautenticación.
      reautenticacion.reserva.liberarCupo();
    }
  }

  // Deja constancia del rechazo uniforme del canje, sin correo, código ni contraseña; devuelve false si la auditoría falla.
  async function auditarRechazo() {
    // Protege la escritura: su fallo se informa como no disponible.
    try {
      // Una transacción propia con una sola fila.
      await enTransaccion(async (t) => {
        // Un único instante para las columnas de tiempo.
        const fecha = ahoraFecha();
        // Como inicio_sesion_rechazado: sin titular ni detalle más allá del resultado.
        await crearAuditoria({ id_usuario: null, accion: ACCION_RECHAZO, entidad: 'usuarios', id_registro: null, fecha, detalle: { resultado: 'rechazado' }, created_at: fecha }, t);
      });
      // La fila quedó escrita.
      return true;
    } catch { // No conserva el error original.
      // Sin constancia no se confirma el rechazo.
      return false;
    }
  }

  // OP8: canjea el código y fija la contraseña nueva; resuelve con un resultado interno, no con una respuesta HTTP.
  async function restablecer(entrada, origen) {
    // La clave de cuenta del limitador es el correo en minúsculas, acotado; sin correo textual usa un marcador fijo.
    const cuentaLimitador = typeof entrada?.correo === 'string' && entrada.correo !== '' ? entrada.correo.toLowerCase().slice(0, MAXIMO_CLAVE_LIMITADOR) : '-';
    // Reserva un intento por origen y correo antes de cualquier trabajo (RNF-014).
    const { estado, reserva } = limitadorCanje.reservar(origen, cuentaLimitador);
    // Deniega el exceso de intentos o de trabajos simultáneos.
    if (estado !== 'admitido') return { resultado: 'demasiados_intentos' };
    // Garantiza que la reserva se cierre siempre.
    try {
      // Estructura solamente: lista cerrada y los tres campos de tipo texto; no se examina su contenido.
      const cuerpo = leerCuerpoCerrado(entrada, ['correo', 'codigo', 'contrasena_nueva']);
      // Un campo ausente, no listado o no textual es entrada inválida.
      if (cuerpo === null || [cuerpo.correo, cuerpo.codigo, cuerpo.contrasena_nueva].some((valor) => typeof valor !== 'string')) {
        // Todo intento fallido cuenta, sea cual sea la causa.
        reserva.contarFallo();
        // Solo estructura.
        return { resultado: 'entrada_invalida' };
      }
      // Política de contraseña ANTES de verificar el código, sin consumirlo, para no revelar si el código era válido.
      const largo = Array.from(cuerpo.contrasena_nueva).length;
      // De 8 a 128 caracteres bien formados, como el registro; vacía o fuera de política es débil.
      if (!esTextoCodificable(cuerpo.contrasena_nueva) || largo < MINIMO_CONTRASENA || largo > MAXIMO_CONTRASENA) {
        // Cuenta como intento fallido.
        reserva.contarFallo();
        // El código no se consume.
        return { resultado: 'contrasena_debil' };
      }
      // Calcula SIEMPRE el hash Argon2id de la contraseña nueva, fuera de la transacción: es el trabajo del éxito y el de coste equivalente de cualquier rechazo.
      const hashNuevo = await generarHash(cuerpo.contrasena_nueva);
      // Interpreta el código; un código con forma inválida produce null.
      const datos = codigos.analizar(cuerpo.codigo);
      const corto = datos === null && typeof codigos.verificarCorto === 'function' && !/^r1\./iu.test(cuerpo.codigo) ? normalizarCodigoCorto(cuerpo.codigo) : null;
      // Un correo vacío, largo, con forma inválida o mal formado nunca corresponde a una cuenta.
      const correoValido = cuerpo.correo !== '' && esTextoCodificable(cuerpo.correo) && Array.from(cuerpo.correo).length <= MAXIMO_CORREO && FORMATO_CORREO.test(cuerpo.correo);
      // Lee la cuenta por correo (se guarda en minúsculas) solo si el código y el correo tienen forma válida; las lecturas a la base son solo las de cada rama.
      const cuenta = (datos !== null || corto !== null) && correoValido ? await cuentaRepository.buscarCuentaPorCorreo(cuerpo.correo.toLowerCase()) : null;
      // Hash propio utilizable de la cuenta encontrada, si lo hay.
      const hashPropio = typeof cuenta?.password_hash === 'string' && cuenta.password_hash !== '' ? cuenta.password_hash : null;
      // TSK-118-C1: el trabajo costoso que se iguala en TODA rama (éxito o cualquier rechazo) es solo el criptográfico: un hash Argon2id de la contraseña nueva (arriba) y una verificación Argon2id.
      // Contra el hash de la cuenta o, si no existe o no es utilizable, contra el hash de referencia (patrón de autenticacionService.js); su resultado se ignora y nunca autoriza nada.
      // TSK-118-C2: solo un hash propio con formato no admitido (error de formato de hashContrasena.js, que lanza antes de ejecutar Argon2id) admite la comparación de respaldo; cualquier otro fallo es de infraestructura.
      try {
        // Compara contra el hash propio o, sin él, contra la referencia.
        await verificarContrasena(cuerpo.contrasena_nueva, hashPropio ?? hashReferencia);
      } catch (error) { // Se clasifica el error: el formato no admitido del hash propio se respalda; todo lo demás se propaga.
        // Un fallo de infraestructura (o un error de formato del propio hash de referencia) no se oculta: se propaga y la respuesta es 503 sin cambiar el hash ni consumir el código.
        if (hashPropio === null || !esErrorFormatoHash(error)) throw error;
        // Comparación de respaldo contra la referencia para que el trabajo costoso sea el mismo; su resultado se ignora y su propio fallo se propaga como 503.
        await verificarContrasena(cuerpo.contrasena_nueva, hashReferencia);
      }
      // La cuenta debe existir, ser la del código, de rol Usuario y estar activa, y el MAC debe corresponder al hash vigente con la vigencia válida.
      const preaprobado = datos !== null && correoValido && typeof cuenta === 'object' && cuenta !== null && cuenta.id_usuario === datos.idUsuario && ROLES_ELEGIBLES.includes(cuenta.rol) && cuenta.estado === ESTADO_ACTIVO && hashPropio !== null && codigos.verificar({ datos, passwordHash: hashPropio });
      let preaprobadoCorto = false;
      if (corto !== null && correoValido && typeof cuenta === 'object' && cuenta !== null && cuenta.rol === 'Usuario' && cuenta.estado === ESTADO_ACTIVO && hashPropio !== null) {
        const vigente = await repositorio.leerUltimaEmision(cuenta.id_usuario);
        if (esEmisionCorta(vigente) && intentosEmision.reservar(`${huellaCorreo(cuerpo.correo.toLowerCase())}:${vigente.id_emision}`, vigente.exp)) {
          preaprobadoCorto = codigos.verificarCorto({ idUsuario: cuenta.id_usuario, idEmision: vigente.id_emision, exp: vigente.exp, passwordHash: hashPropio, codigo: corto, huella: vigente.codigo_huella });
        }
      }
      // Resultado de la verificación y del cambio: true solo si el canje se confirmó.
      let canjeado = false;
      // Solo un código preaprobado intenta el cambio.
      if (preaprobado) {
        // Comprobación definitiva, cambio condicionado y auditoría en una sola transacción con la fila bloqueada.
        canjeado = await enTransaccion(async (t) => {
          // Relee y bloquea la cuenta: otro canje o emisión concurrente queda serializado.
          const bloqueada = await repositorio.leerCuentaParaRestablecer(datos.idUsuario, t);
          // Repite las comprobaciones con el estado bloqueado; cualquier cambio posterior invalida el código.
          if (bloqueada === null || !ROLES_ELEGIBLES.includes(bloqueada.rol) || bloqueada.estado !== ESTADO_ACTIVO || !codigos.verificar({ datos, passwordHash: bloqueada.password_hash })) return false;
          // Lee la última emisión del titular: solo el código más reciente es válido, incluso dentro del mismo segundo.
          const ultima = await repositorio.leerUltimaEmision(datos.idUsuario, t);
          // Un código cuyo nonce no corresponde a la última emisión fue invalidado por una re-emisión.
          if (ultima === null || !huellasNonceIguales(ultima.nonce_huella, huellaNonce(datos.nonce))) return false;
          // Un unico instante para las columnas de tiempo.
          const fecha = ahoraFecha();
          // Cambio condicionado al hash leído: si otro canje ganó la carrera afecta 0 filas.
          const afectadas = await repositorio.actualizarPasswordHash({ idUsuario: datos.idUsuario, hashAnterior: bloqueada.password_hash, hashNuevo, fecha }, t);
          // Sin fila afectada el canje se rechaza sin escribir nada más.
          if (afectadas !== 1) return false;
          // Constancia del canje: no acredita quién presentó el código y no lleva código, nonce, correo, contraseña ni hash.
          await crearAuditoria({ id_usuario: datos.idUsuario, accion: ACCION_CANJE, entidad: 'usuarios', id_registro: datos.idUsuario, fecha, detalle: { resultado: 'exito' }, created_at: fecha }, t);
          // El cambio y su auditoría se confirman juntos.
          return true;
        });
      } else if (preaprobadoCorto) {
        canjeado = await enTransaccion(async (t) => {
          const bloqueada = await repositorio.leerCuentaParaRestablecer(cuenta.id_usuario, t);
          if (bloqueada === null || bloqueada.rol !== 'Usuario' || bloqueada.estado !== ESTADO_ACTIVO) return false;
          const ultima = await repositorio.leerUltimaEmision(bloqueada.id_usuario, t);
          if (!esEmisionCorta(ultima) || !codigos.verificarCorto({ idUsuario: bloqueada.id_usuario, idEmision: ultima.id_emision, exp: ultima.exp, passwordHash: bloqueada.password_hash, codigo: corto, huella: ultima.codigo_huella })) return false;
          const fecha = ahoraFecha();
          const afectadas = await repositorio.actualizarPasswordHash({ idUsuario: bloqueada.id_usuario, hashAnterior: bloqueada.password_hash, hashNuevo, fecha }, t);
          if (afectadas !== 1) return false;
          await crearAuditoria({ id_usuario: bloqueada.id_usuario, accion: ACCION_CANJE, entidad: 'usuarios', id_registro: bloqueada.id_usuario, fecha, detalle: { resultado: 'exito' }, created_at: fecha }, t);
          return true;
        });
      }
      // Éxito: los éxitos no cuentan contra el limitador.
      if (canjeado) {
        // Cierra la contabilidad sin sumar fallo.
        reserva.liberar();
        // El titular debe iniciar sesión después; no se devuelve credencial.
        return { resultado: 'restablecido' };
      }
      // Cualquier fallo del código es un único rechazo uniforme que cuenta como intento fallido.
      reserva.contarFallo();
      // Deja constancia del rechazo; si la auditoría falla se informa como no disponible.
      return { resultado: await auditarRechazo() ? 'codigo_no_valido' : 'no_disponible' };
    } catch { // No conserva el error original, que podría incluir SQL, el hash o datos personales.
      // Un fallo de infraestructura no cuenta como intento fallido y el código sigue siendo válido hasta su expiración.
      reserva.liberar();
      // Falla cerrada.
      return { resultado: 'no_disponible' };
    } finally {
      // Devuelve el cupo de trabajo.
      reserva.liberarCupo();
    }
  }

  const intentosEmision = crearIntentosEmision({ ahoraSegundos });
  const recuperacionDisponible = typeof enviador?.enviar === 'function' && typeof programar === 'function' && typeof registrarFallo === 'function' && typeof codigos.emitirCorto === 'function' && typeof codigos.verificarCorto === 'function';
  const limiteCorreoRecuperacion = recuperacionDisponible ? crearLimiteVentanas({ ahoraSegundos, reglas: REGLAS_RECUPERACION_CORREO }) : undefined;
  const limiteOrigenRecuperacion = recuperacionDisponible ? crearLimiteVentanas({ ahoraSegundos, reglas: REGLAS_RECUPERACION_ORIGEN }) : undefined;
  let tareasRecuperacion = 0;

  async function emitirYEnviarRecuperacion(correo) {
    if (enviador.configurado !== true) {
      registrarFallo('correo_no_configurado');
      return;
    }
    const cuenta = await cuentaRepository.buscarCuentaPorCorreo(correo);
    if (cuenta === null || typeof cuenta !== 'object' || cuenta.rol !== 'Usuario' || cuenta.estado !== ESTADO_ACTIVO) return;
    const emitido = await enTransaccion(async (t) => {
      const bloqueada = await repositorio.leerCuentaParaRestablecer(cuenta.id_usuario, t);
      if (bloqueada === null || bloqueada.rol !== 'Usuario' || bloqueada.estado !== ESTADO_ACTIVO) return null;
      const generado = codigos.emitirCorto({ idUsuario: bloqueada.id_usuario, passwordHash: bloqueada.password_hash });
      const fecha = ahoraFecha();
      await crearAuditoria({ id_usuario: bloqueada.id_usuario, accion: ACCION_EMISION, entidad: 'usuarios', id_registro: bloqueada.id_usuario, fecha, detalle: { resultado: 'exito', rol_destino: 'Usuario', canal: 'correo', formato: 'corto', vigencia_segundos: VIGENCIA_SEGUNDOS, nonce_huella: generado.nonceHuella, exp: generado.exp, id_emision: generado.idEmision, codigo_huella: generado.codigoHuella }, created_at: fecha }, t);
      return generado;
    });
    if (emitido === null) return;
    try {
      await enviador.enviar({ destino: correo, asunto: ASUNTO_RECUPERACION, texto: textoCorreoRecuperacion(emitido.codigoVisible) });
    } catch {
      registrarFallo('envio_fallido');
    }
  }

  function programarRecuperacion(correo) {
    if (tareasRecuperacion >= MAXIMO_TAREAS_RECUPERACION) {
      registrarFallo('saturado');
      return;
    }
    tareasRecuperacion += 1;
    const tarea = async () => {
      try {
        await emitirYEnviarRecuperacion(correo);
      } catch {
        try { registrarFallo('fallo_interno'); } catch { return; }
      } finally {
        tareasRecuperacion -= 1;
      }
    };
    try {
      programar(tarea);
    } catch {
      tareasRecuperacion -= 1;
    }
  }

  function solicitarRecuperacion(entrada, origen) {
    const cuerpo = leerCuerpoCerrado(entrada, ['correo']);
    if (cuerpo === null || !esCorreoValido(cuerpo.correo)) return { resultado: 'entrada_invalida' };
    const correo = cuerpo.correo.toLowerCase();
    const claveCorreo = huellaCorreo(correo);
    const claveOrigen = typeof origen === 'string' && origen !== '' && origen.length <= MAXIMO_UNIDADES_ORIGEN ? origen : ORIGEN_DESCONOCIDO;
    const porCorreo = limiteCorreoRecuperacion.comprobar(claveCorreo);
    const porOrigen = limiteOrigenRecuperacion.comprobar(claveOrigen);
    if (!porCorreo.admitido || !porOrigen.admitido) {
      return { resultado: 'demasiados_intentos', reintentoSegundos: Math.max(porCorreo.reintentoSegundos ?? 0, porOrigen.reintentoSegundos ?? 0) };
    }
    limiteCorreoRecuperacion.anotar(claveCorreo);
    limiteOrigenRecuperacion.anotar(claveOrigen);
    programarRecuperacion(correo);
    return { resultado: 'aceptada' };
  }

  // El objeto congelado impide sustituir las operaciones por otras que omitan los controles.
  return Object.freeze({ emitir, restablecer, ...(recuperacionDisponible ? { solicitarRecuperacion } : {}) });
}
