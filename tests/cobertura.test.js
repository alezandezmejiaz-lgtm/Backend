import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { crearCoberturaService, leerCoberturaDeEntorno, resolverEntregaDomicilio } from '../src/services/coberturaService.js';
import { crearCotizacionService } from '../src/services/cotizacionService.js';
import { crearPedidoService, ErrorPedido } from '../src/services/pedidoService.js';
import { BORDE_INCLUSIVO, ErrorCobertura, RUTA_COBERTURA_PREDETERMINADA, coordenadasValidas, interpretarGeoJson, leerPoligonoDesdeArchivo, puntoDentro } from '../src/utils/cobertura.js';
import { crearGestorToken } from '../src/utils/cotizacionToken.js';
import { COSTO_ENTREGA_DOMICILIO, COSTO_ENTREGA_RETIRO, costoEntregaCentimos, leerCostoDomicilio } from '../src/utils/entrega.js';
import { CLAVE, CONFIGURACION, INICIO, configuracionAbierta, crearAlmacen, cuerpoPedido, emitirCotizacion } from './dobles/pedidoDobles.js';

const cuadrado = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const poligono = (coordinates, type = 'Polygon') => interpretarGeoJson({ type, coordinates });
const CENTRO_JUNIN = { latitud: '-0.93440000', longitud: '-80.21280000' };
const CALCETA = { latitud: '-0.84500000', longitud: '-80.16000000' };
const DENTRO_DE_LA_CAJA_FUERA_DEL_CANTON = { latitud: '-0.87000000', longitud: '-80.10000000' };

function archivoTemporal(t, contenido) {
  const carpeta = mkdtempSync(join(tmpdir(), 'cobertura-'));
  t.after(() => rmSync(carpeta, { recursive: true, force: true }));
  const ruta = join(carpeta, 'poligono.geojson');
  writeFileSync(ruta, contenido);
  return ruta;
}

test('polígono sintético: dentro, fuera, borde y vértice cuentan según el borde inclusivo', () => {
  const p = poligono([cuadrado(0, 0, 10, 10)]);
  assert.equal(BORDE_INCLUSIVO, true);
  assert.deepEqual([puntoDentro(p, 5, 5), puntoDentro(p, 11, 5), puntoDentro(p, 5, -1), puntoDentro(p, 5, 11)], [true, false, false, false]);
  assert.deepEqual([puntoDentro(p, 5, 0), puntoDentro(p, 5, 10), puntoDentro(p, 0, 5), puntoDentro(p, 10, 5)], [true, true, true, true]);
  assert.deepEqual([puntoDentro(p, 0, 0), puntoDentro(p, 10, 10), puntoDentro(p, 0, 10), puntoDentro(p, 10, 0)], [true, true, true, true]);
  assert.equal(puntoDentro(p, 10.000001, 5), false);
});

test('polígono sintético con hueco: el hueco queda fuera y su borde cuenta como borde del polígono', () => {
  const p = poligono([cuadrado(0, 0, 10, 10), cuadrado(4, 4, 6, 6)]);
  assert.deepEqual([puntoDentro(p, 2, 2), puntoDentro(p, 5, 5), puntoDentro(p, 8, 5)], [true, false, true]);
  assert.deepEqual([puntoDentro(p, 4, 5), puntoDentro(p, 5, 6), puntoDentro(p, 4, 4)], [true, true, true]);
});

test('MultiPolygon: acepta cada parte, rechaza el espacio entre partes y respeta los huecos de cada parte', () => {
  const p = poligono([[cuadrado(0, 0, 4, 4)], [cuadrado(10, 10, 14, 14), cuadrado(11, 11, 13, 13)]], 'MultiPolygon');
  assert.deepEqual([puntoDentro(p, 2, 2), puntoDentro(p, 10.5, 10.5), puntoDentro(p, 12, 12), puntoDentro(p, 7, 7), puntoDentro(p, 4, 4)], [true, true, false, false, true]);
});

test('polígono cóncavo: el rayo cuenta bien las entradas y salidas', () => {
  const ele = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10], [0, 0]];
  const p = poligono([ele]);
  assert.deepEqual([puntoDentro(p, 2, 8), puntoDentro(p, 8, 2), puntoDentro(p, 8, 8), puntoDentro(p, 4, 4)], [true, true, false, true]);
});

