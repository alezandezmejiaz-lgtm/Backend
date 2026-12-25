import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { crearGastosRepository } from '../src/repositories/gastosRepository.js';
import { crearInventarioRepository } from '../src/repositories/inventarioRepository.js';
import { ErrorAdministracion } from '../src/services/administracionService.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { PERMISOS_GASTOS, crearGastosService } from '../src/services/gastosService.js';
import { PERMISOS_INVENTARIO, crearInventarioService } from '../src/services/inventarioService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { leerMes, mesActualEcuador } from '../src/utils/mesCalendario.js';
import { catalogoPermisos } from './dobles/cuentasAdminDobles.js';
import { crearAlmacenInventario } from './dobles/inventarioDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const RUTA_PERDIDAS = '/api/admin/inventario/perdidas';
const RUTA_GASTOS = '/api/admin/gastos';
const CLAVE_IDEMPOTENCIA = 'perdida-ficticia-0123456789';
const CODIGOS = [...PERMISOS_CARGA, 'inventario.consultar', 'inventario.entrada', 'inventario.salida', 'inventario.ajustar', 'inventario.minimo', PERMISOS_INVENTARIO.perdidas, PERMISOS_GASTOS.consultar, PERMISOS_GASTOS.gestionar];
const cuerpoPerdida = (cambios = {}) => ({ id_producto: '10', causa: 'danado', cantidad: 2, ...cambios });
const cuerpoGasto = (cambios = {}) => ({ tipo: 'combustible', mes: '2027-02', monto: '45.50', ...cambios });

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));
const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const centimosATexto = (centimos) => `${String(centimos).padStart(3, '0').slice(0, -2)}.${String(centimos).padStart(3, '0').slice(-2)}`;

function crearGastosDoble({ gastos = [], fallos = {} } = {}) {
  let siguiente = gastos.length;
  const llamadas = { listados: [] };
  const repositorio = {
    async crearGasto(datos, t) {
      if (fallos.interbloqueosGasto > 0) {
        fallos.interbloqueosGasto -= 1;
        throw Object.assign(new Error('bloqueo'), { original: { errno: 1213 } });
      }
      if (fallos.gasto) throw new Error('INSERT secreto-interno');
      const fila = { id_gasto: String(++siguiente), tipo: datos.tipo, periodo_inicio: datos.periodoInicio, periodo_fin: datos.periodoFin, monto: datos.monto, descripcion: datos.descripcion, id_usuario: datos.idUsuario, fecha_registro: datos.fecha.toISOString() };
      gastos.push(fila);
      t.deshacer.push(() => { gastos.splice(gastos.indexOf(fila), 1); });
      return { id_gasto: fila.id_gasto };
    },
    async listarGastos({ periodoInicio, tipo, pagina, limite }) {
      llamadas.listados.push({ periodoInicio, tipo, pagina, limite });
      if (fallos.lecturaGastos) throw new Error('SELECT secreto-interno');
      const delMes = gastos.filter((g) => g.periodo_inicio === periodoInicio);
      const filtrados = delMes.filter((g) => tipo === undefined || g.tipo === tipo).sort((a, b) => Number(b.id_gasto) - Number(a.id_gasto));
      const porTipo = new Map();
      for (const g of delMes) {
        const previo = porTipo.get(g.tipo) ?? { registros: 0, centimos: 0n };
        porTipo.set(g.tipo, { registros: previo.registros + 1, centimos: previo.centimos + BigInt(g.monto.replace('.', '')) });
      }
      return {
        total: filtrados.length,
        totales: [...porTipo].sort(([a], [b]) => (a < b ? -1 : 1)).map(([clave, v]) => ({ tipo: clave, registros: v.registros, monto_total: centimosATexto(v.centimos) })),
        filas: filtrados.slice((pagina - 1) * limite, pagina * limite).map(({ id_usuario, ...resto }) => resto)
      };
    }
  };
  return { repositorio, llamadas, gastos };
}

async function montar(t, { conGastos = true, conInventario = true, quitar = [], fallos = {}, stock = 5, costos = new Map(), perdidas = [], gastos = [] } = {}) {
  const h = await hashes();
  const fecha = new Date('2026-01-01T00:00:00.000Z');
  const base = { telefono: null, fecha_nacimiento: '1990-01-01', created_at: fecha, updated_at: fecha };
  const cuentas = [
    { ...base, id_usuario: '1', rol: 'Administrador', estado: 'activo', nombre_completo: 'Admin Uno', correo: 'admin@example.test', password_hash: h.admin },
    { ...base, id_usuario: '2', rol: 'Usuario', estado: 'activo', nombre_completo: 'Titular Dos', correo: 'titular@example.test', password_hash: h.usuario }
  ];
  const permisos = catalogoPermisos(CODIGOS);
  const rolPermisos = permisos.filter((p) => !quitar.includes(p.codigo)).map((p) => ({ id_rol: '1', id_permiso: p.id_permiso }));
  const auditorias = [];
  const productos = [{ id_producto: '10', nombre: 'Cerveza Lager' }, { id_producto: '20', nombre: 'Vino Tinto' }];
  const inventarios = [{ id_producto: '10', stock_actual: stock, stock_minimo: 2 }, { id_producto: '20', stock_actual: 0, stock_minimo: 0 }];
  const movimientos = [];
  const almacen = crearAlmacenInventario({ cuentas, permisos, rolPermisos, auditorias, productos, inventarios, movimientos, costos, perdidasValoradas: perdidas, fallos });
  const doble = crearGastosDoble({ gastos, fallos });
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: almacen.codigosDeRol },
    altas: { crearAuditoria: almacen.crearAuditoria, existeSesionCerrada: buscarCierresDoble(auditorias) },
    listados: {},
    ...(conInventario ? { inventario: almacen.repositorio } : {}),
    ...(conGastos ? { gastos: doble.repositorio } : {})
  };
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo: contenido, token, crudo, cabeceras = {} } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(contenido !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...cabeceras }, body: crudo ?? (contenido !== undefined ? JSON.stringify(contenido) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const iniciar = async (ruta, correo, contrasena) => {
    const { cuerpo: sesion } = await pedir('POST', ruta, { cuerpo: { correo, contrasena } });
    auditorias.length = 0;
    return sesion.token;
  };
  return {
    pedir,
    sesionAdmin: () => iniciar('/api/admin/sesion', 'admin@example.test', CLAVE_ADMIN),
    sesionUsuario: () => iniciar('/api/usuarios/sesion', 'titular@example.test', CLAVE_USUARIO),
    cuentas, auditorias, almacen, inventarios, movimientos, costos, perdidas, doble, gastos,
    stock: (id = '10') => inventarios.find((i) => i.id_producto === id).stock_actual
  };
}

function montarServicios(almacen, doble, { codigos = [PERMISOS_INVENTARIO.perdidas, PERMISOS_GASTOS.consultar, PERMISOS_GASTOS.gestionar], ahora = () => new Date('2027-02-10T15:00:00.000Z') } = {}) {
  const autorizarPermisos = async (actor, requeridos) => { if (!requeridos.every((codigo) => codigos.includes(codigo))) throw new ErrorAdministracion(403, 'sin_permiso'); };
  const comun = { autorizarPermisos, enTransaccion: almacen.enTransaccion, crearAuditoria: almacen.crearAuditoria, ahora, esperar: async () => {} };
  return { inventario: crearInventarioService({ repositorio: almacen.repositorio, ...comun }), gastos: crearGastosService({ repositorio: doble.repositorio, ...comun }) };
}

const ACTOR = { id_usuario: '1' };

