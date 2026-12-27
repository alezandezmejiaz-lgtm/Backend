// Arranque COMUN de la API local de laboratorio sobre MySQL (TSK-092: extraido de scripts/servidorCatalogo.js sin cambiar su comportamiento).
// Lo usan dos launchers independientes: scripts/servidorCatalogo.js (REAL: sin verificador de edad, los pedidos quedan bloqueados con 422 edad_no_verificada)
// y scripts/servidorPruebasAisladas.js (solo datos ficticios, con guardas propias). Este modulo no conoce el doble de edad: solo acepta una fabrica opcional.
// MODELO DE AMENAZA de las guardas del verificador de edad (TSK-092): protegen contra la activacion ACCIDENTAL o por configuracion del doble de edad y contra la inyeccion
// por llamantes con configuracion alterada (destino, replicacion, dialectOptions, controlador, entorno). NO protegen contra codigo malicioso con escritura en el repositorio:
// quien puede editar el repositorio puede alterar cualquier guarda, y esta defensa no pretende impedirlo.
// Defensa en DOS CAPAS: (1) estatica sobre la configuracion efectiva, incluida la copia PROPIA del gestor de conexiones de Sequelize (que no cambia si luego se reescribe sequelize.config)
// y el modulo realmente cargado; (2) en TIEMPO DE EJECUCION contra el servidor realmente conectado (@@port, DATABASE() y CURRENT_USER()), antes de crear el doble y de escuchar.
// No dependen solo de configuraciones mutables, pero ninguna de las dos impide que un llamante con control del proceso sustituya modulos o funciones en memoria.
// Al importarlo no abre conexiones, no pide claves ni escucha en ningun puerto: todo ocurre al llamar a arrancarServidor.
// Solo escucha en el bucle local; no es apto para produccion.

// Express, instalado para desarrollo.
import express from 'express';
// Controlador MySQL.
import mysql2 from 'mysql2';
// ORM y operadores.
import { Sequelize, DataTypes, Op } from 'sequelize';
// Resuelve la carpeta de fotografias.
import { fileURLToPath } from 'node:url';
// Lectura de la clave sin mostrarla.
import { leerContrasenaOculta } from '../src/utils/entradaOculta.js';
// Opciones de conexion ya revisadas.
import { opcionesSequelize } from '../src/utils/verificacionLecturaMysql.js';
// Almacen local de fotografias.
import { crearAlmacenImagenes } from '../src/utils/almacenImagenes.js';
// Modelos.
import { definirModelosCatalogo } from '../src/models/catalogoModels.js';
// Modelos de cuenta y rol.
import { definirModelosCuenta } from '../src/models/index.js';
// Modelo de movimientos.
import { definirMovimientoInventarioModel } from '../src/models/movimientoInventarioModel.js';
// Modelo de auditoria.
import { definirAuditoriaModel } from '../src/models/auditoriaModel.js';
import { leerClaveRestablecimiento, leerClaveRevocacion, leerClavesJwt } from '../src/utils/credencialJwt.js';
import { crearEdadRepository } from '../src/repositories/edadRepository.js';
import { crearRestablecimientoRepository } from '../src/repositories/restablecimientoRepository.js';
import { crearCuentasAdminRepository } from '../src/repositories/cuentasAdminRepository.js';
import { crearInventarioRepository } from '../src/repositories/inventarioRepository.js';
import { crearDireccionRepository } from '../src/repositories/direccionRepository.js';
import { crearDireccionUsuarioRepository } from '../src/repositories/direccionUsuarioRepository.js';
import { crearConfiguracionRepository } from '../src/repositories/configuracionRepository.js';
import { crearClientesRepository } from '../src/repositories/clientesRepository.js';
import { crearReportesRepository } from '../src/repositories/reportesRepository.js';
import { crearPedidoGestionRepository } from '../src/repositories/pedidoGestionRepository.js';
import { definirDireccionModel } from '../src/models/direccionModel.js';
import { crearPerfilUsuarioRepository } from '../src/repositories/perfilUsuarioRepository.js';
// Repositorios.
import { crearCatalogoRepository } from '../src/repositories/catalogoRepository.js';
// Existencias reales.
import { crearExistenciasRepository } from '../src/repositories/existenciasRepository.js';
// Altas transaccionales.
import { crearDatosPruebaRepository } from '../src/repositories/datosPruebaRepository.js';
// Listados del panel.
import { crearAdministracionRepository } from '../src/repositories/administracionRepository.js';
// Cuenta por correo.
import { crearCuentaRepository } from '../src/repositories/cuentaRepository.js';
// Identidad por identificador.
import { crearIdentidadRepository } from '../src/repositories/identidadRepository.js';
// Alta de cuentas Usuario.
import { crearRegistroRepository } from '../src/repositories/registroRepository.js';
// Permisos del rol.
import { crearPermisoRepository } from '../src/repositories/permisoRepository.js';
// Servicio de catalogo.
import { crearCatalogoService } from '../src/services/catalogoService.js';
// Catalogo con existencias.
import { crearCatalogoExistenciasService } from '../src/services/catalogoExistenciasService.js';
// Composicion de la aplicacion.
import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
// TSK-086 (E17): configuracion de cotizaciones, sin valores por defecto; si falta algo, E17 responde 503.
import { leerConfiguracionCotizacion } from '../src/config/cotizacionConfiguracion.js';
// TSK-087 (E1): modelos y repositorio de pedidos.
import { definirModelosPedido } from '../src/models/pedidoModels.js';
// Repositorio de pedidos (lectura por codigo y registro transaccional).
import { crearPedidoRepository } from '../src/repositories/pedidoRepository.js';
import { definirComprobantePagoModel } from '../src/models/comprobantePagoModel.js';
import { definirModelos24Tablas } from '../src/models/ampliacion24Models.js';
import { crearVerificacionPagosRepository } from '../src/repositories/verificacionPagosRepository.js';
import { crearNotificacionesRepository } from '../src/repositories/notificacionesRepository.js';
import { crearIvaCostosRepository } from '../src/repositories/ivaCostosRepository.js';
import { crearGastosRepository } from '../src/repositories/gastosRepository.js';
import { crearVentasRepository } from '../src/repositories/ventasRepository.js';
import { crearPushBeamsDesdeEntorno } from '../src/services/pushBeamsService.js';
import { definirModelosSoporte } from '../src/models/soporteModels.js';
import { crearSoporteRepository } from '../src/repositories/soporteRepository.js';
import { crearPresupuestoAsistentesRepository } from '../src/repositories/presupuestoAsistentesRepository.js';
import { crearBarridoPeriodico, crearLimitePorUsuario, crearPresupuestoAsistentesService } from '../src/services/presupuestoAsistentesService.js';
import { crearCatalogoPublicoRepository } from '../src/repositories/catalogoPublicoRepository.js';
import { crearCatalogoPublicoService } from '../src/services/catalogoPublicoService.js';
import { negocioDesdeFila } from '../src/config/contenidoSoporteAprobado.js';
import { crearAsistentesService, crearProveedoresDeContexto, crearRegistroDeEventos } from '../src/services/asistentesService.js';
import { crearPedidoConsultaService } from '../src/services/pedidoConsultaService.js';
import { crearAdaptadoresOpenAI } from '../src/services/openaiAdaptadoresService.js';
import { opcionesPresupuestoIa } from '../src/config/composicionPresupuestoIa.js';
import { crearAlmacenDesdeEntorno } from '../src/services/comprobanteAlmacenService.js';
// TSK-091: repositorio de solo consulta de pedidos (E2, E3, E6 y E7).
import { crearPedidoConsultaRepository } from '../src/repositories/pedidoConsultaRepository.js';
// Escritura sincrona del registro de arranque.
import { appendFileSync, mkdirSync } from 'node:fs';