test('coordenadas inválidas: no finitas, no numéricas o fuera de rango nunca están dentro', () => {
  const p = poligono([cuadrado(0, 0, 10, 10)]);
  for (const [lat, lng] of [[NaN, 5], [5, Infinity], ['5', '5'], [null, 5], [undefined, undefined], [91, 5], [-91, 5], [5, 181], [5, -181], [{}, []]]) {
    assert.equal(puntoDentro(p, lat, lng), false, `${lat},${lng}`);
    assert.equal(coordenadasValidas(lat, lng), false);
  }
  assert.deepEqual([coordenadasValidas(90, 180), coordenadasValidas(-90, -180), coordenadasValidas(0, 0)], [true, true, true]);
  assert.equal(puntoDentro(null, 5, 5), false);
  assert.equal(puntoDentro({ poligonos: [], caja: { minX: 0, minY: 0, maxX: 10, maxY: 10 } }, 5, 5), false);
});

test('interpretarGeoJson acepta Feature y FeatureCollection de una sola entidad y rechaza lo no válido', () => {
  const geometria = { type: 'Polygon', coordinates: [cuadrado(0, 0, 10, 10)] };
  assert.equal(puntoDentro(interpretarGeoJson({ type: 'Feature', geometry: geometria }), 5, 5), true);
  assert.equal(puntoDentro(interpretarGeoJson({ type: 'FeatureCollection', features: [{ type: 'Feature', bbox: [0, 0, 10, 10], geometry: geometria }] }), 5, 5), true);
  const sinCerrar = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const invalidos = [
    null, [], 'texto', {}, { type: 'Point', coordinates: [0, 0] },
    { type: 'Polygon', coordinates: [] }, { type: 'Polygon', coordinates: [sinCerrar] },
    { type: 'Polygon', coordinates: [[[0, 0], [1, 1], [0, 0]]] },
    { type: 'Polygon', coordinates: [[[0, 0, 5], [10, 0, 5], [10, 10, 5], [0, 0, 5]]] },
    { type: 'Polygon', coordinates: [cuadrado(0, 0, 10, 200)] },
    { type: 'Polygon', coordinates: [cuadrado(0, 0, 10, 10).map(([x, y]) => [x, y === 10 ? 95 : y])] },
    { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [NaN, 10], [0, 0]]] },
    { type: 'Polygon', coordinates: [[['0', 0], [10, 0], [10, 10], [0, 0]]] },
    { type: 'MultiPolygon', coordinates: [] },
    { type: 'FeatureCollection', features: [] },
    { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: geometria }, { type: 'Feature', geometry: geometria }] },
    { type: 'Feature', geometry: null },
    { type: 'Feature', bbox: [0, 0, 5, 5], geometry: geometria },
    { type: 'Feature', bbox: [10, 10, 0, 0], geometry: geometria },
    { type: 'Feature', bbox: [0, 0, 10], geometry: geometria }
  ];
  for (const objeto of invalidos) assert.throws(() => interpretarGeoJson(objeto), ErrorCobertura, JSON.stringify(objeto));
});

test('archivo faltante, vacío, corrupto o con geometría inválida lanza ErrorCobertura sin detalles', (t) => {
  const carpeta = mkdtempSync(join(tmpdir(), 'cobertura-'));
  t.after(() => rmSync(carpeta, { recursive: true, force: true }));
  for (const ruta of [join(carpeta, 'no-existe.geojson'), '', undefined, 42, archivoTemporal(t, ''), archivoTemporal(t, '{no-json'), archivoTemporal(t, '[]'), archivoTemporal(t, JSON.stringify({ type: 'Point', coordinates: [0, 0] }))]) {
    assert.throws(() => leerPoligonoDesdeArchivo(ruta), (error) => error instanceof ErrorCobertura && !error.message.includes(carpeta));
  }
  assert.equal(puntoDentro(leerPoligonoDesdeArchivo(archivoTemporal(t, JSON.stringify({ type: 'Polygon', coordinates: [cuadrado(0, 0, 10, 10)] }))), 5, 5), true);
});

