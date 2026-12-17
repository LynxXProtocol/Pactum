import { getCorrelationContext } from './correlation';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogContext {
  [key: string]: unknown;
}

const SENSITIVE_KEY_PATTERN =
  /^(private_?key|secret|secret_?key|seed|seed_?phrase|mnemonic|passphrase|token|authorization|auth_?header|password|api_?key|ciphertext|raw_?terms|terms|wallet_?seed|signing_?key)$/i;

const STELLAR_SECRET_VALUE_PATTERN = /\bS[A-Z2-7]{55}\b/g;

/**
 * Redacts sensitive keys (secrets, private keys, tokens, seed phrases,
 * ciphertext, raw terms) and Stellar secret-key strings from structured log
 * contexts so private pact data and credentials never enter logs.
 */
export function redactSensitiveData(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return value.replace(STELLAR_SECRET_VALUE_PATTERN, '[REDACTED_SECRET_KEY]');
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (seen.has(value)) {
    return '[Circular]';
  }

  if (depth >= 6) {
    return '[MaxDepth]';
  }

  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactSensitiveData(entry, depth + 1, seen);
    }
  }
  return out;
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
    const safeMessage = message.replace(STELLAR_SECRET_VALUE_PATTERN, '[REDACTED_SECRET_KEY]');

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
      mergedContext.errorMessage = error.message.replace(
        STELLAR_SECRET_VALUE_PATTERN,
        '[REDACTED_SECRET_KEY]',
      );
      if (!this.isProduction && error.stack) {
        mergedContext.stack = error.stack.replace(
          STELLAR_SECRET_VALUE_PATTERN,
          '[REDACTED_SECRET_KEY]',
        );
      }
    } else if (error) {
      mergedContext.error = redactSensitiveData(error);
    }
    console.error(this.formatMessage('error', message, mergedContext));
  }
}

export const logger = new StructuredLogger();
export default logger;
