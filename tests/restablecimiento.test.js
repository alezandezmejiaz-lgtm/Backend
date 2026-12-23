// TSK-118 (11.1.3 OP7 y OP8, DEC02). Pruebas de la recuperación asistida: emisión del código por el Administrador y canje por el titular.
// Usan dobles en memoria: no demuestran el comportamiento de Sequelize ni de MySQL. Todos los datos y las claves se generan aquí y son ficticios.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Generador aleatorio para fabricar claves ficticias dentro de las pruebas.
import { randomBytes } from 'node:crypto';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';
// Framework HTTP real para el humo en el bucle local.
import express from 'express';

// Composición real de la aplicación.
import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
// Repositorio que se verifica con modelos simulados.
import { ACCION_CANJE, ACCION_EMISION, ACCION_RECHAZO, crearRestablecimientoRepository, ErrorRestablecimientoRepository } from '../src/repositories/restablecimientoRepository.js';
// Servicio de restablecimiento, cuya composición incompleta se verifica.
import { crearRestablecimientoService } from '../src/services/restablecimientoService.js';
// Permisos de carga que exige el inicio de sesión administrativo.
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
// Código firmado y huella del nonce.
import { MAXIMO_CARACTERES_CODIGO, VIGENCIA_SEGUNDOS, crearCodigoRestablecimiento, huellaNonce, huellasNonceIguales } from '../src/utils/codigoRestablecimiento.js';
// Lectura de la clave de restablecimiento.
import { leerClaveRestablecimiento } from '../src/utils/credencialJwt.js';
// Hash Argon2id de las cuentas ficticias.
import { generarHash, verificarContrasena as verificarContrasenaReal } from '../src/utils/hashContrasena.js';
// Apertura del servidor en un puerto efímero que fetch no bloquee.
import { abrirServidorLocal } from './dobles/servidorLocal.js';
// Clave de revocación ficticia y dobles de la lectura del hash y de la consulta de cierres.
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';
// Modelos y literal simulados de Sequelize para el repositorio.
import { SequelizeSimulado } from './dobles/modelosDoble.js';
// Almacén en memoria con transacciones serializadas.
import { crearAlmacenRestablecimiento } from './dobles/restablecimientoDobles.js';

// Permiso reservado que exige OP7.
const PERMISO = 'cuentas.acceso.restablecer';
// Contraseñas ficticias de las cuentas.
const CLAVE_ADMIN = 'clave-admin-ficticia';
// Contraseña ficticia del titular.
const CLAVE_TITULAR = 'clave-titular-ficticia';
// Contraseña nueva ficticia que fija el titular.
const CLAVE_NUEVA = 'clave-nueva-del-titular';
// Cuerpo válido de OP7.
const CUERPO_EMISION = Object.freeze({ identidad_verificada: true, contrasena_actual: CLAVE_ADMIN });
// Instante fijo del reloj del servicio de restablecimiento.
const INICIO = 1_800_000_000;
// Clave ficticia de restablecimiento generada en cada ejecución; nunca es un secreto real.
const nuevaClave = () => randomBytes(24).toString('hex');
// Entorno con las claves de las pruebas.
const nuevoEntorno = () => ({ ...ENTORNO_REVOCACION, RESTABLECIMIENTO_CLAVE: nuevaClave() });

// Limitador de intentos para las pruebas del servicio con contadores.
import { crearLimitadorIntentos } from '../src/utils/limitadorIntentos.js';

// Hashes Argon2id de las cuentas ficticias, calculados una sola vez para toda la prueba.
let hashesPromesa;
// Devuelve los hashes memorizados.
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_TITULAR), generarHash('clave-ajena-ficticia'), generarHash('otra-clave-ajena-ficticia')]).then(([admin, titular, ajena, otra]) => ({ admin, titular, ajena, otra })));

// Monta la aplicación compuesta con cuentas en memoria y un cliente HTTP.
async function montar(t, { permisos = [...PERMISOS_CARGA, PERMISO], conRestablecimiento = true, entorno = nuevoEntorno() } = {}) {
  // Hashes de las cuentas ficticias.
  const h = await hashes();
  // Cuentas: Administrador 1, Usuario 2 (titular), Administrador 3, Usuario inactivo 4 y Usuario 5.
  const cuentas = [
    // Administrador que emite.
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: 'admin@example.test', password_hash: h.admin },
    // Titular que canjea.
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', correo: 'titular@example.test', password_hash: h.titular },
    // Otro Administrador, que no puede ser destinatario.
    { id_usuario: '3', rol: 'Administrador', estado: 'activo', correo: 'otro-admin@example.test', password_hash: h.ajena },
    // Usuario inactivo.
    { id_usuario: '4', rol: 'Usuario', estado: 'inactivo', correo: 'inactivo@example.test', password_hash: h.ajena },
    // Otro Usuario activo, titular ajeno.
    { id_usuario: '5', rol: 'Usuario', estado: 'activo', correo: 'ajeno@example.test', password_hash: h.otra }
  ];
  // Auditorías confirmadas.
  const auditorias = [];
  // Fallos simulados, modificables por la prueba.
  const fallos = {};
  // Almacén con transacciones serializadas.
  const almacen = crearAlmacenRestablecimiento({ cuentas, auditorias, fallos });
  // Permisos del rol Administrador, modificables por la prueba.
  const asignados = { lista: permisos };
  // Reloj controlado del servicio de restablecimiento.
  const reloj = { ahora: INICIO };
  // Acumula todo lo que se escriba en los registros del proceso.
  const registros = [];
  // Guarda las funciones originales.
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  // Sustituye cada función por un colector.
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  // Restaura al terminar la prueba.
  t.after(() => Object.assign(console, originales));
  // Repositorios dobles.
  const repositorios = {
    // Alta de cuentas sin uso.
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    // Lectura por correo, con fallo simulable.
    cuentas: { buscarCuentaPorCorreo: async (correo) => { if (fallos.buscarCuenta) throw new Error('SELECT secreto-interno'); return cuentas.find((c) => c.correo === correo) ?? null; } },
    // Lectura por identificador.
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    // Permisos del Administrador.
    permisos: { codigosDeRol: async () => asignados.lista },
    // Auditoría transaccional y consulta de cierres de sesión.
    altas: { crearAuditoria: almacen.crearAuditoria, existeSesionCerrada: buscarCierresDoble(auditorias) },
    // Listados sin uso.
    listados: {}
  };
  // Solo con restablecimiento se entregan sus repositorios.
  if (conRestablecimiento) repositorios.restablecimiento = almacen.repositorio;
  // Aplicación compuesta con el reloj del restablecimiento controlado.
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, restablecimiento: { ahoraSegundos: () => reloj.ahora }, entorno });
  // Abre un puerto efímero permitido en el bucle local y lo cierra al terminar.
  const servidor = await abrirServidorLocal(app, t);
  // Envía una solicitud y devuelve estado, cuerpo y cabeceras.
  const pedir = async (method, ruta, { cuerpo, token, crudo, origen } = {}) => {
    // Hace la solicitud real contra el puerto efímero.
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(origen ? { Origin: origen } : {}), ...(cuerpo !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    // Lee el texto de la respuesta.
    const texto = await r.text();
    // Resume la respuesta.
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  // Inicia sesión administrativa y devuelve el JWT.
  const sesionAdmin = async () => (await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: CLAVE_ADMIN } })).cuerpo.token;
  // Inicia sesión de Usuario y devuelve la respuesta completa.
  const iniciarUsuario = (contrasena) => pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: 'titular@example.test', contrasena } });
  // Emite un código para una cuenta con el cuerpo indicado.
  const emitir = (token, id = '2', cuerpo = CUERPO_EMISION) => pedir('POST', `/api/admin/cuentas/${id}/codigo-restablecimiento`, { token, cuerpo });
  // Canjea un código con el correo y la contraseña indicados.
  const canjear = (codigo, { correo = 'titular@example.test', contrasena_nueva = CLAVE_NUEVA } = {}) => pedir('POST', '/api/usuarios/restablecimiento', { cuerpo: { correo, codigo, contrasena_nueva } });
  // Entrega el cliente y las ayudas.
  return { pedir, sesionAdmin, iniciarUsuario, emitir, canjear, cuentas, auditorias, fallos, asignados, reloj, registros, almacen, h };
}

// Resume una respuesta en estado y cuerpo.
const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
// Rechazo uniforme esperado del canje.
const NO_VALIDO = [400, { error: 'codigo_no_valido' }];
// Extrae el nonce de un código.
const nonceDe = (codigo) => codigo.split('.')[3];

// Comprueba que ni las auditorías ni los registros contienen ninguno de los secretos indicados.
function sinSecretos({ auditorias, registros }, secretos) {
  // Todo lo persistido y todo lo registrado, como texto.
  const textos = [JSON.stringify(auditorias), ...registros];
  // Ningún secreto puede aparecer en ningún texto.
  for (const secreto of secretos) for (const texto of textos) assert.equal(texto.includes(secreto), false);
}

// ---------------------------------------------------------------------------------------------------------------------
// Código firmado.
// ---------------------------------------------------------------------------------------------------------------------

// Caso de prueba: composición del código.
test('código: exige clave de 256 bits, reloj y generador de nonce', () => {
  // Cada composición incompleta falla con un mensaje fijo que no incluye la clave.
  for (const opciones of [undefined, {}, { clave: Buffer.alloc(31), ahoraSegundos: () => INICIO }, { clave: 'texto', ahoraSegundos: () => INICIO }, { clave: Buffer.alloc(32, 1) }, { clave: Buffer.alloc(32, 1), ahoraSegundos: () => INICIO, generarNonce: 7 }]) {
    // Falla al componer.
    assert.throws(() => crearCodigoRestablecimiento(opciones), { name: 'TypeError', message: 'Configuración de restablecimiento no válida.' });
  }
});

// Caso de prueba: forma del código, unicidad y vigencia.
test('código: formato acotado, nonce propio en cada emisión, MAC ligado al hash y vigencia de 900 s con límites exactos', () => {
  // Reloj controlado.
  const reloj = { ahora: INICIO };
  // Código con clave ficticia.
  const codigos = crearCodigoRestablecimiento({ clave: randomBytes(32), ahoraSegundos: () => reloj.ahora });
  // Dos emisiones en el mismo segundo para la misma cuenta y el mismo hash.
  const a = codigos.emitir({ idUsuario: '2', passwordHash: 'hash-uno' });
  // Segunda emisión.
  const b = codigos.emitir({ idUsuario: '2', passwordHash: 'hash-uno' });
  // Los códigos son distintos y la expiración coincide.
  assert.notEqual(a.codigo, b.codigo);
  // Misma expiración: emisión más 900 s.
  assert.deepEqual([a.exp, b.exp], [INICIO + 900, INICIO + 900]);
  // Cada código cumple el alfabeto y la longitud acotada.
  for (const { codigo } of [a, b]) assert.match(codigo, /^[A-Za-z0-9._-]{1,512}$/);
  // El máximo declarado es 512 y el código real es mucho menor.
  assert.equal(MAXIMO_CARACTERES_CODIGO, 512);
  // La huella del nonce coincide con la del código emitido y no contiene el nonce.
  const datos = codigos.analizar(a.codigo);
  // Componentes del código.
  assert.deepEqual([datos.idUsuario, datos.exp], ['2', INICIO + 900]);
  // La huella del nonce es SHA-256 hexadecimal.
  assert.equal(a.nonceHuella, huellaNonce(datos.nonce));
  // La huella no revela el nonce.
  assert.equal(a.nonceHuella.includes(datos.nonce), false);
  // Verifica con el hash vigente en el instante de emisión.
  assert.equal(codigos.verificar({ datos, passwordHash: 'hash-uno' }), true);
  // Con otro hash (contraseña cambiada) deja de verificar: uso único.
  assert.equal(codigos.verificar({ datos, passwordHash: 'hash-dos' }), false);
  // Válido a los 899 s.
  reloj.ahora = INICIO + 899;
  // Todavía vigente.
  assert.equal(codigos.verificar({ datos, passwordHash: 'hash-uno' }), true);
  // Vencido a los 900 s (expiración alcanzada) y a los 901 s.
  for (const segundos of [900, 901]) {
    // Avanza el reloj.
    reloj.ahora = INICIO + segundos;
    // Ya no verifica.
    assert.equal(codigos.verificar({ datos, passwordHash: 'hash-uno' }), false);
  }
  // Una expiración manipulada a más de 900 s en el futuro no verifica (y además invalida el MAC).
  reloj.ahora = INICIO - 1000;
  // Fuera de la ventana de vigencia.
  assert.equal(codigos.verificar({ datos, passwordHash: 'hash-uno' }), false);
});

