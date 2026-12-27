export function registrarRutasNotificaciones({ app, controlador }) {
  if (typeof controlador.tokenBeamsUsuario === 'function') {
    app.get('/api/notificaciones/beams-token', controlador.exigirUsuario, controlador.tokenBeamsUsuario);
    app.get('/api/admin/notificaciones/beams-token', controlador.exigirAdministrador, controlador.tokenBeamsAdministrador);
  }
  app.get('/api/notificaciones', controlador.exigirUsuario, controlador.listar);
  app.post('/api/notificaciones/lectura', controlador.exigirUsuario, controlador.marcarTodas);
  app.post('/api/notificaciones/:id/lectura', controlador.exigirUsuario, controlador.marcarLeida);
  app.delete('/api/notificaciones/:id', controlador.exigirUsuario, controlador.eliminar);
  app.get('/api/admin/notificaciones', controlador.exigirAdministrador, controlador.listar);
  app.post('/api/admin/notificaciones/lectura', controlador.exigirAdministrador, controlador.marcarTodas);
  app.post('/api/admin/notificaciones/:id/lectura', controlador.exigirAdministrador, controlador.marcarLeida);
}
