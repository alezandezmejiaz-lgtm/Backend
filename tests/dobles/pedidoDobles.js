// TSK-087 (E1). Dobles de pruebas del registro de pedidos: almacén transaccional en memoria, repositorio, reloj y emisor de tokens.
// No usa base de datos ni red. Todas las claves y datos son ficticios; la duración de 600 s es el valor PROVISIONAL de pruebas (DP-33).

// Repositorio real, solo para reutilizar su clase de error clasificado.
import { ErrorPedidoRepository } from '../../src/repositories/pedidoRepository.js';
// Gestor real del token, para emitir cotizaciones firmadas con la clave ficticia.
import { crearGestorToken } from '../../src/utils/cotizacionToken.js';

// Clave ficticia de firma de cotizaciones.
export const CLAVE = Buffer.from('clave-ficticia-de-cotizacion-0001-xx', 'utf8');
// Clave ficticia del código de pedido, distinta de la de firma.
export const CLAVE_PEDIDOS = Buffer.from('clave-ficticia-del-codigo-pedido-001', 'utf8');
// Identificador de cotización ficticio.
export const ID_COTIZACION = 'AAAAAAAAAAAAAAAAAAAAAA';
// Segundo identificador de cotización ficticio.
export const ID_COTIZACION_2 = 'BBBBBBBBBBBBBBBBBBBBBB';
// Instante inicial del reloj: viernes 2027-01-15 20:00:00 UTC, es decir 15:00 en America/Guayaquil, dentro del horario oficial (lunes a sábado de 00:00 a 24:00, domingo cerrado).
export const INICIO = 1_800_043_200;
// Configuración completa y ficticia del servicio.
export const CONFIGURACION = Object.freeze({ clave: CLAVE, kid: 'k1', clavePedidos: CLAVE_PEDIDOS, duracionSegundos: 600, topeSegundos: 1800 });
// Teléfono ecuatoriano válido ficticio.
export const TELEFONO_VALIDO = '0991234567';

// Construye un día de la configuración de horario.
const dia = (numero, abre, cierra) => ({ dia: numero, abre, cierra });
// Configuración de negocio con el horario oficial (lunes a sábado de 00:00 a 24:00, domingo cerrado), con retiro y efectivo habilitados.
export function configuracionAbierta(cambios = {}) {
  // Devuelve objetos nuevos para que ninguna prueba comparta estado.
  return {
    // Horario oficial de lunes (1) a sábado (6), de 00:00 a 24:00, en la zona del negocio; el domingo (0) no figura y está cerrado.
    horarios_json: { zona: 'America/Guayaquil', dias: [1, 2, 3, 4, 5, 6].map((numero) => dia(numero, '00:00', '24:00')) },
    // Retiro habilitado y domicilio no.
    modalidades_json: { retiro: true, domicilio: false },
    // Efectivo habilitado y banca móvil no.
    metodos_pago_json: { efectivo: true, banca_movil: false },
    // Variaciones de cada escenario.
    ...cambios
  };
}

// Líneas por defecto de la cotización: 2 x 10.50 y 1 x 5.00, subtotal 26.00.
export const lineasPorDefecto = () => [{ id_producto: '1', cantidad: 2, precio_unitario: '10.50' }, { id_producto: '2', cantidad: 1, precio_unitario: '5.00' }];

// Emite una cotización firmada con la clave ficticia; devuelve el token y la carga usada.
export function emitirCotizacion({ sub = '7', iat = INICIO, exp = INICIO + 600, id_cotizacion = ID_COTIZACION, lineas = lineasPorDefecto(), modalidad_entrega = 'retiro', id_direccion, kid = 'k1', clave = CLAVE, cambios = {} } = {}) {
  // Suma de las líneas en céntimos, calculada con enteros.
  const centimos = lineas.reduce((suma, linea) => suma + linea.cantidad * Math.round(Number(linea.precio_unitario) * 100), 0);
  // Texto con dos decimales a partir de los céntimos.
  const importe = `${Math.floor(centimos / 100)}.${String(centimos % 100).padStart(2, '0')}`;
  // Carga firmada; la dirección solo existe en domicilio.
  const carga = { id_cotizacion, sub, iat, exp, modalidad_entrega, ...(id_direccion === undefined ? {} : { id_direccion }), lineas, subtotal: importe, costo_entrega: '0.00', total: importe, ...cambios };
  // Firma con el gestor real y entrega el token.
  return { token: crearGestorToken({ claves: { [kid]: clave }, kidActivo: kid }).firmar(carga), carga, total: importe };
}