test('mes calendario: AAAA-MM válido entre 2000 y 2100, primer y último día, febrero común y bisiesto, y límites en hora de Ecuador (UTC−5)', () => {
  assert.equal(leerMes('2027-02').periodo_fin, '2027-02-28');
  assert.equal(leerMes('2028-02').periodo_fin, '2028-02-29');
  assert.equal(leerMes('2100-02').periodo_fin, '2100-02-28');
  assert.equal(leerMes('2026-12').periodo_fin, '2026-12-31');
  assert.equal(leerMes('2027-04').periodo_fin, '2027-04-30');
  assert.deepEqual([leerMes('2026-12').inicio.toISOString(), leerMes('2026-12').fin.toISOString()], ['2026-12-01T05:00:00.000Z', '2027-01-01T05:00:00.000Z']);
  assert.deepEqual([leerMes('2028-02').inicio.toISOString(), leerMes('2028-02').fin.toISOString()], ['2028-02-01T05:00:00.000Z', '2028-03-01T05:00:00.000Z']);
  for (const malo of ['2027-13', '2027-00', '2027-2', '2027-02-01', '202702', '1999-12', '2101-01', '', ' 2027-02', '2027-02 ', 'feb-2027', null, undefined, 202702, ['2027-02']]) assert.equal(leerMes(malo), null, String(malo));
  assert.equal(mesActualEcuador(new Date('2027-03-01T04:59:59.999Z')), '2027-02');
  assert.equal(mesActualEcuador(new Date('2027-03-01T05:00:00.000Z')), '2027-03');
  assert.equal(mesActualEcuador(new Date('2027-01-01T04:59:59.999Z')), '2026-12');
  assert.equal(mesActualEcuador(new Date('2027-01-01T05:00:00.000Z')), '2027-01');
});

test('pérdida con costo: en la misma operación descuenta el stock, crea el movimiento y una fila valorada 1:1 con costo leído del producto y valor en céntimos exactos', async (t) => {
  const m = await montar(t, { costos: new Map([['10', '2.50']]) });
  const r = await m.pedir('POST', RUTA_PERDIDAS, { token: await m.sesionAdmin(), cuerpo: cuerpoPerdida({ cantidad: 3, observacion: 'Se cayó la caja' }) });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [201, 'no-store']);
  assert.deepEqual(r.cuerpo, { id_movimiento: '1001', id_producto: '10', tipo: 'salida', causa: 'danado', cantidad: 3, cantidad_cambio: -3, stock_anterior: 5, stock_actual: 2, stock_minimo: 2, estado: 'bajo_minimo', repetida: false, valorada: true, costo_unitario: '2.50', valor_perdida: '7.50' });
  assert.equal(m.stock(), 2);
  assert.deepEqual(m.movimientos.map((x) => [x.id_movimiento, x.tipo, x.cantidad_cambio, x.motivo, x.referencia_tipo]), [['1001', 'salida', -3, 'perdida:danado', 'perdida']]);
  assert.deepEqual(m.perdidas, [{ id_perdida: '1', id_movimiento: '1001', id_producto: '10', id_usuario: '1', causa: 'danado', cantidad: 3, costo_unitario: '2.50', valor_perdida: '7.50', observacion: 'Se cayó la caja', fecha: m.movimientos[0].fecha }]);
  assert.equal(m.auditorias.length, 1);
  assert.deepEqual([m.auditorias[0].accion, m.auditorias[0].detalle.valorada, m.auditorias[0].detalle.costo_unitario, m.auditorias[0].detalle.valor_perdida, m.auditorias[0].detalle.id_movimiento], ['registrar_perdida', true, '2.50', '7.50', '1001']);
  assert.equal(m.almacen.contadores.costos, 1);
});

test('pérdida sin costo conocido: se registra la pérdida física, no se inventa el costo ni se crea fila valorada y la respuesta indica valorada:false; costo 0.00 sí es un costo', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const r = await m.pedir('POST', RUTA_PERDIDAS, { token, cuerpo: cuerpoPerdida() });
  assert.equal(r.estado, 201);
  assert.deepEqual(Object.keys(r.cuerpo).filter((clave) => ['valorada', 'costo_unitario', 'valor_perdida'].includes(clave)), ['valorada']);
  assert.equal(r.cuerpo.valorada, false);
  assert.deepEqual([m.stock(), m.movimientos.length, m.perdidas.length, m.auditorias[0].detalle.valorada, Object.hasOwn(m.auditorias[0].detalle, 'costo_unitario')], [3, 1, 0, false, false]);
  m.costos.set('10', '0.00');
  const cero = await m.pedir('POST', RUTA_PERDIDAS, { token, cuerpo: cuerpoPerdida({ cantidad: 1 }) });
  assert.deepEqual([cero.estado, cero.cuerpo.valorada, cero.cuerpo.costo_unitario, cero.cuerpo.valor_perdida, m.perdidas.length], [201, true, '0.00', '0.00', 1]);
});

test('el valor de la pérdida se calcula en céntimos enteros sin coma flotante y un valor que no cabe en DECIMAL(12,2) da 409 sin escribir nada', async (t) => {
  const m = await montar(t, { stock: 5000 });
  const token = await m.sesionAdmin();
  const casos = [['0.10', 3, '0.30'], ['0.33', 7, '2.31'], ['19.99', 3, '59.97'], ['9999999.99', 1000, '9999999990.00']];
  for (const [costo, cantidad, esperado] of casos) {
    m.costos.set('10', costo);
    const r = await m.pedir('POST', RUTA_PERDIDAS, { token, cuerpo: cuerpoPerdida({ cantidad }) });
    assert.deepEqual([r.estado, r.cuerpo.costo_unitario, r.cuerpo.valor_perdida], [201, costo, esperado], `${costo} x ${cantidad}`);
  }
  assert.deepEqual(m.perdidas.map((p) => p.valor_perdida), ['0.30', '2.31', '59.97', '9999999990.00']);
  const antes = [m.stock(), m.movimientos.length, m.perdidas.length, m.auditorias.length];
  m.costos.set('10', '9999999.99');
  assert.deepEqual(resumen(await m.pedir('POST', RUTA_PERDIDAS, { token, cuerpo: cuerpoPerdida({ cantidad: 1001 }) })), error(409, 'valor_perdida_excedido'));
  assert.deepEqual([m.stock(), m.movimientos.length, m.perdidas.length, m.auditorias.length], antes);
});

test('atomicidad: si falla la fila valorada, el movimiento, la auditoría o un duplicado 1:1, se revierten el stock, el movimiento, la pérdida y la auditoría', async (t) => {
  const escenarios = [
    ['fila valorada', { fallos: { perdidaValorada: true } }],
    ['auditoría', { fallos: { auditar: (datos) => datos.accion === 'registrar_perdida' } }],
    ['movimiento', { fallos: { movimiento: true } }],
    ['lectura del costo', { fallos: { costo: true } }],
    ['movimiento ya valorado', { perdidas: [{ id_perdida: '1', id_movimiento: '1001', id_producto: '10', id_usuario: '1', causa: 'roto', cantidad: 1, costo_unitario: '1.00', valor_perdida: '1.00', observacion: null, fecha: '2027-02-01T10:00:00.000Z' }] }]
  ];
  for (const [nombre, opciones] of escenarios) {
    const m = await montar(t, { costos: new Map([['10', '2.50']]), ...opciones });
    const semilla = m.perdidas.length;
    const r = await m.pedir('POST', RUTA_PERDIDAS, { token: await m.sesionAdmin(), cuerpo: cuerpoPerdida() });
    assert.deepEqual(resumen(r), error(503, 'no_disponible'), nombre);
    assert.deepEqual([m.stock(), m.movimientos.length, m.perdidas.length, m.auditorias.length], [5, 0, semilla, 0], nombre);
    assert.equal(JSON.stringify(r.cuerpo).includes('secreto'), false);
  }
});

