// TSK-086 (E17). Pruebas del validador del cuerpo de POST /api/cotizaciones: lista cerrada, líneas y cantidades (Q-05, DP-30).
// La validez del token de cotizacion_anterior NO se prueba aquí: la decide el servicio con 422 (contrato §1.15 y §3.1).
// Sin base de datos ni red.

// Aserciones estrictas de Node, que comparan sin conversiones implícitas.
import assert from 'node:assert/strict';
// Ejecutor de pruebas integrado de Node.
import test from 'node:test';

// Validador bajo prueba.
import { validarCotizacion } from '../src/validators/cotizacionValidator.js';

// Cuerpo válido de retiro con dos líneas.
function cuerpo(cambios = {}) {
  // Devuelve un objeto nuevo en cada llamada para que ninguna prueba comparta estado.
  return { modalidad_entrega: 'retiro', detalles: [{ id_producto: '1', cantidad: 2 }, { id_producto: '2', cantidad: 1 }], ...cambios };
}

test('acepta un cuerpo válido y devuelve una copia desvinculada del original', () => {
  // Cuerpo recibido.
  const entrada = cuerpo();
  // Valida el cuerpo.
  const resultado = validarCotizacion(entrada);
  // La copia tiene el mismo contenido.
  assert.deepEqual(resultado, { modalidad_entrega: 'retiro', detalles: [{ id_producto: '1', cantidad: 2 }, { id_producto: '2', cantidad: 1 }] });
  // No es el mismo objeto.
  assert.notEqual(resultado, entrada);
  // Tampoco comparte las líneas.
  assert.notEqual(resultado.detalles[0], entrada.detalles[0]);
  // Una modificación posterior del original...
  entrada.detalles[0].cantidad = 999;
  // ...no afecta a la copia.
  assert.equal(resultado.detalles[0].cantidad, 2);
});

test('rechaza todo campo no documentado, incluidos id_usuario, precios y totales', () => {
  // Recorre los campos que solo el servidor puede fijar o que no existen en el contrato.
  for (const campo of ['id_usuario', 'precio', 'total', 'total_cotizado', 'subtotal', 'codigo', 'estado', 'rol', 'clave_idempotencia', 'metodo_pago', 'observaciones']) {
    // Un solo campo adicional invalida la solicitud completa.
    assert.equal(validarCotizacion(cuerpo({ [campo]: 'x' })), null, campo);
  }
  // Cuerpo con un campo no enumerable, invisible para Object.keys.
  const oculto = cuerpo();
  // Define el campo oculto.
  Object.defineProperty(oculto, 'id_usuario', { value: '1', enumerable: false });
  // El campo oculto también se detecta.
  assert.equal(validarCotizacion(oculto), null);
  // Un campo cuya clave es un símbolo también se detecta.
  assert.equal(validarCotizacion({ ...cuerpo(), [Symbol('x')]: 1 }), null);
});

test('rechaza cuerpos que no son un objeto literal o que carecen de campos obligatorios', () => {
  // Recorre valores que no son objetos literales.
  for (const valor of [undefined, null, 'texto', 5, true, [], [cuerpo()]]) {
    // Cada uno se rechaza.
    assert.equal(validarCotizacion(valor), null);
  }
  // Falta la modalidad.
  assert.equal(validarCotizacion({ detalles: cuerpo().detalles }), null);
  // Faltan las líneas.
  assert.equal(validarCotizacion({ modalidad_entrega: 'retiro' }), null);
  // Recorre modalidades desconocidas o de otro tipo.
  for (const modalidad of ['envio', 'Retiro', '', 1, null]) {
    // Cada una se rechaza.
    assert.equal(validarCotizacion(cuerpo({ modalidad_entrega: modalidad })), null);
  }
  // Define una clase cuyas instancias no son objetos literales.
  const Falso = class { constructor() { Object.assign(this, cuerpo()); } };
  // Una instancia de clase no es un objeto literal.
  assert.equal(validarCotizacion(new Falso()), null);
});

