// TSK-087 (E1). Pruebas del validador estructural del cuerpo de POST /api/pedidos (contrato 4.1.3 Rev. 4 §1.3). Sin base de datos.

// Aserciones estrictas de Node.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Función bajo prueba.
import { validarPedido } from '../src/validators/pedidoValidator.js';

// Cuerpo mínimo válido con un token ficticio.
const base = (cambios = {}) => ({ cotizacion: 'carga.firma', total_cotizado: '26.00', metodo_pago: 'efectivo', ...cambios });

// Caso de prueba: acepta el cuerpo mínimo y devuelve una copia con observaciones nulas.
test('acepta el cuerpo mínimo y devuelve una copia con observaciones nulas', () => {
  // Entrada válida.
  const entrada = base();
  // Valida.
  const copia = validarPedido(entrada);
  // La copia contiene los campos y observaciones null.
  assert.deepEqual(copia, { cotizacion: 'carga.firma', total_cotizado: '26.00', metodo_pago: 'efectivo', observaciones: null });
  // La copia es otro objeto: modificarla no altera la entrada.
  assert.notEqual(copia, entrada);
});

// Caso de prueba: normaliza observaciones: recorta el texto y convierte el texto en blanco en null.
test('normaliza observaciones: recorta el texto y convierte el texto en blanco en null', () => {
  // Texto con espacios sobrantes.
  assert.equal(validarPedido(base({ observaciones: '  sin hielo ' })).observaciones, 'sin hielo');
  // Texto solo en blanco.
  assert.equal(validarPedido(base({ observaciones: '   ' })).observaciones, null);
  // Texto de exactamente 500 caracteres.
  assert.equal(validarPedido(base({ observaciones: 'a'.repeat(500) })).observaciones.length, 500);
});

// Caso de prueba: rechaza observaciones inválidas: no textuales, largas, con control o mal formadas.
test('rechaza observaciones inválidas: no textuales, largas, con control o mal formadas', () => {
  // Valores no válidos.
  for (const observaciones of [5, null, {}, 'a'.repeat(501), 'a\u0000b', 'a\nb', '\ud800']) assert.equal(validarPedido(base({ observaciones })), null);
});

// Caso de prueba: acepta id_direccion canónico y rechaza formas no canónicas.
test('acepta id_direccion canónico y rechaza formas no canónicas', () => {
  // Dirección válida.
  assert.equal(validarPedido(base({ id_direccion: '15' })).id_direccion, '15');
  // Formas no válidas.
  for (const id_direccion of ['0', '015', 15, '-1', '1.5', '', null]) assert.equal(validarPedido(base({ id_direccion })), null);
});

// Caso de prueba: lista cerrada: cualquier campo no documentado invalida la solicitud.
test('lista cerrada: cualquier campo no documentado invalida la solicitud', () => {
  // Campos que el cliente nunca debe aportar.
  for (const extra of [{ id_usuario: '1' }, { clave_idempotencia: 'x' }, { detalles: [] }, { total_esperado: '1.00' }, { precios: {} }, { estado: 'confirmado' }, { codigo: 'ABC' }]) assert.equal(validarPedido(base(extra)), null);
  // Un símbolo propio también cuenta como campo adicional.
  assert.equal(validarPedido({ ...base(), [Symbol('x')]: 1 }), null);
  // Un campo no enumerable también cuenta.
  assert.equal(validarPedido(Object.defineProperty(base(), 'oculto', { value: 1, enumerable: false })), null);
});

// Caso de prueba: campos obligatorios y tipos: cotizacion texto, total en importe y método del ENUM.
test('campos obligatorios y tipos: cotizacion texto, total en importe y método del ENUM', () => {
  // Falta cada campo obligatorio.
  for (const campo of ['cotizacion', 'total_cotizado', 'metodo_pago']) { const sin = base(); delete sin[campo]; assert.equal(validarPedido(sin), null); }
  // Valores de tipo o formato inválido.
  for (const cambios of [{ cotizacion: 5 }, { total_cotizado: 26 }, { total_cotizado: '-1.00' }, { total_cotizado: '1.234' }, { total_cotizado: '' }, { metodo_pago: 'tarjeta' }, { metodo_pago: 5 }]) assert.equal(validarPedido(base(cambios)), null);
  // Ambos métodos del ENUM son estructuralmente válidos; el servicio decide si están habilitados.
  assert.equal(validarPedido(base({ metodo_pago: 'banca_movil' })).metodo_pago, 'banca_movil');
});

// Caso de prueba: entradas que no son objetos literales o que fallan al inspeccionarse se rechazan sin lanzar.
test('entradas que no son objetos literales o que fallan al inspeccionarse se rechazan sin lanzar', () => {
  // Valores que no son objetos planos.
  for (const entrada of [null, undefined, 5, 'x', [], new Map(), () => {}]) assert.equal(validarPedido(entrada), null);
  // Proxy hostil cuyo acceso a las claves lanza.
  assert.equal(validarPedido(new Proxy({}, { ownKeys() { throw new Error('hostil'); } })), null);
  // Objeto sin prototipo es aceptable cuando es válido.
  assert.notEqual(validarPedido(Object.assign(Object.create(null), base())), null);
});
