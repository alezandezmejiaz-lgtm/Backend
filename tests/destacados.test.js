import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';

import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { PERMISOS_CARGA } from '../src/services/autorizacionCargaService.js';
import { PERMISOS_CONFIGURACION } from '../src/services/configuracionService.js';
import { crearCatalogoPublicoService } from '../src/services/catalogoPublicoService.js';
import { crearDestacadosService } from '../src/services/destacadosService.js';
import { generarHash } from '../src/utils/hashContrasena.js';
import { interpretarConfiguracionNegocio } from '../src/utils/horarioNegocio.js';
import { catalogoPermisos } from './dobles/cuentasAdminDobles.js';
import { crearAlmacenConfiguracion } from './dobles/configuracionDobles.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';
import { ENTORNO_REVOCACION, buscarCierresDoble, leerHashDoble } from './dobles/revocacionDobles.js';

const CLAVE_ADMIN = 'clave-admin-ficticia';
const CLAVE_USUARIO = 'clave-usuario-ficticia';
const CODIGOS = [...PERMISOS_CARGA, PERMISOS_CONFIGURACION.consultar, PERMISOS_CONFIGURACION.modificar];

let hashesPromesa;
const hashes = () => (hashesPromesa ??= Promise.all([generarHash(CLAVE_ADMIN), generarHash(CLAVE_USUARIO)]).then(([admin, usuario]) => ({ admin, usuario })));

const filaBase = (extra = {}) => ({
  id_configuracion: '1',
  nombre_comercial: 'Licorería Junín Currinchero',
  direccion: 'Calle ficticia 123',
  telefono: '0990000001',
  horarios_json: { zona: 'America/Guayaquil', dias: [{ dia: 1, abre: '00:00', cierra: '24:00' }] },
  modalidades_json: { retiro: true, domicilio: true },
  metodos_pago_json: { efectivo: true, banca_movil: false },
  datos_bancarios_json: null,
  stock_minimo_default: 5,
  updated_at: null,
  ...extra
});

const producto = (id, extra = {}) => ({ id_producto: id, nombre: `Producto ${id}`, descripcion: null, marca: 'Marca', presentacion: '750 ml', precio: '10.00', imagen_url: null, id_categoria: '1', categoria: 'Vinos', disponible: true, stock_maximo_compra: 5, activo: true, categoriaActiva: true, ...extra });

const CAMPOS_PUBLICOS = ['id_producto', 'nombre', 'descripcion', 'marca', 'presentacion', 'precio', 'imagen_url', 'id_categoria', 'categoria', 'disponible', 'stock_maximo_compra'];
const publico = ({ id_producto, nombre, descripcion, marca, presentacion, precio, imagen_url, id_categoria, categoria, disponible, stock_maximo_compra }) => ({ id_producto, nombre, descripcion, marca, presentacion, precio, imagen_url, id_categoria, categoria, disponible, stock_maximo_compra });