test('GeoJSON real de Junín (OSM 112899): centro dentro, Calceta y puntos fuera de la caja o del cantón fuera, vértices y esquinas de la caja', () => {
  const p = leerPoligonoDesdeArchivo(RUTA_COBERTURA_PREDETERMINADA);
  const punto = ({ latitud, longitud }) => puntoDentro(p, Number(latitud), Number(longitud));
  assert.equal(punto(CENTRO_JUNIN), true);
  assert.equal(punto({ latitud: '-0.9500', longitud: '-80.1400' }), true);
  assert.equal(punto(CALCETA), false);
  assert.equal(punto(DENTRO_DE_LA_CAJA_FUERA_DEL_CANTON), false);
  for (const [lat, lng] of [[-0.5, -80.1], [-1.5, -80.1], [-0.93, -79.5], [-0.93, -81], [0, 0], [-2.1467, -79.9654], [-0.2, -78.5]]) assert.equal(puntoDentro(p, lat, lng), false, `${lat},${lng}`);
  assert.deepEqual([p.caja.minX, p.caja.minY, p.caja.maxX, p.caja.maxY], [-80.2997554, -1.0221629, -80.0640564, -0.8570406]);
  assert.equal(puntoDentro(p, p.caja.minY, p.caja.minX), false);
  assert.equal(puntoDentro(p, p.caja.maxY, p.caja.maxX), false);
  const anillo = p.poligonos[0][0];
  assert.deepEqual([p.poligonos.length, p.poligonos[0].length, anillo.length], [1, 1, 523]);
  for (const indice of [0, 100, 261, 521]) assert.equal(puntoDentro(p, anillo[indice][1], anillo[indice][0]), true, `vértice ${indice}`);
});

test('atribución versionada junto al GeoJSON y GeoJSON original sin modificar', () => {
  const texto = readFileSync(new URL('../src/data/cobertura/ATRIBUCION.txt', import.meta.url), 'utf8');
  assert.equal(texto.trim(), '© OpenStreetMap contributors, ODbL 1.0, relación 112899, obtenida de Nominatim el 2026-12-23');
  const crudo = JSON.parse(readFileSync(RUTA_COBERTURA_PREDETERMINADA, 'utf8'));
  assert.deepEqual([crudo.features.length, crudo.features[0].properties.osm_id, crudo.features[0].geometry.type], [1, 112899, 'Polygon']);
});

test('crearCoberturaService.evaluar: dentro, fuera, inválido y no_configurada', () => {
  const servicio = crearCoberturaService({ poligono: leerPoligonoDesdeArchivo(RUTA_COBERTURA_PREDETERMINADA) });
  assert.equal(servicio.configurada, true);
  assert.deepEqual(servicio.evaluar(CENTRO_JUNIN), { resultado: 'dentro' });
  assert.deepEqual(servicio.evaluar({ latitud: -0.9344, longitud: -80.2128 }), { resultado: 'dentro' });
  assert.deepEqual(servicio.evaluar(CALCETA), { resultado: 'fuera' });
  for (const punto of [undefined, null, {}, { latitud: '-0.93' }, { latitud: 'abc', longitud: '1' }, { latitud: '91.00000000', longitud: '0' }, { latitud: '0', longitud: '181' }, { latitud: '-0.123456789', longitud: '-80.1' }, { latitud: NaN, longitud: 0 }, { latitud: '1e2', longitud: '0' }, { latitud: ' 1', longitud: '0' }, { latitud: [], longitud: {} }]) {
    assert.deepEqual(servicio.evaluar(punto), { resultado: 'invalido' }, JSON.stringify(punto));
  }
  for (const poligonoNoValido of [undefined, null, {}, { poligonos: [], caja: {} }, 'x']) {
    const sin = crearCoberturaService({ poligono: poligonoNoValido });
    assert.deepEqual([sin.configurada, sin.evaluar(CENTRO_JUNIN), sin.evaluar(null)], [false, { resultado: 'no_configurada' }, { resultado: 'no_configurada' }]);
  }
  assert.equal(crearCoberturaService().configurada, false);
});

