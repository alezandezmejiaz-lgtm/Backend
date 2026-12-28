// TSK-114. Revocación persistente de sesión: cierre que sobrevive a un reinicio e invalidación por cambio de hash, con dobles en memoria y sin MySQL ni red.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Genera claves sintéticas que nunca se guardan.
import { randomBytes } from 'node:crypto';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';
// Framework HTTP real para el humo de la aplicación compuesta en el bucle local.
import express from 'express';
// Constructor usado para fabricar tokens adversarios.
import { SignJWT } from 'jose/jwt/sign';

// Composición real de la aplicación.
import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
// Repositorio de auditoría bajo prueba (consulta de cierres).
import { crearDatosPruebaRepository } from '../src/repositories/datosPruebaRepository.js';
// Repositorio de identidad bajo prueba (lectura del hash).
import { crearIdentidadRepository, ErrorIdentidadRepository } from '../src/repositories/identidadRepository.js';
// Servicio de autenticación con la huella opcional.
import { crearAutenticacionService } from '../src/services/autenticacionService.js';
// Permisos de carga que exige la sesión administrativa.
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
// Servicios de sesión bajo prueba.
import { crearSesionAdminService } from '../src/services/sesionAdminService.js';
import { crearSesionUsuarioService } from '../src/services/sesionUsuarioService.js';
// Emisor y verificador de credenciales y utilidades de huella.
import { crearCalculadorHuella, crearCredencialJwt, huellasIguales, leerClaveRevocacion, leerClavesJwt } from '../src/utils/credencialJwt.js';
// Hash real para sembrar cuentas ficticias en el humo HTTP.
import { generarHash } from '../src/utils/hashContrasena.js';
// Limitador real de intentos.
import { crearLimitadorIntentos } from '../src/utils/limitadorIntentos.js';
// Apertura del servidor en un puerto efímero permitido.
import { abrirServidorLocal } from './dobles/servidorLocal.js';
// Clave de revocación ficticia y dobles compartidos de hash y cierres.
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

// Instante de época fijo usado como «ahora».
const AHORA = 1_800_000_000;
// Los dos roles que tienen servicio de sesión propio.
const TIPOS = ['Usuario', 'Administrador'];
// Credenciales ficticias de acceso por rol.
const ACCESOS = Object.freeze({ Usuario: { id: '2', correo: 'usuario@example.test', contrasena: 'clave-usuario' }, Administrador: { id: '1', correo: 'admin@example.test', contrasena: 'clave-admin' } });
// Calculador de huellas con la clave ficticia del entorno de pruebas.
const calcularHuella = crearCalculadorHuella(leerClaveRevocacion(ENTORNO_REVOCACION));

// Decodifica la carga de un token como objeto.
const carga = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
// Crea un limitador amplio para no interferir con las pruebas.
const nuevoLimitador = () => crearLimitadorIntentos({ ahora: () => 0, ventanaFallosMs: 1000, maximoFallosPorOrigen: 50, maximoFallosPorCuentaYOrigen: 50, ventanaVolumenMs: 1000, maximoVolumenPorOrigen: 50, maximoClaves: 100, maximoTrabajos: 4, maximoUnidadesClave: 400 });

// Monta repositorios y dobles compartidos; cada llamada a «servicio()» simula un proceso nuevo con los mismos datos persistidos.
function montar(tipo) {
  // Reloj modificable en segundos de época.
  const reloj = { s: AHORA };
  // Cuentas en memoria con hashes ficticios que reconoce el comparador doble.
  const cuentas = [
    // Administrador sembrado.
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: ACCESOS.Administrador.correo, password_hash: `hash:${ACCESOS.Administrador.contrasena}` },
    // Usuario sembrado.
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', correo: ACCESOS.Usuario.correo, password_hash: `hash:${ACCESOS.Usuario.contrasena}` }
  ];
  // Filas de la tabla auditorias, que sobreviven a los «reinicios».
  const auditorias = [];
  // Eventos recibidos por el auditor de sesión.
  const eventos = [];
  // Consultas de cierre recibidas, para comprobar el instante de inicio de la ventana.
  const consultas = [];
  // Interruptores de fallo de cada dependencia.
  const fallos = { cierres: false, hash: false, registro: false };
  // Credencial con clave propia por escenario; sobrevive a los «reinicios» como si la clave fuera compartida.
  const credenciales = crearCredencialJwt({ clave: randomBytes(32), emisor: 'emisor-sintetico', audiencia: `audiencia-${tipo}`, duracionesSegundos: { Usuario: 1800, Administrador: 1800 }, ahoraSegundos: () => reloj.s });
  // Lecturas dobles de identidad y hash.
  const identidadRepository = {
    // Estado y rol vigentes.
    buscarIdentidadPorId: async (id) => { const c = cuentas.find((x) => x.id_usuario === id); return c ? { estado: c.estado, rol: c.rol } : null; },
    // Hash vigente, con interruptor de fallo.
    buscarHashPorId: async (id) => { if (fallos.hash) throw new Error('fallo-sintetico'); return leerHashDoble(cuentas)(id); }
  };
  // Persistencia doble del cierre, con la misma forma que escribe la composición.
  const registrarCierre = async ({ idUsuario, jti }) => {
    // Un fallo de escritura impide confirmar el cierre.
    if (fallos.registro) throw new Error('fallo-sintetico');
    // Inserta la fila exacta que describe el diseño.
    auditorias.push({ id_usuario: idUsuario, accion: 'sesion_cerrada', entidad: 'sesiones', id_registro: null, fecha: new Date(reloj.s * 1000), detalle: { jti }, created_at: new Date(reloj.s * 1000) });
  };
  // Consulta doble del cierre, con interruptor de fallo.
  const existeCierre = async (parametros) => {
    // Anota la consulta recibida.
    consultas.push(parametros);
    // Un fallo de lectura se propaga.
    if (fallos.cierres) throw new Error('fallo-sintetico');
    // Aplica la misma semántica que el repositorio: titular, jti, acción, entidad y fecha >= emisión.
    return buscarCierresDoble(auditorias)({ idUsuario: parametros.idUsuario, jti: parametros.jti, desde: new Date(parametros.desdeSegundos * 1000) });
  };
  // Argumentos comunes del servicio de sesión.
  const argumentos = () => ({
    // Lectura de cuentas por correo.
    cuentaRepository: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    // Lecturas de identidad y hash.
    identidadRepository,
    // Permisos completos del Administrador.
    permisoRepository: { codigosDeRol: async () => PERMISOS_CARGA },
    // Credenciales del escenario.
    credenciales,
    // Limitador nuevo, como en un proceso nuevo.
    limitador: nuevoLimitador(),
    // Auditor de sesión que solo anota lo recibido.
    auditar: async (evento) => { eventos.push(evento); },
    // Comparador doble que reconoce «hash:contraseña».
    verificarContrasena: async (contrasena, hash) => hash === `hash:${contrasena}`,
    // Hash sin cuenta asociada.
    hashReferencia: 'hash:referencia-sin-cuenta',
    // Operaciones de revocación.
    calcularHuella, registrarCierre, existeCierre
  });
  // Crea una instancia nueva del servicio, con la cache en memoria vacía.
  const servicio = (cambios = {}) => (tipo === 'Administrador' ? crearSesionAdminService : crearSesionUsuarioService)({ ...argumentos(), ...cambios });
  // Entrega todo lo necesario para las aserciones.
  // «entrada» contiene exactamente los dos campos que admite el inicio de sesión (el validador rechaza cualquier propiedad adicional como «id»).
  const entrada = { correo: ACCESOS[tipo].correo, contrasena: ACCESOS[tipo].contrasena };
  // Entrega todo lo necesario; «acceso» conserva además el identificador esperado para las aserciones.
  return { reloj, cuentas, auditorias, eventos, consultas, fallos, credenciales, servicio, argumentos, acceso: ACCESOS[tipo], entrada };
}

