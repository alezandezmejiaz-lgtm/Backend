// Construye la aplicación a partir de servicios inyectados; no abre conexiones.
import cors from 'cors';
import express from 'express';
import { loadCorsOptions } from './config/cors.js';
import { errorHandler, routeNotFound } from './middlewares/errorHandler.js';
import { noStore } from './middlewares/noStore.js';
import { createAdminRoutes } from './routes/adminRoutes.js';
import { createAuthRoutes } from './routes/authRoutes.js';
import { createCatalogoRoutes } from './routes/catalogoRoutes.js';

// La política de permisos es la del servicio; sin servicio ni `authorizeAdmin` se deniega todo.
export function createApp(
  services,
  { authorizeAdmin = services.permisoService?.authorize, corsOptions = loadCorsOptions() } = {}
) {
  const app = express();
  app.disable('x-powered-by');

  // Middleware
  app.use(cors(corsOptions));
  app.use(express.json());

  // Comprobación de funcionamiento de la API
  app.get('/api/health', (req, res) => {
    res.status(200).json({
      status: 'ok',
      message: 'Backend Licorería Junín Currinchero funcionando'
    });
  });

  app.use('/api/auth', noStore, createAuthRoutes(services.authService));
  app.use('/api/catalogo', noStore, createCatalogoRoutes(services));
  app.use('/api/admin', noStore, createAdminRoutes(services, { authorizeAdmin }));

  app.use(routeNotFound);
  app.use(errorHandler);

  return app;
}
