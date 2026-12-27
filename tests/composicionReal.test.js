import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import express from 'express';
import mysql2 from 'mysql2';
import { Sequelize } from 'sequelize';

import { arrancarServidor, construirOpcionesComposicion, validarClavesEntorno } from '../scripts/arranqueServidor.js';
import { componerServidorLocal } from '../src/config/composicionAdministracion.js';
import { abrirServidorLocal } from './dobles/servidorLocal.js';

const MENSAJE_REVOCACION = 'Configuración de revocación incompleta.';
const MENSAJE_JWT = 'Configuración de claves JWT no válida.';
const MENSAJE_RESTABLECIMIENTO = 'Configuración de restablecimiento no válida.';
const VARIABLES = ['REVOCACION_CLAVE', 'JWT_CLAVE_USUARIO', 'JWT_CLAVE_ADMIN', 'RESTABLECIMIENTO_CLAVE'];

const clave = () => randomBytes(24).toString('hex');
const entornoCompleto = () => ({ REVOCACION_CLAVE: clave(), JWT_CLAVE_USUARIO: clave(), JWT_CLAVE_ADMIN: clave(), RESTABLECIMIENTO_CLAVE: clave() });

function instanciaSinConexion() {
  const sequelize = new Sequelize({ dialect: 'mysql', dialectModule: mysql2, logging: false });
  const prohibida = async () => { throw new Error('conexion prohibida en pruebas'); };
  sequelize.connectionManager.getConnection = prohibida;
  sequelize.authenticate = prohibida;
  return sequelize;
}

async function conVariables(variables, trabajo) {
  const anteriores = Object.fromEntries(VARIABLES.map((nombre) => [nombre, process.env[nombre]]));
  for (const nombre of VARIABLES) delete process.env[nombre];
  Object.assign(process.env, variables);
  try {
    return await trabajo();
  } finally {
    for (const nombre of VARIABLES) {
      if (anteriores[nombre] === undefined) delete process.env[nombre];
      else process.env[nombre] = anteriores[nombre];
    }
  }
}

const funciones = (objeto, nombres) => nombres.every((nombre) => typeof objeto?.[nombre] === 'function');