// Devuelve el estado HTTP que produciría autorizar el token, o 200 si se autoriza.
async function estadoDe(servicio, token) {
  // Un rechazo lleva el estado en el error esperado.
  try {
    // Autoriza la solicitud.
    await servicio.autorizar(token);
    // Autorizada.
    return 200;
  } catch (error) {
    // Estado del error esperado.
    return error.estado;
  }
}

// El cierre se persiste, se aplica en otra instancia y deja una fila sin secretos.
for (const tipo of TIPOS) {
  // Caso por rol.
  test(`${tipo}: el cierre de sesión persiste y sobrevive a un reinicio simulado`, async (t) => {
    // Vigila el registro por consola.
    const consola = t.mock.method(console, 'log', () => {});
    // Monta el escenario.
    const e = montar(tipo);
    // Primera instancia.
    const uno = e.servicio();
    // Dos sesiones del mismo titular.
    const { token } = await uno.iniciar(e.entrada, 'origen-a');
    // Segunda sesión que no debe verse afectada.
    const { token: otro } = await uno.iniciar(e.entrada, 'origen-a');
    // Ambas valen antes del cierre.
    assert.deepEqual([await estadoDe(uno, token), await estadoDe(uno, otro)], [200, 200]);
    // Cierra la primera.
    await uno.cerrar(token);
    // La instancia que cerró la rechaza.
    assert.equal(await estadoDe(uno, token), 401);
    // Reinicio simulado: instancia nueva, misma persistencia.
    const dos = e.servicio();
    // La instancia nueva también la rechaza porque lee el cierre persistido.
    assert.equal(await estadoDe(dos, token), 401);
    // La otra sesión sigue vigente.
    assert.equal(await estadoDe(dos, otro), 200);
    // Hay exactamente una fila de cierre.
    assert.equal(e.auditorias.length, 1);
    // La fila tiene la forma aprobada por el diseño.
    assert.deepEqual([e.auditorias[0].accion, e.auditorias[0].entidad, e.auditorias[0].id_registro, e.auditorias[0].id_usuario], ['sesion_cerrada', 'sesiones', null, e.acceso.id]);
    // El detalle solo contiene el jti de la credencial cerrada.
    assert.deepEqual(e.auditorias[0].detalle, { jti: carga(token).jti });
    // La fecha es un instante real.
    assert.ok(e.auditorias[0].fecha instanceof Date);
    // La fila no contiene token, huella, hash ni clave.
    const texto = JSON.stringify(e.auditorias) + JSON.stringify(e.eventos);
    // Prohibe el token completo y su firma.
    assert.equal(texto.includes(token) || texto.includes(token.split('.')[2]), false);
    // Prohíbe la huella del token y la del hash vigente.
    assert.equal(texto.includes(carga(token).ph) || texto.includes(calcularHuella(`hash:${e.acceso.contrasena}`)), false);
    // Prohíbe el hash y la clave de revocación.
    assert.equal(texto.includes('hash:') || texto.includes(ENTORNO_REVOCACION.REVOCACION_CLAVE), false);
    // El auditor de sesión sigue recibiendo solo titular y acción.
    assert.ok(e.eventos.every((evento) => Object.keys(evento).sort().join() === 'accion,idUsuario'));
    // Nada se escribió en consola.
    assert.equal(consola.mock.callCount(), 0);
  });

  // Cerrar dos veces no duplica filas.
  test(`${tipo}: cerrar una sesión ya cerrada no vuelve a escribir`, async () => {
    // Monta el escenario.
    const e = montar(tipo);
    // Primera instancia.
    const uno = e.servicio();
    // Inicia sesión.
    const { token } = await uno.iniciar(e.entrada, 'origen-a');
    // Primer cierre.
    await uno.cerrar(token);
    // Segundo cierre en la misma instancia y en una nueva.
    await uno.cerrar(token);
    // Reinicio simulado.
    await e.servicio().cerrar(token);
    // Solo existe una fila.
    assert.equal(e.auditorias.length, 1);
  });

  // El cambio del hash invalida todas las credenciales previas.
  test(`${tipo}: un cambio de password_hash invalida todas las credenciales previas y no las nuevas`, async () => {
    // Monta el escenario.
    const e = montar(tipo);
    // Primera instancia.
    const uno = e.servicio();
    // Dos sesiones del mismo titular.
    const { token: a } = await uno.iniciar(e.entrada, 'origen-a');
    const { token: b } = await uno.iniciar(e.entrada, 'origen-a');
    // Ambas valen.
    assert.deepEqual([await estadoDe(uno, a), await estadoDe(uno, b)], [200, 200]);
    // La huella viaja en la credencial y no es el hash.
    assert.match(carga(a).ph, /^[0-9a-f]{32}$/);
    // Cambia la contraseña (y por tanto el hash) de la cuenta.
    e.cuentas.find((c) => c.id_usuario === e.acceso.id).password_hash = 'hash:clave-nueva';
    // Ninguna credencial previa vale, ni en la instancia actual ni en una nueva.
    assert.deepEqual([await estadoDe(uno, a), await estadoDe(uno, b), await estadoDe(e.servicio(), a)], [401, 401, 401]);
    // Una sesión nueva con la contraseña nueva sí vale.
    const { token: nuevo } = await e.servicio().iniciar({ correo: e.acceso.correo, contrasena: 'clave-nueva' }, 'origen-b');
    // Autorizada.
    assert.equal(await estadoDe(e.servicio(), nuevo), 200);
    // Las anteriores siguen sin valer.
    assert.equal(await estadoDe(e.servicio(), a), 401);
  });

  // Credenciales sin huella o con huella ajena se rechazan.
  test(`${tipo}: rechaza credenciales sin huella, con huella de otra clave o de otro hash`, async () => {
    // Monta el escenario.
    const e = montar(tipo);
    // Servicio bajo prueba.
    const servicio = e.servicio();
    // Credencial firmada correctamente pero emitida antes del mecanismo (sin huella).
    const sinHuella = await e.credenciales.emitir({ id_usuario: e.acceso.id, rol: tipo });
    // No se acepta.
    assert.equal(await estadoDe(servicio, sinHuella), 401);
    // Huella calculada con otra clave de revocación.
    const otraClave = crearCalculadorHuella(Buffer.from('otra-clave-de-revocacion-ficticia-0123456789'));
    // Credencial con esa huella.
    const conOtraClave = await e.credenciales.emitir({ id_usuario: e.acceso.id, rol: tipo, huella: otraClave(`hash:${e.acceso.contrasena}`) });
    // No se acepta.
    assert.equal(await estadoDe(servicio, conOtraClave), 401);
    // Huella de otro hash con la clave correcta.
    const conOtroHash = await e.credenciales.emitir({ id_usuario: e.acceso.id, rol: tipo, huella: calcularHuella('hash:otro') });
    // No se acepta.
    assert.equal(await estadoDe(servicio, conOtroHash), 401);
    // Control positivo: huella correcta, para demostrar que los rechazos anteriores se deben a la huella.
    const correcta = await e.credenciales.emitir({ id_usuario: e.acceso.id, rol: tipo, huella: calcularHuella(`hash:${e.acceso.contrasena}`) });
    // Se acepta.
    assert.equal(await estadoDe(servicio, correcta), 200);
    // Una cuenta inexistente o sin hash no autentica aunque la credencial esté firmada.
    e.cuentas.length = 0;
    // Se rechaza.
    assert.equal(await estadoDe(servicio, correcta), 401);
  });

  // Los errores de lectura o de escritura fallan cerrado.
  test(`${tipo}: falla cerrada si falla la consulta de cierres, la lectura del hash o la escritura del cierre`, async () => {
    // Monta el escenario.
    const e = montar(tipo);
    // Servicio bajo prueba.
    const servicio = e.servicio();
    // Sesión válida.
    const { token } = await servicio.iniciar(e.entrada, 'origen-a');
    // Control positivo.
    assert.equal(await estadoDe(servicio, token), 200);
    // Falla la consulta de cierres: no disponible, nunca autorizado.
    e.fallos.cierres = true;
    // Estado 503.
    assert.equal(await estadoDe(servicio, token), 503);
    // Cerrar tampoco puede confirmarse.
    await assert.rejects(servicio.cerrar(token));
    // Se restablece.
    e.fallos.cierres = false;
    // Falla la lectura del hash.
    e.fallos.hash = true;
    // Estado 503.
    assert.equal(await estadoDe(servicio, token), 503);
    // Se restablece.
    e.fallos.hash = false;
    // Falla la escritura del cierre.
    e.fallos.registro = true;
    // El cierre no se confirma.
    await assert.rejects(servicio.cerrar(token));
    // La sesión no se dio por cerrada: sigue vigente y no hay fila.
    assert.deepEqual([await estadoDe(servicio, token), e.auditorias.length], [200, 0]);
    // Se restablece y el cierre ya funciona.
    e.fallos.registro = false;
    // Cierra.
    await servicio.cerrar(token);
    // Queda cerrada.
    assert.equal(await estadoDe(servicio, token), 401);
  });

  // La ventana de consulta empieza en la emisión de la credencial.
  test(`${tipo}: la consulta de cierres usa la emisión como inicio y respeta el límite`, async () => {
    // Monta el escenario.
    const e = montar(tipo);
    // Servicio bajo prueba.
    const servicio = e.servicio();
    // Inicia sesión en el instante AHORA.
    const { token } = await servicio.iniciar(e.entrada, 'origen-a');
    // Jti de la credencial.
    const { jti, iat } = carga(token);
    // Una fila anterior a la emisión (aunque lleve el mismo jti) no afecta.
    e.auditorias.push({ id_usuario: e.acceso.id, accion: 'sesion_cerrada', entidad: 'sesiones', id_registro: null, fecha: new Date((iat - 1) * 1000), detalle: { jti } });
    // Sigue vigente.
    assert.equal(await estadoDe(servicio, token), 200);
    // La última consulta pidió desde el instante de emisión, sin más datos.
    assert.deepEqual(e.consultas.at(-1), { idUsuario: e.acceso.id, jti, desdeSegundos: iat });
    // Filas de otro titular, otra acción, otra entidad u otro jti tampoco afectan.
    e.auditorias.push({ id_usuario: '999', accion: 'sesion_cerrada', entidad: 'sesiones', id_registro: null, fecha: new Date(iat * 1000), detalle: { jti } });
    // Otra acción.
    e.auditorias.push({ id_usuario: e.acceso.id, accion: 'cierre_sesion', entidad: 'sesiones', id_registro: null, fecha: new Date(iat * 1000), detalle: { jti } });
    // Otra entidad.
    e.auditorias.push({ id_usuario: e.acceso.id, accion: 'sesion_cerrada', entidad: 'usuarios', id_registro: null, fecha: new Date(iat * 1000), detalle: { jti } });
    // Otro jti.
    e.auditorias.push({ id_usuario: e.acceso.id, accion: 'sesion_cerrada', entidad: 'sesiones', id_registro: null, fecha: new Date(iat * 1000), detalle: { jti: '11111111-1111-4111-8111-111111111111' } });
    // Sigue vigente.
    assert.equal(await estadoDe(servicio, token), 200);
    // Una fila exactamente en el instante de emisión sí cierra (límite inclusivo).
    e.auditorias.push({ id_usuario: e.acceso.id, accion: 'sesion_cerrada', entidad: 'sesiones', id_registro: null, fecha: new Date(iat * 1000), detalle: { jti } });
    // Queda cerrada.
    assert.equal(await estadoDe(e.servicio(), token), 401);
  });

  // Sin las dependencias de revocación no se compone el servicio.
  test(`${tipo}: no se compone sin las dependencias de revocación`, () => {
    // Monta el escenario.
    const e = montar(tipo);
    // Recorre cada dependencia obligatoria.
    for (const cambios of [{ calcularHuella: undefined }, { registrarCierre: undefined }, { existeCierre: undefined }, { calcularHuella: 'no-funcion' }, { identidadRepository: { buscarIdentidadPorId: async () => null } }]) {
      // La composición falla con un mensaje fijo.
      assert.throws(() => e.servicio(cambios), { name: 'TypeError', message: 'Dependencias de revocación incompletas.' });
    }
    // Con todas las dependencias sí se compone.
    assert.equal(typeof e.servicio().cerrar, 'function');
  });
}

