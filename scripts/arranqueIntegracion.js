import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import express from 'express';
import mysql2 from 'mysql2';
import { Sequelize } from 'sequelize';
import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { VARIABLES_ASISTENTES_IA } from '../src/config/variablesAsistentesIa.js';
import { VARIABLES_ORIGEN_PROXY } from '../src/config/origenProxy.js';
import { TABLAS_ESPERADAS, opcionesSequelize } from '../src/utils/verificacionLecturaMysql.js';
import { conexionPuedeAlterarDestino, construirOpcionesComposicion, gestorDivergente, obtenerDestinoDeInstancia } from './arranqueServidor.js';

export const BASE_INTEGRACION = 'licoreria_prueba_copia';
export const USUARIO_INTEGRACION = 'licoreria_integracion';
export const NODE_ENV_INTEGRACION = 'integracion';
export const BASE_ORIGINAL = 'licoreria_junin_currinchero_v32';
export const HOST_MYSQL_INTEGRACION = '127.0.0.1';
export const HOSTS_LOCALES = Object.freeze(['localhost', '127.0.0.1']);
export const ESCUCHA_INTEGRACION = Object.freeze({ host: '127.0.0.1', puertoPredeterminado: 3100 });
export const ORIGENES_CORS_INTEGRACION = Object.freeze(['http://localhost:8100', 'http://localhost:4200', 'http://localhost:4201']);
export const TABLAS_INTEGRACION = Object.freeze([...TABLAS_ESPERADAS, 'tarifas_iva', 'perdidas_inventario', 'gastos_operativos']);
export const VARIABLES_COMPOSICION = Object.freeze(['JWT_CLAVE_USUARIO', 'JWT_CLAVE_ADMIN', 'REVOCACION_CLAVE', 'RESTABLECIMIENTO_CLAVE', 'COMPROBANTES_DIR', 'PUSHER_BEAMS_INSTANCE_ID', 'PUSHER_BEAMS_SECRET_KEY', 'COTIZACION_CLAVE_FIRMA', 'COTIZACION_DURACION_SEGUNDOS', 'COTIZACION_KID', 'COTIZACION_TOPE_SEGUNDOS', 'PEDIDOS_CLAVE_CODIGO', 'COBERTURA_GEOJSON', 'CONFIAR_CLOUDFLARE', 'CLOUDFLARE_RANGOS', 'SMTP_HOST', 'SMTP_PUERTO', 'SMTP_USUARIO', 'SMTP_CLAVE', 'SMTP_REMITENTE', ...VARIABLES_ORIGEN_PROXY, ...VARIABLES_ASISTENTES_IA]);

const SENTENCIA_SERVIDOR = 'SELECT @@port AS puerto, DATABASE() AS base, CURRENT_USER() AS cuenta';
const SENTENCIA_TABLAS = "SELECT table_name AS tabla FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'";
const SENTENCIA_CONFIGURACION = 'SELECT COUNT(*) AS total FROM configuracion_negocio';
const FORMATO_PUERTO = /^[0-9]{1,5}$/;

const MENSAJES = Object.freeze({
  entorno_no_permitido: `NODE_ENV debe ser exactamente ${NODE_ENV_INTEGRACION}.`,
  base_distinta: `La base debe ser exactamente ${BASE_INTEGRACION}.`,
  base_original: 'La base original o cualquier base v32 esta prohibida en la integracion.',
  usuario_distinto: `El usuario MySQL debe ser exactamente ${USUARIO_INTEGRACION}.`,
  host_no_local: 'El host MySQL debe ser localhost o 127.0.0.1.',
  puerto_mysql_invalido: 'INTEGRACION_MYSQL_PUERTO debe ser un puerto entero valido y coincidir con el destino.',
  puerto_http_invalido: 'INTEGRACION_PUERTO_HTTP debe ser un puerto entero entre 1024 y 65535.',
  clave_ausente: 'Falta INTEGRACION_MYSQL_CLAVE.',
  dialecto_distinto: 'El dialecto efectivo debe ser exactamente mysql.',
  conexion_alterada: 'La conexion no admite replicacion ni opciones de dialecto fuera de la lista blanca.',
  gestor_divergente: 'El gestor de conexiones debe coincidir con la configuracion validada y usar el mysql2 autorizado.',
  conexion_rechazada: 'No se pudo conectar con MySQL. No se abre el puerto.',
  servidor_no_coincide: `El servidor conectado debe ser la base ${BASE_INTEGRACION}, la cuenta ${USUARIO_INTEGRACION} y el puerto configurado.`,
  estructura_incompleta: 'La base no contiene exactamente las 24 tablas esperadas.',
  configuracion_ausente: 'Falta la fila de configuracion_negocio.',
  puerto_http_ocupado: 'No se pudo abrir el puerto HTTP de integracion.'
});

