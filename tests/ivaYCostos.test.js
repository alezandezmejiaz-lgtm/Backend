import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { crearCatalogoPublicoRepository } from '../src/repositories/catalogoPublicoRepository.js';
import { ErrorIvaCostosRepository, crearIvaCostosRepository } from '../src/repositories/ivaCostosRepository.js';
import { crearPedidoRepository } from '../src/repositories/pedidoRepository.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { PERMISOS_IVA_COSTOS, crearIvaCostosService } from '../src/services/ivaCostosService.js';
import { crearConfirmacionPedidoService } from '../src/services/pedidoConfirmacionService.js';
import { crearPedidoConsultaService } from '../src/services/pedidoConsultaService.js';
import { crearPedidoService } from '../src/services/pedidoService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { calcularIvaIncluido, diaEcuadorDe, ivaDeLinea, tarifaACentesimas } from '../src/utils/iva.js';
import { crearAlmacenConfirmacion } from './dobles/confirmacionDobles.js';
import { crearRepositorioConsulta } from './dobles/consultaDobles.js';
import { CONFIGURACION, crearAlmacen, crearReloj, cuerpoPedido, emitirCotizacion } from './dobles/pedidoDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const TODOS = [...PERMISOS_CARGA, PERMISOS_IVA_COSTOS.consultarTarifas, PERMISOS_IVA_COSTOS.gestionarTarifas, PERMISOS_IVA_COSTOS.modificarCosto];
const edadVerificada = async () => ({ resultado: 'verificada', metodo: 'doble_prueba' });
const LUNES_2327 = Date.UTC(2027, 0, 12, 4, 59, 59) / 1000;
const MARTES_15 = Date.UTC(2027, 0, 12, 20, 0, 0) / 1000;

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));
const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const leer = (ruta) => readFile(new URL(ruta, import.meta.url), 'utf8');

test('fórmula del IVA incluido en céntimos enteros: iva = round_half_up(subtotal × tarifa / (100 + tarifa)) sin número flotante', () => {
  const casos = [
    ['21.00', '15.00', '2.74'], ['5.00', '15.00', '0.65'], ['21.00', '12.00', '2.25'], ['5.00', '12.00', '0.54'],
    ['11.50', '15.00', '1.50'], ['1.15', '15.00', '0.15'], ['1.12', '12.00', '0.12'], ['10.00', '15.00', '1.30'],
    ['0.01', '15.00', '0.00'], ['0.05', '15.00', '0.01'], ['0.00', '15.00', '0.00'], ['100.00', '0.00', '0.00'],
    ['0.01', '100.00', '0.01'], ['0.02', '100.00', '0.01'], ['0.03', '100.00', '0.02'], ['0.03', '50.00', '0.01'], ['0.02', '50.00', '0.01'], ['0.01', '50.00', '0.00'],
    ['9999999999.99', '15.00', '1304347826.09'], ['9999999999.99', '100.00', '5000000000.00'], ['26.5', '15', '3.46'], ['7.35', '5.5', '0.38']
  ];
  for (const [subtotal, tarifa, esperado] of casos) assert.equal(calcularIvaIncluido(subtotal, tarifa).iva_monto, esperado, `${subtotal} a ${tarifa}%`);
  assert.deepEqual(calcularIvaIncluido('21.00', '15'), { iva_tarifa: '15.00', iva_monto: '2.74' });
  assert.deepEqual(calcularIvaIncluido('5', '5.5'), { iva_tarifa: '5.50', iva_monto: '0.26' });
  for (let centimos = 0; centimos <= 400; centimos += 1) for (const tarifa of ['0.00', '5.00', '12.00', '15.00', '50.00', '100.00']) {
    const texto = `${Math.floor(centimos / 100)}.${String(centimos % 100).padStart(2, '0')}`;
    const { iva_monto: monto } = calcularIvaIncluido(texto, tarifa);
    const iva = BigInt(monto.replace('.', ''));
    const t = BigInt(tarifa.replace('.', ''));
    const exacto2 = 2n * BigInt(centimos) * t;
    const denominador = 10000n + t;
    assert.equal(iva, (exacto2 + denominador) / (2n * denominador), `${texto} ${tarifa}`);
    assert.equal(iva <= BigInt(centimos), true);
    assert.equal(iva * 2n * denominador >= exacto2 - denominador && iva * 2n * denominador <= exacto2 + denominador, true);
  }
  for (const [subtotal, tarifa] of [['x', '15.00'], ['-1.00', '15.00'], ['1.00', '100.01'], ['1.00', '-1'], ['1.00', 15], [1, '15'], ['1.00', ''], ['1.001', '15']]) assert.throws(() => calcularIvaIncluido(subtotal, tarifa), TypeError, `${subtotal} ${tarifa}`);
  assert.deepEqual(ivaDeLinea('21.00', null), {});
  assert.deepEqual(ivaDeLinea('21.00', undefined), {});
  assert.deepEqual(ivaDeLinea('21.00', { tarifa: '15.00' }), { iva_tarifa: '15.00', iva_monto: '2.74' });
  assert.deepEqual([tarifaACentesimas('0'), tarifaACentesimas('100'), tarifaACentesimas('100.01'), tarifaACentesimas('abc')], [0n, 10000n, null, null]);
});

test('el día de la tarifa es el de America/Guayaquil (UTC−5), no el día UTC', () => {
  assert.equal(diaEcuadorDe(new Date('2027-01-12T04:59:59.000Z')), '2027-01-11');
  assert.equal(diaEcuadorDe(new Date('2027-01-12T05:00:00.000Z')), '2027-01-12');
  assert.equal(diaEcuadorDe(new Date('2027-01-01T00:00:00.000Z')), '2026-12-31');
  assert.equal(diaEcuadorDe(new Date('2027-03-01T04:59:59.999Z')), '2027-02-28');
  assert.equal(diaEcuadorDe(new Date('2028-03-01T04:59:59.999Z')), '2028-02-29');
  assert.throws(() => diaEcuadorDe(new Date('x')), TypeError);
  assert.throws(() => diaEcuadorDe('2027-01-01'), TypeError);
});

function tarifasDoble(tarifas) {
  const llamadas = [];
  return { llamadas, leer: async (dia, t) => { llamadas.push([dia, t]); const vigentes = tarifas.filter((fila) => fila.vigente_desde <= dia).sort((a, b) => (a.vigente_desde < b.vigente_desde ? 1 : -1)); return vigentes[0] ?? null; } };
}

