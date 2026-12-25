export function registrarRutasVentas({ app, express, controlador }) {
  const cuerpo = express.json({ limit: '4kb' });
  app.get('/api/admin/ventas', controlador.autenticarAdmin, controlador.listarVentas);
  app.get('/api/admin/ventas/:id', controlador.autenticarAdmin, controlador.obtenerVenta);
  app.post('/api/admin/ventas/:id/anulacion', controlador.autenticarAdmin, cuerpo, controlador.anularVenta);
  app.post('/api/admin/ventas', controlador.autenticarAdmin, cuerpo, controlador.registrarVenta);
}
