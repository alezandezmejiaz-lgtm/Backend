// TSK-086 (4.2.2, incremento 1). Declara la ruta de E17: POST /api/cotizaciones (contrato 4.1.3 Rev. 4 §1.15).
export function registrarRutasCotizacion({ app, express, controlador }) {
  // Cuerpo de hasta 8 kb: el token de una cotización anterior con 50 líneas puede acercarse a 3-4 kb (límite propuesto en 4.1.3 §1.1).
  const cuerpo = express.json({ limit: '8kb' });
  // Cotización: se autoriza al Usuario antes de leer el cuerpo y solo después se interpreta el JSON.
  app.post('/api/cotizaciones', controlador.exigirUsuario, cuerpo, controlador.cotizar);
}