function montarPedido({ almacen = crearAlmacen(), tarifas = [{ tarifa: '12.00', vigente_desde: '2026-01-01' }, { tarifa: '15.00', vigente_desde: '2027-01-12' }], reloj = crearReloj(MARTES_15), leerTarifaIva, sinPuerto = false } = {}) {
  const doble = tarifasDoble(tarifas);
  const servicio = crearPedidoService({ configuracion: CONFIGURACION, repositorio: almacen.repositorio, enTransaccion: almacen.enTransaccion, ahoraSegundos: reloj.leer, verificarEdad: edadVerificada, esperar: async () => {}, aleatorio: () => 0, ...(sinPuerto ? {} : { leerTarifaIva: leerTarifaIva ?? doble.leer }) });
  return { servicio, almacen, doble, reloj };
}

const registrar = (m, cotizacion = emitirCotizacion({ iat: MARTES_15 - 10, exp: MARTES_15 + 590 }), cambios = {}) => m.servicio.registrar(cuerpoPedido(cotizacion.token, cotizacion.total, cambios), '7');
const ivas = (almacen) => almacen.confirmado.detalles.map((d) => [d.id_producto, d.subtotal, d.iva_tarifa, d.iva_monto]);

test('E1 escribe iva_tarifa e iva_monto por línea con la tarifa vigente a fecha_pedido y no altera precios, subtotales ni total', async () => {
  const m = montarPedido();
  const r = await registrar(m);
  assert.equal(r.idempotente, false);
  assert.deepEqual(ivas(m.almacen), [['1', '21.00', '15.00', '2.74'], ['2', '5.00', '15.00', '0.65']]);
  assert.deepEqual(m.almacen.confirmado.detalles.map((d) => [d.precio_unitario, d.subtotal]), [['10.50', '21.00'], ['5.00', '5.00']]);
  assert.deepEqual([m.almacen.confirmado.pedidos[0].subtotal, m.almacen.confirmado.pedidos[0].total, r.pedido.total, r.pedido.subtotal], ['26.00', '26.00', '26.00', '26.00']);
  assert.deepEqual(r.pedido.detalles.map((l) => Object.keys(l).sort()), [['cantidad', 'id_producto', 'precio_unitario', 'subtotal'], ['cantidad', 'id_producto', 'precio_unitario', 'subtotal']]);
  assert.equal(JSON.stringify(r).includes('iva'), false);
  assert.deepEqual([m.doble.llamadas.length, m.doble.llamadas[0][0], typeof m.doble.llamadas[0][1]], [1, '2027-01-12', 'object']);
  assert.equal(m.almacen.escriturasPorTransaccion.some((e) => e.operacion === 'crearDetalles'), true);
});

test('E1 usa la tarifa del día de Ecuador: a las 23:59:59 del lunes todavía rige la anterior aunque en UTC ya sea martes', async () => {
  const antes = montarPedido({ reloj: crearReloj(LUNES_2327) });
  await registrar(antes, emitirCotizacion({ iat: LUNES_2327 - 10, exp: LUNES_2327 + 590 }));
  assert.deepEqual([antes.doble.llamadas[0][0], ivas(antes.almacen)], ['2027-01-11', [['1', '21.00', '12.00', '2.25'], ['2', '5.00', '12.00', '0.54']]]);
  const mismoDia = montarPedido({ tarifas: [{ tarifa: '12.00', vigente_desde: '2026-01-01' }, { tarifa: '15.00', vigente_desde: '2027-01-11' }], reloj: crearReloj(LUNES_2327) });
  await registrar(mismoDia, emitirCotizacion({ iat: LUNES_2327 - 10, exp: LUNES_2327 + 590 }));
  assert.equal(mismoDia.almacen.confirmado.detalles[0].iva_tarifa, '15.00');
});

test('E1 sin tarifa vigente (o sin puerto) deja el IVA sin columnas, no bloquea y no inventa valores; una tarifa de 0 % escribe 0.00', async () => {
  for (const opciones of [{ tarifas: [{ tarifa: '15.00', vigente_desde: '2027-02-01' }] }, { tarifas: [] }, { sinPuerto: true }, { leerTarifaIva: async () => null }]) {
    const m = montarPedido(opciones);
    assert.equal((await registrar(m)).idempotente, false);
    assert.equal(m.almacen.confirmado.pedidos.length, 1);
    for (const detalle of m.almacen.confirmado.detalles) assert.deepEqual(['iva_tarifa', 'iva_monto'].map((clave) => Object.hasOwn(detalle, clave)), [false, false]);
  }
  const cero = montarPedido({ tarifas: [{ tarifa: '0.00', vigente_desde: '2026-01-01' }] });
  await registrar(cero);
  assert.deepEqual(ivas(cero.almacen), [['1', '21.00', '0.00', '0.00'], ['2', '5.00', '0.00', '0.00']]);
});

test('E1: un reintento con la misma cotización no reescribe el pedido ni vuelve a consultar la tarifa; una tarifa mal formada o un fallo de lectura dan 503 sin escribir nada', async () => {
  const m = montarPedido();
  const cotizacion = emitirCotizacion({ iat: MARTES_15 - 10, exp: MARTES_15 + 590 });
  await registrar(m, cotizacion);
  const antes = JSON.stringify(m.almacen.confirmado);
  m.doble.tarifas = [{ tarifa: '99.00', vigente_desde: '2027-01-12' }];
  const repetido = await registrar(m, cotizacion);
  assert.deepEqual([repetido.idempotente, JSON.stringify(m.almacen.confirmado), m.doble.llamadas.length], [true, antes, 1]);
  for (const leerTarifaIva of [async () => ({ tarifa: '100.01' }), async () => ({ tarifa: 15 }), async () => 'x', async () => { throw new Error('SELECT secreto'); }]) {
    const malo = montarPedido({ leerTarifaIva });
    await assert.rejects(registrar(malo), (e) => e.estado === 503 && e.codigo === 'no_disponible' && !e.message.includes('secreto'));
    assert.deepEqual(Object.values(malo.almacen.confirmado).map((filas) => filas.length), [0, 0, 0, 0, 0, 0, 0]);
  }
  assert.throws(() => crearPedidoService({ configuracion: CONFIGURACION, repositorio: m.almacen.repositorio, enTransaccion: m.almacen.enTransaccion, ahoraSegundos: () => MARTES_15, leerTarifaIva: 5 }), TypeError);
});

