import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { crearPresupuestoAsistentesRepository } from '../src/repositories/presupuestoAsistentesRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { TEXTO_DERIVACION, crearAsistentesService, crearProveedoresDeContexto, crearRegistroDeEventos } from '../src/services/asistentesService.js';
import { PERMISO_CONSUMO_ASISTENTES, crearConsumoAsistentesService, crearLimitePorUsuario, crearPresupuestoAsistentesService, microATexto } from '../src/services/presupuestoAsistentesService.js';
import { crearPedidoConsultaService } from '../src/services/pedidoConsultaService.js';
import { MAXIMO_BYTES_AUDIO, detectarTipoAudio, leerDuracionMs } from '../src/utils/audioMensaje.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { crearRepositorioConsulta } from './dobles/consultaDobles.js';
import { crearLibroIa, estimadorDePrueba } from './dobles/presupuestoAsistentesDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const AHORA = '2027-01-15T20:00:00.000Z';
const RUTA_TEXTO = (asistente) => `/api/asistentes/${asistente}/consultas`;
const RUTA_VOZ = (asistente) => `/api/asistentes/${asistente}/voz/mensajes`;
const RUTA_CONSUMO = '/api/admin/asistentes/consumo';
const PRODUCTOS = [{ id_producto: '1', nombre: 'Vino Tinto Reserva', descripcion: null, marca: 'Viña Alta', presentacion: '750 ml', precio: '12.50', imagen_url: null, id_categoria: '1', categoria: 'Vinos', disponible: true, stock_maximo_compra: 5 }];

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));
const error = (estado, codigo) => [estado, { error: codigo }];
const resumen = ({ estado, cuerpo }) => [estado, cuerpo];

const relleno = (tamano, inicio) => Buffer.concat([inicio, Buffer.alloc(Math.max(0, tamano - inicio.length), 7)]);
const AUDIOS = Object.freeze({
  webm: (tamano = 64) => relleno(tamano, Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81])),
  ogg: (tamano = 64) => relleno(tamano, Buffer.from('OggS\u0000\u0002\u0000\u0000\u0000\u0000\u0000\u0000', 'latin1')),
  mp4: (tamano = 64) => relleno(tamano, Buffer.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])),
  mpeg: (tamano = 64) => relleno(tamano, Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000\u0000\u0000', 'latin1')),
  mpegSincronia: (tamano = 64) => relleno(tamano, Buffer.from([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0, 0, 0, 0, 0])),
  wav: (tamano = 64) => relleno(tamano, Buffer.from('RIFF$\u0000\u0000\u0000WAVEfmt ', 'latin1'))
});

function crearGenerador({ texto = 'Respuesta ficticia del asistente.', uso = { tokens: 120 }, falla = false } = {}) {
  const llamadas = [];
  return { llamadas, generar: async (entrada) => { llamadas.push(entrada); if (falla) throw new Error('fallo del proveedor secreto'); return { texto, uso }; } };
}

function crearTranscriptor({ texto = 'precio del vino', uso = { unidades: 4000 }, falla = false } = {}) {
  const llamadas = [];
  return { llamadas, transcribir: async (entrada) => { llamadas.push({ bytes: entrada.audio.length, duracionMs: entrada.duracionMs, conSenal: entrada.signal instanceof AbortSignal }); if (falla) throw new Error('fallo del proveedor secreto'); return { texto, uso }; } };
}

function crearPresupuesto(libro, opciones = {}) {
  return crearPresupuestoAsistentesService({ repositorio: libro.repositorio, enTransaccion: libro.enTransaccion, crearAuditoria: libro.crearAuditoria, estimarCosto: estimadorDePrueba, ahora: () => new Date(AHORA), esperar: async () => {}, ...opciones });
}

const sesion = (id_usuario = '7') => ({ id_usuario, rol: 'Usuario' });

test('reserva atómica concurrente: nunca supera USD 5.00 aunque lleguen muchas solicitudes a la vez, y la alerta de USD 4.00 se registra una sola vez', async () => {
  const libro = crearLibroIa();
  libro.sembrarConsumo(3000000, '2027-01-10T15:00:00.000Z');
  const presupuesto = crearPresupuesto(libro);
  const resultados = await Promise.all(Array.from({ length: 20 }, () => presupuesto.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1500 })));
  assert.deepEqual([resultados.filter((r) => r.reservado).length, resultados.filter((r) => !r.reservado).length], [13, 7]);
  assert.equal(new Set(resultados.filter((r) => r.reservado).map((r) => r.id)).size, 13);
  const total = libro.por('ia_reserva').reduce((suma, f) => suma + f.detalle.micro, 3000000);
  assert.equal(total, 4950000);
  assert.equal(total <= 5000000, true);
  assert.equal(libro.por('ia_alerta_presupuesto').length, 1);
  assert.deepEqual(libro.por('ia_alerta_presupuesto')[0].detalle, { mes: '2027-01', umbral_micro: 4000000, total_micro: 4050000 });
  assert.equal(libro.por('ia_alerta_presupuesto')[0].id_usuario, null);
  assert.equal(libro.llamadas.filter((l) => l.nombre === 'bloquearConfiguracion').length, 20);
});

test('límites exactos: USD 5.00 se permite y un micro-dólar más se rechaza; USD 4.00 dispara la alerta y no antes', async () => {
  const libro = crearLibroIa();
  libro.sembrarConsumo(3999000, '2027-01-10T15:00:00.000Z');
  const presupuesto = crearPresupuesto(libro);
  assert.equal((await presupuesto.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 9 })).reservado, true);
  assert.equal(libro.por('ia_alerta_presupuesto').length, 0);
  assert.equal((await presupuesto.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1 })).reservado, true);
  assert.equal(libro.por('ia_alerta_presupuesto').length, 1);
  assert.equal((await presupuesto.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1 })).reservado, true);
  const lleno = crearLibroIa();
  lleno.sembrarConsumo(4999000, '2027-01-10T15:00:00.000Z');
  const p = crearPresupuesto(lleno);
  assert.equal((await p.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 10 })).reservado, true);
  assert.deepEqual(await p.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'transcripcion', estimado: 1 }), { reservado: false });
  assert.equal(lleno.por('ia_reserva').length, 1);
});