// La clave de revocación es obligatoria y no se revela.
test('clave de revocación: ausente, corta o heredada impide componer y no se muestra', () => {
  // Valores que no se aceptan.
  for (const entorno of [undefined, null, {}, { REVOCACION_CLAVE: undefined }, { REVOCACION_CLAVE: '' }, { REVOCACION_CLAVE: 'x'.repeat(31) }, { REVOCACION_CLAVE: 12345678901234567890123456789012 }, Object.create({ REVOCACION_CLAVE: 'x'.repeat(40) })]) {
    // Falla con un mensaje fijo que no contiene el valor.
    assert.throws(() => leerClaveRevocacion(entorno), { name: 'TypeError', message: 'Configuración de revocación incompleta.' });
  }
  // Exactamente 32 caracteres se acepta y se entrega como bytes.
  assert.equal(leerClaveRevocacion({ REVOCACION_CLAVE: 'x'.repeat(32) }).byteLength, 32);
  // El calculador exige una clave binaria de al menos 32 bytes.
  for (const clave of [undefined, 'x'.repeat(40), Buffer.alloc(31), {}]) assert.throws(() => crearCalculadorHuella(clave), { name: 'TypeError', message: 'Configuración de revocación incompleta.' });
});

// La huella es determinista, depende del hash y de la clave y no revela ninguno.
test('huella: es hexadecimal de 32 caracteres, depende del hash y de la clave y no revela el hash', () => {
  // Hash ficticio.
  const hash = 'hash:ficticio-0001';
  // Huella de referencia.
  const huella = calcularHuella(hash);
  // Forma exacta.
  assert.match(huella, /^[0-9a-f]{32}$/);
  // Determinista.
  assert.equal(calcularHuella(hash), huella);
  // Distinta para otro hash.
  assert.notEqual(calcularHuella('hash:ficticio-0002'), huella);
  // Distinta con otra clave.
  assert.notEqual(crearCalculadorHuella(Buffer.from('otra-clave-de-revocacion-ficticia-0123456789'))(hash), huella);
  // No contiene el hash.
  assert.equal(huella.includes('ficticio'), false);
  // Sin hash utilizable no hay huella.
  for (const invalido of ['', undefined, null, 5, {}]) assert.throws(() => calcularHuella(invalido), TypeError);
  // La comparación solo admite huellas bien formadas e iguales.
  assert.equal(huellasIguales(huella, huella), true);
  // Distinta, de otro tipo, mal formada o en mayúsculas no coincide.
  for (const otra of [calcularHuella('otro'), undefined, 5, '', huella.toUpperCase(), `${huella}0`, huella.slice(1)]) assert.equal(huellasIguales(huella, otra), false);
  // Dos valores mal formados e iguales tampoco coinciden.
  assert.equal(huellasIguales('abc', 'abc'), false);
});