// Caso de prueba: formas inválidas.
test('código: analizar rechaza alfabeto ajeno, vacío, truncado, 513 caracteres, partes alteradas y tipos no textuales', () => {
  // Código base.
  const codigos = crearCodigoRestablecimiento({ clave: randomBytes(32), ahoraSegundos: () => INICIO });
  // Código válido de referencia.
  const { codigo } = codigos.emitir({ idUsuario: '2', passwordHash: 'hash-uno' });
  // Formas inválidas.
  const invalidos = ['', `${codigo.slice(0, -1)}B`, `${codigo.slice(0, -2)}AB`, codigo.slice(0, -1), codigo.slice(0, 10), `${codigo}x`, codigo.replace('r1.', 'r2.'), codigo.replace('.2.', '.02.'), codigo.replace('.2.', '.0.'), `${codigo.slice(0, -1)}!`, 'a'.repeat(513), `${'a'.repeat(512)}`, 7, null, undefined, {}, [codigo]];
  // Todas se rechazan sin lanzar.
  for (const invalido of invalidos) assert.equal(codigos.analizar(invalido), null);
  // Verificar sin datos o sin hash devuelve false sin lanzar.
  assert.equal(codigos.verificar(), false);
  // Sin hash utilizable.
  assert.equal(codigos.verificar({ datos: codigos.analizar(codigo), passwordHash: '' }), false);
  // Emitir exige datos válidos y un nonce de 128 bits.
  assert.throws(() => codigos.emitir({ idUsuario: 'abc', passwordHash: 'x' }), TypeError);
  // Sin hash no se firma.
  assert.throws(() => codigos.emitir({ idUsuario: '2', passwordHash: '' }), TypeError);
  // Un generador que no entrega 16 bytes no se admite.
  assert.throws(() => crearCodigoRestablecimiento({ clave: randomBytes(32), ahoraSegundos: () => INICIO, generarNonce: () => Buffer.alloc(8) }).emitir({ idUsuario: '2', passwordHash: 'x' }), TypeError);
  // Un reloj inválido impide emitir.
  assert.throws(() => crearCodigoRestablecimiento({ clave: randomBytes(32), ahoraSegundos: () => -1 }).emitir({ idUsuario: '2', passwordHash: 'x' }), TypeError);
  // La comparación de huellas de nonce exige la forma exacta.
  assert.equal(huellasNonceIguales('a'.repeat(64), 'a'.repeat(64)), true);
  // Longitud o alfabeto distintos no coinciden.
  assert.deepEqual([huellasNonceIguales('a'.repeat(64), 'b'.repeat(64)), huellasNonceIguales('a', 'a'), huellasNonceIguales(1, 1), huellasNonceIguales('A'.repeat(64), 'A'.repeat(64))], [false, false, false, false]);
  // La huella de un nonce no textual lanza.
  assert.throws(() => huellaNonce(5), TypeError);
  // El código firmado con otra clave no verifica.
  const otra = crearCodigoRestablecimiento({ clave: randomBytes(32), ahoraSegundos: () => INICIO });
  // La verificación con otra clave falla.
  assert.equal(otra.verificar({ datos: codigos.analizar(codigo), passwordHash: 'hash-uno' }), false);
  // La vigencia exportada es 900.
  assert.equal(VIGENCIA_SEGUNDOS, 900);
});

