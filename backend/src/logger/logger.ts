import { getCorrelationContext } from './correlation';
import { redactSensitiveString, redactSensitiveValue } from '../payments/redaction';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogContext {
  [key: string]: unknown;
}

/**
 * Redacts sensitive keys (evidence URLs, tokens, secrets, private keys, seed
 * phrases, ciphertext, plaintext terms, signing material) and embedded secret/
 * token/URL patterns from structured log contexts so private pact data and
 * credentials never enter logs.
 */
export function redactSensitiveData(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  return redactSensitiveValue(value, depth, seen);
}

/**
 * Enterprise-grade structured logger for Pactum Trust Layer.
 * Emits JSON in production environments and colorized structured text in development,
 * automatically enriching every log entry with the active correlation context and
 * redacting sensitive fields.
 */
class StructuredLogger {
  private get isProduction(): boolean {
    return process.env.NODE_ENV === 'production';
  }

  private buildMergedContext(context?: LogContext): LogContext {
    const corr = getCorrelationContext();
    const base: LogContext = {};

    if (corr?.correlationId) {
      base.correlationId = corr.correlationId;
    }
    if (corr?.requestId) {
      base.requestId = corr.requestId;
    }
    if (corr?.operationId) {
      base.operationId = corr.operationId;
    }
    if (corr?.jobId) {
      base.jobId = corr.jobId;
    }
    if (corr?.txAttemptId) {
      base.txAttemptId = corr.txAttemptId;
    }

    const sanitizedContext = context
      ? (redactSensitiveData(context) as LogContext)
      : {};

    return {
      ...base,
      ...sanitizedContext,
    };
  }

  private formatMessage(level: LogLevel, message: string, context?: LogContext): string {
    const timestamp = new Date().toISOString();
    const pid = process.pid;
    const mergedContext = this.buildMergedContext(context);
    const safeMessage = redactSensitiveString(message);

    if (this.isProduction) {
      return JSON.stringify({
        timestamp,
        level: level.toUpperCase(),
        pid,
        service: 'pactum-backend',
        message: safeMessage,
        ...mergedContext,
      });
    }

    const levelColors: Record<LogLevel, string> = {
      debug: '\x1b[34mDEBUG\x1b[0m',
      info: '\x1b[32mINFO\x1b[0m',
      warn: '\x1b[33mWARN\x1b[0m',
      error: '\x1b[31mERROR\x1b[0m',
    };

    const colorLevel = levelColors[level] || level.toUpperCase();
    const contextStr =
      Object.keys(mergedContext).length > 0 ? ` ${JSON.stringify(mergedContext)}` : '';
    return `[${timestamp}] [${colorLevel}] [pactum-backend] ${safeMessage}${contextStr}`;
  }

  public debug(message: string, context?: LogContext): void {
    if (process.env.LOG_LEVEL === 'debug' || !this.isProduction) {
      console.debug(this.formatMessage('debug', message, context));
    }
  }

  public info(message: string, context?: LogContext): void {
    console.info(this.formatMessage('info', message, context));
  }

  public warn(message: string, context?: LogContext): void {
    console.warn(this.formatMessage('warn', message, context));
  }

  public error(message: string, error?: unknown, context?: LogContext): void {
    const mergedContext: LogContext = { ...context };
    if (error instanceof Error) {
      mergedContext.errorName = error.name;
      mergedContext.errorMessage = redactSensitiveString(error.message);
      if (!this.isProduction && error.stack) {
        mergedContext.stack = redactSensitiveString(error.stack);
      }
    } else if (error) {
      mergedContext.error = redactSensitiveData(error);
    }
    console.error(this.formatMessage('error', message, mergedContext));
  }
}

export const logger = new StructuredLogger();
export default logger;