// La credencial lleva «ph» solo si se pide y se verifica su forma.
test('credencial: la reclamación ph es opcional, exacta y se devuelve como huella', async () => {
  // Credencial con reloj fijo.
  const clave = randomBytes(32);
  // Opciones comunes.
  const opciones = { clave, emisor: 'emisor-sintetico', audiencia: 'audiencia-sintetica', duracionesSegundos: { Usuario: 1800, Administrador: 1800 }, ahoraSegundos: () => AHORA };
  // Adaptador bajo prueba.
  const jwt = crearCredencialJwt(opciones);
  // Huella válida.
  const huella = calcularHuella('hash:ficticio');
  // Con huella: siete claims y la huella verificada.
  const con = await jwt.emitir({ id_usuario: '101', rol: 'Usuario', huella });
  // Claims exactos.
  assert.deepEqual(Object.keys(carga(con)).sort(), ['aud', 'exp', 'iat', 'iss', 'jti', 'ph', 'sub']);
  // La verificación devuelve la huella.
  assert.equal((await jwt.verificar(con)).huella, huella);
  // Sin huella: seis claims y sin propiedad huella.
  const sin = await jwt.emitir({ id_usuario: '101', rol: 'Usuario' });
  // Claims originales.
  assert.deepEqual(Object.keys(carga(sin)).sort(), ['aud', 'exp', 'iat', 'iss', 'jti', 'sub']);
  // Sin propiedad huella.
  assert.equal(Object.hasOwn(await jwt.verificar(sin), 'huella'), false);
  // No emite con una huella mal formada.
  for (const mala of ['', 'ABC', huella.toUpperCase(), `${huella}0`, 5, null, {}]) await assert.rejects(jwt.emitir({ id_usuario: '101', rol: 'Usuario', huella: mala }), TypeError);
  // Firma tokens adversarios con la clave correcta.
  const firmar = (extra) => new SignJWT({ ...extra }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setSubject('101').setIssuer('emisor-sintetico').setAudience('audiencia-sintetica').setIssuedAt(AHORA).setExpirationTime(AHORA + 100).setJti('11111111-1111-4111-8111-111111111111').sign(clave);
  // Control positivo del adversario.
  assert.notEqual(await jwt.verificar(await firmar({ ph: huella })), null);
  // Una huella mal formada, de otro tipo o un claim adicional se rechaza.
  for (const extra of [{ ph: 'ABC' }, { ph: huella.toUpperCase() }, { ph: 5 }, { ph: null }, { ph: huella, rol: 'Administrador' }]) assert.equal(await jwt.verificar(await firmar(extra)), null, JSON.stringify(extra));
});

// El servicio de autenticación solo entrega la huella, nunca el hash.
test('autenticación: emite con la huella derivada y nunca entrega el hash al emisor', async () => {
  // Registro de emisiones.
  const emitidos = [];
  // Dependencias con una cuenta ficticia.
  const base = { buscarCuentaPorCorreo: async () => ({ id_usuario: '7', rol: 'Usuario', estado: 'activo', password_hash: 'hash:clave-ficticia' }), verificarContrasena: async (c, h) => h === `hash:${c}`, emitirCredencial: async (datos) => { emitidos.push(datos); return 'credencial-sintetica'; }, hashReferencia: 'hash:referencia' };
  // Entrada válida.
  const entrada = { correo: 'a@example.test', contrasena: 'clave-ficticia' };
  // Con huella: el emisor recibe identificador, rol y huella.
  const resultado = await crearAutenticacionService({ ...base, calcularHuella }).autenticar(entrada);
  // Aceptado.
  assert.equal(resultado.resultado, 'aceptado');
  // Datos entregados al emisor.
  assert.deepEqual(emitidos, [{ id_usuario: '7', rol: 'Usuario', huella: calcularHuella('hash:clave-ficticia') }]);
  // El hash no viaja al emisor.
  assert.equal(JSON.stringify(emitidos).includes('hash:clave-ficticia'), false);
  // Sin huella el contrato anterior se conserva.
  emitidos.length = 0;
  // Autentica sin calculador.
  await crearAutenticacionService(base).autenticar(entrada);
  // Solo identificador y rol.
  assert.deepEqual(emitidos, [{ id_usuario: '7', rol: 'Usuario' }]);
  // Si falla el cálculo no se emite y se rechaza de forma uniforme.
  emitidos.length = 0;
  // Autentica con un calculador defectuoso.
  const fallido = await crearAutenticacionService({ ...base, calcularHuella: () => { throw new Error('fallo-sintetico'); } }).autenticar(entrada);
  // Rechazado y sin emisión.
  assert.deepEqual([fallido, emitidos.length], [{ resultado: 'rechazado' }, 0]);
  // Un calculador que no es función impide construir el servicio.
  assert.throws(() => crearAutenticacionService({ ...base, calcularHuella: 'no-funcion' }), { name: 'TypeError', message: 'Dependencias de autenticación incompletas.' });
});

// Modelo doble de auditorías para observar la consulta sin Sequelize ni MySQL.
function montarAuditoria(findOne) {
  // Operadores y literal que la consulta toma de la instancia.
  class SequelizeFalso { static Op = { eq: Symbol('eq'), gte: Symbol('gte') }; literal(texto) { return { literal: texto }; } }
  // Modelo con la lectura y la instancia.
  const auditoriaModel = { sequelize: new SequelizeFalso(), findOne, create: async () => ({}) };
  // Repositorio bajo prueba y operadores para las aserciones.
  return { repositorio: crearDatosPruebaRepository({ auditoriaModel }), Op: SequelizeFalso.Op };
}

// La consulta del repositorio es de solo lectura, acotada y enlazada.
test('repositorio de auditoría: consulta el cierre por titular, acción, entidad, ventana y jti con valores enlazados', async () => {
  // Opciones recibidas por findOne.
  const recibidas = [];
  // Respuesta configurable.
  let respuesta = { id_auditoria: '5' };
  // Prepara el repositorio.
  const { repositorio, Op } = montarAuditoria(async (opciones) => { recibidas.push(opciones); return respuesta; });
  // Instante de inicio y jti válidos.
  const desde = new Date(AHORA * 1000);
  // Jti de ejemplo.
  const jti = '11111111-1111-4111-8111-111111111111';
  // Existe una fila: hay cierre.
  assert.equal(await repositorio.existeSesionCerrada({ idUsuario: '9223372036854775807', jti, desde }), true);
  // Sin fila: no hay cierre.
  respuesta = null;
  // Devuelve falso.
  assert.equal(await repositorio.existeSesionCerrada({ idUsuario: '7', jti, desde }), false);
  // Forma de la consulta.
  const { where, bind, attributes, raw, logging } = recibidas[0];
  // Solo se pide la clave de la fila.
  assert.deepEqual(attributes, ['id_auditoria']);
  // El titular se compara con un marcador enlazado como entero.
  assert.equal(where.id_usuario[Op.eq].literal, 'CAST($idUsuario AS SIGNED)');
  // El identificador viaja aparte con todas sus cifras.
  assert.deepEqual(bind, { idUsuario: '9223372036854775807' });
  // Acción, entidad, ventana y jti.
  assert.deepEqual([where.accion, where.entidad, where.fecha[Op.gte], where.detalle], ['sesion_cerrada', 'sesiones', desde, { jti }]);
  // Datos planos y sin registro de la consulta.
  assert.deepEqual([raw, logging], [true, false]);
  // Entradas no válidas se rechazan sin consultar.
  recibidas.length = 0;
  // Recorre identificadores, jti e instantes inválidos.
  for (const mala of [{ idUsuario: 7, jti, desde }, { idUsuario: '0', jti, desde }, { idUsuario: '7', jti: 'no-es-uuid', desde }, { idUsuario: '7', jti: 5, desde }, { idUsuario: '7', jti, desde: AHORA }, { idUsuario: '7', jti, desde: new Date('x') }, undefined]) {
    // Falla con TypeError.
    await assert.rejects(repositorio.existeSesionCerrada(mala), TypeError);
  }
  // Ninguna llegó al modelo.
  assert.equal(recibidas.length, 0);
});

// Un fallo del modelo o un modelo incompleto nunca se interpretan como «sin cierre».
test('repositorio de auditoría: un fallo o un modelo incompleto lanzan un error sin detalles', async () => {
  // Modelo cuyo findOne falla con un detalle sensible.
  const { repositorio } = montarAuditoria(async () => { throw new Error('detalle-interno-sintetico'); });
  // Jti de ejemplo.
  const jti = '11111111-1111-4111-8111-111111111111';
  // El error es genérico y no conserva la causa.
  await assert.rejects(repositorio.existeSesionCerrada({ idUsuario: '7', jti, desde: new Date(AHORA * 1000) }), (error) => !error.message.includes('detalle-interno') && error.cause === undefined);
  // Sin instancia de Sequelize, el repositorio no puede enlazar y falla.
  await assert.rejects(crearDatosPruebaRepository({ auditoriaModel: { findOne: async () => null } }).existeSesionCerrada({ idUsuario: '7', jti, desde: new Date(AHORA * 1000) }), TypeError);
});

// La lectura del hash devuelve solo el hash y distingue ausencia de fallo.
test('repositorio de identidad: buscarHashPorId enlaza el identificador y distingue ausencia de fallo', async () => {
  // Opciones recibidas.
  const recibidas = [];
  // Fila configurable.
  let fila = { password_hash: 'hash:ficticio' };
  // Instancia mínima con operador y literal.
  class SequelizeFalso { static Op = { eq: Symbol('eq') }; literal(texto) { return { literal: texto }; } }
  // Modelos dobles.
  const usuarioModel = { sequelize: new SequelizeFalso(), findOne: async (opciones) => { recibidas.push(opciones); if (fila instanceof Error) throw fila; return fila; } };
  // Repositorio bajo prueba.
  const repositorio = crearIdentidadRepository({ usuarioModel, rolModel: {} });
  // Devuelve el hash.
  assert.equal(await repositorio.buscarHashPorId('9223372036854775807'), 'hash:ficticio');
  // Solo se pide el hash y el identificador viaja enlazado.
  assert.deepEqual([recibidas[0].attributes, recibidas[0].bind, recibidas[0].raw, recibidas[0].logging], [['password_hash'], { idUsuario: '9223372036854775807' }, true, false]);
  // Sin fila, la cuenta no existe.
  fila = null;
  // Devuelve null.
  assert.equal(await repositorio.buscarHashPorId('1'), null);
  // Un hash que no es texto o un fallo del modelo son errores propios y sin detalles.
  for (const mala of [{ password_hash: null }, {}, new Error('detalle-interno-sintetico')]) {
    // Configura la respuesta.
    fila = mala;
    // El error es el propio del repositorio y no conserva la causa.
    await assert.rejects(repositorio.buscarHashPorId('1'), (error) => error instanceof ErrorIdentidadRepository && !error.message.includes('detalle-interno') && error.cause === undefined);
  }
  // Identificadores no canónicos se rechazan sin consultar.
  recibidas.length = 0;
  // Recorre valores inválidos.
  for (const id of [1, '0', '-1', '1 OR 1=1', ['1'], undefined]) await assert.rejects(repositorio.buscarHashPorId(id), ErrorIdentidadRepository);
  // Ninguno llegó al modelo.
  assert.equal(recibidas.length, 0);
});

// Categoría ficticia con la forma de las filas que lee el repositorio de listados.
const CATEGORIA_FICTICIA = Object.freeze({ id_categoria: '1', nombre: 'Licores ficticios', descripcion: null, activo: true });
// Producto ficticio con su categoría e inventario unidos.
const PRODUCTO_FICTICIO = Object.freeze({ id_producto: '5', id_categoria: '1', categoria: { nombre: 'Licores ficticios' }, nombre: 'Ron ficticio', descripcion: 'Descripción ficticia', marca: 'Marca ficticia', presentacion: '750 ml', precio: '10.50', activo: true, inventario: { stock_actual: 3, stock_minimo: 1 } });
// Cuerpo que debe devolver GET /api/admin/catalogo con esos listados.
const CATALOGO_ESPERADO = Object.freeze({ categorias: [{ id: '1', nombre: 'Licores ficticios', descripcion: '', activo: true }], productos: [{ id: '5', idCategoria: '1', categoria: 'Licores ficticios', nombre: 'Ron ficticio', descripcion: 'Descripción ficticia', marca: 'Marca ficticia', presentacion: '750 ml', precio: 10.5, activo: true, stock: 3, minimo: 1, imagen_url: null }] });

// Dobles de repositorios para la composición real.
function repositoriosDobles({ cuentas, auditorias, consultas }) {
  // Estructura que exige la composición.
  return {
    // Registro sin uso.
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    // Lectura por correo.
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    // Lectura por identificador y de hash.
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    // Permisos del Administrador.
    permisos: { codigosDeRol: async () => PERMISOS_CARGA },
    // Auditoría en memoria y consulta de cierres.
    altas: { crearAuditoria: async (datos) => auditorias.push(datos), existeSesionCerrada: async (parametros) => { consultas.push(parametros); return buscarCierresDoble(auditorias)(parametros); } },
    // Listados válidos que exige administracionService.consultar: una categoría y un producto ficticios con su inventario.
    listados: { listarCategorias: async () => [CATEGORIA_FICTICIA], listarProductos: async () => [PRODUCTO_FICTICIO] }
  };
}

// La composición exige la clave y las operaciones de revocación.
test('composición: sin REVOCACION_CLAVE válida o sin las lecturas nuevas no se compone', async () => {
  // Base de la composición.
  const base = { express, repositorios: repositoriosDobles({ cuentas: [], auditorias: [], consultas: [] }), catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' } };
  // Sin clave, con clave corta y con entorno vacío falla cerrado.
  for (const entorno of [{}, { REVOCACION_CLAVE: 'corta' }]) await assert.rejects(componerServidorLocal({ ...base, entorno }), { name: 'TypeError', message: 'Configuración de revocación incompleta.' });
  // Sin la lectura del hash no se compone.
  await assert.rejects(componerServidorLocal({ ...base, entorno: ENTORNO_REVOCACION, repositorios: { ...base.repositorios, identidades: { buscarIdentidadPorId: async () => null } } }), { name: 'TypeError', message: 'Dependencias de revocación incompletas.' });
  // Con todo, compone.
  assert.equal(typeof (await componerServidorLocal({ ...base, entorno: ENTORNO_REVOCACION })), 'function');
});

// Humo HTTP: el cierre se persiste con la forma aprobada y el cambio de hash invalida la sesión.
test('composición HTTP: el cierre escribe sesion_cerrada, el cambio de hash invalida y un fallo de lectura responde 503', async (t) => {
  // Cuentas ficticias con hashes reales.
  const cuentas = [
    // Administrador.
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: 'admin@example.test', password_hash: await generarHash('clave-admin-ficticia') },
    // Usuario.
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', correo: 'usuario@example.test', password_hash: await generarHash('clave-usuario-ficticia') }
  ];
  // Auditorías y consultas observadas.
  const auditorias = [];
  // Consultas de cierre observadas.
  const consultas = [];
  // Repositorios dobles.
  const repositorios = repositoriosDobles({ cuentas, auditorias, consultas });
  // Aplicación compuesta con la clave del entorno de pruebas.
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  // Servidor en un puerto efímero permitido.
  const servidor = await abrirServidorLocal(app, t);
  // Envía una solicitud y devuelve estado y cuerpo.
  const pedir = async (method, ruta, { cuerpo, token } = {}) => {
    // Solicitud real al bucle local.
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    // Lee el texto, vacío en 204.
    const texto = await r.text();
    // Resume la respuesta.
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null };
  };
  // Inicia sesión como cada rol.
  const admin = (await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: 'clave-admin-ficticia' } })).cuerpo.token;
  // Sesión de Usuario.
  const usuario = (await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: 'usuario@example.test', contrasena: 'clave-usuario-ficticia' } })).cuerpo.token;
  // Ambas valen.
  assert.equal((await pedir('GET', '/api/usuarios/perfil', { token: usuario })).estado, 200);
  // El panel responde 200 con el catálogo esperado mientras la sesión está vigente.
  const catalogo = await pedir('GET', '/api/admin/catalogo', { token: admin });
  // Estado y cuerpo exactos.
  assert.deepEqual([catalogo.estado, catalogo.cuerpo], [200, CATALOGO_ESPERADO]);
  // Cierra ambas.
  assert.equal((await pedir('DELETE', '/api/admin/sesion', { token: admin })).estado, 204);
  // Cierre de Usuario.
  assert.equal((await pedir('DELETE', '/api/usuarios/sesion', { token: usuario })).estado, 204);
  // Filas de cierre escritas por la composición.
  const cierres = auditorias.filter((a) => a.accion === 'sesion_cerrada');
  // Una por sesión, con la forma aprobada y solo el jti en el detalle.
  assert.deepEqual(cierres.map((a) => [a.id_usuario, a.entidad, a.id_registro, Object.keys(a.detalle)]), [['1', 'sesiones', null, ['jti']], ['2', 'sesiones', null, ['jti']]]);
  // El jti coincide con el de cada credencial y la fecha es un instante real.
  assert.deepEqual(cierres.map((a) => a.detalle.jti), [carga(admin).jti, carga(usuario).jti]);
  // Fechas reales.
  assert.ok(cierres.every((a) => a.fecha instanceof Date && !Number.isNaN(a.fecha.getTime())));
  // La consulta recibió el inicio de ventana como fecha.
  assert.ok(consultas.every((c) => c.desde instanceof Date && c.desde.getTime() === carga(c.jti === carga(admin).jti ? admin : usuario).iat * 1000));
  // Se conservan las auditorías de cierre existentes.
  assert.equal(auditorias.filter((a) => a.accion === 'cierre_sesion').length, 2);
  // Las credenciales cerradas ya no valen.
  assert.equal((await pedir('GET', '/api/usuarios/perfil', { token: usuario })).estado, 401);
  // El panel tampoco.
  assert.equal((await pedir('GET', '/api/admin/catalogo', { token: admin })).estado, 401);
  // Nueva sesión de Usuario y cambio de hash (recuperación o cambio de contraseña).
  const nuevo = (await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: 'usuario@example.test', contrasena: 'clave-usuario-ficticia' } })).cuerpo.token;
  // Vale antes del cambio.
  assert.equal((await pedir('GET', '/api/usuarios/perfil', { token: nuevo })).estado, 200);
  // Cambia el hash de la cuenta.
  cuentas[1].password_hash = await generarHash('otra-clave-ficticia');
  // Deja de valer.
  assert.equal((await pedir('GET', '/api/usuarios/perfil', { token: nuevo })).estado, 401);
  // Con la contraseña nueva se obtiene una sesión que sí vale.
  const tras = (await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: 'usuario@example.test', contrasena: 'otra-clave-ficticia' } })).cuerpo.token;
  // Vale.
  assert.equal((await pedir('GET', '/api/usuarios/perfil', { token: tras })).estado, 200);
  // Si la consulta de cierres falla, la respuesta es 503 y nunca un acceso.
  repositorios.altas.existeSesionCerrada = async () => { throw new Error('fallo-sintetico'); };
  // Respuesta uniforme sin detalles.
  const caido = await pedir('GET', '/api/usuarios/perfil', { token: tras });
  // Estado y cuerpo esperados.
  assert.deepEqual([caido.estado, caido.cuerpo], [503, { error: 'no_disponible' }]);
});

