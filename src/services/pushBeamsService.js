import { createHmac } from 'node:crypto';
import PushNotifications from '@pusher/push-notifications-server';

import { ErrorAdministracion } from './administracionService.js';
import { esIdentificadorValido } from '../utils/identificador.js';

export const VARIABLE_INSTANCIA_BEAMS = 'PUSHER_BEAMS_INSTANCE_ID';
export const VARIABLE_CLAVE_BEAMS = 'PUSHER_BEAMS_SECRET_KEY';
export const TITULO_PUSH = 'Licorería Junín Currinchero';
export const TIEMPO_MAXIMO_PUSH_MS = 5000;

const FORMATO_INSTANCIA = /^[A-Za-z0-9-]{1,100}$/;
const FORMATO_CODIGO = /^[A-Za-z0-9_-]{1,40}$/;
const MAXIMO_DESTINATARIOS = 100;
const ROLES = Object.freeze({ Usuario: 'u', Administrador: 'a' });
const TIPOS_ADMINISTRADOR = Object.freeze(['pedido_nuevo', 'pago_por_verificar', 'soporte_nueva', 'soporte_asignada']);
const TEXTOS = Object.freeze({
  pedido_nuevo: 'Pedido nuevo',
  pago_por_verificar: 'Pago por verificar',
  pedido_confirmado: 'Pedido confirmado',
  pedido_cancelado: 'Pedido cancelado',
  pedido_en_preparacion: 'Pedido en preparación',
  pedido_preparado: 'Pedido preparado',
  pedido_entregado: 'Pedido entregado',
  pago_confirmado: 'Pago confirmado',
  pago_rechazado: 'Pago rechazado',
  incidencia_entrega: 'Incidencia en la entrega',
  soporte_nueva: 'Solicitud de soporte nueva',
  soporte_respuesta: 'Respuesta de soporte',
  soporte_resuelta: 'Solicitud de soporte resuelta',
  soporte_asignada: 'Solicitud de soporte asignada'
});
const TEXTO_GENERICO = 'Tienes un aviso nuevo';
const TIEMPO_AGOTADO = Symbol('tiempo_agotado');

const noConfigurado = () => new ErrorAdministracion(503, 'push_no_configurado');
const DESFASE_IAT_SEGUNDOS = 60;
const VIGENCIA_TOKEN_SEGUNDOS = 86400;
const MAXIMO_LONGITUD_BEAMS_ID = 164;
const ENCABEZADO_TOKEN = Object.freeze({ alg: 'HS256', typ: 'JWT' });

const aBase64Url = (valor) => Buffer.from(JSON.stringify(valor)).toString('base64url');

export function firmarTokenBeams({ instanceId, secretKey, beamsId, ahoraSegundos } = {}) {
  if (typeof beamsId !== 'string' || beamsId === '' || beamsId.length > MAXIMO_LONGITUD_BEAMS_ID || !Number.isSafeInteger(ahoraSegundos)) throw new TypeError('Datos de token de Beams no válidos.');
  const iat = ahoraSegundos - DESFASE_IAT_SEGUNDOS;
  const carga = { iat, exp: iat + VIGENCIA_TOKEN_SEGUNDOS, iss: `https://${instanceId}.pushnotifications.pusher.com`, sub: beamsId };
  const firmante = `${aBase64Url(ENCABEZADO_TOKEN)}.${aBase64Url(carga)}`;
  return `${firmante}.${createHmac('sha256', secretKey).update(firmante).digest('base64url')}`;
}

export function calcularBeamsId({ claveSecreta, rol, idUsuario } = {}) {
  if (typeof claveSecreta !== 'string' || claveSecreta === '' || !Object.hasOwn(ROLES, rol) || !esIdentificadorValido(idUsuario)) throw new TypeError('Datos de identificador de Beams no válidos.');
  return `${ROLES[rol]}${createHmac('sha256', claveSecreta).update(`${rol}:${idUsuario}`).digest('hex').slice(0, 32)}`;
}

export function armarCargaPush({ tipo, codigo } = {}) {
  const base = Object.hasOwn(TEXTOS, tipo) ? TEXTOS[tipo] : TEXTO_GENERICO;
  const cuerpo = typeof codigo === 'string' && FORMATO_CODIGO.test(codigo) ? `${base} ${codigo}` : base;
  const notificacion = { title: TITULO_PUSH, body: cuerpo };
  return { web: { notification: notificacion }, fcm: { notification: { ...notificacion } } };
}