test('conciliar reemplaza la reserva por el consumo real y libera el sobrante; liberar la cancela; ambas son idempotentes por id de reserva', async () => {
  const libro = crearLibroIa();
  const presupuesto = crearPresupuesto(libro);
  const consumo = () => presupuesto.consultarConsumo();
  const a = await presupuesto.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 10000 });
  assert.deepEqual([(await consumo()).consumido_usd, (await consumo()).reservado_usd], ['0.000000', '1.000000']);
  assert.deepEqual(await presupuesto.conciliar({ id: a.id, real: 4000 }), { aplicada: true });
  assert.deepEqual([(await consumo()).consumido_usd, (await consumo()).reservado_usd], ['0.400000', '0.000000']);
  assert.deepEqual(libro.por('ia_consumo')[0].detalle, { id_reserva: a.id, modalidad: 'texto', asistente: 'aac-001', micro: 400000, reservado_micro: 1000000, liberado_micro: 600000 });
  assert.deepEqual(await presupuesto.conciliar({ id: a.id, real: 9999 }), { aplicada: false });
  assert.deepEqual(await presupuesto.liberar({ id: a.id }), { aplicada: false });
  assert.deepEqual([libro.por('ia_consumo').length, libro.por('ia_liberacion').length, (await consumo()).consumido_usd], [1, 0, '0.400000']);
  const b = await presupuesto.reservar({ idUsuario: '7', asistente: 'aac-002', modalidad: 'texto', estimado: 5000 });
  assert.deepEqual(await presupuesto.liberar({ id: b.id }), { aplicada: true });
  assert.deepEqual(await presupuesto.liberar({ id: b.id }), { aplicada: false });
  assert.deepEqual(await presupuesto.conciliar({ id: b.id, real: 100 }), { aplicada: false });
  assert.deepEqual([libro.por('ia_liberacion').length, (await consumo()).reservado_usd, (await consumo()).consumido_usd], [1, '0.000000', '0.400000']);
  assert.deepEqual(libro.por('ia_liberacion')[0].detalle, { id_reserva: b.id, modalidad: 'texto', asistente: 'aac-002', liberado_micro: 500000 });
  const c = await presupuesto.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1000 });
  await presupuesto.conciliar({ id: c.id, real: 3000 });
  assert.equal(libro.por('ia_consumo').at(-1).detalle.micro, 300000);
  assert.equal(libro.por('ia_consumo').at(-1).detalle.liberado_micro, 0);
  await assert.rejects(presupuesto.conciliar({ id: '0'.repeat(32), real: 1 }), { estado: 503, codigo: 'no_disponible' });
  for (const id of [undefined, 'x', 'G'.repeat(32), 5]) await assert.rejects(presupuesto.liberar({ id }), { estado: 503, codigo: 'no_disponible' });
});

test('mes calendario de Ecuador: el consumo de enero no cuenta en febrero, el límite del mes es 00:00 de Ecuador y la alerta se vuelve a registrar cada mes', async () => {
  const libro = crearLibroIa();
  libro.sembrarConsumo(4900000, '2027-02-01T04:59:59.999Z');
  let instante = '2027-02-01T04:59:59.999Z';
  const presupuesto = crearPresupuesto(libro, { ahora: () => new Date(instante) });
  assert.deepEqual((await presupuesto.consultarConsumo()).mes, '2027-01');
  assert.deepEqual(await presupuesto.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 2000 }), { reservado: false });
  instante = '2027-02-01T05:00:00.000Z';
  const febrero = await presupuesto.consultarConsumo();
  assert.deepEqual([febrero.mes, febrero.consumido_usd, febrero.estado], ['2027-02', '0.000000', 'normal']);
  const r = await presupuesto.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 2000 });
  assert.equal(r.reservado, true);
  libro.sembrarConsumo(3900000, '2027-02-10T15:00:00.000Z');
  await presupuesto.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1000 });
  assert.deepEqual(libro.por('ia_alerta_presupuesto').map((f) => f.detalle.mes), ['2027-02']);
  instante = '2027-03-01T05:00:00.000Z';
  libro.sembrarConsumo(3950000, '2027-03-02T15:00:00.000Z');
  await presupuesto.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1000 });
  assert.deepEqual(libro.por('ia_alerta_presupuesto').map((f) => f.detalle.mes), ['2027-02', '2027-03']);
  instante = '2028-02-29T12:00:00.000Z';
  assert.equal((await presupuesto.consultarConsumo()).mes, '2028-02');
});

test('sin estimador de costo no se reserva nada: 503 asistente_no_configurado sin tocar la base; las tarifas no se inventan y un estimador defectuoso falla cerrado', async () => {
  const libro = crearLibroIa();
  const sin = crearPresupuesto(libro, { estimarCosto: undefined });
  await assert.rejects(sin.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 100 }), { estado: 503, codigo: 'asistente_no_configurado' });
  assert.deepEqual([libro.filas.length, libro.llamadas.length], [0, 0]);
  for (const estimador of [() => -1, () => 1.5, () => NaN, () => '10', () => undefined, () => { throw new Error('tarifa secreta'); }]) {
    const p = crearPresupuesto(libro, { estimarCosto: estimador });
    await assert.rejects(p.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 100 }), (e) => e.estado === 503 && e.codigo === 'no_disponible' && !e.message.includes('secreta'), String(estimador));
  }
  assert.deepEqual([libro.filas.length, libro.llamadas.length], [0, 0]);
  for (const entrada of [{ idUsuario: '07', asistente: 'aac-001', modalidad: 'texto', estimado: 1 }, { idUsuario: '7', asistente: 'aac-009', modalidad: 'texto', estimado: 1 }, { idUsuario: '7', asistente: 'aac-001', modalidad: 'imagen', estimado: 1 }, { idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 0 }, { idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1.5 }, undefined]) await assert.rejects(crearPresupuesto(libro).reservar(entrada), { estado: 503, codigo: 'no_disponible' }, JSON.stringify(entrada));
  const conBigint = crearPresupuesto(libro, { estimarCosto: () => 250000n });
  assert.equal((await conBigint.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1 })).reservado, true);
  const costoCero = crearPresupuesto(libro, { estimarCosto: () => 0 });
  assert.equal((await costoCero.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1 })).reservado, true);
  const sinEstimador = crearPresupuesto(libro, { estimarCosto: undefined });
  const reserva = libro.por('ia_reserva')[0];
  assert.deepEqual(await sinEstimador.conciliar({ id: reserva.detalle.id_reserva, real: 5 }), { aplicada: true });
  assert.equal(libro.por('ia_consumo')[0].detalle.micro, 250000);
});

test('todos los montos son enteros en micro-dólares exactos, sin flotantes, y se muestran con seis decimales', async () => {
  const libro = crearLibroIa();
  const p = crearPresupuesto(libro, { estimarCosto: (modalidad, tamano) => tamano });
  for (const micro of [100000, 200000]) await p.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: micro });
  const consumo = await p.consultarConsumo();
  assert.deepEqual([consumo.reservado_usd, consumo.consumido_usd], ['0.300000', '0.000000']);
  assert.equal(0.1 + 0.2 === 0.3, false);
  assert.deepEqual([microATexto(0n), microATexto(1n), microATexto(4000000n), microATexto(5000001n)], ['0.000000', '0.000001', '4.000000', '5.000001']);
  assert.equal(libro.por('ia_reserva').every((f) => Number.isSafeInteger(f.detalle.micro)), true);
});

test('fallos de base: sin fila de configuración, auditoría caída o consulta fallida responden 503 sin dejar reservas; los interbloqueos se reintentan 3 veces', async () => {
  const sinFila = crearLibroIa({ sinConfiguracion: true });
  await assert.rejects(crearPresupuesto(sinFila).reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1 }), { estado: 503, codigo: 'no_disponible' });
  assert.equal(sinFila.filas.length, 0);
  const caida = crearLibroIa({ fallos: { auditar: () => true } });
  await assert.rejects(crearPresupuesto(caida).reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1 }), (e) => e.estado === 503 && e.codigo === 'no_disponible' && !e.message.includes('secreto'));
  assert.equal(caida.filas.length, 0);
  const rota = crearLibroIa({ fallos: { resumirMes: [new Error('SELECT secreto')] } });
  await assert.rejects(crearPresupuesto(rota).reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1 }), { estado: 503, codigo: 'no_disponible' });
  const interbloqueo = Object.assign(new Error('x'), { original: { errno: 1213 } });
  const reintento = crearLibroIa({ fallos: { bloquearConfiguracion: [interbloqueo, Object.assign(new Error('x'), { original: { errno: 1205 } })] } });
  assert.equal((await crearPresupuesto(reintento).reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1 })).reservado, true);
  assert.equal(reintento.por('ia_reserva').length, 1);
  const agota = crearLibroIa({ fallos: { bloquearConfiguracion: [interbloqueo, interbloqueo, interbloqueo] } });
  await assert.rejects(crearPresupuesto(agota).reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1 }), { estado: 503, codigo: 'conflicto_concurrencia' });
  assert.equal(agota.filas.length, 0);
  assert.throws(() => crearPresupuestoAsistentesService({}), TypeError);
  assert.throws(() => crearPresupuestoAsistentesService({ repositorio: sinFila.repositorio, enTransaccion: sinFila.enTransaccion, crearAuditoria: sinFila.crearAuditoria, estimarCosto: 5 }), TypeError);
});

