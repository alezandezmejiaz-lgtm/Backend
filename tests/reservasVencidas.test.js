import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { ErrorPresupuestoAsistentesRepository, crearPresupuestoAsistentesRepository } from '../src/repositories/presupuestoAsistentesRepository.js';
import { INTERVALO_BARRIDO_PREDETERMINADO_MS, TTL_RESERVA_MAXIMO_MS, TTL_RESERVA_MINIMO_MS, TTL_RESERVA_PREDETERMINADO_MS, crearBarridoPeriodico, crearPresupuestoAsistentesService } from '../src/services/presupuestoAsistentesService.js';
import { crearLibroIa, estimadorDePrueba } from './dobles/presupuestoAsistentesDobles.js';

const INICIO = Date.parse('2027-01-15T20:00:00.000Z');
const MINUTO = 60000;

function montar({ libro = crearLibroIa(), sinEstimador = false, ...opciones } = {}) {
  const reloj = { ms: INICIO };
  const presupuesto = crearPresupuestoAsistentesService({ repositorio: libro.repositorio, enTransaccion: libro.enTransaccion, crearAuditoria: libro.crearAuditoria, ...(sinEstimador ? {} : { estimarCosto: estimadorDePrueba }), ahora: () => new Date(reloj.ms), esperar: async () => {}, ...opciones });
  return { libro, presupuesto, reloj };
}

const reservar = (m, estimado = 10000, extra = {}) => m.presupuesto.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado, ...extra });
const totales = async (m) => { const c = await m.presupuesto.consultarConsumo(); return [c.consumido_usd, c.reservado_usd]; };

test('una reserva sin cierre que supera el TTL de 15 minutos se barre como consumo conservador con el mismo monto, sin bajar el total del mes', async () => {
  const m = montar();
  const { id } = await reservar(m);
  assert.deepEqual(await totales(m), ['0.000000', '1.000000']);
  m.reloj.ms += 15 * MINUTO - 1;
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 0 });
  assert.equal(m.libro.por('ia_consumo').length, 0);
  m.reloj.ms += 1;
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 1 });
  const [barrido] = m.libro.por('ia_consumo');
  assert.deepEqual(barrido.detalle, { id_reserva: id, modalidad: 'texto', asistente: 'aac-001', micro: 1000000, reservado_micro: 1000000, liberado_micro: 0, liberado: false, origen: 'vencida_conservadora' });
  assert.deepEqual([barrido.accion, barrido.entidad, barrido.id_usuario, barrido.id_registro, barrido.fecha.toISOString(), barrido.created_at.toISOString()], ['ia_consumo', 'ia', '7', null, new Date(INICIO).toISOString(), new Date(m.reloj.ms).toISOString()]);
  assert.deepEqual(await totales(m), ['1.000000', '0.000000']);
  assert.equal(m.libro.por('ia_liberacion').length, 0);
  assert.equal(TTL_RESERVA_PREDETERMINADO_MS, 15 * MINUTO);
});

test('el barrido es idempotente por id de reserva: repetirlo, conciliar o liberar después no duplica el consumo', async () => {
  const m = montar();
  const { id } = await reservar(m);
  m.reloj.ms += 20 * MINUTO;
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 1 });
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 0 });
  assert.deepEqual(await m.presupuesto.conciliar({ id, real: 5 }), { aplicada: false });
  assert.deepEqual(await m.presupuesto.liberar({ id }), { aplicada: false });
  assert.deepEqual([m.libro.por('ia_consumo').length, m.libro.por('ia_liberacion').length, await totales(m)], [1, 0, ['1.000000', '0.000000']]);
});

