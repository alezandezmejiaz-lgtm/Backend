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
  // Alta protegida de producto.
  app.post('/api/admin/productos', controlador.exigirAdministrador, conImagen, controlador.crearProducto);
  // Activa o desactiva un producto; exige sesion de Administrador antes de leer el cuerpo (RF-127).
  app.patch('/api/admin/productos/:id', controlador.exigirAdministrador, corto, controlador.cambiarEstadoProducto);
  // TSK-116: verificacion de edad presencial; solo se registra si el controlador la ofrece, exige el permiso edad.verificar y no lee cuerpo.
  if (typeof controlador.verificarEdadCuenta === 'function') app.post('/api/admin/cuentas/:id/verificacion-edad', controlador.exigirVerificadorEdad, controlador.verificarEdadCuenta);
  // TSK-118 (OP7): emision del codigo de restablecimiento; solo se registra si el controlador la ofrece, autoriza con el permiso reservado ANTES de leer el cuerpo y luego lee un cuerpo pequeno.
  if (typeof controlador.emitirRestablecimiento === 'function') app.post('/api/admin/cuentas/:id/codigo-restablecimiento', controlador.exigirRestablecedor, corto, controlador.emitirRestablecimiento);
}