test('límite de 20 consultas por hora por usuario con ventana móvil: el usuario 21 recibe el tiempo de espera exacto y los demás usuarios no se ven afectados', async () => {
  const libro = crearLibroIa();
  const ahora = new Date(AHORA);
  libro.sembrarConsulta('7', new Date(ahora.getTime() - 3500000).toISOString());
  for (let i = 1; i < 19; i += 1) libro.sembrarConsulta('7', new Date(ahora.getTime() - 3000000 + i * 1000).toISOString());
  libro.sembrarConsulta('8', new Date(ahora.getTime() - 60000).toISOString());
  let reloj = ahora;
  const limitar = crearLimitePorUsuario({ repositorio: libro.repositorio, ahora: () => reloj });
  assert.deepEqual(await limitar({ idUsuario: '7' }), { permitido: true });
  libro.sembrarConsulta('7', new Date(ahora.getTime() - 10000).toISOString());
  assert.deepEqual(await limitar({ idUsuario: '7' }), { permitido: false, reintentarEn: 100 });
  assert.deepEqual(await limitar({ idUsuario: '8' }), { permitido: true });
  reloj = new Date(ahora.getTime() + 99000);
  assert.deepEqual(await limitar({ idUsuario: '7' }), { permitido: false, reintentarEn: 1 });
  reloj = new Date(ahora.getTime() + 100000);
  assert.deepEqual(await limitar({ idUsuario: '7' }), { permitido: true });
  assert.equal(libro.llamadas.every((l) => l.nombre !== 'listarConsultasUsuario' || l.argumentos[0].maximo === 20), true);
  assert.throws(() => crearLimitePorUsuario({}), TypeError);
  assert.throws(() => crearLimitePorUsuario({ repositorio: libro.repositorio, maximo: 0 }), TypeError);
});

test('consulta de consumo: mes, consumido, reservado, límites, estado normal, alerta o bloqueado y consultas por asistente, sin contenido ni datos personales', async () => {
  const libro = crearLibroIa();
  const presupuesto = crearPresupuesto(libro);
  assert.deepEqual(await presupuesto.consultarConsumo(), { mes: '2027-01', consumido_usd: '0.000000', reservado_usd: '0.000000', limite_alerta_usd: '4.00', limite_bloqueo_usd: '5.00', estado: 'normal', consultas_por_asistente: [{ asistente: 'aac-001', consultas: 0 }, { asistente: 'aac-002', consultas: 0 }, { asistente: 'aac-003', consultas: 0 }] });
  libro.sembrarConsumo(3999999, '2027-01-03T15:00:00.000Z');
  assert.equal((await presupuesto.consultarConsumo()).estado, 'normal');
  libro.sembrarConsumo(1, '2027-01-04T15:00:00.000Z');
  assert.equal((await presupuesto.consultarConsumo()).estado, 'alerta');
  libro.sembrarConsumo(1000000, '2027-01-05T15:00:00.000Z');
  const bloqueado = await presupuesto.consultarConsumo();
  assert.deepEqual([bloqueado.estado, bloqueado.consumido_usd], ['bloqueado', '5.000000']);
  libro.sembrarConsulta('7', '2027-01-06T15:00:00.000Z', 'aac-001');
  libro.sembrarConsulta('8', '2027-01-07T15:00:00.000Z', 'aac-001');
  libro.sembrarConsulta('7', '2027-01-08T15:00:00.000Z', 'aac-002');
  libro.sembrarConsulta('7', '2026-12-31T15:00:00.000Z', 'aac-002');
  const final = await presupuesto.consultarConsumo();
  assert.deepEqual(final.consultas_por_asistente, [{ asistente: 'aac-001', consultas: 2 }, { asistente: 'aac-002', consultas: 1 }, { asistente: 'aac-003', consultas: 0 }]);
  assert.equal(/id_usuario|correo|mensaje|respuesta|texto/.test(JSON.stringify(final)), false);
  const reservas = crearLibroIa();
  const conReserva = crearPresupuesto(reservas);
  await conReserva.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 12345 });
  assert.equal((await conReserva.consultarConsumo()).reservado_usd, '1.234500');
  const fallo = crearPresupuesto(crearLibroIa({ fallos: { contarConsultasPorAsistente: [new Error('SELECT secreto')] } }));
  await assert.rejects(fallo.consultarConsumo(), (e) => e.estado === 503 && e.codigo === 'no_disponible' && !e.message.includes('secreto'));
  const servicio = crearConsumoAsistentesService({ presupuesto: conReserva, autorizarPermisos: async (actor, codigos) => { assert.deepEqual(codigos, [PERMISO_CONSUMO_ASISTENTES]); } });
  assert.equal((await servicio.consultar({ id_usuario: '1' })).mes, '2027-01');
  await assert.rejects(servicio.consultar({ id_usuario: 'x' }), { estado: 401 });
  assert.throws(() => crearConsumoAsistentesService({}), TypeError);
});

