import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { crearReportesRepository } from '../src/repositories/reportesRepository.js';
import { ErrorAdministracion } from '../src/services/administracionService.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { PERMISOS_REPORTES, REPORTES_EXPORTABLES, crearReportesService } from '../src/services/reportesService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { crearRepositorioReportesVentas, datosVentasReportes } from './dobles/reportesVentasDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, leerHashDoble, sinCierresDoble } from './dobles/revocacionDobles.js';

const CLAVE = 'clave-ficticia-de-prueba';
const BASE = '/api/admin/reportes';
const ENERO = 'desde=2027-01-01&hasta=2027-02-01';
const TODOS = [...PERMISOS_CARGA, PERMISOS_REPORTES.dashboard, PERMISOS_REPORTES.reportes, PERMISOS_REPORTES.exportar];
const NUEVOS = ['ventas', 'productos-vendidos', 'utilidades', 'iva', 'perdidas', 'domicilios'];
const BOM = '﻿';

async function montar(t, { conServicio = true, permisos = TODOS, fallos = {}, datos = datosVentasReportes(), fallaAuditoria = false } = {}) {
  const auditorias = [];
  const password_hash = await generarHash(CLAVE);
  const cuentas = [
    { id_usuario: '1', rol: 'Administrador', estado: 'activo', correo: 'admin@example.test', password_hash },
    { id_usuario: '2', rol: 'Usuario', estado: 'activo', correo: 'usuario@example.test', password_hash }
  ];
  const doble = crearRepositorioReportesVentas({ datos, fallos });
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: async () => permisos },
    altas: { crearAuditoria: async (datos) => { if (datos?.accion !== 'exportar_reporte') return; if (fallaAuditoria) throw new Error('INSERT secreto-interno'); auditorias.push(datos); }, existeSesionCerrada: sinCierresDoble },
    listados: {},
    ...(conServicio ? { reportes: doble.repositorio } : {})
  };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: (trabajo) => trabajo({}), almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const url = (ruta) => `http://127.0.0.1:${servidor.address().port}${ruta}`;
  const pedir = async (ruta, token, metodo = 'GET') => {
    const r = await fetch(url(ruta), { method: metodo, headers: token ? { Authorization: `Bearer ${token}` } : {} });
    const bytes = Buffer.from(await r.arrayBuffer());
    const crudo = bytes.toString('utf8');
    const esCsv = (r.headers.get('content-type') ?? '').startsWith('text/csv');
    return { estado: r.status, cabeceras: r.headers, cuerpo: !esCsv && crudo ? JSON.parse(crudo) : null, texto: crudo.replace(BOM, ''), bytes };
  };
  const iniciar = async (ruta, correo) => (await (await fetch(url(ruta), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ correo, contrasena: CLAVE }) })).json()).token;
  return { pedir, doble, auditorias, sesionAdmin: () => iniciar('/api/admin/sesion', 'admin@example.test'), sesionUsuario: () => iniciar('/api/usuarios/sesion', 'usuario@example.test') };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const sinAgregar = (doble) => doble.llamadas.length;

const TOTALES_ENERO = { cantidad_ventas: 5, total_vendido: '26.75', base: '20.69', iva: '3.06', base_valorada: '19.17', costo: '10.70', utilidad_bruta: '8.47', lineas_sin_costo: 1, lineas_sin_iva: 1 };

test('sin repositorios.reportes las seis rutas nuevas y sus exportaciones no existen', async (t) => {
  const m = await montar(t, { conServicio: false });
  const token = await m.sesionAdmin();
  for (const ruta of NUEVOS) {
    assert.deepEqual(resumen(await m.pedir(`${BASE}/${ruta}`, token)), error(404, 'no_encontrado'), ruta);
    assert.deepEqual(resumen(await m.pedir(`${BASE}/${ruta}/exportacion?formato=csv`, token)), error(404, 'no_encontrado'), ruta);
  }
});

test('solo GET, Bearer de Administrador y permisos: 401 sin sesión, 403 sin reportes.consultar, 400 antes del permiso y nada se consulta', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const usuario = await m.sesionUsuario();
  for (const ruta of NUEVOS) {
    for (const credencial of [undefined, 'a'.repeat(40), usuario]) assert.deepEqual(resumen(await m.pedir(`${BASE}/${ruta}`, credencial)), error(401, 'sesion_no_valida'), ruta);
    for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await m.pedir(`${BASE}/${ruta}`, token, metodo)).estado, 404, `${metodo} ${ruta}`);
  }
  assert.equal(sinAgregar(m.doble), 0);
  const sinPermiso = await montar(t, { permisos: TODOS.filter((p) => p !== PERMISOS_REPORTES.reportes) });
  const tokenSin = await sinPermiso.sesionAdmin();
  for (const ruta of NUEVOS) {
    assert.deepEqual(resumen(await sinPermiso.pedir(`${BASE}/${ruta}`, tokenSin)), error(403, 'sin_permiso'), ruta);
    assert.deepEqual(resumen(await sinPermiso.pedir(`${BASE}/${ruta}?otro=1`, tokenSin)), error(400, 'entrada_invalida'), ruta);
    assert.deepEqual(resumen(await sinPermiso.pedir(`${BASE}/${ruta}/exportacion?formato=csv`, tokenSin)), error(403, 'sin_permiso'), ruta);
  }
  assert.equal(sinAgregar(sinPermiso.doble), 0);
  const sinExportar = await montar(t, { permisos: TODOS.filter((p) => p !== PERMISOS_REPORTES.exportar) });
  const tokenExportar = await sinExportar.sesionAdmin();
  for (const ruta of NUEVOS) assert.deepEqual(resumen(await sinExportar.pedir(`${BASE}/${ruta}/exportacion?formato=csv&${ruta === 'domicilios' ? 'mes=2027-01' : ENERO}`, tokenExportar)), error(403, 'sin_permiso'), ruta);
  assert.equal(sinAgregar(sinExportar.doble), 0);
});