// TSK-114-C1: claves de firma JWT ficticias, estables y válidas (más de 32 caracteres, distintas entre sí y de REVOCACION_CLAVE).
const ENTORNO_JWT = Object.freeze({ ...ENTORNO_REVOCACION, JWT_CLAVE_USUARIO: 'jwt-clave-usuario-ficticia-estable-0123456789', JWT_CLAVE_ADMIN: 'jwt-clave-admin-ficticia-estable-0123456789' });

// TSK-114-C1: la longitud se cuenta en caracteres Unicode y no en unidades UTF-16.
test('claves: la longitud mínima cuenta caracteres Unicode, también fuera del plano básico', () => {
  // 16 emojis son 16 caracteres (32 unidades UTF-16 y 64 bytes): no alcanzan el mínimo de 32.
  assert.throws(() => leerClaveRevocacion({ REVOCACION_CLAVE: '😀'.repeat(16) }), { name: 'TypeError', message: 'Configuración de revocación incompleta.' });
  // 31 emojis siguen siendo insuficientes.
  assert.throws(() => leerClaveRevocacion({ REVOCACION_CLAVE: '😀'.repeat(31) }), { name: 'TypeError', message: 'Configuración de revocación incompleta.' });
  // 32 emojis (128 bytes UTF-8) sí cumplen y se entregan como bytes UTF-8.
  assert.equal(leerClaveRevocacion({ REVOCACION_CLAVE: '😀'.repeat(32) }).byteLength, 128);
  // Mezcla de 31 caracteres básicos y uno fuera del plano básico: 32 caracteres, se acepta.
  assert.equal(leerClaveRevocacion({ REVOCACION_CLAVE: `${'x'.repeat(31)}😀` }).byteLength, 35);
  // Lo mismo para las claves JWT: 16 emojis no bastan y 32 sí.
  assert.throws(() => leerClavesJwt({ ...ENTORNO_REVOCACION, JWT_CLAVE_USUARIO: '😀'.repeat(16) }), { name: 'TypeError', message: 'Configuración de claves JWT no válida.' });
  // 32 emojis se aceptan.
  assert.equal(leerClavesJwt({ ...ENTORNO_REVOCACION, JWT_CLAVE_USUARIO: '😀'.repeat(32) }).usuario.byteLength, 128);
});