async function montar(t, { quitar = [], filas = [filaBase()], productos = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => producto(String(n))), conDestacados = true, fallosProductos = false, viaServicio = false } = {}) {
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
  const almacen = crearAlmacenConfiguracion({ cuentas, permisos, rolPermisos, auditorias, filas });
  const llamadasProductos = { listar: 0, estados: 0 };
  const repositorioProductos = {
    async listarProductosPorIds(ids) {
      llamadasProductos.listar += 1;
      if (fallosProductos) throw new Error('SELECT secreto-interno');
      return ids.map((id) => productos.find((p) => p.id_producto === id)).filter((p) => p !== undefined && p.activo && p.categoriaActiva).map(publico);
    },
    async leerEstadosProductos(ids) {
      llamadasProductos.estados += 1;
      return ids.map((id) => productos.find((p) => p.id_producto === id)).filter((p) => p !== undefined).map((p) => ({ id_producto: p.id_producto, activo: p.activo }));
    }
  };
  const registros = [];
  const originales = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const nombre of Object.keys(originales)) console[nombre] = (...partes) => registros.push(partes.map(String).join(' '));
  t.after(() => Object.assign(console, originales));
  const repositorios = {
    registro: { crearUsuario: async () => ({ id_usuario: '9' }) },
    cuentas: { buscarCuentaPorCorreo: async (correo) => cuentas.find((c) => c.correo === correo) ?? null },
    identidades: { buscarIdentidadPorId: async (id) => cuentas.find((c) => c.id_usuario === id) ?? null, buscarHashPorId: leerHashDoble(cuentas) },
    permisos: { codigosDeRol: almacen.codigosDeRol },
    altas: { crearAuditoria: almacen.crearAuditoria, existeSesionCerrada: buscarCierresDoble(auditorias) },
    listados: {},
    configuracion: almacen.repositorio
  };
  const catalogoPublico = crearCatalogoPublicoService({ catalogoService: { listarCategorias: async () => [] }, repositorio: { listarProductos: async () => ({ total: 0, filas: [] }), leerProducto: async () => null, ...(viaServicio ? repositorioProductos : {}) } });
  const app = await componerServidorLocal({ express, repositorios, catalogoService: {}, catalogoPublico, ...(conDestacados && !viaServicio ? { destacados: { repositorioProductos } } : {}), enTransaccion: almacen.enTransaccion, almacen: { carpeta: '.' }, entorno: ENTORNO_REVOCACION });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, { cuerpo, token, crudo } = {}) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: { ...(cuerpo !== undefined || crudo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: crudo ?? (cuerpo !== undefined ? JSON.stringify(cuerpo) : undefined) });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null, cabeceras: r.headers };
  };
  const sesionAdmin = async () => {
    const { cuerpo } = await pedir('POST', '/api/admin/sesion', { cuerpo: { correo: 'admin@example.test', contrasena: CLAVE_ADMIN } });
    auditorias.length = 0;
    return cuerpo.token;
  };
  const sesionUsuario = async () => (await pedir('POST', '/api/usuarios/sesion', { cuerpo: { correo: 'titular@example.test', contrasena: CLAVE_USUARIO } })).cuerpo.token;
  return { pedir, sesionAdmin, sesionUsuario, auditorias, almacen, filas, productos, llamadasProductos, registros };
}

const resumen = ({ estado, cuerpo }) => [estado, cuerpo];
const error = (estado, codigo) => [estado, { error: codigo }];
const RUTA_ADMIN = '/api/admin/productos-destacados';

test('GET público sin destacados configurados devuelve {datos:[]} sin sesión y sin consultar productos', async (t) => {
  const { pedir, llamadasProductos } = await montar(t);
  const r = await pedir('GET', '/api/productos/destacados');
  assert.deepEqual(resumen(r), [200, { datos: [] }]);
  assert.equal(llamadasProductos.listar, 0);
  const vacia = await montar(t, { filas: [filaBase({ modalidades_json: { retiro: true, destacados: [] } })] });
  assert.deepEqual(resumen(await vacia.pedir('GET', '/api/productos/destacados')), [200, { datos: [] }]);
  const sinFila = await montar(t, { filas: [] });
  assert.deepEqual(resumen(await sinFila.pedir('GET', '/api/productos/destacados')), [200, { datos: [] }]);
});

test('GET público devuelve los destacados en el orden configurado con el formato del listado público', async (t) => {
  const { pedir, productos } = await montar(t, { filas: [filaBase({ modalidades_json: { retiro: true, domicilio: true, destacados: ['5', '2', '9'] } })] });
  const r = await pedir('GET', '/api/productos/destacados');
  assert.equal(r.estado, 200);
  assert.deepEqual(r.cuerpo.datos.map((p) => p.id_producto), ['5', '2', '9']);
  assert.deepEqual(Object.keys(r.cuerpo), ['datos']);
  for (const item of r.cuerpo.datos) assert.deepEqual(Object.keys(item), CAMPOS_PUBLICOS);
  assert.deepEqual(r.cuerpo.datos[0], publico(productos.find((p) => p.id_producto === '5')));
});