test('el arranque real construye con los modelos Sequelize los repositorios de edad, restablecimiento y revocación', async () => {
  const sequelize = instanciaSinConexion();
  try {
    const { repositorios } = await construirOpcionesComposicion({ sequelize, entorno: {} });
    const sinPush = await construirOpcionesComposicion({ sequelize, entorno: {} });
    assert.deepEqual([sinPush.push.configurado, sinPush.pedidos.notificarPush, sinPush.pedidosAdmin.notificarPush, funciones(sinPush.push, ['generarToken', 'notificar', 'desvincularUsuario'])], [false, undefined, undefined, true]);
    const conPush = await construirOpcionesComposicion({ sequelize, entorno: { PUSHER_BEAMS_INSTANCE_ID: '11111111-2222-3333-4444-555555555555', PUSHER_BEAMS_SECRET_KEY: 'clave-ficticia-de-prueba' } });
    assert.deepEqual([conPush.push.configurado, typeof conPush.pedidos.notificarPush, typeof conPush.pedidosAdmin.notificarPush], [true, 'function', 'function']);
  assert.equal(typeof conPush.push.desvincularUsuario, 'function');
    assert.equal(funciones(repositorios.edad, ['buscarUsuarioDestino', 'existeVerificacionPresencial']), true);
    assert.equal(funciones(repositorios.restablecimiento, ['leerCuentaParaRestablecer', 'leerUltimaEmision', 'actualizarPasswordHash']), true);
    assert.equal(funciones(repositorios.identidades, ['buscarIdentidadPorId', 'buscarHashPorId']), true);
    assert.equal(funciones(repositorios.altas, ['crearAuditoria', 'existeSesionCerrada']), true);
    assert.equal(funciones(repositorios.cuentas, ['buscarCuentaPorCorreo']), true);
    assert.equal(funciones(repositorios.permisos, ['codigosDeRol']), true);
    assert.equal(funciones(repositorios.registro, ['crearUsuario']), true);
    assert.equal(funciones(repositorios.cuentasAdmin, ['listarCuentas', 'buscarCuenta', 'bloquearAdministradoresActivos', 'leerCuentaBloqueada', 'cambiarRol', 'cambiarEstado', 'crearCuentaAdministrativa', 'listarPermisosDeRol', 'bloquearRol', 'buscarPermiso', 'existeAsignacion', 'retirarAsignacion']), true);
    assert.equal(funciones(repositorios.perfilUsuario, ['leerPerfil', 'leerCuentaBloqueada', 'actualizarPasswordHash', 'actualizarPerfil']), true);
    assert.equal(funciones(repositorios.inventario, ['listarExistencias', 'leerInventario', 'listarMovimientos', 'bloquearInventario', 'actualizarStock', 'actualizarMinimo', 'crearMovimiento', 'buscarPorClave', 'leerNetoPorPedido']), true);
    assert.equal(funciones(repositorios.direcciones, ['listar', 'bloquearUsuario', 'contar', 'leerBloqueada', 'crear', 'actualizar', 'quitarPrincipal', 'existeReferenciaPedido', 'eliminar']), true);
    assert.equal(funciones(repositorios.configuracion, ['leerConfiguracion', 'leerConfiguracionBloqueada', 'actualizarConfiguracion']), true);
    assert.equal(funciones(repositorios.clientes, ['listarClientes', 'leerCliente', 'listarDirecciones', 'listarPedidos', 'leerClienteBloqueado', 'actualizarCliente', 'leerNota', 'leerNotaBloqueada', 'actualizarNota']), true);
    assert.equal(funciones(repositorios.reportes, ['contarPedidosPorEstado', 'contarPagosPorMetodoEstado', 'contarPedidosPendientes', 'contarProductos', 'contarExistenciasBajas', 'listarPedidosRecientes', 'listarInventario', 'exportarInventario', 'listarMovimientos', 'exportarMovimientos', 'agregarVentas', 'agregarVentasPorProducto', 'agregarPerdidas', 'resumirDomicilios', 'sumarGastos']), true);
    assert.equal(funciones(repositorios.configuracion, ['leerDatosBancarios']), true);
    assert.deepEqual(Object.keys(repositorios).sort(), ['altas', 'clientes', 'configuracion', 'cuentas', 'cuentasAdmin', 'direcciones', 'edad', 'gastos', 'identidades', 'inventario', 'ivaCostos', 'listados', 'notificaciones', 'perfilUsuario', 'permisos', 'registro', 'reportes', 'restablecimiento', 'soporte', 'ventas', 'verificacionPagos']);
    assert.equal(funciones(repositorios.soporte, ['existePedidoPropio', 'listarAdministradoresActivos', 'crearSolicitud', 'bloquearSolicitud', 'actualizarSolicitud', 'crearRespuesta', 'crearNotificaciones', 'listarSolicitudesPropias', 'leerSolicitudPropia', 'leerSolicitudAdmin', 'listarRespuestas', 'listarSolicitudesAdmin', 'listarAsignables', 'leerAsignable', 'asignarSolicitud']), true);
    assert.equal(funciones(repositorios.gastos, ['crearGasto', 'listarGastos']), true);
    assert.equal(funciones(repositorios.ventas, ['leerConfiguracionNegocio', 'leerProductoParaVenta', 'existeVentaDePedido', 'leerLineasPedido', 'crearVenta', 'crearDetalles', 'crearPago', 'leerVenta', 'listarVentas', 'bloquearVenta', 'leerLineasVenta', 'anularVenta']), true);
    assert.equal(funciones(repositorios.inventario, ['leerCostoProducto', 'crearPerdidaValorada', 'listarPerdidas']), true);
    assert.equal(funciones(repositorios.ivaCostos, ['listarTarifas', 'leerTarifaVigente', 'crearTarifa', 'bloquearProducto', 'actualizarCostoProducto']), true);
    assert.equal(funciones(repositorios.notificaciones, ['listar', 'leerPropia', 'marcarLeida', 'marcarTodas', 'eliminarPropia']), true);
    assert.equal(funciones(repositorios.verificacionPagos, ['listarEnVerificacion', 'leerDetalle', 'leerComprobantePorPago', 'leerComprobanteDePedido', 'leerPago', 'bloquearPago', 'decidirPago']), true);
  } finally {
    await sequelize.close();
  }
});

