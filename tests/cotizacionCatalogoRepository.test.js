// TSK-086 (E17). Pruebas de la lectura buscarProductosActivosPorIds del repositorio de catálogo, con modelos simulados.
// No usan base de datos: no demuestran cómo interpreta MySQL la consulta, solo que se arma con los filtros previstos.

// Aserciones estrictas de Node, que comparan sin conversiones implícitas.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Fábrica y error del repositorio.
import { crearCatalogoRepository, ErrorCatalogoRepository } from '../src/repositories/catalogoRepository.js';

// Fila de producto como la entregan raw y nest.
function fila(id, cambios = {}) {
  // Devuelve un objeto nuevo en cada llamada para que ninguna prueba comparta estado.
  return { id_producto: id, nombre: `Producto ${id}`, descripcion: null, marca: null, presentacion: '750 ml', precio: '10.50', imagen_url: null, categoria: { id_categoria: '2', nombre: 'Categoria de muestra' }, inventario: { stock_actual: 5 }, ...cambios };
}

// Monta el repositorio con modelos dobles que anotan las opciones de cada lectura.
function montar({ filas = [fila('1'), fila('2')], falla = false } = {}) {
  // Opciones recibidas por findAll de producto.
  const lecturas = [];
  // Modelos simulados.
  const modelos = {
    // Categorías: no se usan en esta lectura.
    categoriaModel: { findAll: async () => [] },
    // Productos: anota las opciones y devuelve las filas indicadas, o falla si se pide.
    productoModel: { findAll: async (opciones) => { lecturas.push(opciones); if (falla) throw new Error('SELECT secreto-interno'); return filas; }, findOne: async () => null },
    // Inventario: solo se une, sin métodos.
    inventarioModel: {}
  };
  // Repositorio con tope amplio y política que permite la venta.
  const repositorio = crearCatalogoRepository({ ...modelos, limiteFilas: 100, politicaDisponibilidad: () => true });
  // Entrega el repositorio y las lecturas.
  return { repositorio, lecturas };
}

test('lee en una sola consulta solo productos activos de categorías activas por los identificadores pedidos', async () => {
  // Monta el repositorio.
  const { repositorio, lecturas } = montar();
  // Lee dos productos.
  const productos = await repositorio.buscarProductosActivosPorIds(['1', '2']);
  // Se hizo una única lectura.
  assert.equal(lecturas.length, 1);
  // Filtra por los identificadores y por producto activo.
  assert.deepEqual(lecturas[0].where, { id_producto: ['1', '2'], activo: true });
  // La categoría debe estar unida con INNER JOIN.
  assert.equal(lecturas[0].include[0].required, true);
  // La categoría debe estar activa.
  assert.deepEqual(lecturas[0].include[0].where, { activo: true });
  // El tope es el número de identificadores pedidos.
  assert.equal(lecturas[0].limit, 2);
  // La lectura no registra sentencias.
  assert.equal(lecturas[0].logging, false);
  // Convierte las filas con precio en texto exacto y disponibilidad informativa.
  assert.deepEqual(productos.map((p) => [p.id_producto, p.precio, p.disponible]), [['1', '10.50', true], ['2', '10.50', true]]);
});

test('los productos ocultos o inexistentes simplemente no aparecen', async () => {
  // El modelo solo devuelve el producto 1.
  const { repositorio } = montar({ filas: [fila('1')] });
  // Se pidieron dos productos.
  const productos = await repositorio.buscarProductosActivosPorIds(['1', '2']);
  // Solo llega el visible.
  assert.deepEqual(productos.map((p) => p.id_producto), ['1']);
});

test('una lista inválida se rechaza antes de consultar', async () => {
  // Monta el repositorio.
  const { repositorio, lecturas } = montar();
  // Listas inválidas: vacía, no lista, repetidos, ids no canónicos, exceso de 50 e inyección.
  const invalidas = [[], 'x', null, undefined, ['1', '1'], ['01'], [1], ['0'], ['1 OR 1=1'], Array.from({ length: 51 }, (_, i) => String(i + 1))];
  // Recorre las listas inválidas.
  for (const ids of invalidas) {
    // Cada una lanza el error fijo del repositorio.
    await assert.rejects(repositorio.buscarProductosActivosPorIds(ids), (error) => error instanceof ErrorCatalogoRepository && error.codigo === 'entrada_invalida');
  }
  // Ninguna llegó a la base.
  assert.equal(lecturas.length, 0);
});

test('un fallo de la base se traduce a un error fijo sin SQL', async () => {
  // El modelo lanza un error con datos internos.
  const { repositorio } = montar({ falla: true });
  // El repositorio no propaga el mensaje.
  await assert.rejects(repositorio.buscarProductosActivosPorIds(['1']), (error) => error instanceof ErrorCatalogoRepository && error.codigo === 'consulta_fallida' && !error.message.includes('secreto'));
});

test('una respuesta con más filas que identificadores pedidos o con filas inválidas se rechaza', async () => {
  // Monta un modelo que devuelve dos filas aunque se pidió una.
  const exceso = montar({ filas: [fila('1'), fila('2')] });
  // El repositorio rechaza en lugar de entregar datos inesperados.
  await assert.rejects(exceso.repositorio.buscarProductosActivosPorIds(['1']), (error) => error instanceof ErrorCatalogoRepository);
  // Monta un modelo que devuelve una fila con precio que no es texto decimal.
  const precioMalo = montar({ filas: [fila('1', { precio: 10.5 })] });
  // La fila inválida se rechaza con el código fijo.
  await assert.rejects(precioMalo.repositorio.buscarProductosActivosPorIds(['1']), (error) => error instanceof ErrorCatalogoRepository && error.codigo === 'datos_incompletos');
});

test('el repositorio sigue siendo de solo lectura y congelado', () => {
  // Monta el repositorio.
  const { repositorio } = montar();
  // Expone únicamente lecturas.
  assert.deepEqual(Object.keys(repositorio), ['listarCategoriasActivas', 'listarProductosActivos', 'buscarProductoActivoPorId', 'filtrarProductosActivos', 'buscarProductosActivosPorIds']);
  // El objeto está congelado.
  assert.equal(Object.isFrozen(repositorio), true);
});