test('leerCoberturaDeEntorno: valor por defecto versionado, ruta configurable y falla cerrada', (t) => {
  assert.equal(leerCoberturaDeEntorno({}).configurada, true);
  assert.equal(leerCoberturaDeEntorno({ COBERTURA_GEOJSON: RUTA_COBERTURA_PREDETERMINADA }).configurada, true);
  const propia = archivoTemporal(t, JSON.stringify({ type: 'Polygon', coordinates: [cuadrado(0, 0, 10, 10)] }));
  const propio = leerCoberturaDeEntorno({ COBERTURA_GEOJSON: propia });
  assert.deepEqual([propio.configurada, propio.evaluar({ latitud: '5', longitud: '5' }), propio.evaluar(CENTRO_JUNIN)], [true, { resultado: 'dentro' }, { resultado: 'fuera' }]);
  for (const valor of [join(tmpdir(), 'no-existe-cobertura.geojson'), archivoTemporal(t, '{corrupto'), '', '   ', 5]) {
    const cerrado = leerCoberturaDeEntorno({ COBERTURA_GEOJSON: valor });
    assert.deepEqual([cerrado.configurada, cerrado.evaluar(CENTRO_JUNIN)], [false, { resultado: 'no_configurada' }], String(valor));
  }
});

test('resolverEntregaDomicilio: cada resultado y el titular que se consulta', async () => {
  const cobertura = crearCoberturaService({ poligono: leerPoligonoDesdeArchivo(RUTA_COBERTURA_PREDETERMINADA) });
  const llamadas = [];
  const con = (direccion) => resolverEntregaDomicilio({ cobertura, leerDireccion: async (...args) => { llamadas.push(args); if (direccion instanceof Error) throw direccion; return direccion; }, idDireccion: '5', idUsuario: '7' });
  assert.deepEqual(await con(CENTRO_JUNIN), { resultado: 'dentro', punto: CENTRO_JUNIN });
  assert.deepEqual(llamadas, [['5', '7']]);
  assert.deepEqual(await con({ latitud: -0.9344, longitud: -80.2128 }), { resultado: 'dentro', punto: { latitud: '-0.93440000', longitud: '-80.21280000' } });
  assert.deepEqual(await con(CALCETA), { resultado: 'fuera' });
  assert.deepEqual(await con({ latitud: null, longitud: null }), { resultado: 'sin_ubicacion' });
  assert.deepEqual(await con({ latitud: '-0.93', longitud: null }), { resultado: 'invalido' });
  assert.deepEqual(await con({ latitud: 'x', longitud: 'y' }), { resultado: 'invalido' });
  assert.deepEqual(await con(null), { resultado: 'invalido' });
  assert.deepEqual(await con(new Error('SELECT secreto-interno')), { resultado: 'no_disponible' });
  const sinPoligono = crearCoberturaService({});
  llamadas.length = 0;
  assert.deepEqual(await resolverEntregaDomicilio({ cobertura: sinPoligono, leerDireccion: async () => { llamadas.push(1); return CENTRO_JUNIN; }, idDireccion: '5', idUsuario: '7' }), { resultado: 'no_configurada' });
  assert.deepEqual(await resolverEntregaDomicilio({ cobertura, idDireccion: '5', idUsuario: '7' }), { resultado: 'no_configurada' });
  assert.deepEqual(await resolverEntregaDomicilio({ cobertura, leerDireccion: async () => CENTRO_JUNIN, idDireccion: '05', idUsuario: '7' }), { resultado: 'invalido' });
  assert.equal(llamadas.length, 0);
});

const PRODUCTOS = [{ id_producto: '1', nombre: 'Vino ficticio', precio: '10.50', disponible: true }, { id_producto: '2', nombre: 'Ron ficticio', precio: '5.00', disponible: true }];
const COBERTURA_REAL = () => crearCoberturaService({ poligono: leerPoligonoDesdeArchivo(RUTA_COBERTURA_PREDETERMINADA) });
const cuerpoCotizacion = (cambios = {}) => ({ modalidad_entrega: 'domicilio', id_direccion: '5', detalles: [{ id_producto: '1', cantidad: 2 }, { id_producto: '2', cantidad: 1 }], ...cambios });