test('rechaza líneas repetidas, vacías, excesivas o con campos adicionales', () => {
  // Un producto repetido se rechaza.
  assert.equal(validarCotizacion(cuerpo({ detalles: [{ id_producto: '1', cantidad: 1 }, { id_producto: '1', cantidad: 2 }] })), null);
  // Sin líneas se rechaza.
  assert.equal(validarCotizacion(cuerpo({ detalles: [] })), null);
  // Recorre detalles que no son una lista.
  for (const detalles of [undefined, null, 'x', {}, 1]) {
    // Cada uno se rechaza.
    assert.equal(validarCotizacion(cuerpo({ detalles })), null);
  }
  // Construye 50 líneas distintas.
  const cincuenta = Array.from({ length: 50 }, (_, i) => ({ id_producto: String(i + 1), cantidad: 1 }));
  // Cincuenta líneas son válidas.
  assert.notEqual(validarCotizacion(cuerpo({ detalles: cincuenta })), null);
  // Cincuenta y una no lo son.
  assert.equal(validarCotizacion(cuerpo({ detalles: [...cincuenta, { id_producto: '51', cantidad: 1 }] })), null);
  // El precio nunca viaja del cliente.
  assert.equal(validarCotizacion(cuerpo({ detalles: [{ id_producto: '1', cantidad: 1, precio_unitario: '0.01' }] })), null);
  // Una línea sin cantidad se rechaza.
  assert.equal(validarCotizacion(cuerpo({ detalles: [{ id_producto: '1' }] })), null);
  // Una línea sin producto se rechaza.
  assert.equal(validarCotizacion(cuerpo({ detalles: [{ cantidad: 1 }] })), null);
  // Una línea que no es un objeto se rechaza.
  assert.equal(validarCotizacion(cuerpo({ detalles: ['1'] })), null);
});

test('rechaza cantidades y productos fuera de rango o con tipo incorrecto', () => {
  // Recorre cantidades inválidas: cero, negativa, sobre 999, decimal, texto, nula, indefinida, no finitas y no seguras.
  for (const cantidad of [0, -1, 1000, 1.5, '2', null, undefined, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
    // Cada cantidad inválida se rechaza.
    assert.equal(validarCotizacion(cuerpo({ detalles: [{ id_producto: '1', cantidad }] })), null, String(cantidad));
  }
  // El extremo inferior válido se acepta.
  assert.notEqual(validarCotizacion(cuerpo({ detalles: [{ id_producto: '1', cantidad: 1 }] })), null);
  // El extremo superior válido se acepta.
  assert.notEqual(validarCotizacion(cuerpo({ detalles: [{ id_producto: '1', cantidad: 999 }] })), null);
  // Recorre identificadores inválidos: números, ceros iniciales, cero, signo, texto libre, inyección, exceso de BIGINT y nulo.
  for (const id of [1, '01', '0', '-1', 'a', '', '1 OR 1=1', '9223372036854775808', null]) {
    // Cada identificador inválido se rechaza.
    assert.equal(validarCotizacion(cuerpo({ detalles: [{ id_producto: id, cantidad: 1 }] })), null, String(id));
  }
});

test('la dirección solo existe en domicilio', () => {
  // Retiro con dirección se rechaza en lugar de ignorarse.
  assert.equal(validarCotizacion(cuerpo({ id_direccion: '5' })), null);
  // Domicilio sin dirección se rechaza.
  assert.equal(validarCotizacion(cuerpo({ modalidad_entrega: 'domicilio' })), null);
  // Domicilio con dirección canónica es estructuralmente válido (el servicio lo responderá con 409 de cobertura).
  assert.equal(validarCotizacion(cuerpo({ modalidad_entrega: 'domicilio', id_direccion: '5' })).id_direccion, '5');
  // Una dirección con forma inválida se rechaza.
  assert.equal(validarCotizacion(cuerpo({ modalidad_entrega: 'domicilio', id_direccion: '05' })), null);
});

test('cotizacion_anterior: solo se exige que sea una cadena; su validez como token la decide el servicio con 422', () => {
  // Una cadena con aspecto de token se conserva sin interpretarla.
  assert.equal(validarCotizacion(cuerpo({ cotizacion_anterior: 'abc.def' })).cotizacion_anterior, 'abc.def');
  // Una cadena vacía es estructuralmente válida: el servicio la rechazará como token inválido (422), no como cuerpo mal formado (400).
  assert.equal(validarCotizacion(cuerpo({ cotizacion_anterior: '' })).cotizacion_anterior, '');
  // Una cadena muy larga también pasa la validación estructural: el límite de tamaño lo impone el cuerpo HTTP de 8 kb.
  assert.equal(validarCotizacion(cuerpo({ cotizacion_anterior: 'a'.repeat(9000) })).cotizacion_anterior.length, 9000);
  // Recorre valores que no son cadena.
  for (const valor of [5, null, {}, [], true]) {
    // Un valor que no es cadena es un cuerpo mal formado (400).
    assert.equal(validarCotizacion(cuerpo({ cotizacion_anterior: valor })), null);
  }
});

test('un getter hostil que lanza se trata como entrada inválida sin propagar el error', () => {
  // Cuerpo cuyo campo obligatorio lanza al leerse.
  const hostil = cuerpo();
  // Redefine la modalidad como un accesor que lanza.
  Object.defineProperty(hostil, 'modalidad_entrega', { enumerable: true, get() { throw new Error('detalle-interno'); } });
  // No lanza: devuelve null.
  assert.equal(validarCotizacion(hostil), null);
});
