import { Request, Response, Router } from 'express';

import { createOperatorAuth, type OperatorAuthOptions } from '../middleware/operatorAuth';
import { isSupportError, SupportError } from './errors';
import { SupportLookupService } from './supportLookup';

export interface SupportRouterOptions extends OperatorAuthOptions {
  /** Injectable operator auth for tests. Defaults to the env-backed middleware. */
  operatorAuth?: ReturnType<typeof createOperatorAuth>;
}

function sendSupportError(res: Response, error: unknown): void {
  if (isSupportError(error)) {
    res.status(error.status).json(error.toJSON());
    return;
  }
  const safe = new SupportError(
    'SUPPORT_LOOKUP_FAILED',
    'Support lookup is temporarily unavailable.',
    { retryable: true },
  );
  res.status(safe.status).json(safe.toJSON());
}

/**
 * Creates the `/api/v1/support` router.
 *
 * - `GET /:supportId` is public and returns safe status fields only.
 * - `GET /:supportId/diagnostics` is operator-only.
 */
export function createSupportRouter(
  service: SupportLookupService,
  options: SupportRouterOptions = {},
): Router {
  const router = Router();
  const operatorAuth = options.operatorAuth ?? createOperatorAuth(options);

  router.get('/:supportId', (req: Request, res: Response): void => {
    try {
      res.status(200).json(service.lookup(String(req.params.supportId ?? '')));
    } catch (error) {
      sendSupportError(res, error);
    }
  });

  router.get('/:supportId/diagnostics', operatorAuth, (req: Request, res: Response): void => {
    try {
      res.status(200).json(service.getDiagnostics(String(req.params.supportId ?? '')));
    } catch (error) {
      sendSupportError(res, error);
    }
  });

  return router;
}