// Cuerpo válido de E1 a partir de un token; los cambios sustituyen o añaden campos.
export const cuerpoPedido = (token, total = '26.00', cambios = {}) => ({ cotizacion: token, total_cotizado: total, metodo_pago: 'efectivo', ...cambios });

// Error de repositorio con código fijo, como los que lanzan las operaciones reales.
export const errorRepo = (codigo) => new ErrorPedidoRepository(codigo);
// Error crudo de MySQL con número de error, como el que puede salir al cerrar la transacción.
export const errorMysql = (errno) => Object.assign(new Error('fallo ficticio'), { original: { errno } });

// Crea el almacén transaccional y el repositorio doble que opera sobre él.
export function crearAlmacen({ productos = new Map([['1', true], ['2', true]]), telefono = TELEFONO_VALIDO, configuracion = configuracionAbierta(), administradores = ['10', '11'], verificadores = ['10'], fallos = {}, ganchos = {}, fallosCierre = [] } = {}) {
  // Estado confirmado: solo lo que sobrevive a un COMMIT.
  const confirmado = { pedidos: [], detalles: [], pagos: [], comprobantes: [], historial: [], auditorias: [], notificaciones: [] };
  // Estado provisional de la transacción abierta.
  let provisional = null;
  // Bitácora ordenada de eventos de transacción y de push.
  const eventos = [];
  // Llamadas observadas por operación.
  const llamadas = {};
  // Contador de identificadores de pedido.
  let siguienteId = 1;
  // Identificador de la transacción actual.
  let numeroTransaccion = 0;
  // Registro de transacciones con las que se escribió cada fila, para comprobar que fue una sola por intento.
  const escriturasPorTransaccion = [];
  // Instancia mutable que representa la transacción abierta.
  let transaccionActual = null;

  // Anota una llamada y ejecuta el fallo programado, si lo hay.
  async function pasar(nombre, argumentos) {
    // Cuenta y guarda los argumentos de la llamada.
    (llamadas[nombre] ??= []).push(argumentos);
    // Ejecuta el gancho previo de la prueba, que puede simular una solicitud concurrente.
    if (typeof ganchos[nombre] === 'function') await ganchos[nombre](argumentos);
    // Toma el siguiente fallo programado para esta operación.
    const cola = fallos[nombre];
    // Si la cola tiene un fallo pendiente, lo lanza una sola vez.
    if (Array.isArray(cola) && cola.length > 0) {
      // Extrae el primer elemento de la cola.
      const siguiente = cola.shift();
      // Un elemento nulo significa «esta vez no falla».
      if (siguiente !== null) throw siguiente;
    }
  }
  // Comprueba que una escritura recibe la transacción abierta y la registra.
  function exigirTransaccion(t, nombre) {
    // Una escritura fuera de la transacción abierta invalida la prueba.
    if (t !== transaccionActual || provisional === null) throw new Error(`escritura-fuera-de-transaccion:${nombre}`);
    // Guarda que esta operación usó la transacción vigente.
    escriturasPorTransaccion.push({ operacion: nombre, transaccion: t.id });
  }

  // Repositorio doble con las mismas operaciones que el real.
  const repositorio = {
    // Lectura simple por código: solo ve lo confirmado.
    async buscarPorCodigo(codigo) {
      // Anota la llamada.
      await pasar('buscarPorCodigo', [codigo]);
      // Busca el pedido confirmado.
      const pedido = confirmado.pedidos.find((fila) => fila.codigo === codigo);
      // Sin pedido no hay fila.
      if (pedido === undefined) return null;
      // Líneas y pago del pedido.
      const detalles = confirmado.detalles.filter((fila) => fila.id_pedido === pedido.id_pedido);
      // Pago del pedido.
      const pago = confirmado.pagos.find((fila) => fila.id_pedido === pedido.id_pedido);
      // Entrega la fila con la misma forma que el repositorio real.
      return { ...pedido, detalles: detalles.map(({ id_producto, cantidad, precio_unitario, subtotal }) => ({ id_producto, cantidad, precio_unitario, subtotal })), pago: { metodo: pago.metodo, estado: pago.estado, monto: pago.monto }, metodo_pago: pago.metodo };
    },
    // Teléfono del titular.
    async leerTelefonoUsuario(id) { await pasar('leerTelefonoUsuario', [id]); return typeof telefono === 'function' ? telefono(id) : telefono; },
    // Configuración del negocio.
    async leerConfiguracionNegocio() { await pasar('leerConfiguracionNegocio', []); return typeof configuracion === 'function' ? configuracion() : configuracion; },
    // Administradores activos, leídos dentro de la transacción.
    async listarAdministradoresActivos(t) { await pasar('listarAdministradoresActivos', [t]); exigirTransaccion(t, 'listarAdministradoresActivos'); return [...administradores]; },
    async listarVerificadoresPagos(t) { await pasar('listarVerificadoresPagos', [t]); exigirTransaccion(t, 'listarVerificadoresPagos'); return [...verificadores]; },
    // Bloqueo compartido de un producto activo.
    async bloquearProductoActivo(id, t) { await pasar('bloquearProductoActivo', [id, t]); exigirTransaccion(t, 'bloquearProductoActivo'); return productos.get(id) === true; },
    // Inserta el pedido; la clave duplicada se informa con el código propio.
    async crearPedido(datos, t) {
      // Anota la llamada y ejecuta ganchos y fallos.
      await pasar('crearPedido', [datos, t]);
      // Comprueba la transacción.
      exigirTransaccion(t, 'crearPedido');
      // El UNIQUE de codigo actúa como árbitro frente a pedidos ya confirmados.
      if (confirmado.pedidos.some((fila) => fila.codigo === datos.codigo)) throw errorRepo('codigo_duplicado');
      // Genera el identificador como texto.
      const id_pedido = String(siguienteId);
      // Avanza el contador.
      siguienteId += 1;
      // Guarda la fila en el estado provisional.
      provisional.pedidos.push({ ...datos, id_pedido, id_direccion: datos.id_direccion ?? null });
      // Entrega el identificador.
      return id_pedido;
    },
    // Inserta las líneas.
    async crearDetalles(filas, t) { await pasar('crearDetalles', [filas, t]); exigirTransaccion(t, 'crearDetalles'); provisional.detalles.push(...filas); },
    // Inserta el pago.
    async crearPago(datos, t) { await pasar('crearPago', [datos, t]); exigirTransaccion(t, 'crearPago'); provisional.pagos.push(datos); },
    async crearPagoBancaMovil(datos, t) {
      await pasar('crearPagoBancaMovil', [datos, t]);
      exigirTransaccion(t, 'crearPagoBancaMovil');
      const id_pago = String(500 + confirmado.pagos.length + provisional.pagos.length);
      provisional.pagos.push({ ...datos, id_pago });
      return id_pago;
    },
    async crearComprobante(datos, t) {
      await pasar('crearComprobante', [datos, t]);
      exigirTransaccion(t, 'crearComprobante');
      if (!provisional.pagos.some((pago) => pago.id_pago === datos.id_pago)) throw new Error('comprobante-sin-pago');
      provisional.comprobantes.push(datos);
    },
    // Inserta el historial.
    async crearHistorial(datos, t) { await pasar('crearHistorial', [datos, t]); exigirTransaccion(t, 'crearHistorial'); provisional.historial.push(datos); },
    // Inserta una auditoría.
    async crearAuditoria(datos, t) { await pasar('crearAuditoria', [datos, t]); exigirTransaccion(t, 'crearAuditoria'); provisional.auditorias.push(datos); },
    // Inserta las notificaciones.
    async crearNotificaciones(filas, t) { await pasar('crearNotificaciones', [filas, t]); exigirTransaccion(t, 'crearNotificaciones'); provisional.notificaciones.push(...filas); }
  };

  // Transacción gestionada: confirma si el trabajo termina y descarta todo si lanza.
  async function enTransaccion(trabajo) {
    // Abre una transacción nueva con identificador propio.
    numeroTransaccion += 1;
    // Objeto que recibe el trabajo.
    transaccionActual = { id: numeroTransaccion };
    // Estado provisional vacío.
    provisional = { pedidos: [], detalles: [], pagos: [], comprobantes: [], historial: [], auditorias: [], notificaciones: [] };
    // Anota el inicio.
    eventos.push('begin');
    // Ejecuta el trabajo.
    try {
      // Espera el resultado del trabajo.
      const resultado = await trabajo(transaccionActual);
      // Un fallo programado al cerrar simula un error del COMMIT.
      if (fallosCierre.length > 0) { const error = fallosCierre.shift(); if (error !== null) throw error; }
      // Confirma todo el estado provisional.
      for (const tabla of Object.keys(confirmado)) confirmado[tabla].push(...provisional[tabla]);
      // Anota la confirmación.
      eventos.push('commit');
      // Entrega el resultado.
      return resultado;
    } catch (error) {
      // Descarta todo el estado provisional.
      eventos.push('rollback');
      // Propaga el error original.
      throw error;
    } finally {
      // Cierra la transacción.
      provisional = null;
      // Ya no hay transacción abierta.
      transaccionActual = null;
    }
  }

  // Entrega el repositorio, la transacción y todo lo observable.
  return { repositorio, enTransaccion, confirmado, eventos, llamadas, escriturasPorTransaccion, productos };
}

