// Pruebas de activacion y desactivacion de productos (TSK-078, RF-127) sin base de datos.
import { test } from 'node:test';
// Aserciones estrictas de Node para comparar resultados exactos.
import assert from 'node:assert/strict';
// Servicio administrativo que contiene la regla probada.
import { crearAdministracionService } from '../src/services/administracionService.js';

// Construye el servicio con repositorios dobles que anotan cada escritura recibida.
function preparar(producto) {
  // Escrituras de estado observadas durante la prueba.
  const cambios = [];
  // Registros de auditoria observados durante la prueba.
  const auditorias = [];
  // Servicio real conectado a dobles que no tocan ninguna base.
  const servicio = crearAdministracionService({
    // Doble que conserva los registros de auditoria.
    altas: { crearAuditoria: async (datos) => auditorias.push(datos) },
    // Doble que devuelve el producto indicado y conserva cada cambio.
    listados: { buscarEstadoProducto: async () => producto, cambiarEstadoProducto: async (...datos) => cambios.push(datos) },
    // Ejecuta el trabajo con una transaccion ficticia.
    enTransaccion: (trabajo) => trabajo({}),
  });
  // Entrega el servicio junto con lo que anota.
  return { servicio, cambios, auditorias };
}

test('desactivar escribe el estado y deja auditoria', async () => {
  // Producto activo como punto de partida.
  const { servicio, cambios, auditorias } = preparar({ id_producto: 5, activo: 1 });
  // Solicita la desactivacion como usuario 4.
  assert.deepEqual(await servicio.cambiarEstadoProducto('5', { activo: false }, '4'), { id: '5', activo: false });
  // Comprueba que se escribio una sola vez con el estado inactivo.
  assert.equal(cambios.length, 1);
  assert.equal(cambios[0][1], false);
  // Comprueba la accion auditada.
  assert.equal(auditorias[0].accion, 'desactivar_producto');
});

test('repetir el estado actual no escribe ni audita', async () => {
  // Producto que ya esta activo.
  const { servicio, cambios, auditorias } = preparar({ id_producto: 5, activo: 1 });
  // Pide activarlo de nuevo.
  await servicio.cambiarEstadoProducto('5', { activo: true }, '4');
  // No debe existir ninguna escritura.
  assert.equal(cambios.length + auditorias.length, 0);
});

test('rechaza entradas invalidas y productos inexistentes', async () => {
  // Repositorio que no encuentra el producto.
  const { servicio, cambios } = preparar(null);
  // Un estado de texto no es valido.
  await assert.rejects(servicio.cambiarEstadoProducto('5', { activo: 'false' }, '4'), { estado: 400 });
  // Un identificador no numerico no es valido.
  await assert.rejects(servicio.cambiarEstadoProducto('5 OR 1=1', { activo: false }, '4'), { estado: 400 });
  // Un producto que no existe produce 404.
  await assert.rejects(servicio.cambiarEstadoProducto('99', { activo: false }, '4'), { estado: 404 });
  // Ningun caso anterior debe escribir.
  assert.equal(cambios.length, 0);
});