test('idempotencia: repetir con la misma clave devuelve la misma pérdida con los mismos costo y valor aunque el costo haya cambiado, sin duplicar movimiento, fila ni stock', async (t) => {
  const m = await montar(t, { costos: new Map([['10', '2.50']]) });
  const token = await m.sesionAdmin();
  const cabeceras = { 'Idempotency-Key': CLAVE_IDEMPOTENCIA };
  const primera = await m.pedir('POST', RUTA_PERDIDAS, { token, cuerpo: cuerpoPerdida({ cantidad: 3 }), cabeceras });
  m.costos.set('10', '9.00');
  const repetida = await m.pedir('POST', RUTA_PERDIDAS, { token, cuerpo: cuerpoPerdida({ cantidad: 3 }), cabeceras });
  assert.deepEqual([primera.estado, repetida.estado, repetida.cuerpo], [201, 200, { ...primera.cuerpo, repetida: true }]);
  assert.deepEqual([repetida.cuerpo.valorada, repetida.cuerpo.costo_unitario, repetida.cuerpo.valor_perdida], [true, '2.50', '7.50']);
  assert.deepEqual([m.stock(), m.movimientos.length, m.perdidas.length, m.auditorias.length], [2, 1, 1, 1]);
  assert.deepEqual(resumen(await m.pedir('POST', RUTA_PERDIDAS, { token, cuerpo: cuerpoPerdida({ cantidad: 2 }), cabeceras })), error(409, 'clave_idempotencia_reutilizada'));
  const sinCosto = await montar(t);
  const tokenSin = await sinCosto.sesionAdmin();
  const a = await sinCosto.pedir('POST', RUTA_PERDIDAS, { token: tokenSin, cuerpo: cuerpoPerdida(), cabeceras });
  sinCosto.costos.set('10', '4.00');
  const b = await sinCosto.pedir('POST', RUTA_PERDIDAS, { token: tokenSin, cuerpo: cuerpoPerdida(), cabeceras });
  assert.deepEqual([a.cuerpo.valorada, b.estado, b.cuerpo, sinCosto.perdidas.length, sinCosto.movimientos.length], [false, 200, { ...a.cuerpo, repetida: true }, 0, 1]);
});

test('concurrencia: peticiones simultáneas no sobrevenden stock ni duplican filas; los interbloqueos se reintentan hasta 3 intentos y luego 503 conflicto_concurrencia sin escribir', async (t) => {
  const m = await montar(t, { costos: new Map([['10', '2.00']]) });
  const token = await m.sesionAdmin();
  const dos = await Promise.all(['perdida-ficticia-aaaaaaaaaa', 'perdida-ficticia-bbbbbbbbbb'].map((clave) => m.pedir('POST', RUTA_PERDIDAS, { token, cuerpo: cuerpoPerdida({ cantidad: 3 }), cabeceras: { 'Idempotency-Key': clave } })));
  assert.deepEqual(dos.map((r) => r.estado).sort(), [201, 409]);
  assert.deepEqual(dos.find((r) => r.estado === 409).cuerpo, { error: 'stock_insuficiente' });
  assert.deepEqual([m.stock(), m.movimientos.length, m.perdidas.length], [2, 1, 1]);
  const reintento = await montar(t, { costos: new Map([['10', '2.00']]), fallos: { interbloqueos: 1 } });
  assert.equal((await reintento.pedir('POST', RUTA_PERDIDAS, { token: await reintento.sesionAdmin(), cuerpo: cuerpoPerdida() })).estado, 201);
  assert.deepEqual([reintento.almacen.contadores.bloqueos, reintento.perdidas.length, reintento.movimientos.length], [2, 1, 1]);
  const agota = await montar(t, { costos: new Map([['10', '2.00']]), fallos: { interbloqueos: 3 } });
  assert.deepEqual(resumen(await agota.pedir('POST', RUTA_PERDIDAS, { token: await agota.sesionAdmin(), cuerpo: cuerpoPerdida() })), error(503, 'conflicto_concurrencia'));
  assert.deepEqual([agota.stock(), agota.perdidas.length, agota.movimientos.length, agota.auditorias.length], [5, 0, 0, 0]);
});

test('registro de pérdidas conserva permisos y validaciones previos: 401, 403 con 400 antes del permiso, stock insuficiente y producto inexistente sin escribir fila valorada', async (t) => {
  const m = await montar(t, { costos: new Map([['10', '2.50'], ['20', '1.00']]), quitar: [PERMISOS_INVENTARIO.perdidas] });
  const token = await m.sesionAdmin();
  const usuario = await m.sesionUsuario();
  for (const t401 of [undefined, 'a'.repeat(40), usuario]) assert.deepEqual(resumen(await m.pedir('POST', RUTA_PERDIDAS, { token: t401, cuerpo: cuerpoPerdida() })), error(401, 'sesion_no_valida'));
  assert.deepEqual(resumen(await m.pedir('POST', RUTA_PERDIDAS, { token, cuerpo: cuerpoPerdida() })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await m.pedir('POST', RUTA_PERDIDAS, { token, cuerpo: cuerpoPerdida({ causa: 'perdido' }) })), error(400, 'entrada_invalida'));
  assert.deepEqual([m.almacen.contadores.costos, m.perdidas.length, m.stock()], [0, 0, 5]);
  const conPermiso = await montar(t, { costos: new Map([['10', '2.50'], ['20', '1.00']]) });
  const tokenOk = await conPermiso.sesionAdmin();
  assert.deepEqual(resumen(await conPermiso.pedir('POST', RUTA_PERDIDAS, { token: tokenOk, cuerpo: cuerpoPerdida({ cantidad: 6 }) })), error(409, 'stock_insuficiente'));
  assert.deepEqual(resumen(await conPermiso.pedir('POST', RUTA_PERDIDAS, { token: tokenOk, cuerpo: cuerpoPerdida({ id_producto: '999' }) })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await conPermiso.pedir('POST', RUTA_PERDIDAS, { token: tokenOk, cuerpo: cuerpoPerdida({ id_producto: '20' }) })), error(409, 'stock_insuficiente'));
  assert.deepEqual([conPermiso.perdidas.length, conPermiso.movimientos.length, conPermiso.stock(), conPermiso.auditorias.length], [0, 0, 5, 0]);
});

const SEMILLA_PERDIDAS = () => [
  { id_perdida: '1', id_movimiento: '1', id_producto: '10', id_usuario: '1', causa: 'danado', cantidad: 1, costo_unitario: '1.00', valor_perdida: '1.00', observacion: null, fecha: '2027-02-01T04:59:59.999Z' },
  { id_perdida: '2', id_movimiento: '2', id_producto: '10', id_usuario: '1', causa: 'roto', cantidad: 1, costo_unitario: '2.00', valor_perdida: '2.00', observacion: null, fecha: '2027-02-01T05:00:00.000Z' },
  { id_perdida: '3', id_movimiento: '3', id_producto: '20', id_usuario: '1', causa: 'caducado', cantidad: 2, costo_unitario: '3.50', valor_perdida: '7.00', observacion: 'Lote vencido', fecha: '2027-02-15T12:00:00.000Z' },
  { id_perdida: '4', id_movimiento: '4', id_producto: '10', id_usuario: '1', causa: 'danado', cantidad: 4, costo_unitario: '1.25', valor_perdida: '5.00', observacion: null, fecha: '2027-03-01T04:59:59.999Z' },
  { id_perdida: '5', id_movimiento: '5', id_producto: '10', id_usuario: '1', causa: 'roto', cantidad: 9, costo_unitario: '1.00', valor_perdida: '9.00', observacion: null, fecha: '2027-03-01T05:00:00.000Z' },
  { id_perdida: '6', id_movimiento: '6', id_producto: '10', id_usuario: '1', causa: 'roto', cantidad: 1, costo_unitario: '1.50', valor_perdida: '1.50', observacion: null, fecha: '2027-01-01T04:59:59.999Z' },
  { id_perdida: '7', id_movimiento: '7', id_producto: '10', id_usuario: '1', causa: 'roto', cantidad: 1, costo_unitario: '2.50', valor_perdida: '2.50', observacion: null, fecha: '2027-01-01T05:00:00.000Z' }
];

