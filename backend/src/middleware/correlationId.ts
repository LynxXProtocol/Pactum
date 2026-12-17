import { randomUUID } from 'node:crypto';
import { NextFunction, Request, Response } from 'express';

/**
 * Correlation ID propagation for Payment Pacts and existing API routes (#374).
 *
 * Interface assumption (PACT-021): correlation IDs travel in `X-Correlation-ID`
 * and are echoed on every response. An invalid or missing incoming value is
 * replaced with a fresh UUID instead of failing the request, so existing callers
 * keep working unchanged.
 */
export const CORRELATION_ID_HEADER = 'X-Correlation-ID';

const CORRELATION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/u;

type CorrelatedRequest = Request & { correlationId?: string };

export function getCorrelationId(req: Request): string {
  const value = (req as CorrelatedRequest).correlationId;
  return typeof value === 'string' ? value : '';
}

export function correlationIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const incoming = req.header(CORRELATION_ID_HEADER)?.trim();
  const correlationId =
    incoming && CORRELATION_ID.test(incoming) ? incoming : randomUUID();

  (req as CorrelatedRequest).correlationId = correlationId;
  res.setHeader(CORRELATION_ID_HEADER, correlationId);
  next();
}