test('parámetros inválidos dan 400 sin eco y sin consultar: fechas, períodos de más de 366 días, agrupación, orden, límite, mes, repetidos, extras e inyección', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const invalidos = [
    ['ventas', 'desde=2027-01-01'], ['ventas', 'hasta=2027-02-01'], ['ventas', 'desde=2027-02-30&hasta=2027-03-01'], ['ventas', 'desde=2027-02-01&hasta=2027-02-01'], ['ventas', 'desde=2027-03-01&hasta=2027-02-01'], ['ventas', 'desde=2026-01-01&hasta=2027-01-03'],
    ['ventas', `${ENERO}&agrupacion=anio`], ['ventas', `${ENERO}&agrupacion=Dia`], ['ventas', `${ENERO}&agrupacion=dia&agrupacion=mes`], ['ventas', `${ENERO}&agrupar=dia`], ['ventas', `${ENERO}&x=1`],
    ['productos-vendidos', `${ENERO}&orden=otro`], ['productos-vendidos', `${ENERO}&limite=0`], ['productos-vendidos', `${ENERO}&limite=51`], ['productos-vendidos', `${ENERO}&limite=abc`], ['productos-vendidos', `${ENERO}&limite=-1`], ['productos-vendidos', `${ENERO}&limite=1.5`],
    ['utilidades', `${ENERO}&agrupacion=hora`], ['utilidades', `${ENERO}&limite=51`], ['iva', `${ENERO}&agrupacion=dia`], ['perdidas', `${ENERO}&producto=1`],
    ['domicilios', 'mes=2027-13'], ['domicilios', 'mes=2027-2'], ['domicilios', 'mes=2027-01-01'], ['domicilios', 'mes=1999-12'], ['domicilios', 'mes=2027-01&mes=2027-02'], ['domicilios', ENERO],
    ['ventas', "desde=2027-01-01'; DROP TABLE ventas;--&hasta=2027-02-01"], ['domicilios', "mes=2027-01' OR '1'='1"]
  ];
  for (const [ruta, consulta] of invalidos) {
    const r = await m.pedir(`${BASE}/${ruta}?${consulta}`, token);
    assert.deepEqual(resumen(r), error(400, 'entrada_invalida'), `${ruta}?${consulta}`);
    assert.equal(JSON.stringify(r.cuerpo).includes('DROP'), false);
  }
  assert.equal((await m.pedir(`${BASE}/ventas?desde=2026-01-01&hasta=2027-01-02`, token)).estado, 200);
  assert.equal(sinAgregar(m.doble), 4);
});

test('ejemplo de referencia: venta de 1.75 con IVA del 15 % y costo 0.80 da base 1.52, IVA 0.23 y utilidad bruta 0.72', async (t) => {
  const m = await montar(t);
  const r = await m.pedir(`${BASE}/ventas?desde=2027-01-04&hasta=2027-01-05&agrupacion=dia`, await m.sesionAdmin());
  assert.equal(r.estado, 200);
  assert.deepEqual(r.cuerpo.datos, [{ periodo: '2027-01-04', cantidad_ventas: 1, total_vendido: '1.75', base: '1.52', iva: '0.23', base_valorada: '1.52', costo: '0.80', utilidad_bruta: '0.72', lineas_sin_costo: 0, lineas_sin_iva: 0 }]);
  assert.deepEqual([r.cuerpo.totales.base, r.cuerpo.totales.costo, r.cuerpo.totales.utilidad_bruta], ['1.52', '0.80', '0.72']);
});

test('ventas del período: totales con IVA, base, IVA, costo y utilidad; líneas sin costo y sin IVA informadas aparte y fuera de la utilidad; anuladas y fechas fuera del período excluidas', async (t) => {
  const m = await montar(t);
  const r = await m.pedir(`${BASE}/ventas?${ENERO}&agrupacion=mes`, await m.sesionAdmin());
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(r.cuerpo.totales, TOTALES_ENERO);
  assert.deepEqual(r.cuerpo.datos, [{ periodo: '2027-01', ...TOTALES_ENERO }]);
  assert.deepEqual([r.cuerpo.agrupacion, r.cuerpo.periodo, r.cuerpo.zona], ['mes', { desde: '2027-01-01', hasta: '2027-02-01' }, 'America/Guayaquil']);
  assert.equal(Number.isNaN(Date.parse(r.cuerpo.actualizado_en)), false);
  assert.equal(r.cuerpo.totales.base_valorada, '19.17');
  assert.equal(BigInt('1917') - BigInt('1070'), BigInt('847'));
});

test('canal local frente a digital y método efectivo frente a banca móvil, con los mismos criterios y sumando el total', async (t) => {
  const m = await montar(t);
  const r = await m.pedir(`${BASE}/ventas?${ENERO}`, await m.sesionAdmin());
  assert.deepEqual(r.cuerpo.por_canal, [
    { canal: 'local', cantidad_ventas: 2, total_vendido: '15.25', base: '13.26', iva: '1.99', base_valorada: '13.26', costo: '8.40', utilidad_bruta: '4.86', lineas_sin_costo: 0, lineas_sin_iva: 0 },
    { canal: 'digital', cantidad_ventas: 3, total_vendido: '11.50', base: '7.43', iva: '1.07', base_valorada: '5.91', costo: '2.30', utilidad_bruta: '3.61', lineas_sin_costo: 1, lineas_sin_iva: 1 }
  ]);
  assert.deepEqual(r.cuerpo.por_metodo_pago, [
    { metodo: 'efectivo', cantidad_ventas: 4, total_vendido: '22.00', base: '19.17', iva: '2.83', base_valorada: '19.17', costo: '10.70', utilidad_bruta: '8.47', lineas_sin_costo: 0, lineas_sin_iva: 0 },
    { metodo: 'banca_movil', cantidad_ventas: 1, total_vendido: '4.75', base: '1.52', iva: '0.23', base_valorada: '0.00', costo: '0.00', utilidad_bruta: '0.00', lineas_sin_costo: 1, lineas_sin_iva: 1 }
  ]);
  assert.equal(JSON.stringify(r.cuerpo).includes('5.00') && r.cuerpo.totales.total_vendido === '26.75', true);
});

