import { Router, type Request, type Response } from 'express';
import { type AuthService, handleAuthError, requireAuth } from '../../auth';
import pool from '../../db/timescale';
import {
  NotificationPreferencesService,
  PostgresNotificationPreferencesRepository,
} from './preferencesService';

export function createNotificationPreferencesRouter(
  authService: AuthService,
  service = new NotificationPreferencesService(new PostgresNotificationPreferencesRepository(pool)),
): Router {
  const router = Router();
  const authenticate = requireAuth(authService);

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/preferences', authenticate, async (req: Request, res: Response) => {
    try {
      res.status(200).json(await service.get(req.auth!.primaryAddress));
    } catch (error) {
      if (handleAuthError(res, error)) return;
      res.status(503).json({
        error: 'SERVICE_UNAVAILABLE',
        message: 'Unable to load notification preferences',
      });
    }
  });

  router.patch('/preferences', authenticate, async (req: Request, res: Response) => {
    try {
      res.status(200).json(await service.update(req.auth!.primaryAddress, req.body));
    } catch (error) {
      if (handleAuthError(res, error)) return;
      const err = error as Error & { statusCode?: number; code?: string; details?: unknown };
      if (err.statusCode === 400) {
        res.status(400).json({ error: err.code, message: err.message, details: err.details });
        return;
      }
      res.status(503).json({
        error: 'SERVICE_UNAVAILABLE',
        message: 'Unable to update notification preferences',
      });
    }
  });

  router.post('/unsubscribe', async (req: Request, res: Response) => {
    try {
      const token = typeof req.body?.token === 'string' ? req.body.token : '';
      if (!(await service.unsubscribe(token))) {
        res.status(404).json({
          error: 'INVALID_OR_EXPIRED_TOKEN',
          message: 'The unsubscribe link is invalid or already used.',
        });
        return;
      }
      res.status(200).json({ emailReminders: false, unsubscribed: true });
    } catch {
      res.status(503).json({
        error: 'SERVICE_UNAVAILABLE',
        message: 'Unable to process unsubscribe request',
      });
    }
  });

  return router;
}