export function crearPushBeams({ instanceId, secretKey, crearCliente = (opciones) => new PushNotifications(opciones), tiempoMaximoMs = TIEMPO_MAXIMO_PUSH_MS, alFallar = () => {}, ahoraSegundos = () => Math.floor(Date.now() / 1000) } = {}) {
  if (typeof crearCliente !== 'function' || !Number.isSafeInteger(tiempoMaximoMs) || tiempoMaximoMs < 1 || typeof alFallar !== 'function' || typeof ahoraSegundos !== 'function') throw new TypeError('Dependencias de push incompletas.');
  const conteo = { publicados: 0, fallidos: 0, tiempo_agotado: 0 };
  const configurado = typeof instanceId === 'string' && FORMATO_INSTANCIA.test(instanceId) && typeof secretKey === 'string' && secretKey !== '';
  if (!configurado) {
    return Object.freeze({
      configurado: false,
      generarToken: () => { throw noConfigurado(); },
      notificar: async () => {},
      desvincularUsuario: async () => {},
      estadisticas: () => ({ ...conteo })
    });
  }
  const cliente = crearCliente({ instanceId, secretKey });
  if (typeof cliente?.generateToken !== 'function' || typeof cliente?.publishToUsers !== 'function') throw new TypeError('Dependencias de push incompletas.');

  function generarToken({ rol, idUsuario } = {}) {
    const beamsId = calcularBeamsId({ claveSecreta: secretKey, rol, idUsuario });
    return { token: firmarTokenBeams({ instanceId, secretKey, beamsId, ahoraSegundos: ahoraSegundos() }) };
  }

  function contar(clave) {
    conteo[clave] += 1;
    try {
      alFallar(clave);
    } catch {
      return;
    }
  }

  async function notificar({ tipo, codigo, destinatarios } = {}) {
    if (!Array.isArray(destinatarios)) return;
    const rol = TIPOS_ADMINISTRADOR.includes(tipo) ? 'Administrador' : 'Usuario';
    const ids = [...new Set(destinatarios.filter((id) => esIdentificadorValido(id)))].slice(0, MAXIMO_DESTINATARIOS);
    if (ids.length === 0) return;
    let temporizador;
    try {
      const usuarios = ids.map((idUsuario) => calcularBeamsId({ claveSecreta: secretKey, rol, idUsuario }));
      const expiracion = new Promise((_, rechazar) => { temporizador = setTimeout(() => rechazar(TIEMPO_AGOTADO), tiempoMaximoMs); });
      await Promise.race([Promise.resolve().then(() => cliente.publishToUsers(usuarios, armarCargaPush({ tipo, codigo }))), expiracion]);
      conteo.publicados += 1;
    } catch (error) {
      contar(error === TIEMPO_AGOTADO ? 'tiempo_agotado' : 'fallidos');
    } finally {
      clearTimeout(temporizador);
    }
  }

  async function desvincularUsuario({ rol, idUsuario } = {}) {
    let temporizador;
    try {
      const beamsId = calcularBeamsId({ claveSecreta: secretKey, rol, idUsuario });
      const expiracion = new Promise((_, rechazar) => { temporizador = setTimeout(() => rechazar(TIEMPO_AGOTADO), tiempoMaximoMs); });
      await Promise.race([Promise.resolve().then(() => cliente.deleteUser(beamsId)), expiracion]);
    } catch (error) {
      contar(error === TIEMPO_AGOTADO ? 'tiempo_agotado' : 'fallidos');
    } finally {
      clearTimeout(temporizador);
    }
  }

  return Object.freeze({ configurado: true, generarToken, notificar, desvincularUsuario, estadisticas: () => ({ ...conteo }) });
}

export function crearPushBeamsDesdeEntorno(entorno = process.env, opciones = {}) {
  return crearPushBeams({ instanceId: entorno?.[VARIABLE_INSTANCIA_BEAMS], secretKey: entorno?.[VARIABLE_CLAVE_BEAMS], alFallar: (codigo) => console.log(`Fallo de push: ${codigo}`), ...opciones });
}
