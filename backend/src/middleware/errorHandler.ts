import { Request, Response, NextFunction } from 'express';
import { logger } from '../logger/logger';
import { generateCorrelationId, getCorrelationId } from '../logger/correlation';
import { CORRELATION_ID_HEADER } from './correlationId';
import { toAppError } from '../payments/errors';
import { classifyFailure, redactPathForLogs } from '../payments/structuredLogger';

/**
 * Centralized Express error-handling middleware.
 * Maps domain, validation, and unexpected errors to the unified API error
 * envelope (`{ error: { code, message, status, correlationId, details? } }`),
 * ensures `X-Correlation-Id` is always returned, and logs full diagnostics
 * internally without exposing secrets or stack traces to callers.
 */
export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  const correlationId = req.correlationId || getCorrelationId() || generateCorrelationId();
  res.setHeader(CORRELATION_ID_HEADER, correlationId);

  const appError = toAppError(err);
  const classification = classifyFailure(appError);
  const logContext = {
    correlationId,
    code: appError.code,
    status: appError.status,
    failureCategory: classification.failureCategory,
    retryable: classification.retryable,
    method: req.method,
    path: redactPathForLogs(req.originalUrl || req.path),
    details: appError.details,
  };

  if (appError.status >= 500) {
    logger.error('Unhandled application error', err, logContext);
  } else {
    logger.warn(`Request rejected (${appError.code})`, logContext);
  }

  res.status(appError.status).json(appError.toApiEnvelope(correlationId));
}