export class ErrorArranqueIntegracion extends Error {
  constructor(motivos) {
    super(`Arranque de integracion rechazado: ${motivos.join(', ')}.`);
    this.name = 'ErrorArranqueIntegracion';
    this.motivos = Object.freeze([...motivos]);
    this.mensajes = Object.freeze(motivos.map((motivo) => MENSAJES[motivo]));
  }
}

function leerPuerto(valor, minimo, maximo) {
  if (typeof valor !== 'string' || !FORMATO_PUERTO.test(valor)) return null;
  const numero = Number(valor);
  return numero >= minimo && numero <= maximo ? numero : null;
}

const leerTexto = (entorno, nombre) => (typeof entorno?.[nombre] === 'string' ? entorno[nombre] : '');

export function leerConfiguracionIntegracion(entorno = process.env) {
  const puertoHttpTexto = leerTexto(entorno, 'INTEGRACION_PUERTO_HTTP');
  return Object.freeze({
    host: HOST_MYSQL_INTEGRACION,
    usuario: leerTexto(entorno, 'INTEGRACION_MYSQL_USUARIO'),
    base: leerTexto(entorno, 'INTEGRACION_MYSQL_BASE'),
    puertoMysql: leerPuerto(entorno?.INTEGRACION_MYSQL_PUERTO, 1, 65535),
    puertoHttp: puertoHttpTexto === '' ? ESCUCHA_INTEGRACION.puertoPredeterminado : leerPuerto(puertoHttpTexto, 1024, 65535),
    claveConfigurada: leerTexto(entorno, 'INTEGRACION_MYSQL_CLAVE') !== ''
  });
}

export function construirOpcionesIntegracion(configuracion, clave) {
  return {
    ...opcionesSequelize({ password: clave, controlador: mysql2 }),
    host: configuracion.host,
    port: configuracion.puertoMysql,
    database: configuracion.base,
    username: configuracion.usuario,
    pool: { max: 5, min: 0, acquire: 10000, idle: 10000 }
  };
}

export function comprobarCondicionesIntegracion({ entorno, configuracion, destino } = {}) {
  const motivos = new Set();
  if (entorno?.NODE_ENV !== NODE_ENV_INTEGRACION) motivos.add('entorno_no_permitido');
  for (const base of [configuracion?.base, destino?.database]) {
    if (base !== BASE_INTEGRACION) motivos.add('base_distinta');
    if (typeof base === 'string' && (base === BASE_ORIGINAL || /v32/i.test(base))) motivos.add('base_original');
  }
  if (configuracion?.usuario !== USUARIO_INTEGRACION || destino?.username !== USUARIO_INTEGRACION) motivos.add('usuario_distinto');
  if (!HOSTS_LOCALES.includes(destino?.host)) motivos.add('host_no_local');
  if (configuracion?.puertoMysql === null || configuracion?.puertoMysql === undefined || String(destino?.port) !== String(configuracion.puertoMysql)) motivos.add('puerto_mysql_invalido');
  if (configuracion?.puertoHttp === null || configuracion?.puertoHttp === undefined) motivos.add('puerto_http_invalido');
  if (configuracion?.claveConfigurada !== true) motivos.add('clave_ausente');
  if (destino?.dialect !== 'mysql') motivos.add('dialecto_distinto');
  if (conexionPuedeAlterarDestino(destino)) motivos.add('conexion_alterada');
  if (destino !== null && typeof destino === 'object' && 'gestor' in destino && gestorDivergente(destino)) motivos.add('gestor_divergente');
  return Object.freeze({ permitido: motivos.size === 0, motivos: Object.freeze([...motivos]) });
}

function exigirCondiciones(datos) {
  const condiciones = comprobarCondicionesIntegracion(datos);
  if (!condiciones.permitido) throw new ErrorArranqueIntegracion(condiciones.motivos);
}

async function cerrar(sequelize) {
  try {
    await sequelize?.close?.();
  } catch {
    return;
  }
}

export async function exigirServidorIntegracion({ sequelize, configuracion } = {}) {
  let coincide = false;
  try {
    const filas = await sequelize.query(SENTENCIA_SERVIDOR, { type: 'SELECT', logging: false });
    const fila = Array.isArray(filas) ? filas[0] : undefined;
    const [usuario, ...resto] = typeof fila?.cuenta === 'string' ? fila.cuenta.split('@') : [];
    coincide = fila?.base === BASE_INTEGRACION && usuario === USUARIO_INTEGRACION && resto.length === 1 && resto[0] !== '' && String(fila?.puerto) === String(configuracion?.puertoMysql);
  } catch {
    coincide = false;
  }
  if (coincide) return;
  await cerrar(sequelize);
  throw new ErrorArranqueIntegracion(['servidor_no_coincide']);
}

