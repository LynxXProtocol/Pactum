import { Request, Response, NextFunction } from 'express';
import { redactPathForLogs } from '../payments/redaction';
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

    const safeUrl = redactPathForLogs(req.originalUrl || req.path);
    const safePath = redactPathForLogs(req.path);

    const logData = {
      correlationId,
      method: req.method,
      path: safeUrl,
      statusCode,
      durationMs,
      clientIp,
      userAgent: req.get('user-agent') || 'unknown',
    };

    if (statusCode >= 500) {
      logger.error(
        `HTTP ${req.method} ${safePath} -> ${statusCode} (${durationMs}ms)`,
        undefined,
        logData,
      );
    } else if (statusCode >= 400) {
      logger.warn(`HTTP ${req.method} ${safePath} -> ${statusCode} (${durationMs}ms)`, logData);
    } else {
      logger.info(`HTTP ${req.method} ${safePath} -> ${statusCode} (${durationMs}ms)`, logData);
    }
  });

  next();
}