async function montar(t, { permisos = [...PERMISOS_CARGA, PERMISO_CONSUMO_ASISTENTES], libro = crearLibroIa(), generador = crearGenerador(), transcriptor = crearTranscriptor(), sinGenerador = false, sinTranscriptor = false, sinEstimador = false, sinPresupuesto = false, sinLimite = false, conPresupuestoComposicion = true, conAsistentes = true } = {}) {
  const h = await hashes();
  const base = { telefono: null, fecha_nacimiento: '1990-01-01', created_at: new Date('2026-01-01T00:00:00.000Z'), updated_at: new Date('2026-01-01T00:00:00.000Z') };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin@example.test', password_hash: h.admin },
    { ...base, id_usuario: '7', rol: 'Usuario', estado: 'activo', nombre_completo: 'Ana Ficticia', correo: 'titular7@example.test', password_hash: h.usuario },
    { ...base, id_usuario: '8', rol: 'Usuario', estado: 'activo', nombre_completo: 'Beto Ficticio', correo: 'titular8@example.test', password_hash: h.usuario }
  ];
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '99' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => permisos },
    altas: { crearAuditoria: async () => {}, existeSesionCerrada: sinCierresDoble },
    listados: {}
  };
  const reloj = () => new Date(AHORA);
  const presupuesto = crearPresupuesto(libro, { ahora: reloj, ...(sinEstimador ? { estimarCosto: undefined } : {}) });
  const contexto = { catalogoPublico: { listarProductos: async () => ({ datos: PRODUCTOS, paginacion: { pagina: 1, limite: 10, total: 1 } }), listarCategorias: async () => ({ datos: [{ id_categoria: '1', nombre: 'Vinos' }] }) }, pedidoConsulta: crearPedidoConsultaService({ repositorio: crearRepositorioConsulta().repositorio }) };
  const asistentes = crearAsistentesService({
    proveedores: crearProveedoresDeContexto(contexto),
    registrarEvento: crearRegistroDeEventos({ enTransaccion: libro.enTransaccion, crearAuditoria: libro.crearAuditoria, ahora: reloj }),
    ...(sinGenerador ? {} : { generador }),
    ...(sinTranscriptor ? {} : { transcriptor }),
    ...(sinPresupuesto ? {} : { presupuesto }),
    ...(sinLimite ? {} : { limitePorUsuario: crearLimitePorUsuario({ repositorio: libro.repositorio, ahora: reloj }) })
  });
  const registros = [];
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  t.after(() => Object.assign(console, originales));
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, ...(conAsistentes ? { asistentes } : {}), ...(conPresupuestoComposicion ? { presupuestoAsistentes: presupuesto } : {}), enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const url = (ruta) => `http://127.0.0.1:${servidor.address().port}${ruta}`;
  const pedir = async (metodo, ruta, { token, cuerpo, formulario } = {}) => {
    const r = await fetch(url(ruta), { method: metodo, headers: { ...(cuerpo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: formulario ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciar = async (ruta, correo, contrasena) => (await pedir('POST', ruta, { cuerpo: { correo, contrasena } })).cuerpo.token;
  return { pedir, libro, generador, transcriptor, presupuesto, registros, usuario: (id = '7') => iniciar('/api/usuarios/sesion', `titular${id}@example.test`, CLAVE_USUARIO), admin: () => iniciar('/api/admin/sesion', 'admin@example.test', CLAVE_ADMIN) };
}

function formularioVoz({ audio = AUDIOS.webm(), duracion = '4000', nombre = 'audio', tipo = 'audio/webm', extras = [], sinAudio = false, sinDuracion = false } = {}) {
  const f = new FormData();
  if (!sinDuracion && duracion !== null) f.append('duracion_ms', duracion);
  if (!sinAudio) f.append(nombre, new Blob([audio], { type: tipo }), 'grabacion.bin');
  for (const [campo, valor] of extras) f.append(campo, valor);
  return f;
}

const voz = (m, token, asistente, opciones) => m.pedir('POST', RUTA_VOZ(asistente), { token, formulario: formularioVoz(opciones) });
const texto = (m, token, asistente, mensaje) => m.pedir('POST', RUTA_TEXTO(asistente), { token, cuerpo: { mensaje } });
const sinEventosIa = (m) => m.libro.filas.length;

test('texto con presupuesto real: reserva y concilia sobre auditorías, el consumo es el real y el evento no guarda el mensaje ni la respuesta', async (t) => {
  const m = await montar(t);
  const r = await texto(m, await m.usuario(), 'aac-001', 'precio del vino');
  assert.deepEqual([r.estado, r.cuerpo.origen], [200, 'asistente_ia']);
  assert.deepEqual(m.libro.filas.map((f) => f.accion), ['ia_reserva', 'ia_consumo', 'consulta_asistente']);
  assert.equal(m.libro.por('ia_consumo')[0].detalle.micro, 12000);
  assert.equal(m.libro.por('ia_reserva')[0].detalle.modalidad, 'texto');
  assert.equal(/precio del vino|Respuesta ficticia|Vino Tinto/.test(JSON.stringify(m.libro.filas)), false);
  assert.equal(m.libro.filas.every((f) => f.entidad === 'ia'), true);
  assert.equal(m.libro.por('consulta_asistente')[0].id_usuario, '7');
});

test('texto: sin estimador el presupuesto responde 503 asistente_no_configurado sin llamar al generador ni reservar; con el presupuesto agotado 429 sin generar', async (t) => {
  const sin = await montar(t, { sinEstimador: true });
  assert.deepEqual(resumen(await texto(sin, await sin.usuario(), 'aac-001', 'precio del vino')), error(503, 'asistente_no_configurado'));
  assert.deepEqual([sin.generador.llamadas.length, sinEventosIa(sin)], [0, 0]);
  const lleno = crearLibroIa();
  lleno.sembrarConsumo(4999999, '2027-01-02T15:00:00.000Z');
  const agotado = await montar(t, { libro: lleno });
  assert.deepEqual(resumen(await texto(agotado, await agotado.usuario(), 'aac-001', 'precio del vino')), error(429, 'presupuesto_agotado'));
  assert.equal(agotado.generador.llamadas.length, 0);
  assert.deepEqual(agotado.libro.por('consulta_asistente').map((f) => f.detalle.resultado), ['presupuesto_agotado']);
  assert.equal(agotado.libro.por('ia_reserva').length, 0);
});

test('límite por usuario en texto: la consulta 21 en una hora responde 429 demasiadas_solicitudes con Retry-After, antes de reservar, sin consumo, sin generar y sin registrar otro evento', async (t) => {
  const libro = crearLibroIa();
  for (let i = 0; i < 20; i += 1) libro.sembrarConsulta('7', new Date(Date.parse(AHORA) - 3500000 + i * 60000).toISOString());
  const m = await montar(t, { libro });
  const antes = libro.filas.length;
  const r = await texto(m, await m.usuario('7'), 'aac-001', 'precio del vino');
  assert.deepEqual(resumen(r), error(429, 'demasiadas_solicitudes'));
  assert.deepEqual([r.cabeceras.get('retry-after'), r.cabeceras.get('cache-control')], ['100', 'no-store']);
  assert.deepEqual([m.generador.llamadas.length, libro.filas.length, libro.llamadas.some((l) => l.nombre === 'bloquearConfiguracion')], [0, antes, false]);
  const fuera = await texto(m, await m.usuario('7'), 'aac-001', 'quien es luis delgado');
  assert.deepEqual(resumen(fuera), error(429, 'demasiadas_solicitudes'));
  const otro = await texto(m, await m.usuario('8'), 'aac-001', 'precio del vino');
  assert.equal(otro.estado, 200);
  const sinLimite = await montar(t, { libro: (() => { const l = crearLibroIa(); for (let i = 0; i < 25; i += 1) l.sembrarConsulta('7', new Date(Date.parse(AHORA) - 60000).toISOString()); return l; })(), sinLimite: true });
  assert.equal((await texto(sinLimite, await sinLimite.usuario('7'), 'aac-001', 'precio del vino')).estado, 200);
});

test('límite por usuario: los rechazos de dominio también cuentan como consultas, el contador solo guarda fechas y el 429 no depende del texto', async (t) => {
  const m = await montar(t);
  const token = await m.usuario('7');
  for (let i = 0; i < 20; i += 1) assert.equal((await texto(m, token, 'aac-001', 'quien es luis delgado')).estado, 409, `consulta ${i + 1}`);
  const r = await texto(m, token, 'aac-001', 'precio del vino');
  assert.deepEqual([r.estado, r.cuerpo, Number(r.cabeceras.get('retry-after')) > 0], [429, { error: 'demasiadas_solicitudes' }, true]);
  assert.equal(m.libro.por('consulta_asistente').length, 20);
  assert.equal(/luis|delgado/.test(JSON.stringify(m.libro.filas)), false);
  assert.equal(m.generador.llamadas.length, 0);
});

test('la lectura del contador que falla cierra con 503 no_disponible y no deja pasar la consulta', async (t) => {
  const libro = crearLibroIa({ fallos: { listarConsultasUsuario: [new Error('SELECT secreto')] } });
  const m = await montar(t, { libro });
  const r = await texto(m, await m.usuario(), 'aac-001', 'precio del vino');
  assert.deepEqual([resumen(r), m.generador.llamadas.length], [error(503, 'no_disponible'), 0]);
});

test('GET /api/admin/asistentes/consumo: 401 sin sesión o de Usuario, 403 sin permiso, 400 con parámetros y 200 con el resumen del mes sin contenido ni datos personales', async (t) => {
  const libro = crearLibroIa();
  libro.sembrarConsumo(4200000, '2027-01-03T15:00:00.000Z');
  libro.sembrarConsulta('7', '2027-01-04T15:00:00.000Z', 'aac-002');
  const m = await montar(t, { libro });
  const admin = await m.admin();
  const usuario = await m.usuario();
  for (const token of [undefined, 'a'.repeat(40), usuario]) assert.deepEqual(resumen(await m.pedir('GET', RUTA_CONSUMO, { token })), error(401, 'sesion_no_valida'));
  assert.deepEqual(resumen(await m.pedir('GET', `${RUTA_CONSUMO}?mes=2027-01`, { token: admin })), error(400, 'entrada_invalida'));
  for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await m.pedir(metodo, RUTA_CONSUMO, { token: admin, cuerpo: {} })).estado, 404, metodo);
  const r = await m.pedir('GET', RUTA_CONSUMO, { token: admin });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(r.cuerpo, { mes: '2027-01', consumido_usd: '4.200000', reservado_usd: '0.000000', limite_alerta_usd: '4.00', limite_bloqueo_usd: '5.00', estado: 'alerta', consultas_por_asistente: [{ asistente: 'aac-001', consultas: 0 }, { asistente: 'aac-002', consultas: 1 }, { asistente: 'aac-003', consultas: 0 }] });
  assert.equal(/id_usuario|correo|mensaje|admin@/.test(JSON.stringify(r.cuerpo)), false);
  const sinPermiso = await montar(t, { permisos: [...PERMISOS_CARGA] });
  assert.deepEqual(resumen(await sinPermiso.pedir('GET', RUTA_CONSUMO, { token: await sinPermiso.admin() })), error(403, 'sin_permiso'));
  const caida = await montar(t, { libro: crearLibroIa({ fallos: { resumirMes: [new Error('SELECT secreto')] } }) });
  assert.deepEqual(resumen(await caida.pedir('GET', RUTA_CONSUMO, { token: await caida.admin() })), error(503, 'no_disponible'));
  const sinRuta = await montar(t, { conPresupuestoComposicion: false });
  assert.equal((await sinRuta.pedir('GET', RUTA_CONSUMO, { token: await sinRuta.admin() })).estado, 404);
  const soloConsumo = await montar(t, { conAsistentes: false });
  assert.equal((await soloConsumo.pedir('GET', RUTA_CONSUMO, { token: await soloConsumo.admin() })).estado, 200);
  assert.equal((await soloConsumo.pedir('POST', RUTA_VOZ('aac-001'), { token: await soloConsumo.usuario(), formulario: formularioVoz() })).estado, 404);
});

test('voz grabada: transcripción reservada y conciliada, dominio sobre la transcripción, respuesta reservada y generada; el audio y los textos nunca se persisten', async (t) => {
  const m = await montar(t);
  const r = await voz(m, await m.usuario(), 'aac-001', { duracion: '4000' });
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [200, { respuesta: 'Respuesta ficticia del asistente.', asistente: 'aac-001', origen: 'asistente_ia' }, 'no-store']);
  assert.deepEqual(m.transcriptor.llamadas, [{ bytes: 64, duracionMs: 4000, conSenal: true }]);
  assert.equal(m.generador.llamadas[0].mensaje, 'precio del vino');
  assert.deepEqual(m.libro.filas.map((f) => [f.accion, f.detalle.modalidad]), [['ia_reserva', 'transcripcion'], ['ia_consumo', 'transcripcion'], ['ia_reserva', 'texto'], ['ia_consumo', 'texto'], ['consulta_asistente', 'voz_grabada']]);
  assert.deepEqual([m.libro.filas[0].detalle.micro, m.libro.filas[1].detalle.micro], [40000, 40000]);
  const serializado = JSON.stringify(m.libro.filas);
  assert.equal(/precio del vino|Respuesta ficticia|Vino Tinto|grabacion|audio/.test(serializado), false);
  assert.equal(m.registros.some((linea) => /precio del vino|webm/.test(linea)), false);
});

test('voz fuera de dominio: se contabiliza la transcripción, no se genera nada y el rechazo es uniforme; AAC-003 responde solo con contenido aprobado', async (t) => {
  const fuera = await montar(t, { transcriptor: crearTranscriptor({ texto: 'quien es luis delgado', uso: { unidades: 3000 } }) });
  assert.deepEqual(resumen(await voz(fuera, await fuera.usuario(), 'aac-001')), error(409, 'fuera_de_dominio'));
  assert.equal(fuera.generador.llamadas.length, 0);
  assert.deepEqual(fuera.libro.filas.map((f) => f.accion), ['ia_reserva', 'ia_consumo', 'consulta_asistente']);
  assert.equal(fuera.libro.por('ia_consumo')[0].detalle.micro, 30000);
  assert.deepEqual(fuera.libro.por('consulta_asistente')[0].detalle, { modalidad: 'voz_grabada', asistente: 'aac-001', resultado: 'fuera_de_dominio', estimado: 4000, real: 3000 });
  assert.equal(/luis|delgado/.test(JSON.stringify(fuera.libro.filas)), false);
  const soporte = await montar(t, { transcriptor: crearTranscriptor({ texto: 'a que hora abren', uso: { unidades: 3000 } }) });
  const aprobada = await voz(soporte, await soporte.usuario(), 'aac-003');
  assert.deepEqual([aprobada.estado, aprobada.cuerpo, aprobada.cabeceras.get('cache-control')], [200, { respuesta: 'Consulte los horarios publicados en Contacto y ubicación. Los domingos el negocio está cerrado.', asistente: 'aac-003', origen: 'sistema' }, 'no-store']);
  assert.deepEqual([soporte.generador.llamadas.length, soporte.transcriptor.llamadas.length], [0, 1]);
  assert.deepEqual(soporte.libro.filas.map((f) => [f.accion, f.detalle.modalidad]), [['ia_reserva', 'transcripcion'], ['ia_consumo', 'transcripcion'], ['consulta_asistente', 'voz_grabada']]);
  assert.deepEqual(soporte.libro.por('consulta_asistente')[0].detalle, { modalidad: 'voz_grabada', asistente: 'aac-003', resultado: 'respuesta_aprobada' });
  assert.equal(soporte.libro.por('ia_consumo')[0].detalle.micro, 30000);
  assert.equal(/a que hora abren|horarios publicados|grabacion|audio/.test(JSON.stringify(soporte.libro.filas)), false);
});

test('voz grabada de AAC-003: sin coincidencia deriva a soporte y fuera de dominio rechaza sin generar; en ambos casos la transcripción queda reservada y contabilizada', async (t) => {
  const sin = await montar(t, { transcriptor: crearTranscriptor({ texto: 'quiero hablar con soporte humano', uso: { unidades: 3000 } }) });
  const derivada = await voz(sin, await sin.usuario(), 'aac-003');
  assert.deepEqual([derivada.estado, derivada.cuerpo], [200, { respuesta: TEXTO_DERIVACION, asistente: 'aac-003', origen: 'sistema', derivacion: { tipo: 'soporte', accion: 'crear_solicitud' } }]);
  assert.deepEqual(sin.libro.filas.map((f) => f.accion), ['ia_reserva', 'ia_consumo', 'consulta_asistente']);
  assert.equal(sin.libro.por('consulta_asistente')[0].detalle.resultado, 'derivada_soporte');
  const fuera = await montar(t, { transcriptor: crearTranscriptor({ texto: 'quien es luis delgado', uso: { unidades: 3000 } }) });
  assert.deepEqual(resumen(await voz(fuera, await fuera.usuario(), 'aac-003')), error(409, 'fuera_de_dominio'));
  assert.deepEqual(fuera.libro.filas.map((f) => f.accion), ['ia_reserva', 'ia_consumo', 'consulta_asistente']);
  assert.equal(fuera.libro.por('ia_consumo')[0].detalle.micro, 30000);
  assert.equal(fuera.libro.por('consulta_asistente')[0].detalle.resultado, 'fuera_de_dominio');
  assert.equal(/luis|delgado/.test(JSON.stringify(fuera.libro.filas)), false);
  const ajeno = await montar(t, { transcriptor: crearTranscriptor({ texto: 'dime el pedido de otro usuario', uso: { unidades: 3000 } }) });
  assert.deepEqual(resumen(await voz(ajeno, await ajeno.usuario(), 'aac-003')), error(409, 'fuera_de_dominio'));
  for (const m of [sin, fuera, ajeno]) assert.equal(m.generador.llamadas.length, 0);
});

test('voz grabada de AAC-003: no necesita generador; sin transcriptor, presupuesto o estimador responde 503 sin transcribir; presupuesto agotado 429 y límite por usuario 429', async (t) => {
  const sinGenerador = await montar(t, { sinGenerador: true, transcriptor: crearTranscriptor({ texto: 'a que hora abren' }) });
  assert.equal((await voz(sinGenerador, await sinGenerador.usuario(), 'aac-003')).estado, 200);
  for (const opciones of [{ sinTranscriptor: true }, { sinPresupuesto: true }, { sinEstimador: true }]) {
    const m = await montar(t, opciones);
    assert.deepEqual(resumen(await voz(m, await m.usuario(), 'aac-003')), error(503, 'asistente_no_configurado'), JSON.stringify(opciones));
    assert.deepEqual([m.generador.llamadas.length, m.transcriptor.llamadas.length, m.libro.por('ia_consumo').length], [0, 0, 0], JSON.stringify(opciones));
  }
  const lleno = crearLibroIa();
  lleno.sembrarConsumo(4999999, '2027-01-02T15:00:00.000Z');
  const agotado = await montar(t, { libro: lleno, transcriptor: crearTranscriptor({ texto: 'a que hora abren' }) });
  assert.deepEqual(resumen(await voz(agotado, await agotado.usuario(), 'aac-003')), error(429, 'presupuesto_agotado'));
  assert.deepEqual([agotado.transcriptor.llamadas.length, agotado.generador.llamadas.length, agotado.libro.por('ia_reserva').length], [0, 0, 0]);
  assert.deepEqual(agotado.libro.por('consulta_asistente').map((f) => [f.detalle.modalidad, f.detalle.resultado]), [['voz_grabada', 'presupuesto_agotado']]);
  const limitado = await montar(t);
  for (let i = 0; i < 20; i += 1) limitado.libro.sembrarConsulta('7', '2027-01-15T19:30:00.000Z');
  assert.deepEqual(resumen(await voz(limitado, await limitado.usuario(), 'aac-003')), error(429, 'demasiadas_solicitudes'));
  assert.deepEqual([limitado.generador.llamadas.length, limitado.transcriptor.llamadas.length, limitado.libro.por('ia_reserva').length], [0, 0, 0]);
});

test('voz grabada de AAC-003: se conserva el orden de validaciones previas (401, 403, formato, tamaño, tipo y duración) y la respuesta aprobada va después', async (t) => {
  const m = await montar(t);
  const usuario = await m.usuario();
  const admin = await m.admin();
  assert.deepEqual(resumen(await voz(m, undefined, 'aac-003')), error(401, 'sesion_no_valida'));
  assert.deepEqual(resumen(await voz(m, admin, 'aac-003')), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await voz(m, usuario, 'aac-003', { sinAudio: true })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await voz(m, usuario, 'aac-003', { sinDuracion: true })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await voz(m, usuario, 'aac-003', { extras: [['otro', 'x']] })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await voz(m, usuario, 'aac-003', { audio: AUDIOS.webm(MAXIMO_BYTES_AUDIO + 1) })), error(413, 'audio_demasiado_grande'));
  assert.deepEqual(resumen(await voz(m, usuario, 'aac-003', { audio: Buffer.from('no es audio') })), error(415, 'tipo_audio_no_permitido'));
  assert.deepEqual(resumen(await voz(m, usuario, 'aac-003', { duracion: '60001' })), error(422, 'duracion_excedida'));
  assert.deepEqual(resumen(await voz(m, usuario, 'aac-009')), error(400, 'entrada_invalida'));
  assert.deepEqual([m.generador.llamadas.length, m.transcriptor.llamadas.length, m.libro.filas.length], [0, 0, 0]);
  assert.equal((await voz(m, usuario, 'aac-003')).estado, 409);
  assert.deepEqual([m.generador.llamadas.length, m.transcriptor.llamadas.length], [0, 1]);
});

