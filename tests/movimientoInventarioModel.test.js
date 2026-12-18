// TSK-088 (E8). Prueba del modelo de movimientos_inventario ampliado con las columnas que ya existen en el SQL oficial (DERCAS 7.4.3). Sin base de datos.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Definición bajo prueba.
import { definirMovimientoInventarioModel } from '../src/models/movimientoInventarioModel.js';

// Catálogo de tipos doble que describe cada tipo con un texto comparable.
const DataTypes = { BIGINT: 'BIGINT', INTEGER: 'INT', DATE: 'DATETIME', STRING: (n) => `VARCHAR(${n})`, ENUM: (...v) => `ENUM(${v.join(',')})` };

// Caso de prueba: columnas exactas del SQL aprobado.
test('movimientos_inventario declara exactamente las columnas del SQL aprobado, incluidas referencia_tipo, referencia_id y updated_at', () => {
  // Registra la definición.
  let definicion;
  // Instancia doble con solo define.
  const sequelize = { define: (nombre, atributos, opciones) => { definicion = { nombre, atributos, opciones }; return {}; } };
  // Define el modelo.
  definirMovimientoInventarioModel(sequelize, DataTypes);
  // Resume cada atributo como «tipo[ NULL]».
  const resumen = Object.fromEntries(Object.entries(definicion.atributos).map(([columna, atributo]) => [columna, `${atributo.type}${atributo.allowNull ? ' NULL' : ''}`]));
  // Columnas del SQL: id, producto, usuario, tipo, cantidad, motivo, referencia_tipo, referencia_id, fecha y marcas.
  assert.deepEqual(resumen, { id_movimiento: 'BIGINT', id_producto: 'BIGINT', id_usuario: 'BIGINT NULL', tipo: 'ENUM(entrada,salida,ajuste,venta,reversion)', cantidad_cambio: 'INT', motivo: 'VARCHAR(255) NULL', referencia_tipo: 'VARCHAR(40) NULL', referencia_id: 'BIGINT NULL', fecha: 'DATETIME', created_at: 'DATETIME NULL', updated_at: 'DATETIME NULL' });
  // Usa la tabla exacta, sin pluralizar y sin marcas automáticas.
  assert.deepEqual([definicion.opciones.tableName, definicion.opciones.freezeTableName, definicion.opciones.timestamps], ['movimientos_inventario', true, false]);
});