// Inserta directamente en lo confirmado un pedido como el que habría creado otra solicitud (carrera o pedido de otro titular).
export function sembrarPedido(almacen, { codigo, id_usuario = '7', modalidad_entrega = 'retiro', lineas = [{ id_producto: '1', cantidad: 2 }, { id_producto: '2', cantidad: 1 }], observaciones = null, estado = 'pendiente', metodo = 'efectivo' }) {
  // Identificador propio de la fila sembrada, lejos de los que genera el doble.
  const id_pedido = String(900 + almacen.confirmado.pedidos.length);
  // Inserta el pedido con importes ficticios coherentes.
  almacen.confirmado.pedidos.push({ id_pedido, id_usuario, id_direccion: null, codigo, estado, modalidad_entrega, subtotal: '26.00', costo_entrega: '0.00', total: '26.00', observaciones, fecha_pedido: new Date('2027-01-15T07:00:00.000Z') });
  // Inserta sus líneas con un precio ficticio.
  for (const linea of lineas) almacen.confirmado.detalles.push({ id_pedido, id_producto: linea.id_producto, cantidad: linea.cantidad, precio_unitario: '10.50', subtotal: '10.50' });
  // Inserta su pago.
  almacen.confirmado.pagos.push({ id_pedido, metodo, monto: '26.00', estado: 'pendiente' });
  // Entrega el identificador.
  return id_pedido;
}

// Reloj doble en segundos; con avance, cada lectura suma ese número de segundos.
export function crearReloj(inicio = INICIO, avancePorLectura = 0) {
  // Estado del reloj.
  const reloj = { ahora: inicio, lecturas: 0 };
  // Función que lee y avanza.
  reloj.leer = () => { const valor = reloj.ahora; reloj.lecturas += 1; reloj.ahora += avancePorLectura; return valor; };
  // Entrega el reloj.
  return reloj;
}
