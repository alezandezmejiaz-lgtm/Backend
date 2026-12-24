export function registrarRutasAsistentes({ app, express, controlador }) {
  app.post('/api/asistentes/:asistente/consultas', controlador.autenticar, express.json({ limit: '4kb' }), controlador.consultar);
}