function modeloFalso(nombre, llamadas, extra = {}) {
  return { findOne: async (opciones) => { llamadas.push([nombre, 'findOne', opciones]); return extra.fila ?? null; }, findAll: async () => [], create: async (datos, opciones) => { llamadas.push([nombre, 'create', datos, opciones]); return { id_pedido: 1, id_pago: 1 }; }, update: async (valores, opciones) => { llamadas.push([nombre, 'update', valores, opciones]); return [extra.afectadas ?? 1]; } };
}

function repositorioFalso(extras = {}) {
  const llamadas = [];
  const modelos = { pedidoModel: modeloFalso('pedido', llamadas), pedidoDetalleModel: modeloFalso('detalle', llamadas), pagoModel: modeloFalso('pago', llamadas), historialEstadoPedidoModel: modeloFalso('historial', llamadas), notificacionModel: modeloFalso('notificacion', llamadas), configuracionNegocioModel: modeloFalso('configuracion', llamadas), auditoriaModel: modeloFalso('auditoria', llamadas), usuarioModel: { ...modeloFalso('usuario', llamadas), findAll: async () => [] }, rolModel: {}, productoModel: modeloFalso('producto', llamadas, extras.producto ?? {}), categoriaModel: modeloFalso('categoria', llamadas) };
  return { repo: crearPedidoRepository(modelos), llamadas };
}

test('repositorio de pedidos: crearDetalles incluye iva_tarifa e iva_monto solo cuando la fila los trae; el costo se lee con FOR SHARE y se fija por pedido y producto', async () => {
  const { repo, llamadas } = repositorioFalso({ producto: { fila: { costo_adquisicion: '7.5' } } });
  const t = { id: 1, LOCK: { SHARE: 'SHARE' } };
  const base = { id_pedido: '1', id_producto: '2', cantidad: 1, precio_unitario: '10.50', subtotal: '10.50', created_at: 1, updated_at: 1 };
  await repo.crearDetalles([base, { ...base, iva_tarifa: '15.00', iva_monto: '1.37' }], t);
  const campos = llamadas.filter(([n, o]) => n === 'detalle' && o === 'create').map((l) => l[3].fields);
  assert.deepEqual(campos, [['id_pedido', 'id_producto', 'cantidad', 'precio_unitario', 'subtotal', 'created_at', 'updated_at'], ['id_pedido', 'id_producto', 'cantidad', 'precio_unitario', 'subtotal', 'iva_tarifa', 'iva_monto', 'created_at', 'updated_at']]);
  assert.equal(await repo.leerCostoProducto('2', t), '7.50');
  const lectura = llamadas.find(([n, o]) => n === 'producto' && o === 'findOne')[2];
  assert.deepEqual([lectura.attributes, lectura.where, lectura.lock, lectura.transaction === t], [['costo_adquisicion'], { id_producto: '2' }, 'SHARE', true]);
  const fecha = new Date('2027-01-12T20:00:00.000Z');
  assert.equal(await repo.fijarCostoDetalle({ idPedido: '1', idProducto: '2', costo: '7.50', fecha }, t), 1);
  const escritura = llamadas.find(([n, o]) => n === 'detalle' && o === 'update');
  assert.deepEqual([escritura[2], escritura[3].where, escritura[3].transaction === t], [{ costo_unitario: '7.50', updated_at: fecha }, { id_pedido: '1', id_producto: '2' }, true]);
  await assert.rejects(repo.leerCostoProducto('2'), { codigo: 'transaccion_requerida' });
  await assert.rejects(repo.leerCostoProducto('02', t), { codigo: 'entrada_invalida' });
  for (const cambios of [{ idPedido: '01' }, { idProducto: 'x' }, { costo: 7.5 }, { costo: '7.5' }, { costo: '-1.00' }, { fecha: 'hoy' }]) await assert.rejects(repo.fijarCostoDetalle({ idPedido: '1', idProducto: '2', costo: '7.50', fecha, ...cambios }, t), { codigo: 'entrada_invalida' }, JSON.stringify(cambios));
  await assert.rejects(repo.fijarCostoDetalle({ idPedido: '1', idProducto: '2', costo: '7.50', fecha }), { codigo: 'transaccion_requerida' });
  for (const fila of [null, { costo_adquisicion: null }, { costo_adquisicion: undefined }]) assert.equal(await repositorioFalso({ producto: { fila } }).repo.leerCostoProducto('2', t), null);
  await assert.rejects(repositorioFalso({ producto: { fila: { costo_adquisicion: 7.5 } } }).repo.leerCostoProducto('2', t), { codigo: 'fila_inconsistente' });
});

function montarConfirmacion({ costos = new Map([['1', '6.00'], ['2', '2.50']]), fallos = {}, almacen = crearAlmacenConfirmacion({ costos, fallos }) } = {}) {
  const servicio = crearConfirmacionPedidoService({ repositorio: almacen.repositorio, enTransaccion: almacen.enTransaccion, ahoraSegundos: crearReloj().leer, verificarEdad: edadVerificada, esperar: async () => {}, aleatorio: () => 0 });
  return { servicio, almacen };
}

test('E8 fija costo_unitario de cada línea con el costo vigente del producto en la misma transacción que descuenta el stock, sin cambiar el resto del flujo', async () => {
  const m = montarConfirmacion();
  const r = await m.servicio.confirmar('5', undefined, '1');
  assert.equal(r.idempotente, false);
  const estado = m.almacen.estado();
  assert.deepEqual(estado.lineas.map((l) => [l.id_producto, l.costo_unitario]), [['1', '6.00'], ['2', '2.50']]);
  assert.deepEqual([estado.pedido.estado, [...estado.inventarios], estado.movimientos.length, estado.historial.length, estado.auditorias.length, estado.notificaciones.length], ['confirmado', [['1', 8], ['2', 2]], 2, 1, 1, 1]);
  assert.deepEqual(m.almacen.eventos, ['begin', 'commit']);
  const operaciones = m.almacen.escrituras.map((e) => e.operacion);
  assert.deepEqual([...new Set(m.almacen.escrituras.map((e) => e.transaccion))], [1]);
  assert.equal(operaciones.indexOf('descontarStock') < operaciones.indexOf('fijarCostoDetalle'), true);
  assert.equal(JSON.stringify(estado.auditorias).includes('6.00'), false);
  assert.equal(/costo_unitario|costo_adquisicion/.test(JSON.stringify(r)), false);
});

