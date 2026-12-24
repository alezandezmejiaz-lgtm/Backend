// TSK-087 (E1). Pruebas de los modelos de pedidos contra el SQL oficial del DERCAS 7.4.3 (columnas, tipos y ENUM). Sin base de datos.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Definición bajo prueba.
import { definirModelosPedido } from '../src/models/pedidoModels.js';

// Catálogo de tipos doble que describe cada tipo con un texto comparable.
const DataTypes = { BIGINT: 'BIGINT', INTEGER: 'INT', TEXT: 'TEXT', BOOLEAN: 'BOOLEAN', JSON: 'JSON', DATE: 'DATETIME', STRING: (n) => `VARCHAR(${n})`, DECIMAL: (p, s) => `DECIMAL(${p},${s})`, ENUM: (...v) => `ENUM(${v.join(',')})` };

// Instancia doble que solo registra las definiciones y prohíbe cualquier operación de esquema.
function instancia() {
  // Definiciones registradas por nombre de tabla.
  const tablas = {};
  // Objeto con solo define.
  const sequelize = { define: (nombre, atributos, opciones) => { tablas[opciones.tableName] = { nombre, atributos, opciones }; return { nombre }; } };
  // Entrega ambos.
  return { sequelize, tablas };
}

// Resume los atributos como «columna: tipo[ NULL]» para compararlos con el SQL.
const resumen = (tabla) => Object.fromEntries(Object.entries(tabla.atributos).map(([c, a]) => [c, `${a.type}${a.allowNull ? ' NULL' : ''}`]));

// Caso de prueba: define exactamente seis modelos con los nombres de tabla del SQL oficial y sin marcas automáticas.
test('define exactamente seis modelos con los nombres de tabla del SQL oficial y sin marcas automáticas', () => {
  // Define los modelos.
  const { sequelize, tablas } = instancia();
  // Entrega los seis modelos.
  const modelos = definirModelosPedido({ sequelize, DataTypes });
  // Claves esperadas.
  assert.deepEqual(Object.keys(modelos), ['pedidoModel', 'pedidoDetalleModel', 'pagoModel', 'historialEstadoPedidoModel', 'notificacionModel', 'configuracionNegocioModel']);
  // Tablas esperadas.
  assert.deepEqual(Object.keys(tablas), ['pedidos', 'pedido_detalles', 'pagos', 'historial_estados_pedido', 'notificaciones', 'configuracion_negocio']);
  // Ninguna usa pluralización ni createdAt/updatedAt automáticos.
  for (const { opciones } of Object.values(tablas)) assert.deepEqual([opciones.freezeTableName, opciones.timestamps], [true, false]);
  // El contenedor está congelado.
  assert.equal(Object.isFrozen(modelos), true);
});

// Caso de prueba: pedidos y pedido_detalles coinciden con el SQL (columnas, tipos, NULL y ENUM).
test('pedidos y pedido_detalles coinciden con el SQL (columnas, tipos, NULL y ENUM)', () => {
  // Define los modelos.
  const { sequelize, tablas } = instancia();
  // Registra las definiciones.
  definirModelosPedido({ sequelize, DataTypes });
  // Columnas de pedidos.
  assert.deepEqual(resumen(tablas.pedidos), { id_pedido: 'BIGINT', id_usuario: 'BIGINT', id_direccion: 'BIGINT NULL', codigo: 'VARCHAR(40)', estado: 'ENUM(pendiente,confirmado,en_preparacion,preparado,entregado,cancelado)', modalidad_entrega: 'ENUM(retiro,domicilio)', subtotal: 'DECIMAL(12,2)', costo_entrega: 'DECIMAL(12,2)', total: 'DECIMAL(12,2)', observaciones: 'TEXT NULL', fecha_pedido: 'DATETIME', created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
  // El código es único.
  assert.equal(tablas.pedidos.atributos.codigo.unique, true);
  // Columnas de pedido_detalles.
  assert.deepEqual(resumen(tablas.pedido_detalles), { id_detalle_pedido: 'BIGINT', id_pedido: 'BIGINT', id_producto: 'BIGINT', cantidad: 'INT', precio_unitario: 'DECIMAL(12,2)', subtotal: 'DECIMAL(12,2)', costo_unitario: 'DECIMAL(12,2) NULL', iva_tarifa: 'DECIMAL(5,2) NULL', iva_monto: 'DECIMAL(12,2) NULL', created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
});

// Caso de prueba: pagos e historial coinciden con el SQL, incluidos los ENUM de método y estado.
test('pagos e historial coinciden con el SQL, incluidos los ENUM de método y estado', () => {
  // Define los modelos.
  const { sequelize, tablas } = instancia();
  // Registra las definiciones.
  definirModelosPedido({ sequelize, DataTypes });
  // Columnas de pagos.
  assert.deepEqual(resumen(tablas.pagos), { id_pago: 'BIGINT', id_pedido: 'BIGINT NULL', id_venta: 'BIGINT NULL', metodo: 'ENUM(efectivo,banca_movil)', monto: 'DECIMAL(12,2)', estado: 'ENUM(pendiente,en_verificacion,confirmado,rechazado)', referencia: 'VARCHAR(100) NULL', fecha_pago: 'DATETIME NULL', id_verificador: 'BIGINT NULL', created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
  // Columnas de historial_estados_pedido.
  assert.deepEqual(resumen(tablas.historial_estados_pedido), { id_historial: 'BIGINT', id_pedido: 'BIGINT', id_usuario: 'BIGINT NULL', estado_anterior: 'VARCHAR(40) NULL', estado_nuevo: 'VARCHAR(40)', motivo: 'TEXT NULL', fecha_cambio: 'DATETIME', created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
});

// Caso de prueba: notificaciones y configuracion_negocio coinciden con el SQL.
test('notificaciones y configuracion_negocio coinciden con el SQL', () => {
  // Define los modelos.
  const { sequelize, tablas } = instancia();
  // Registra las definiciones.
  definirModelosPedido({ sequelize, DataTypes });
  // Columnas de notificaciones.
  assert.deepEqual(resumen(tablas.notificaciones), { id_notificacion: 'BIGINT', id_usuario: 'BIGINT', titulo: 'VARCHAR(150)', mensaje: 'TEXT', tipo: 'VARCHAR(50) NULL', leida: 'BOOLEAN', fecha: 'DATETIME', created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
  // Columnas de configuracion_negocio.
  assert.deepEqual(resumen(tablas.configuracion_negocio), { id_configuracion: 'BIGINT', nombre_comercial: 'VARCHAR(150)', direccion: 'VARCHAR(255) NULL', telefono: 'VARCHAR(20) NULL', horarios_json: 'JSON NULL', modalidades_json: 'JSON NULL', metodos_pago_json: 'JSON NULL', datos_bancarios_json: 'JSON NULL', stock_minimo_default: 'INT NULL', created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
});

// Caso de prueba: una composición incompleta lanza TypeError y no define nada.
test('una composición incompleta lanza TypeError y no define nada', () => {
  // Sin argumentos.
  assert.throws(() => definirModelosPedido(), TypeError);
  // Sin catálogo de tipos.
  assert.throws(() => definirModelosPedido({ sequelize: instancia().sequelize }), TypeError);
  // Sin define.
  assert.throws(() => definirModelosPedido({ sequelize: {}, DataTypes }), TypeError);
});