// Cuenta dedicada con SELECT e INSERT minimos; nunca root.
export const USUARIO_MYSQL = 'currinchero_demo';
// Direccion y puerto de escucha: exclusivamente el bucle local.
export const ESCUCHA_LOCAL = Object.freeze({ host: '127.0.0.1', puerto: 3001 });

// ---- GUARDAS DEL VERIFICADOR DE EDAD (TSK-092) ----
// Viven aqui porque este es el UNICO punto que acepta una fabrica de verificador de edad: arrancarServidor y construirOpcionesComposicion las aplican
// siempre que reciben una, sin importar quien las invoque. Siempre leen process.env y el destino EFECTIVO de la conexion; ningun llamante puede sustituirlos.
// Este modulo no contiene el doble de edad ni su marcador: solo decide si una fabrica puede usarse.

// Variable de entorno que debe estar presente para aceptar una fabrica de verificador de edad.
export const VARIABLE_ACTIVACION = 'PRUEBAS_AISLADAS';
// Valor exacto exigido: una frase deliberada, no un simple «1» o «true».
export const VALOR_ACTIVACION = 'SI_SOLO_DATOS_FICTICIOS';
// Valor EXPLICITO y exacto de NODE_ENV exigido en el modo aislado; ausente, vacio, «production», mayusculas y cualquier variante se rechazan.
export const NODE_ENV_EXIGIDO = 'pruebas-aisladas';
// Destino MySQL exigido para el modo aislado: la copia aislada, nunca el puerto 3306 real.
export const DESTINO_AISLADO = Object.freeze({ host: '127.0.0.1', port: 3307, database: 'licoreria_junin_currinchero_v32' });

// Lista BLANCA y minima de dialectOptions: exactamente las tres opciones inocuas que opcionesSequelize (verificacionLecturaMysql.js) usa hoy.
// Cualquier otra (socketPath, host, port, localAddress, stream, flags, ssl, etc.) puede cambiar la conexion real y se rechaza.
export const OPCIONES_DIALECTO_PERMITIDAS = Object.freeze(['supportBigNumbers', 'bigNumberStrings', 'connectTimeout']);

// Indica si un valor es «ausente» (undefined, null o false).
const ausente = (valor) => valor === undefined || valor === null || valor === false;

// Indica si un valor es un objeto literal y no una lista, null u otra instancia.
function esObjetoPlano(valor) {
  // Descarta null, primitivos y listas.
  if (valor === null || typeof valor !== 'object' || Array.isArray(valor)) return false;
  // Acepta Object.prototype y tambien objetos sin prototipo.
  const prototipo = Object.getPrototypeOf(valor);
  // Comprueba el prototipo.
  return prototipo === Object.prototype || prototipo === null;
}

