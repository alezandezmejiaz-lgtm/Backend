// Declara las rutas del panel administrativo.
export function registrarRutasAdministracion({ app, express, controlador }) {
  // Cuerpo pequeno para sesion y categorias.
  const corto = express.json({ limit: '4kb' });
  // Cuerpo mayor solo para el producto con su fotografia.
  const conImagen = express.json({ limit: '750kb' });
  // Inicio de sesion, unica ruta sin credencial.
  app.post('/api/admin/sesion', corto, controlador.iniciarSesion);
  // Cierre de sesion.
  app.delete('/api/admin/sesion', controlador.cerrarSesion);
  // Consulta protegida.
  app.get('/api/admin/catalogo', controlador.exigirAdministrador, controlador.consultar);
  // Alta protegida de categoria; se autoriza antes de leer el cuerpo.
  app.post('/api/admin/categorias', controlador.exigirAdministrador, corto, controlador.crearCategoria);
  app.patch('/api/admin/categorias/:id', controlador.exigirAdministrador, express.json({ limit: '256kb' }), controlador.editarCategoria);
  app.delete('/api/admin/categorias/:id', controlador.exigirAdministrador, controlador.eliminarCategoria);
  // Alta protegida de producto.
  app.post('/api/admin/productos', controlador.exigirAdministrador, conImagen, controlador.crearProducto);
  // Activa o desactiva un producto; exige sesion de Administrador antes de leer el cuerpo (RF-127).
  app.patch('/api/admin/productos/:id', controlador.exigirAdministrador, corto, controlador.cambiarEstadoProducto);
  app.put('/api/admin/productos/:id', controlador.exigirAdministrador, conImagen, controlador.editarProducto);
  app.delete('/api/admin/productos/:id', controlador.exigirAdministrador, controlador.eliminarProducto);
  app.get('/api/admin/productos/:id/historial-precios', controlador.exigirAdministrador, controlador.historialPrecios);
  // TSK-116: verificacion de edad presencial; solo se registra si el controlador la ofrece, exige el permiso edad.verificar y no lee cuerpo.
  if (typeof controlador.verificarEdadCuenta === 'function') app.post('/api/admin/cuentas/:id/verificacion-edad', controlador.exigirVerificadorEdad, controlador.verificarEdadCuenta);
  // TSK-118 (OP7): emision del codigo de restablecimiento; solo se registra si el controlador la ofrece, autoriza con el permiso reservado ANTES de leer el cuerpo y luego lee un cuerpo pequeno.
  if (typeof controlador.listarCuentas === 'function') {
    app.get('/api/admin/cuentas', controlador.autenticarAdmin, controlador.listarCuentas);
    app.get('/api/admin/cuentas/:id', controlador.autenticarAdmin, controlador.detalleCuenta);
    app.post('/api/admin/cuentas', controlador.autenticarAdmin, corto, controlador.crearCuentaAdministrativa);
    app.patch('/api/admin/cuentas/:id/rol', controlador.autenticarAdmin, corto, controlador.asignarRolCuenta);
    app.patch('/api/admin/cuentas/:id/estado', controlador.autenticarAdmin, corto, controlador.cambiarEstadoCuenta);
    app.get('/api/admin/roles/:rol/permisos', controlador.autenticarAdmin, controlador.consultarPermisosRol);
    app.put('/api/admin/roles/:rol/permisos/:codigo', controlador.autenticarAdmin, corto, controlador.modificarPermisoRol);
  }
  if (typeof controlador.listarInventario === 'function') {
    app.get('/api/admin/inventario', controlador.autenticarAdmin, controlador.listarInventario);
    app.post('/api/admin/inventario/perdidas', controlador.autenticarAdmin, corto, controlador.registrarPerdidaInventario);
    app.get('/api/admin/inventario/perdidas', controlador.autenticarAdmin, controlador.listarPerdidasInventario);
  app.get('/api/admin/inventario/:id_producto/movimientos', controlador.autenticarAdmin, controlador.listarMovimientosInventario);
    app.post('/api/admin/inventario/:id_producto/entradas', controlador.autenticarAdmin, corto, controlador.registrarEntradaInventario);
    app.post('/api/admin/inventario/:id_producto/salidas', controlador.autenticarAdmin, corto, controlador.registrarSalidaInventario);
    app.post('/api/admin/inventario/:id_producto/ajustes', controlador.autenticarAdmin, corto, controlador.registrarAjusteInventario);
    app.put('/api/admin/inventario/:id_producto/minimo', controlador.autenticarAdmin, corto, controlador.definirMinimoInventario);
  }
  if (typeof controlador.dashboardReportes === 'function') {
    app.get('/api/admin/reportes/dashboard', controlador.autenticarAdmin, controlador.dashboardReportes);
    app.get('/api/admin/reportes/pedidos-por-estado', controlador.autenticarAdmin, controlador.pedidosPorEstadoReportes);
    app.get('/api/admin/reportes/inventario', controlador.autenticarAdmin, controlador.inventarioReportes);
    app.get('/api/admin/reportes/movimientos', controlador.autenticarAdmin, controlador.movimientosReportes);
    app.get('/api/admin/reportes/pagos', controlador.autenticarAdmin, controlador.pagosReportes);
    app.get('/api/admin/reportes/ventas', controlador.autenticarAdmin, controlador.ventasReportes);
    app.get('/api/admin/reportes/productos-vendidos', controlador.autenticarAdmin, controlador.productosVendidosReportes);
    app.get('/api/admin/reportes/utilidades', controlador.autenticarAdmin, controlador.utilidadesReportes);
    app.get('/api/admin/reportes/iva', controlador.autenticarAdmin, controlador.ivaReportes);
    app.get('/api/admin/reportes/perdidas', controlador.autenticarAdmin, controlador.perdidasReportes);
    app.get('/api/admin/reportes/domicilios', controlador.autenticarAdmin, controlador.domiciliosReportes);
    app.get('/api/admin/reportes/:reporte/exportacion', controlador.autenticarAdmin, controlador.exportarReporte);
  }
  if (typeof controlador.listarClientes === 'function') {
    app.get('/api/admin/clientes', controlador.autenticarAdmin, controlador.listarClientes);
    app.get('/api/admin/clientes/:id', controlador.autenticarAdmin, controlador.detalleCliente);
    app.get('/api/admin/clientes/:id/pedidos', controlador.autenticarAdmin, controlador.pedidosCliente);
    app.put('/api/admin/clientes/:id/nota', controlador.autenticarAdmin, express.json({ limit: '8kb' }), controlador.notaCliente);
    app.patch('/api/admin/clientes/:id', controlador.autenticarAdmin, corto, controlador.actualizarCliente);
  }
  if (typeof controlador.leerConfiguracion === 'function') {
    app.get('/api/negocio', controlador.leerNegocio);
    app.get('/api/admin/configuracion', controlador.autenticarAdmin, controlador.leerConfiguracion);
    app.patch('/api/admin/configuracion', controlador.autenticarAdmin, corto, controlador.actualizarConfiguracion);
  }
  if (typeof controlador.leerDestacados === 'function') {
    app.get('/api/admin/productos-destacados', controlador.autenticarAdmin, controlador.leerDestacados);
    app.put('/api/admin/productos-destacados', controlador.autenticarAdmin, corto, controlador.reemplazarDestacados);
  }
  if (typeof controlador.emitirRestablecimiento === 'function') app.post('/api/admin/cuentas/:id/codigo-restablecimiento', controlador.exigirRestablecedor, corto, controlador.emitirRestablecimiento);
}
