import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import mysql2 from 'mysql2';
import { DataTypes, Sequelize } from 'sequelize';

import { construirOpcionesComposicion } from '../scripts/arranqueServidor.js';
import { definirModelos24Tablas } from '../src/models/ampliacion24Models.js';
import { definirModelosCatalogo } from '../src/models/catalogoModels.js';
import { definirModelosCuenta } from '../src/models/index.js';
import { definirMovimientoInventarioModel } from '../src/models/movimientoInventarioModel.js';
import { definirModelosPedido } from '../src/models/pedidoModels.js';
import { definirModelosSoporte } from '../src/models/soporteModels.js';

const leer = (ruta) => readFile(new URL(ruta, import.meta.url), 'utf8');
const normalizar = (texto) => texto.replace(/\r\n/g, '\n');
const sinComentarios = (sql) => sql.split('\n').filter((linea) => !linea.trim().startsWith('--')).join('\n');

function instanciaSinConexion() {
  const sequelize = new Sequelize({ dialect: 'mysql', dialectModule: mysql2, logging: false });
  const prohibida = async () => { throw new Error('conexion prohibida en pruebas'); };
  sequelize.connectionManager.getConnection = prohibida;
  sequelize.authenticate = prohibida;
  sequelize.sync = prohibida;
  sequelize.query = prohibida;
  return sequelize;
}

function definirTodo() {
  const sequelize = instanciaSinConexion();
  const catalogo = definirModelosCatalogo({ sequelize, DataTypes });
  const cuentas = definirModelosCuenta({ sequelize, DataTypes });
  const movimientoModel = definirMovimientoInventarioModel(sequelize, DataTypes);
  const pedidos = definirModelosPedido({ sequelize, DataTypes });
  const nuevos = definirModelos24Tablas({ sequelize, DataTypes, productoModel: catalogo.productoModel, movimientoModel, usuarioModel: cuentas.usuarioModel });
  return { sequelize, catalogo, cuentas, movimientoModel, pedidos, nuevos };
}

const tipoSql = (tipo) => (tipo.key === 'ENUM' ? `ENUM(${tipo.values.map((valor) => `'${valor}'`).join(',')})` : tipo.toSql());
const columnas = (modelo) => Object.fromEntries(Object.entries(modelo.rawAttributes).map(([nombre, atributo]) => [nombre, `${tipoSql(atributo.type)}${atributo.allowNull === false ? '' : ' NULL'}`]));
const sinPersistencia = (sequelize) => sequelize.close();

test('productos incorpora costo_adquisicion y procedencia como columnas nulables sin alterar las existentes', async () => {
  const { sequelize, catalogo } = definirTodo();
  try {
    assert.deepEqual(columnas(catalogo.productoModel), {
      id_producto: 'BIGINT', id_categoria: 'BIGINT', nombre: 'VARCHAR(150)', descripcion: 'TEXT NULL', marca: 'VARCHAR(100) NULL', presentacion: 'VARCHAR(100) NULL', precio: 'DECIMAL(12,2)', imagen_url: 'VARCHAR(500) NULL', activo: 'TINYINT(1)',
      costo_adquisicion: 'DECIMAL(12,2) NULL', procedencia: 'VARCHAR(100) NULL', created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL'
    });
    assert.deepEqual([catalogo.productoModel.getTableName(), catalogo.productoModel.options.timestamps, catalogo.productoModel.options.freezeTableName], ['productos', false, true]);
  } finally {
    await sinPersistencia(sequelize);
  }
});

