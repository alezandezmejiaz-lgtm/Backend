// TSK-087 (4.2.2, incremento 2). Declara la ruta de E1: POST /api/pedidos (contrato 4.1.3 Rev. 4 §1.3).
export function registrarRutasPedido({ app, express, controlador }) {
  // Cuerpo de hasta 8 kb: la cotización firmada de 50 líneas cabe con margen (límite propuesto en 4.1.3).
  const cuerpo = express.json({ limit: '8kb' });
  // Registro: se autoriza al Usuario antes de leer el cuerpo y solo después se interpreta el JSON.
  const leerCuerpo = typeof controlador.leerMultipart === 'function' ? (req, res, next) => (req.is('multipart/form-data') ? controlador.leerMultipart(req, res, next) : cuerpo(req, res, next)) : cuerpo;
  app.post('/api/pedidos', controlador.exigirUsuario, leerCuerpo, controlador.registrar);
  if (typeof controlador.comprobante === 'function') app.get('/api/pedidos/:id/comprobante', controlador.exigirUsuario, controlador.comprobante);
  if (typeof controlador.cancelarPropio === 'function') app.post('/api/pedidos/:id/cancelacion', controlador.exigirUsuario, express.json({ limit: '1kb' }), controlador.cancelarPropio);
}