// Indica si la configuracion FINAL puede alterar el destino real de la conexion: replicacion, opciones de dialecto fuera de la lista blanca, SSL, socket, protocolo, modulo alterno o URL.
export function conexionPuedeAlterarDestino(destino) {
  // Un getter o Proxy hostil puede lanzar al inspeccionarse; cualquier fallo se trata como alterada (falla cerrado).
  try {
    // Sequelize usa replication.write y replication.read en lugar de host, puerto y base cuando existe cualquier valor de replicacion.
    if (!ausente(destino?.replication)) return true;
    // El controlador efectivo debe ser exactamente el mysql2 autorizado (o estar ausente: Sequelize usa entonces su mysql2 predeterminado); cualquier otro puede ignorar el destino validado.
    if (![destino?.dialectModule, destino?.dialectModuleOpciones].every((modulo) => modulo === undefined || modulo === null || modulo === mysql2)) return true;
    // Otras vias de conexion distintas del TCP directo a host y puerto.
    if (!ausente(destino?.ssl) || !ausente(destino?.native) || !ausente(destino?.dialectModulePath) || !ausente(destino?.socketPath) || !ausente(destino?.url)) return true;
    // El protocolo, si se informa, debe ser el TCP por defecto.
    if (destino?.protocol !== undefined && destino.protocol !== null && destino.protocol !== 'tcp') return true;
    // Las opciones de dialecto se mezclan en la conexion real: solo se admite la lista blanca.
    const opciones = destino?.dialectOptions;
    // Sin opciones de dialecto no hay nada que mezclar.
    if (ausente(opciones)) return false;
    // Deben ser un objeto literal.
    if (!esObjetoPlano(opciones)) return true;
    // Todas las claves (incluidas las simbolicas y las no enumerables) deben estar en la lista blanca.
    if (!Reflect.ownKeys(opciones).every((clave) => OPCIONES_DIALECTO_PERMITIDAS.includes(clave))) return true;
    // Los valores tambien deben ser del tipo esperado: booleanos para las dos primeras y un entero positivo para el tiempo de espera.
    const { supportBigNumbers, bigNumberStrings, connectTimeout } = opciones;
    // Booleanos o ausentes.
    if ((supportBigNumbers !== undefined && typeof supportBigNumbers !== 'boolean') || (bigNumberStrings !== undefined && typeof bigNumberStrings !== 'boolean')) return true;
    // Entero positivo o ausente.
    if (connectTimeout !== undefined && (!Number.isSafeInteger(connectTimeout) || connectTimeout < 1)) return true;
    // Sin hallazgos.
    return false;
  } catch { // No conserva el error, que podria contener datos de la entrada.
    // Lo que no puede inspeccionarse se considera alterado.
    return true;
  }
}

// Construye el destino EFECTIVO PREVIO a crear la instancia: las opciones finales de Sequelize (host, puerto, base, usuario, replicacion y dialectOptions) sin la clave.
export function obtenerDestinoPrevio() {
  // Opciones que recibira Sequelize, con la cuenta fija del launcher; la clave no se incluye.
  const { password, ...opciones } = { ...opcionesSequelize({ password: undefined, controlador: mysql2 }), username: USUARIO_MYSQL };
  // Entrega solo los datos que determinan el destino.
  return { host: opciones.host, port: opciones.port, database: opciones.database, username: opciones.username, dialect: opciones.dialect, replication: opciones.replication, dialectOptions: opciones.dialectOptions, ssl: opciones.ssl, native: opciones.native, protocol: opciones.protocol, dialectModulePath: opciones.dialectModulePath, dialectModule: opciones.dialectModule, socketPath: opciones.socketPath, url: opciones.url };
}

// Capa 2 (TIEMPO DE EJECUCION): comprueba contra el servidor REALMENTE conectado, con una consulta de solo lectura, que el puerto, la base y la cuenta sean los aislados.
// Si no coinciden (o la consulta falla) cierra la conexion y lanza ErrorModoPruebasAisladas; se invoca antes de crear el doble y de escuchar.
export async function exigirServidorConectado({ sequelize } = {}) {
  // Resultado de la comprobacion; cualquier fallo equivale a no coincidir.
  let coincide = false;
  // Protege la consulta: un error no puede filtrar SQL ni credenciales.
  try {
    // Consulta de solo lectura sobre el servidor realmente conectado.
    const filas = await sequelize.query(SENTENCIA_SERVIDOR, { type: 'SELECT', logging: false });
    // Primera fila de la respuesta.
    const fila = Array.isArray(filas) ? filas[0] : undefined;
    // La cuenta efectiva llega como «usuario@host»: el usuario debe ser exactamente el del launcher y el host no puede estar vacio.
    const [usuario, ...resto] = typeof fila?.cuenta === 'string' ? fila.cuenta.split('@') : [];
    // El puerto, la base y la cuenta deben coincidir exactamente con el destino aislado.
    coincide = String(fila?.puerto) === String(DESTINO_AISLADO.port) && fila?.base === DESTINO_AISLADO.database && usuario === USUARIO_MYSQL && resto.length === 1 && resto[0] !== '';
  } catch { // No conserva el error, que podria contener SQL o datos de la conexion.
    // Una consulta fallida no aprueba.
    coincide = false;
  }
  // Con coincidencia total se continua.
  if (coincide) return;
  // Sin coincidencia se cierra la conexion antes de lanzar; un fallo al cerrar no cambia el resultado.
  try { await sequelize?.close?.(); } catch { /* el cierre fallido no altera el rechazo */ }
  // Lanza con el motivo fijo, sin valores del servidor.
  throw new ErrorModoPruebasAisladas({ motivos: ['servidor_no_aislado'], mensajes: [MENSAJES.servidor_no_aislado] });
}