test('voz: transcripción vacía o inválida 422 transcripcion_no_valida con consumo conciliado; el proveedor que falla libera la reserva y da 503 asistente_no_disponible', async (t) => {
  for (const texto of ['', '   ', 'x'.repeat(501), 'a\u0000b', null, 5]) {
    const m = await montar(t, { transcriptor: crearTranscriptor({ texto }) });
    assert.deepEqual(resumen(await voz(m, await m.usuario(), 'aac-001')), error(422, 'transcripcion_no_valida'), String(texto).slice(0, 10));
    assert.deepEqual([m.generador.llamadas.length, m.libro.por('ia_consumo').length, m.libro.por('ia_reserva').length], [0, 1, 1]);
  }
  const roto = await montar(t, { transcriptor: crearTranscriptor({ falla: true }) });
  const r = await voz(roto, await roto.usuario(), 'aac-001');
  assert.deepEqual([resumen(r), JSON.stringify(r.cuerpo).includes('secreto')], [error(503, 'asistente_no_disponible'), false]);
  assert.deepEqual(roto.libro.filas.map((f) => f.accion), ['ia_reserva', 'ia_liberacion', 'consulta_asistente']);
  assert.equal(roto.libro.por('ia_consumo').length, 0);
  assert.equal((await roto.presupuesto.consultarConsumo()).reservado_usd, '0.000000');
});