test('el domicilio no entra en el total vendido ni en la utilidad de productos aunque la venta del pedido lo incluya', async (t) => {
  const m = await montar(t);
  const r = await m.pedir(`${BASE}/ventas?desde=2027-01-06&hasta=2027-01-07&agrupacion=dia`, await m.sesionAdmin());
  assert.deepEqual([r.cuerpo.totales.cantidad_ventas, r.cuerpo.totales.total_vendido, r.cuerpo.totales.base, r.cuerpo.totales.base_valorada, r.cuerpo.totales.utilidad_bruta, r.cuerpo.totales.lineas_sin_costo, r.cuerpo.totales.lineas_sin_iva], [1, '4.75', '1.52', '0.00', '0.00', 1, 1]);
});

test('agrupaciones por día, semana (lunes) y mes en hora de Ecuador y límites del período [desde, hasta) sin incluir el instante anterior ni el posterior', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const dias = await m.pedir(`${BASE}/ventas?${ENERO}&agrupacion=dia`, token);
  assert.deepEqual(dias.cuerpo.datos.map((d) => [d.periodo, d.cantidad_ventas, d.utilidad_bruta]), [['2027-01-04', 1, '0.72'], ['2027-01-05', 1, '4.14'], ['2027-01-06', 1, '0.00'], ['2027-01-12', 1, '2.85'], ['2027-01-31', 1, '0.76']]);
  const semanas = await m.pedir(`${BASE}/ventas?${ENERO}&agrupacion=semana`, token);
  assert.deepEqual(semanas.cuerpo.datos.map((d) => [d.periodo, d.cantidad_ventas, d.total_vendido, d.utilidad_bruta]), [['2027-01-04', 3, '20.00', '4.86'], ['2027-01-11', 1, '5.00', '2.85'], ['2027-01-25', 1, '1.75', '0.76']]);
  assert.deepEqual((await m.pedir(`${BASE}/ventas?${ENERO}`, token)).cuerpo.agrupacion, 'dia');
  const bordeInicio = await m.pedir(`${BASE}/ventas?desde=2027-01-01&hasta=2027-01-02&agrupacion=dia`, token);
  assert.deepEqual([bordeInicio.cuerpo.totales.cantidad_ventas, m.doble.llamadas.at(-1).argumentos[0].inicio.toISOString(), m.doble.llamadas.at(-1).argumentos[0].fin.toISOString()], [0, '2027-01-01T05:00:00.000Z', '2027-01-02T05:00:00.000Z']);
  const febrero = await m.pedir(`${BASE}/ventas?desde=2027-02-01&hasta=2027-03-01&agrupacion=mes`, token);
  assert.deepEqual(febrero.cuerpo.datos.map((d) => [d.periodo, d.cantidad_ventas]), [['2027-02', 2]]);
  const diciembre = await m.pedir(`${BASE}/ventas?desde=2026-12-01&hasta=2027-01-01&agrupacion=mes`, token);
  assert.deepEqual([diciembre.cuerpo.datos.map((d) => [d.periodo, d.cantidad_ventas, d.total_vendido]), diciembre.cuerpo.totales.cantidad_ventas], [[['2026-12', 1, '1.75']], 1]);
  const finDeAnio = await m.pedir(`${BASE}/ventas?desde=2027-01-01&hasta=2027-01-02&agrupacion=dia`, token);
  assert.equal(finDeAnio.cuerpo.totales.cantidad_ventas, 0);
});

test('período sin datos: ceros, listas vacías y CSV solo con encabezados', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const vacio = await m.pedir(`${BASE}/ventas?desde=2025-01-01&hasta=2025-02-01`, token);
  assert.deepEqual(vacio.cuerpo.datos, []);
  assert.deepEqual(vacio.cuerpo.totales, { cantidad_ventas: 0, total_vendido: '0.00', base: '0.00', iva: '0.00', base_valorada: '0.00', costo: '0.00', utilidad_bruta: '0.00', lineas_sin_costo: 0, lineas_sin_iva: 0 });
  assert.deepEqual(vacio.cuerpo.por_canal.map((c) => [c.canal, c.cantidad_ventas]), [['local', 0], ['digital', 0]]);
  assert.deepEqual((await m.pedir(`${BASE}/iva?desde=2025-01-01&hasta=2025-02-01`, token)).cuerpo.datos, []);
  assert.deepEqual((await m.pedir(`${BASE}/perdidas?desde=2025-01-01&hasta=2025-02-01`, token)).cuerpo.totales, { registros: 0, unidades: 0, valor_perdida: '0.00' });
  const csv = await m.pedir(`${BASE}/ventas/exportacion?formato=csv&desde=2025-01-01&hasta=2025-02-01`, token);
  assert.deepEqual([csv.estado, csv.texto], [200, 'periodo,cantidad_ventas,total_vendido,base,iva,base_valorada,costo,utilidad_bruta,lineas_sin_costo,lineas_sin_iva\r\n']);
});

