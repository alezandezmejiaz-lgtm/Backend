export function registrarRutasCobertura({ app, express, controlador }) {
  const corto = express.json({ limit: '1kb' });
  app.post('/api/cobertura/validacion', corto, controlador.validar);
}