test('voz sin configurar: sin transcriptor, generador, presupuesto o estimador responde 503 asistente_no_configurado sin reservar ni llamar a nada', async (t) => {
  for (const opciones of [{ sinTranscriptor: true }, { sinGenerador: true }, { sinPresupuesto: true }]) {
    const m = await montar(t, opciones);
    assert.deepEqual(resumen(await voz(m, await m.usuario(), 'aac-001')), error(503, 'asistente_no_configurado'), JSON.stringify(opciones));
    assert.deepEqual([m.transcriptor.llamadas.length, m.generador.llamadas.length, sinEventosIa(m)], [0, 0, 0], JSON.stringify(opciones));
  }
  const sinEstimador = await montar(t, { sinEstimador: true });
  assert.deepEqual(resumen(await voz(sinEstimador, await sinEstimador.usuario(), 'aac-001')), error(503, 'asistente_no_configurado'));
  assert.deepEqual([sinEstimador.transcriptor.llamadas.length, sinEstimador.generador.llamadas.length, sinEventosIa(sinEstimador)], [0, 0, 0]);
});

test('voz con presupuesto agotado responde 429 sin transcribir; con el límite por usuario 429 con Retry-After antes de reservar', async (t) => {
  const lleno = crearLibroIa();
  lleno.sembrarConsumo(4999999, '2027-01-02T15:00:00.000Z');
  const agotado = await montar(t, { libro: lleno });
  assert.deepEqual(resumen(await voz(agotado, await agotado.usuario(), 'aac-001')), error(429, 'presupuesto_agotado'));
  assert.deepEqual([agotado.transcriptor.llamadas.length, agotado.libro.por('ia_reserva').length], [0, 0]);
  const libro = crearLibroIa();
  for (let i = 0; i < 20; i += 1) libro.sembrarConsulta('7', new Date(Date.parse(AHORA) - 600000 + i * 1000).toISOString());
  const limitado = await montar(t, { libro });
  const r = await voz(limitado, await limitado.usuario('7'), 'aac-001');
  assert.deepEqual([resumen(r), Number(r.cabeceras.get('retry-after')) > 0, limitado.transcriptor.llamadas.length, limitado.libro.por('ia_reserva').length], [error(429, 'demasiadas_solicitudes'), true, 0, 0]);
});