test('productos vendidos: más vendidos y menos vendidos por unidades con desempate por id, límite de 1 a 50, productos activos sin ventas con 0 unidades y utilidad por unidad', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const mas = await m.pedir(`${BASE}/productos-vendidos?${ENERO}`, token);
  assert.deepEqual(mas.cuerpo.orden, 'mas');
  assert.deepEqual(mas.cuerpo.datos, [
    { id_producto: '1', nombre: 'Vino ficticio', unidades: 5, total: '8.75', base: '7.64', costo: '3.20', utilidad_bruta: '2.92', utilidad_por_unidad: '0.73' },
    { id_producto: '2', nombre: '=SUMA(1,1)', unidades: 3, total: '15.00', base: '13.05', costo: '7.50', utilidad_bruta: '5.55', utilidad_por_unidad: '1.85' },
    { id_producto: '5', nombre: 'Agua ficticia', unidades: 3, total: '3.00', base: '0.00', costo: '0.00', utilidad_bruta: '0.00', utilidad_por_unidad: null },
    { id_producto: '3', nombre: 'Cerveza ficticia', unidades: 0, total: '0.00', base: '0.00', costo: '0.00', utilidad_bruta: '0.00', utilidad_por_unidad: null }
  ]);
  const menos = await m.pedir(`${BASE}/productos-vendidos?${ENERO}&orden=menos&limite=2`, token);
  assert.deepEqual(menos.cuerpo.datos.map((d) => [d.id_producto, d.unidades]), [['3', 0], ['2', 3]]);
  assert.deepEqual((await m.pedir(`${BASE}/productos-vendidos?${ENERO}&limite=1`, token)).cuerpo.datos.map((d) => d.id_producto), ['1']);
  assert.deepEqual((await m.pedir(`${BASE}/productos-vendidos?${ENERO}&orden=menos`, token)).cuerpo.datos.map((d) => d.id_producto), ['3', '2', '5', '1']);
  assert.equal((await m.pedir(`${BASE}/productos-vendidos?${ENERO}&limite=50`, token)).estado, 200);
  assert.equal(mas.cuerpo.datos.some((d) => d.id_producto === '4'), false);
});

test('utilidades: por período, por producto y por unidad con base, costo y utilidad, y las líneas excluidas sin inventar costo ni IVA', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const r = await m.pedir(`${BASE}/utilidades?${ENERO}`, token);
  assert.deepEqual(r.cuerpo.agrupacion, 'mes');
  assert.deepEqual(r.cuerpo.por_periodo, [{ periodo: '2027-01', unidades: 7, base: '19.17', costo: '10.70', utilidad_bruta: '8.47', utilidad_por_unidad: '1.21', lineas_sin_costo: 1, lineas_sin_iva: 1 }]);
  assert.deepEqual(r.cuerpo.totales, { unidades: 7, base: '19.17', costo: '10.70', utilidad_bruta: '8.47', utilidad_por_unidad: '1.21', lineas_sin_costo: 1, lineas_sin_iva: 1 });
  assert.deepEqual(r.cuerpo.por_producto.map((p) => [p.id_producto, p.unidades, p.base, p.costo, p.utilidad_bruta, p.utilidad_por_unidad, p.lineas_sin_costo, p.lineas_sin_iva]), [
    ['2', 3, '13.05', '7.50', '5.55', '1.85', 0, 0], ['1', 4, '6.12', '3.20', '2.92', '0.73', 1, 0], ['5', 0, '0.00', '0.00', '0.00', null, 0, 1]
  ]);
  const semanal = await m.pedir(`${BASE}/utilidades?${ENERO}&agrupacion=semana&limite=1`, token);
  assert.deepEqual([semanal.cuerpo.por_periodo.map((p) => [p.periodo, p.utilidad_bruta]), semanal.cuerpo.por_producto.length], [[['2027-01-04', '4.86'], ['2027-01-11', '2.85'], ['2027-01-25', '0.76']], 1]);
  const ejemplo = await m.pedir(`${BASE}/utilidades?desde=2027-01-04&hasta=2027-01-05&agrupacion=dia`, token);
  assert.deepEqual([ejemplo.cuerpo.totales.base, ejemplo.cuerpo.totales.utilidad_bruta, ejemplo.cuerpo.totales.utilidad_por_unidad], ['1.52', '0.72', '0.72']);
});

test('IVA cobrado incluido en las ventas por tarifa aplicada y total; las líneas sin IVA se informan aparte', async (t) => {
  const m = await montar(t);
  const r = await m.pedir(`${BASE}/iva?${ENERO}`, await m.sesionAdmin());
  assert.deepEqual(r.cuerpo.datos, [{ tarifa: '12.00', base: '1.56', iva: '0.19', total_vendido: '1.75' }, { tarifa: '15.00', base: '19.13', iva: '2.87', total_vendido: '22.00' }]);
  assert.deepEqual(r.cuerpo.totales, { base: '20.69', iva: '3.06', total_vendido: '23.75' });
  assert.deepEqual(r.cuerpo.sin_iva, { lineas: 1, total_vendido: '3.00' });
});

test('pérdidas valoradas por causa y producto con total del período, separadas de las ventas y de la utilidad', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const r = await m.pedir(`${BASE}/perdidas?${ENERO}`, token);
  assert.deepEqual(r.cuerpo.por_causa, [{ causa: 'danado', registros: 2, unidades: 3, valor_perdida: '4.60' }, { causa: 'roto', registros: 1, unidades: 1, valor_perdida: '3.00' }, { causa: 'caducado', registros: 0, unidades: 0, valor_perdida: '0.00' }]);
  assert.deepEqual(r.cuerpo.por_producto, [{ id_producto: '2', nombre: '=SUMA(1,1)', registros: 2, unidades: 2, valor_perdida: '6.00' }, { id_producto: '1', nombre: 'Vino ficticio', registros: 1, unidades: 2, valor_perdida: '1.60' }]);
  assert.deepEqual(r.cuerpo.totales, { registros: 3, unidades: 4, valor_perdida: '7.60' });
  assert.deepEqual(r.cuerpo.por_causa_producto.map((f) => [f.causa, f.id_producto, f.valor_perdida]), [['danado', '1', '1.60'], ['danado', '2', '3.00'], ['roto', '2', '3.00']]);
  assert.deepEqual((await m.pedir(`${BASE}/ventas?${ENERO}`, token)).cuerpo.totales, TOTALES_ENERO);
});