// Caso de prueba: lectura de la clave.
test('RESTABLECIMIENTO_CLAVE ausente, corta o repetida falla cerrada con mensaje fijo sin mostrar el valor', () => {
  // Claves ficticias.
  const valida = nuevaClave();
  // Una clave válida entrega sus bytes.
  assert.equal(leerClaveRestablecimiento({ RESTABLECIMIENTO_CLAVE: valida }).toString('utf8'), valida);
  // 32 caracteres Unicode exactos, con uno fuera del plano básico (dos unidades UTF-16), cuentan como 32 y se aceptan.
  assert.doesNotThrow(() => leerClaveRestablecimiento({ RESTABLECIMIENTO_CLAVE: `${'a'.repeat(31)}😀` }));
  // Casos inválidos: ausente, corta, no textual, heredada y repetida respecto de cada otra clave.
  const compartida = nuevaClave();
  // Entornos inválidos.
  const entornos = [{}, { RESTABLECIMIENTO_CLAVE: 'corta' }, { RESTABLECIMIENTO_CLAVE: 'a'.repeat(31) }, { RESTABLECIMIENTO_CLAVE: 12345 }, Object.create({ RESTABLECIMIENTO_CLAVE: valida }), null, { RESTABLECIMIENTO_CLAVE: compartida, REVOCACION_CLAVE: compartida }, { RESTABLECIMIENTO_CLAVE: compartida, JWT_CLAVE_USUARIO: compartida }, { RESTABLECIMIENTO_CLAVE: compartida, JWT_CLAVE_ADMIN: compartida }];
  // Cada uno falla con el mensaje fijo.
  for (const entorno of entornos) {
    // Captura el error para revisar que no revele la clave.
    let error;
    // Intenta leer.
    try { leerClaveRestablecimiento(entorno); } catch (e) { error = e; }
    // Mensaje fijo y sin valores.
    assert.deepEqual([error?.name, error?.message], ['TypeError', 'Configuración de restablecimiento no válida.']);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Repositorio.
// ---------------------------------------------------------------------------------------------------------------------

// Crea un modelo doble que anota las opciones y responde con lo indicado.
const modeloDoble = (respuesta) => ({ opciones: [], sequelize: new SequelizeSimulado(), async findOne(opciones) { this.opciones.push(opciones); if (respuesta instanceof Error) throw respuesta; return respuesta; }, async update(valores, opciones) { this.opciones.push({ valores, ...opciones }); if (respuesta instanceof Error) throw respuesta; return respuesta; } });
// Limitador con límites amplios para las pruebas del servicio.
const limitadorAmplio = () => crearLimitadorIntentos({ ahora: () => Math.floor(performance.now()), ventanaFallosMs: 900000, maximoFallosPorOrigen: 1000, maximoFallosPorCuentaYOrigen: 1000, ventanaVolumenMs: 60000, maximoVolumenPorOrigen: 1000, maximoClaves: 1000, maximoTrabajos: 50, maximoUnidadesClave: 400 });
// Hash con la forma Argon2id aprobada, fabricado sin contraseña real.
const HASH_FORMA = `$argon2id$v=19$m=19456,t=2,p=1$${'A'.repeat(22)}$${'B'.repeat(43)}`;

// Caso de prueba: composición del repositorio.
test('repositorio: exige modelos con findOne y update, rol y el enlace de parámetros y expone solo tres operaciones', () => {
  // Modelo válido.
  const usuarioModel = modeloDoble(null);
  // Auditoría válida.
  const auditoriaModel = modeloDoble(null);
  // Cada composición incompleta falla con un mensaje fijo.
  for (const modelos of [undefined, {}, { usuarioModel, auditoriaModel }, { usuarioModel, rolModel: {} }, { rolModel: {}, auditoriaModel }, { usuarioModel: { findOne() {}, update() {} }, rolModel: {}, auditoriaModel }]) {
    // Falla al componer.
    assert.throws(() => crearRestablecimientoRepository(modelos), { name: 'TypeError', message: 'Modelos de restablecimiento incompletos.' });
  }
  // La composición completa expone solo tres operaciones y no admite añadir otras.
  const repositorio = crearRestablecimientoRepository({ usuarioModel, rolModel: {}, auditoriaModel });
  // Operaciones expuestas.
  assert.deepEqual(Object.keys(repositorio).sort(), ['actualizarPasswordHash', 'leerCuentaParaRestablecer', 'leerUltimaEmision']);
  // Objeto congelado.
  assert.throws(() => { repositorio.otra = () => {}; }, TypeError);
});

// Caso de prueba: lectura de la cuenta.
test('repositorio: lee la cuenta con parámetros enlazados y FOR UPDATE en transacción, y falla cerrado sin SQL', async () => {
  // Fila con el hash vigente.
  const usuarioModel = modeloDoble({ id_usuario: '2', estado: 'activo', password_hash: HASH_FORMA, rol: { nombre: 'Usuario' } });
  // Repositorio sobre los dobles.
  const repositorio = crearRestablecimientoRepository({ usuarioModel, rolModel: {}, auditoriaModel: modeloDoble(null) });
  // Transacción doble con el bloqueo de Sequelize.
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  // Lee dentro de la transacción.
  assert.deepEqual(await repositorio.leerCuentaParaRestablecer('2', transaction), { id_usuario: '2', rol: 'Usuario', estado: 'activo', password_hash: HASH_FORMA });
  // La consulta usa el marcador enlazado, bloquea la fila y no registra la consulta.
  const consulta = usuarioModel.opciones[0];
  // Marcador y valor aparte.
  assert.deepEqual([consulta.where.id_usuario[SequelizeSimulado.Op.eq], consulta.bind], [{ literal: 'CAST($idUsuario AS SIGNED)' }, { idUsuario: '2' }]);
  // Bloqueo, transacción y registro.
  assert.deepEqual([consulta.lock, consulta.transaction === transaction, consulta.logging], ['UPDATE', true, false]);
  // Cuenta inexistente.
  assert.equal(await crearRestablecimientoRepository({ usuarioModel: modeloDoble(null), rolModel: {}, auditoriaModel: modeloDoble(null) }).leerCuentaParaRestablecer('2'), null);
  // Filas incoherentes y fallo de la base.
  for (const respuesta of [{ id_usuario: '2', estado: 'activo', password_hash: HASH_FORMA, rol: null }, { id_usuario: '2', estado: 7, password_hash: HASH_FORMA, rol: { nombre: 'Usuario' } }, { id_usuario: '2', estado: 'activo', password_hash: null, rol: { nombre: 'Usuario' } }, new Error('SELECT secreto-interno')]) {
    // Repositorio con esa respuesta.
    const repo = crearRestablecimientoRepository({ usuarioModel: modeloDoble(respuesta), rolModel: {}, auditoriaModel: modeloDoble(null) });
    // Falla con un error fijo, sin causa ni SQL.
    await assert.rejects(repo.leerCuentaParaRestablecer('2'), (e) => e instanceof ErrorRestablecimientoRepository && e.codigo === 'consulta_fallida' && !e.message.includes('secreto') && e.cause === undefined);
  }
  // Un identificador inválido no consulta.
  await assert.rejects(repositorio.leerCuentaParaRestablecer('abc'), (e) => e.codigo === 'entrada_invalida');
});

// Caso de prueba: última emisión.
test('repositorio: la última emisión se lee por titular enlazado y orden descendente, admite JSON como texto y falla cerrado', async () => {
  // Detalle como objeto.
  const auditoriaModel = modeloDoble({ detalle: { resultado: 'exito', nonce_huella: 'a'.repeat(64), exp: INICIO + 900 } });
  // Repositorio sobre los dobles.
  const repositorio = crearRestablecimientoRepository({ usuarioModel: modeloDoble(null), rolModel: {}, auditoriaModel });
  // Entrega solo huella y expiración.
  assert.deepEqual(await repositorio.leerUltimaEmision('2', { id: 't' }), { nonce_huella: 'a'.repeat(64), exp: INICIO + 900 });
  // Filtro por titular enlazado y acción, en orden descendente por clave primaria.
  const consulta = auditoriaModel.opciones[0];
  // Titular enlazado.
  assert.deepEqual([consulta.where.id_usuario[SequelizeSimulado.Op.eq], consulta.bind, consulta.where.accion], [{ literal: 'CAST($idUsuario AS SIGNED)' }, { idUsuario: '2' }, ACCION_EMISION]);
  // Última primero.
  assert.deepEqual(consulta.order, [['id_auditoria', 'DESC']]);
  // El conector puede entregar el JSON como texto.
  const comoTexto = crearRestablecimientoRepository({ usuarioModel: modeloDoble(null), rolModel: {}, auditoriaModel: modeloDoble({ detalle: JSON.stringify({ nonce_huella: 'b'.repeat(64), exp: 5 }) }) });
  // Interpreta el texto.
  assert.deepEqual(await comoTexto.leerUltimaEmision('2'), { nonce_huella: 'b'.repeat(64), exp: 5 });
  // Sin emisión.
  assert.equal(await crearRestablecimientoRepository({ usuarioModel: modeloDoble(null), rolModel: {}, auditoriaModel: modeloDoble(null) }).leerUltimaEmision('2'), null);
  // Detalles incoherentes y fallo de la base.
  for (const respuesta of [{ detalle: null }, { detalle: 'no-json' }, { detalle: { nonce_huella: 1, exp: 1 } }, { detalle: { nonce_huella: 'x', exp: 'y' } }, new Error('SELECT secreto-interno')]) {
    // Repositorio con esa respuesta.
    const repo = crearRestablecimientoRepository({ usuarioModel: modeloDoble(null), rolModel: {}, auditoriaModel: modeloDoble(respuesta) });
    // Falla con un error fijo.
    await assert.rejects(repo.leerUltimaEmision('2'), (e) => e.codigo === 'consulta_fallida' && !e.message.includes('secreto'));
  }
  // Identificador inválido.
  await assert.rejects(repositorio.leerUltimaEmision(2), (e) => e.codigo === 'entrada_invalida');
});

// Caso de prueba: cambio condicionado del hash.
test('repositorio: el cambio del hash es condicionado al hash leído y a la cuenta activa, exige transacción y valida el hash nuevo', async () => {
  // Una fila afectada.
  const usuarioModel = modeloDoble([1]);
  // Repositorio sobre los dobles.
  const repositorio = crearRestablecimientoRepository({ usuarioModel, rolModel: {}, auditoriaModel: modeloDoble(null) });
  // Datos válidos del cambio.
  const datos = { idUsuario: '2', hashAnterior: 'hash-anterior', hashNuevo: HASH_FORMA, fecha: new Date(INICIO * 1000) };
  // Transacción abierta.
  const transaction = { id: 't' };
  // Una fila afectada.
  assert.equal(await repositorio.actualizarPasswordHash(datos, transaction), 1);
  // La condición incluye titular, hash leído y estado activo, y se escribe hash y fecha.
  const consulta = usuarioModel.opciones[0];
  // Condición.
  assert.deepEqual(consulta.where, { id_usuario: '2', password_hash: 'hash-anterior', estado: 'activo' });
  // Valores escritos y transacción.
  assert.deepEqual([consulta.valores, consulta.transaction], [{ password_hash: HASH_FORMA, updated_at: datos.fecha }, transaction]);
  // Cero filas afectadas se informa tal cual.
  assert.equal(await crearRestablecimientoRepository({ usuarioModel: modeloDoble([0]), rolModel: {}, auditoriaModel: modeloDoble(null) }).actualizarPasswordHash(datos, transaction), 0);
  // Sin transacción no se escribe.
  await assert.rejects(repositorio.actualizarPasswordHash(datos), (e) => e.codigo === 'transaccion_requerida');
  // Entradas inválidas no escriben: id, hash anterior vacío, hash nuevo sin la forma aprobada y fecha inválida.
  for (const cambio of [{ idUsuario: 'abc' }, { hashAnterior: '' }, { hashNuevo: 'texto-plano' }, { fecha: 'ayer' }]) {
    // Rechaza con código fijo.
    await assert.rejects(repositorio.actualizarPasswordHash({ ...datos, ...cambio }, transaction), (e) => e.codigo === 'entrada_invalida');
  }
  // Una respuesta incoherente o un fallo se informan sin SQL.
  for (const respuesta of [[2], 'x', new Error('UPDATE secreto-interno')]) {
    // Repositorio con esa respuesta.
    const repo = crearRestablecimientoRepository({ usuarioModel: modeloDoble(respuesta), rolModel: {}, auditoriaModel: modeloDoble(null) });
    // Falla con un error fijo.
    await assert.rejects(repo.actualizarPasswordHash(datos, transaction), (e) => e.codigo === 'escritura_fallida' && !e.message.includes('secreto'));
  }
});

// Caso de prueba: composición incompleta del servicio.
test('servicio: sin todas sus dependencias no se compone', () => {
  // Cada composición incompleta falla con un mensaje fijo.
  for (const dependencias of [undefined, {}, { repositorio: {} }]) {
    // Falla al componer.
    assert.throws(() => crearRestablecimientoService(dependencias), { name: 'TypeError', message: 'Dependencias de restablecimiento incompletas.' });
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// OP7: emisión.
// ---------------------------------------------------------------------------------------------------------------------

// Caso de prueba: sesión y permiso.
test('OP7: 401 sin sesión o con token de Usuario, 403 sin permiso reservado o sin ser Administrador, y el permiso se exige antes que el cuerpo', async (t) => {
  // Aplicación con solo los permisos de carga.
  const { pedir, sesionAdmin, iniciarUsuario, asignados, cuentas, auditorias } = await montar(t, { permisos: [...PERMISOS_CARGA] });
  // Ruta de emisión para el titular.
  const ruta = '/api/admin/cuentas/2/codigo-restablecimiento';
  // Sin cabecera Authorization.
  const sin = await pedir('POST', ruta, { cuerpo: CUERPO_EMISION });
  // Responde 401 y sin caché.
  assert.deepEqual([sin.estado, sin.cuerpo, sin.cabeceras.get('cache-control')], [401, { error: 'sesion_no_valida' }, 'no-store']);
  // Con un token que no es un JWT.
  assert.deepEqual(resumen(await pedir('POST', ruta, { cuerpo: CUERPO_EMISION, token: 'a'.repeat(40) })), [401, { error: 'sesion_no_valida' }]);
  // El JWT de Usuario tiene otra audiencia y no sirve en el panel.
  const usuario = (await iniciarUsuario(CLAVE_TITULAR)).cuerpo.token;
  // Responde 401.
  assert.deepEqual(resumen(await pedir('POST', ruta, { cuerpo: CUERPO_EMISION, token: usuario })), [401, { error: 'sesion_no_valida' }]);
  // Administrador sin el permiso reservado.
  const token = await sesionAdmin();
  // Responde 403 sin escribir nada; incluso con un cuerpo inválido se responde 403 porque el permiso se exige antes de leer el cuerpo.
  for (const cuerpo of [CUERPO_EMISION, { cualquier: 'cosa' }]) assert.deepEqual(resumen(await pedir('POST', ruta, { cuerpo, token })), [403, { error: 'sin_permiso' }]);
  // Ninguna emisión quedó registrada.
  assert.equal(auditorias.some((a) => a.accion === ACCION_EMISION), false);
  // Otro permiso distinto del reservado tampoco basta.
  asignados.lista = [...PERMISOS_CARGA, 'edad.verificar'];
  // Sigue denegado.
  assert.equal((await pedir('POST', ruta, { cuerpo: CUERPO_EMISION, token })).estado, 403);
  // Al asignarse el permiso reservado la misma sesión emite.
  asignados.lista = [...PERMISOS_CARGA, PERMISO];
  // Emite.
  assert.equal((await pedir('POST', ruta, { cuerpo: CUERPO_EMISION, token })).estado, 201);
  // Si el rol del Administrador cambia a Usuario, el rol actual manda y responde 403.
  cuentas[0].rol = 'Usuario';
  // Responde 403.
  assert.deepEqual(resumen(await pedir('POST', ruta, { cuerpo: CUERPO_EMISION, token })), [403, { error: 'sin_permiso' }]);
});

// Caso de prueba: entrada inválida.
test('OP7: 400 entrada_invalida por cuerpo mal formado, campos no listados, identidad_verificada distinta de true, contraseña vacía o no textual e id inválido; 413 por cuerpo grande', async (t) => {
  // Aplicación con permiso.
  const { pedir, sesionAdmin, auditorias } = await montar(t);
  // Sesión administrativa.
  const token = await sesionAdmin();
  // Cuerpos inválidos.
  const cuerpos = [{}, { identidad_verificada: true }, { contrasena_actual: CLAVE_ADMIN }, { identidad_verificada: false, contrasena_actual: CLAVE_ADMIN }, { identidad_verificada: 'true', contrasena_actual: CLAVE_ADMIN }, { identidad_verificada: 1, contrasena_actual: CLAVE_ADMIN }, { identidad_verificada: true, contrasena_actual: '' }, { identidad_verificada: true, contrasena_actual: null }, { identidad_verificada: true, contrasena_actual: 5 }, { identidad_verificada: true, contrasena_actual: CLAVE_ADMIN, extra: 1 }, { identidad_verificada: true, contrasena_actual: CLAVE_ADMIN, id_usuario: '9' }, [], 'texto', null];
  // Cada uno responde 400 sin escribir.
  for (const cuerpo of cuerpos) assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas/2/codigo-restablecimiento', { cuerpo, token })), [400, { error: 'entrada_invalida' }]);
  // JSON mal formado.
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas/2/codigo-restablecimiento', { crudo: '{no-json', token })), [400, { error: 'entrada_invalida' }]);
  // Sin cuerpo.
  assert.deepEqual(resumen(await pedir('POST', '/api/admin/cuentas/2/codigo-restablecimiento', { token })), [400, { error: 'entrada_invalida' }]);
  // Identificadores inválidos en la ruta.
  for (const id of ['abc', '0', '05', '-1']) assert.deepEqual(resumen(await pedir('POST', `/api/admin/cuentas/${id}/codigo-restablecimiento`, { cuerpo: CUERPO_EMISION, token })), [400, { error: 'entrada_invalida' }]);
  // Cuerpo mayor de 4 kb.
  assert.equal((await pedir('POST', '/api/admin/cuentas/2/codigo-restablecimiento', { cuerpo: { ...CUERPO_EMISION, x: 'a'.repeat(5000) }, token })).estado, 413);
  // Ninguna solicitud inválida escribió una emisión.
  assert.equal(auditorias.some((a) => a.accion === ACCION_EMISION), false);
});

// Caso de prueba: reautenticación y límites.
test('OP7: reautenticación incorrecta 403 reautenticacion_invalida, y tras 5 fallos 429 demasiadas_solicitudes aunque la contraseña sea correcta', async (t) => {
  // Aplicación con permiso.
  const { pedir, sesionAdmin, emitir, auditorias } = await montar(t);
  // Sesión administrativa.
  const token = await sesionAdmin();
  // Cinco contraseñas incorrectas.
  for (let intento = 0; intento < 5; intento += 1) assert.deepEqual(resumen(await emitir(token, '2', { identidad_verificada: true, contrasena_actual: 'incorrecta' })), [403, { error: 'reautenticacion_invalida' }]);
  // El sexto intento, incluso correcto, queda limitado.
  assert.deepEqual(resumen(await emitir(token)), [429, { error: 'demasiadas_solicitudes' }]);
  // Nunca se emitió nada ni se registró la contraseña.
  assert.equal(auditorias.some((a) => a.accion === ACCION_EMISION), false);
  // La contraseña de reautenticación sigue siendo accesible solo como entrada: la sesión se mantiene.
  assert.equal(typeof token, 'string');
  // Un Administrador con la reautenticación correcta no acumula fallos: 10 emisiones seguidas en otra aplicación.
  const otra = await montar(t);
  // Sesión administrativa.
  const tokenOtra = await otra.sesionAdmin();
  // Diez emisiones correctas.
  for (let n = 0; n < 10; n += 1) assert.equal((await otra.emitir(tokenOtra)).estado, 201);
  // La undécima en la ventana de 15 minutos se limita.
  assert.deepEqual(resumen(await otra.emitir(tokenOtra)), [429, { error: 'demasiadas_solicitudes' }]);
});

// Caso de prueba: destinos no aptos.
test('OP7: 403 operacion_sobre_si_mismo, 404 no_encontrado (inexistente) y 409 cuenta_no_apta (inactiva), sin emitir', async (t) => {
  // Aplicación con permiso.
  const { sesionAdmin, emitir, auditorias } = await montar(t);
  // Sesión administrativa.
  const token = await sesionAdmin();
  // Propia cuenta.
  assert.deepEqual(resumen(await emitir(token, '1')), [403, { error: 'operacion_sobre_si_mismo' }]);
  // Cuenta inexistente.
  assert.deepEqual(resumen(await emitir(token, '99')), [404, { error: 'no_encontrado' }]);
  // Cuenta inactiva.
  assert.deepEqual(resumen(await emitir(token, '4')), [409, { error: 'cuenta_no_apta' }]);
  // Ninguna escribió una fila de emisión.
  assert.equal(auditorias.some((a) => a.accion === ACCION_EMISION), false);
});

const CLAVE_AJENA = 'clave-ajena-ficticia';
const CORREO_OTRO_ADMIN = 'otro-admin@example.test';

test('OP7: emite a otro Administrador activo (201), nunca a la propia cuenta, y la auditoría lleva rol_destino sin datos personales', async (t) => {
  const { sesionAdmin, emitir, auditorias, registros, cuentas } = await montar(t);
  const token = await sesionAdmin();
  const r = await emitir(token, '3');
  assert.deepEqual([r.estado, r.cuerpo.vigencia_segundos, r.cabeceras.get('cache-control')], [201, 900, 'no-store']);
  const fila = auditorias.find((a) => a.accion === ACCION_EMISION);
  assert.deepEqual([fila.id_usuario, fila.id_registro, fila.detalle.rol_destino, fila.detalle.resultado], ['3', '1', 'Administrador', 'exito']);
  assert.deepEqual(Object.keys(fila.detalle).sort(), ['exp', 'identidad_verificada', 'nonce_huella', 'resultado', 'rol_destino', 'vigencia_segundos']);
  assert.deepEqual(resumen(await emitir(token, '1')), [403, { error: 'operacion_sobre_si_mismo' }]);
  assert.equal(auditorias.filter((a) => a.accion === ACCION_EMISION).length, 1);
  sinSecretos({ auditorias, registros }, [r.cuerpo.codigo, nonceDe(r.cuerpo.codigo), CORREO_OTRO_ADMIN, 'admin@example.test']);
  assert.deepEqual([cuentas[2].rol, cuentas[2].estado], ['Administrador', 'activo']);
});

test('OP8: canjea una cuenta Administrador activa, cambia su hash, invalida sus sesiones administrativas previas y no altera su rol ni su estado', async (t) => {
  const { pedir, sesionAdmin, emitir, canjear, cuentas, auditorias, registros } = await montar(t);
  const emisor = await sesionAdmin();
  const previa = (await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: CORREO_OTRO_ADMIN, contrasena: CLAVE_AJENA } })).cuerpo.token;
  const emitirComoOtroAdmin = (token, contrasena_actual) => emitir(token, '2', { identidad_verificada: true, contrasena_actual });
  assert.equal((await emitirComoOtroAdmin(previa, CLAVE_AJENA)).estado, 201);
  const { codigo } = (await emitir(emisor, '3')).cuerpo;
  const hashAnterior = cuentas[2].password_hash;
  assert.deepEqual(resumen(await canjear(codigo, { correo: CORREO_OTRO_ADMIN })), [200, { restablecido: true }]);
  assert.notEqual(cuentas[2].password_hash, hashAnterior);
  assert.deepEqual(resumen(await emitirComoOtroAdmin(previa, CLAVE_AJENA)), [401, { error: 'sesion_no_valida' }]);
  assert.equal((await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: CORREO_OTRO_ADMIN, contrasena: CLAVE_AJENA } })).estado, 401);
  const nueva = await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: CORREO_OTRO_ADMIN, contrasena: CLAVE_NUEVA } });
  assert.equal(nueva.estado, 200);
  assert.equal((await emitirComoOtroAdmin(nueva.cuerpo.token, CLAVE_NUEVA)).estado, 201);
  assert.deepEqual([cuentas[2].rol, cuentas[2].estado], ['Administrador', 'activo']);
  assert.deepEqual(resumen(await canjear(codigo, { correo: CORREO_OTRO_ADMIN })), NO_VALIDO);
  const fila = auditorias.find((a) => a.accion === ACCION_CANJE);
  assert.deepEqual([fila.id_usuario, fila.id_registro, fila.detalle], ['3', '3', { resultado: 'exito' }]);
  sinSecretos({ auditorias, registros }, [codigo, nonceDe(codigo), CLAVE_NUEVA, CLAVE_AJENA, hashAnterior, CORREO_OTRO_ADMIN]);
});