test('audio por tamaño: hasta 5 MB se acepta y más de 5 MB responde 413 audio_demasiado_grande sin transcribir ni registrar nada', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  const justo = await voz(m, token, 'aac-001', { audio: AUDIOS.webm(MAXIMO_BYTES_AUDIO) });
  assert.deepEqual([justo.estado, m.transcriptor.llamadas[0].bytes], [200, MAXIMO_BYTES_AUDIO]);
  const antes = [m.transcriptor.llamadas.length, m.libro.filas.length];
  const exceso = await voz(m, token, 'aac-001', { audio: AUDIOS.webm(MAXIMO_BYTES_AUDIO + 1) });
  assert.deepEqual(resumen(exceso), error(413, 'audio_demasiado_grande'));
  assert.deepEqual([m.transcriptor.llamadas.length, m.libro.filas.length], antes);
});

test('audio por tipo: se decide por la firma de bytes y no por la extensión ni el Content-Type; webm, ogg, mp4, mpeg y wav se aceptan y lo demás da 415', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  for (const [formato, audio] of Object.entries(AUDIOS)) assert.equal((await voz(m, token, 'aac-001', { audio: audio(), tipo: 'application/octet-stream' })).estado, 200, formato);
  const aceptadas = m.transcriptor.llamadas.length;
  const invalidos = [['texto', Buffer.from('esto es un texto plano de prueba')], ['png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)])], ['ejecutable', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(40)])], ['riff sin wave', Buffer.concat([Buffer.from('RIFF\u0000\u0000\u0000\u0000AVI '), Buffer.alloc(20)])], ['demasiado corto', Buffer.from('OggS')], ['ceros', Buffer.alloc(64)]];
  for (const [nombre, audio] of invalidos) assert.deepEqual(resumen(await voz(m, token, 'aac-001', { audio, tipo: 'audio/webm' })), error(415, 'tipo_audio_no_permitido'), nombre);
  assert.deepEqual([m.transcriptor.llamadas.length, m.libro.por('ia_reserva').length], [aceptadas, aceptadas * 2]);
  assert.deepEqual([detectarTipoAudio(AUDIOS.webm()), detectarTipoAudio(AUDIOS.mpegSincronia()), detectarTipoAudio(Buffer.alloc(4)), detectarTipoAudio('texto'), detectarTipoAudio(null)], ['webm', 'mpeg', null, null, null]);
});

test('audio por duración: de 1 a 60000 ms; más de 60 s responde 422 duracion_excedida y un valor ausente o no entero 400 entrada_invalida, sin transcribir', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  for (const duracion of ['1', '60000']) assert.equal((await voz(m, token, 'aac-001', { duracion })).estado, 200, duracion);
  const aceptadas = m.transcriptor.llamadas.length;
  for (const duracion of ['60001', '120000', '999999999']) assert.deepEqual(resumen(await voz(m, token, 'aac-001', { duracion })), error(422, 'duracion_excedida'), duracion);
  for (const duracion of ['0', '-1', '1.5', 'abc', '', ' 5', '5 ', '1e3', '0001', '1234567890']) assert.deepEqual(resumen(await voz(m, token, 'aac-001', { duracion })), error(400, 'entrada_invalida'), duracion);
  assert.deepEqual(resumen(await voz(m, token, 'aac-001', { sinDuracion: true })), error(400, 'entrada_invalida'));
  assert.equal(m.transcriptor.llamadas.length, aceptadas);
  assert.deepEqual([leerDuracionMs('60000'), leerDuracionMs('0'), leerDuracionMs(5), leerDuracionMs(undefined)], [60000, null, null, null]);
});

test('voz: multipart de lista cerrada, un único campo audio y duracion_ms; cualquier otra parte, archivo extra, cuerpo JSON o sin audio da 400', async (t) => {
  const m = await montar(t);
  const token = await m.usuario();
  const casos = [
    ['campo con otro nombre', { nombre: 'archivo' }],
    ['sin audio', { sinAudio: true }],
    ['campo extra', { extras: [['mensaje', 'hola']] }],
    ['archivo extra', { extras: [['audio', new Blob([AUDIOS.webm()])]] }],
    ['dos archivos de otro campo', { extras: [['otro', new Blob([AUDIOS.webm()])]] }]
  ];
  for (const [nombre, opciones] of casos) assert.deepEqual(resumen(await voz(m, token, 'aac-001', opciones)), error(400, 'entrada_invalida'), nombre);
  assert.deepEqual(resumen(await m.pedir('POST', RUTA_VOZ('aac-001'), { token, cuerpo: { mensaje: 'hola' } })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await m.pedir('POST', RUTA_VOZ('aac-009'), { token, formulario: formularioVoz() })), error(400, 'entrada_invalida'));
  assert.deepEqual([m.transcriptor.llamadas.length, sinEventosIa(m)], [0, 0]);
});

test('voz: 401 sin sesión o con token inválido, 403 para el Administrador antes de leer el archivo y sin tocar ningún puerto', async (t) => {
  const m = await montar(t);
  for (const token of [undefined, 'a'.repeat(40)]) assert.deepEqual(resumen(await voz(m, token, 'aac-001')), error(401, 'sesion_no_valida'));
  const admin = await m.admin();
  assert.deepEqual(resumen(await voz(m, admin, 'aac-001')), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await voz(m, admin, 'aac-001', { audio: AUDIOS.webm(MAXIMO_BYTES_AUDIO + 1) })), error(403, 'sin_permiso'));
  assert.deepEqual([m.transcriptor.llamadas.length, m.generador.llamadas.length, sinEventosIa(m)], [0, 0, 0]);
  assert.equal(/\/consumo\b/.test(await readFile(new URL('../src/routes/asistentesRoutes.js', import.meta.url), 'utf8')), true);
});