function montarCotizacion({ cobertura = COBERTURA_REAL(), direccion = CENTRO_JUNIN, sinLector = false } = {}) {
  const llamadas = { direccion: [], productos: 0 };
  const servicio = crearCotizacionService({
    configuracion: CONFIGURACION,
    leerProductosPorIds: async (ids) => { llamadas.productos += 1; return PRODUCTOS.filter((p) => ids.includes(p.id_producto)); },
    ahoraSegundos: () => INICIO,
    generarIdCotizacion: () => 'AAAAAAAAAAAAAAAAAAAAAA',
    cobertura,
    leerDireccion: sinLector ? undefined : async (idDireccion, idUsuario) => { llamadas.direccion.push([idDireccion, idUsuario]); if (direccion instanceof Error) throw direccion; return direccion; }
  });
  return { servicio, llamadas };
}

const rechaza = (promesa, estado, codigo) => assert.rejects(promesa, { estado, codigo });

test('cotización a domicilio dentro de Junín: continúa, firma id_direccion y el punto validado, costo de entrega 0.00 y sin campo de atribución', async () => {
  const { servicio, llamadas } = montarCotizacion();
  const { cotizacion } = await servicio.cotizar(cuerpoCotizacion(), '7');
  assert.deepEqual(llamadas.direccion, [['5', '7']]);
  assert.deepEqual([cotizacion.modalidad_entrega, cotizacion.costo_entrega, cotizacion.subtotal, cotizacion.total_cotizado], ['domicilio', '5.00', '26.00', '31.00']);
  assert.deepEqual(Object.keys(cotizacion).sort(), ['avisos', 'costo_entrega', 'detalles', 'emitida_en', 'hora_servidor', 'id_cotizacion', 'modalidad_entrega', 'subtotal', 'token', 'total_cotizado', 'vigencia_segundos', 'vigente_hasta']);
  const verificada = crearGestorToken({ claves: { k1: CLAVE }, kidActivo: 'k1' }).verificar(cotizacion.token, { idUsuario: '7', ahoraSegundos: INICIO });
  assert.equal(verificada.valido, true);
  assert.deepEqual([verificada.carga.id_direccion, verificada.carga.punto_entrega], ['5', CENTRO_JUNIN]);
  assert.deepEqual([verificada.carga.subtotal, verificada.carga.costo_entrega, verificada.carga.total], ['26.00', '5.00', '31.00']);
});

test('costo de entrega: 5.00 en domicilio y 0.00 en retiro con aritmética decimal exacta, y costo configurable y validado', async () => {
  const { servicio } = montarCotizacion();
  const lineas = [{ id_producto: '1', cantidad: 3 }];
  const domicilio = (await servicio.cotizar(cuerpoCotizacion({ detalles: lineas }), '7')).cotizacion;
  assert.deepEqual([domicilio.subtotal, domicilio.costo_entrega, domicilio.total_cotizado], ['31.50', '5.00', '36.50']);
  const retiro = (await servicio.cotizar({ modalidad_entrega: 'retiro', detalles: lineas }, '7')).cotizacion;
  assert.deepEqual([retiro.subtotal, retiro.costo_entrega, retiro.total_cotizado], ['31.50', '0.00', '31.50']);
  assert.deepEqual([COSTO_ENTREGA_DOMICILIO, COSTO_ENTREGA_RETIRO, leerCostoDomicilio(), leerCostoDomicilio('7.5'), costoEntregaCentimos('domicilio', 500n), costoEntregaCentimos('retiro', 500n)], ['5.00', '0.00', 500n, 750n, 500n, 0n]);
  for (const invalido of ['', '0', '0.00', '-1', '1.234', '5,00', 5, null, 'abc']) assert.throws(() => leerCostoDomicilio(invalido), TypeError, String(invalido));
  const propio = crearCotizacionService({ configuracion: CONFIGURACION, leerProductosPorIds: async (ids) => PRODUCTOS.filter((p) => ids.includes(p.id_producto)), ahoraSegundos: () => INICIO, generarIdCotizacion: () => 'AAAAAAAAAAAAAAAAAAAAAA', cobertura: COBERTURA_REAL(), leerDireccion: async () => CENTRO_JUNIN, costoEntregaDomicilio: '7.25' });
  assert.deepEqual([(await propio.cotizar(cuerpoCotizacion({ detalles: lineas }), '7')).cotizacion.total_cotizado], ['38.75']);
  assert.throws(() => crearCotizacionService({ configuracion: CONFIGURACION, leerProductosPorIds: async () => [], ahoraSegundos: () => 1, costoEntregaDomicilio: '0.00' }), TypeError);
});