// Obtiene el destino EFECTIVO de una instancia de Sequelize ya creada: la configuracion final mas las opciones que el gestor de conexiones mezcla al conectar.
export function obtenerDestinoDeInstancia(sequelize) {
  // Configuracion final y opciones de la instancia.
  const config = sequelize?.config ?? {};
  // Opciones originales (replication y dialectOptions tambien viven aqui).
  const opciones = sequelize?.options ?? {};
  // Une las opciones de dialecto de ambos lugares: una clave extra en cualquiera de los dos aparece en la union.
  const dialectOptions = ausente(config.dialectOptions) && ausente(opciones.dialectOptions) ? undefined : (esObjetoPlano(config.dialectOptions ?? {}) && esObjetoPlano(opciones.dialectOptions ?? {}) ? { ...opciones.dialectOptions, ...config.dialectOptions } : 'no_valido');
  // Entrega el destino con la primera replicacion, SSL o modo nativo que no este ausente, y el protocolo no predeterminado.
  return { host: config.host, port: config.port, database: config.database, username: config.username, dialect: opciones.dialect, replication: ausente(config.replication) ? opciones.replication : config.replication, dialectOptions, ssl: ausente(config.ssl) ? opciones.ssl : config.ssl, native: ausente(config.native) ? opciones.native : config.native, protocol: config.protocol === undefined || config.protocol === 'tcp' ? opciones.protocol : config.protocol, dialectModulePath: ausente(config.dialectModulePath) ? opciones.dialectModulePath : config.dialectModulePath, dialectModule: config.dialectModule, dialectModuleOpciones: opciones.dialectModule, socketPath: config.socketPath, url: config.url, gestor: obtenerGestorDeInstancia(sequelize) };
}

// Dialecto efectivo exigido: exactamente 'mysql', en minusculas; ausente, otro valor o mayusculas se rechazan.
export const DIALECTO_EXIGIDO = 'mysql';

// Sentencia de SOLO LECTURA con la que se comprueba el servidor realmente conectado: puerto, base activa y cuenta efectiva.
const SENTENCIA_SERVIDOR = 'SELECT @@port AS puerto, DATABASE() AS base, CURRENT_USER() AS cuenta';

// Extrae del gestor de conexiones de Sequelize la copia PROPIA con la que se abriran las conexiones (no se actualiza si luego se reescribe sequelize.config).
function obtenerGestorDeInstancia(sequelize) {
  // Copia de configuracion que conserva el gestor al crearse la instancia.
  const gestor = sequelize?.connectionManager;
  // Sin gestor o sin su configuracion no se puede comprobar: se trata como ausente (falla cerrado en la comparacion).
  if (gestor === undefined || gestor === null || gestor.config === undefined || gestor.config === null) return null;
  // Datos que determinan el destino, mas el modulo cargado realmente (lib) en lugar de la copia clonada del modulo.
  const c = gestor.config;
  // Entrega la vista del gestor.
  return { host: c.host, port: c.port, database: c.database, username: c.username, replication: c.replication, dialectOptions: c.dialectOptions, ssl: c.ssl, native: c.native, protocol: c.protocol, dialectModulePath: c.dialectModulePath, socketPath: c.socketPath, url: c.url, lib: gestor.lib };
}

// Indica si dos conjuntos de dialectOptions son iguales (ausente equivale a vacio): mismas claves y mismos valores.
function mismasOpciones(a, b) {
  // Normaliza ausente a objeto vacio.
  const x = ausente(a) ? {} : a;
  // Normaliza el segundo.
  const y = ausente(b) ? {} : b;
  // Deben ser objetos literales.
  if (!esObjetoPlano(x) || !esObjetoPlano(y)) return false;
  // Mismas claves y valores estrictamente iguales.
  const claves = Reflect.ownKeys(x);
  // Mismo numero de claves y cada una con el mismo valor.
  return claves.length === Reflect.ownKeys(y).length && claves.every((clave) => Object.hasOwn(y, clave) && x[clave] === y[clave]);
}

// Indica si la copia del gestor de conexiones diverge de la configuracion validada o puede alterar el destino; la ausencia del gestor tambien es divergencia.
export function gestorDivergente(destino) {
  // Un getter o Proxy hostil puede lanzar al inspeccionarse; cualquier fallo se trata como divergente.
  try {
    // El gestor debe existir.
    const gestor = destino?.gestor;
    // Sin gestor no hay copia que validar.
    if (gestor === null || typeof gestor !== 'object') return true;
    // Host, base y cuenta del gestor deben coincidir con la configuracion validada.
    if (gestor.host !== destino.host || gestor.database !== destino.database || gestor.username !== destino.username) return true;
    // El puerto tambien (puede llegar como numero o texto).
    if (String(gestor.port) !== String(destino.port)) return true;
    // Las opciones de dialecto del gestor deben ser iguales a las validadas.
    if (!mismasOpciones(gestor.dialectOptions, destino.dialectOptions)) return true;
    // La copia del gestor tambien debe cumplir la lista blanca y no usar replicacion, SSL, socket ni modulo alterno.
    if (conexionPuedeAlterarDestino(gestor)) return true;
    // El modulo realmente cargado por el gestor debe ser exactamente el mysql2 autorizado.
    if (gestor.lib !== mysql2) return true;
    // Sin divergencias.
    return false;
  } catch { // No conserva el error, que podria contener datos de la entrada.
    // Lo que no puede inspeccionarse se trata como divergente.
    return true;
  }
}