test('la composición real expone las rutas de edad, restablecimiento y canje sin abrir ninguna conexión', async (t) => {
  const sequelize = instanciaSinConexion();
  t.after(() => sequelize.close());
  const opciones = await construirOpcionesComposicion({ sequelize, entorno: {} });
  assert.deepEqual([opciones.pedidos.cancelacionUsuario, typeof opciones.pedidos.repositorio.leerStockProducto], [true, 'function']);
  assert.equal(funciones(opciones.catalogoPublico, ['listarCategorias', 'listarProductos', 'obtenerProducto']), true);
  assert.equal(funciones(opciones.asistentes, ['consultar', 'consultarVoz', 'abrirSesionVoz', 'cerrarSesionVoz']), true);
  assert.equal(funciones(opciones.presupuestoAsistentes, ['reservar', 'conciliar', 'liberar', 'barrerReservasVencidas', 'consultarConsumo']), true);
  assert.equal(opciones.presupuestoAsistentes.estimadorConfigurado, false);
  assert.deepEqual([opciones.pedidos.comprobantes, typeof opciones.pedidos.repositorio.crearPagoBancaMovil, typeof opciones.pedidos.repositorio.crearComprobante], [undefined, 'function', 'function']);
  const app = await componerServidorLocal({ express, ...opciones, entorno: entornoCompleto() });
  const servidor = await abrirServidorLocal(app, t);
  const pedir = async (method, ruta, cuerpo) => {
    const r = await fetch(`http://127.0.0.1:${servidor.address().port}${ruta}`, { method, headers: cuerpo ? { 'Content-Type': 'application/json' } : {}, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    const texto = await r.text();
    return [r.status, texto ? JSON.parse(texto) : null];
  };
  assert.deepEqual(await pedir('POST', '/api/admin/cuentas/2/verificacion-edad'), [401, { error: 'sesion_no_valida' }]);
  assert.deepEqual(await pedir('POST', '/api/admin/cuentas/2/codigo-restablecimiento', { identidad_verificada: true, contrasena_actual: 'x' }), [401, { error: 'sesion_no_valida' }]);
  assert.deepEqual(await pedir('POST', '/api/usuarios/restablecimiento', { correo: 'a@example.test' }), [400, { error: 'entrada_invalida' }]);
  const rutasCuentas = [['GET', '/api/admin/cuentas'], ['GET', '/api/admin/cuentas/3'], ['POST', '/api/admin/cuentas', { nombre_completo: 'N', correo: 'n@example.test', contrasena_actual: 'x' }], ['PATCH', '/api/admin/cuentas/3/rol', { rol: 'Usuario', contrasena_actual: 'x' }], ['PATCH', '/api/admin/cuentas/3/estado', { estado: 'inactivo' }], ['GET', '/api/admin/roles/Administrador/permisos'], ['PUT', '/api/admin/roles/Administrador/permisos/cuentas.consultar', { asignado: false, contrasena_actual: 'x' }]];
  for (const [metodo, ruta, cuerpo] of rutasCuentas) assert.deepEqual(await pedir(metodo, ruta, cuerpo), [401, { error: 'sesion_no_valida' }], `${metodo} ${ruta}`);
  assert.deepEqual(await pedir('PUT', '/api/usuarios/contrasena', { contrasena_actual: 'x', contrasena_nueva: 'y' }), [401, { error: 'sesion_no_valida' }]);
  assert.deepEqual(await pedir('PATCH', '/api/usuarios/perfil', { nombre_completo: 'N' }), [401, { error: 'sesion_no_valida' }]);
  for (const [metodo, ruta, cuerpo] of [['GET', '/api/usuarios/direcciones'], ['POST', '/api/usuarios/direcciones', { direccion: 'Calle ficticia' }], ['PATCH', '/api/usuarios/direcciones/3', { direccion: 'Otra calle' }], ['DELETE', '/api/usuarios/direcciones/3']]) assert.deepEqual(await pedir(metodo, ruta, cuerpo), [401, { error: 'sesion_no_valida' }], `${metodo} ${ruta}`);
  assert.deepEqual(await pedir('POST', '/api/cobertura/validacion', { latitud: '-0.93440000', longitud: '-80.21280000' }), [200, { dentro: true, atribucion: 'OpenStreetMap contributors' }]);
  assert.deepEqual(await pedir('POST', '/api/cobertura/validacion', { latitud: '-0.84500000', longitud: '-80.16000000' }), [200, { dentro: false, atribucion: 'OpenStreetMap contributors' }]);
  assert.deepEqual(await pedir('POST', '/api/cobertura/validacion', { latitud: 'x', longitud: '1' }), [400, { error: 'entrada_invalida' }]);
  for (const [metodo, ruta, cuerpo] of [['GET', '/api/admin/configuracion'], ['PATCH', '/api/admin/configuracion', { nombre_comercial: 'N' }]]) assert.deepEqual(await pedir(metodo, ruta, cuerpo), [401, { error: 'sesion_no_valida' }], `${metodo} ${ruta}`);
  for (const [metodo, ruta, cuerpo] of [['GET', '/api/admin/clientes'], ['GET', '/api/admin/clientes/2'], ['GET', '/api/admin/clientes/2/pedidos'], ['PATCH', '/api/admin/clientes/2', { telefono: '0990000000' }], ['PUT', '/api/admin/clientes/2/nota', { nota: 'Nota ficticia' }]]) assert.deepEqual(await pedir(metodo, ruta, cuerpo), [401, { error: 'sesion_no_valida' }], `${metodo} ${ruta}`);
  for (const accion of ['preparacion', 'listo', 'entrega', 'incidencia']) assert.deepEqual(await pedir('POST', `/api/admin/pedidos/5/${accion}`, accion === 'incidencia' ? { motivo: 'x' } : undefined), [401, { error: 'sesion_no_valida' }], accion);
  assert.deepEqual(await pedir('POST', '/api/pedidos/5/cancelacion'), [401, { error: 'sesion_no_valida' }]);
  const formulario = new FormData();
  formulario.append('metodo_pago', 'banca_movil');
  formulario.append('comprobante', new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }), 'a.png');
  const multipart = await fetch(`http://127.0.0.1:${servidor.address().port}/api/pedidos`, { method: 'POST', body: formulario });
  assert.deepEqual([multipart.status, await multipart.json()], [401, { error: 'sesion_no_valida' }]);
  for (const ruta of ['dashboard', 'pedidos-por-estado', 'inventario', 'movimientos', 'pagos', 'inventario/exportacion?formato=csv', 'pagos/exportacion?formato=csv', 'ventas', 'productos-vendidos', 'utilidades', 'iva', 'perdidas', 'domicilios', 'ventas/exportacion?formato=csv', 'domicilios/exportacion?formato=csv']) assert.deepEqual(await pedir('GET', `/api/admin/reportes/${ruta}`), [401, { error: 'sesion_no_valida' }], ruta);
  for (const ruta of ['productos-mas-vendidos', 'ventas/detalle']) assert.deepEqual(await pedir('GET', `/api/admin/reportes/${ruta}`), [404, { error: 'no_encontrado' }], ruta);
  assert.deepEqual(await pedir('GET', '/api/pagos/banca-movil/datos'), [401, { error: 'sesion_no_valida' }]);
  for (const ruta of ['/api/productos?q=', '/api/productos?limite=51', '/api/productos?orden=x', '/api/productos/abc', '/api/categorias?x=1']) assert.deepEqual(await pedir('GET', ruta), [400, { error: 'entrada_invalida' }], ruta);
  for (const ruta of ['/api/categorias', '/api/productos', '/api/productos?q=vino&orden=precio_asc', '/api/productos/1']) assert.deepEqual(await pedir('GET', ruta), [503, { error: 'no_disponible' }], ruta);
  assert.deepEqual((await pedir('GET', '/api/demo/catalogo'))[0], 503);
  for (const asistente of ['aac-001', 'aac-002', 'aac-003', 'aac-009']) assert.deepEqual(await pedir('POST', `/api/asistentes/${asistente}/consultas`, { mensaje: 'precio del vino' }), [401, { error: 'sesion_no_valida' }], asistente);
  assert.deepEqual((await pedir('GET', '/api/asistentes/aac-001/consultas'))[0], 404);
  for (const [metodo, ruta] of [['GET', '/api/soporte/solicitudes'], ['POST', '/api/soporte/solicitudes'], ['GET', '/api/soporte/solicitudes/1'], ['POST', '/api/soporte/solicitudes/1/respuestas'], ['GET', '/api/admin/soporte/solicitudes'], ['GET', '/api/admin/soporte/solicitudes/1'], ['POST', '/api/admin/soporte/solicitudes/1/respuestas'], ['POST', '/api/admin/soporte/solicitudes/1/estado'], ['POST', '/api/admin/soporte/solicitudes/1/asignacion'], ['GET', '/api/admin/soporte/asignables']]) assert.deepEqual(await pedir(metodo, ruta, metodo === 'POST' ? { asunto: 'a', descripcion: 'b' } : undefined), [401, { error: 'sesion_no_valida' }], `${metodo} ${ruta}`);
  for (const ruta of ['/api/notificaciones/beams-token', '/api/admin/notificaciones/beams-token']) assert.deepEqual(await pedir('GET', ruta), [401, { error: 'sesion_no_valida' }], ruta);
  for (const asistente of ['aac-001', 'aac-003']) assert.deepEqual(await pedir('POST', `/api/asistentes/${asistente}/voz/mensajes`), [401, { error: 'sesion_no_valida' }], asistente);
  for (const asistente of ['aac-001', 'aac-003']) {
    assert.deepEqual(await pedir('POST', `/api/asistentes/${asistente}/voz/sesiones`), [401, { error: 'sesion_no_valida' }], asistente);
    assert.deepEqual(await pedir('DELETE', `/api/asistentes/${asistente}/voz/sesiones/${'a'.repeat(32)}`), [401, { error: 'sesion_no_valida' }], asistente);
  }
  for (const [metodo, ruta, cuerpo] of [['PUT', '/api/admin/productos/5', { nombre: 'Otro' }], ['DELETE', '/api/admin/productos/5'], ['GET', '/api/admin/productos/5/historial-precios']]) assert.deepEqual(await pedir(metodo, ruta, cuerpo), [401, { error: 'sesion_no_valida' }], `${metodo} ${ruta}`);
  assert.deepEqual(await pedir('GET', '/api/admin/asistentes/consumo'), [401, { error: 'sesion_no_valida' }]);
  for (const [metodo, ruta, cuerpo] of [['GET', '/api/admin/iva/tarifas'], ['POST', '/api/admin/iva/tarifas', { tarifa: '15.00', vigente_desde: '2027-01-01' }], ['PATCH', '/api/admin/productos/5/costo', { costo_adquisicion: '1.00' }], ['GET', '/api/admin/gastos'], ['POST', '/api/admin/gastos', { tipo: 'combustible', mes: '2027-01', monto: '10.00' }], ['GET', '/api/admin/inventario/perdidas'], ['GET', '/api/admin/ventas'], ['GET', '/api/admin/ventas/1'], ['POST', '/api/admin/ventas/1/anulacion', { motivo: 'Error de digitación' }], ['POST', '/api/admin/ventas', { lineas: [{ id_producto: '1', cantidad: 1 }], edad_verificada: true, metodo_pago: 'efectivo' }]]) assert.deepEqual(await pedir(metodo, ruta, cuerpo), [401, { error: 'sesion_no_valida' }], `${metodo} ${ruta}`);
  for (const [metodo, ruta, cuerpo] of [['GET', '/api/admin/pagos/verificacion'], ['GET', '/api/admin/pagos/5'], ['GET', '/api/admin/pagos/5/comprobante'], ['POST', '/api/admin/pagos/5/aprobacion', { ingreso_verificado: true }], ['POST', '/api/admin/pagos/5/rechazo', { motivo: 'x' }], ['GET', '/api/pedidos/5/comprobante']]) assert.deepEqual(await pedir(metodo, ruta, cuerpo), [401, { error: 'sesion_no_valida' }], `${metodo} ${ruta}`);
  assert.deepEqual(await pedir('POST', '/api/admin/inventario/perdidas', { producto: '1' }), [401, { error: 'sesion_no_valida' }]);
  for (const [metodo, ruta] of [['GET', '/api/notificaciones'], ['POST', '/api/notificaciones/lectura'], ['POST', '/api/notificaciones/5/lectura'], ['GET', '/api/admin/notificaciones'], ['POST', '/api/admin/notificaciones/lectura'], ['POST', '/api/admin/notificaciones/5/lectura']]) assert.deepEqual(await pedir(metodo, ruta), [401, { error: 'sesion_no_valida' }], `${metodo} ${ruta}`);
  assert.deepEqual(await pedir('POST', '/api/admin/cuentas/2/otra-ruta'), [404, { error: 'no_encontrado' }]);
  assert.deepEqual(await pedir('GET', '/api/usuarios/perfil'), [401, { error: 'sesion_no_valida' }]);
});