test('cotización a domicilio: fuera de Junín (incluida Calceta) 422, sin ubicación 422, inválida o inexistente 400, sin polígono 409 y fallo de lectura 503 sin datos', async () => {
  await rechaza(montarCotizacion({ direccion: CALCETA }).servicio.cotizar(cuerpoCotizacion(), '7'), 422, 'fuera_de_cobertura');
  await rechaza(montarCotizacion({ direccion: DENTRO_DE_LA_CAJA_FUERA_DEL_CANTON }).servicio.cotizar(cuerpoCotizacion(), '7'), 422, 'fuera_de_cobertura');
  await rechaza(montarCotizacion({ direccion: { latitud: null, longitud: null } }).servicio.cotizar(cuerpoCotizacion(), '7'), 422, 'direccion_sin_ubicacion');
  for (const direccion of [{ latitud: 'abc', longitud: '1' }, { latitud: '95.00000000', longitud: '1' }, { latitud: '-0.93', longitud: null }, null]) await rechaza(montarCotizacion({ direccion }).servicio.cotizar(cuerpoCotizacion(), '7'), 400, 'entrada_invalida');
  const sinPoligono = montarCotizacion({ cobertura: crearCoberturaService({}) });
  await rechaza(sinPoligono.servicio.cotizar(cuerpoCotizacion(), '7'), 409, 'cobertura_no_configurada');
  assert.deepEqual([sinPoligono.llamadas.direccion.length, sinPoligono.llamadas.productos], [0, 0]);
  await rechaza(montarCotizacion({ sinLector: true }).servicio.cotizar(cuerpoCotizacion(), '7'), 409, 'cobertura_no_configurada');
  const falla = montarCotizacion({ direccion: new Error('SELECT secreto-interno') });
  await assert.rejects(falla.servicio.cotizar(cuerpoCotizacion(), '7'), (error) => error.estado === 503 && error.codigo === 'no_disponible' && !JSON.stringify(error).includes('secreto'));
  assert.equal(falla.llamadas.productos, 0);
});

test('cotización de retiro no valida ubicación: no consulta la dirección ni exige polígono', async () => {
  const { servicio, llamadas } = montarCotizacion({ cobertura: crearCoberturaService({}) });
  const { cotizacion } = await servicio.cotizar({ modalidad_entrega: 'retiro', detalles: [{ id_producto: '1', cantidad: 1 }] }, '7');
  assert.deepEqual([cotizacion.modalidad_entrega, llamadas.direccion.length], ['retiro', 0]);
  const claves = crearGestorToken({ claves: { k1: CLAVE }, kidActivo: 'k1' }).verificar(cotizacion.token, { idUsuario: '7' }).carga;
  assert.deepEqual([Object.hasOwn(claves, 'id_direccion'), Object.hasOwn(claves, 'punto_entrega')], [false, false]);
});

test('token: punto_entrega solo en domicilio, con texto decimal en rango', () => {
  const gestor = crearGestorToken({ claves: { k1: CLAVE }, kidActivo: 'k1' });
  assert.throws(() => emitirCotizacion({ cambios: { punto_entrega: CENTRO_JUNIN } }), TypeError);
  for (const punto of [{ latitud: -0.93, longitud: -80.21 }, { latitud: '-0.93' }, { latitud: '95', longitud: '0' }, { latitud: '0', longitud: '181' }, { latitud: 'x', longitud: 'y' }, { latitud: '0', longitud: '0', extra: '1' }, null, 'texto']) {
    assert.throws(() => emitirCotizacion({ modalidad_entrega: 'domicilio', id_direccion: '5', cambios: { punto_entrega: punto } }), TypeError, JSON.stringify(punto));
  }
  const { token } = emitirCotizacion({ modalidad_entrega: 'domicilio', id_direccion: '5', cambios: { punto_entrega: CENTRO_JUNIN } });
  assert.equal(gestor.verificar(token).valido, true);
});