// Mensajes fijos de cada condicion incumplida, sin valores del entorno.
const MENSAJES = Object.freeze({
  // La copia del gestor de conexiones diverge de sequelize.config o del destino aislado.
  gestor_divergente: 'El gestor de conexiones debe coincidir con la configuracion validada y usar el mysql2 autorizado.',
  // El servidor realmente conectado no es el aislado.
  servidor_no_aislado: `El servidor conectado debe ser el puerto ${DESTINO_AISLADO.port}, la base ${DESTINO_AISLADO.database} y la cuenta ${USUARIO_MYSQL}.`,
  // El dialecto efectivo no es exactamente mysql.
  dialecto_distinto: `El dialecto efectivo debe ser exactamente ${DIALECTO_EXIGIDO}.`,
  // La cuenta efectiva no es la del launcher.
  usuario_distinto: `La cuenta MySQL efectiva debe ser exactamente ${USUARIO_MYSQL}.`,
  // La conexion final puede alterar el destino: replicacion, dialectOptions fuera de la lista blanca, SSL, socket, protocolo o modulo alterno.
  conexion_alterada: `La conexion no admite replicacion ni opciones de dialecto fuera de la lista blanca (${OPCIONES_DIALECTO_PERMITIDAS.join(', ')}).`,
  // Falta la variable de activacion explicita o su valor no es el exacto.
  sin_activacion: `Falta la variable ${VARIABLE_ACTIVACION}=${VALOR_ACTIVACION}.`,
  // El destino MySQL no es la copia aislada (por ejemplo, el puerto real 3306).
  destino_no_aislado: `El destino MySQL debe ser exactamente ${DESTINO_AISLADO.host}:${DESTINO_AISLADO.port} (copia aislada).`,
  // La base no es la aprobada.
  base_distinta: `La base debe ser exactamente ${DESTINO_AISLADO.database}.`,
  // NODE_ENV no es el valor explicito exigido (ausente, vacio, production o variante).
  entorno_no_permitido: `NODE_ENV debe ser exactamente ${NODE_ENV_EXIGIDO} en el modo de pruebas aisladas.`,
  // La escucha no es exclusivamente el bucle local.
  escucha_no_local: 'La escucha debe ser exclusivamente 127.0.0.1.'
});

// Evalua todas las condiciones y devuelve {permitido, motivos, mensajes}; no lanza ni imprime.
export function comprobarCondicionesArranque({ entorno, destino, escucha } = {}) {
  // Motivos incumplidos, por codigo fijo.
  const motivos = [];
  // La activacion exige el valor exacto, sin espacios ni variantes.
  if (entorno?.[VARIABLE_ACTIVACION] !== VALOR_ACTIVACION) motivos.push('sin_activacion');
  // El host y el puerto deben ser exactamente los de la copia aislada; el puerto real 3306 se rechaza (el puerto puede llegar como numero o texto de Sequelize).
  if (destino?.host !== DESTINO_AISLADO.host || String(destino?.port) !== String(DESTINO_AISLADO.port)) motivos.push('destino_no_aislado');
  // La base debe ser exactamente la aprobada.
  if (destino?.database !== DESTINO_AISLADO.database) motivos.push('base_distinta');
  // La cuenta MySQL efectiva debe ser la del launcher.
  if (destino?.username !== USUARIO_MYSQL) motivos.push('usuario_distinto');
  // El dialecto efectivo debe ser exactamente mysql: otro dialecto usaria otro controlador y otro destino.
  if (destino?.dialect !== DIALECTO_EXIGIDO) motivos.push('dialecto_distinto');
  // La configuracion final no puede alterar el destino: sin replicacion y con dialectOptions solo de la lista blanca.
  if (conexionPuedeAlterarDestino(destino)) motivos.push('conexion_alterada');
  // Si el destino proviene de una instancia, la copia propia del gestor de conexiones debe coincidir con la configuracion validada (reescribir sequelize.config despues no basta).
  if (destino !== null && typeof destino === 'object' && 'gestor' in destino && gestorDivergente(destino)) motivos.push('gestor_divergente');
  // NODE_ENV debe ser EXACTAMENTE el valor explicito: sin recortes, sin cambios de mayusculas y sin aceptar ausente o vacio.
  if (entorno?.NODE_ENV !== NODE_ENV_EXIGIDO) motivos.push('entorno_no_permitido');
  // La escucha debe ser exclusivamente el bucle local IPv4.
  if (escucha?.host !== '127.0.0.1') motivos.push('escucha_no_local');
  // Entrega el resultado con los mensajes fijos.
  return { permitido: motivos.length === 0, motivos, mensajes: motivos.map((motivo) => MENSAJES[motivo]) };
}

// Error de las guardas: lleva los codigos de las condiciones incumplidas y un mensaje fijo, nunca valores del entorno.
export class ErrorModoPruebasAisladas extends Error {
  // Recibe el resultado de comprobarCondicionesArranque.
  constructor(condiciones) {
    // Mensaje constante con los codigos de motivo.
    super(`Verificador de edad rechazado: ${condiciones.motivos.join(', ')}.`);
    // Nombre reconocible.
    this.name = 'ErrorModoPruebasAisladas';
    // Codigos fijos de las condiciones incumplidas.
    this.motivos = condiciones.motivos;
    // Mensajes fijos para mostrar al operador.
    this.mensajes = condiciones.mensajes;
  }
}

// Exige las guardas al aceptar una fabrica: lanza ErrorModoPruebasAisladas si falta cualquiera. «entorno» solo lo sustituyen las pruebas de esta funcion; los puntos de entrada usan process.env.
export function exigirGuardasVerificadorEdad({ destino, entorno = process.env } = {}) {
  // Evalua todas las condiciones contra el destino EFECTIVO recibido.
  const condiciones = comprobarCondicionesArranque({ entorno, destino, escucha: ESCUCHA_LOCAL });
  // Con cualquier condicion incumplida se falla cerrado.
  if (!condiciones.permitido) throw new ErrorModoPruebasAisladas(condiciones);
}

export function validarClavesEntorno(entorno = process.env) {
  leerClaveRevocacion(entorno);
  leerClavesJwt(entorno);
  leerClaveRestablecimiento(entorno);
}

// Exige que lo entregado como fabrica sea una funcion; cualquier otra cosa distinta de «ausente» se rechaza.
function validarFabrica(crearVerificadorEdad) {
  // Ausente: no hay verificador y los pedidos reales quedan bloqueados.
  if (crearVerificadorEdad === undefined) return;
  // Un valor que no es funcion no se interpreta como «sin verificador»: se rechaza.
  if (typeof crearVerificadorEdad !== 'function') throw new TypeError('La fabrica de verificador de edad debe ser una funcion.');
}

