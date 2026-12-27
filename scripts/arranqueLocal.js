import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import express from 'express';
import mysql2 from 'mysql2';
import { Sequelize } from 'sequelize';
import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { VARIABLES_ASISTENTES_IA } from '../src/config/variablesAsistentesIa.js';
import { VARIABLES_ORIGEN_PROXY } from '../src/config/origenProxy.js';
import { leerClavesJwt } from '../src/utils/credencialJwt.js';
import { TABLAS_ESPERADAS, opcionesSequelize } from '../src/utils/verificacionLecturaMysql.js';
import { conexionPuedeAlterarDestino, construirOpcionesComposicion, gestorDivergente, obtenerDestinoDeInstancia } from './arranqueServidor.js';

export const BASE_LOCAL = 'licoreria_junin_currinchero_v32';
export const USUARIO_LOCAL = 'licoreria_app';
export const NODE_ENV_LOCAL = 'local';
export const HOST_MYSQL_LOCAL = '127.0.0.1';
export const HOSTS_LOCALES = Object.freeze(['localhost', '127.0.0.1']);
export const BASE_COPIA_PRUEBA = 'licoreria_prueba_copia';
export const ESCUCHA_LOCAL_OFICIAL = Object.freeze({ host: '127.0.0.1', puertoPredeterminado: 3000 });
export const ORIGENES_CORS_LOCAL = Object.freeze(['http://localhost:8100', 'http://localhost:4200', 'http://localhost:4201', 'https://localhost', 'capacitor://localhost']);
export const TABLAS_LOCAL = Object.freeze([...TABLAS_ESPERADAS, 'tarifas_iva', 'perdidas_inventario', 'gastos_operativos']);
export const VARIABLES_COMPOSICION_LOCAL = Object.freeze(['JWT_CLAVE_USUARIO', 'JWT_CLAVE_ADMIN', 'REVOCACION_CLAVE', 'RESTABLECIMIENTO_CLAVE', 'COMPROBANTES_DIR', 'PUSHER_BEAMS_INSTANCE_ID', 'PUSHER_BEAMS_SECRET_KEY', 'COTIZACION_CLAVE_FIRMA', 'COTIZACION_DURACION_SEGUNDOS', 'COTIZACION_KID', 'COTIZACION_TOPE_SEGUNDOS', 'PEDIDOS_CLAVE_CODIGO', 'COBERTURA_GEOJSON', 'CONFIAR_CLOUDFLARE', 'CLOUDFLARE_RANGOS', 'SMTP_HOST', 'SMTP_PUERTO', 'SMTP_USUARIO', 'SMTP_CLAVE', 'SMTP_REMITENTE', 'CORREO_PROVEEDOR', 'GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN', 'GMAIL_REMITENTE', ...VARIABLES_ORIGEN_PROXY, ...VARIABLES_ASISTENTES_IA]);

const SENTENCIA_SERVIDOR = 'SELECT @@port AS puerto, DATABASE() AS base, CURRENT_USER() AS cuenta';
const SENTENCIA_TABLAS = "SELECT table_name AS tabla FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'";
const SENTENCIA_COLUMNA_NOTA = "SELECT column_name AS columna FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'usuarios' AND column_name = 'nota_administrativa'";
const SENTENCIA_CONFIGURACION = 'SELECT COUNT(*) AS total FROM configuracion_negocio';
const FORMATO_PUERTO = /^[0-9]{1,5}$/;
const BASE_PROHIBIDA = /prueba|copia|test/i;