test('listado de pérdidas: mes calendario en hora de Ecuador con febrero, fin de año y año bisiesto; filtra por producto; pagina; devuelve solo los campos acordados y el total del mes', async (t) => {
  const m = await montar(t, { perdidas: SEMILLA_PERDIDAS() });
  const { inventario } = montarServicios(m.almacen, m.doble);
  const ids = async (consulta) => (await inventario.listarPerdidas(ACTOR, consulta)).datos.map((d) => d.id_perdida);
  const feb = await inventario.listarPerdidas(ACTOR, { mes: '2027-02' });
  assert.deepEqual(feb.datos.map((d) => d.id_perdida), ['4', '3', '2']);
  assert.deepEqual(Object.keys(feb.datos[0]), ['id_perdida', 'fecha', 'producto', 'causa', 'cantidad', 'costo_unitario', 'valor_perdida']);
  assert.deepEqual(feb.datos[1], { id_perdida: '3', fecha: '2027-02-15T12:00:00.000Z', producto: 'Vino Tinto', causa: 'caducado', cantidad: 2, costo_unitario: '3.50', valor_perdida: '7.00' });
  assert.deepEqual([feb.mes, feb.paginacion, feb.total_mes], ['2027-02', { pagina: 1, limite: 20, total: 3 }, { registros: 3, valor_perdida: '14.00' }]);
  assert.deepEqual([m.almacen.ultimaConsultaPerdidas.valor.inicio.toISOString(), m.almacen.ultimaConsultaPerdidas.valor.fin.toISOString()], ['2027-02-01T05:00:00.000Z', '2027-03-01T05:00:00.000Z']);
  assert.deepEqual(await ids({ mes: '2027-01' }), ['7', '1']);
  assert.deepEqual(await ids({ mes: '2026-12' }), ['6']);
  assert.deepEqual(await ids({ mes: '2027-03' }), ['5']);
  assert.deepEqual([m.almacen.ultimaConsultaPerdidas.valor.inicio.toISOString(), m.almacen.ultimaConsultaPerdidas.valor.fin.toISOString()], ['2027-03-01T05:00:00.000Z', '2027-04-01T05:00:00.000Z']);
  await ids({ mes: '2026-12' });
  assert.deepEqual([m.almacen.ultimaConsultaPerdidas.valor.inicio.toISOString(), m.almacen.ultimaConsultaPerdidas.valor.fin.toISOString()], ['2026-12-01T05:00:00.000Z', '2027-01-01T05:00:00.000Z']);
  await ids({ mes: '2028-02' });
  assert.deepEqual([m.almacen.ultimaConsultaPerdidas.valor.inicio.toISOString(), m.almacen.ultimaConsultaPerdidas.valor.fin.toISOString()], ['2028-02-01T05:00:00.000Z', '2028-03-01T05:00:00.000Z']);
  const producto = await inventario.listarPerdidas(ACTOR, { mes: '2027-02', producto: '10' });
  assert.deepEqual([producto.datos.map((d) => d.id_perdida), producto.total_mes, producto.paginacion.total], [['4', '2'], { registros: 2, valor_perdida: '7.00' }, 2]);
  const pagina = await inventario.listarPerdidas(ACTOR, { mes: '2027-02', pagina: '2', limite: '2' });
  assert.deepEqual([pagina.datos.map((d) => d.id_perdida), pagina.paginacion, pagina.total_mes.registros], [['2'], { pagina: 2, limite: 2, total: 3 }, 3]);
  assert.deepEqual((await inventario.listarPerdidas(ACTOR, { mes: '2030-01' })).total_mes, { registros: 0, valor_perdida: '0.00' });
});

test('listado de pérdidas: sin mes usa el mes en curso de Ecuador, también en el último y primer instante de un mes', async (t) => {
  const m = await montar(t, { perdidas: SEMILLA_PERDIDAS() });
  for (const [instante, mes, esperados] of [['2027-02-10T12:00:00.000Z', '2027-02', ['4', '3', '2']], ['2027-03-01T04:59:59.999Z', '2027-02', ['4', '3', '2']], ['2027-03-01T05:00:00.000Z', '2027-03', ['5']], ['2027-01-01T04:59:59.999Z', '2026-12', ['6']], ['2027-01-01T05:00:00.000Z', '2027-01', ['7', '1']]]) {
    const { inventario } = montarServicios(m.almacen, m.doble, { ahora: () => new Date(instante) });
    const r = await inventario.listarPerdidas(ACTOR, {});
    assert.deepEqual([r.mes, r.datos.map((d) => d.id_perdida)], [mes, esperados], instante);
  }
});

test('listado de pérdidas: valida parámetros antes del permiso (400), exige inventario.perdidas (403) y falla cerrado ante fallos de lectura sin filtrar detalles', async (t) => {
  const m = await montar(t, { perdidas: SEMILLA_PERDIDAS() });
  const sin = montarServicios(m.almacen, m.doble, { codigos: [] }).inventario;
  const invalidas = [{ mes: '2027-13' }, { mes: '2027-2' }, { mes: '2027-02-01' }, { mes: '1999-12' }, { mes: '2101-01' }, { mes: '' }, { producto: 'abc' }, { producto: '0' }, { producto: '01' }, { pagina: '0' }, { pagina: 'x' }, { pagina: '1.5' }, { limite: '0' }, { limite: '51' }, { limite: '-1' }, { limite: 'abc' }, { x: '1' }, { mes: ['2027-01', '2027-02'] }, { producto: ['1', '2'] }, { mes: 5 }, null];
  for (const consulta of invalidas) await assert.rejects(sin.listarPerdidas(ACTOR, consulta), (e) => e.estado === 400 && e.codigo === 'entrada_invalida', JSON.stringify(consulta));
  await assert.rejects(sin.listarPerdidas(ACTOR, {}), (e) => e.estado === 403 && e.codigo === 'sin_permiso');
  assert.equal(m.almacen.contadores.listadosPerdidas, 0);
  const roto = await montar(t, { perdidas: SEMILLA_PERDIDAS(), fallos: { lecturaInventario: true } });
  const caido = await roto.pedir('GET', `${RUTA_PERDIDAS}?mes=2027-02`, { token: await roto.sesionAdmin() });
  assert.deepEqual([caido.estado, caido.cuerpo], [503, { error: 'no_disponible' }]);
});

test('GET /api/admin/inventario/perdidas por HTTP: 401, 403, 400, 200 sin caché y sin datos personales; el filtro no admite repetidos ni parámetros ajenos', async (t) => {
  const m = await montar(t, { perdidas: SEMILLA_PERDIDAS(), quitar: [] });
  const token = await m.sesionAdmin();
  const usuario = await m.sesionUsuario();
  for (const t401 of [undefined, 'a'.repeat(40), usuario]) assert.deepEqual(resumen(await m.pedir('GET', RUTA_PERDIDAS, { token: t401 })), error(401, 'sesion_no_valida'));
  for (const consulta of ['?mes=2027-13', '?mes=2027-01&mes=2027-02', '?producto=1&producto=2', '?pagina=0', '?limite=51', '?limite=0', '?x=1', '?producto=abc']) assert.deepEqual(resumen(await m.pedir('GET', `${RUTA_PERDIDAS}${consulta}`, { token })), error(400, 'entrada_invalida'), consulta);
  const r = await m.pedir('GET', `${RUTA_PERDIDAS}?mes=2027-02&limite=50`, { token });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control'), r.cuerpo.datos.length, r.cuerpo.total_mes], [200, 'no-store', 3, { registros: 3, valor_perdida: '14.00' }]);
  assert.equal(/admin@example|Admin Uno|id_usuario|correo|nombre_completo|observacion|id_movimiento/.test(JSON.stringify(r.cuerpo)), false);
  const sinPermiso = await montar(t, { perdidas: SEMILLA_PERDIDAS(), quitar: [PERMISOS_INVENTARIO.perdidas] });
  const tokenSin = await sinPermiso.sesionAdmin();
  assert.deepEqual(resumen(await sinPermiso.pedir('GET', RUTA_PERDIDAS, { token: tokenSin })), error(403, 'sin_permiso'));
  assert.deepEqual(resumen(await sinPermiso.pedir('GET', `${RUTA_PERDIDAS}?mes=nada`, { token: tokenSin })), error(400, 'entrada_invalida'));
  assert.equal(sinPermiso.almacen.contadores.listadosPerdidas, 0);
  const sinRepositorio = await montar(t, { conInventario: false });
  assert.equal((await sinRepositorio.pedir('GET', RUTA_PERDIDAS, { token: await sinRepositorio.sesionAdmin() })).estado, 404);
});