test('domicilios por mes calendario: ingresos de pedidos a domicilio con venta, gastos de combustible y transporte, saldo del servicio (también negativo) y separados de la utilidad de productos', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const enero = await m.pedir(`${BASE}/domicilios?mes=2027-01`, token);
  assert.deepEqual(enero.cuerpo, {
    mes: '2027-01', periodo_inicio: '2027-01-01', periodo_fin: '2027-01-31', ingresos_domicilio: '10.00', pedidos_domicilio_entregados: 2,
    gastos: [{ tipo: 'combustible', registros: 2, monto: '6.00' }, { tipo: 'transporte', registros: 1, monto: '3.50' }], total_gastos: '9.50', saldo_servicio: '0.50',
    zona: 'America/Guayaquil', actualizado_en: enero.cuerpo.actualizado_en
  });
  const febrero = await m.pedir(`${BASE}/domicilios?mes=2027-02`, token);
  assert.deepEqual([febrero.cuerpo.ingresos_domicilio, febrero.cuerpo.pedidos_domicilio_entregados, febrero.cuerpo.gastos.map((g) => g.monto), febrero.cuerpo.saldo_servicio, febrero.cuerpo.periodo_fin], ['5.00', 1, ['9.00', '0.00'], '-4.00', '2027-02-28']);
  const vacio = await m.pedir(`${BASE}/domicilios?mes=2030-01`, token);
  assert.deepEqual([vacio.cuerpo.ingresos_domicilio, vacio.cuerpo.total_gastos, vacio.cuerpo.saldo_servicio], ['0.00', '0.00', '0.00']);
  assert.equal(Object.hasOwn(enero.cuerpo, 'utilidad_bruta'), false);
});

test('domicilios sin mes usa el mes en curso de Ecuador y el reloj del servicio decide el límite', async () => {
  const doble = crearRepositorioReportesVentas();
  for (const [instante, mes] of [['2027-02-10T12:00:00.000Z', '2027-02'], ['2027-02-01T04:59:59.999Z', '2027-01'], ['2027-02-01T05:00:00.000Z', '2027-02']]) {
    const servicio = crearReportesService({ repositorio: doble.repositorio, autorizarPermisos: async () => {}, ahora: () => new Date(instante) });
    assert.equal((await servicio.domicilios({ id_usuario: '1' }, {})).mes, mes, instante);
  }
});

test('dashboard conserva sus campos y suma ventas, utilidad bruta, IVA, pérdidas y saldo de domicilios; si fallan las consultas financieras el resto sigue y se indica', async (t) => {
  const m = await montar(t);
  const r = await m.pedir(`${BASE}/dashboard?${ENERO}`, await m.sesionAdmin());
  assert.equal(r.estado, 200);
  assert.deepEqual([r.cuerpo.productos_registrados, r.cuerpo.pedidos_recibidos, r.cuerpo.existencias_bajas], [5, 10, { agotados: 1, bajo_minimo: 2 }]);
  assert.deepEqual([r.cuerpo.ventas, r.cuerpo.utilidad_bruta, r.cuerpo.iva, r.cuerpo.perdidas, r.cuerpo.saldo_domicilios, r.cuerpo.finanzas_disponible], [{ cantidad: 5, total_vendido: '26.75' }, '8.47', '3.06', { valor: '7.60' }, '0.50', true]);
  for (const operacion of ['agregarVentas', 'agregarPerdidas', 'resumirDomicilios', 'sumarGastos']) {
    const roto = await montar(t, { fallos: { [operacion]: true } });
    const caido = await roto.pedir(`${BASE}/dashboard?${ENERO}`, await roto.sesionAdmin());
    assert.equal(caido.estado, 200, operacion);
    assert.deepEqual([caido.cuerpo.finanzas_disponible, Object.hasOwn(caido.cuerpo, 'ventas'), caido.cuerpo.productos_registrados], [false, false, 5], operacion);
  }
});

test('ninguna respuesta ni archivo contiene datos personales, referencias de pago, comprobantes ni identificadores de usuario o de venta', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const prohibido = /REF-SECRETA|id_usuario|id_verificador|numero_venta|correo|telefono|comprobante|referencia|id_venta/;
  for (const ruta of ['ventas', 'productos-vendidos', 'utilidades', 'iva', 'perdidas', 'dashboard']) assert.equal(prohibido.test(JSON.stringify((await m.pedir(`${BASE}/${ruta}?${ENERO}`, token)).cuerpo)), false, ruta);
  assert.equal(prohibido.test(JSON.stringify((await m.pedir(`${BASE}/domicilios?mes=2027-01`, token)).cuerpo)), false);
  for (const ruta of NUEVOS) assert.equal(prohibido.test((await m.pedir(`${BASE}/${ruta}/exportacion?formato=csv&${ruta === 'domicilios' ? 'mes=2027-01' : ENERO}`, token)).texto), false, ruta);
});

