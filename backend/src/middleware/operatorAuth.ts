import { timingSafeEqual } from 'node:crypto';
import { NextFunction, Request, Response, RequestHandler } from 'express';

export interface OperatorAuthOptions {
  /**
   * Operator credential. Defaults to `SUPPORT_OPERATOR_TOKEN` at middleware
   * creation time. An empty or missing value fails closed with 503.
   */
  token?: string;
  /** Optional custom header fallback. `Authorization: Bearer` is always accepted. */
  headerName?: string;
}

/**
 * Authorization gate for sensitive support diagnostics (#374).
 *
 * The token is compared in constant time and is never logged. If operator auth
 * is not configured, the endpoint fails closed instead of allowing access.
 */
export function createOperatorAuth(options: OperatorAuthOptions = {}): RequestHandler {
  const expected = options.token ?? process.env.SUPPORT_OPERATOR_TOKEN ?? '';
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const fallbackHeader = options.headerName ?? 'X-Support-Operator-Token';

  return (req: Request, res: Response, next: NextFunction): void => {
    if (expectedBuffer.length === 0) {
      res.status(503).json({
        error: 'Service Unavailable',
        code: 'OPERATOR_AUTH_NOT_CONFIGURED',
        message: 'Operator access is not configured.',
        retryable: false,
      });
      return;
    }

    const authorization = req.get('authorization')?.trim() ?? '';
    const bearer = /^Bearer\s+(.+)$/iu.exec(authorization)?.[1]?.trim();
    const supplied = bearer || req.get(fallbackHeader)?.trim() || '';

    if (!supplied) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({
        error: 'Unauthorized',
        code: 'OPERATOR_AUTH_REQUIRED',
        message: 'Authorized operator credentials are required.',
        retryable: false,
      });
      return;
    }

    const suppliedBuffer = Buffer.from(supplied, 'utf8');
    const valid =
      suppliedBuffer.length === expectedBuffer.length &&
      timingSafeEqual(suppliedBuffer, expectedBuffer);

    if (!valid) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({
        error: 'Unauthorized',
        code: 'OPERATOR_AUTH_REQUIRED',
        message: 'Authorized operator credentials are required.',
        retryable: false,
      });
      return;
    }

    next();
  };
}