test('pedido_detalles y venta_detalles incorporan costo_unitario, iva_tarifa e iva_monto nulables, con importes DECIMAL exactos y sin tipos flotantes', async () => {
  const { sequelize, pedidos, nuevos } = definirTodo();
  try {
    const nuevasColumnas = { costo_unitario: 'DECIMAL(12,2) NULL', iva_tarifa: 'DECIMAL(5,2) NULL', iva_monto: 'DECIMAL(12,2) NULL' };
    assert.deepEqual(columnas(pedidos.pedidoDetalleModel), { id_detalle_pedido: 'BIGINT', id_pedido: 'BIGINT', id_producto: 'BIGINT', cantidad: 'INTEGER', precio_unitario: 'DECIMAL(12,2)', subtotal: 'DECIMAL(12,2)', ...nuevasColumnas, created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
    assert.deepEqual(columnas(nuevos.ventaDetalleModel), { id_detalle_venta: 'BIGINT', id_venta: 'BIGINT', id_producto: 'BIGINT', cantidad: 'INTEGER', precio_unitario: 'DECIMAL(12,2)', subtotal: 'DECIMAL(12,2)', ...nuevasColumnas, created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
    assert.deepEqual([pedidos.pedidoDetalleModel.getTableName(), nuevos.ventaDetalleModel.getTableName()], ['pedido_detalles', 'venta_detalles']);
    for (const modelo of [pedidos.pedidoModel, pedidos.pedidoDetalleModel, pedidos.pagoModel, nuevos.ventaModel, nuevos.ventaDetalleModel, nuevos.tarifaIvaModel, nuevos.perdidaInventarioModel, nuevos.gastoOperativoModel]) for (const [nombre, atributo] of Object.entries(modelo.rawAttributes)) assert.equal(/FLOAT|DOUBLE|REAL/i.test(tipoSql(atributo.type)), false, `${modelo.name}.${nombre}`);
  } finally {
    await sinPersistencia(sequelize);
  }
});

test('los inserts actuales no incluyen las columnas nuevas: las construcciones sin ellas no las definen y los repositorios existentes usan lista explícita de campos', async () => {
  const { sequelize, catalogo, pedidos, nuevos } = definirTodo();
  try {
    const producto = catalogo.productoModel.build({ id_categoria: '1', nombre: 'Producto ficticio', precio: '10.50' });
    assert.equal(['costo_adquisicion', 'procedencia'].some((clave) => Object.hasOwn(producto.dataValues, clave)), false);
    assert.deepEqual(['id_categoria', 'nombre', 'precio'].map((clave) => producto.dataValues[clave]), ['1', 'Producto ficticio', '10.50']);
    const linea = pedidos.pedidoDetalleModel.build({ id_pedido: '1', id_producto: '2', cantidad: 1, precio_unitario: '10.50', subtotal: '10.50' });
    assert.equal(['costo_unitario', 'iva_tarifa', 'iva_monto'].some((clave) => Object.hasOwn(linea.dataValues, clave)), false);
    const lineaVenta = nuevos.ventaDetalleModel.build({ id_venta: '1', id_producto: '2', cantidad: 1, precio_unitario: '10.50', subtotal: '10.50' });
    assert.equal(['costo_unitario', 'iva_tarifa', 'iva_monto'].some((clave) => Object.hasOwn(lineaVenta.dataValues, clave)), false);
    const repositorio = await leer('../src/repositories/pedidoRepository.js');
    assert.match(repositorio, /pedidoDetalleModel\.create\(fila, \{ fields: \['id_pedido', 'id_producto', 'cantidad', 'precio_unitario', 'subtotal', \.\.\.\(Object\.hasOwn\(fila, 'iva_tarifa'\) && Object\.hasOwn\(fila, 'iva_monto'\) \? \['iva_tarifa', 'iva_monto'\] : \[\]\), 'created_at', 'updated_at'\]/);
    for (const ruta of ['../src/repositories/pedidoConsultaRepository.js', '../src/repositories/catalogoRepository.js']) assert.equal(/costo_adquisicion|costo_unitario|iva_tarifa|iva_monto|procedencia/.test(await leer(ruta)), false, ruta);
  } finally {
    await sinPersistencia(sequelize);
  }
});

test('tarifas_iva, perdidas_inventario y gastos_operativos reflejan exactamente las columnas del esquema de 24 tablas, con sus claves únicas', async () => {
  const { sequelize, nuevos } = definirTodo();
  try {
    assert.deepEqual(columnas(nuevos.tarifaIvaModel), { id_tarifa_iva: 'BIGINT', tarifa: 'DECIMAL(5,2)', vigente_desde: 'DATE', descripcion: 'VARCHAR(150) NULL', created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
    assert.deepEqual(columnas(nuevos.perdidaInventarioModel), { id_perdida: 'BIGINT', id_movimiento: 'BIGINT', id_producto: 'BIGINT', id_usuario: 'BIGINT', causa: 'VARCHAR(20)', cantidad: 'INTEGER', costo_unitario: 'DECIMAL(12,2)', valor_perdida: 'DECIMAL(12,2)', observacion: 'VARCHAR(255) NULL', fecha: 'DATETIME', created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
    assert.deepEqual(columnas(nuevos.gastoOperativoModel), { id_gasto: 'BIGINT', tipo: 'VARCHAR(20)', periodo_inicio: 'DATE', periodo_fin: 'DATE', monto: 'DECIMAL(12,2)', descripcion: 'VARCHAR(255) NULL', id_usuario: 'BIGINT', fecha_registro: 'DATETIME', created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
    assert.deepEqual([nuevos.tarifaIvaModel, nuevos.perdidaInventarioModel, nuevos.gastoOperativoModel].map((m) => [m.getTableName(), m.options.timestamps, m.options.freezeTableName, m.primaryKeyAttributes.length]), [['tarifas_iva', false, true, 1], ['perdidas_inventario', false, true, 1], ['gastos_operativos', false, true, 1]]);
    assert.deepEqual([nuevos.tarifaIvaModel.rawAttributes.vigente_desde.unique, nuevos.perdidaInventarioModel.rawAttributes.id_movimiento.unique], [true, true]);
    for (const modelo of [nuevos.tarifaIvaModel, nuevos.perdidaInventarioModel, nuevos.gastoOperativoModel]) for (const [nombre, atributo] of Object.entries(modelo.rawAttributes)) assert.equal(atributo.type.key === 'ENUM', false, `${modelo.name}.${nombre}`);
  } finally {
    await sinPersistencia(sequelize);
  }
});

test('asociaciones: pérdidas con movimiento, producto y usuario; gastos con usuario; ventas con detalles y producto, todas por las claves del esquema y sin cascadas', async () => {
  const { sequelize, nuevos, catalogo, cuentas, movimientoModel } = definirTodo();
  try {
    const resumen = (modelo) => Object.fromEntries(Object.entries(modelo.associations).map(([alias, asociacion]) => [alias, [asociacion.associationType, asociacion.target.name, asociacion.foreignKey, asociacion.options.onDelete, asociacion.options.onUpdate]]));
    assert.deepEqual(resumen(nuevos.perdidaInventarioModel), { movimiento: ['BelongsTo', 'MovimientoInventario', 'id_movimiento', 'NO ACTION', 'NO ACTION'], producto: ['BelongsTo', 'Producto', 'id_producto', 'NO ACTION', 'NO ACTION'], usuario: ['BelongsTo', 'Usuario', 'id_usuario', 'NO ACTION', 'NO ACTION'] });
    assert.deepEqual(resumen(nuevos.gastoOperativoModel), { usuario: ['BelongsTo', 'Usuario', 'id_usuario', 'NO ACTION', 'NO ACTION'] });
    assert.deepEqual(resumen(nuevos.ventaModel), { registrador: ['BelongsTo', 'Usuario', 'id_usuario_registro', 'NO ACTION', 'NO ACTION'], detalles: ['HasMany', 'VentaDetalle', 'id_venta', 'NO ACTION', 'NO ACTION'] });
    assert.deepEqual(resumen(nuevos.ventaDetalleModel), { venta: ['BelongsTo', 'Venta', 'id_venta', 'NO ACTION', 'NO ACTION'], producto: ['BelongsTo', 'Producto', 'id_producto', 'NO ACTION', 'NO ACTION'] });
    assert.deepEqual(resumen(movimientoModel).perdida, ['HasOne', 'PerdidaInventario', 'id_movimiento', 'NO ACTION', 'NO ACTION']);
    assert.deepEqual(Object.keys(catalogo.productoModel.associations).sort(), ['categoria', 'inventario']);
    assert.deepEqual(Object.keys(cuentas.usuarioModel.associations), ['rol']);
    assert.deepEqual(columnas(nuevos.ventaModel), { id_venta: 'BIGINT', id_pedido: 'BIGINT NULL', id_usuario_registro: 'BIGINT', numero_venta: 'VARCHAR(40)', fecha: 'DATETIME', total: 'DECIMAL(12,2)', estado: "ENUM('registrada','anulada')", created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
  } finally {
    await sinPersistencia(sequelize);
  }
});

test('definirModelos24Tablas exige sus dependencias y es idempotente en el registro de nombres', () => {
  assert.throws(() => definirModelos24Tablas(), TypeError);
  assert.throws(() => definirModelos24Tablas({ sequelize: {}, DataTypes }), TypeError);
  const { sequelize, nuevos } = definirTodo();
  assert.deepEqual(Object.keys(nuevos), ['tarifaIvaModel', 'perdidaInventarioModel', 'gastoOperativoModel', 'ventaModel', 'ventaDetalleModel']);
  assert.equal(Object.isFrozen(nuevos), true);
  assert.deepEqual(['TarifaIva', 'PerdidaInventario', 'GastoOperativo', 'Venta', 'VentaDetalle'].map((nombre) => Object.hasOwn(sequelize.models, nombre)), [true, true, true, true, true]);
  return sinPersistencia(sequelize);
});

test('el arranque registra los modelos nuevos sin abrir conexión ni ejecutar consultas', async () => {
  const sequelize = instanciaSinConexion();
  try {
    await construirOpcionesComposicion({ sequelize, entorno: {} });
    for (const nombre of ['TarifaIva', 'PerdidaInventario', 'GastoOperativo', 'Venta', 'VentaDetalle', 'ComprobantePago']) assert.equal(Object.hasOwn(sequelize.models, nombre), true, nombre);
    assert.equal(sequelize.models.Producto.rawAttributes.costo_adquisicion.allowNull, true);
    assert.equal(sequelize.models.PedidoDetalle.rawAttributes.iva_monto.allowNull, true);
    const arranque = await leer('../scripts/arranqueServidor.js');
    assert.equal(/\.sync\(|migraciones|esquema-24/.test(arranque), false);
  } finally {
    await sinPersistencia(sequelize);
  }
});

test('soporte: los modelos de solicitudes_soporte y respuestas_soporte reflejan el esquema aprobado, sin ENUM nuevos, sin alterar las asociaciones existentes y registrados por el arranque', async () => {
  const sequelize = instanciaSinConexion();
  try {
    const catalogo = definirModelosCatalogo({ sequelize, DataTypes });
    const cuentas = definirModelosCuenta({ sequelize, DataTypes });
    const pedidos = definirModelosPedido({ sequelize, DataTypes });
    const antes = [Object.keys(cuentas.usuarioModel.associations), Object.keys(pedidos.pedidoModel.associations)];
    assert.throws(() => definirModelosSoporte(), TypeError);
    assert.throws(() => definirModelosSoporte({ sequelize, DataTypes, usuarioModel: cuentas.usuarioModel }), TypeError);
    const soporte = definirModelosSoporte({ sequelize, DataTypes, usuarioModel: cuentas.usuarioModel, pedidoModel: pedidos.pedidoModel });
    assert.deepEqual(Object.keys(soporte), ['solicitudSoporteModel', 'respuestaSoporteModel']);
    assert.equal(Object.isFrozen(soporte), true);
    assert.deepEqual(columnas(soporte.solicitudSoporteModel), { id_solicitud: 'BIGINT', id_usuario: 'BIGINT', id_pedido: 'BIGINT NULL', asunto: 'VARCHAR(150)', descripcion: 'TEXT', estado: "ENUM('pendiente','en_atencion','resuelta')", id_asignado: 'BIGINT NULL', created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
    assert.deepEqual(columnas(soporte.respuestaSoporteModel), { id_respuesta: 'BIGINT', id_solicitud: 'BIGINT', id_usuario: 'BIGINT', mensaje: 'TEXT', fecha: 'DATETIME', created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
    assert.deepEqual([soporte.solicitudSoporteModel.getTableName(), soporte.respuestaSoporteModel.getTableName(), soporte.solicitudSoporteModel.options.timestamps, soporte.respuestaSoporteModel.options.freezeTableName], ['solicitudes_soporte', 'respuestas_soporte', false, true]);
    assert.equal(soporte.solicitudSoporteModel.rawAttributes.estado.defaultValue, 'pendiente');
    const resumen = (modelo) => Object.fromEntries(Object.entries(modelo.associations).map(([alias, asociacion]) => [alias, [asociacion.associationType, asociacion.target.name, asociacion.foreignKey, asociacion.options.onDelete, asociacion.options.onUpdate]]));
    assert.deepEqual(resumen(soporte.solicitudSoporteModel), { titular: ['BelongsTo', 'Usuario', 'id_usuario', 'NO ACTION', 'NO ACTION'], asignado: ['BelongsTo', 'Usuario', 'id_asignado', 'NO ACTION', 'NO ACTION'], pedido: ['BelongsTo', 'Pedido', 'id_pedido', 'NO ACTION', 'NO ACTION'], respuestas: ['HasMany', 'RespuestaSoporte', 'id_solicitud', 'NO ACTION', 'NO ACTION'] });
    assert.deepEqual(resumen(soporte.respuestaSoporteModel), { solicitud: ['BelongsTo', 'SolicitudSoporte', 'id_solicitud', 'NO ACTION', 'NO ACTION'], autor: ['BelongsTo', 'Usuario', 'id_usuario', 'NO ACTION', 'NO ACTION'] });
    assert.deepEqual([Object.keys(cuentas.usuarioModel.associations), Object.keys(pedidos.pedidoModel.associations)], antes);
    assert.deepEqual(Object.keys(catalogo.productoModel.associations).sort(), ['categoria', 'inventario']);
    const esquema = sinComentarios(normalizar(await leer('../db/esquema/esquema-24-tablas.sql')));
    assert.match(esquema, /CREATE TABLE IF NOT EXISTS solicitudes_soporte \( id_solicitud BIGINT AUTO_INCREMENT PRIMARY KEY, id_usuario BIGINT NOT NULL,\nid_pedido BIGINT NULL,\nasunto VARCHAR\(150\) NOT NULL,\ndescripcion TEXT NOT NULL, estado ENUM\(\n'pendiente', 'en_atencion', 'resuelta'\n\) NOT NULL DEFAULT 'pendiente', id_asignado BIGINT NULL/);
    assert.match(esquema, /CREATE TABLE IF NOT EXISTS respuestas_soporte \( id_respuesta BIGINT AUTO_INCREMENT PRIMARY KEY, id_solicitud BIGINT NOT NULL,\nid_usuario BIGINT NOT NULL, mensaje TEXT NOT NULL, fecha DATETIME NOT NULL,/);
    assert.equal((esquema.match(/ENUM\(/g) ?? []).length, 8);
    await construirOpcionesComposicion({ sequelize, entorno: {} });
    for (const nombre of ['SolicitudSoporte', 'RespuestaSoporte']) assert.equal(Object.hasOwn(sequelize.models, nombre), true, nombre);
  } finally {
    await sinPersistencia(sequelize);
  }
});

test('migración 001: exactamente 3 CREATE TABLE, ALTER TABLE solo de productos, pedido_detalles y venta_detalles, sin ENUM nuevos y sin sentencias destructivas activas', async () => {
  const bruto = normalizar(await leer('../db/migraciones/001-ampliacion-21-a-24.sql'));
  const sql = sinComentarios(bruto);
  assert.match(bruto, /^-- NO EJECUTADO\./);
  assert.match(bruto.split('\n').slice(0, 3).join('\n'), /Requiere autorizacion expresa del propietario/);
  assert.deepEqual([...sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]), ['tarifas_iva', 'perdidas_inventario', 'gastos_operativos']);
  assert.equal((sql.match(/CREATE TABLE/g) ?? []).length, 3);
  assert.deepEqual([...sql.matchAll(/ALTER TABLE (\w+)/g)].map((m) => m[1]), ['productos', 'pedido_detalles', 'venta_detalles']);
  assert.equal(/ENUM/i.test(sql), false);
  assert.equal(/\b(DROP|DELETE|TRUNCATE|INSERT|UPDATE|RENAME)\b/i.test(sql), false);
  assert.equal(/CREATE DATABASE|DROP DATABASE/i.test(sql), false);
  const alter = (tabla) => sql.slice(sql.indexOf(`ALTER TABLE ${tabla}`), sql.indexOf(';', sql.indexOf(`ALTER TABLE ${tabla}`)));
  assert.deepEqual([...alter('productos').matchAll(/ADD COLUMN (\w+)/g)].map((m) => m[1]), ['costo_adquisicion', 'procedencia']);
  assert.deepEqual([...alter('pedido_detalles').matchAll(/ADD COLUMN (\w+)/g)].map((m) => m[1]), ['costo_unitario', 'iva_tarifa', 'iva_monto']);
  assert.deepEqual([...alter('venta_detalles').matchAll(/ADD COLUMN (\w+)/g)].map((m) => m[1]), ['costo_unitario', 'iva_tarifa', 'iva_monto']);
  for (const tabla of ['productos', 'pedido_detalles', 'venta_detalles']) assert.equal(/ADD COLUMN \w+ [A-Z0-9(),]+ NOT NULL/.test(alter(tabla)), false, tabla);
  assert.match(alter('productos'), /ck_producto_costo CHECK/);
  assert.match(alter('pedido_detalles'), /ck_pd_costo_iva CHECK/);
  assert.match(alter('venta_detalles'), /ck_vd_costo_iva CHECK/);
  assert.match(bruto, /Verificacion previa: debe devolver 21/);
  assert.match(bruto, /Verificacion final: debe devolver 24/);
  const propuesta = normalizar(await leer('../docs/propuestas/migracion-21-a-24.sql'));
  assert.equal(bruto.endsWith(propuesta.replace('USE licoreria_junin_currinchero_v32;\n', '')), true);
  assert.equal(/^\s*USE\s/im.test(sql), false);
});

test('esquema de 24 tablas: 24 CREATE TABLE, 8 ENUM sin cambios, columnas nuevas y copia fiel de la propuesta aprobada', async () => {
  const bruto = normalizar(await leer('../db/esquema/esquema-24-tablas.sql'));
  const sql = sinComentarios(bruto);
  assert.match(bruto, /^-- NO EJECUTADO\./);
  const tablas = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
  assert.equal(tablas.length, 24);
  assert.equal(new Set(tablas).size, 24);
  for (const nueva of ['tarifas_iva', 'perdidas_inventario', 'gastos_operativos']) assert.equal(tablas.includes(nueva), true, nueva);
  assert.equal((sql.match(/ENUM\s*\(/g) ?? []).length, 8);
  assert.deepEqual([...sql.matchAll(/ENUM\s*\(([^)]*)\)/g)].map((m) => m[1].replace(/\s+/g, ' ').trim()), ["'activo', 'inactivo', 'bloqueado'", "'entrada', 'salida', 'ajuste', 'venta', 'reversion'", "'pendiente', 'confirmado', 'en_preparacion', 'preparado', 'entregado', 'cancelado'", "'retiro', 'domicilio'", "'registrada', 'anulada'", "'efectivo', 'banca_movil'", "'pendiente', 'en_verificacion', 'confirmado', 'rechazado'", "'pendiente', 'en_atencion', 'resuelta'"]);
  const tabla = (nombre) => sql.slice(sql.indexOf(`CREATE TABLE IF NOT EXISTS ${nombre}`), sql.indexOf(') ENGINE=InnoDB;', sql.indexOf(`CREATE TABLE IF NOT EXISTS ${nombre}`)));
  for (const columna of ['costo_adquisicion DECIMAL(12,2) NULL', 'procedencia VARCHAR(100) NULL']) assert.equal(tabla('productos').includes(columna), true, columna);
  for (const nombre of ['pedido_detalles', 'venta_detalles']) for (const columna of ['costo_unitario DECIMAL(12,2) NULL', 'iva_tarifa DECIMAL(5,2) NULL', 'iva_monto DECIMAL(12,2) NULL']) assert.equal(tabla(nombre).includes(columna), true, `${nombre}.${columna}`);
  const propuesta = normalizar(await leer('../docs/propuestas/esquema-24-tablas-propuesto.sql'));
  assert.equal(bruto.replace('nota_administrativa TEXT NULL,\n', '').endsWith(propuesta), true);
  assert.equal(tabla('usuarios').includes('nota_administrativa TEXT NULL'), true);
  assert.equal(bruto.split('\n').slice(0, 2).every((linea) => linea.startsWith('--')), true);
});

test('usuario: el modelo declara nota_administrativa como TEXT que admite NULL y el alcance por defecto no la selecciona junto con password_hash', async () => {
  const sequelize = instanciaSinConexion();
  try {
    const cuentas = definirModelosCuenta({ sequelize, DataTypes });
    const columna = cuentas.usuarioModel.rawAttributes.nota_administrativa;
    assert.deepEqual([columna.type.constructor.name, columna.allowNull], ['TEXT', true]);
    assert.deepEqual(cuentas.usuarioModel.options.defaultScope.attributes.exclude, ['password_hash', 'nota_administrativa']);
    assert.deepEqual(Object.keys(cuentas.usuarioModel.associations), ['rol']);
  } finally {
    await sinPersistencia(sequelize);
  }
});