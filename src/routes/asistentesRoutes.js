export function registrarRutasAsistentes({ app, express, controlador }) {
  if (typeof controlador.consultar === 'function') {
    app.post('/api/asistentes/:asistente/consultas', controlador.autenticar, express.json({ limit: '4kb' }), controlador.consultar);
    app.post('/api/asistentes/:asistente/voz/mensajes', controlador.autenticar, controlador.prepararVoz, controlador.recibirAudio, controlador.consultarVoz);
  }
  if (typeof controlador.consumo === 'function') app.get('/api/admin/asistentes/consumo', controlador.autenticarAdmin, controlador.consumo);
}