test('COMPROBANTES_DIR habilita el almacén privado de comprobantes solo si es una ruta absoluta; sin ella o relativa la banca móvil queda no habilitada', async (t) => {
  const sequelize = instanciaSinConexion();
  t.after(() => sequelize.close());
  const absoluto = fileURLToPath(new URL('../uploads', import.meta.url));
  const con = await construirOpcionesComposicion({ sequelize, entorno: { COMPROBANTES_DIR: absoluto } });
  assert.equal(funciones(con.pedidos.comprobantes, ['disponible', 'guardar', 'descartarPreparado']), true);
  for (const COMPROBANTES_DIR of [undefined, '', '   ', 'relativo/comprobantes']) assert.equal((await construirOpcionesComposicion({ sequelize, entorno: { COMPROBANTES_DIR } })).pedidos.comprobantes, undefined, String(COMPROBANTES_DIR));
  const app = await componerServidorLocal({ express, ...con, entorno: entornoCompleto() });
  assert.equal(typeof app, 'function');
});

test('sin RESTABLECIMIENTO_CLAVE, con una clave corta o repetida, o sin las claves de revocación o JWT válidas, la composición falla cerrada con mensaje fijo y sin mostrar valores', async () => {
  const sequelize = instanciaSinConexion();
  try {
    const opciones = await construirOpcionesComposicion({ sequelize, entorno: {} });
    const base = entornoCompleto();
    const repetida = clave();
    const casos = [
      [{ ...base, RESTABLECIMIENTO_CLAVE: undefined }, MENSAJE_RESTABLECIMIENTO],
      [{ ...base, RESTABLECIMIENTO_CLAVE: 'corta-secreta' }, MENSAJE_RESTABLECIMIENTO],
      [{ ...base, RESTABLECIMIENTO_CLAVE: base.REVOCACION_CLAVE }, MENSAJE_RESTABLECIMIENTO],
      [{ ...base, RESTABLECIMIENTO_CLAVE: base.JWT_CLAVE_ADMIN }, MENSAJE_RESTABLECIMIENTO],
      [{ ...base, JWT_CLAVE_USUARIO: repetida, JWT_CLAVE_ADMIN: repetida }, MENSAJE_JWT],
      [{ ...base, JWT_CLAVE_ADMIN: 'corta-secreta' }, MENSAJE_JWT],
      [{ ...base, REVOCACION_CLAVE: undefined }, MENSAJE_REVOCACION],
      [{ ...base, REVOCACION_CLAVE: 'corta-secreta' }, MENSAJE_REVOCACION]
    ];
    for (const [entorno, mensaje] of casos) {
      const error = await componerServidorLocal({ express, ...opciones, entorno }).then(() => null, (e) => e);
      assert.deepEqual([error?.name, error?.message], ['TypeError', mensaje]);
      for (const valor of Object.values(entorno)) if (typeof valor === 'string') assert.equal(error.message.includes(valor), false);
    }
  } finally {
    await sequelize.close();
  }
});