// Construye las dependencias de la composicion a partir de una instancia de Sequelize ya creada (no abre conexiones por si mismo).
// «crearVerificadorEdad» es opcional: sin el, «pedidos» y «pedidosAdmin» NO llevan la clave verificarEdad y los pedidos reales quedan bloqueados (RF-264, DP-17).
export async function construirOpcionesComposicion({ sequelize, entorno = process.env, crearVerificadorEdad } = {}) {
  // Una fabrica de verificador solo se acepta con TODAS las guardas, evaluadas contra process.env y contra el destino EFECTIVO de la instancia de Sequelize recibida.
  validarFabrica(crearVerificadorEdad);
  // Con fabrica, se exigen las guardas estaticas (capa 1) antes de crear ningun modelo ni de invocarla.
  if (crearVerificadorEdad !== undefined) exigirGuardasVerificadorEdad({ destino: obtenerDestinoDeInstancia(sequelize) });
  // Con fabrica, se comprueba ademas el servidor REALMENTE conectado (capa 2) antes de crear modelos, de invocar la fabrica y de aceptar trafico; es la UNICA ejecucion de esa consulta, por cualquier via.
  if (crearVerificadorEdad !== undefined) await exigirServidorConectado({ sequelize });
  // Modelos del catalogo.
  const modelos = definirModelosCatalogo({ sequelize, DataTypes });
  // Modelos de cuenta.
  const cuentas = definirModelosCuenta({ sequelize, DataTypes });
  // Catalogo publico con limite de filas y busqueda enlazada.
  const catalogoRepository = crearCatalogoRepository({ ...modelos, limiteFilas: 100, politicaDisponibilidad: () => true, crearLiteral: Sequelize.literal, operadorY: Op.and });
  // Lectura de existencias reales (solo lectura, sin reserva), compartida con el catalogo y con E17.
  const existenciasRepository = crearExistenciasRepository({ inventarioModel: modelos.inventarioModel });
  // Une catalogo y existencias reales.
  const baseCatalogoService = crearCatalogoService({ catalogoRepository });
  const catalogoService = crearCatalogoExistenciasService({ catalogoService: baseCatalogoService, existenciasRepository });
  // Modelo de auditoria, definido una sola vez y compartido por las altas y los pedidos.
  const auditoriaModel = definirAuditoriaModel(sequelize, DataTypes);
  // Modelos de pedidos, detalles, pagos, historial, notificaciones y configuracion del negocio.
  const modelosPedido = definirModelosPedido({ sequelize, DataTypes });
  // Modelo de movimientos, definido una sola vez y compartido por las altas y la confirmacion de pedidos (TSK-088).
  const movimientoModel = definirMovimientoInventarioModel(sequelize, DataTypes);
  definirModelos24Tablas({ sequelize, DataTypes, productoModel: modelos.productoModel, movimientoModel, usuarioModel: cuentas.usuarioModel });
  definirModelosSoporte({ sequelize, DataTypes, usuarioModel: cuentas.usuarioModel, pedidoModel: modelosPedido.pedidoModel });
  // Repositorio de pedidos con los modelos de cuenta, rol, producto, categoria, inventario y movimientos ya definidos; Sequelize aporta el literal y el operador del UPDATE condicionado.
  const pedidoRepository = crearPedidoRepository({ ...modelosPedido, comprobantePagoModel: definirComprobantePagoModel(sequelize, DataTypes), auditoriaModel, usuarioModel: cuentas.usuarioModel, rolModel: cuentas.rolModel, productoModel: modelos.productoModel, categoriaModel: modelos.categoriaModel, inventarioModel: modelos.inventarioModel, movimientoModel, crearLiteral: Sequelize.literal, operadorMayorOIgual: Op.gte });
  // Repositorio de consulta de pedidos: modelos de pedidos y de cuentas/productos ya definidos; Sequelize aporta los operadores LIKE y OR.
  const pedidoConsultaRepository = crearPedidoConsultaRepository({ pedidoModel: modelosPedido.pedidoModel, pedidoDetalleModel: modelosPedido.pedidoDetalleModel, pagoModel: modelosPedido.pagoModel, historialEstadoPedidoModel: modelosPedido.historialEstadoPedidoModel, usuarioModel: cuentas.usuarioModel, productoModel: modelos.productoModel, operadores: { like: Op.like, or: Op.or, gte: Op.gte, lt: Op.lt } });
  // Agrupa los repositorios que usa el panel.
  const repositorios = {
    // Altas y auditoria.
    altas: crearDatosPruebaRepository({ ...modelos, movimientoModel, auditoriaModel }),
    // Listados.
    listados: crearAdministracionRepository(modelos),
    // Autenticacion.
    cuentas: crearCuentaRepository(cuentas),
    // Registro publico de cuentas Usuario.
    registro: crearRegistroRepository(cuentas),
    // Identidad vigente.
    identidades: crearIdentidadRepository(cuentas),
    // Permisos.
    permisos: crearPermisoRepository({ sequelize }),
    edad: crearEdadRepository({ usuarioModel: cuentas.usuarioModel, rolModel: cuentas.rolModel, auditoriaModel }),
    restablecimiento: crearRestablecimientoRepository({ usuarioModel: cuentas.usuarioModel, rolModel: cuentas.rolModel, auditoriaModel }),
    cuentasAdmin: crearCuentasAdminRepository({ sequelize, usuarioModel: cuentas.usuarioModel, rolModel: cuentas.rolModel }),
    inventario: crearInventarioRepository({ sequelize, inventarioModel: modelos.inventarioModel, movimientoModel }),
    perfilUsuario: crearPerfilUsuarioRepository({ usuarioModel: cuentas.usuarioModel, rolModel: cuentas.rolModel }),
    direcciones: crearDireccionUsuarioRepository({ direccionModel: definirDireccionModel(sequelize, DataTypes) }),
    configuracion: crearConfiguracionRepository({ configuracionModel: modelosPedido.configuracionNegocioModel }),
    clientes: crearClientesRepository({ sequelize }),
    reportes: crearReportesRepository({ sequelize }),
    verificacionPagos: crearVerificacionPagosRepository({ sequelize }),
    notificaciones: crearNotificacionesRepository({ sequelize }),
    ivaCostos: crearIvaCostosRepository({ sequelize }),
    gastos: crearGastosRepository({ sequelize }),
    ventas: crearVentasRepository({ sequelize }),
    soporte: crearSoporteRepository({ sequelize })
  };
  // Configuracion de cotizaciones y pedidos, leida una sola vez sin valores por defecto.
  const configuracionCotizacion = leerConfiguracionCotizacion(entorno);
  const direccionRepository = crearDireccionRepository({ sequelize });
  // Verificador de edad: solo existe si el launcher entrego una fabrica; el launcher real nunca la entrega.
  const verificarEdad = typeof crearVerificadorEdad === 'function' ? crearVerificadorEdad({ usuarioModel: cuentas.usuarioModel }) : undefined;
  const almacenComprobantes = crearAlmacenDesdeEntorno(entorno);
  const catalogoPublicoServicio = crearCatalogoPublicoService({ catalogoService: baseCatalogoService, repositorio: crearCatalogoPublicoRepository({ sequelize }) });
  const push = crearPushBeamsDesdeEntorno(entorno);
  const adaptadoresIa = crearAdaptadoresOpenAI({ entorno });
  const presupuestoAsistentesRepository = crearPresupuestoAsistentesRepository({ sequelize });
  const presupuestoAsistentes = crearPresupuestoAsistentesService({ repositorio: presupuestoAsistentesRepository, enTransaccion: (trabajo) => sequelize.transaction(trabajo), crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t), ...opcionesPresupuestoIa(adaptadoresIa) });
    crearBarridoPeriodico({ presupuesto: presupuestoAsistentes }).iniciar();
  // Entrega lo que recibe componerServidorLocal; «verificarEdad» solo aparece cuando existe.
  return {
    // Repositorios del panel y de sesion.
    repositorios,
    // Catalogo publico con existencias.
    catalogoService,
    catalogoPublico: catalogoPublicoServicio,
    asistentes: crearAsistentesService({ proveedores: crearProveedoresDeContexto({ catalogoPublico: catalogoPublicoServicio, pedidoConsulta: crearPedidoConsultaService({ repositorio: pedidoConsultaRepository }), leerNegocio: async () => negocioDesdeFila(await repositorios.configuracion.leerConfiguracion()) }), registrarEvento: crearRegistroDeEventos({ enTransaccion: (trabajo) => sequelize.transaction(trabajo), crearAuditoria: (datos, t) => repositorios.altas.crearAuditoria(datos, t) }), presupuesto: presupuestoAsistentes, limitePorUsuario: crearLimitePorUsuario({ repositorio: presupuestoAsistentesRepository }), ...(adaptadoresIa ?? {}) }),
    presupuestoAsistentes,
    push,
    // Transaccion gestionada de Sequelize.
    enTransaccion: (trabajo) => sequelize.transaction(trabajo),
    // Almacen local de fotografias.
    almacen: crearAlmacenImagenes(fileURLToPath(new URL('../uploads/productos', import.meta.url))),
    // Cotizaciones (E17).
    cotizaciones: { configuracion: configuracionCotizacion, leerProductosPorIds: catalogoRepository.buscarProductosActivosPorIds, leerExistenciasPorIds: existenciasRepository.leerPorProductos, leerDireccion: direccionRepository.leerCoordenadas },
    // Registro de pedidos (E1): sin verificarEdad ni push salvo que el launcher aislado lo entregue.
    pedidos: { configuracion: configuracionCotizacion, repositorio: pedidoRepository, cancelacionUsuario: true, leerDireccion: direccionRepository.leerCoordenadas, ...(almacenComprobantes ? { comprobantes: almacenComprobantes } : {}), ...(verificarEdad ? { verificarEdad } : {}), ...(push.configurado ? { notificarPush: push.notificar } : {}) },
    // Confirmacion de pedidos (E8): igual que E1 respecto de la edad.
    pedidosAdmin: { repositorio: pedidoRepository, repositorioPagos: crearPedidoGestionRepository({ pagoModel: modelosPedido.pagoModel }), ...(verificarEdad ? { verificarEdad } : {}), ...(push.configurado ? { notificarPush: push.notificar } : {}) },
    // Consultas de pedidos (E2, E3, E6 y E7).
    pedidosConsulta: { repositorio: pedidoConsultaRepository },
    coberturaValidacion: {}
  };
}

