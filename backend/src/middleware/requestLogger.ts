import { Request, Response, NextFunction } from 'express';
import { redactReceiptPath } from './receiptPath';
import { logger } from '../logger/logger';
import { getCorrelationId } from '../logger/correlation';

/**
 * Express middleware to automatically log all incoming HTTP requests,
 * capturing method, path, response times, correlation ID, and HTTP status codes.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const startTime = performance.now();

  res.on('finish', () => {
    const durationMs = Number((performance.now() - startTime).toFixed(2));
    const statusCode = res.statusCode;
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const correlationId = req.correlationId || getCorrelationId();

    const logData = {
      correlationId,
      method: req.method,
      path: redactReceiptPath(req.originalUrl || req.path),
      statusCode,
      durationMs,
      clientIp,
      userAgent: req.get('user-agent') || 'unknown',
    };

    if (statusCode >= 500) {
      logger.error(
        `HTTP ${req.method} ${redactReceiptPath(req.path)} -> ${statusCode} (${durationMs}ms)`,
        undefined,
        logData,
      );
    } else if (statusCode >= 400) {
      logger.warn(
        `HTTP ${req.method} ${redactReceiptPath(req.path)} -> ${statusCode} (${durationMs}ms)`,
        logData,
      );
    } else {
      logger.info(
        `HTTP ${req.method} ${redactReceiptPath(req.path)} -> ${statusCode} (${durationMs}ms)`,
        logData,
      );
    }
  });

  next();
}