test('no toca reservas ya conciliadas o liberadas ni las que aún están vigentes; solo barre las vencidas', async () => {
  const m = montar();
  const conciliada = await reservar(m, 1000);
  const liberada = await reservar(m, 2000);
  const vencida = await reservar(m, 3000);
  await m.presupuesto.conciliar({ id: conciliada.id, real: 400 });
  await m.presupuesto.liberar({ id: liberada.id });
  m.reloj.ms += 10 * MINUTO;
  const vigente = await reservar(m, 4000);
  m.reloj.ms += 6 * MINUTO;
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 1 });
  const barridas = m.libro.por('ia_consumo').filter((f) => f.detalle.origen === 'vencida_conservadora');
  assert.deepEqual(barridas.map((f) => f.detalle.id_reserva), [vencida.id]);
  assert.equal(m.libro.por('ia_consumo').length, 2);
  assert.equal(m.libro.por('ia_liberacion').length, 1);
  assert.deepEqual(await totales(m), ['0.340000', '0.400000']);
  assert.equal(vigente.reservado, true);
});

test('reservar barre dentro de la misma transacción: una reserva vencida deja de estar viva y el total no baja, y la nueva reserva se evalúa contra el total ya consolidado', async () => {
  const m = montar();
  m.libro.sembrarConsumo(3000000, '2027-01-10T15:00:00.000Z');
  await reservar(m, 15000);
  assert.deepEqual(await totales(m), ['3.000000', '1.500000']);
  m.reloj.ms += 16 * MINUTO;
  const rechazo = await reservar(m, 40000);
  assert.deepEqual(rechazo, { reservado: false });
  assert.deepEqual(await totales(m), ['4.500000', '0.000000']);
  assert.equal(m.libro.por('ia_consumo').filter((f) => f.detalle.origen === 'vencida_conservadora').length, 1);
  assert.equal((await reservar(m, 5000)).reservado, true);
  assert.equal(m.libro.por('ia_alerta_presupuesto').length, 1);
});

test('el barrido se hace dentro de la misma transacción de reservar y bajo el mismo bloqueo de configuración', async () => {
  const m = montar();
  await reservar(m);
  m.reloj.ms += 30 * MINUTO;
  m.libro.llamadas.length = 0;
  await reservar(m);
  assert.deepEqual(m.libro.llamadas.map((l) => l.nombre), ['bloquearConfiguracion', 'listarReservasVencibles', 'resumirMes', 'existeAlerta'].filter((n) => n !== 'existeAlerta'));
  assert.deepEqual([m.libro.llamadas[1].argumentos[0].limite, m.libro.llamadas[1].argumentos[0].hasta.toISOString()], [100, new Date(m.reloj.ms - TTL_RESERVA_MINIMO_MS).toISOString()]);
});

test('TTL por reserva: la voz en tiempo real usa su vigencia más margen; los valores fuera de rango o no enteros se rechazan sin reservar', async () => {
  const m = montar();
  const { id } = await reservar(m, 10000, { ttlMs: 3 * MINUTO });
  assert.equal(m.libro.por('ia_reserva')[0].detalle.ttl_ms, 180000);
  m.reloj.ms += 3 * MINUTO - 1;
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 0 });
  m.reloj.ms += 1;
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 1 });
  assert.equal(m.libro.por('ia_consumo')[0].detalle.id_reserva, id);
  const antes = m.libro.filas.length;
  for (const ttlMs of [0, 59999, 1.5, '180000', null, TTL_RESERVA_MAXIMO_MS + 1, -1]) await assert.rejects(reservar(m, 10000, { ttlMs }), { estado: 503, codigo: 'no_disponible' }, String(ttlMs));
  assert.equal(m.libro.filas.length, antes);
  const sinTtl = montar();
  await reservar(sinTtl);
  assert.equal(Object.hasOwn(sinTtl.libro.por('ia_reserva')[0].detalle, 'ttl_ms'), false);
});

test('el TTL predeterminado es configurable y se valida', async () => {
  const m = montar({ ttlReservaMs: 2 * MINUTO });
  await reservar(m);
  m.reloj.ms += 2 * MINUTO;
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 1 });
  const base = montar();
  for (const ttlReservaMs of [0, 59999, 1.5, '900000', null, TTL_RESERVA_MAXIMO_MS + 1]) assert.throws(() => crearPresupuestoAsistentesService({ repositorio: base.libro.repositorio, enTransaccion: base.libro.enTransaccion, crearAuditoria: base.libro.crearAuditoria, ttlReservaMs }), TypeError, String(ttlReservaMs));
  assert.throws(() => crearPresupuestoAsistentesService({ repositorio: { ...base.libro.repositorio, listarReservasVencibles: undefined }, enTransaccion: base.libro.enTransaccion, crearAuditoria: base.libro.crearAuditoria }), TypeError);
});