const MENSAJES = Object.freeze({
  entorno_no_permitido: `NODE_ENV debe ser exactamente ${NODE_ENV_LOCAL}.`,
  base_distinta: `La base debe ser exactamente ${BASE_LOCAL}.`,
  base_prohibida: 'La copia de prueba o cualquier base con prueba, copia o test esta prohibida en el arranque local oficial.',
  usuario_distinto: `El usuario MySQL debe ser exactamente ${USUARIO_LOCAL}.`,
  host_no_local: 'El host MySQL debe ser localhost o 127.0.0.1.',
  puerto_mysql_invalido: 'LICORERIA_MYSQL_PUERTO debe ser un puerto entero valido y coincidir con el destino.',
  puerto_http_invalido: 'LICORERIA_PUERTO_HTTP debe ser un puerto entero entre 1024 y 65535.',
  clave_ausente: 'Falta LICORERIA_MYSQL_CLAVE.',
  dialecto_distinto: 'El dialecto efectivo debe ser exactamente mysql.',
  conexion_alterada: 'La conexion no admite replicacion ni opciones de dialecto fuera de la lista blanca.',
  gestor_divergente: 'El gestor de conexiones debe coincidir con la configuracion validada y usar el mysql2 autorizado.',
  conexion_rechazada: 'No se pudo conectar con MySQL. No se abre el puerto.',
  servidor_no_coincide: `El servidor conectado debe ser la base ${BASE_LOCAL}, la cuenta ${USUARIO_LOCAL} y el puerto configurado.`,
  estructura_incompleta: 'La base no contiene exactamente las 24 tablas esperadas.',
  columna_nota_ausente: 'Falta la columna usuarios.nota_administrativa: aplique la migracion 002.',
  configuracion_ausente: 'Falta la fila de configuracion_negocio.',
  claves_sesion_invalidas: 'Las claves JWT configuradas no son validas.',
  puerto_http_ocupado: 'No se pudo abrir el puerto HTTP local.'
});

export class ErrorArranqueLocal extends Error {
  constructor(motivos) {
    super(`Arranque local rechazado: ${motivos.join(', ')}.`);
    this.name = 'ErrorArranqueLocal';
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

export function leerConfiguracionLocal(entorno = process.env) {
  const puertoHttpTexto = leerTexto(entorno, 'LICORERIA_PUERTO_HTTP');
  return Object.freeze({
    host: HOST_MYSQL_LOCAL,
    usuario: leerTexto(entorno, 'LICORERIA_MYSQL_USUARIO'),
    base: leerTexto(entorno, 'LICORERIA_MYSQL_BASE'),
    puertoMysql: leerPuerto(entorno?.LICORERIA_MYSQL_PUERTO, 1, 65535),
    puertoHttp: puertoHttpTexto === '' ? ESCUCHA_LOCAL_OFICIAL.puertoPredeterminado : leerPuerto(puertoHttpTexto, 1024, 65535),
    claveConfigurada: leerTexto(entorno, 'LICORERIA_MYSQL_CLAVE') !== ''
  });
}

export function construirOpcionesLocal(configuracion, clave) {
  return {
    ...opcionesSequelize({ password: clave, controlador: mysql2 }),
    host: configuracion.host,
    port: configuracion.puertoMysql,
    database: configuracion.base,
    username: configuracion.usuario,
    pool: { max: 5, min: 0, acquire: 10000, idle: 10000 }
  };
}

export function comprobarCondicionesLocal({ entorno, configuracion, destino } = {}) {
  const motivos = new Set();
  if (entorno?.NODE_ENV !== NODE_ENV_LOCAL) motivos.add('entorno_no_permitido');
  for (const base of [configuracion?.base, destino?.database]) {
    if (base !== BASE_LOCAL) motivos.add('base_distinta');
    if (typeof base === 'string' && (base === BASE_COPIA_PRUEBA || BASE_PROHIBIDA.test(base))) motivos.add('base_prohibida');
  }
  if (configuracion?.usuario !== USUARIO_LOCAL || destino?.username !== USUARIO_LOCAL) motivos.add('usuario_distinto');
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
  const condiciones = comprobarCondicionesLocal(datos);
  if (!condiciones.permitido) throw new ErrorArranqueLocal(condiciones.motivos);
}

async function cerrar(sequelize) {
  try {
    await sequelize?.close?.();
  } catch {
    return;
  }
}

export async function exigirServidorLocal({ sequelize, configuracion } = {}) {
  let coincide = false;
  try {
    const filas = await sequelize.query(SENTENCIA_SERVIDOR, { type: 'SELECT', logging: false });
    const fila = Array.isArray(filas) ? filas[0] : undefined;
    const [usuario, ...resto] = typeof fila?.cuenta === 'string' ? fila.cuenta.split('@') : [];
    coincide = fila?.base === BASE_LOCAL && usuario === USUARIO_LOCAL && resto.length === 1 && resto[0] !== '' && String(fila?.puerto) === String(configuracion?.puertoMysql);
  } catch {
    coincide = false;
  }
  if (coincide) return;
  await cerrar(sequelize);
  throw new ErrorArranqueLocal(['servidor_no_coincide']);
}

async function consultarFilas(sequelize, sentencia) {
  try {
    const filas = await sequelize.query(sentencia, { type: 'SELECT', logging: false });
    return Array.isArray(filas) ? filas : [];
  } catch {
    return [];
  }
}

export async function verificarEstructuraLocal({ sequelize } = {}) {
  const tablas = new Set((await consultarFilas(sequelize, SENTENCIA_TABLAS)).map((fila) => String(fila?.tabla ?? '')));
  if (tablas.size !== TABLAS_LOCAL.length || !TABLAS_LOCAL.every((nombre) => tablas.has(nombre))) {
    await cerrar(sequelize);
    throw new ErrorArranqueLocal(['estructura_incompleta']);
  }
  const columna = await consultarFilas(sequelize, SENTENCIA_COLUMNA_NOTA);
  if (columna.length !== 1) {
    await cerrar(sequelize);
    throw new ErrorArranqueLocal(['columna_nota_ausente']);
  }
  const filas = await consultarFilas(sequelize, SENTENCIA_CONFIGURACION);
  const filasConfiguracion = Number(filas[0]?.total);
  if (!Number.isSafeInteger(filasConfiguracion) || filasConfiguracion < 1) {
    await cerrar(sequelize);
    throw new ErrorArranqueLocal(['configuracion_ausente']);
  }
  return Object.freeze({ tablas: tablas.size, filasConfiguracion, columnaNota: true });
}

export function construirEntornoComposicionLocal(entorno = process.env) {
  const entornoApp = {};
  for (const nombre of VARIABLES_COMPOSICION_LOCAL) {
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
      if (error) rechazar(new ErrorArranqueLocal(['puerto_http_ocupado']));
      else resolver(servidor);
    });
    servidor.once?.('error', () => rechazar(new ErrorArranqueLocal(['puerto_http_ocupado'])));
  });
}

