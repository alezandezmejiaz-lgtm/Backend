export function registrarRutasGastos({ app, express, controlador }) {
  const cuerpo = express.json({ limit: '2kb' });
  app.get('/api/admin/gastos', controlador.autenticarAdmin, controlador.listarGastos);
  app.post('/api/admin/gastos', controlador.autenticarAdmin, cuerpo, controlador.registrarGasto);
}