test('la atribución mensual se conserva: una reserva de enero barrida en febrero cuenta como consumo de enero y no ensucia febrero', async () => {
  const m = montar();
  m.reloj.ms = Date.parse('2027-01-31T20:00:00.000Z');
  await reservar(m, 20000);
  assert.deepEqual(await totales(m), ['0.000000', '2.000000']);
  m.reloj.ms = Date.parse('2027-02-03T15:00:00.000Z');
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 1 });
  assert.deepEqual(await totales(m), ['0.000000', '0.000000']);
  m.reloj.ms = Date.parse('2027-01-31T21:00:00.000Z');
  assert.deepEqual(await totales(m), ['2.000000', '0.000000']);
});

test('con solicitudes simultáneas cada reserva vencida se barre exactamente una vez', async () => {
  const m = montar();
  const ids = [];
  for (let i = 0; i < 4; i += 1) ids.push((await reservar(m, 1000 * (i + 1))).id);
  m.reloj.ms += 25 * MINUTO;
  const resultados = await Promise.all([m.presupuesto.barrerReservasVencidas(), reservar(m, 100), m.presupuesto.barrerReservasVencidas(), reservar(m, 100), m.presupuesto.barrerReservasVencidas()]);
  assert.equal(resultados.reduce((suma, r) => suma + (r.barridas ?? 0), 0), 4);
  const barridas = m.libro.por('ia_consumo').filter((f) => f.detalle.origen === 'vencida_conservadora').map((f) => f.detalle.id_reserva).sort();
  assert.deepEqual(barridas, [...ids].sort());
  assert.deepEqual(await totales(m), ['1.000000', '0.020000']);
});

test('el barrido explícito funciona sin estimador, procesa como máximo 100 reservas por pasada y no se duplica', async () => {
  const libro = crearLibroIa();
  for (let i = 0; i < 120; i += 1) libro.filas.push({ id_usuario: '7', accion: 'ia_reserva', entidad: 'ia', id_registro: null, fecha: new Date(INICIO - (200 - i) * MINUTO), detalle: { id_reserva: i.toString(16).padStart(32, '0'), modalidad: 'texto', asistente: 'aac-001', micro: 1000 }, id_auditoria: String(i + 1) });
  const m = montar({ libro, sinEstimador: true });
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 100 });
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 20 });
  assert.deepEqual(await m.presupuesto.barrerReservasVencidas(), { barridas: 0 });
  assert.equal(libro.por('ia_consumo').length, 120);
  assert.equal(m.presupuesto.estimadorConfigurado, false);
  await assert.rejects(m.presupuesto.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1 }), { estado: 503, codigo: 'asistente_no_configurado' });
});

test('fallos: sin fila de configuración, auditoría caída o consulta fallida responden 503 sin dejar consumos parciales, y los interbloqueos se reintentan', async () => {
  const sinFila = montar({ libro: crearLibroIa({ sinConfiguracion: true }) });
  await assert.rejects(sinFila.presupuesto.barrerReservasVencidas(), { estado: 503, codigo: 'no_disponible' });

  const caida = crearLibroIa({ fallos: { auditar: (datos) => datos.accion === 'ia_consumo' } });
  caida.filas.push({ id_usuario: '7', accion: 'ia_reserva', entidad: 'ia', id_registro: null, fecha: new Date(INICIO - 60 * MINUTO), detalle: { id_reserva: 'a'.repeat(32), modalidad: 'texto', asistente: 'aac-001', micro: 1000 }, id_auditoria: '1' });
  const m = montar({ libro: caida });
  await assert.rejects(m.presupuesto.barrerReservasVencidas(), (e) => e.estado === 503 && e.codigo === 'no_disponible' && !e.message.includes('secreto'));
  await assert.rejects(m.presupuesto.reservar({ idUsuario: '7', asistente: 'aac-001', modalidad: 'texto', estimado: 1 }), { estado: 503, codigo: 'no_disponible' });
  assert.deepEqual([caida.por('ia_consumo').length, caida.por('ia_reserva').length], [0, 1]);

  const rota = montar({ libro: crearLibroIa({ fallos: { listarReservasVencibles: [new Error('SELECT secreto')] } }) });
  await assert.rejects(rota.presupuesto.barrerReservasVencidas(), (e) => e.estado === 503 && e.codigo === 'no_disponible' && !e.message.includes('secreto'));

  const interbloqueo = Object.assign(new Error('x'), { original: { errno: 1213 } });
  const reintento = montar({ libro: crearLibroIa({ fallos: { bloquearConfiguracion: [interbloqueo, null] } }) });
  assert.deepEqual(await reintento.presupuesto.barrerReservasVencidas(), { barridas: 0 });
  const agota = montar({ libro: crearLibroIa({ fallos: { bloquearConfiguracion: [interbloqueo, interbloqueo, interbloqueo] } }) });
  await assert.rejects(agota.presupuesto.barrerReservasVencidas(), { estado: 503, codigo: 'conflicto_concurrencia' });
});

