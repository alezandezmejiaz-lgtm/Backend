export function registrarRutasAsistentes({ app, express, controlador }) {
  if (typeof controlador.consultar === 'function') {
    app.post('/api/asistentes/:asistente/consultas', controlador.autenticar, express.json({ limit: '4kb' }), controlador.consultar);
    app.post('/api/asistentes/:asistente/voz/mensajes', controlador.autenticar, controlador.prepararVoz, controlador.recibirAudio, controlador.consultarVoz);
    app.post('/api/asistentes/:asistente/voz/sesiones', controlador.autenticar, controlador.prepararVoz, express.json({ limit: '1kb' }), controlador.abrirSesionVoz);
    app.delete('/api/asistentes/:asistente/voz/sesiones/:id', controlador.autenticar, controlador.prepararVoz, controlador.cerrarSesionVoz);
  }
  if (typeof controlador.consumo === 'function') app.get('/api/admin/asistentes/consumo', controlador.autenticarAdmin, controlador.consumo);
}