test('GET público omite sin error los ids inexistentes, inactivos o de categoría inactiva y respeta el máximo de 8', async (t) => {
  const productos = [...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => producto(String(n))), producto('11', { activo: false }), producto('12', { categoriaActiva: false })];
  productos[2].activo = false;
  const { pedir } = await montar(t, { productos, filas: [filaBase({ modalidades_json: { retiro: true, destacados: ['1', '99', '3', '11', '12', '2'] } })] });
  const r = await pedir('GET', '/api/productos/destacados');
  assert.deepEqual(resumen(r), [200, { datos: [productos[0], productos[1]].map(publico) }]);
  const exceso = await montar(t, { filas: [filaBase({ modalidades_json: { retiro: true, destacados: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'] } })] });
  assert.deepEqual((await exceso.pedir('GET', '/api/productos/destacados')).cuerpo.datos.map((p) => p.id_producto), ['1', '2', '3', '4', '5', '6', '7', '8']);
});

test('GET público: 503 sin detalles ante fallo de lectura y la ruta no captura el identificador de producto', async (t) => {
  const { pedir, registros } = await montar(t, { fallosProductos: true, filas: [filaBase({ modalidades_json: { retiro: true, destacados: ['1'] } })] });
  const r = await pedir('GET', '/api/productos/destacados');
  assert.deepEqual(resumen(r), error(503, 'no_disponible'));
  assert.equal(JSON.stringify(registros).includes('secreto-interno'), false);
  const sinServicio = await montar(t, { conDestacados: false });
  assert.deepEqual(resumen(await sinServicio.pedir('GET', '/api/productos/destacados')), error(400, 'entrada_invalida'));
});

test('GET administrativo devuelve {ids}, exige sesión de Administrador y permiso, y no se almacena en caché', async (t) => {
  const { pedir, sesionAdmin, sesionUsuario } = await montar(t, { filas: [filaBase({ modalidades_json: { retiro: true, destacados: ['3', '1'] } })] });
  const r = await pedir('GET', RUTA_ADMIN, { token: await sesionAdmin() });
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [200, { ids: ['3', '1'] }, 'no-store']);
  assert.deepEqual(resumen(await pedir('GET', RUTA_ADMIN)), error(401, 'sesion_no_valida'));
  assert.deepEqual(resumen(await pedir('GET', RUTA_ADMIN, { token: await sesionUsuario() })), error(401, 'sesion_no_valida'));
  const sinPermiso = await montar(t, { quitar: [PERMISOS_CONFIGURACION.consultar] });
  assert.deepEqual(resumen(await sinPermiso.pedir('GET', RUTA_ADMIN, { token: await sinPermiso.sesionAdmin() })), error(403, 'sin_permiso'));
  const vacio = await montar(t);
  assert.deepEqual((await vacio.pedir('GET', RUTA_ADMIN, { token: await vacio.sesionAdmin() })).cuerpo, { ids: [] });
});

test('PUT exige sesión: 401 sin credencial o con Usuario, 403 sin permiso, y no toca datos', async (t) => {
  const { pedir, sesionAdmin, sesionUsuario, filas, auditorias, almacen } = await montar(t);
  const cuerpo = { ids: ['1'] };
  assert.deepEqual(resumen(await pedir('PUT', RUTA_ADMIN, { cuerpo })), error(401, 'sesion_no_valida'));
  assert.deepEqual(resumen(await pedir('PUT', RUTA_ADMIN, { cuerpo, token: await sesionUsuario() })), error(401, 'sesion_no_valida'));
  assert.deepEqual(resumen(await pedir('PUT', RUTA_ADMIN, { cuerpo, token: 'a'.repeat(40) })), error(401, 'sesion_no_valida'));
  const sinPermiso = await montar(t, { quitar: [PERMISOS_CONFIGURACION.modificar] });
  assert.deepEqual(resumen(await sinPermiso.pedir('PUT', RUTA_ADMIN, { cuerpo, token: await sinPermiso.sesionAdmin() })), error(403, 'sin_permiso'));
  assert.deepEqual([filas[0].modalidades_json, auditorias.filter((a) => a.accion === 'actualizar_destacados').length, almacen.contadores.escrituras, sinPermiso.auditorias.filter((a) => a.accion === 'actualizar_destacados').length, sinPermiso.almacen.contadores.escrituras], [{ retiro: true, domicilio: true }, 0, 0, 0, 0]);
  assert.equal(auditorias.some((a) => a.accion === 'actualizar_destacados'), false);
  await sesionAdmin();
});

test('PUT valida el cuerpo cerrado {ids:[texto]}: máximo 8, sin duplicados, formato de id válido; nada se escribe ni se audita', async (t) => {
  const { pedir, sesionAdmin, filas, auditorias, almacen, llamadasProductos } = await montar(t);
  const token = await sesionAdmin();
  const invalidos = [
    undefined, [], 'x', {}, { ids: 'uno' }, { ids: null }, { ids: {} }, { ids: [1] }, { ids: [1, 2] }, { ids: ['abc'] }, { ids: ['0'] }, { ids: ['01'] }, { ids: ['-1'] }, { ids: ['1.5'] }, { ids: [' 1'] }, { ids: [''] }, { ids: ['9223372036854775808'] },
    { ids: ['1', '1'] }, { ids: ['1', '2', '1'] }, { ids: ['1', '2', '3', '4', '5', '6', '7', '8', '9'] }, { ids: ['1'], extra: true }, { ids: ['1'], datos_bancarios_json: {} }, { id: ['1'] }, { ids: [['1']] }, { ids: [null] }
  ];
  for (const cuerpo of invalidos) assert.deepEqual(resumen(await pedir('PUT', RUTA_ADMIN, { token, cuerpo })), error(400, 'entrada_invalida'), JSON.stringify(cuerpo));
  assert.deepEqual(resumen(await pedir('PUT', RUTA_ADMIN, { token, crudo: '{no-json' })), error(400, 'entrada_invalida'));
  assert.deepEqual([filas[0].modalidades_json, auditorias.length, almacen.contadores.bloqueos, almacen.contadores.escrituras, llamadasProductos.estados], [{ retiro: true, domicilio: true }, 0, 0, 0, 0]);
});

test('PUT con ids inexistentes responde 404 no_encontrado y con productos inactivos 400, sin escribir ni auditar', async (t) => {
  const productos = [...[1, 2, 3].map((n) => producto(String(n))), producto('4', { activo: false })];
  const { pedir, sesionAdmin, filas, auditorias, almacen } = await montar(t, { productos });
  const token = await sesionAdmin();
  assert.deepEqual(resumen(await pedir('PUT', RUTA_ADMIN, { token, cuerpo: { ids: ['1', '99'] } })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await pedir('PUT', RUTA_ADMIN, { token, cuerpo: { ids: ['4'] } })), error(400, 'entrada_invalida'));
  assert.deepEqual(resumen(await pedir('PUT', RUTA_ADMIN, { token, cuerpo: { ids: ['4', '99'] } })), error(404, 'no_encontrado'));
  assert.deepEqual([filas[0].modalidades_json, auditorias.length, almacen.contadores.escrituras], [{ retiro: true, domicilio: true }, 0, 0]);
});

test('PUT guarda los ids en modalidades_json conservando las demás claves, audita una sola vez y es idempotente', async (t) => {
  const { pedir, sesionAdmin, filas, auditorias, almacen, registros } = await montar(t);
  const token = await sesionAdmin();
  const r = await pedir('PUT', RUTA_ADMIN, { token, cuerpo: { ids: ['4', '2', '7'] } });
  assert.deepEqual([r.estado, r.cuerpo, r.cabeceras.get('cache-control')], [200, { ids: ['4', '2', '7'] }, 'no-store']);
  assert.deepEqual(filas[0].modalidades_json, { retiro: true, domicilio: true, destacados: ['4', '2', '7'] });
  assert.equal(auditorias.length, 1);
  const [auditoria] = auditorias;
  assert.deepEqual([auditoria.accion, auditoria.entidad, auditoria.id_registro, auditoria.id_usuario], ['actualizar_destacados', 'configuracion_negocio', '1', '1']);
  assert.deepEqual(auditoria.detalle, { resultado: 'exito', ids_anterior: [], ids_nuevo: ['4', '2', '7'] });
  assert.equal(JSON.stringify(auditoria).includes('@'), false);
  const repetido = await pedir('PUT', RUTA_ADMIN, { token, cuerpo: { ids: ['4', '2', '7'] } });
  assert.deepEqual([repetido.estado, repetido.cuerpo, auditorias.length, almacen.contadores.escrituras], [200, { ids: ['4', '2', '7'] }, 1, 1]);
  const reordenado = await pedir('PUT', RUTA_ADMIN, { token, cuerpo: { ids: ['7', '4'] } });
  assert.deepEqual([reordenado.estado, reordenado.cuerpo, auditorias.length], [200, { ids: ['7', '4'] }, 2]);
  assert.deepEqual(auditorias[1].detalle, { resultado: 'exito', ids_anterior: ['4', '2', '7'], ids_nuevo: ['7', '4'] });
  const vaciado = await pedir('PUT', RUTA_ADMIN, { token, cuerpo: { ids: [] } });
  assert.deepEqual([vaciado.estado, vaciado.cuerpo, filas[0].modalidades_json, auditorias.length], [200, { ids: [] }, { retiro: true, domicilio: true, destacados: [] }, 3]);
  const vacioRepetido = await pedir('PUT', RUTA_ADMIN, { token, cuerpo: { ids: [] } });
  assert.deepEqual([vacioRepetido.estado, auditorias.length], [200, 3]);
  assert.equal(registros.some((linea) => /secreto|password|hash/i.test(linea)), false);
  const publicoTras = await pedir('GET', '/api/productos/destacados');
  assert.deepEqual(publicoTras.cuerpo, { datos: [] });
});

test('PUT sobre ids ya guardados en un orden distinto y sin la clave previa trata la ausencia como lista vacía', async (t) => {
  const { pedir, sesionAdmin, filas, auditorias } = await montar(t);
  const token = await sesionAdmin();
  const vacio = await pedir('PUT', RUTA_ADMIN, { token, cuerpo: { ids: [] } });
  assert.deepEqual([vacio.estado, vacio.cuerpo, auditorias.length, filas[0].modalidades_json], [200, { ids: [] }, 0, { retiro: true, domicilio: true }]);
  const ocho = ['1', '2', '3', '4', '5', '6', '7', '8'];
  const lleno = await pedir('PUT', RUTA_ADMIN, { token, cuerpo: { ids: ocho } });
  assert.deepEqual([lleno.estado, lleno.cuerpo, auditorias.length], [200, { ids: ocho }, 1]);
  const publicos = await pedir('GET', '/api/productos/destacados');
  assert.deepEqual(publicos.cuerpo.datos.map((p) => p.id_producto), ocho);
});

test('PUT con sesión sin fila de configuración responde 404 y con modalidades ilegibles 503, sin escribir', async (t) => {
  const sin = await montar(t, { filas: [] });
  assert.deepEqual(resumen(await sin.pedir('PUT', RUTA_ADMIN, { token: await sin.sesionAdmin(), cuerpo: { ids: ['1'] } })), error(404, 'no_encontrado'));
  const rota = await montar(t, { filas: [filaBase({ modalidades_json: null })] });
  assert.deepEqual(resumen(await rota.pedir('PUT', RUTA_ADMIN, { token: await rota.sesionAdmin(), cuerpo: { ids: ['1'] } })), error(503, 'no_disponible'));
  assert.deepEqual([rota.auditorias.length, rota.almacen.contadores.escrituras], [0, 0]);
});

test('PATCH de configuración preserva la clave destacados, la ignora si llega en el cuerpo y no la muestra en la lectura administrativa', async (t) => {
  const { pedir, sesionAdmin, filas, auditorias } = await montar(t, { filas: [filaBase({ modalidades_json: { retiro: true, domicilio: true, destacados: ['3', '1'] } })] });
  const token = await sesionAdmin();
  const r = await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { modalidades: { retiro: false, domicilio: true } } });
  assert.deepEqual([r.estado, r.cuerpo.cambio, r.cuerpo.configuracion.modalidades], [200, true, { retiro: false, domicilio: true }]);
  assert.deepEqual(filas[0].modalidades_json, { retiro: false, domicilio: true, destacados: ['3', '1'] });
  const ajeno = await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { modalidades: { retiro: true, domicilio: true, destacados: ['9'] } } });
  assert.deepEqual([ajeno.estado, filas[0].modalidades_json], [200, { retiro: true, domicilio: true, destacados: ['3', '1'] }]);
  const mismo = await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { modalidades: { retiro: true, domicilio: true, destacados: ['9'] } } });
  assert.deepEqual([mismo.estado, mismo.cuerpo.cambio], [200, false]);
  const otroCampo = await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { nombre_comercial: 'Otro nombre' } });
  assert.equal(otroCampo.estado, 200);
  assert.deepEqual(filas[0].modalidades_json, { retiro: true, domicilio: true, destacados: ['3', '1'] });
  const lectura = await pedir('GET', '/api/admin/configuracion', { token });
  assert.deepEqual(lectura.cuerpo.modalidades, { retiro: true, domicilio: true });
  assert.equal(JSON.stringify(lectura.cuerpo).includes('destacados'), false);
  assert.equal(auditorias.length, 3);
  assert.deepEqual((await pedir('GET', RUTA_ADMIN, { token })).cuerpo, { ids: ['3', '1'] });
});