test('E8 con productos sin costo deja NULL, no inventa valores y no bloquea la confirmación', async () => {
  const m = montarConfirmacion({ costos: new Map([['1', '6.00']]) });
  assert.equal((await m.servicio.confirmar('5', undefined, '1')).idempotente, false);
  assert.deepEqual(m.almacen.estado().lineas.map((l) => [l.id_producto, Object.hasOwn(l, 'costo_unitario') ? l.costo_unitario : null]), [['1', '6.00'], ['2', null]]);
  assert.equal(m.almacen.llamadas.fijarCostoDetalle.length, 1);
  const sin = montarConfirmacion({ costos: new Map() });
  assert.equal((await sin.servicio.confirmar('5', undefined, '1')).idempotente, false);
  assert.equal(sin.almacen.estado().lineas.some((l) => Object.hasOwn(l, 'costo_unitario')), false);
  assert.equal(sin.almacen.estado().pedido.estado, 'confirmado');
});

test('E8 es idempotente y atómico: repetir no vuelve a leer ni escribir costos y un fallo posterior revierte también los costos', async () => {
  const m = montarConfirmacion();
  await m.servicio.confirmar('5', undefined, '1');
  const lecturas = m.almacen.llamadas.leerCostoProducto.length;
  const antes = JSON.stringify([...m.almacen.estado().lineas]);
  const repetida = await m.servicio.confirmar('5', undefined, '1');
  assert.deepEqual([repetida.idempotente, m.almacen.llamadas.leerCostoProducto.length, m.almacen.llamadas.fijarCostoDetalle.length, JSON.stringify([...m.almacen.estado().lineas])], [true, lecturas, 2, antes]);
  for (const operacion of ['crearHistorial', 'crearAuditoria', 'crearNotificaciones', 'crearMovimientos']) {
    const roto = montarConfirmacion({ fallos: { [operacion]: [new Error('fallo')] } });
    await assert.rejects(roto.servicio.confirmar('5', undefined, '1'));
    const estado = roto.almacen.estado();
    assert.deepEqual([estado.pedido.estado, estado.lineas.some((l) => Object.hasOwn(l, 'costo_unitario')), [...estado.inventarios]], ['pendiente', false, [['1', 10], ['2', 3]]], operacion);
  }
  const ajusteLeido = montarConfirmacion({ fallos: { leerCostoProducto: [new Error('SELECT secreto')] } });
  await assert.rejects(ajusteLeido.servicio.confirmar('5', undefined, '1'), (e) => e.estado === 503 && !e.message.includes('secreto'));
  assert.deepEqual([ajusteLeido.almacen.estado().pedido.estado, [...ajusteLeido.almacen.estado().inventarios]], ['pendiente', [['1', 10], ['2', 3]]]);
});