// TSK-114-C1: lectura unitaria de las claves JWT opcionales.
test('claves JWT: ausentes quedan sin definir y las presentes inválidas fallan cerradas sin mostrar valores', () => {
  // Sin claves (o con propiedades heredadas) no hay clave estable y se usará una aleatoria por proceso.
  for (const entorno of [{}, ENTORNO_REVOCACION, Object.create({ JWT_CLAVE_USUARIO: 'x'.repeat(40) }), undefined, null]) assert.deepEqual({ ...leerClavesJwt(entorno) }, { usuario: undefined, admin: undefined });
  // Una sola clave presente y válida se acepta y la otra queda sin definir.
  const solo = leerClavesJwt({ ...ENTORNO_REVOCACION, JWT_CLAVE_ADMIN: ENTORNO_JWT.JWT_CLAVE_ADMIN });
  // Bytes UTF-8 de la clave presente y ausencia de la otra.
  assert.deepEqual([solo.usuario, solo.admin?.toString('utf8')], [undefined, ENTORNO_JWT.JWT_CLAVE_ADMIN]);
  // Ambas válidas se entregan como bytes.
  assert.deepEqual([leerClavesJwt(ENTORNO_JWT).usuario.toString('utf8'), leerClavesJwt(ENTORNO_JWT).admin.toString('utf8')], [ENTORNO_JWT.JWT_CLAVE_USUARIO, ENTORNO_JWT.JWT_CLAVE_ADMIN]);
  // Valores secretos distintivos para comprobar que ningún mensaje los revela.
  const repetida = 'jwt-clave-repetida-ficticia-0123456789ab';
  // Casos inválidos: cortas, no textuales, vacías, repetidas entre roles e iguales a REVOCACION_CLAVE.
  const invalidos = [
    // Corta de 31 caracteres.
    { JWT_CLAVE_USUARIO: 'x'.repeat(31) },
    // Corta en el panel.
    { JWT_CLAVE_ADMIN: 'y'.repeat(31) },
    // No textuales y vacía.
    { JWT_CLAVE_USUARIO: 12345678901234567890123456789012 }, { JWT_CLAVE_ADMIN: {} }, { JWT_CLAVE_USUARIO: '' }, { JWT_CLAVE_ADMIN: null },
    // Iguales entre roles.
    { JWT_CLAVE_USUARIO: repetida, JWT_CLAVE_ADMIN: repetida },
    // Iguales a la clave de revocación.
    { JWT_CLAVE_USUARIO: ENTORNO_REVOCACION.REVOCACION_CLAVE }, { JWT_CLAVE_ADMIN: ENTORNO_REVOCACION.REVOCACION_CLAVE }
  ];
  // Cada caso falla con el mismo mensaje fijo, que no contiene ningún valor.
  for (const caso of invalidos) assert.throws(() => leerClavesJwt({ ...ENTORNO_REVOCACION, ...caso }), (error) => error instanceof TypeError && error.message === 'Configuración de claves JWT no válida.' && !Object.values(caso).some((valor) => typeof valor === 'string' && valor !== '' && error.message.includes(valor)));
});

