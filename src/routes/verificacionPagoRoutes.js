export function registrarRutasVerificacionPago({ app, express, controlador }) {
  const cuerpo = express.json({ limit: '2kb' });
  app.get('/api/admin/pagos/verificacion', controlador.autenticarAdmin, controlador.listar);
  app.get('/api/admin/pagos/:id/comprobante', controlador.autenticarAdmin, controlador.comprobante);
  app.get('/api/admin/pagos/:id', controlador.autenticarAdmin, controlador.detalle);
  app.post('/api/admin/pagos/:id/aprobacion', controlador.autenticarAdmin, cuerpo, controlador.aprobar);
  app.post('/api/admin/pagos/:id/rechazo', controlador.autenticarAdmin, cuerpo, controlador.rechazar);
}