// Arranca la API: pide la clave por teclado, comprueba el acceso a MySQL, compone la aplicacion y escucha en el bucle local.
// «nombreLog» define la carpeta de evidencias; «rotulo» se anade al mensaje final; «avisoFinal» se imprime tras abrir el puerto.
export async function arrancarServidor({ crearVerificadorEdad, nombreLog = 'TSK-077', rotulo, avisoFinal } = {}) {
  // Una fabrica de verificador de edad solo se acepta con TODAS las guardas; se evaluan ANTES de crear carpetas, pedir la clave o usar la fabrica.
  validarFabrica(crearVerificadorEdad);
  // Con fabrica, el destino EFECTIVO es el que usara la conexion (host, puerto, base, usuario, replicacion y dialectOptions finales); un incumplimiento lanza y no arranca.
  if (crearVerificadorEdad !== undefined) exigirGuardasVerificadorEdad({ destino: obtenerDestinoPrevio() });
  validarClavesEntorno(process.env);
  // Carpeta local de evidencias, fuera de los repositorios.
  const CARPETA_LOG = fileURLToPath(new URL(`../../.evidencias/${nombreLog}`, import.meta.url));
  // Crea la carpeta si falta.
  mkdirSync(CARPETA_LOG, { recursive: true });
  // Anota cada paso del arranque; nunca recibe claves ni datos personales.
  const anotar = (texto) => appendFileSync(`${CARPETA_LOG}/arranque.log`, `${new Date().toISOString()} ${texto}\n`);
  // Registra el codigo de cualquier fallo no controlado antes de salir.
  process.on('uncaughtExceptionMonitor', (error) => anotar(`fallo: ${error?.original?.code ?? error?.codigo ?? error?.name} ${error?.original?.sqlMessage ?? ''}`));
  // Deja constancia del inicio.
  anotar('inicio: esperando clave');

  // Pide la clave sin eco.
  const password = await leerContrasenaOculta({ entrada: process.stdin, salida: process.stdout, mensaje: `Clave MySQL de ${USUARIO_MYSQL}: ` });
  // La clave se recibio; no se guarda su valor.
  anotar('clave recibida');
  // Crea la conexion sin sincronizar ni migrar.
  const sequelize = new Sequelize({ ...opcionesSequelize({ password, controlador: mysql2 }), username: USUARIO_MYSQL });
  // Con fabrica, se vuelve a exigir sobre la instancia YA creada (configuracion final de Sequelize) antes de abrir ninguna conexion.
  if (crearVerificadorEdad !== undefined) exigirGuardasVerificadorEdad({ destino: obtenerDestinoDeInstancia(sequelize) });
  // Comprueba el acceso antes de abrir el puerto.
  try {
    // Abre y valida una conexion.
    await sequelize.authenticate();
  } catch (error) {
    // Anota solo el codigo tecnico.
    anotar(`conexion rechazada: ${error?.original?.code ?? error?.name}`);
    // Informa sin detalles.
    console.log('No se pudo conectar con MySQL. No se abre el puerto.');
    // Termina con error.
    process.exit(1);
  }
  // La conexion con la base fue aceptada.
  anotar('conexion aceptada');
  // La comprobacion del servidor conectado (puerto, base y cuenta) se ejecuta dentro de construirOpcionesComposicion, antes de invocar la fabrica; no se repite aqui.
  // Anota el codigo de cualquier consulta fallida para poder diagnosticarla.
  const consultar = sequelize.query.bind(sequelize);
  // Envuelve las consultas sin cambiar su resultado.
  sequelize.query = (...argumentos) => consultar(...argumentos).catch((error) => {
    // Codigo tecnico de MySQL.
    const codigo = error?.original?.code ?? error?.name ?? 'error';
    // El mensaje solo se guarda en errores de permisos o de estructura, que no contienen datos personales.
    anotar(`consulta fallida: ${codigo} ${/DENIED|BAD_FIELD|NO_DEFAULT|NO_SUCH/.test(codigo) ? error.original.sqlMessage : ''}`);
    // Propaga el error original.
    throw error;
  });
  // Evidencia de la base conectada: nombre real y cuentas por rol, sin datos personales.
  try {
    // Pregunta el nombre de la base activa.
    const [base] = await sequelize.query('SELECT DATABASE() AS nombre', { type: 'SELECT', logging: false });
    // Cuenta usuarios por identificador de rol usando solo columnas autorizadas.
    const porRol = await sequelize.query('SELECT id_rol, COUNT(id_usuario) AS cuentas FROM usuarios GROUP BY id_rol ORDER BY id_rol', { type: 'SELECT', logging: false });
    // Guarda la misma evidencia en el registro.
    anotar(`base ${base.nombre} | cuentas por rol ${porRol.map((f) => `${f.id_rol}=${f.cuentas}`).join(', ')}`);
    // Muestra el resultado en la terminal del propietario.
    console.log(`Base conectada: ${base.nombre} | cuentas por rol: ${porRol.map((f) => `${f.id_rol}=${f.cuentas}`).join(', ')}`);
  } catch (error) {
    // Informa solo el codigo tecnico y continua el arranque.
    console.log(`No se pudo leer la evidencia de la base (${error?.original?.code ?? error?.name ?? 'error'}).`);
  }

  // Compone la aplicacion con las dependencias comunes; sin fabrica de edad los pedidos reales quedan bloqueados.
  const app = await componerServidorLocal({ express, ...(await construirOpcionesComposicion({ sequelize, entorno: process.env, crearVerificadorEdad })) });
  // Escucha exclusivamente en el bucle local.
  app.listen(ESCUCHA_LOCAL.puerto, ESCUCHA_LOCAL.host, (error) => {
    // Puerto ocupado u otro fallo de escucha.
    if (error) {
      // Avisa sin afirmar que la API esta activa.
      console.log(`No se pudo abrir el puerto ${ESCUCHA_LOCAL.puerto}: cierre el otro servidor.`);
      // Termina con error.
      process.exit(1);
    }
    // Anota que la API quedo activa.
    anotar(`escuchando ${ESCUCHA_LOCAL.puerto}`);
    // Confirma la escucha local.
    console.log(`API con MySQL${rotulo ? ` (${rotulo})` : ''} en http://${ESCUCHA_LOCAL.host}:${ESCUCHA_LOCAL.puerto}`);
    // Repite el aviso del launcher que lo pida, para que quede visible junto a la confirmacion.
    if (avisoFinal) console.log(avisoFinal);
  });
}