// TSK-114-C1: la composición real rechaza claves JWT inválidas.
test('composición: claves JWT iguales entre roles, iguales a REVOCACION_CLAVE, cortas o no textuales impiden componer', async () => {
  // Base de la composición real.
  const base = { express, repositorios: repositoriosDobles({ cuentas: [], auditorias: [], consultas: [] }), catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' } };
  // Valor repetido entre roles.
  const repetida = 'jwt-clave-repetida-ficticia-0123456789ab';
  // Casos que deben fallar cerrados.
  for (const caso of [{ JWT_CLAVE_USUARIO: repetida, JWT_CLAVE_ADMIN: repetida }, { JWT_CLAVE_ADMIN: ENTORNO_REVOCACION.REVOCACION_CLAVE }, { JWT_CLAVE_USUARIO: ENTORNO_REVOCACION.REVOCACION_CLAVE }, { JWT_CLAVE_USUARIO: 'corta' }, { JWT_CLAVE_ADMIN: '😀'.repeat(16) }, { JWT_CLAVE_USUARIO: 42 }]) {
    // La composición falla con el mensaje fijo.
    await assert.rejects(componerServidorLocal({ ...base, entorno: { ...ENTORNO_REVOCACION, ...caso } }), { name: 'TypeError', message: 'Configuración de claves JWT no válida.' });
  }
  // Con claves válidas la composición sí se completa.
  assert.equal(typeof (await componerServidorLocal({ ...base, entorno: ENTORNO_JWT })), 'function');
});

// Prepara cuentas, repositorios compartidos y una función que «arranca» una composición nueva sobre ellos (reinicio simulado).
async function montarReinicio(t, entorno) {
  // Cuentas ficticias con hashes reales.
  const cuentas = [
    // Administrador.
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: 'admin@example.test', password_hash: await generarHash('clave-admin-ficticia') },
    // Usuario.
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', correo: 'usuario@example.test', password_hash: await generarHash('clave-usuario-ficticia') }
  ];
  // Auditorías persistidas, compartidas entre arranques como lo estaría la base de datos.
  const auditorias = [];
  // Mismos repositorios para todos los arranques.
  const repositorios = repositoriosDobles({ cuentas, auditorias, consultas: [] });
  // Compone una aplicación nueva (caché y limitadores vacíos) y devuelve un cliente HTTP.
  const arrancar = async () => {
    // Composición real con el entorno indicado.
    const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, entorno });
    // Servidor en un puerto efímero permitido, cerrado al terminar la prueba.
    const servidor = await abrirServidorLocal(app, t);
    // Envía una solicitud y devuelve estado y cuerpo.
    const pedir = async (method, ruta, { cuerpo, token } = {}) => {
      // Solicitud real al bucle local.
      const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
      // Lee el texto, vacío en 204.
      const texto = await r.text();
      // Resume la respuesta.
      return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null };
    };
    // Inicia sesión como cada rol.
    const iniciarAdmin = async () => (await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: 'clave-admin-ficticia' } })).cuerpo.token;
    // Sesión de Usuario.
    const iniciarUsuario = async () => (await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: 'usuario@example.test', contrasena: 'clave-usuario-ficticia' } })).cuerpo.token;
    // Entrega el cliente.
    return { pedir, iniciarAdmin, iniciarUsuario };
  };
  // Entrega los datos compartidos y el arranque.
  return { auditorias, arrancar };
}