const edadVerificada = async () => ({ resultado: 'verificada', metodo: 'doble_prueba' });
const DOMICILIO_HABILITADO = configuracionAbierta({ modalidades_json: { retiro: true } });
const DOMICILIO_EXPLICITO = configuracionAbierta({ modalidades_json: { retiro: true, domicilio: true } });

function montarPedido({ cobertura = COBERTURA_REAL(), direccion = CENTRO_JUNIN, configuracion = DOMICILIO_HABILITADO, sinLector = false } = {}) {
  const almacen = crearAlmacen({ configuracion });
  const llamadas = [];
  const estado = { direccion };
  const servicio = crearPedidoService({
    configuracion: CONFIGURACION,
    repositorio: almacen.repositorio,
    enTransaccion: almacen.enTransaccion,
    ahoraSegundos: () => INICIO,
    verificarEdad: edadVerificada,
    esperar: async () => {},
    aleatorio: () => 0,
    cobertura,
    leerDireccion: sinLector ? undefined : async (idDireccion, idUsuario) => { llamadas.push([idDireccion, idUsuario]); if (estado.direccion instanceof Error) throw estado.direccion; return estado.direccion; }
  });
  return { servicio, almacen, llamadas, estado };
}

const cotizacionDomicilio = (cambios = {}) => ({ ...emitirCotizacion({ modalidad_entrega: 'domicilio', id_direccion: '5', cambios: { punto_entrega: CENTRO_JUNIN, costo_entrega: '5.00', total: '31.00', ...cambios } }), total: '31.00' });
const sinEscrituras = (almacen) => { for (const [tabla, filas] of Object.entries(almacen.confirmado)) assert.equal(filas.length, 0, tabla); };

test('pedido a domicilio dentro de Junín: se registra con id_direccion, costo firmado, y el reenvío es idempotente', async () => {
  const { servicio, almacen, llamadas } = montarPedido();
  const { token, total } = cotizacionDomicilio();
  const resultado = await servicio.registrar(cuerpoPedido(token, total, { id_direccion: '5' }), '7');
  assert.deepEqual([resultado.idempotente, resultado.pedido.modalidad_entrega, resultado.pedido.costo_entrega, resultado.pedido.estado], [false, 'domicilio', '5.00', 'pendiente']);
  assert.deepEqual([resultado.pedido.subtotal, resultado.pedido.total, resultado.pedido.pago.monto, almacen.confirmado.pedidos[0].costo_entrega, almacen.confirmado.pedidos[0].total, almacen.confirmado.pagos[0].monto], ['26.00', '31.00', '31.00', '5.00', '31.00', '31.00']);
  assert.deepEqual([almacen.confirmado.pedidos[0].id_direccion, almacen.confirmado.pedidos[0].modalidad_entrega], ['5', 'domicilio']);
  assert.deepEqual(llamadas, [['5', '7']]);
  const repetido = await servicio.registrar(cuerpoPedido(token, total, { id_direccion: '5' }), '7');
  assert.deepEqual([repetido.idempotente, repetido.pedido.id_pedido, almacen.confirmado.pedidos.length], [true, resultado.pedido.id_pedido, 1]);
});

test('pedido a domicilio revalida con la dirección actual: fuera de Junín 422, sin ubicación 422, inválida 400, y no confía en el punto firmado', async () => {
  for (const [direccion, estado, codigo] of [[CALCETA, 422, 'fuera_de_cobertura'], [DENTRO_DE_LA_CAJA_FUERA_DEL_CANTON, 422, 'fuera_de_cobertura'], [{ latitud: null, longitud: null }, 422, 'direccion_sin_ubicacion'], [{ latitud: 'x', longitud: 'y' }, 400, 'entrada_invalida'], [null, 400, 'entrada_invalida']]) {
    const { servicio, almacen } = montarPedido({ direccion });
    const { token, total } = cotizacionDomicilio();
    const error = await servicio.registrar(cuerpoPedido(token, total, { id_direccion: '5' }), '7').catch((e) => e);
    assert.ok(error instanceof ErrorPedido);
    assert.deepEqual([error.estado, error.codigo], [estado, codigo]);
    sinEscrituras(almacen);
  }
  const falla = montarPedido({ direccion: new Error('SELECT secreto-interno') });
  const { token, total } = cotizacionDomicilio();
  await assert.rejects(falla.servicio.registrar(cuerpoPedido(token, total, { id_direccion: '5' }), '7'), { estado: 503, codigo: 'no_disponible' });
  sinEscrituras(falla.almacen);
});

