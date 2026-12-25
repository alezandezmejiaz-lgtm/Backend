export function registrarRutasIvaCostos({ app, express, controlador }) {
  const cuerpo = express.json({ limit: '2kb' });
  app.get('/api/admin/iva/tarifas', controlador.autenticarAdmin, controlador.listarTarifas);
  app.post('/api/admin/iva/tarifas', controlador.autenticarAdmin, cuerpo, controlador.crearTarifa);
  app.patch('/api/admin/productos/:id/costo', controlador.autenticarAdmin, cuerpo, controlador.actualizarCosto);
}