export async function verificarEstructuraIntegracion({ sequelize } = {}) {
  let tablas;
  let filasConfiguracion;
  try {
    const encontradas = await sequelize.query(SENTENCIA_TABLAS, { type: 'SELECT', logging: false });
    tablas = new Set((Array.isArray(encontradas) ? encontradas : []).map((fila) => String(fila?.tabla ?? '')));
  } catch {
    tablas = new Set();
  }
  if (tablas.size !== TABLAS_INTEGRACION.length || !TABLAS_INTEGRACION.every((nombre) => tablas.has(nombre))) {
    await cerrar(sequelize);
    throw new ErrorArranqueIntegracion(['estructura_incompleta']);
  }
  try {
    const filas = await sequelize.query(SENTENCIA_CONFIGURACION, { type: 'SELECT', logging: false });
    filasConfiguracion = Number(Array.isArray(filas) ? filas[0]?.total : 0);
  } catch {
    filasConfiguracion = 0;
  }
  if (!Number.isSafeInteger(filasConfiguracion) || filasConfiguracion < 1) {
    await cerrar(sequelize);
    throw new ErrorArranqueIntegracion(['configuracion_ausente']);
  }
  return Object.freeze({ tablas: tablas.size, filasConfiguracion });
}

export function construirEntornoComposicion(entorno = process.env) {
  const entornoApp = {};
  for (const nombre of VARIABLES_COMPOSICION) {
    const valor = entorno?.[nombre];
    if (typeof valor === 'string' && valor !== '') entornoApp[nombre] = valor;
  }
  entornoApp.REVOCACION_CLAVE ??= randomBytes(32).toString('hex');
  entornoApp.RESTABLECIMIENTO_CLAVE ??= randomBytes(32).toString('hex');
  return Object.freeze(entornoApp);
}

function escucharEn({ app, puerto, host }) {
  return new Promise((resolver, rechazar) => {
    const servidor = app.listen(puerto, host, (error) => {
      if (error) rechazar(new ErrorArranqueIntegracion(['puerto_http_ocupado']));
      else resolver(servidor);
    });
    servidor.once?.('error', () => rechazar(new ErrorArranqueIntegracion(['puerto_http_ocupado'])));
  });
}

export async function arrancarIntegracion({ entorno = process.env, crearSequelize = (opciones) => new Sequelize(opciones), componer = componerServidorLocal, construirOpcionesApp = construirOpcionesComposicion, escuchar = escucharEn, escribir = console.log } = {}) {
  const configuracion = leerConfiguracionIntegracion(entorno);
  const clave = leerTexto(entorno, 'INTEGRACION_MYSQL_CLAVE');
  const opciones = construirOpcionesIntegracion(configuracion, clave);
  const { password: ignorada, ...destinoPrevio } = opciones;
  exigirCondiciones({ entorno, configuracion, destino: destinoPrevio });
  const sequelize = crearSequelize(opciones);
  try {
    exigirCondiciones({ entorno, configuracion, destino: obtenerDestinoDeInstancia(sequelize) });
  } catch (error) {
    await cerrar(sequelize);
    throw error;
  }
  try {
    await sequelize.authenticate();
  } catch {
    await cerrar(sequelize);
    throw new ErrorArranqueIntegracion(['conexion_rechazada']);
  }
  await exigirServidorIntegracion({ sequelize, configuracion });
  const resumen = await verificarEstructuraIntegracion({ sequelize });
  escribir(`Integracion: base ${BASE_INTEGRACION} | tablas ${resumen.tablas}/${TABLAS_INTEGRACION.length} | configuracion_negocio ${resumen.filasConfiguracion} fila(s) | origenes CORS ${ORIGENES_CORS_INTEGRACION.length}`);
  const entornoApp = construirEntornoComposicion(entorno);
  const opcionesApp = await construirOpcionesApp({ sequelize, entorno: entornoApp });
  const app = await componer({ express, ...opcionesApp, origenesCors: [...ORIGENES_CORS_INTEGRACION], entorno: entornoApp });
  const servidor = await escuchar({ app, puerto: configuracion.puertoHttp, host: ESCUCHA_INTEGRACION.host });
  escribir(`API de integracion en http://${ESCUCHA_INTEGRACION.host}:${configuracion.puertoHttp}`);
  return Object.freeze({ servidor, sequelize, resumen });
}

async function principal() {
  try {
    await arrancarIntegracion();
  } catch (error) {
    if (error instanceof ErrorArranqueIntegracion) {
      console.log('ARRANQUE DE INTEGRACION RECHAZADO.');
      for (const mensaje of error.mensajes) console.log(`- ${mensaje}`);
    } else {
      console.log('No se pudo arrancar la integracion.');
    }
    process.exit(1);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) await principal();