test('repositorio: lista las reservas sin consumo ni liberación con parámetros enlazados, exige transacción, valida entradas y omite filas inconsistentes', async () => {
  const consultas = [];
  const filas = [
    { id_usuario: 7, fecha: new Date(INICIO), detalle: JSON.stringify({ id_reserva: 'a'.repeat(32), modalidad: 'texto', asistente: 'aac-001', micro: 1000, ttl_ms: 180000 }) },
    { id_usuario: null, fecha: new Date(INICIO), detalle: { id_reserva: 'b'.repeat(32), modalidad: 'transcripcion', asistente: 'aac-002', micro: '2000' } },
    { id_usuario: 7, fecha: new Date(INICIO), detalle: '{no es json' },
    { id_usuario: 7, fecha: new Date(INICIO), detalle: { id_reserva: 'xyz', modalidad: 'texto', asistente: 'aac-001', micro: 1 } },
    { id_usuario: 7, fecha: new Date(INICIO), detalle: { id_reserva: 'c'.repeat(32), modalidad: 'texto', asistente: 'aac-001', micro: -5 } },
    { id_usuario: 7, fecha: 'no es fecha', detalle: { id_reserva: 'd'.repeat(32), modalidad: 'texto', asistente: 'aac-001', micro: 1 } },
    { id_usuario: 7, fecha: new Date(INICIO), detalle: { id_reserva: 'e'.repeat(32), modalidad: 'texto', asistente: 'aac-001', micro: 1, ttl_ms: 1.5 } }
  ];
  const repositorio = crearPresupuestoAsistentesRepository({ sequelize: { query: async (sql, opciones) => { consultas.push([sql, opciones]); return filas; } } });
  const t = {};
  const hasta = new Date(INICIO);
  const reservas = await repositorio.listarReservasVencibles({ hasta, limite: 100 }, t);
  assert.deepEqual(reservas.map((r) => [r.idReserva, r.idUsuario, r.micro, r.modalidad, r.asistente, r.ttlMs]), [['a'.repeat(32), '7', 1000n, 'texto', 'aac-001', 180000], ['b'.repeat(32), null, 2000n, 'transcripcion', 'aac-002', null]]);
  const [sql, opciones] = consultas[0];
  assert.deepEqual([opciones.bind, opciones.transaction === t, opciones.type, opciones.logging], [{ hasta }, true, 'SELECT', false]);
  assert.equal(/NOT EXISTS/.test(sql) && /ia_consumo/.test(sql) && /ia_liberacion/.test(sql) && /a\.accion = 'ia_reserva'/.test(sql) && /LIMIT 100$/.test(sql) && /a\.fecha <= \$hasta/.test(sql), true);
  assert.equal(sql.includes(String(INICIO)), false);
  await assert.rejects(repositorio.listarReservasVencibles({ hasta, limite: 100 }), { codigo: 'transaccion_requerida' });
  for (const entrada of [{ hasta: 'x', limite: 10 }, { hasta, limite: 0 }, { hasta, limite: 101 }, { hasta, limite: 1.5 }, { hasta }, undefined]) await assert.rejects(repositorio.listarReservasVencibles(entrada, t), (e) => e instanceof ErrorPresupuestoAsistentesRepository && e.codigo === 'entrada_invalida');
  const falla = crearPresupuestoAsistentesRepository({ sequelize: { query: async () => { throw { original: { errno: 1213 } }; } } });
  await assert.rejects(falla.listarReservasVencibles({ hasta, limite: 1 }, t), { codigo: 'interbloqueo' });
});