test('validarClavesEntorno acepta el entorno completo y falla cerrada con mensajes fijos', () => {
  assert.doesNotThrow(() => validarClavesEntorno(entornoCompleto()));
  assert.doesNotThrow(() => validarClavesEntorno({ REVOCACION_CLAVE: clave(), RESTABLECIMIENTO_CLAVE: clave() }));
  const base = entornoCompleto();
  const repetida = clave();
  const casos = [
    [{}, MENSAJE_REVOCACION],
    [{ ...base, REVOCACION_CLAVE: 'corta' }, MENSAJE_REVOCACION],
    [{ ...base, JWT_CLAVE_USUARIO: 'corta' }, MENSAJE_JWT],
    [{ ...base, JWT_CLAVE_USUARIO: repetida, JWT_CLAVE_ADMIN: repetida }, MENSAJE_JWT],
    [{ ...base, RESTABLECIMIENTO_CLAVE: undefined }, MENSAJE_RESTABLECIMIENTO],
    [{ ...base, RESTABLECIMIENTO_CLAVE: base.JWT_CLAVE_USUARIO }, MENSAJE_RESTABLECIMIENTO],
    [{ ...base, RESTABLECIMIENTO_CLAVE: base.REVOCACION_CLAVE }, MENSAJE_RESTABLECIMIENTO]
  ];
  for (const [entorno, mensaje] of casos) assert.throws(() => validarClavesEntorno(entorno), { name: 'TypeError', message: mensaje });
});