export async function arrancarLocal({ entorno = process.env, crearSequelize = (opciones) => new Sequelize(opciones), componer = componerServidorLocal, construirOpcionesApp = construirOpcionesComposicion, escuchar = escucharEn, escribir = console.log } = {}) {
  const configuracion = leerConfiguracionLocal(entorno);
  const clave = leerTexto(entorno, 'LICORERIA_MYSQL_CLAVE');
  const opciones = construirOpcionesLocal(configuracion, clave);
  const { password: ignorada, ...destinoPrevio } = opciones;
  exigirCondiciones({ entorno, configuracion, destino: destinoPrevio });
  const entornoApp = construirEntornoComposicionLocal(entorno);
  try {
    leerClavesJwt(entornoApp);
  } catch {
    throw new ErrorArranqueLocal(['claves_sesion_invalidas']);
  }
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
    throw new ErrorArranqueLocal(['conexion_rechazada']);
  }
  await exigirServidorLocal({ sequelize, configuracion });
  const resumen = await verificarEstructuraLocal({ sequelize });
  escribir(`Local oficial: base ${BASE_LOCAL} | tablas ${resumen.tablas}/${TABLAS_LOCAL.length} | usuarios.nota_administrativa presente | configuracion_negocio ${resumen.filasConfiguracion} fila(s) | origenes CORS ${ORIGENES_CORS_LOCAL.length}`);
  const opcionesApp = await construirOpcionesApp({ sequelize, entorno: entornoApp });
  const app = await componer({ express, ...opcionesApp, origenesCors: [...ORIGENES_CORS_LOCAL], entorno: entornoApp });
  const servidor = await escuchar({ app, puerto: configuracion.puertoHttp, host: ESCUCHA_LOCAL_OFICIAL.host });
  escribir(`API local oficial en http://${ESCUCHA_LOCAL_OFICIAL.host}:${configuracion.puertoHttp}`);
  return Object.freeze({ servidor, sequelize, resumen });
}

async function principal() {
  try {
    await arrancarLocal();
  } catch (error) {
    if (error instanceof ErrorArranqueLocal) {
      console.log('ARRANQUE LOCAL RECHAZADO.');
      for (const mensaje of error.mensajes) console.log(`- ${mensaje}`);
    } else {
      console.log('No se pudo arrancar el servidor local.');
    }
    process.exit(1);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) await principal();
