// TSK-088 (4.2.2, incremento 3). Declara la ruta de E8: POST /api/admin/pedidos/:id/confirmacion (contrato 4.1.3 Rev. 4 §1.8).
// CORS: E8 NO lo declara, igual que el resto de rutas /api/admin/*. AdminWeb llama con ruta relativa (fetch(`/api/admin/${ruta}`) en panel.component.ts)
// y su servidor de desarrollo la reenvía con proxy.conf.json ("/api/admin" → http://127.0.0.1:3001), de modo que el navegador ve un solo origen y no hay preflight.
export function registrarRutasPedidoAdmin({ app, express, controlador }) {
  // Cuerpo de hasta 4 kb: el contrato fija que E8 no lleva cuerpo, así que cualquier contenido grande se rechaza antes de interpretarse.
  const cuerpo = express.json({ limit: '4kb' });
  // Confirmación: se autoriza al Administrador con su permiso antes de leer el cuerpo y solo después se interpreta el JSON.
  app.post('/api/admin/pedidos/:id/confirmacion', controlador.exigirConfirmador, cuerpo, controlador.confirmar);
  if (typeof controlador.iniciarPreparacion === 'function') {
    app.post('/api/admin/pedidos/:id/preparacion', controlador.autenticarGestor, cuerpo, controlador.iniciarPreparacion);
    app.post('/api/admin/pedidos/:id/listo', controlador.autenticarGestor, cuerpo, controlador.marcarListo);
    app.post('/api/admin/pedidos/:id/entrega', controlador.autenticarGestor, cuerpo, controlador.entregar);
    app.post('/api/admin/pedidos/:id/incidencia', controlador.autenticarGestor, cuerpo, controlador.registrarIncidencia);
  }
  if (typeof controlador.cancelar === 'function') app.post('/api/admin/pedidos/:id/cancelacion', controlador.autenticarCancelador, cuerpo, controlador.cancelar);
}
