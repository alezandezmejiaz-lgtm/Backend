import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { crearCatalogoEventosController } from '../src/controllers/catalogoEventosController.js';
import { crearPublicadorCambios, recursosAfectados } from '../src/middlewares/publicarCambios.js';
import { crearCatalogoEventos } from '../src/services/catalogoEventosService.js';

function relojFalso() {
  const tareas = new Map();
  const intervalos = new Map();
  let id = 0;
  return {
    setTimeout: (fn) => { id += 1; tareas.set(id, fn); return id; },
    clearTimeout: (n) => tareas.delete(n),
    setInterval: (fn) => { id += 1; intervalos.set(id, fn); return id; },
    clearInterval: (n) => intervalos.delete(n),
    disparar: () => { const lista = [...tareas.values()]; tareas.clear(); lista.forEach((fn) => fn()); },
    latir: () => [...intervalos.values()].forEach((fn) => fn()),
    intervalosActivos: () => intervalos.size
  };
}

function clienteFalso(origen = '203.0.113.5') {
  const recibido = [];
  return { origen, recibido, cerrado: false, escribir(texto) { recibido.push(texto); return true; }, cerrar() { this.cerrado = true; } };
}

test('el saludo trae retry, hola y los contadores en memoria', () => {
  const eventos = crearCatalogoEventos({ temporizadores: relojFalso() });
  const { saludo } = eventos.suscribir(clienteFalso());
  assert.equal(saludo, 'retry: 2000\nevent: hola\ndata: {"catalogo":0,"negocio":0}\n\n');
});

test('varios cambios dentro de la ventana producen un solo evento por recurso', () => {
  const reloj = relojFalso();
  const eventos = crearCatalogoEventos({ temporizadores: reloj });
  const cliente = clienteFalso();
  eventos.suscribir(cliente);
  eventos.publicar('catalogo');
  eventos.publicar('catalogo');
  eventos.publicar('negocio');
  eventos.publicar('desconocido');
  assert.deepEqual(cliente.recibido, []);
  reloj.disparar();
  assert.deepEqual(cliente.recibido, [
    'event: cambio\ndata: {"recurso":"catalogo","v":1}\n\n',
    'event: cambio\ndata: {"recurso":"negocio","v":1}\n\n'
  ]);
  eventos.publicar('catalogo');
  reloj.disparar();
  assert.equal(cliente.recibido.at(-1), 'event: cambio\ndata: {"recurso":"catalogo","v":2}\n\n');
  assert.deepEqual(eventos.versiones(), { catalogo: 2, negocio: 1 });
});

test('el latido se envía mientras haya clientes y se detiene al quedar sin ellos', () => {
  const reloj = relojFalso();
  const eventos = crearCatalogoEventos({ temporizadores: reloj });
  const cliente = clienteFalso();
  const suscripcion = eventos.suscribir(cliente);
  reloj.latir();
  assert.deepEqual(cliente.recibido, [': ping\n\n']);
  suscripcion.cancelar();
  assert.equal(reloj.intervalosActivos(), 0);
  assert.equal(eventos.conexiones(), 0);
});

test('límites: 5 por origen y 300 en total, con liberación al cancelar', () => {
  const eventos = crearCatalogoEventos({ temporizadores: relojFalso(), maximoConexiones: 7 });
  const suscripciones = Array.from({ length: 5 }, () => eventos.suscribir(clienteFalso('198.51.100.1')));
  assert.throws(() => eventos.suscribir(clienteFalso('198.51.100.1')), { codigo: 'limite_origen' });
  eventos.suscribir(clienteFalso('198.51.100.2'));
  eventos.suscribir(clienteFalso('198.51.100.3'));
  assert.throws(() => eventos.suscribir(clienteFalso('198.51.100.4')), { codigo: 'limite_total' });
  suscripciones[0].cancelar();
  assert.doesNotThrow(() => eventos.suscribir(clienteFalso('198.51.100.1')));
});

test('un cliente que falla al escribir se descarta y cerrar() cierra todos los flujos', () => {
  const reloj = relojFalso();
  const eventos = crearCatalogoEventos({ temporizadores: reloj });
  const caido = { ...clienteFalso(), escribir() { throw new Error('roto'); } };
  const sano = clienteFalso('198.51.100.9');
  eventos.suscribir(caido);
  eventos.suscribir(sano);
  eventos.publicar('catalogo');
  reloj.disparar();
  assert.equal(eventos.conexiones(), 1);
  eventos.cerrar();
  assert.equal(sano.cerrado, true);
  assert.equal(eventos.conexiones(), 0);
  assert.throws(() => eventos.suscribir(clienteFalso()), { codigo: 'servicio_cerrado' });
});