test('OP8: un código no sirve para otra cuenta, sea Administrador o Usuario, y la cuenta Administrador inactiva da el rechazo uniforme', async (t) => {
  const { pedir, sesionAdmin, emitir, canjear, cuentas } = await montar(t);
  const token = await sesionAdmin();
  const paraAdmin = (await emitir(token, '3')).cuerpo.codigo;
  const paraUsuario = (await emitir(token, '2')).cuerpo.codigo;
  assert.deepEqual(resumen(await canjear(paraAdmin, { correo: 'admin@example.test' })), NO_VALIDO);
  assert.deepEqual(resumen(await canjear(paraAdmin, { correo: 'titular@example.test' })), NO_VALIDO);
  assert.deepEqual(resumen(await canjear(paraUsuario, { correo: CORREO_OTRO_ADMIN })), NO_VALIDO);
  cuentas[2].estado = 'inactivo';
  assert.deepEqual(resumen(await canjear(paraAdmin, { correo: CORREO_OTRO_ADMIN })), NO_VALIDO);
  assert.deepEqual(resumen(await emitir(token, '3')), [409, { error: 'cuenta_no_apta' }]);
  cuentas[2].estado = 'activo';
  assert.deepEqual(resumen(await canjear(paraAdmin, { correo: CORREO_OTRO_ADMIN, contrasena_nueva: CLAVE_NUEVA })), [200, { restablecido: true }]);
  assert.equal((await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: CORREO_OTRO_ADMIN, contrasena: CLAVE_NUEVA } })).estado, 200);
});

test('OP8: la reemisión dentro del mismo segundo invalida el código anterior también para un Administrador', async (t) => {
  const { sesionAdmin, emitir, canjear, auditorias } = await montar(t);
  const token = await sesionAdmin();
  const primero = (await emitir(token, '3')).cuerpo;
  const segundo = (await emitir(token, '3')).cuerpo;
  assert.deepEqual([primero.vigente_hasta === segundo.vigente_hasta, primero.codigo === segundo.codigo], [true, false]);
  assert.equal(auditorias.filter((a) => a.accion === ACCION_EMISION && a.id_usuario === '3').length, 2);
  assert.deepEqual(resumen(await canjear(primero.codigo, { correo: CORREO_OTRO_ADMIN })), NO_VALIDO);
  assert.deepEqual(resumen(await canjear(segundo.codigo, { correo: CORREO_OTRO_ADMIN })), [200, { restablecido: true }]);
  assert.deepEqual(resumen(await canjear(primero.codigo, { correo: CORREO_OTRO_ADMIN })), NO_VALIDO);
});

// Caso de prueba: emisión correcta.
test('OP7: 201 con código, vigencia de 900 s y no-store; la fila de auditoría tiene la forma aprobada y ni ella ni los registros contienen el código ni el nonce', async (t) => {
  // Aplicación con permiso.
  const capturas = await montar(t);
  // Desestructura lo necesario.
  const { sesionAdmin, emitir, auditorias, registros } = capturas;
  // Sesión administrativa.
  const token = await sesionAdmin();
  // Emisión correcta.
  const r = await emitir(token);
  // Estado, vigencia y no-store.
  assert.deepEqual([r.estado, r.cuerpo.vigencia_segundos, r.cabeceras.get('cache-control')], [201, 900, 'no-store']);
  // Campos de la respuesta: el código y su vigencia.
  assert.deepEqual(Object.keys(r.cuerpo).sort(), ['codigo', 'vigencia_segundos', 'vigente_hasta']);
  // El vencimiento es la emisión más 900 s.
  assert.equal(r.cuerpo.vigente_hasta, new Date((INICIO + 900) * 1000).toISOString());
  // El código tiene la forma acotada.
  assert.match(r.cuerpo.codigo, /^[A-Za-z0-9._-]{1,512}$/);
  // Fila de emisión.
  const fila = auditorias.find((a) => a.accion === ACCION_EMISION);
  // Titular en id_usuario y actor en id_registro.
  assert.deepEqual([fila.id_usuario, fila.entidad, fila.id_registro], ['2', 'usuarios', '1']);
  // TSK-118-C1 (11.1.3 §3.7 y §4.5): el detalle lleva resultado, la declaración de identidad verificada, la vigencia, la huella SHA-256 del nonce y la expiración.
  assert.deepEqual(Object.keys(fila.detalle).sort(), ['exp', 'identidad_verificada', 'nonce_huella', 'resultado', 'rol_destino', 'vigencia_segundos']);
  // Valores exactos; la huella corresponde al nonce del código entregado, que no se guarda.
  assert.deepEqual(fila.detalle, { resultado: 'exito', rol_destino: 'Usuario', identidad_verificada: true, vigencia_segundos: 900, nonce_huella: huellaNonce(nonceDe(r.cuerpo.codigo)), exp: INICIO + 900 });
  // Fecha del reloj del servicio.
  assert.equal(fila.fecha.getTime(), INICIO * 1000);
  // Ni las auditorías ni los registros contienen el código, sus partes ni las contraseñas.
  sinSecretos({ auditorias, registros }, [r.cuerpo.codigo, nonceDe(r.cuerpo.codigo), r.cuerpo.codigo.split('.')[4], CLAVE_ADMIN, CLAVE_TITULAR]);
  // La ruta se registra sin el identificador de la cuenta.
  assert.equal(registros.includes('POST /api/admin/cuentas/:id/codigo-restablecimiento -> 201'), true);
});

// Caso de prueba: falla cerrada de la auditoría.
test('OP7: si falla la auditoría o la lectura de la cuenta responde 503 no_disponible sin código y sin dejar fila', async (t) => {
  // Aplicación con permiso.
  const { sesionAdmin, emitir, auditorias, fallos, registros } = await montar(t);
  // Sesión administrativa.
  const token = await sesionAdmin();
  // Falla la auditoría de emisión.
  fallos.auditar = (datos) => datos.accion === ACCION_EMISION;
  // Intento de emisión.
  const r = await emitir(token);
  // 503 sin código.
  assert.deepEqual(resumen(r), [503, { error: 'no_disponible' }]);
  // No hay fila de emisión.
  assert.equal(auditorias.some((a) => a.accion === ACCION_EMISION), false);
  // Falla la lectura de la cuenta.
  fallos.auditar = undefined;
  // Se activa el fallo de lectura.
  fallos.leerCuenta = true;
  // Intento de emisión.
  assert.deepEqual(resumen(await emitir(token)), [503, { error: 'no_disponible' }]);
  // Los registros no contienen el mensaje interno.
  sinSecretos({ auditorias, registros }, ['secreto-interno']);
});

// Caso de prueba: emisiones concurrentes y dentro del mismo segundo.
test('OP7: emisiones concurrentes en el mismo segundo producen códigos distintos y cada una deja su fila sin código ni nonce', async (t) => {
  // Aplicación con permiso.
  const { sesionAdmin, emitir, auditorias, registros } = await montar(t);
  // Sesión administrativa.
  const token = await sesionAdmin();
  // Tres emisiones en paralelo con el reloj congelado.
  const respuestas = await Promise.all([emitir(token), emitir(token), emitir(token)]);
  // Todas tienen éxito.
  assert.deepEqual(respuestas.map((r) => r.estado), [201, 201, 201]);
  // Los códigos son todos distintos y comparten la expiración.
  const codigos = respuestas.map((r) => r.cuerpo.codigo);
  // Sin repeticiones.
  assert.equal(new Set(codigos).size, 3);
  // Misma expiración en el mismo segundo.
  assert.equal(new Set(respuestas.map((r) => r.cuerpo.vigente_hasta)).size, 1);
  // Cada emisión dejó su propia fila.
  assert.equal(auditorias.filter((a) => a.accion === ACCION_EMISION).length, 3);
  // Las filas tienen huellas de nonce distintas.
  assert.equal(new Set(auditorias.filter((a) => a.accion === ACCION_EMISION).map((a) => a.detalle.nonce_huella)).size, 3);
  // Ningún código ni nonce aparece en auditorías ni registros.
  sinSecretos({ auditorias, registros }, codigos.flatMap((codigo) => [codigo, nonceDe(codigo)]));
});

// ---------------------------------------------------------------------------------------------------------------------
// OP8: canje.
// ---------------------------------------------------------------------------------------------------------------------