test('PATCH de modalidades sin destacados previos no agrega la clave y las modalidades siguen validándose', async (t) => {
  const { pedir, sesionAdmin, filas } = await montar(t);
  const token = await sesionAdmin();
  const r = await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { modalidades: { retiro: false } } });
  assert.deepEqual([r.estado, filas[0].modalidades_json], [200, { retiro: false }]);
  for (const modalidades of [{ retiro: true, otra: true }, { destacados: ['1'] }, {}]) assert.deepEqual(resumen(await pedir('PATCH', '/api/admin/configuracion', { token, cuerpo: { modalidades } })), error(400, 'entrada_invalida'));
});

test('GET /api/negocio conserva su formato aunque modalidades_json incluya destacados', async (t) => {
  const { pedir } = await montar(t, { filas: [filaBase({ modalidades_json: { retiro: true, domicilio: false, destacados: ['1', '2'] } })] });
  const r = await pedir('GET', '/api/negocio');
  assert.equal(r.estado, 200);
  assert.deepEqual(Object.keys(r.cuerpo), ['nombre_comercial', 'direccion', 'telefono', 'horarios', 'modalidades', 'metodos_pago']);
  assert.deepEqual(r.cuerpo.modalidades, { retiro: true, domicilio: false });
  assert.equal(JSON.stringify(r.cuerpo).includes('destacados'), false);
});

