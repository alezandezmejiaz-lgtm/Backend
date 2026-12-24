export function registrarRutasNotificaciones({ app, controlador }) {
  app.get('/api/notificaciones', controlador.exigirUsuario, controlador.listar);
  app.post('/api/notificaciones/lectura', controlador.exigirUsuario, controlador.marcarTodas);
  app.post('/api/notificaciones/:id/lectura', controlador.exigirUsuario, controlador.marcarLeida);
  app.get('/api/admin/notificaciones', controlador.exigirAdministrador, controlador.listar);
  app.post('/api/admin/notificaciones/lectura', controlador.exigirAdministrador, controlador.marcarTodas);
  app.post('/api/admin/notificaciones/:id/lectura', controlador.exigirAdministrador, controlador.marcarLeida);
}