test('pedido a domicilio: sin polígono o sin lector 409 cobertura_no_configurada, id_direccion distinto o ausente 422 cotizacion_invalida y modalidad deshabilitada rechaza', async () => {
  const { token, total } = cotizacionDomicilio();
  const sinPoligono = montarPedido({ cobertura: crearCoberturaService({}) });
  await assert.rejects(sinPoligono.servicio.registrar(cuerpoPedido(token, total, { id_direccion: '5' }), '7'), { estado: 409, codigo: 'cobertura_no_configurada' });
  await assert.rejects(montarPedido({ sinLector: true }).servicio.registrar(cuerpoPedido(token, total, { id_direccion: '5' }), '7'), { estado: 409, codigo: 'cobertura_no_configurada' });
  const { servicio, almacen, llamadas } = montarPedido();
  await assert.rejects(servicio.registrar(cuerpoPedido(token, total, { id_direccion: '6' }), '7'), { estado: 422, codigo: 'cotizacion_invalida' });
  await assert.rejects(servicio.registrar(cuerpoPedido(token, total), '7'), { estado: 422, codigo: 'cotizacion_invalida' });
  assert.equal(llamadas.length, 0);
  sinEscrituras(almacen);
  const explicito = montarPedido({ configuracion: DOMICILIO_EXPLICITO });
  assert.equal((await explicito.servicio.registrar(cuerpoPedido(token, total, { id_direccion: '5' }), '7')).pedido.total, '31.00');
  const deshabilitado = montarPedido({ configuracion: configuracionAbierta() });
  await assert.rejects(deshabilitado.servicio.registrar(cuerpoPedido(token, total, { id_direccion: '5' }), '7'), { estado: 409, codigo: 'horario_no_configurado' });
  sinEscrituras(deshabilitado.almacen);
});

test('el retiro no valida ubicación: se registra sin polígono ni lector y sin consultar direcciones', async () => {
  const { servicio, almacen, llamadas } = montarPedido({ cobertura: crearCoberturaService({}), configuracion: configuracionAbierta() });
  const { token, total } = emitirCotizacion();
  const resultado = await servicio.registrar(cuerpoPedido(token, total), '7');
  assert.deepEqual([resultado.idempotente, resultado.pedido.modalidad_entrega, almacen.confirmado.pedidos[0].id_direccion, llamadas.length], [false, 'retiro', null, 0]);
  await assert.rejects(servicio.registrar(cuerpoPedido(emitirCotizacion({ id_cotizacion: 'BBBBBBBBBBBBBBBBBBBBBB' }).token, total, { id_direccion: '5' }), '7'), { estado: 400, codigo: 'entrada_invalida' });
});

test('dependencias de cobertura mal tipadas lanzan TypeError', () => {
  assert.throws(() => crearCotizacionService({ configuracion: CONFIGURACION, leerProductosPorIds: async () => [], ahoraSegundos: () => 1, cobertura: {} }), TypeError);
  assert.throws(() => crearCotizacionService({ configuracion: CONFIGURACION, leerProductosPorIds: async () => [], ahoraSegundos: () => 1, leerDireccion: 5 }), TypeError);
  const almacen = crearAlmacen();
  const base = { configuracion: CONFIGURACION, repositorio: almacen.repositorio, enTransaccion: almacen.enTransaccion, ahoraSegundos: () => 1 };
  assert.throws(() => crearPedidoService({ ...base, cobertura: 5 }), TypeError);
  assert.throws(() => crearPedidoService({ ...base, leerDireccion: 'x' }), TypeError);
});