async function montarAdmin(t, { permisos = TODOS, fallos = {}, tarifas, productos } = {}) {
  const h = await hashes();
  const base = { telefono: null, fecha_nacimiento: '1990-01-01', created_at: new Date('2026-01-01T00:00:00.000Z'), updated_at: new Date('2026-01-01T00:00:00.000Z') };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin@example.test', password_hash: h.admin },
    { ...base, id_usuario: '7', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Siete', correo: 'titular@example.test', password_hash: h.usuario }
  ];
  let bd = { tarifas: tarifas ?? [{ id_tarifa_iva: '1', tarifa: '12.00', vigente_desde: '2026-01-01', descripcion: null }, { id_tarifa_iva: '2', tarifa: '15.00', vigente_desde: '2027-01-12', descripcion: 'IVA vigente' }], productos: productos ?? [{ id_producto: '10', costo_adquisicion: null, procedencia: null }, { id_producto: '11', costo_adquisicion: '5.00', procedencia: 'Local' }], auditorias: [] };
  let copia = null;
  let actual = null;
  let cola = Promise.resolve();
  const contadores = { bloqueos: 0, escrituras: 0, transacciones: 0 };
  const programado = (nombre) => { const pendientes = fallos[nombre]; if (Array.isArray(pendientes) && pendientes.length > 0) { const siguiente = pendientes.shift(); if (siguiente !== null) throw siguiente; } };
  const exigir = (tx) => { if (tx !== actual || copia === null) throw new Error('fuera-de-transaccion'); };
  const repositorio = {
    async listarTarifas() { programado('lectura'); return [...bd.tarifas].sort((a, b) => (a.vigente_desde < b.vigente_desde ? 1 : -1)); },
    async leerTarifaVigente(dia) { return [...bd.tarifas].filter((f) => f.vigente_desde <= dia).sort((a, b) => (a.vigente_desde < b.vigente_desde ? 1 : -1))[0] ?? null; },
    async crearTarifa({ tarifa, vigenteDesde, descripcion }, tx) {
      exigir(tx);
      programado('crearTarifa');
      if (copia.tarifas.some((f) => f.vigente_desde === vigenteDesde)) throw new ErrorIvaCostosRepository('duplicado');
      const id = String(copia.tarifas.length + 10);
      copia.tarifas.push({ id_tarifa_iva: id, tarifa, vigente_desde: vigenteDesde, descripcion });
      contadores.escrituras += 1;
      return id;
    },
    async bloquearProducto(id, tx) { exigir(tx); programado('bloqueo'); contadores.bloqueos += 1; const fila = copia.productos.find((p) => p.id_producto === id); return fila === undefined ? null : { ...fila }; },
    async actualizarCostoProducto({ idProducto, costo, procedencia }, tx) { exigir(tx); programado('actualizar'); const fila = copia.productos.find((p) => p.id_producto === idProducto); if (fila === undefined) return 0; Object.assign(fila, { costo_adquisicion: costo, procedencia }); contadores.escrituras += 1; return 1; }
  };
  async function enTransaccion(trabajo) {
    const anterior = cola;
    let liberar;
    cola = new Promise((resolver) => { liberar = resolver; });
    await anterior;
    contadores.transacciones += 1;
    actual = { id: contadores.transacciones };
    copia = structuredClone(bd);
    try {
      const resultado = await trabajo(actual);
      bd = copia;
      return resultado;
    } finally {
      actual = null;
      copia = null;
      liberar();
    }
  }
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '99' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => permisos },
    altas: { crearAuditoria: async (datos, tx) => { if (tx !== undefined && tx !== null && copia !== null) { if (['crear_tarifa_iva', 'actualizar_costo_producto'].includes(datos.accion)) programado('auditoria'); copia.auditorias.push(datos); } }, existeSesionCerrada: sinCierresDoble },
    listados: {},
    ivaCostos: repositorio
  };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion, almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (metodo, ruta, { token, cuerpo, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method: metodo, headers: { ...(cuerpo !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciar = async (ruta, correo, contrasena) => (await pedir('POST', ruta, { cuerpo: { correo, contrasena } })).cuerpo.token;
  return { pedir, contadores, estado: () => bd, cuentas, admin: () => iniciar('/api/admin/sesion', 'admin@example.test', CLAVE_ADMIN), usuario: () => iniciar('/api/usuarios/sesion', 'titular@example.test', CLAVE_USUARIO) };
}

const sinSesionAuditoria = (m) => m.estado().auditorias.filter((a) => ['crear_tarifa_iva', 'actualizar_costo_producto'].includes(a.accion));

test('administración de IVA y costos: sin repositorio las rutas no existen; 401 sin sesión, con token inválido o de Usuario, sin tocar datos', async (t) => {
  const sin = await montarAdmin(t);
  const rutas = [['GET', '/api/admin/iva/tarifas'], ['POST', '/api/admin/iva/tarifas', { tarifa: '15.00', vigente_desde: '2027-02-01' }], ['PATCH', '/api/admin/productos/10/costo', { costo_adquisicion: '1.00' }]];
  const usuario = await sin.usuario();
  const antes = JSON.stringify(sin.estado());
  for (const token of [undefined, 'a'.repeat(40), usuario]) for (const [metodo, ruta, cuerpo] of rutas) assert.deepEqual(resumen(await sin.pedir(metodo, ruta, { token, cuerpo })), error(401, 'sesion_no_valida'), `${metodo} ${ruta}`);
  assert.deepEqual([JSON.stringify(sin.estado()), sin.contadores.bloqueos], [antes, 0]);
});

test('GET /api/admin/iva/tarifas: permiso iva.tarifas.consultar, orden por vigente_desde descendente, sin caché y sin parámetros', async (t) => {
  const m = await montarAdmin(t);
  const token = await m.admin();
  const r = await m.pedir('GET', '/api/admin/iva/tarifas', { token });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo.datos.map((f) => [f.id_tarifa_iva, f.tarifa, f.vigente_desde, f.descripcion])], [200, 'no-store', [['2', '15.00', '2027-01-12', 'IVA vigente'], ['1', '12.00', '2026-01-01', null]]]);
  for (const consulta of ['?x=1', '?pagina=1', '?orden=asc']) assert.deepEqual(resumen(await m.pedir('GET', `/api/admin/iva/tarifas${consulta}`, { token })), error(400, 'entrada_invalida'), consulta);
  const sinPermiso = await montarAdmin(t, { permisos: TODOS.filter((p) => p !== PERMISOS_IVA_COSTOS.consultarTarifas) });
  assert.deepEqual(resumen(await sinPermiso.pedir('GET', '/api/admin/iva/tarifas', { token: await sinPermiso.admin() })), error(403, 'sin_permiso'));
  const roto = await montarAdmin(t, { fallos: { lectura: [new Error('SELECT secreto')] } });
  const caido = await roto.pedir('GET', '/api/admin/iva/tarifas', { token: await roto.admin() });
  assert.deepEqual([caido.estado, caido.cuerpo], [503, { error: 'no_disponible' }]);
});

test('POST /api/admin/iva/tarifas: cuerpo cerrado, tarifa decimal de 0 a 100 con hasta 2 decimales en texto, fecha AAAA-MM-DD y descripción de hasta 150; crea con auditoría sin descripción', async (t) => {
  const m = await montarAdmin(t);
  const token = await m.admin();
  const r = await m.pedir('POST', '/api/admin/iva/tarifas', { token, cuerpo: { tarifa: '5.5', vigente_desde: '2027-06-01', descripcion: '  Tarifa de prueba  ' } });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo], [201, 'no-store', { tarifa: { id_tarifa_iva: '12', tarifa: '5.50', vigente_desde: '2027-06-01', descripcion: 'Tarifa de prueba' } }]);
  const auditoria = sinSesionAuditoria(m);
  assert.equal(auditoria.length, 1);
  assert.deepEqual([auditoria[0].accion, auditoria[0].entidad, auditoria[0].id_registro, auditoria[0].id_usuario, auditoria[0].detalle], ['crear_tarifa_iva', 'tarifas_iva', '12', '1', { tarifa: '5.50', vigente_desde: '2027-06-01' }]);
  assert.equal(JSON.stringify(auditoria).includes('Tarifa de prueba'), false);
  for (const [tarifa, fecha] of [['0', '2027-07-01'], ['100', '2027-07-02'], ['100.00', '2027-07-03'], ['12.34', '2027-07-04']]) assert.equal((await m.pedir('POST', '/api/admin/iva/tarifas', { token, cuerpo: { tarifa, vigente_desde: fecha } })).estado, 201, tarifa);
  assert.equal((await m.pedir('POST', '/api/admin/iva/tarifas', { token, cuerpo: { tarifa: '15', vigente_desde: '2027-07-05', descripcion: null } })).cuerpo.tarifa.descripcion, null);
  assert.equal((await m.pedir('POST', '/api/admin/iva/tarifas', { token, cuerpo: { tarifa: '15', vigente_desde: '2027-07-06', descripcion: 'a'.repeat(150) } })).estado, 201);
});