// Caso de prueba: canje feliz, uso único y sesiones previas.
test('OP8: canje correcto cambia el hash, no devuelve credencial, el segundo canje del mismo código falla, las sesiones previas quedan inválidas y solo sirve la contraseña nueva', async (t) => {
  // Aplicación con permiso.
  const contexto = await montar(t);
  // Desestructura lo necesario.
  const { pedir, sesionAdmin, iniciarUsuario, emitir, canjear, cuentas, auditorias, registros } = contexto;
  // Sesión del titular anterior al canje.
  const anterior = (await iniciarUsuario(CLAVE_TITULAR)).cuerpo.token;
  // El perfil responde con la sesión anterior.
  assert.equal((await pedir('GET', '/api/usuarios/perfil', { token: anterior })).estado, 200);
  // Emisión por el Administrador.
  const { codigo } = (await emitir(await sesionAdmin())).cuerpo;
  // Hash anterior del titular.
  const hashAnterior = cuentas[1].password_hash;
  // Canje por el titular.
  const r = await canjear(codigo);
  // 200 con restablecido true, sin credencial y sin caché.
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [200, { restablecido: true }, 'no-store']);
  // El hash cambió y es un Argon2id nuevo.
  assert.notEqual(cuentas[1].password_hash, hashAnterior);
  // Forma Argon2id del hash nuevo.
  assert.match(cuentas[1].password_hash, /^\$argon2id\$/);
  // Segundo canje del mismo código: uso único.
  assert.deepEqual(resumen(await canjear(codigo)), NO_VALIDO);
  // La sesión emitida antes del canje queda inválida por la huella del hash (TSK-114).
  assert.deepEqual(resumen(await pedir('GET', '/api/usuarios/perfil', { token: anterior })), [401, { error: 'sesion_no_valida' }]);
  // La contraseña anterior ya no sirve y la nueva sí.
  assert.equal((await iniciarUsuario(CLAVE_TITULAR)).estado, 401);
  // Con la contraseña nueva se inicia sesión.
  assert.equal((await iniciarUsuario(CLAVE_NUEVA)).estado, 200);
  // Fila de canje con la forma aprobada.
  const fila = auditorias.find((a) => a.accion === ACCION_CANJE);
  // Titular como usuario y registro, y solo el resultado en el detalle.
  assert.deepEqual([fila.id_usuario, fila.entidad, fila.id_registro, fila.detalle], ['2', 'usuarios', '2', { resultado: 'exito' }]);
  // Fecha del reloj del servicio.
  assert.equal(fila.fecha.getTime(), INICIO * 1000);
  // Ni las auditorías ni los registros contienen el código, las contraseñas, el correo ni los hashes.
  sinSecretos({ auditorias, registros }, [codigo, nonceDe(codigo), CLAVE_NUEVA, CLAVE_TITULAR, CLAVE_ADMIN, 'titular@example.test', hashAnterior, cuentas[1].password_hash]);
  // La ruta se registra sin identificadores.
  assert.equal(registros.includes('POST /api/usuarios/restablecimiento -> 200'), true);
});

// Caso de prueba: reemisión en el mismo segundo.
test('OP8: la reemisión invalida el código anterior incluso dentro del mismo segundo y solo el último canjea', async (t) => {
  // Aplicación con permiso.
  const { sesionAdmin, emitir, canjear, auditorias } = await montar(t);
  // Sesión administrativa.
  const token = await sesionAdmin();
  // Dos emisiones con el reloj congelado: mismo segundo, misma cuenta.
  const primero = (await emitir(token)).cuerpo;
  // Segunda emisión.
  const segundo = (await emitir(token)).cuerpo;
  // Misma expiración y códigos distintos.
  assert.deepEqual([primero.vigente_hasta === segundo.vigente_hasta, primero.codigo === segundo.codigo], [true, false]);
  // Hay dos filas de emisión del mismo titular.
  assert.equal(auditorias.filter((a) => a.accion === ACCION_EMISION && a.id_usuario === '2').length, 2);
  // El primer código fue invalidado por la re-emisión.
  assert.deepEqual(resumen(await canjear(primero.codigo)), NO_VALIDO);
  // El segundo canjea.
  assert.deepEqual(resumen(await canjear(segundo.codigo)), [200, { restablecido: true }]);
  // Y tras canjear cualquiera, el primero sigue rechazado.
  assert.deepEqual(resumen(await canjear(primero.codigo)), NO_VALIDO);
  // Una nueva emisión después del canje vuelve a funcionar y deja el mismo patrón: solo el último vale.
  const tercero = (await emitir(token)).cuerpo;
  // Canjea el último con otra contraseña.
  assert.deepEqual(resumen(await canjear(tercero.codigo, { contrasena_nueva: 'otra-contrasena-nueva' })), [200, { restablecido: true }]);
});

// Caso de prueba: vigencia.
test('OP8: el código vale a los 899 s y deja de valer a los 900 s y 901 s', async (t) => {
  // Instantes de canje y resultado esperado.
  for (const [segundos, esperado] of [[899, [200, { restablecido: true }]], [900, NO_VALIDO], [901, NO_VALIDO]]) {
    // Aplicación nueva por caso.
    const { sesionAdmin, emitir, canjear, reloj } = await montar(t);
    // Emisión en el instante inicial.
    const { codigo } = (await emitir(await sesionAdmin())).cuerpo;
    // Avanza el reloj del servicio.
    reloj.ahora = INICIO + segundos;
    // Canje en ese instante.
    assert.deepEqual(resumen(await canjear(codigo)), esperado);
  }
});

// Caso de prueba: respuesta uniforme.
test('OP8: correo inexistente o ajeno, código alterado, nonce alterado, código de otro titular, hash cambiado, cuenta inactiva y formatos inválidos dan el mismo 400 codigo_no_valido', async (t) => {
  // Cada caso recibe el contexto y devuelve la solicitud de canje que debe rechazarse.
  const casos = [
    // Correo inexistente con un código válido.
    async ({ codigo, canjear }) => canjear(codigo, { correo: 'nadie@example.test' }),
    // Correo de otra cuenta.
    async ({ codigo, canjear }) => canjear(codigo, { correo: 'ajeno@example.test' }),
    // Correo con forma inválida y correo largo.
    async ({ codigo, canjear }) => canjear(codigo, { correo: 'sin-arroba' }),
    // Correo de más de 150 caracteres.
    async ({ codigo, canjear }) => canjear(codigo, { correo: `${'a'.repeat(140)}@example.test` }),
    // Correo vacío.
    async ({ codigo, canjear }) => canjear(codigo, { correo: '' }),
    // MAC alterado.
    async ({ codigo, canjear }) => canjear(`${codigo.slice(0, -1)}${codigo.endsWith('A') ? 'B' : 'A'}`),
    // Nonce alterado.
    async ({ codigo, canjear }) => { const partes = codigo.split('.'); partes[3] = `${partes[3][0] === 'A' ? 'B' : 'A'}${partes[3].slice(1)}`; return canjear(partes.join('.')); },
    // Código emitido para otro titular (cuenta 5) presentado con el correo del titular 2.
    async ({ emitir, token, canjear }) => canjear((await emitir(token, '5')).cuerpo.codigo),
    // Código truncado.
    async ({ codigo, canjear }) => canjear(codigo.slice(0, -8)),
    // Código vacío.
    async ({ canjear }) => canjear(''),
    // Caracteres fuera del alfabeto.
    async ({ codigo, canjear }) => canjear(`${codigo}!`),
    // 513 caracteres.
    async ({ canjear }) => canjear('a'.repeat(513)),
    // Hash cambiado después de la emisión.
    async ({ codigo, canjear, cuentas, h }) => { cuentas[1].password_hash = h.otra; return canjear(codigo); },
    // Cuenta inactiva después de la emisión.
    async ({ codigo, canjear, cuentas }) => { cuentas[1].estado = 'inactivo'; return canjear(codigo); },
    // Cuenta convertida en Administrador después de la emisión.
    async ({ codigo, canjear, cuentas }) => { cuentas[1].rol = 'Supervisor'; return canjear(codigo); }
  ];
  // Respuesta de referencia, que se fija con el primer caso.
  let referencia;
  // Recorre los casos; cada uno en una aplicación nueva para no agotar el limitador de intentos.
  for (const caso of casos) {
    // Aplicación nueva.
    const contexto = await montar(t);
    // Emisión de un código válido para el titular.
    const token = await contexto.sesionAdmin();
    // Código válido.
    const { codigo } = (await contexto.emitir(token)).cuerpo;
    // Ejecuta el caso.
    const r = await caso({ ...contexto, codigo, token });
    // Misma respuesta en estado, cuerpo y cabeceras relevantes.
    const actual = [...resumen(r), r.cabeceras.get('cache-control'), r.cabeceras.get('content-type'), r.cabeceras.get('content-length')];
    // Fija la referencia con el primer caso.
    referencia ??= actual;
    // Todos coinciden con la referencia.
    assert.deepEqual(actual, referencia);
    // Y es el rechazo uniforme.
    assert.deepEqual([r.estado, r.cuerpo], NO_VALIDO);
    // El rechazo quedó auditado sin correo, código ni contraseña.
    const rechazos = contexto.auditorias.filter((a) => a.accion === ACCION_RECHAZO);
    // Una fila de rechazo con id_usuario nulo y solo el resultado.
    assert.deepEqual(rechazos.map((a) => [a.id_usuario, a.id_registro, a.detalle]), [[null, null, { resultado: 'rechazado' }]]);
    // Ningún secreto en lo persistido ni en los registros.
    sinSecretos({ auditorias: contexto.auditorias, registros: contexto.registros }, [codigo, CLAVE_NUEVA, 'titular@example.test', 'ajeno@example.test', 'nadie@example.test']);
  }
});

// Caso de prueba: estructura.
test('OP8: estructura inválida (campos ausentes, null, no textuales o no listados, JSON mal formado) responde 400 entrada_invalida y 413 por cuerpo grande', async (t) => {
  // Cuerpos válidos de referencia.
  const base = { correo: 'titular@example.test', codigo: 'abc', contrasena_nueva: CLAVE_NUEVA };
  // Cuerpos con estructura inválida.
  const cuerpos = [{ ...base, codigo: undefined }, { ...base, codigo: null }, { ...base, codigo: 12 }, { ...base, codigo: {} }, { ...base, codigo: ['x'] }, { ...base, correo: undefined }, { ...base, correo: 5 }, { ...base, contrasena_nueva: undefined }, { ...base, contrasena_nueva: null }, { ...base, extra: 'x' }, { ...base, rol: 'Administrador' }, [], 'texto', null];
  // Todo intento fallido cuenta contra el limitador (5 por correo y origen): se prueban de cuatro en cuatro en aplicaciones nuevas.
  for (let desde = 0; desde < cuerpos.length; desde += 4) {
    // Aplicación nueva para cada grupo.
    const grupo = await montar(t);
    // Cada cuerpo del grupo responde 400 sin escribir nada.
    for (const cuerpo of cuerpos.slice(desde, desde + 4)) assert.deepEqual(resumen(await grupo.pedir('POST', '/api/usuarios/restablecimiento', { cuerpo })), [400, { error: 'entrada_invalida' }]);
    // La estructura inválida no audita rechazos de código.
    assert.equal(grupo.auditorias.some((a) => a.accion === ACCION_RECHAZO), false);
  }
  // Aplicación nueva para los casos de cuerpo crudo.
  const { pedir, auditorias } = await montar(t);
  // JSON mal formado.
  assert.deepEqual(resumen(await pedir('POST', '/api/usuarios/restablecimiento', { crudo: '{no-json' })), [400, { error: 'entrada_invalida' }]);
  // Sin cuerpo.
  assert.deepEqual(resumen(await pedir('POST', '/api/usuarios/restablecimiento')), [400, { error: 'entrada_invalida' }]);
  // Cuerpo mayor de 4 kb.
  assert.equal((await pedir('POST', '/api/usuarios/restablecimiento', { cuerpo: { ...base, codigo: 'a'.repeat(5000) } })).estado, 413);
  // La estructura inválida no audita rechazos de código.
  assert.equal(auditorias.some((a) => a.accion === ACCION_RECHAZO), false);
});

// Caso de prueba: contraseña débil.
test('OP8: contraseña débil (0, 7 y 129 caracteres) da 400 contrasena_debil con código válido y con código inválido, y el código válido no se consume', async (t) => {
  // Contraseñas fuera de política; cada una en una aplicación nueva porque todo intento fallido cuenta contra el limitador.
  for (const contrasena_nueva of ['', '1234567', 'a'.repeat(129), 'sustituto-\ud800-suelto']) {
    // Aplicación con permiso.
    const { sesionAdmin, emitir, canjear, cuentas, auditorias } = await montar(t);
    // Código válido.
    const { codigo } = (await emitir(await sesionAdmin())).cuerpo;
    // Hash antes de los intentos.
    const hashAntes = cuentas[1].password_hash;
    // Con código válido.
    assert.deepEqual(resumen(await canjear(codigo, { contrasena_nueva })), [400, { error: 'contrasena_debil' }]);
    // Con código inválido: no revela su validez.
    assert.deepEqual(resumen(await canjear('r1.2.1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', { contrasena_nueva })), [400, { error: 'contrasena_debil' }]);
    // El hash no cambió y no se auditó ningún canje ni rechazo de código.
    assert.deepEqual([cuentas[1].password_hash, auditorias.some((a) => [ACCION_CANJE, ACCION_RECHAZO].includes(a.accion))], [hashAntes, false]);
    // El código válido no se consumió: sigue canjeando con una contraseña dentro de política.
    assert.deepEqual(resumen(await canjear(codigo, { contrasena_nueva: CLAVE_NUEVA })), [200, { restablecido: true }]);
  }
  // Los límites de política son inclusivos: 8 y 128 caracteres se aceptan.
  for (const largo of [8, 128]) {
    // Aplicación nueva por límite.
    const { sesionAdmin, emitir, canjear } = await montar(t);
    // Código válido.
    const { codigo } = (await emitir(await sesionAdmin())).cuerpo;
    // Se acepta la contraseña del largo límite.
    assert.deepEqual(resumen(await canjear(codigo, { contrasena_nueva: 'a'.repeat(largo) })), [200, { restablecido: true }]);
  }
});