test('el listado de pérdidas por HTTP incluye la pérdida recién registrada en el mes en curso y la ruta fija no choca con /:id_producto/movimientos', async (t) => {
  const m = await montar(t, { costos: new Map([['10', '2.50']]) });
  const token = await m.sesionAdmin();
  await m.pedir('POST', RUTA_PERDIDAS, { token, cuerpo: cuerpoPerdida({ cantidad: 2 }) });
  const r = await m.pedir('GET', RUTA_PERDIDAS, { token });
  assert.deepEqual([r.estado, r.cuerpo.mes === mesActualEcuador(new Date()), r.cuerpo.datos.map((d) => [d.producto, d.causa, d.cantidad, d.costo_unitario, d.valor_perdida]), r.cuerpo.total_mes], [200, true, [['Cerveza Lager', 'danado', 2, '2.50', '5.00']], { registros: 1, valor_perdida: '5.00' }]);
  const movimientos = await m.pedir('GET', '/api/admin/inventario/10/movimientos', { token });
  assert.equal(movimientos.estado, 200);
  assert.equal(movimientos.cuerpo.total, 1);
});

test('POST /api/admin/gastos: crea el gasto del mes calendario con periodo derivado, usuario de la sesión, auditoría con tipo, mes y monto (sin descripción) y varias entradas por mes y tipo', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const r = await m.pedir('POST', RUTA_GASTOS, { token, cuerpo: cuerpoGasto({ monto: '45.5', descripcion: '  Gasolina semana 1 ' }) });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [201, 'no-store']);
  const { fecha_registro: fechaRegistro, ...gasto } = r.cuerpo.gasto;
  assert.deepEqual(gasto, { id_gasto: '1', tipo: 'combustible', mes: '2027-02', periodo_inicio: '2027-02-01', periodo_fin: '2027-02-28', monto: '45.50', descripcion: 'Gasolina semana 1' });
  assert.equal(Math.abs(Date.now() - Date.parse(fechaRegistro)) < 60000, true);
  assert.deepEqual(m.gastos[0], { id_gasto: '1', tipo: 'combustible', periodo_inicio: '2027-02-01', periodo_fin: '2027-02-28', monto: '45.50', descripcion: 'Gasolina semana 1', id_usuario: '1', fecha_registro: fechaRegistro });
  assert.equal(m.auditorias.length, 1);
  assert.deepEqual([m.auditorias[0].accion, m.auditorias[0].entidad, m.auditorias[0].id_registro, m.auditorias[0].id_usuario, m.auditorias[0].detalle], ['registrar_gasto', 'gastos_operativos', '1', '1', { tipo: 'combustible', mes: '2027-02', monto: '45.50' }]);
  assert.equal(JSON.stringify(m.auditorias).includes('Gasolina'), false);
  assert.equal(/id_usuario|correo|nombre_completo/.test(JSON.stringify(r.cuerpo)), false);
  const otro = await m.pedir('POST', RUTA_GASTOS, { token, cuerpo: cuerpoGasto({ monto: '10' }) });
  const transporte = await m.pedir('POST', RUTA_GASTOS, { token, cuerpo: cuerpoGasto({ tipo: 'transporte', monto: '0.01', descripcion: null }) });
  assert.deepEqual([otro.estado, otro.cuerpo.gasto.id_gasto, otro.cuerpo.gasto.descripcion, transporte.estado, transporte.cuerpo.gasto.monto, m.gastos.length], [201, '2', null, 201, '0.01', 3]);
  for (const [mes, fin] of [['2026-12', '2026-12-31'], ['2028-02', '2028-02-29'], ['2027-04', '2027-04-30'], ['2027-01', '2027-01-31']]) {
    const x = await m.pedir('POST', RUTA_GASTOS, { token, cuerpo: cuerpoGasto({ mes }) });
    assert.deepEqual([x.estado, x.cuerpo.gasto.periodo_inicio, x.cuerpo.gasto.periodo_fin], [201, `${mes}-01`, fin], mes);
  }
  assert.equal((await m.pedir('POST', RUTA_GASTOS, { token, cuerpo: cuerpoGasto({ monto: '9999999999.99', descripcion: 'a'.repeat(255) }) })).estado, 201);
});

test('POST /api/admin/gastos: la fecha de registro es la hora del servidor y el instante inválido del reloj falla sin escribir', async (t) => {
  const m = await montar(t);
  const { gastos } = montarServicios(m.almacen, m.doble, { ahora: () => new Date('2027-02-10T15:00:00.000Z') });
  const r = await gastos.registrarGasto(ACTOR, cuerpoGasto({ mes: '2027-01' }));
  assert.equal(r.gasto.fecha_registro, '2027-02-10T15:00:00.000Z');
  assert.deepEqual([m.gastos[0].fecha_registro, m.gastos[0].periodo_inicio], ['2027-02-10T15:00:00.000Z', '2027-01-01']);
  assert.deepEqual([m.almacen.contadores.bloqueos, m.auditorias.length], [0, 1]);
  assert.equal(m.auditorias[0].fecha.toISOString(), '2027-02-10T15:00:00.000Z');
  await assert.rejects(montarServicios(m.almacen, m.doble, { ahora: () => 'ayer' }).gastos.registrarGasto(ACTOR, cuerpoGasto()), (e) => e.estado === 503 && e.codigo === 'no_disponible');
  await assert.rejects(gastos.registrarGasto({ id_usuario: 'x' }, cuerpoGasto()), (e) => e.estado === 401);
  assert.equal(m.gastos.length, 1);
});

