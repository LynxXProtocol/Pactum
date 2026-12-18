import { Request, Response, NextFunction } from 'express';
import {
  generateCorrelationId,
  parseCorrelationId,
  runWithCorrelation,
} from '../logger/correlation';

export const CORRELATION_ID_HEADER = 'X-Correlation-Id';
export const REQUEST_ID_HEADER = 'X-Request-Id';

declare global {
  namespace Express {
    interface Request {
      correlationId?: string;
    }
  }
}

/**
 * Extracts a valid correlation ID from `X-Correlation-Id` (or `X-Request-Id`
 * fallback), or generates a fresh UUIDv4 when absent or malformed.
 * Sets `X-Correlation-Id` on the response and binds the correlation context
 * into AsyncLocalStorage for the remainder of the request lifecycle.
 */
export function correlationIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const incomingCorrelation = req.header(CORRELATION_ID_HEADER);
  const incomingRequestId = req.header(REQUEST_ID_HEADER);

  const correlationId =
    parseCorrelationId(incomingCorrelation) ??
    parseCorrelationId(incomingRequestId) ??
    generateCorrelationId();

  const requestId = parseCorrelationId(incomingRequestId) ?? correlationId;

  req.correlationId = correlationId;
  res.setHeader(CORRELATION_ID_HEADER, correlationId);

  runWithCorrelation({ correlationId, requestId }, () => {
    next();
  });
}
