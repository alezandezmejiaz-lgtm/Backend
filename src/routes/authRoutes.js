import { Router } from 'express';
import { createAuthController } from '../controllers/authController.js';
import { authenticate } from '../middlewares/authenticate.js';
import { rateLimit } from '../middlewares/rateLimit.js';

const FIFTEEN_MINUTES = 15 * 60 * 1000;

export function createAuthRoutes(authService) {
  const router = Router();
  const controller = createAuthController(authService);

  const registrationByIp = rateLimit({ max: 10, windowMs: FIFTEEN_MINUTES });
  const loginByIp = rateLimit({ max: 30, windowMs: FIFTEEN_MINUTES });
  const loginByAccount = rateLimit({
    max: 5,
    windowMs: FIFTEEN_MINUTES,
    key: (req) => {
      const correo = typeof req.body?.correo === 'string' ? req.body.correo : '';
      return `${req.ip}|${correo.trim().toLowerCase().slice(0, 150)}`;
    }
  });

  router.post('/registro', registrationByIp, controller.register);
  router.post('/login', loginByIp, loginByAccount, controller.login);
  router.get('/yo', authenticate(authService), controller.me);
  router.post('/logout', authenticate(authService), controller.logout);

  return router;
}