// TSK-114-C1: con claves JWT estables el reinicio conserva las sesiones abiertas y rechaza las cerradas por la fila persistida.
test('composición real con claves JWT estables: tras un reinicio simulado acepta la sesión no cerrada y rechaza la cerrada', async (t) => {
  // Preparación con claves estables.
  const { auditorias, arrancar } = await montarReinicio(t, ENTORNO_JWT);
  // Primer arranque.
  const uno = await arrancar();
  // Dos sesiones de cada rol: una se cerrará y la otra no.
  const [usuarioCerrada, usuarioAbierta, adminCerrada, adminAbierta] = [await uno.iniciarUsuario(), await uno.iniciarUsuario(), await uno.iniciarAdmin(), await uno.iniciarAdmin()];
  // Cierra una sesión de cada rol.
  assert.equal((await uno.pedir('DELETE', '/api/usuarios/sesion', { token: usuarioCerrada })).estado, 204);
  // Cierre administrativo.
  assert.equal((await uno.pedir('DELETE', '/api/admin/sesion', { token: adminCerrada })).estado, 204);
  // Quedaron dos filas persistidas con los jti cerrados.
  assert.deepEqual(auditorias.filter((a) => a.accion === 'sesion_cerrada').map((a) => a.detalle.jti), [carga(usuarioCerrada).jti, carga(adminCerrada).jti]);
  // Reinicio simulado: composición nueva, caché vacía y mismos repositorios.
  const dos = await arrancar();
  // La sesión de Usuario no cerrada sigue valiendo.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await dos.pedir('GET', '/api/usuarios/perfil', { token: usuarioAbierta })), [200, { rol: 'Usuario' }]);
  // La sesión administrativa no cerrada sigue valiendo.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await dos.pedir('GET', '/api/admin/catalogo', { token: adminAbierta })), [200, CATALOGO_ESPERADO]);
  // La de Usuario cerrada se rechaza solo por la fila persistida (la firma sigue siendo válida).
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await dos.pedir('GET', '/api/usuarios/perfil', { token: usuarioCerrada })), [401, { error: 'sesion_no_valida' }]);
  // La administrativa cerrada también.
  assert.deepEqual((({ estado, cuerpo }) => [estado, cuerpo])(await dos.pedir('GET', '/api/admin/catalogo', { token: adminCerrada })), [401, { error: 'sesion_no_valida' }]);
  // Una credencial de un rol no sirve en el otro, aunque las claves sean estables.
  assert.equal((await dos.pedir('GET', '/api/usuarios/perfil', { token: adminAbierta })).estado, 401);
  // Y a la inversa.
  assert.equal((await dos.pedir('GET', '/api/admin/catalogo', { token: usuarioAbierta })).estado, 401);
});

// TSK-114-C1: sin claves JWT se mantiene el comportamiento anterior.
test('composición real sin claves JWT: un reinicio simulado invalida todas las sesiones', async (t) => {
  // Preparación sin claves JWT: solo la clave de revocación.
  const { arrancar } = await montarReinicio(t, ENTORNO_REVOCACION);
  // Primer arranque y una sesión de cada rol.
  const uno = await arrancar();
  // Sesión de Usuario.
  const usuario = await uno.iniciarUsuario();
  // Sesión administrativa.
  const admin = await uno.iniciarAdmin();
  // Control positivo: ambas valen en el primer arranque.
  assert.deepEqual([(await uno.pedir('GET', '/api/usuarios/perfil', { token: usuario })).estado, (await uno.pedir('GET', '/api/admin/catalogo', { token: admin })).estado], [200, 200]);
  // Reinicio simulado: claves aleatorias nuevas.
  const dos = await arrancar();
  // Ninguna sesión vale tras el reinicio, aunque no estuvieran cerradas.
  assert.deepEqual([(await dos.pedir('GET', '/api/usuarios/perfil', { token: usuario })).estado, (await dos.pedir('GET', '/api/admin/catalogo', { token: admin })).estado], [401, 401]);
});