test('arrancarServidor sin las claves del entorno falla cerrado antes de crear evidencias, pedir la clave de MySQL o conectar', async () => {
  const carpeta = fileURLToPath(new URL('../../.evidencias/TSK-119-claves', import.meta.url));
  const existiaAntes = existsSync(carpeta);
  const casos = [
    [{}, MENSAJE_REVOCACION],
    [{ REVOCACION_CLAVE: clave() }, MENSAJE_RESTABLECIMIENTO],
    [{ REVOCACION_CLAVE: clave(), RESTABLECIMIENTO_CLAVE: 'corta' }, MENSAJE_RESTABLECIMIENTO]
  ];
  for (const [variables, mensaje] of casos) {
    await conVariables(variables, async () => {
      await assert.rejects(arrancarServidor({ nombreLog: 'TSK-119-claves' }), { name: 'TypeError', message: mensaje });
    });
  }
  assert.equal(existsSync(carpeta), existiaAntes);
});

test('el arranque común valida las claves antes de crear evidencias y de pedir la clave de MySQL, sin imprimir sus valores, y el launcher real no cambia', () => {
  const comun = readFileSync(fileURLToPath(new URL('../scripts/arranqueServidor.js', import.meta.url)), 'utf8');
  const real = readFileSync(fileURLToPath(new URL('../scripts/servidorCatalogo.js', import.meta.url)), 'utf8');
  const validacion = comun.indexOf('validarClavesEntorno(process.env);');
  assert.equal(validacion > 0, true);
  assert.equal(validacion < comun.indexOf('mkdirSync(CARPETA_LOG'), true);
  assert.equal(validacion < comun.indexOf('await leerContrasenaOculta'), true);
  assert.equal(/console\.log\([^)]*(REVOCACION_CLAVE|RESTABLECIMIENTO_CLAVE|JWT_CLAVE)/.test(comun), false);
  assert.equal(/anotar\([^)]*(REVOCACION_CLAVE|RESTABLECIMIENTO_CLAVE|JWT_CLAVE)/.test(comun), false);
  assert.match(real, /await arrancarServidor\(\);/);
});