test('POST /api/admin/iva/tarifas rechaza entradas inválidas con 400 antes del permiso y sin escribir: formatos, rangos, campos ajenos, fechas imposibles y descripciones inválidas', async (t) => {
  const m = await montarAdmin(t, { permisos: [...PERMISOS_CARGA] });
  const token = await m.admin();
  const fecha = '2027-08-01';
  const invalidos = [undefined, [], 'x', null, {}, { tarifa: '15.00' }, { vigente_desde: fecha }, { tarifa: 15, vigente_desde: fecha }, { tarifa: null, vigente_desde: fecha }, { tarifa: '', vigente_desde: fecha }, { tarifa: ' 15', vigente_desde: fecha }, { tarifa: '15,00', vigente_desde: fecha }, { tarifa: '1e1', vigente_desde: fecha }, { tarifa: '-1', vigente_desde: fecha }, { tarifa: '+1', vigente_desde: fecha }, { tarifa: '015', vigente_desde: fecha }, { tarifa: '15.', vigente_desde: fecha }, { tarifa: '.5', vigente_desde: fecha }, { tarifa: '15.001', vigente_desde: fecha }, { tarifa: '100.01', vigente_desde: fecha }, { tarifa: '101', vigente_desde: fecha }, { tarifa: '1000', vigente_desde: fecha }, { tarifa: ['15'], vigente_desde: fecha },
    { tarifa: '15', vigente_desde: '2027-02-30' }, { tarifa: '15', vigente_desde: '2027-1-1' }, { tarifa: '15', vigente_desde: '2027-13-01' }, { tarifa: '15', vigente_desde: '01-01-2027' }, { tarifa: '15', vigente_desde: 'ayer' }, { tarifa: '15', vigente_desde: 20270101 }, { tarifa: '15', vigente_desde: null }, { tarifa: '15', vigente_desde: '1999-12-31' }, { tarifa: '15', vigente_desde: '2027-08-01T00:00:00Z' },
    { tarifa: '15', vigente_desde: fecha, descripcion: '' }, { tarifa: '15', vigente_desde: fecha, descripcion: '   ' }, { tarifa: '15', vigente_desde: fecha, descripcion: 'a'.repeat(151) }, { tarifa: '15', vigente_desde: fecha, descripcion: 'a\nb' }, { tarifa: '15', vigente_desde: fecha, descripcion: 5 },
    { tarifa: '15', vigente_desde: fecha, id_tarifa_iva: '9' }, { tarifa: '15', vigente_desde: fecha, id_usuario: '1' }, { tarifa: '15', vigente_desde: fecha, creada_en: fecha }];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await m.pedir('POST', '/api/admin/iva/tarifas', { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await m.pedir('POST', '/api/admin/iva/tarifas', { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.equal((await m.pedir('POST', '/api/admin/iva/tarifas', { token, cuerpo: { tarifa: '15', vigente_desde: fecha, descripcion: 'x'.repeat(3000) } })).estado, 413);
  assert.deepEqual([m.estado().tarifas.length, sinSesionAuditoria(m).length, m.contadores.escrituras], [2, 0, 0]);
  assert.deepEqual(resumen(await m.pedir('POST', '/api/admin/iva/tarifas', { token, cuerpo: { tarifa: '15', vigente_desde: fecha } })), error(403, 'sin_permiso'));
});

test('POST /api/admin/iva/tarifas: vigente_desde repetida da 409 tarifa_duplicada sin auditar; las tarifas existentes no se editan ni se borran; fallos y auditoría revierten todo', async (t) => {
  const m = await montarAdmin(t);
  const token = await m.admin();
  assert.deepEqual(resumen(await m.pedir('POST', '/api/admin/iva/tarifas', { token, cuerpo: { tarifa: '14', vigente_desde: '2027-01-12' } })), error(409, 'tarifa_duplicada'));
  assert.deepEqual([m.estado().tarifas.length, sinSesionAuditoria(m).length, m.estado().tarifas.find((f) => f.vigente_desde === '2027-01-12').tarifa], [2, 0, '15.00']);
  for (const [metodo, ruta] of [['PUT', '/api/admin/iva/tarifas/2'], ['PATCH', '/api/admin/iva/tarifas/2'], ['DELETE', '/api/admin/iva/tarifas/2'], ['PATCH', '/api/admin/iva/tarifas'], ['DELETE', '/api/admin/iva/tarifas'], ['PUT', '/api/admin/iva/tarifas']]) assert.equal((await m.pedir(metodo, ruta, { token, cuerpo: { tarifa: '1' } })).estado, 404, `${metodo} ${ruta}`);
  const sinAuditoria = await montarAdmin(t, { fallos: { auditoria: [new Error('auditoria caida')] } });
  const fallo = await sinAuditoria.pedir('POST', '/api/admin/iva/tarifas', { token: await sinAuditoria.admin(), cuerpo: { tarifa: '15', vigente_desde: '2027-09-01' } });
  assert.deepEqual([fallo.estado, fallo.cuerpo, sinAuditoria.estado().tarifas.length], [503, { error: 'no_disponible' }, 2]);
  const reintenta = await montarAdmin(t, { fallos: { crearTarifa: [Object.assign(new Error('x'), { original: { errno: 1213 } }), Object.assign(new Error('x'), { original: { errno: 1205 } })] } });
  assert.equal((await reintenta.pedir('POST', '/api/admin/iva/tarifas', { token: await reintenta.admin(), cuerpo: { tarifa: '15', vigente_desde: '2027-09-01' } })).estado, 201);
  assert.equal(reintenta.estado().tarifas.length, 3);
  const agota = await montarAdmin(t, { fallos: { crearTarifa: [1213, 1205, 1213].map((errno) => Object.assign(new Error('x'), { original: { errno } })) } });
  assert.deepEqual(resumen(await agota.pedir('POST', '/api/admin/iva/tarifas', { token: await agota.admin(), cuerpo: { tarifa: '15', vigente_desde: '2027-09-01' } })), error(503, 'conflicto_concurrencia'));
  assert.equal(agota.estado().tarifas.length, 2);
});

test('PATCH /api/admin/productos/:id/costo: costo decimal no negativo con hasta 2 decimales, procedencia opcional; transacción con bloqueo, auditoría con costo anterior y nuevo y nada más', async (t) => {
  const m = await montarAdmin(t);
  const token = await m.admin();
  const r = await m.pedir('PATCH', '/api/admin/productos/10/costo', { token, cuerpo: { costo_adquisicion: '7.5', procedencia: 'Importado' } });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo], [200, 'no-store', { cambio: true, producto: { id_producto: '10', costo_adquisicion: '7.50', procedencia: 'Importado' } }]);
  assert.deepEqual([m.estado().productos[0], m.contadores.bloqueos], [{ id_producto: '10', costo_adquisicion: '7.50', procedencia: 'Importado' }, 1]);
  const auditoria = sinSesionAuditoria(m);
  assert.deepEqual([auditoria.length, auditoria[0].accion, auditoria[0].entidad, auditoria[0].id_registro, auditoria[0].id_usuario, auditoria[0].detalle], [1, 'actualizar_costo_producto', 'productos', '10', '1', { costo_anterior: null, costo_nuevo: '7.50' }]);
  assert.equal(JSON.stringify(auditoria).includes('Importado'), false);
  const segundo = await m.pedir('PATCH', '/api/admin/productos/11/costo', { token, cuerpo: { costo_adquisicion: '0' } });
  assert.deepEqual([segundo.cuerpo.producto, m.estado().productos[1], sinSesionAuditoria(m)[1].detalle], [{ id_producto: '11', costo_adquisicion: '0.00', procedencia: 'Local' }, { id_producto: '11', costo_adquisicion: '0.00', procedencia: 'Local' }, { costo_anterior: '5.00', costo_nuevo: '0.00' }]);
  const limpia = await m.pedir('PATCH', '/api/admin/productos/11/costo', { token, cuerpo: { costo_adquisicion: '0.00', procedencia: null } });
  assert.deepEqual([limpia.cuerpo.cambio, limpia.cuerpo.producto.procedencia, m.estado().productos[1].procedencia], [true, null, null]);
});

test('PATCH de costo sin cambios reales responde 200 cambio:false sin escribir ni auditar; 404 si el producto no existe', async (t) => {
  const m = await montarAdmin(t);
  const token = await m.admin();
  const iguales = await m.pedir('PATCH', '/api/admin/productos/11/costo', { token, cuerpo: { costo_adquisicion: '5', procedencia: 'Local' } });
  assert.deepEqual([iguales.estado, iguales.cuerpo.cambio, m.contadores.escrituras, sinSesionAuditoria(m).length], [200, false, 0, 0]);
  const sinProcedencia = await m.pedir('PATCH', '/api/admin/productos/11/costo', { token, cuerpo: { costo_adquisicion: '5.00' } });
  assert.deepEqual([sinProcedencia.cuerpo.cambio, sinProcedencia.cuerpo.producto.procedencia, m.contadores.escrituras], [false, 'Local', 0]);
  for (const id of ['99', '12345678901234567']) assert.deepEqual(resumen(await m.pedir('PATCH', `/api/admin/productos/${id}/costo`, { token, cuerpo: { costo_adquisicion: '1.00' } })), error(404, 'no_encontrado'), id);
  assert.deepEqual([m.contadores.escrituras, sinSesionAuditoria(m).length], [0, 0]);
});

test('PATCH de costo: valida antes del permiso (400), exige productos.costo.modificar (403) y rechaza costos negativos, con más decimales, no textuales o campos ajenos', async (t) => {
  const m = await montarAdmin(t, { permisos: [...PERMISOS_CARGA] });
  const token = await m.admin();
  const invalidos = [undefined, [], 'x', null, {}, { procedencia: 'x' }, { costo_adquisicion: 5 }, { costo_adquisicion: null }, { costo_adquisicion: '' }, { costo_adquisicion: '-1' }, { costo_adquisicion: '-0.01' }, { costo_adquisicion: '5.001' }, { costo_adquisicion: '5,00' }, { costo_adquisicion: '1e2' }, { costo_adquisicion: ' 5' }, { costo_adquisicion: '12345678901' }, { costo_adquisicion: '.5' }, { costo_adquisicion: '5.' }, { costo_adquisicion: '5', procedencia: '' }, { costo_adquisicion: '5', procedencia: '   ' }, { costo_adquisicion: '5', procedencia: 'a'.repeat(101) }, { costo_adquisicion: '5', procedencia: 'a\nb' }, { costo_adquisicion: '5', procedencia: 5 }, { costo_adquisicion: '5', precio: '9.00' }, { costo_adquisicion: '5', activo: false }, { costo_adquisicion: '5', id_producto: '11' }];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await m.pedir('PATCH', '/api/admin/productos/10/costo', { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  for (const id of ['abc', '0', '01', '-1', '1.5']) assert.deepEqual(resumen(await m.pedir('PATCH', `/api/admin/productos/${id}/costo`, { token, cuerpo: { costo_adquisicion: '1' } })), error(400, 'entrada_invalida'), id);
  assert.deepEqual(resumen(await m.pedir('PATCH', '/api/admin/productos/10/costo', { token, cuerpo: { costo_adquisicion: '1' } })), error(403, 'sin_permiso'));
  assert.deepEqual([m.contadores.bloqueos, m.contadores.escrituras, JSON.stringify(m.estado().productos)], [0, 0, JSON.stringify([{ id_producto: '10', costo_adquisicion: null, procedencia: null }, { id_producto: '11', costo_adquisicion: '5.00', procedencia: 'Local' }])]);
});

test('PATCH de costo: fallos de actualización o auditoría revierten, los interbloqueos se reintentan y el producto permanece intacto', async (t) => {
  const roto = await montarAdmin(t, { fallos: { auditoria: [new Error('auditoria caida')] } });
  const r = await roto.pedir('PATCH', '/api/admin/productos/10/costo', { token: await roto.admin(), cuerpo: { costo_adquisicion: '3.00' } });
  assert.deepEqual([r.estado, r.cuerpo, roto.estado().productos[0].costo_adquisicion], [503, { error: 'no_disponible' }, null]);
  const interbloqueo = await montarAdmin(t, { fallos: { bloqueo: [Object.assign(new Error('x'), { original: { errno: 1213 } })] } });
  assert.deepEqual((await interbloqueo.pedir('PATCH', '/api/admin/productos/10/costo', { token: await interbloqueo.admin(), cuerpo: { costo_adquisicion: '3.00' } })).cuerpo.cambio, true);
  const agota = await montarAdmin(t, { fallos: { bloqueo: [1213, 1205, 1213].map((errno) => Object.assign(new Error('x'), { original: { errno } })) } });
  assert.deepEqual(resumen(await agota.pedir('PATCH', '/api/admin/productos/10/costo', { token: await agota.admin(), cuerpo: { costo_adquisicion: '3.00' } })), error(503, 'conflicto_concurrencia'));
  assert.equal(agota.estado().productos[0].costo_adquisicion, null);
  const simultaneas = await montarAdmin(t);
  const token = await simultaneas.admin();
  const dos = await Promise.all(['3.00', '4.00'].map((costo) => simultaneas.pedir('PATCH', '/api/admin/productos/10/costo', { token, cuerpo: { costo_adquisicion: costo } })));
  assert.deepEqual([dos.map((x) => x.estado), sinSesionAuditoria(simultaneas).map((a) => [a.detalle.costo_anterior, a.detalle.costo_nuevo])], [[200, 200], [[null, '3.00'], ['3.00', '4.00']]]);
});

test('el costo nunca aparece en respuestas públicas ni de cliente: catálogo público, pedidos del titular y registro de pedidos', async () => {
  const fila = { id_producto: '9', nombre: 'P', descripcion: 'd', marca: 'm', presentacion: 'x', precio: '3.50', imagen_url: null, id_categoria: '1', categoria: 'C', stock_actual: 4, costo_adquisicion: '1.25', procedencia: 'Interna', costo_unitario: '1.25', iva_tarifa: '15.00', iva_monto: '0.46' };
  const publico = await crearCatalogoPublicoRepository({ sequelize: { query: async () => [fila] } }).leerProducto('9');
  assert.equal(/costo|procedencia|iva/.test(JSON.stringify(publico)), false);
  const { repositorio } = crearRepositorioConsulta();
  const sucio = { ...repositorio, leerDetalles: async (id) => (await repositorio.leerDetalles(id)).map((linea) => ({ ...linea, costo_unitario: '1.25', iva_tarifa: '15.00', iva_monto: '0.46', costo_adquisicion: '1.25' })), leerPedido: async (datos) => { const p = await repositorio.leerPedido(datos); return p === null ? null : { ...p, costo_unitario: '1.25' }; } };
  const detalle = await crearPedidoConsultaService({ repositorio: sucio }).detallePropio('1', '7', undefined);
  assert.equal(/costo_unitario|costo_adquisicion|iva_/.test(JSON.stringify(detalle)), false);
  const lista = await crearPedidoConsultaService({ repositorio: sucio }).listarPropios(undefined, '7');
  assert.equal(/costo_unitario|costo_adquisicion|iva_/.test(JSON.stringify(lista)), false);
  const m = montarPedido();
  assert.equal(/costo_unitario|costo_adquisicion|iva/.test(JSON.stringify(await registrar(m))), false);
  for (const ruta of ['../src/repositories/catalogoRepository.js', '../src/repositories/catalogoPublicoRepository.js', '../src/repositories/pedidoConsultaRepository.js', '../src/services/catalogoPublicoService.js', '../src/services/catalogoService.js', '../src/services/catalogoExistenciasService.js', '../src/services/pedidoConsultaService.js', '../src/controllers/catalogoPublicoController.js', '../src/controllers/pedidoConsultaController.js', '../src/repositories/existenciasRepository.js']) assert.equal(/costo_adquisicion|costo_unitario|iva_tarifa|iva_monto|procedencia/.test(await leer(ruta)), false, ruta);
});

test('servicio y repositorio de IVA y costos: dependencias, consultas con parámetros enlazados, bloqueo FOR UPDATE y errores clasificados sin SQL', async () => {
  assert.throws(() => crearIvaCostosService({}), TypeError);
  assert.throws(() => crearIvaCostosRepository({}), TypeError);
  const llamadas = [];
  const sequelize = { query: async (sql, opciones) => { llamadas.push([sql, opciones]); if (sql.startsWith('INSERT')) return [77, 1]; if (sql.startsWith('UPDATE')) return 1; if (sql.includes('FROM productos')) return [{ id_producto: 10, costo_adquisicion: '5.5', procedencia: 'X' }]; return [{ id_tarifa_iva: 3, tarifa: '15', vigente_desde: '2027-01-12', descripcion: null }]; } };
  const repo = crearIvaCostosRepository({ sequelize });
  const t = { id: 1 };
  const fecha = new Date('2027-01-12T20:00:00.000Z');
  assert.deepEqual(await repo.leerTarifaVigente('2027-01-12', t), { id_tarifa_iva: '3', tarifa: '15.00', vigente_desde: '2027-01-12', descripcion: null });
  assert.match(llamadas[0][0], /WHERE vigente_desde <= \$dia ORDER BY vigente_desde DESC LIMIT 1$/);
  assert.deepEqual([llamadas[0][1].bind, llamadas[0][1].transaction === t], [{ dia: '2027-01-12' }, true]);
  assert.equal(await repo.crearTarifa({ tarifa: '15.00', vigenteDesde: '2027-01-12', descripcion: null, fecha }, t), '77');
  assert.match(llamadas[1][0], /^INSERT INTO tarifas_iva \(tarifa, vigente_desde, descripcion, created_at, updated_at\) VALUES \(\$tarifa, \$vigenteDesde, \$descripcion, \$fecha, \$fecha\)$/);
  assert.deepEqual(await repo.bloquearProducto('10', t), { id_producto: '10', costo_adquisicion: '5.50', procedencia: 'X' });
  assert.match(llamadas[2][0], /FOR UPDATE$/);
  assert.equal(await repo.actualizarCostoProducto({ idProducto: '10', costo: '5.50', procedencia: null, fecha }, t), 1);
  assert.match(llamadas[3][0], /^UPDATE productos SET costo_adquisicion = \$costo, procedencia = \$procedencia, updated_at = \$fecha WHERE id_producto = CAST\(\$idProducto AS SIGNED\)$/);
  for (const [sql] of llamadas) assert.equal(/2027|'10'|5\.50/.test(sql), false, sql);
  await repo.listarTarifas();
  assert.match(llamadas.at(-1)[0], /ORDER BY vigente_desde DESC LIMIT 500$/);
  await assert.rejects(repo.leerTarifaVigente('2027-02-30'), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.bloquearProducto('10'), { codigo: 'transaccion_requerida' });
  await assert.rejects(repo.bloquearProducto('010', t), { codigo: 'entrada_invalida' });
  for (const entrada of [{ tarifa: '15', vigenteDesde: '2027-13-01', descripcion: null }, { tarifa: 'x', vigenteDesde: '2027-01-01', descripcion: null }, { tarifa: '15', vigenteDesde: '2027-01-01', descripcion: 5 }]) await assert.rejects(repo.crearTarifa({ ...entrada, fecha }, t), { codigo: 'entrada_invalida' });
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo'], [1062, 'duplicado']]) await assert.rejects(crearIvaCostosRepository({ sequelize: { query: async () => { throw Object.assign(new Error('INSERT secreto'), { original: { errno } }); } } }).crearTarifa({ tarifa: '15', vigenteDesde: '2027-01-01', descripcion: null, fecha }, t), (e) => e.codigo === codigo && !e.message.includes('secreto'));
  await assert.rejects(crearIvaCostosRepository({ sequelize: { query: async () => { throw Object.assign(new Error('x'), { original: { errno: 1062 } }); } } }).actualizarCostoProducto({ idProducto: '1', costo: '1.00', procedencia: null, fecha }, t), { codigo: 'escritura_fallida' });
});