test('POST /api/admin/gastos: cuerpo cerrado; 400 antes del permiso para tipo, mes, monto, descripción y campos ajenos; 403 sin gastos.gestionar; sin escribir ni auditar', async (t) => {
  const m = await montar(t, { quitar: [PERMISOS_GASTOS.gestionar] });
  const token = await m.sesionAdmin();
  const invalidos = [undefined, [], 'x', null, {}, { tipo: 'combustible', mes: '2027-02' }, { tipo: 'combustible', monto: '1.00' }, { mes: '2027-02', monto: '1.00' },
    cuerpoGasto({ tipo: 'otro' }), cuerpoGasto({ tipo: 'Combustible' }), cuerpoGasto({ tipo: 5 }), cuerpoGasto({ tipo: null }), cuerpoGasto({ tipo: ['combustible'] }),
    cuerpoGasto({ mes: '2027-13' }), cuerpoGasto({ mes: '2027-00' }), cuerpoGasto({ mes: '2027-2' }), cuerpoGasto({ mes: '2027-02-01' }), cuerpoGasto({ mes: '202702' }), cuerpoGasto({ mes: 'feb' }), cuerpoGasto({ mes: 202702 }), cuerpoGasto({ mes: null }), cuerpoGasto({ mes: '1999-12' }), cuerpoGasto({ mes: '2101-01' }),
    cuerpoGasto({ monto: 45 }), cuerpoGasto({ monto: 45.5 }), cuerpoGasto({ monto: '0' }), cuerpoGasto({ monto: '0.00' }), cuerpoGasto({ monto: '-1' }), cuerpoGasto({ monto: '1.234' }), cuerpoGasto({ monto: '1,5' }), cuerpoGasto({ monto: '1e2' }), cuerpoGasto({ monto: ' 5' }), cuerpoGasto({ monto: '' }), cuerpoGasto({ monto: null }), cuerpoGasto({ monto: '12345678901' }), cuerpoGasto({ monto: '.5' }), cuerpoGasto({ monto: '5.' }), cuerpoGasto({ monto: ['5'] }),
    cuerpoGasto({ descripcion: '' }), cuerpoGasto({ descripcion: '   ' }), cuerpoGasto({ descripcion: 'a'.repeat(256) }), cuerpoGasto({ descripcion: 'a\nb' }), cuerpoGasto({ descripcion: 5 }),
    cuerpoGasto({ id_usuario: '9' }), cuerpoGasto({ fecha_registro: '2027-02-01T00:00:00.000Z' }), cuerpoGasto({ periodo_inicio: '2027-02-01' }), cuerpoGasto({ periodo_fin: '2027-02-28' }), cuerpoGasto({ id_gasto: '1' })];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await m.pedir('POST', RUTA_GASTOS, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await m.pedir('POST', RUTA_GASTOS, { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.equal((await m.pedir('POST', RUTA_GASTOS, { token, cuerpo: cuerpoGasto({ descripcion: 'x'.repeat(3000) }) })).estado, 413);
  assert.deepEqual([m.gastos.length, m.auditorias.length], [0, 0]);
  assert.deepEqual(resumen(await m.pedir('POST', RUTA_GASTOS, { token, cuerpo: cuerpoGasto() })), error(403, 'sin_permiso'));
  assert.deepEqual([m.gastos.length, m.auditorias.length], [0, 0]);
});

test('gastos: 401 sin sesión, con token inválido o de Usuario; sin repositorio las rutas no existen; no hay rutas de edición ni borrado', async (t) => {
  const m = await montar(t);
  const token = await m.sesionAdmin();
  const usuario = await m.sesionUsuario();
  for (const t401 of [undefined, 'a'.repeat(40), usuario]) {
    assert.deepEqual(resumen(await m.pedir('GET', RUTA_GASTOS, { token: t401 })), error(401, 'sesion_no_valida'));
    assert.deepEqual(resumen(await m.pedir('POST', RUTA_GASTOS, { token: t401, cuerpo: cuerpoGasto() })), error(401, 'sesion_no_valida'));
  }
  assert.deepEqual(resumen(await m.pedir('POST', RUTA_GASTOS, { crudo: '{no-json' })), error(401, 'sesion_no_valida'));
  for (const [metodo, ruta] of [['PUT', `${RUTA_GASTOS}/1`], ['PATCH', `${RUTA_GASTOS}/1`], ['DELETE', `${RUTA_GASTOS}/1`], ['PUT', RUTA_GASTOS], ['PATCH', RUTA_GASTOS], ['DELETE', RUTA_GASTOS], ['GET', `${RUTA_GASTOS}/1`]]) assert.equal((await m.pedir(metodo, ruta, { token, cuerpo: metodo === 'GET' ? undefined : cuerpoGasto() })).estado, 404, `${metodo} ${ruta}`);
  assert.equal(m.gastos.length, 0);
  const sin = await montar(t, { conGastos: false });
  const tokenSin = await sin.sesionAdmin();
  assert.equal((await sin.pedir('GET', RUTA_GASTOS, { token: tokenSin })).estado, 404);
  assert.equal((await sin.pedir('POST', RUTA_GASTOS, { token: tokenSin, cuerpo: cuerpoGasto() })).estado, 404);
});

const SEMILLA_GASTOS = () => [
  { id_gasto: '1', tipo: 'combustible', periodo_inicio: '2027-02-01', periodo_fin: '2027-02-28', monto: '10.00', descripcion: 'Semana 1', id_usuario: '1', fecha_registro: '2027-02-03T15:00:00.000Z' },
  { id_gasto: '2', tipo: 'transporte', periodo_inicio: '2027-02-01', periodo_fin: '2027-02-28', monto: '20.50', descripcion: null, id_usuario: '1', fecha_registro: '2027-02-04T15:00:00.000Z' },
  { id_gasto: '3', tipo: 'combustible', periodo_inicio: '2027-02-01', periodo_fin: '2027-02-28', monto: '5.25', descripcion: null, id_usuario: '1', fecha_registro: '2027-02-10T15:00:00.000Z' },
  { id_gasto: '4', tipo: 'combustible', periodo_inicio: '2027-03-01', periodo_fin: '2027-03-31', monto: '99.00', descripcion: null, id_usuario: '1', fecha_registro: '2027-03-02T15:00:00.000Z' }
];

test('GET /api/admin/gastos: mes calendario, filtro por tipo, paginación y total por tipo del mes independiente del filtro y de la paginación; sin datos personales', async (t) => {
  const m = await montar(t, { gastos: SEMILLA_GASTOS() });
  const token = await m.sesionAdmin();
  const r = await m.pedir('GET', `${RUTA_GASTOS}?mes=2027-02`, { token });
  assert.deepEqual([r.estado, r.cabeceras.get('cache-control')], [200, 'no-store']);
  assert.deepEqual(r.cuerpo, {
    mes: '2027-02', periodo_inicio: '2027-02-01', periodo_fin: '2027-02-28',
    datos: [
      { id_gasto: '3', tipo: 'combustible', periodo_inicio: '2027-02-01', periodo_fin: '2027-02-28', monto: '5.25', descripcion: null, fecha_registro: '2027-02-10T15:00:00.000Z' },
      { id_gasto: '2', tipo: 'transporte', periodo_inicio: '2027-02-01', periodo_fin: '2027-02-28', monto: '20.50', descripcion: null, fecha_registro: '2027-02-04T15:00:00.000Z' },
      { id_gasto: '1', tipo: 'combustible', periodo_inicio: '2027-02-01', periodo_fin: '2027-02-28', monto: '10.00', descripcion: 'Semana 1', fecha_registro: '2027-02-03T15:00:00.000Z' }
    ],
    paginacion: { pagina: 1, limite: 20, total: 3 },
    totales_por_tipo: [{ tipo: 'combustible', registros: 2, monto_total: '15.25' }, { tipo: 'transporte', registros: 1, monto_total: '20.50' }],
    total_mes: '35.75'
  });
  assert.equal(/admin@example|Admin Uno|id_usuario|correo|nombre_completo/.test(JSON.stringify(r.cuerpo)), false);
  const filtrado = await m.pedir('GET', `${RUTA_GASTOS}?mes=2027-02&tipo=transporte`, { token });
  assert.deepEqual([filtrado.cuerpo.datos.map((d) => d.id_gasto), filtrado.cuerpo.paginacion.total, filtrado.cuerpo.totales_por_tipo, filtrado.cuerpo.total_mes], [['2'], 1, r.cuerpo.totales_por_tipo, '35.75']);
  const pagina = await m.pedir('GET', `${RUTA_GASTOS}?mes=2027-02&pagina=2&limite=2`, { token });
  assert.deepEqual([pagina.cuerpo.datos.map((d) => d.id_gasto), pagina.cuerpo.paginacion, pagina.cuerpo.totales_por_tipo], [['1'], { pagina: 2, limite: 2, total: 3 }, r.cuerpo.totales_por_tipo]);
  const marzo = await m.pedir('GET', `${RUTA_GASTOS}?mes=2027-03`, { token });
  assert.deepEqual([marzo.cuerpo.totales_por_tipo, marzo.cuerpo.total_mes], [[{ tipo: 'combustible', registros: 1, monto_total: '99.00' }, { tipo: 'transporte', registros: 0, monto_total: '0.00' }], '99.00']);
  const vacio = await m.pedir('GET', `${RUTA_GASTOS}?mes=2030-01`, { token });
  assert.deepEqual([vacio.cuerpo.datos, vacio.cuerpo.total_mes, vacio.cuerpo.paginacion.total, vacio.cuerpo.periodo_fin], [[], '0.00', 0, '2030-01-31']);
});

test('GET /api/admin/gastos: sin mes usa el mes en curso de Ecuador; febrero, fin de año y año bisiesto derivan el periodo calendario correcto', async (t) => {
  const m = await montar(t, { gastos: SEMILLA_GASTOS() });
  for (const [instante, mes] of [['2027-02-10T12:00:00.000Z', '2027-02'], ['2027-03-01T04:59:59.999Z', '2027-02'], ['2027-03-01T05:00:00.000Z', '2027-03'], ['2027-01-01T04:59:59.999Z', '2026-12'], ['2028-02-29T12:00:00.000Z', '2028-02']]) {
    const { gastos } = montarServicios(m.almacen, m.doble, { ahora: () => new Date(instante) });
    const r = await gastos.listarGastos(ACTOR, {});
    assert.equal(r.mes, mes, instante);
    assert.equal(m.doble.llamadas.listados.at(-1).periodoInicio, `${mes}-01`);
  }
  const { gastos } = montarServicios(m.almacen, m.doble);
  assert.deepEqual([(await gastos.listarGastos(ACTOR, { mes: '2028-02' })).periodo_fin, (await gastos.listarGastos(ACTOR, { mes: '2026-12' })).periodo_fin, (await gastos.listarGastos(ACTOR, { mes: '2027-02' })).datos.length], ['2028-02-29', '2026-12-31', 3]);
});

test('GET /api/admin/gastos: parámetros inválidos dan 400 antes del permiso, exige gastos.consultar (403) y un fallo de lectura da 503 sin detalles', async (t) => {
  const m = await montar(t, { gastos: SEMILLA_GASTOS(), quitar: [PERMISOS_GASTOS.consultar] });
  const token = await m.sesionAdmin();
  for (const consulta of ['?mes=2027-13', '?mes=2027-2', '?mes=2027-02-01', '?mes=1999-12', '?tipo=otro', '?tipo=Combustible', '?pagina=0', '?pagina=x', '?limite=0', '?limite=51', '?limite=abc', '?x=1', '?mes=2027-01&mes=2027-02', '?tipo=combustible&tipo=transporte']) assert.deepEqual(resumen(await m.pedir('GET', `${RUTA_GASTOS}${consulta}`, { token })), error(400, 'entrada_invalida'), consulta);
  assert.deepEqual(resumen(await m.pedir('GET', RUTA_GASTOS, { token })), error(403, 'sin_permiso'));
  assert.equal(m.doble.llamadas.listados.length, 0);
  const roto = await montar(t, { gastos: SEMILLA_GASTOS(), fallos: { lecturaGastos: true } });
  const caido = await roto.pedir('GET', `${RUTA_GASTOS}?mes=2027-02`, { token: await roto.sesionAdmin() });
  assert.deepEqual([caido.estado, caido.cuerpo], [503, { error: 'no_disponible' }]);
});

test('gastos: la auditoría fallida revierte el gasto, los interbloqueos se reintentan (3 intentos) y las peticiones simultáneas crean una fila cada una', async (t) => {
  const sinAuditoria = await montar(t, { fallos: { auditar: (datos) => datos.accion === 'registrar_gasto' } });
  const r = await sinAuditoria.pedir('POST', RUTA_GASTOS, { token: await sinAuditoria.sesionAdmin(), cuerpo: cuerpoGasto() });
  assert.deepEqual([r.estado, r.cuerpo, sinAuditoria.gastos.length, sinAuditoria.auditorias.length], [503, { error: 'no_disponible' }, 0, 0]);
  const fallaInsercion = await montar(t, { fallos: { gasto: true } });
  const caida = await fallaInsercion.pedir('POST', RUTA_GASTOS, { token: await fallaInsercion.sesionAdmin(), cuerpo: cuerpoGasto() });
  assert.deepEqual([caida.estado, caida.cuerpo, JSON.stringify(caida.cuerpo).includes('secreto')], [503, { error: 'no_disponible' }, false]);
  const reintento = await montar(t, { fallos: { interbloqueosGasto: 1 } });
  assert.deepEqual([(await reintento.pedir('POST', RUTA_GASTOS, { token: await reintento.sesionAdmin(), cuerpo: cuerpoGasto() })).estado, reintento.gastos.length, reintento.auditorias.length], [201, 1, 1]);
  const agota = await montar(t, { fallos: { interbloqueosGasto: 3 } });
  assert.deepEqual(resumen(await agota.pedir('POST', RUTA_GASTOS, { token: await agota.sesionAdmin(), cuerpo: cuerpoGasto() })), error(503, 'conflicto_concurrencia'));
  assert.deepEqual([agota.gastos.length, agota.auditorias.length], [0, 0]);
  const simultaneo = await montar(t);
  const token = await simultaneo.sesionAdmin();
  const dos = await Promise.all([cuerpoGasto({ monto: '1.00' }), cuerpoGasto({ monto: '2.00' })].map((cuerpo) => simultaneo.pedir('POST', RUTA_GASTOS, { token, cuerpo })));
  assert.deepEqual([dos.map((x) => x.estado), simultaneo.gastos.map((g) => g.id_gasto).sort(), simultaneo.auditorias.length], [[201, 201], ['1', '2'], 2]);
});

test('servicios de pérdidas y gastos exigen sus dependencias', () => {
  assert.throws(() => crearGastosService({}), TypeError);
  assert.throws(() => crearGastosService({ repositorio: { crearGasto: async () => {} }, autorizarPermisos: async () => {}, enTransaccion: async () => {}, crearAuditoria: async () => {} }), TypeError);
  assert.throws(() => crearGastosRepository({}), TypeError);
  assert.deepEqual(PERMISOS_GASTOS, { consultar: 'gastos.consultar', gestionar: 'gastos.gestionar' });
});

function sequelizeFalso(respuestas = []) {
  const llamadas = [];
  return { llamadas, query: async (sql, opciones) => { llamadas.push([sql, opciones]); const siguiente = respuestas.shift(); if (siguiente instanceof Error) throw siguiente; return siguiente ?? []; } };
}

test('repositorio de inventario: costo leído con FOR SHARE, pérdida valorada y listado con parámetros enlazados, sin valores en el SQL y con errores clasificados', async () => {
  const modelos = { inventarioModel: { findOne: async () => null }, movimientoModel: { create: async () => ({}) } };
  const t = { id: 1 };
  const fecha = new Date('2027-02-10T15:00:00.000Z');
  const falso = sequelizeFalso([[{ costo_adquisicion: '5.5' }], [], [{ costo_adquisicion: null }], [77, 1]]);
  const repo = crearInventarioRepository({ sequelize: falso, ...modelos });
  assert.equal(await repo.leerCostoProducto('10', t), '5.50');
  assert.match(falso.llamadas[0][0], /^SELECT p\.costo_adquisicion FROM productos p WHERE p\.id_producto = CAST\(\$idProducto AS SIGNED\) FOR SHARE$/);
  assert.deepEqual([falso.llamadas[0][1].bind, falso.llamadas[0][1].transaction === t], [{ idProducto: '10' }, true]);
  assert.equal(await repo.leerCostoProducto('10', t), null);
  assert.equal(await repo.leerCostoProducto('10', t), null);
  const entrada = { idMovimiento: '1001', idProducto: '10', idUsuario: '1', causa: 'danado', cantidad: 3, costoUnitario: '2.50', valorPerdida: '7.50', observacion: null, fecha };
  assert.deepEqual(await repo.crearPerdidaValorada(entrada, t), { id_perdida: '77' });
  assert.match(falso.llamadas[3][0], /^INSERT INTO perdidas_inventario \(id_movimiento, id_producto, id_usuario, causa, cantidad, costo_unitario, valor_perdida, observacion, fecha, created_at, updated_at\) VALUES \(CAST\(\$idMovimiento AS SIGNED\), CAST\(\$idProducto AS SIGNED\), CAST\(\$idUsuario AS SIGNED\), \$causa, \$cantidad, \$costoUnitario, \$valorPerdida, \$observacion, \$fecha, \$fecha, \$fecha\)$/);
  assert.deepEqual(falso.llamadas[3][1].bind, { idMovimiento: '1001', idProducto: '10', idUsuario: '1', causa: 'danado', cantidad: 3, costoUnitario: '2.50', valorPerdida: '7.50', observacion: null, fecha });
  await assert.rejects(repo.leerCostoProducto('10'), { codigo: 'transaccion_requerida' });
  await assert.rejects(repo.leerCostoProducto('010', t), { codigo: 'entrada_invalida' });
  await assert.rejects(repo.crearPerdidaValorada(entrada), { codigo: 'transaccion_requerida' });
  for (const cambios of [{ idMovimiento: 'x' }, { idProducto: '01' }, { idUsuario: null }, { causa: 'perdido' }, { cantidad: 0 }, { cantidad: 1.5 }, { costoUnitario: '-1' }, { costoUnitario: 2.5 }, { valorPerdida: '7.501' }, { observacion: 5 }, { fecha: 'hoy' }]) await assert.rejects(repo.crearPerdidaValorada({ ...entrada, ...cambios }, t), { codigo: 'entrada_invalida' }, JSON.stringify(cambios));
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo']]) await assert.rejects(crearInventarioRepository({ sequelize: sequelizeFalso([Object.assign(new Error('INSERT secreto'), { original: { errno } })]), ...modelos }).crearPerdidaValorada(entrada, t), (e) => e.codigo === codigo && !e.message.includes('secreto'));
  await assert.rejects(crearInventarioRepository({ sequelize: sequelizeFalso([new Error('INSERT secreto')]), ...modelos }).crearPerdidaValorada(entrada, t), (e) => e.codigo === 'escritura_fallida' && !e.message.includes('secreto'));
  await assert.rejects(crearInventarioRepository({ sequelize: sequelizeFalso([[{ costo_adquisicion: 'x' }]]), ...modelos }).leerCostoProducto('10', t), { codigo: 'consulta_fallida' });
  const listado = sequelizeFalso([[{ id_perdida: 9, fecha, nombre: 'Cerveza Lager', causa: 'roto', cantidad: 2, costo_unitario: '2.5', valor_perdida: '5' }], [{ total: 21, valor_total: '105.5' }]]);
  const resultado = await crearInventarioRepository({ sequelize: listado, ...modelos }).listarPerdidas({ inicio: new Date('2027-02-01T05:00:00.000Z'), fin: new Date('2027-03-01T05:00:00.000Z'), idProducto: '10', pagina: 2, limite: 20 });
  assert.deepEqual(resultado, { total: 21, valorTotal: '105.50', filas: [{ id_perdida: '9', fecha: '2027-02-10T15:00:00.000Z', producto: 'Cerveza Lager', causa: 'roto', cantidad: 2, costo_unitario: '2.50', valor_perdida: '5.00' }] });
  assert.match(listado.llamadas[0][0], /FROM perdidas_inventario pi JOIN productos p ON p\.id_producto = pi\.id_producto WHERE pi\.fecha >= \$inicio AND pi\.fecha < \$fin AND pi\.id_producto = CAST\(\$idProducto AS SIGNED\) ORDER BY pi\.fecha DESC, pi\.id_perdida DESC LIMIT 20 OFFSET 20$/);
  assert.match(listado.llamadas[1][0], /^SELECT COUNT\(\*\) AS total, COALESCE\(SUM\(pi\.valor_perdida\), 0\) AS valor_total FROM perdidas_inventario pi JOIN productos p/);
  for (const [sql] of listado.llamadas) assert.equal(/2027|'10'/.test(sql), false, sql);
  assert.deepEqual(Object.keys(listado.llamadas[0][1].bind).sort(), ['fin', 'idProducto', 'inicio']);
  const ahora = new Date('2027-02-01T05:00:00.000Z');
  for (const entradaMala of [{ inicio: 'x', fin: ahora, pagina: 1, limite: 20 }, { inicio: ahora, fin: ahora, pagina: 0, limite: 20 }, { inicio: ahora, fin: ahora, pagina: 1, limite: 101 }, { inicio: ahora, fin: ahora, pagina: 1, limite: 20, idProducto: '01' }]) await assert.rejects(crearInventarioRepository({ sequelize: sequelizeFalso(), ...modelos }).listarPerdidas(entradaMala), { codigo: 'entrada_invalida' });
});

test('repositorio de gastos: INSERT y consultas con parámetros enlazados, totales por tipo con GROUP BY, validación y errores clasificados sin SQL', async () => {
  const t = { id: 1 };
  const fecha = new Date('2027-02-10T15:00:00.000Z');
  const falso = sequelizeFalso([[88, 1]]);
  const repo = crearGastosRepository({ sequelize: falso });
  const entrada = { tipo: 'combustible', periodoInicio: '2027-02-01', periodoFin: '2027-02-28', monto: '45.50', descripcion: 'Gasolina', idUsuario: '1', fecha };
  assert.deepEqual(await repo.crearGasto(entrada, t), { id_gasto: '88' });
  assert.match(falso.llamadas[0][0], /^INSERT INTO gastos_operativos \(tipo, periodo_inicio, periodo_fin, monto, descripcion, id_usuario, fecha_registro, created_at, updated_at\) VALUES \(\$tipo, \$periodoInicio, \$periodoFin, \$monto, \$descripcion, CAST\(\$idUsuario AS SIGNED\), \$fecha, \$fecha, \$fecha\)$/);
  assert.deepEqual([falso.llamadas[0][1].bind, falso.llamadas[0][1].transaction === t], [{ tipo: 'combustible', periodoInicio: '2027-02-01', periodoFin: '2027-02-28', monto: '45.50', descripcion: 'Gasolina', idUsuario: '1', fecha }, true]);
  assert.equal(/UPDATE|DELETE/.test(falso.llamadas[0][0]), false);
  await assert.rejects(repo.crearGasto(entrada), { codigo: 'transaccion_requerida' });
  for (const cambios of [{ tipo: 'otro' }, { periodoInicio: '2027-02-30' }, { periodoFin: 'x' }, { monto: 45.5 }, { monto: '-1' }, { descripcion: 5 }, { idUsuario: '01' }, { fecha: 'hoy' }]) await assert.rejects(repo.crearGasto({ ...entrada, ...cambios }, t), { codigo: 'entrada_invalida' }, JSON.stringify(cambios));
  for (const [errno, codigo] of [[1213, 'interbloqueo'], [1205, 'espera_bloqueo']]) await assert.rejects(crearGastosRepository({ sequelize: sequelizeFalso([Object.assign(new Error('INSERT secreto'), { original: { errno } })]) }).crearGasto(entrada, t), (e) => e.codigo === codigo && !e.message.includes('secreto'));
  await assert.rejects(crearGastosRepository({ sequelize: sequelizeFalso([new Error('INSERT secreto')]) }).crearGasto(entrada, t), (e) => e.codigo === 'escritura_fallida' && !e.message.includes('secreto'));
  const listado = sequelizeFalso([[{ id_gasto: 5, tipo: 'transporte', periodo_inicio: '2027-02-01', periodo_fin: '2027-02-28', monto: '20.5', descripcion: null, fecha_registro: fecha }], [{ total: 1 }], [{ tipo: 'combustible', registros: 2, monto_total: '15.25' }, { tipo: 'transporte', registros: 1, monto_total: '20.5' }]]);
  const resultado = await crearGastosRepository({ sequelize: listado }).listarGastos({ periodoInicio: '2027-02-01', tipo: 'transporte', pagina: 1, limite: 20 });
  assert.deepEqual(resultado, { total: 1, totales: [{ tipo: 'combustible', registros: 2, monto_total: '15.25' }, { tipo: 'transporte', registros: 1, monto_total: '20.50' }], filas: [{ id_gasto: '5', tipo: 'transporte', periodo_inicio: '2027-02-01', periodo_fin: '2027-02-28', monto: '20.50', descripcion: null, fecha_registro: '2027-02-10T15:00:00.000Z' }] });
  assert.match(listado.llamadas[0][0], /FROM gastos_operativos g WHERE g\.periodo_inicio = \$periodoInicio AND g\.tipo = \$tipo ORDER BY g\.fecha_registro DESC, g\.id_gasto DESC LIMIT 20 OFFSET 0$/);
  assert.match(listado.llamadas[2][0], /WHERE g\.periodo_inicio = \$periodoInicio GROUP BY g\.tipo ORDER BY g\.tipo ASC$/);
  assert.deepEqual([listado.llamadas[0][1].bind, listado.llamadas[2][1].bind], [{ periodoInicio: '2027-02-01', tipo: 'transporte' }, { periodoInicio: '2027-02-01' }]);
  for (const [sql] of listado.llamadas) assert.equal(/2027|transporte/.test(sql), false, sql);
  for (const malo of [{ periodoInicio: '2027-02-30', pagina: 1, limite: 20 }, { periodoInicio: '2027-02-01', pagina: 0, limite: 20 }, { periodoInicio: '2027-02-01', pagina: 1, limite: 51 }, { periodoInicio: '2027-02-01', tipo: 'otro', pagina: 1, limite: 20 }]) await assert.rejects(crearGastosRepository({ sequelize: sequelizeFalso() }).listarGastos(malo), { codigo: 'entrada_invalida' });
  await assert.rejects(crearGastosRepository({ sequelize: sequelizeFalso([new Error('SELECT secreto')]) }).listarGastos({ periodoInicio: '2027-02-01', pagina: 1, limite: 20 }), (e) => e.codigo === 'consulta_fallida' && !e.message.includes('secreto'));
});
