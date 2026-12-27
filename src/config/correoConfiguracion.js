import nodemailer from 'nodemailer';
import { esCorreoValido } from '../validators/registroValidator.js';
import { crearTransporteGmailApi } from './correoGmailApi.js';

export const VARIABLES_CORREO = Object.freeze(['SMTP_HOST', 'SMTP_PUERTO', 'SMTP_USUARIO', 'SMTP_CLAVE', 'SMTP_REMITENTE']);
export const PUERTO_SEGURO = 465;
export const TIEMPO_MAXIMO_MS = 10000;

const MAXIMO_VARIABLE = 320;
const FORMATO_HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const FORMATO_REMITENTE = /^(?:[^<>\r\n]{1,100} )?<([^<>\s@]+@[^<>\s@]+)>$/u;

export class ErrorCorreo extends Error {
  constructor(codigo) {
    super(codigo);
    this.name = 'ErrorCorreo';
    this.codigo = codigo;
  }
}

function leerTexto(entorno, nombre) {
  const valor = entorno !== null && typeof entorno === 'object' && Object.hasOwn(entorno, nombre) ? entorno[nombre] : undefined;
  if (typeof valor !== 'string' || valor === '' || valor.length > MAXIMO_VARIABLE || /[\r\n\0]/.test(valor)) return null;
  return valor;
}

function remitenteValido(valor) {
  if (esCorreoValido(valor)) return true;
  const partes = FORMATO_REMITENTE.exec(valor);
  return partes !== null && esCorreoValido(partes[1]);
}

export const PROVEEDOR_GMAIL_API = 'gmail_api';
export const VARIABLES_GMAIL_API = Object.freeze(['CORREO_PROVEEDOR', 'GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN', 'GMAIL_REMITENTE']);

function leerConfiguracionGmailApi(entorno) {
  const [, clienteId, clienteClave, tokenRefresco, remitente] = VARIABLES_GMAIL_API.map((nombre) => leerTexto(entorno, nombre));
  if ([clienteId, clienteClave, tokenRefresco, remitente].includes(null) || !remitenteValido(remitente)) return null;
  return Object.freeze({ proveedor: PROVEEDOR_GMAIL_API, clienteId, clienteClave, tokenRefresco, remitente });
}

export function leerConfiguracionCorreo(entorno) {
  if (leerTexto(entorno, 'CORREO_PROVEEDOR') === PROVEEDOR_GMAIL_API) return leerConfiguracionGmailApi(entorno);
  const [host, puertoTexto, usuario, clave, remitente] = VARIABLES_CORREO.map((nombre) => leerTexto(entorno, nombre));
  if ([host, puertoTexto, usuario, clave, remitente].includes(null)) return null;
  if (!FORMATO_HOST.test(host) || !/^[0-9]{1,5}$/.test(puertoTexto) || !remitenteValido(remitente)) return null;
  const puerto = Number(puertoTexto);
  if (puerto < 1 || puerto > 65535) return null;
  return Object.freeze({ host, puerto, usuario, clave, remitente });
}

export function opcionesTransporte(configuracion) {
  const seguro = configuracion.puerto === PUERTO_SEGURO;
  return {
    host: configuracion.host,
    port: configuracion.puerto,
    secure: seguro,
    requireTLS: !seguro,
    auth: { user: configuracion.usuario, pass: configuracion.clave },
    connectionTimeout: TIEMPO_MAXIMO_MS,
    greetingTimeout: TIEMPO_MAXIMO_MS,
    socketTimeout: TIEMPO_MAXIMO_MS,
    dnsTimeout: TIEMPO_MAXIMO_MS,
    disableFileAccess: true,
    disableUrlAccess: true,
    tls: { minVersion: 'TLSv1.2' }
  };
}

function conLimite(promesa, milisegundos) {
  let temporizador;
  const limite = new Promise((_, rechazar) => {
    temporizador = setTimeout(() => rechazar(new ErrorCorreo('tiempo_agotado')), milisegundos);
    temporizador.unref?.();
  });
  return Promise.race([promesa, limite]).finally(() => clearTimeout(temporizador));
}

export function crearEnviadorCorreo({ configuracion, crearTransporte = (opciones) => (opciones.proveedor === PROVEEDOR_GMAIL_API ? crearTransporteGmailApi(opciones) : nodemailer.createTransport(opciones)), tiempoMaximoMs = TIEMPO_MAXIMO_MS } = {}) {
  if (configuracion === null || configuracion === undefined) {
    return Object.freeze({
      configurado: false,
      enviar: async () => {
        throw new ErrorCorreo('correo_no_configurado');
      }
    });
  }
  if (typeof crearTransporte !== 'function') throw new TypeError('Transporte de correo no válido.');
  let transporte;
  const obtener = () => {
    transporte ??= crearTransporte(configuracion.proveedor === PROVEEDOR_GMAIL_API ? configuracion : opcionesTransporte(configuracion));
    if (typeof transporte?.sendMail !== 'function') throw new ErrorCorreo('transporte_invalido');
    return transporte;
  };
  async function enviar({ destino, asunto, texto } = {}) {
    if (typeof destino !== 'string' || typeof asunto !== 'string' || typeof texto !== 'string' || !esCorreoValido(destino) || /[\r\n]/.test(asunto)) throw new ErrorCorreo('mensaje_invalido');
    try {
      await conLimite(Promise.resolve().then(() => obtener().sendMail({ from: configuracion.remitente, to: destino, subject: asunto, text: texto })), tiempoMaximoMs);
    } catch (error) {
      if (error instanceof ErrorCorreo) throw error;
      throw new ErrorCorreo('envio_fallido');
    }
  }
  return Object.freeze({ configurado: true, enviar });
}