test('el intérprete de configuración acepta destacados válidos y rechaza una clave corrupta', () => {
  const base = filaBase();
  const con = (destacados) => interpretarConfiguracionNegocio({ ...base, modalidades_json: { retiro: true, domicilio: true, destacados } });
  assert.deepEqual(con(['1', '2']).modalidades, { retiro: true, domicilio: true });
  assert.notEqual(con([]), null);
  assert.equal(con('1'), null);
  assert.equal(con(['1', '1']), null);
  assert.equal(con([1]), null);
  assert.equal(con(['1', '2', '3', '4', '5', '6', '7', '8', '9']), null);
  assert.equal(interpretarConfiguracionNegocio({ ...base, modalidades_json: '{"retiro":true,"destacados":["4"]}' }).modalidades.retiro, true);
});

test('el repositorio público consulta por ids con parámetros enlazados, solo activos, y lee estados dentro de la transacción', async () => {
  const consultas = [];
  const fila = { id_producto: 7, nombre: 'Ron', descripcion: null, marca: null, presentacion: null, precio: '5.5', imagen_url: null, id_categoria: 1, categoria: 'Ron', stock_actual: 3 };
  const sequelize = { query: async (sql, opciones) => { consultas.push([sql, opciones]); return sql.includes('SELECT id_producto, activo') ? [{ id_producto: 7, activo: 1 }, { id_producto: '8', activo: 0 }] : [fila]; } };
  const { crearCatalogoPublicoRepository } = await import('../src/repositories/catalogoPublicoRepository.js');
  const repositorio = crearCatalogoPublicoRepository({ sequelize });
  const items = await repositorio.listarProductosPorIds(['7']);
  assert.deepEqual(items.map((p) => [p.id_producto, p.precio, p.disponible]), [['7', '5.50', true]]);
  assert.match(consultas[0][0], /p\.activo = TRUE AND p\.id_producto IN \(CAST\(\$id0 AS SIGNED\)\)/);
  assert.deepEqual(consultas[0][1].bind, { id0: '7' });
  const transaccion = { id: 1 };
  assert.deepEqual(await repositorio.leerEstadosProductos(['7', '8'], transaccion), [{ id_producto: '7', activo: true }, { id_producto: '8', activo: false }]);
  assert.equal(consultas[1][1].transaction, transaccion);
  assert.deepEqual(await repositorio.listarProductosPorIds([]), []);
  assert.equal(consultas.length, 2);
  for (const ids of ['1', ['x'], [1], ['1', '2', '3', '4', '5', '6', '7', '8', '9']]) await assert.rejects(() => repositorio.listarProductosPorIds(ids), { codigo: 'entrada_invalida' });
  const roto = crearCatalogoPublicoRepository({ sequelize: { query: async () => { throw new Error('SELECT secreto'); } } });
  await assert.rejects(() => roto.leerEstadosProductos(['1']), { codigo: 'consulta_fallida' });
});