test('exportación CSV de las seis operaciones: BOM, CRLF, encabezados snake_case, mismos datos, escape de fórmulas, comas y sin librerías', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const csv = async (ruta, consulta = ENERO) => m.pedir(`${BASE}/${ruta}/exportacion?formato=csv&${consulta}`, token);
  const ventas = await csv('ventas', `${ENERO}&agrupacion=mes`);
  assert.deepEqual([ventas.estado, ventas.cabeceras.get('content-type'), ventas.cabeceras.get('content-disposition'), ventas.cabeceras.get('cache-control'), ventas.bytes.subarray(0, 3).toString('hex')], [200, 'text/csv; charset=utf-8', 'attachment; filename="reporte-ventas-2027-01-01-2027-02-01.csv"', 'no-store', 'efbbbf']);
  assert.equal(ventas.texto, 'periodo,cantidad_ventas,total_vendido,base,iva,base_valorada,costo,utilidad_bruta,lineas_sin_costo,lineas_sin_iva\r\n2027-01,5,26.75,20.69,3.06,19.17,10.70,8.47,1,1\r\n');
  const productos = await csv('productos-vendidos');
  assert.equal(productos.texto, ['id_producto,nombre,unidades,total,base,costo,utilidad_bruta,utilidad_por_unidad', '1,Vino ficticio,5,8.75,7.64,3.20,2.92,0.73', '2,"\'=SUMA(1,1)",3,15.00,13.05,7.50,5.55,1.85', '5,Agua ficticia,3,3.00,0.00,0.00,0.00,', '3,Cerveza ficticia,0,0.00,0.00,0.00,0.00,', ''].join('\r\n'));
  assert.equal((await csv('productos-vendidos', `${ENERO}&orden=menos`)).texto.split('\r\n')[1], '3,Cerveza ficticia,0,0.00,0.00,0.00,0.00,');
  const utilidades = await csv('utilidades');
  assert.equal(utilidades.texto, ['id_producto,nombre,unidades,base,costo,utilidad_bruta,utilidad_por_unidad,lineas_sin_costo,lineas_sin_iva', '2,"\'=SUMA(1,1)",3,13.05,7.50,5.55,1.85,0,0', '1,Vino ficticio,4,6.12,3.20,2.92,0.73,1,0', '5,Agua ficticia,0,0.00,0.00,0.00,,0,1', ''].join('\r\n'));
  assert.equal((await csv('iva')).texto, 'tarifa,base,iva,total_vendido\r\n12.00,1.56,0.19,1.75\r\n15.00,19.13,2.87,22.00\r\n');
  assert.equal((await csv('perdidas')).texto, ['causa,id_producto,nombre,registros,unidades,valor_perdida', 'danado,1,Vino ficticio,1,2,1.60', 'danado,2,"\'=SUMA(1,1)",1,1,3.00', 'roto,2,"\'=SUMA(1,1)",1,1,3.00', ''].join('\r\n'));
  const domicilios = await csv('domicilios', 'mes=2027-01');
  assert.deepEqual([domicilios.cabeceras.get('content-disposition'), domicilios.texto], ['attachment; filename="reporte-domicilios-2027-01.csv"', ['concepto,cantidad,monto', 'ingresos_domicilio,2,10.00', 'gastos_combustible,2,6.00', 'gastos_transporte,1,3.50', 'saldo_servicio,,0.50', ''].join('\r\n')]);
  assert.deepEqual((await csv('domicilios', 'mes=2027-02')).texto.split('\r\n').at(-2), 'saldo_servicio,,-4.00');
  assert.equal(REPORTES_EXPORTABLES.includes('anuladas'), false);
});

test('exportación CSV: valida antes del permiso, rechaza formato distinto de csv y parámetros de paginación o ajenos y no exporta PDF', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  for (const consulta of [`${ENERO}`, `formato=pdf&${ENERO}`, `formato=csv&formato=csv&${ENERO}`, `formato=csv&${ENERO}&limite=5`, `formato=csv&${ENERO}&pagina=1`, `formato=csv&${ENERO}&otro=1`, 'formato=csv&desde=2027-01-01', `formato=csv&${ENERO}&agrupacion=anio`]) assert.deepEqual(resumen(await m.pedir(`${BASE}/ventas/exportacion?${consulta}`, token)), error(400, 'entrada_invalida'), consulta);
  assert.deepEqual(resumen(await m.pedir(`${BASE}/domicilios/exportacion?formato=csv&mes=2027-13`, token)), error(400, 'entrada_invalida'));
  assert.equal(sinAgregar(m.doble), 0);
});

test('exportación CSV: más de 20 000 filas responden 422 exportacion_excede_limite sin archivo', async (t) => {
  const datos = datosVentasReportes();
  const grande = crearRepositorioReportesVentas({ datos });
  const filas = Array.from({ length: 20001 }, (_, i) => ({ clave: String(i + 1), nombre: `P${i + 1}`, activo: true, ventas: 0, total_vendido: '0.00', base: '0.00', iva: '0.00', base_valorada: '0.00', costo: '0.00', unidades_valoradas: 0, unidades: 0, lineas_sin_costo: 0, lineas_sin_iva: 0 }));
  const servicio = crearReportesService({ repositorio: { ...grande.repositorio, agregarVentasPorProducto: async () => filas }, autorizarPermisos: async () => {}, ahora: () => new Date('2027-01-15T20:00:00.000Z') });
  await assert.rejects(servicio.exportar({ id_usuario: '1' }, 'productos-vendidos', { formato: 'csv', desde: '2027-01-01', hasta: '2027-02-01' }), (e) => e.estado === 422 && e.codigo === 'exportacion_excede_limite' && e.detalle.limite === 20000);
  const justo = await servicio.exportar({ id_usuario: '1' }, 'productos-vendidos', { formato: 'csv', desde: '2027-01-01', hasta: '2027-02-01' }).catch((e) => e);
  assert.equal(justo.codigo, 'exportacion_excede_limite');
  const exacto = crearReportesService({ repositorio: { ...grande.repositorio, agregarVentasPorProducto: async () => filas.slice(0, 20000) }, autorizarPermisos: async () => {}, ahora: () => new Date('2027-01-15T20:00:00.000Z') });
  assert.equal((await exacto.exportar({ id_usuario: '1' }, 'productos-vendidos', { formato: 'csv', desde: '2027-01-01', hasta: '2027-02-01' })).filas, 20000);
});

