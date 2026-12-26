export function registrarRutasSoporte({ app, express, controlador }) {
  const cuerpo = express.json({ limit: '16kb' });
  app.post('/api/soporte/solicitudes', controlador.exigirUsuario, cuerpo, controlador.crearSolicitud);
  app.get('/api/soporte/solicitudes', controlador.exigirUsuario, controlador.listarPropias);
  app.get('/api/soporte/solicitudes/:id', controlador.exigirUsuario, controlador.detallePropia);
  app.post('/api/soporte/solicitudes/:id/respuestas', controlador.exigirUsuario, cuerpo, controlador.responderPropia);
  app.get('/api/admin/soporte/solicitudes', controlador.exigirAdministrador, controlador.listarAdmin);
  app.get('/api/admin/soporte/solicitudes/:id', controlador.exigirAdministrador, controlador.detalleAdmin);
  app.post('/api/admin/soporte/solicitudes/:id/respuestas', controlador.exigirAdministrador, cuerpo, controlador.responderAdmin);
  app.post('/api/admin/soporte/solicitudes/:id/estado', controlador.exigirAdministrador, cuerpo, controlador.cambiarEstado);
  app.post('/api/admin/soporte/solicitudes/:id/asignacion', controlador.exigirAdministrador, cuerpo, controlador.asignar);
  app.get('/api/admin/soporte/asignables', controlador.exigirAdministrador, controlador.listarAsignables);
}