// Caso de prueba: limitador del canje.
test('OP8: al superar los fallos por correo y origen responde 429 demasiados_intentos y los éxitos no cuentan', async (t) => {
  // Aplicación con permiso.
  const { sesionAdmin, emitir, canjear } = await montar(t);
  // Sesión administrativa.
  const token = await sesionAdmin();
  // Código válido.
  const { codigo } = (await emitir(token)).cuerpo;
  // Tres fallos y después un éxito: los fallos previos al límite no impiden el canje.
  for (let n = 0; n < 3; n += 1) assert.deepEqual(resumen(await canjear('incorrecto')), NO_VALIDO);
  // Éxito tras fallos.
  assert.deepEqual(resumen(await canjear(codigo)), [200, { restablecido: true }]);
  // Otra aplicación: cinco fallos agotan el presupuesto por correo y origen.
  const otra = await montar(t);
  // Cinco fallos.
  for (let n = 0; n < 5; n += 1) assert.deepEqual(resumen(await otra.canjear('incorrecto')), NO_VALIDO);
  // El sexto intento queda limitado, incluso con un código válido emitido antes.
  const valido = (await otra.emitir(await otra.sesionAdmin())).cuerpo.codigo;
  // Responde 429.
  const limitado = await otra.canjear(valido);
  // Estado, cuerpo y no-store.
  assert.deepEqual([limitado.estado, limitado.cuerpo, limitado.cabeceras.get('cache-control')], [429, { error: 'demasiados_intentos' }, 'no-store']);
});

// Caso de prueba: canjes simultáneos.
test('OP8: dos canjes simultáneos del mismo código producen exactamente un éxito (bloqueo FOR UPDATE simulado)', async (t) => {
  // Aplicación con permiso.
  const { sesionAdmin, emitir, canjear, almacen } = await montar(t);
  // Código válido.
  const { codigo } = (await emitir(await sesionAdmin())).cuerpo;
  // Dos canjes en paralelo con contraseñas distintas.
  const [a, b] = await Promise.all([canjear(codigo, { contrasena_nueva: 'contrasena-uno-ficticia' }), canjear(codigo, { contrasena_nueva: 'contrasena-dos-ficticia' })]);
  // Exactamente uno tiene éxito y el otro recibe el rechazo uniforme.
  assert.deepEqual([a, b].map((r) => r.estado).sort(), [200, 400]);
  // El rechazado recibe el cuerpo uniforme.
  assert.deepEqual([a, b].filter((r) => r.estado === 400).map((r) => r.cuerpo), [{ error: 'codigo_no_valido' }]);
  // Hubo transacciones confirmadas en orden serializado.
  assert.equal(almacen.eventos.some((e) => e.startsWith('commit:')), true);
});

// Caso de prueba: fallos de infraestructura.
test('OP8: si falla la auditoría del canje, la lectura de la cuenta o el cambio del hash responde 503 sin cambiar el hash y el código sigue válido', async (t) => {
  // Cada fallo simulado.
  for (const fallo of [{ auditar: (datos) => datos.accion === ACCION_CANJE }, { buscarCuenta: true }, { leerCuenta: true }, { leerEmision: true }, { actualizar: true }]) {
    // Aplicación nueva por fallo.
    const { sesionAdmin, emitir, canjear, cuentas, fallos, registros, auditorias } = await montar(t);
    // Código válido.
    const { codigo } = (await emitir(await sesionAdmin())).cuerpo;
    // Hash antes del intento.
    const hashAntes = cuentas[1].password_hash;
    // Activa el fallo.
    Object.assign(fallos, fallo);
    // El canje falla cerrado.
    assert.deepEqual(resumen(await canjear(codigo)), [503, { error: 'no_disponible' }]);
    // El hash no cambió: la transacción se revirtió.
    assert.equal(cuentas[1].password_hash, hashAntes);
    // Retira el fallo.
    for (const clave of Object.keys(fallo)) delete fallos[clave];
    // El código sigue siendo válido hasta su expiración.
    assert.deepEqual(resumen(await canjear(codigo)), [200, { restablecido: true }]);
    // El mensaje interno no se registró.
    sinSecretos({ auditorias, registros }, ['secreto-interno']);
  }
  // Si falla la auditoría del rechazo, el rechazo se informa como no disponible.
  const { canjear, fallos } = await montar(t);
  // Falla la auditoría del rechazo.
  fallos.auditar = (datos) => datos.accion === ACCION_RECHAZO;
  // Un código inválido da 503 y no el rechazo.
  assert.deepEqual(resumen(await canjear('incorrecto')), [503, { error: 'no_disponible' }]);
});

// Caso de prueba: CORS y ruta.
test('OP8: la ruta pública reutiliza el CORS del cliente móvil y OP7 no lo declara', async (t) => {
  // Aplicación con permiso.
  const { pedir, canjear } = await montar(t);
  // Preflight del origen permitido.
  const previa = await pedir('OPTIONS', '/api/usuarios/restablecimiento', { origen: 'https://localhost' });
  // Responde sin cuerpo y con los permisos acordados.
  assert.deepEqual([previa.estado, previa.cabeceras.get('access-control-allow-origin'), previa.cabeceras.get('access-control-allow-methods'), previa.cabeceras.get('cache-control')], [204, 'https://localhost', 'GET,POST,DELETE', 'no-store']);
  // Otro origen no recibe permiso.
  assert.equal((await pedir('OPTIONS', '/api/usuarios/restablecimiento', { origen: 'https://ajeno.test' })).cabeceras.get('access-control-allow-origin'), null);
  // La respuesta real del origen permitido lleva su cabecera.
  const real = await pedir('POST', '/api/usuarios/restablecimiento', { cuerpo: { correo: 'titular@example.test', codigo: 'x', contrasena_nueva: CLAVE_NUEVA }, origen: 'https://localhost' });
  // Rechazo uniforme con CORS.
  assert.deepEqual([real.estado, real.cabeceras.get('access-control-allow-origin')], [400, 'https://localhost']);
  // OP7 pertenece al panel: sin CORS.
  const emision = await pedir('OPTIONS', '/api/admin/cuentas/2/codigo-restablecimiento', { origen: 'https://localhost' });
  // Sin cabeceras de CORS.
  assert.equal(emision.cabeceras.get('access-control-allow-origin'), null);
  // Se usa la ayuda para evitar una variable sin uso.
  assert.equal(typeof canjear, 'function');
});

// Caso de prueba: las rutas no existen sin repositorios y la clave se exige solo con ellos.
test('sin repositorios.restablecimiento las rutas no existen y no se exige la clave; con ellos la clave ausente, corta o repetida falla cerrada', async (t) => {
  // Aplicación sin repositorios de recuperación y sin la clave en el entorno.
  const sin = await montar(t, { conRestablecimiento: false, entorno: { ...ENTORNO_REVOCACION } });
  // Sesión administrativa.
  const token = await sin.sesionAdmin();
  // OP7 no existe.
  assert.deepEqual(resumen(await sin.emitir(token)), [404, { error: 'no_encontrado' }]);
  // OP8 no existe.
  assert.deepEqual(resumen(await sin.canjear('x')), [404, { error: 'no_encontrado' }]);
  // Con repositorios, un entorno sin la clave, con una corta o con una repetida impide componer con un mensaje fijo.
  const repetida = nuevaClave();
  // Entornos inválidos.
  for (const entorno of [{ ...ENTORNO_REVOCACION }, { ...ENTORNO_REVOCACION, RESTABLECIMIENTO_CLAVE: 'corta' }, { ...ENTORNO_REVOCACION, RESTABLECIMIENTO_CLAVE: ENTORNO_REVOCACION.REVOCACION_CLAVE }, { ...ENTORNO_REVOCACION, JWT_CLAVE_ADMIN: repetida, RESTABLECIMIENTO_CLAVE: repetida }]) {
    // Fabrica el contexto con el entorno inválido: debe fallar al componer.
    await assert.rejects(montar(t, { entorno }), { name: 'TypeError', message: 'Configuración de restablecimiento no válida.' });
  }
});
// ---------------------------------------------------------------------------------------------------------------------
// TSK-118-C1: igualdad del trabajo criptográfico en todas las ramas del canje (OP8).
// Se iguala SOLO el trabajo criptográfico (1 generarHash y 1 verificarContrasena que ejecuta Argon2id); las lecturas a la base son las de cada rama.
// La medición de tiempos reales queda PENDIENTE de autorización; aquí se demuestra la igualdad de operaciones con contadores.
// ---------------------------------------------------------------------------------------------------------------------

// Hash de referencia ficticio, distinto de cualquier hash de cuenta.
const HASH_REFERENCIA = 'hash-de-referencia-ficticio';
// Hash ficticio del titular en las pruebas con contadores.
const HASH_TITULAR = 'hash-titular-ficticio';
// Hash de formato no admitido: la comparación real lanza antes de ejecutar Argon2id.
const HASH_NO_ADMITIDO = 'hash-con-formato-no-admitido';

// Limitador del canje con los límites reales de la composición (20 fallos por origen y 5 por correo y origen), el mismo de las pruebas de 429 demasiados_intentos.
const limitadorCanjeReal = () => crearLimitadorIntentos({ ahora: () => Math.floor(performance.now()), ventanaFallosMs: 900000, maximoFallosPorOrigen: 20, maximoFallosPorCuentaYOrigen: 5, ventanaVolumenMs: 60000, maximoVolumenPorOrigen: 300, maximoClaves: 1000, maximoTrabajos: 4, maximoUnidadesClave: 400 });

// Monta el servicio con contadores en cada operación criptográfica y de lectura; "lecturasFallan" hace que toda lectura del repositorio de restablecimiento lance.
// "limitadorCanje" sustituye el limitador amplio por defecto (por ejemplo, por el real de cinco fallos).
function montarConContadores({ lecturasFallan = false, limitadorCanje = limitadorAmplio() } = {}) {
  // TSK-118-C2: fallos de infraestructura simulables en la comparación Argon2id; se activan por hash comparado.
  const fallosComparacion = new Set();
  // Cuentas en memoria: el titular 2 y otro Usuario 5.
  const cuentas = [{ id_usuario: '2', rol: 'Usuario', estado: 'activo', correo: 'titular@example.test', password_hash: HASH_TITULAR }, { id_usuario: '5', rol: 'Usuario', estado: 'activo', correo: 'ajeno@example.test', password_hash: 'hash-ajeno-ficticio' }];
  // Auditorías confirmadas.
  const auditorias = [];
  // Almacén con transacciones serializadas.
  const almacen = crearAlmacenRestablecimiento({ cuentas, auditorias });
  // Contadores: hashes generados, llamadas a la comparación, comparaciones que ejecutan Argon2id (costosas), lecturas y hashes comparados.
  const contadores = { generarHash: 0, verificarContrasena: 0, comparacionesCostosas: 0, buscarCuenta: 0, leerCuenta: 0, leerEmision: 0, comparadoCon: [] };
  // Reloj controlado.
  const reloj = { ahora: INICIO };
  // Código firmado con clave ficticia.
  const codigos = crearCodigoRestablecimiento({ clave: randomBytes(32), ahoraSegundos: () => reloj.ahora });
  // Lectura que lanza cuando la prueba simula una fila ajena inconsistente.
  const leer = (contador, lectura) => (...argumentos) => { contadores[contador] += 1; if (lecturasFallan) throw new Error('lectura inconsistente secreto-interno'); return lectura(...argumentos); };
  // Repositorio doble con contadores en las lecturas.
  const repositorio = {
    // Lectura bloqueada de la cuenta.
    leerCuentaParaRestablecer: leer('leerCuenta', almacen.repositorio.leerCuentaParaRestablecer),
    // Lectura de la última emisión.
    leerUltimaEmision: leer('leerEmision', almacen.repositorio.leerUltimaEmision),
    // Cambio condicionado del hash, sin contador.
    actualizarPasswordHash: (...argumentos) => almacen.repositorio.actualizarPasswordHash(...argumentos)
  };
  // Servicio con operaciones Argon2id falsas y contadas.
  const servicio = crearRestablecimientoService({
    // Lecturas y cambio.
    repositorio,
    // Búsqueda por correo con contador.
    cuentaRepository: { buscarCuentaPorCorreo: async (correo) => { contadores.buscarCuenta += 1; return cuentas.find((c) => c.correo === correo) ?? null; } },
    // Lectura del hash del Administrador, sin uso en el canje.
    identidadRepository: { buscarHashPorId: async () => null },
    // Transacciones serializadas.
    enTransaccion: almacen.enTransaccion,
    // Escritura de auditoría.
    crearAuditoria: almacen.crearAuditoria,
    // Comparación falsa: anota el hash comparado y lanza ante un formato no admitido, como la real, sin contar trabajo costoso en ese caso.
    verificarContrasena: async (contrasena, hash) => { contadores.verificarContrasena += 1; contadores.comparadoCon.push(hash); if (hash === HASH_NO_ADMITIDO) throw new TypeError('Hash almacenado no admitido.'); if (fallosComparacion.has(hash)) throw new Error('fallo de infraestructura secreto-interno'); contadores.comparacionesCostosas += 1; return false; },
    // Hash falso con la forma aprobada.
    generarHash: async () => { contadores.generarHash += 1; return HASH_FORMA; },
    // Hash de referencia fijo.
    hashReferencia: HASH_REFERENCIA,
    // Código firmado.
    codigos,
    // Limitadores amplios.
    limitadorEmision: limitadorAmplio(),
    // Limitador de reautenticación amplio.
    limitadorReautenticacion: limitadorAmplio(),
    // Limitador del canje amplio.
    limitadorCanje,
    // Reloj controlado.
    ahoraSegundos: () => reloj.ahora
  });
  // Emite un código para una cuenta y escribe la fila de emisión que deja el servicio real.
  const emitirPara = (idUsuario, passwordHash) => {
    // Código firmado con el hash vigente.
    const generado = codigos.emitir({ idUsuario, passwordHash });
    // Fila de emisión del titular.
    auditorias.push({ id_usuario: idUsuario, accion: ACCION_EMISION, entidad: 'usuarios', id_registro: '1', detalle: { resultado: 'exito', nonce_huella: generado.nonceHuella, exp: generado.exp } });
    // Entrega el código.
    return generado.codigo;
  };
  // Entrega todo lo necesario.
  return { servicio, cuentas, auditorias, contadores, reloj, emitirPara, codigos, fallosComparacion };
}