test('un fallo de lectura responde 503 no_disponible sin detalles y un repositorio sin las operaciones nuevas también falla cerrado', async (t) => {
  for (const [ruta, operacion] of [['ventas', 'agregarVentas'], ['productos-vendidos', 'agregarVentasPorProducto'], ['utilidades', 'agregarVentasPorProducto'], ['iva', 'agregarVentas'], ['perdidas', 'agregarPerdidas'], ['domicilios', 'resumirDomicilios'], ['domicilios', 'sumarGastos']]) {
    const m = await montar(t, { fallos: { [operacion]: true } });
    const token = await m.sesionAdmin();
    const r = await m.pedir(`${BASE}/${ruta}?${ruta === 'domicilios' ? 'mes=2027-01' : ENERO}`, token);
    assert.deepEqual(resumen(r), error(503, 'no_disponible'), `${ruta} ${operacion}`);
    const exportacion = await m.pedir(`${BASE}/${ruta}/exportacion?formato=csv&${ruta === 'domicilios' ? 'mes=2027-01' : ENERO}`, token);
    assert.deepEqual([exportacion.estado, exportacion.cuerpo], [503, { error: 'no_disponible' }], `exportación ${ruta}`);
  }
  const { ventas, ...antiguo } = crearRepositorioReportesVentas().repositorio;
  const { agregarVentas, agregarVentasPorProducto, agregarPerdidas, resumirDomicilios, sumarGastos, ...sin } = { ventas, ...antiguo };
  const servicio = crearReportesService({ repositorio: sin, autorizarPermisos: async () => {}, ahora: () => new Date('2027-01-15T20:00:00.000Z') });
  for (const nombre of ['ventas', 'productosVendidos', 'utilidades', 'iva', 'perdidas', 'domicilios']) await assert.rejects(servicio[nombre]({ id_usuario: '1' }, {}), (e) => e instanceof ErrorAdministracion && e.estado === 503 && e.codigo === 'no_disponible', nombre);
  assert.equal(Object.hasOwn((await servicio.dashboard({ id_usuario: '1' }, {})), 'ventas'), false);
});

function sequelizeFalso(respuestas = []) {
  const llamadas = [];
  return { llamadas, query: async (sql, opciones) => { llamadas.push([sql, opciones]); const siguiente = respuestas.shift(); if (siguiente instanceof Error) throw siguiente; return siguiente ?? []; } };
}

test('repositorio: consultas con bind, exclusión de anuladas, grupos por lista cerrada, zona UTC−5 y sin valores en el SQL', async () => {
  const inicio = new Date('2027-01-01T05:00:00.000Z');
  const fin = new Date('2027-02-01T05:00:00.000Z');
  const fila = { clave: '2027-01', ventas: 5, total_vendido: '26.75', base: '20.69', iva: '3.06', base_valorada: '19.17', costo: '10.70', unidades_valoradas: 7, unidades: 11, lineas_sin_costo: 1, lineas_sin_iva: 1 };
  const falso = sequelizeFalso([[fila], [{ ...fila, clave: null }], [{ ...fila, clave: 'local' }], [{ ...fila, clave: 'efectivo' }], [{ ...fila, clave: '15.00' }], [{ ...fila, clave: 'total' }]]);
  const repo = crearReportesRepository({ sequelize: falso });
  const dia = await repo.agregarVentas({ inicio, fin, agrupar: 'dia' });
  assert.deepEqual(dia[0], { clave: '2027-01', ventas: 5, total_vendido: '26.75', base: '20.69', iva: '3.06', base_valorada: '19.17', costo: '10.70', unidades_valoradas: 7, unidades: 11, lineas_sin_costo: 1, lineas_sin_iva: 1 });
  assert.equal((await repo.agregarVentas({ inicio, fin, agrupar: 'semana' }))[0].clave, null);
  for (const agrupar of ['canal', 'metodo', 'tarifa', 'total']) await repo.agregarVentas({ inicio, fin, agrupar });
  const [sqlDia, opcionesDia] = falso.llamadas[0];
  assert.match(sqlDia, /DATE_FORMAT\(DATE_SUB\(v\.fecha, INTERVAL 5 HOUR\), '%Y-%m-%d'\) AS clave/);
  assert.match(sqlDia, /FROM ventas v JOIN venta_detalles vd ON vd\.id_venta = v\.id_venta WHERE v\.fecha >= \$inicio AND v\.fecha < \$fin AND v\.estado <> 'anulada' GROUP BY clave ORDER BY clave ASC LIMIT 400$/);
  assert.deepEqual([opcionesDia.bind, opcionesDia.type], [{ inicio, fin }, 'SELECT']);
  assert.match(falso.llamadas[1][0], /WEEKDAY\(DATE_SUB\(v\.fecha, INTERVAL 5 HOUR\)\) DAY/);
  assert.match(falso.llamadas[2][0], /CASE WHEN v\.id_pedido IS NULL THEN 'local' ELSE 'digital' END AS clave/);
  assert.match(falso.llamadas[3][0], /\(SELECT pg\.metodo FROM pagos pg WHERE pg\.id_venta = v\.id_venta OR pg\.id_pedido = v\.id_pedido ORDER BY pg\.id_pago DESC LIMIT 1\) AS clave/);
  assert.match(falso.llamadas[4][0], /vd\.iva_tarifa AS clave/);
  for (const [sql] of falso.llamadas) {
    assert.match(sql, /COALESCE\(SUM\(CASE WHEN vd\.iva_monto IS NOT NULL AND vd\.costo_unitario IS NOT NULL THEN vd\.cantidad \* vd\.costo_unitario END\), 0\) AS costo/);
    assert.equal(/2027|DROP/.test(sql), false, sql);
  }
  for (const agrupar of ['hora', undefined, "dia'; DROP TABLE ventas; --", 'constructor']) await assert.rejects(repo.agregarVentas({ inicio, fin, agrupar }), { codigo: 'entrada_invalida' }, String(agrupar));
  await assert.rejects(repo.agregarVentas({ inicio: 'x', fin, agrupar: 'dia' }), { codigo: 'entrada_invalida' });
});