test('crearDestacadosService exige todas sus dependencias', () => {
  assert.throws(() => crearDestacadosService({}), TypeError);
  assert.throws(() => crearDestacadosService({ repositorioConfiguracion: {}, repositorioProductos: {}, autorizarPermisos: async () => {}, enTransaccion: async () => {}, crearAuditoria: async () => {} }), TypeError);
});

test('el servicio del catálogo público cablea los destacados sin opciones adicionales', async (t) => {
  const { pedir, sesionAdmin, filas } = await montar(t, { viaServicio: true });
  const token = await sesionAdmin();
  assert.deepEqual(resumen(await pedir('PUT', RUTA_ADMIN, { token, cuerpo: { ids: ['2', '1'] } })), [200, { ids: ['2', '1'] }]);
  assert.deepEqual(filas[0].modalidades_json.destacados, ['2', '1']);
  assert.deepEqual((await pedir('GET', '/api/productos/destacados')).cuerpo.datos.map((p) => p.id_producto), ['2', '1']);
});

test('sin la opción destacados las rutas administrativas no existen y el resto sigue funcionando', async (t) => {
  const { pedir, sesionAdmin } = await montar(t, { conDestacados: false });
  const token = await sesionAdmin();
  assert.deepEqual(resumen(await pedir('GET', RUTA_ADMIN, { token })), error(404, 'no_encontrado'));
  assert.deepEqual(resumen(await pedir('PUT', RUTA_ADMIN, { token, cuerpo: { ids: ['1'] } })), error(404, 'no_encontrado'));
  assert.equal((await pedir('GET', '/api/negocio')).estado, 200);
});