test('sin llamadas a OpenAI ni lectura de claves: el arranque no crea transcriptor, generador ni estimador y el código nuevo no usa red, variables de entorno ni almacenamiento de audio', async () => {
  const arranque = await readFile(new URL('../scripts/arranqueServidor.js', import.meta.url), 'utf8');
  const bloque = arranque.slice(arranque.indexOf('presupuestoAsistentesRepository ='), arranque.indexOf('presupuestoAsistentesRepository =') + 4200);
  assert.equal(/estimarCosto|transcriptor|generador:|openai|OPENAI/i.test(bloque), false);
  for (const ruta of ['../src/services/presupuestoAsistentesService.js', '../src/repositories/presupuestoAsistentesRepository.js', '../src/controllers/asistentesController.js', '../src/utils/audioMensaje.js']) {
    const fuente = await readFile(new URL(ruta, import.meta.url), 'utf8');
    assert.equal(/from 'openai|require\('openai|process\.env|OPENAI_|fetch\(|https?:\/\/|api[_-]?key|writeFile|createWriteStream|diskStorage|\.dest\b/i.test(fuente), false, ruta);
  }
});

function sequelizeFalso(respuestas = []) {
  const llamadas = [];
  return { llamadas, query: async (sql, opciones) => { llamadas.push([sql, opciones]); const siguiente = respuestas.shift(); if (siguiente instanceof Error) throw siguiente; return siguiente ?? []; } };
}

test('repositorio de presupuesto: bloqueo FOR UPDATE de la fila de menor id, suma en micro-dólares enteros por mes, reservas vivas sin liberadas, parámetros enlazados y errores clasificados sin SQL', async () => {
  const t = { id: 1 };
  const inicio = new Date('2027-01-01T05:00:00.000Z');
  const fin = new Date('2027-02-01T05:00:00.000Z');
  const falso = sequelizeFalso([[{ id_configuracion: 3 }], [{ consumido: '1200000', reservado: '300000' }], [{ total: 1 }], [{ accion: 'ia_consumo', detalle: '{}' }, { accion: 'ia_reserva', detalle: JSON.stringify({ id_reserva: 'a'.repeat(32), modalidad: 'texto', asistente: 'aac-001', micro: 250000 }), id_usuario: 7 }], [{ asistente: 'aac-001', consultas: 3 }], [{ fecha: inicio }, { fecha: '2027-01-02T10:00:00.000Z' }]]);
  const repo = crearPresupuestoAsistentesRepository({ sequelize: falso });
  assert.equal(await repo.bloquearConfiguracion(t), '3');
  assert.match(falso.llamadas[0][0], /^SELECT c\.id_configuracion FROM configuracion_negocio c ORDER BY c\.id_configuracion ASC LIMIT 1 FOR UPDATE$/);
  assert.deepEqual(await repo.resumirMes({ inicio, fin }, t), { consumido: 1200000n, reservado: 300000n });
  assert.match(falso.llamadas[1][0], /accion = 'ia_consumo' THEN CAST\(JSON_UNQUOTE\(JSON_EXTRACT\(a\.detalle, '\$\.micro'\)\) AS UNSIGNED\) END/);
  assert.match(falso.llamadas[1][0], /a\.accion = 'ia_reserva' AND NOT EXISTS \(SELECT 1 FROM auditorias c WHERE c\.entidad = 'ia' AND c\.accion IN \('ia_consumo', 'ia_liberacion'\) AND JSON_UNQUOTE\(JSON_EXTRACT\(c\.detalle, '\$\.id_reserva'\)\) = JSON_UNQUOTE\(JSON_EXTRACT\(a\.detalle, '\$\.id_reserva'\)\)\)/);
  assert.match(falso.llamadas[1][0], /WHERE a\.entidad = 'ia' AND a\.accion IN \('ia_reserva', 'ia_consumo'\) AND a\.fecha >= \$inicio AND a\.fecha < \$fin$/);
  assert.deepEqual([falso.llamadas[1][1].bind, falso.llamadas[1][1].transaction === t], [{ inicio, fin }, true]);
  assert.equal(await repo.existeAlerta({ inicio, fin }, t), true);
  assert.deepEqual(await repo.leerReserva({ idReserva: 'a'.repeat(32) }, t), { idUsuario: '7', micro: 250000n, modalidad: 'texto', asistente: 'aac-001', ttlMs: null, cerrada: true });
  assert.match(falso.llamadas[3][0], /JSON_UNQUOTE\(JSON_EXTRACT\(a\.detalle, '\$\.id_reserva'\)\) = \$idReserva ORDER BY a\.id_auditoria ASC LIMIT 5$/);
  assert.deepEqual(await repo.contarConsultasPorAsistente({ inicio, fin }), [{ asistente: 'aac-001', consultas: 3 }]);
  assert.match(falso.llamadas[4][0], /a\.accion = 'consulta_asistente' AND a\.fecha >= \$inicio AND a\.fecha < \$fin GROUP BY asistente ORDER BY asistente ASC LIMIT 10$/);
  const fechas = await repo.listarConsultasUsuario({ idUsuario: '7', desde: inicio, maximo: 20 });
  assert.deepEqual(fechas.map((f) => f.toISOString()), ['2027-01-01T05:00:00.000Z', '2027-01-02T10:00:00.000Z']);
  assert.match(falso.llamadas[5][0], /a\.accion = 'consulta_asistente' AND a\.id_usuario = CAST\(\$idUsuario AS SIGNED\) AND a\.fecha > \$desde ORDER BY a\.fecha DESC LIMIT 20$/);
  assert.deepEqual(falso.llamadas[5][1].bind, { idUsuario: '7', desde: inicio });
  for (const [sql] of falso.llamadas) assert.equal(/2027|aac-001|'7'/.test(sql), false, sql);
  await assert.rejects(repo.bloquearConfiguracion(), { codigo: 'transaccion_requerida' });
  await assert.rejects(repo.leerReserva({ idReserva: 'x' }, t), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.resumirMes({ inicio: 'x', fin }, t), { codigo: 'entrada_invalida' });
  for (const mala of [{ idUsuario: '07', desde: inicio, maximo: 20 }, { idUsuario: '7', desde: 'x', maximo: 20 }, { idUsuario: '7', desde: inicio, maximo: 0 }, { idUsuario: '7', desde: inicio, maximo: 101 }]) await assert.rejects(repo.listarConsultasUsuario(mala), { codigo: 'entrada_invalida' });
  assert.equal(await crearPresupuestoAsistentesRepository({ sequelize: sequelizeFalso([[]]) }).bloquearConfiguracion(t), null);
  assert.equal(await crearPresupuestoAsistentesRepository({ sequelize: sequelizeFalso([[]]) }).leerReserva({ idReserva: 'b'.repeat(32) }, t), null);
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo']]) await assert.rejects(crearPresupuestoAsistentesRepository({ sequelize: sequelizeFalso([Object.assign(new Error('SELECT secreto'), { original: { errno } })]) }).bloquearConfiguracion(t), (e) => e.codigo === codigo && !e.message.includes('secreto'));
  await assert.rejects(crearPresupuestoAsistentesRepository({ sequelize: sequelizeFalso([[{ consumido: 'x', reservado: '1' }]]) }).resumirMes({ inicio, fin }, t), { codigo: 'consulta_fallida' });
  assert.throws(() => crearPresupuestoAsistentesRepository({}), TypeError);
});