test('barrido periódico: sin estimador no se programa; con estimador se programa con el intervalo, no reentra, ignora fallos y se detiene', async () => {
  const sinEstimador = montar({ sinEstimador: true });
  const programadas = [];
  const barrido = crearBarridoPeriodico({ presupuesto: sinEstimador.presupuesto, programar: (accion, ms) => { programadas.push([accion, ms]); return {}; } });
  assert.deepEqual([barrido.iniciar(), programadas.length], [false, 0]);

  const m = montar();
  await reservar(m);
  m.reloj.ms += 20 * MINUTO;
  const cancelados = [];
  const manual = crearBarridoPeriodico({ presupuesto: m.presupuesto, intervaloMs: 120000, programar: (accion, ms) => { programadas.push([accion, ms]); return { id: programadas.length }; }, cancelar: (temporizador) => { cancelados.push(temporizador); } });
  assert.deepEqual([manual.iniciar(), manual.iniciar(), programadas.length, programadas[0][1]], [true, false, 1, 120000]);
  programadas[0][0]();
  await new Promise((resolver) => { setImmediate(resolver); });
  assert.equal(m.libro.por('ia_consumo').length, 1);
  assert.deepEqual([manual.detener(), manual.detener(), cancelados.length], [true, false, 1]);

  let entradas = 0;
  let liberar;
  const lento = crearBarridoPeriodico({ presupuesto: { estimadorConfigurado: true, barrerReservasVencidas: () => { entradas += 1; return new Promise((resolver) => { liberar = resolver; }); } }, programar: () => ({}) });
  const primera = lento.ejecutar();
  assert.equal(await lento.ejecutar(), null);
  liberar({ barridas: 0 });
  assert.deepEqual(await primera, { barridas: 0 });
  assert.equal(entradas, 1);
  const rota = crearBarridoPeriodico({ presupuesto: { estimadorConfigurado: true, barrerReservasVencidas: async () => { throw new Error('secreto'); } } });
  assert.equal(await rota.ejecutar(), null);

  for (const cambio of [{ presupuesto: {} }, { intervaloMs: 999 }, { intervaloMs: 1.5 }, { intervaloMs: TTL_RESERVA_MAXIMO_MS + 1 }, { programar: 5 }, { cancelar: 5 }]) assert.throws(() => crearBarridoPeriodico({ presupuesto: m.presupuesto, ...cambio }), TypeError, JSON.stringify(Object.keys(cambio)));
  assert.throws(() => crearBarridoPeriodico(), TypeError);
  assert.equal(INTERVALO_BARRIDO_PREDETERMINADO_MS, 300000);
});

test('el arranque real conecta el barrido pero queda desactivado sin estimador, sin proveedor ni claves', async () => {
  const arranque = await readFile(new URL('../scripts/arranqueServidor.js', import.meta.url), 'utf8');
  assert.equal(/crearBarridoPeriodico\(\{ presupuesto: presupuestoAsistentes \}\)\.iniciar\(\)/.test(arranque), true);
  assert.equal(/estimarCosto|proveedorVozTiempoReal|OPENAI/.test(arranque), false);
  const sinEstimador = montar({ sinEstimador: true });
  assert.equal(crearBarridoPeriodico({ presupuesto: sinEstimador.presupuesto }).iniciar(), false);
  const fuente = await readFile(new URL('../src/services/presupuestoAsistentesService.js', import.meta.url), 'utf8');
  assert.equal(/from 'openai|process\.env|fetch\(|https?:\/\//i.test(fuente), false);
});