test('las reglas asignan recurso por método y ruta, y descartan lecturas y rutas ajenas', () => {
  assert.deepEqual(recursosAfectados('PATCH', '/api/admin/productos/12'), ['catalogo']);
  assert.deepEqual(recursosAfectados('POST', '/api/admin/categorias'), ['catalogo']);
  assert.deepEqual(recursosAfectados('PUT', '/api/admin/productos-destacados'), ['catalogo']);
  assert.deepEqual(recursosAfectados('POST', '/api/admin/inventario/7/entradas'), ['catalogo']);
  assert.deepEqual(recursosAfectados('POST', '/api/pedidos'), ['catalogo']);
  assert.deepEqual(recursosAfectados('POST', '/api/pedidos/3/cancelacion'), ['catalogo']);
  assert.deepEqual(recursosAfectados('POST', '/api/admin/pedidos/3/confirmacion'), ['catalogo']);
  assert.deepEqual(recursosAfectados('POST', '/api/admin/pagos/3/aprobacion'), ['catalogo']);
  assert.deepEqual(recursosAfectados('POST', '/api/admin/ventas/3/anulacion'), ['catalogo']);
  assert.deepEqual(recursosAfectados('PATCH', '/api/admin/configuracion'), ['negocio']);
  assert.deepEqual(recursosAfectados('GET', '/api/admin/productos/12'), []);
  assert.deepEqual(recursosAfectados('POST', '/api/admin/sesion'), []);
  assert.deepEqual(recursosAfectados('PATCH', '/api/admin/productos/12/costo'), []);
});

test('el middleware publica solo con respuesta exitosa al terminar', () => {
  const publicados = [];
  const middleware = crearPublicadorCambios({ eventos: { publicar: (recurso) => publicados.push(recurso) } });
  const ejecutar = (metodo, ruta, estado) => {
    const res = new EventEmitter();
    res.statusCode = estado;
    let siguiente = false;
    middleware({ method: metodo, path: ruta }, res, () => { siguiente = true; });
    assert.equal(siguiente, true);
    res.emit('finish');
  };
  ejecutar('PATCH', '/api/admin/configuracion', 200);
  ejecutar('PATCH', '/api/admin/configuracion', 403);
  ejecutar('GET', '/api/admin/configuracion', 200);
  ejecutar('POST', '/api/pedidos', 201);
  assert.deepEqual(publicados, ['negocio', 'catalogo']);
});

test('el controlador responde el flujo con las cabeceras del contrato y libera al cerrarse', () => {
  const eventos = crearCatalogoEventos({ temporizadores: relojFalso() });
  const controlador = crearCatalogoEventosController({ eventos, resolverOrigen: () => '203.0.113.7' });
  const escrito = [];
  let cabeceras;
  const res = new EventEmitter();
  Object.assign(res, {
    destroyed: false,
    writableEnded: false,
    writableLength: 0,
    writeHead: (estado, h) => { res.estado = estado; cabeceras = h; },
    flushHeaders: () => {},
    write: (texto) => { escrito.push(texto); return true; },
    end: () => { res.writableEnded = true; }
  });
  controlador.abrir({ method: 'GET', socket: {} }, res);
  assert.equal(res.estado, 200);
  assert.equal(cabeceras['Content-Type'], 'text/event-stream; charset=utf-8');
  assert.equal(cabeceras['Cache-Control'], 'no-cache, no-transform');
  assert.equal(cabeceras['X-Accel-Buffering'], 'no');
  assert.match(escrito[0], /^retry: 2000\nevent: hola\n/);
  assert.equal(eventos.conexiones(), 1);
  res.emit('close');
  assert.equal(eventos.conexiones(), 0);
});

test('el controlador responde 503 con Retry-After al superar el límite', () => {
  const eventos = crearCatalogoEventos({ temporizadores: relojFalso(), maximoPorOrigen: 1 });
  const controlador = crearCatalogoEventosController({ eventos, resolverOrigen: () => '203.0.113.7' });
  const crearRes = () => {
    const res = new EventEmitter();
    Object.assign(res, {
      destroyed: false,
      writableEnded: false,
      writableLength: 0,
      cabeceras: {},
      writeHead: () => {},
      flushHeaders: () => {},
      write: () => true,
      end: () => {},
      set(valor) { Object.assign(this.cabeceras, valor); return this; },
      status(codigo) { this.estado = codigo; return this; },
      json(cuerpo) { this.cuerpo = cuerpo; return this; }
    });
    return res;
  };
  controlador.abrir({ method: 'GET', socket: {} }, crearRes());
  const rechazada = crearRes();
  controlador.abrir({ method: 'GET', socket: {} }, rechazada);
  assert.deepEqual([rechazada.estado, rechazada.cabeceras['Retry-After'], rechazada.cuerpo], [503, '5', { error: 'demasiadas_conexiones' }]);
});