// Ramas del canje: preparan el escenario y devuelven la entrada, el resultado esperado, el hash contra el que se compara y si la rama llega a la transacción.
const RAMAS = {
  // Éxito.
  exito: [(c) => ({ correo: 'titular@example.test', codigo: c.emitirPara('2', HASH_TITULAR) }), 'restablecido', HASH_TITULAR, true],
  // Correo inexistente con un código válido: se consulta la cuenta, no existe y se compara contra la referencia.
  correo_inexistente: [(c) => ({ correo: 'nadie@example.test', codigo: c.emitirPara('2', HASH_TITULAR) }), 'codigo_no_valido', HASH_REFERENCIA, false],
  // Correo ajeno a la cuenta del código.
  correo_ajeno: [(c) => ({ correo: 'ajeno@example.test', codigo: c.emitirPara('2', HASH_TITULAR) }), 'codigo_no_valido', 'hash-ajeno-ficticio', false],
  // Correo con forma inválida: no se consulta ninguna cuenta y se compara contra la referencia.
  correo_invalido: [(c) => ({ correo: 'sin-arroba', codigo: c.emitirPara('2', HASH_TITULAR) }), 'codigo_no_valido', HASH_REFERENCIA, false],
  // TSK-118-C2 (ii): código analizable (forma y representación canónicas) con MAC incorrecto, construido de forma determinista con otra clave; sí consulta la cuenta y compara con su hash propio.
  mac_incorrecto: [(c) => { c.emitirPara('2', HASH_TITULAR); return { correo: 'titular@example.test', codigo: crearCodigoRestablecimiento({ clave: randomBytes(32), ahoraSegundos: () => c.reloj.ahora }).emitir({ idUsuario: '2', passwordHash: HASH_TITULAR }).codigo }; }, 'codigo_no_valido', HASH_TITULAR, false],
  // TSK-118-C2 (i): representación no canónica del MAC (el último carácter base64url «B» deja bits sobrantes distintos de cero, siempre, para cualquier código); analizar() lo rechaza y no consulta la cuenta.
  mac_no_canonico: [(c) => ({ correo: 'titular@example.test', codigo: `${c.emitirPara('2', HASH_TITULAR).slice(0, -1)}B` }), 'codigo_no_valido', HASH_REFERENCIA, false],
  // TSK-118-C2 (i): representación no canónica del nonce (último carácter «B» del nonce de 22 caracteres); analizar() lo rechaza y no consulta la cuenta.
  nonce_no_canonico: [(c) => { const partes = c.emitirPara('2', HASH_TITULAR).split('.'); partes[3] = `${partes[3].slice(0, -1)}B`; return { correo: 'titular@example.test', codigo: partes.join('.') }; }, 'codigo_no_valido', HASH_REFERENCIA, false],
  // Nonce no vigente: una re-emisión posterior invalida el primer código; llega a la transacción.
  nonce_no_vigente: [(c) => { const primero = c.emitirPara('2', HASH_TITULAR); c.emitirPara('2', HASH_TITULAR); return { correo: 'titular@example.test', codigo: primero }; }, 'codigo_no_valido', HASH_TITULAR, true],
  // Cuenta inactiva.
  cuenta_inactiva: [(c) => { const codigo = c.emitirPara('2', HASH_TITULAR); c.cuentas[0].estado = 'inactivo'; return { correo: 'titular@example.test', codigo }; }, 'codigo_no_valido', HASH_TITULAR, false],
  // Huella distinta: el hash cambió después de la emisión.
  huella_distinta: [(c) => { const codigo = c.emitirPara('2', HASH_TITULAR); c.cuentas[0].password_hash = 'hash-cambiado-ficticio'; return { correo: 'titular@example.test', codigo }; }, 'codigo_no_valido', 'hash-cambiado-ficticio', false],
  // Código de otro titular presentado con el correo del primero.
  otro_titular: [(c) => ({ correo: 'titular@example.test', codigo: c.emitirPara('5', 'hash-ajeno-ficticio') }), 'codigo_no_valido', HASH_TITULAR, false],
  // Código vencido.
  vencido: [(c) => { const codigo = c.emitirPara('2', HASH_TITULAR); c.reloj.ahora = INICIO + 901; return { correo: 'titular@example.test', codigo }; }, 'codigo_no_valido', HASH_TITULAR, false],
  // Rol cambiado a Administrador.
  rol_cambiado: [(c) => { const codigo = c.emitirPara('2', HASH_TITULAR); c.cuentas[0].rol = 'Supervisor'; return { correo: 'titular@example.test', codigo }; }, 'codigo_no_valido', HASH_TITULAR, false],
  // Código vacío: no analizable, no se consulta ninguna cuenta.
  codigo_vacio: [() => ({ correo: 'titular@example.test', codigo: '' }), 'codigo_no_valido', HASH_REFERENCIA, false],
  // Caracteres fuera del alfabeto.
  codigo_alfabeto: [(c) => ({ correo: 'titular@example.test', codigo: `${c.emitirPara('2', HASH_TITULAR)}!` }), 'codigo_no_valido', HASH_REFERENCIA, false],
  // 513 caracteres.
  codigo_largo: [() => ({ correo: 'titular@example.test', codigo: 'a'.repeat(513) }), 'codigo_no_valido', HASH_REFERENCIA, false],
  // Código truncado.
  codigo_truncado: [(c) => ({ correo: 'titular@example.test', codigo: c.emitirPara('2', HASH_TITULAR).slice(0, -8) }), 'codigo_no_valido', HASH_REFERENCIA, false]
};

// Caso de prueba: todas las ramas ejecutan el mismo trabajo criptográfico.
test('OP8: éxito y cada rama de rechazo ejecutan el mismo trabajo criptográfico (1 hash y 1 comparación Argon2id) con las mismas respuestas de siempre', async () => {
  // Trabajo criptográfico esperado en TODA rama: un hash Argon2id y una comparación que ejecuta Argon2id.
  const esperado = { generarHash: 1, comparacionesCostosas: 1 };
  // Recorre cada rama en un escenario nuevo.
  for (const [nombre, [preparar, resultado, comparadoCon]] of Object.entries(RAMAS)) {
    // Escenario con contadores.
    const c = montarConContadores();
    // Prepara la entrada de la rama.
    const entrada = { ...preparar(c), contrasena_nueva: CLAVE_NUEVA };
    // Ejecuta el canje: respuestas y códigos son los de siempre.
    assert.deepEqual(await c.servicio.restablecer(entrada, 'origen-1'), { resultado }, nombre);
    // Mismo número de hashes y de comparaciones costosas en toda rama.
    assert.deepEqual({ generarHash: c.contadores.generarHash, comparacionesCostosas: c.contadores.comparacionesCostosas }, esperado, nombre);
    // Una sola llamada a la comparación, contra el hash propio de la cuenta o, si no hay cuenta consultada, contra la referencia.
    assert.deepEqual([c.contadores.verificarContrasena, c.contadores.comparadoCon], [1, [comparadoCon]], nombre);
  }
});

// Caso de prueba: las lecturas son solo las de cada rama.
test('OP8: las ramas de rechazo no añaden lecturas de relleno: solo leen lo que ya leían y una lectura inconsistente de otra fila no las convierte en 503', async () => {
  // Recorre cada rama en un escenario nuevo, con lecturas del titular que lanzan.
  for (const [nombre, [preparar, resultado, , llegaATransaccion]] of Object.entries(RAMAS)) {
    // Escenario cuyas lecturas del repositorio de restablecimiento lanzan.
    const c = montarConContadores({ lecturasFallan: true });
    // Prepara la entrada de la rama.
    const entrada = { ...preparar(c), contrasena_nueva: CLAVE_NUEVA };
    // Ejecuta el canje.
    const r = await c.servicio.restablecer(entrada, 'origen-1');
    // Solo las ramas que llegan a la transacción leen el titular; las demás conservan su respuesta y no pasan a 503.
    assert.deepEqual(r, llegaATransaccion ? { resultado: 'no_disponible' } : { resultado }, nombre);
    // Las ramas que no llegan a la transacción no hacen ninguna lectura del titular ni de su última emisión.
    if (!llegaATransaccion) assert.deepEqual([c.contadores.leerCuenta, c.contadores.leerEmision], [0, 0], nombre);
  }
  // Las ramas con código y correo de forma válida consultan la cuenta una vez; las demás, ninguna.
  const valida = montarConContadores();
  // Correo inexistente: una búsqueda.
  await valida.servicio.restablecer({ correo: 'nadie@example.test', codigo: valida.emitirPara('2', HASH_TITULAR), contrasena_nueva: CLAVE_NUEVA }, 'origen-1');
  // Una búsqueda por correo.
  assert.equal(valida.contadores.buscarCuenta, 1);
  // Código vacío: ninguna búsqueda.
  const vacio = montarConContadores();
  // Ejecuta el canje con un código vacío.
  await vacio.servicio.restablecer({ correo: 'titular@example.test', codigo: '', contrasena_nueva: CLAVE_NUEVA }, 'origen-1');
  // Sin búsqueda por correo.
  assert.equal(vacio.contadores.buscarCuenta, 0);
});

// Caso de prueba: hash propio inutilizable.
test('OP8: una cuenta sin hash utilizable compara contra el hash de referencia con el mismo trabajo criptográfico', async () => {
  // Escenario con contadores.
  const c = montarConContadores();
  // El titular queda sin hash utilizable.
  c.cuentas[0].password_hash = '';
  // Código emitido con un hash cualquiera.
  const codigo = c.emitirPara('2', 'hash-previo-ficticio');
  // Rechazo uniforme.
  assert.deepEqual(await c.servicio.restablecer({ correo: 'titular@example.test', codigo, contrasena_nueva: CLAVE_NUEVA }, 'origen-1'), { resultado: 'codigo_no_valido' });
  // Se comparó una vez contra la referencia y el trabajo costoso es el mismo.
  assert.deepEqual([c.contadores.comparadoCon, c.contadores.generarHash, c.contadores.comparacionesCostosas], [[HASH_REFERENCIA], 1, 1]);
});