test('repositorio: productos con LEFT JOIN y activos sin ventas, pérdidas, domicilios y gastos con parámetros enlazados, importes exactos y errores clasificados sin SQL', async () => {
  const inicio = new Date('2027-01-01T05:00:00.000Z');
  const fin = new Date('2027-02-01T05:00:00.000Z');
  const fila = { clave: 3, nombre: 'Cerveza', activo: 1, ventas: 0, total_vendido: 0, base: '0', iva: '0', base_valorada: '0', costo: '0', unidades_valoradas: 0, unidades: 0, lineas_sin_costo: 0, lineas_sin_iva: 0 };
  const falso = sequelizeFalso([[fila], [{ causa: 'danado', id_producto: 1, nombre: 'Vino', registros: 2, unidades: 3, valor: '4.6' }], [{ pedidos: 2, ingresos: '10' }], [{ tipo: 'combustible', registros: 2, monto: '6' }]]);
  const repo = crearReportesRepository({ sequelize: falso });
  assert.deepEqual(await repo.agregarVentasPorProducto({ inicio, fin }), [{ ...fila, clave: '3', total_vendido: '0.00', base: '0.00', iva: '0.00', base_valorada: '0.00', costo: '0.00', activo: true }]);
  assert.match(falso.llamadas[0][0], /FROM productos p LEFT JOIN \(SELECT vd\.\* FROM venta_detalles vd JOIN ventas v ON v\.id_venta = vd\.id_venta WHERE v\.fecha >= \$inicio AND v\.fecha < \$fin AND v\.estado <> 'anulada'\) vd ON vd\.id_producto = p\.id_producto LEFT JOIN ventas v ON v\.id_venta = vd\.id_venta GROUP BY p\.id_producto, p\.nombre, p\.activo HAVING unidades > 0 OR p\.activo = TRUE ORDER BY p\.id_producto ASC LIMIT 5000$/);
  assert.deepEqual(await repo.agregarPerdidas({ inicio, fin }), [{ causa: 'danado', id_producto: '1', nombre: 'Vino', registros: 2, unidades: 3, valor: '4.60' }]);
  assert.match(falso.llamadas[1][0], /FROM perdidas_inventario pi JOIN productos p ON p\.id_producto = pi\.id_producto WHERE pi\.fecha >= \$inicio AND pi\.fecha < \$fin GROUP BY pi\.causa, pi\.id_producto, p\.nombre ORDER BY pi\.causa ASC, pi\.id_producto ASC LIMIT 5000$/);
  assert.deepEqual(await repo.resumirDomicilios({ inicio, fin }), { pedidos: 2, ingresos: '10.00' });
  assert.match(falso.llamadas[2][0], /FROM ventas v JOIN pedidos pe ON pe\.id_pedido = v\.id_pedido WHERE v\.fecha >= \$inicio AND v\.fecha < \$fin AND v\.estado <> 'anulada' AND pe\.modalidad_entrega = 'domicilio'$/);
  assert.deepEqual(await repo.sumarGastos({ desde: '2027-01-01', hasta: '2027-02-01' }), [{ tipo: 'combustible', registros: 2, monto: '6.00' }]);
  assert.match(falso.llamadas[3][0], /FROM gastos_operativos g WHERE g\.periodo_inicio >= \$desde AND g\.periodo_inicio < \$hasta GROUP BY g\.tipo ORDER BY g\.tipo ASC$/);
  assert.deepEqual(falso.llamadas[3][1].bind, { desde: '2027-01-01', hasta: '2027-02-01' });
  for (const [sql] of falso.llamadas) assert.equal(/2027|combustible'/.test(sql), false, sql);
  for (const mala of [{ inicio: 'x', fin }, {}]) for (const operacion of ['agregarVentasPorProducto', 'agregarPerdidas', 'resumirDomicilios']) await assert.rejects(repo[operacion](mala), { codigo: 'entrada_invalida' }, operacion);
  for (const mala of [{ desde: '2027-02-30', hasta: '2027-03-01' }, { desde: '2027-01-01' }, { desde: "2027-01-01'; --", hasta: '2027-02-01' }]) await assert.rejects(repo.sumarGastos(mala), { codigo: 'entrada_invalida' });
  await assert.rejects(crearReportesRepository({ sequelize: sequelizeFalso([new Error('SELECT secreto')]) }).agregarPerdidas({ inicio, fin }), (e) => e.codigo === 'consulta_fallida' && !e.message.includes('secreto'));
  await assert.rejects(crearReportesRepository({ sequelize: sequelizeFalso([[{ ...fila, total_vendido: 'x' }]]) }).agregarVentasPorProducto({ inicio, fin }), { codigo: 'consulta_fallida' });
});

test('auditoría de exportaciones financieras: cada CSV registra exportar_reporte con reporte, desde, hasta y filas (domicilios con su mes), sin datos personales, y si la auditoría falla responde 503 sin archivo', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  for (const ruta of NUEVOS) {
    const exportacion = await m.pedir(`${BASE}/${ruta}/exportacion?formato=csv&${ruta === 'domicilios' ? 'mes=2027-01' : ENERO}`, token);
    assert.equal(exportacion.estado, 200, ruta);
  }
  assert.deepEqual(m.auditorias.map((a) => a.detalle.reporte), NUEVOS);
  for (const a of m.auditorias) {
    assert.deepEqual([a.accion, a.entidad, a.id_usuario, a.id_registro], ['exportar_reporte', 'reportes', '1', null]);
    assert.equal(Number.isSafeInteger(a.detalle.filas) && a.detalle.filas >= 0, true, a.detalle.reporte);
    if (a.detalle.reporte === 'domicilios') assert.deepEqual([a.detalle.desde, a.detalle.hasta, a.detalle.mes], [null, null, '2027-01']);
    else assert.deepEqual([a.detalle.desde, a.detalle.hasta, Object.hasOwn(a.detalle, 'mes')], ['2027-01-01', '2027-02-01', false]);
  }
  assert.equal(/correo|telefono|@example|REF-/.test(JSON.stringify(m.auditorias)), false);
  const falla = await montar(t, { fallaAuditoria: true });
  const tokenFalla = await falla.sesionAdmin();
  for (const ruta of NUEVOS) {
    const r = await falla.pedir(`${BASE}/${ruta}/exportacion?formato=csv&${ruta === 'domicilios' ? 'mes=2027-01' : ENERO}`, tokenFalla);
    assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('content-disposition'), r.texto.includes('secreto')], [503, { error: 'no_disponible' }, null, false], ruta);
  }
  assert.equal(falla.auditorias.length, 0);
});