// Caso de prueba: hash propio con formato no admitido.
test('OP8: un hash propio con formato no admitido (la comparación lanza antes de Argon2id) se compara después contra la referencia sin alterar la respuesta', async () => {
  // Escenario con contadores.
  const c = montarConContadores();
  // El titular tiene un hash existente pero de formato no admitido.
  c.cuentas[0].password_hash = HASH_NO_ADMITIDO;
  // Código emitido con ese mismo hash, de modo que el MAC y el resto serían válidos.
  const codigo = c.emitirPara('2', HASH_NO_ADMITIDO);
  // La respuesta no cambia ni pasa a 503: el canje procede como siempre (el cambio condicionado ocurre sobre el hash leído).
  const r = await c.servicio.restablecer({ correo: 'titular@example.test', codigo, contrasena_nueva: CLAVE_NUEVA }, 'origen-1');
  // El canje se resuelve con una respuesta normal.
  assert.deepEqual(r, { resultado: 'restablecido' });
  // Primero se intentó contra el hash propio (lanzó) y después contra la referencia: una comparación costosa y un hash.
  assert.deepEqual([c.contadores.comparadoCon, c.contadores.verificarContrasena, c.contadores.comparacionesCostosas, c.contadores.generarHash], [[HASH_NO_ADMITIDO, HASH_REFERENCIA], 2, 1, 1]);
  // Misma situación en una rama de rechazo (huella distinta): respuesta de siempre y el mismo trabajo costoso.
  const rechazo = montarConContadores();
  // Hash propio de formato no admitido.
  rechazo.cuentas[0].password_hash = HASH_NO_ADMITIDO;
  // Código emitido para otro hash: el MAC no corresponde.
  const otro = rechazo.emitirPara('2', 'hash-previo-ficticio');
  // Respuesta uniforme.
  assert.deepEqual(await rechazo.servicio.restablecer({ correo: 'titular@example.test', codigo: otro, contrasena_nueva: CLAVE_NUEVA }, 'origen-1'), { resultado: 'codigo_no_valido' });
  // Una comparación costosa (la de la referencia) y un hash.
  assert.deepEqual([rechazo.contadores.comparadoCon, rechazo.contadores.comparacionesCostosas, rechazo.contadores.generarHash], [[HASH_NO_ADMITIDO, HASH_REFERENCIA], 1, 1]);
});

// Caso de prueba: el hash de referencia es una dependencia obligatoria.
test('servicio: sin hash de referencia no se compone', () => {
  // Escenario para reutilizar el código firmado.
  const c = montarConContadores();
  // Dependencias completas salvo el hash de referencia.
  const base = { repositorio: { leerCuentaParaRestablecer() {}, leerUltimaEmision() {}, actualizarPasswordHash() {} }, cuentaRepository: { buscarCuentaPorCorreo() {} }, identidadRepository: { buscarHashPorId() {} }, enTransaccion() {}, crearAuditoria() {}, verificarContrasena() {}, generarHash() {}, codigos: c.codigos, limitadorEmision: limitadorAmplio(), limitadorReautenticacion: limitadorAmplio(), limitadorCanje: limitadorAmplio(), ahoraSegundos() {} };
  // Con el hash de referencia se compone.
  assert.doesNotThrow(() => crearRestablecimientoService({ ...base, hashReferencia: HASH_REFERENCIA }));
  // Sin él, vacío o no textual falla con el mensaje fijo.
  for (const hashReferencia of [undefined, '', 7]) assert.throws(() => crearRestablecimientoService({ ...base, hashReferencia }), { name: 'TypeError', message: 'Dependencias de restablecimiento incompletas.' });
});

// Caso de prueba (TSK-118-C2): determinista, sin depender del código aleatorio.
test('OP8: rechazo de formato o representación no canónica (no consulta la cuenta) frente a MAC incorrecto de un código analizable (sí consulta y compara con su hash propio)', async () => {
  // Cada rama con la cantidad esperada de búsquedas por correo y el hash comparado.
  const casos = [['mac_no_canonico', 0, HASH_REFERENCIA], ['nonce_no_canonico', 0, HASH_REFERENCIA], ['codigo_vacio', 0, HASH_REFERENCIA], ['mac_incorrecto', 1, HASH_TITULAR]];
  // Recorre cada caso en un escenario nuevo.
  for (const [nombre, busquedas, comparadoCon] of casos) {
    // Escenario con contadores.
    const c = montarConContadores();
    // Entrada de la rama.
    const entrada = { ...RAMAS[nombre][0](c), contrasena_nueva: CLAVE_NUEVA };
    // La rama mac_incorrecto es analizable (forma, representación canónica e identificador del titular); las demás no lo son.
    assert.equal(c.codigos.analizar(entrada.codigo)?.idUsuario === '2', nombre === 'mac_incorrecto', nombre);
    // Rechazo uniforme.
    assert.deepEqual(await c.servicio.restablecer(entrada, 'origen-1'), { resultado: 'codigo_no_valido' }, nombre);
    // Consulta o no la cuenta, y siempre 1 hash y 1 comparación costosa contra el hash esperado.
    assert.deepEqual([c.contadores.buscarCuenta, c.contadores.generarHash, c.contadores.comparacionesCostosas, c.contadores.comparadoCon], [busquedas, 1, 1, [comparadoCon]], nombre);
  }
  // Repite la construcción 50 veces para demostrar que no depende del azar: las variantes no canónicas lo son siempre y el MAC incorrecto es siempre analizable.
  for (let n = 0; n < 50; n += 1) {
    // Escenario nuevo con código aleatorio.
    const c = montarConContadores();
    // Código válido de partida.
    const valido = c.emitirPara('2', HASH_TITULAR);
    // Variante con el último carácter del MAC en «B»: nunca es canónica.
    assert.equal(c.codigos.analizar(`${valido.slice(0, -1)}B`), null);
    // Separa las partes para alterar el nonce.
    const partes = valido.split('.');
    // Variante con el último carácter del nonce en «B»: nunca es canónica.
    partes[3] = `${partes[3].slice(0, -1)}B`;
    // Rechazada siempre.
    assert.equal(c.codigos.analizar(partes.join('.')), null);
    // El código con MAC de otra clave es siempre analizable.
    assert.notEqual(c.codigos.analizar(RAMAS.mac_incorrecto[0](c).codigo), null);
  }
});

// Caso de prueba (TSK-118-C2): el clasificador usa el error real de formato de hashContrasena.js.
test('OP8: el error de formato que el servicio respalda es exactamente el que lanza verificarContrasena ante un hash guardado no admitido', async () => {
  // La función real lanza un TypeError con el mensaje fijo ante un hash con otra forma.
  await assert.rejects(verificarContrasenaReal('contrasena-ficticia', 'hash-con-formato-no-admitido'), { name: 'TypeError', message: 'Hash almacenado no admitido.' });
  // Un hash con la forma aprobada no lanza (la comparación devuelve un booleano).
  assert.equal(typeof await verificarContrasenaReal('contrasena-ficticia', await generarHash('otra-contrasena-ficticia')), 'boolean');
});

// Caso de prueba (TSK-118-C2): fallos de infraestructura en la comparación o en el respaldo.
test('OP8: un fallo de infraestructura en la comparación o en el respaldo responde 503 sin cambiar el hash, sin auditar rechazo y con el código todavía válido', async () => {
  // Escenarios: (a) falla la comparación con el hash propio, (b) hash propio de formato no admitido y falla el respaldo, (c) sin cuenta que comparar y falla la comparación contra la referencia.
  const escenarios = {
    // (a) La comparación con el hash propio falla por infraestructura.
    comparacion_propia: { preparar: (c) => { c.fallosComparacion.add(HASH_TITULAR); return { correo: 'titular@example.test', codigo: c.emitirPara('2', HASH_TITULAR) }; }, hashEsperado: HASH_TITULAR, despues: 'restablecido' },
    // (b) El hash propio tiene formato no admitido y falla también el respaldo contra la referencia.
    respaldo: { preparar: (c) => { c.cuentas[0].password_hash = HASH_NO_ADMITIDO; c.fallosComparacion.add(HASH_REFERENCIA); return { correo: 'titular@example.test', codigo: c.emitirPara('2', HASH_NO_ADMITIDO) }; }, hashEsperado: HASH_NO_ADMITIDO, despues: 'restablecido' },
    // (c) Sin cuenta que comparar, la comparación contra la referencia falla.
    referencia: { preparar: (c) => { c.fallosComparacion.add(HASH_REFERENCIA); return { correo: 'nadie@example.test', codigo: c.emitirPara('2', HASH_TITULAR) }; }, hashEsperado: HASH_TITULAR, despues: 'codigo_no_valido' }
  };
  // Recorre cada escenario.
  for (const [nombre, { preparar, hashEsperado, despues }] of Object.entries(escenarios)) {
    // Escenario con contadores.
    const c = montarConContadores();
    // Prepara el fallo y la entrada.
    const entrada = { ...preparar(c), contrasena_nueva: CLAVE_NUEVA };
    // Respuesta 503 interna: nunca éxito ni codigo_no_valido.
    assert.deepEqual(await c.servicio.restablecer(entrada, 'origen-1'), { resultado: 'no_disponible' }, nombre);
    // El hash de la cuenta no cambió y no se auditó ningún canje ni rechazo.
    assert.deepEqual([c.cuentas[0].password_hash, c.auditorias.some((a) => [ACCION_CANJE, ACCION_RECHAZO].includes(a.accion))], [hashEsperado, false], nombre);
    // Retira el fallo: el código sigue válido y no se consumió.
    c.fallosComparacion.clear();
    // Reintento sin fallo; el escenario de correo inexistente sigue siendo un rechazo uniforme.
    assert.deepEqual(await c.servicio.restablecer(entrada, 'origen-1'), { resultado: despues }, nombre);
  }
});

// Caso de prueba (TSK-118-C2): con el limitador real de cinco fallos por correo y origen, los fallos de infraestructura no consumen el presupuesto de intentos.
test('OP8: seis fallos de infraestructura seguidos no consumen el presupuesto de cinco fallos: el canje legítimo procede y solo cinco fallos de código dan 429 al sexto', async () => {
  // Cuerpo del canje legítimo y de un canje con un código incorrecto, para el mismo correo y el mismo origen.
  const legitimo = (codigo) => ({ correo: 'titular@example.test', codigo, contrasena_nueva: CLAVE_NUEVA });
  // Escenario A: seis fallos de infraestructura y después el canje legítimo, con el limitador real.
  const a = montarConContadores({ limitadorCanje: limitadorCanjeReal() });
  // Código válido.
  const codigoA = a.emitirPara('2', HASH_TITULAR);
  // Falla la comparación con el hash propio.
  a.fallosComparacion.add(HASH_TITULAR);
  // Seis fallos de infraestructura (más que el límite de cinco fallos) responden siempre no_disponible y nunca 429.
  for (let n = 0; n < 6; n += 1) assert.deepEqual(await a.servicio.restablecer(legitimo(codigoA), 'origen-1'), { resultado: 'no_disponible' });
  // Sin el fallo, el canje legítimo procede: el presupuesto no se consumió.
  a.fallosComparacion.clear();
  // Éxito.
  assert.deepEqual(await a.servicio.restablecer(legitimo(codigoA), 'origen-1'), { resultado: 'restablecido' });
  // Escenario B: seis fallos de infraestructura y después fallos reales de código con el mismo limitador.
  const b = montarConContadores({ limitadorCanje: limitadorCanjeReal() });
  // Código válido.
  const codigoB = b.emitirPara('2', HASH_TITULAR);
  // Falla la comparación con el hash propio.
  b.fallosComparacion.add(HASH_TITULAR);
  // Seis fallos de infraestructura.
  for (let n = 0; n < 6; n += 1) assert.deepEqual(await b.servicio.restablecer(legitimo(codigoB), 'origen-1'), { resultado: 'no_disponible' });
  // Retira el fallo de infraestructura.
  b.fallosComparacion.clear();
  // Los cinco fallos de código siguientes siguen siendo rechazos uniformes: si los seis fallos de infraestructura hubieran gastado presupuesto, alguno ya sería 429.
  for (let n = 0; n < 5; n += 1) assert.deepEqual(await b.servicio.restablecer(legitimo('incorrecto'), 'origen-1'), { resultado: 'codigo_no_valido' });
  // El sexto fallo de código sí supera el presupuesto de cinco y responde 429 demasiados_intentos.
  assert.deepEqual(await b.servicio.restablecer(legitimo('incorrecto'), 'origen-1'), { resultado: 'demasiados_intentos' });
  // Y con el presupuesto agotado ni siquiera el código legítimo procede, lo que confirma que el límite real está activo en este escenario.
  assert.deepEqual(await b.servicio.restablecer(legitimo(codigoB), 'origen-1'), { resultado: 'demasiados_intentos' });
});
