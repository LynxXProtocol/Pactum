/**
 * Privacy-safe structured logging for Payment Pacts (issue #365).
 *
 * Records operation IDs, correlation IDs, support references, state changes,
 * and classified failure diagnostics (distinguishing validation errors,
 * network/provider failures, and retryable failures) while redacting evidence
 * URLs, tokens, plaintext agreement terms, and signing material.
 */
import { randomUUID } from 'node:crypto';
import { getCorrelationContext, parseCorrelationId } from '../logger/correlation';
import { logger, type LogLevel } from '../logger/logger';
import {
  redactPathForLogs,
  redactSensitiveString,
  redactSensitiveValue,
} from './redaction';
import type { FailureCategory } from './types';

export {
  isSensitiveKey,
  REDACTED_BINARY,
  REDACTED_EVIDENCE_URL,
  REDACTED_SECRET_KEY,
  REDACTED_SIGNING_MATERIAL,
  REDACTED_TOKEN,
  REDACTED_VALUE,
  redactPathForLogs,
  redactSensitiveString,
  redactSensitiveValue,
} from './redaction';

const OPERATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const VALIDATION_ERROR_CODES = new Set<string>([
  'VALIDATION_ERROR',
  'INVALID_JSON',
  'INVALID_REQUEST',
  'IDEMPOTENCY_KEY_REQUIRED',
  'INVALID_INTENT',
  'INVALID_SUPPORT_ID',
  'INVALID_TRANSACTION_OUTCOME',
  'DELIVERY_EMPTY',
  'DIGEST_MISMATCH',
  'UNSUPPORTED_NETWORK',
  'UNSUPPORTED_ASSET',
  'CANONICAL_DUE_TIME_MISMATCH',
  'EVIDENCE_INVALID',
  'EVIDENCE_TOO_LARGE',
  'EVIDENCE_UNSUPPORTED_TYPE',
]);

const PERMISSION_ERROR_CODES = new Set<string>([
  'UNAUTHORIZED',
  'FORBIDDEN',
  'SELLER_ROLE_REQUIRED',
  'BUYER_ROLE_REQUIRED',
  'OPERATOR_AUTH_REQUIRED',
  'EVIDENCE_FORBIDDEN',
  'EVIDENCE_TOKEN_INVALID',
  'EVIDENCE_TOKEN_EXPIRED',
]);

const CONFLICT_ERROR_CODES = new Set<string>([
  'REVISION_CONFLICT',
  'IDEMPOTENCY_KEY_REUSED',
  'INTENT_CONFLICT',
  'DELIVERY_ALREADY_SUBMITTED',
]);

const STATE_ERROR_CODES = new Set<string>([
  'PACT_NOT_FOUND',
  'POLICY_NOT_FOUND',
  'POLICY_MISMATCH',
  'PACT_NOT_FUNDED',
  'PACT_ALREADY_SETTLED',
  'PACT_FROZEN',
  'INSUFFICIENT_FUNDS',
  'REVISION_LIMIT_EXCEEDED',
  'REVISION_NOT_FOUND',
  'STALE_REVISION',
  'APPROVAL_REQUIRED',
  'DEADLINE_NOT_ELAPSED',
  'NO_SUPPORTED_REMEDY',
  'ESCALATION_NOT_AVAILABLE',
  'INVALID_TRANSITION',
  'SUPPORT_NOT_FOUND',
  'NOT_FOUND',
]);

const NETWORK_ERROR_CODES = new Set<string>([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
  'ABORT_ERR',
  'NETWORK_ERROR',
  'RPC_TIMEOUT',
]);

const PROVIDER_RETRYABLE_CODES = new Set<string>([
  'SERVICE_UNAVAILABLE',
  'RATE_LIMITED',
  'TRANSACTION_FAILED',
  'SUPPORT_LOOKUP_FAILED',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_TIMEOUT',
]);

const PROVIDER_NON_RETRYABLE_CODES = new Set<string>([
  'OPERATOR_AUTH_NOT_CONFIGURED',
  'PROVIDER_REJECTED',
]);

export type PaymentOperationOutcome = 'started' | 'succeeded' | 'failed' | 'replayed';

export interface FailureClassification {
  failureCategory: FailureCategory;
  retryable: boolean;
  errorCode: string;
}

export interface StructuredPaymentLogEntry {
  timestamp: string;
  level: LogLevel;
  service: string;
  event: string;
  message: string;
  operationId: string;
  correlationId?: string;
  requestId?: string;
  supportId?: string;
  pactId?: string;
  action?: string;
  fromState?: string;
  toState?: string;
  outcome?: PaymentOperationOutcome;
  failureCategory?: FailureCategory;
  retryable?: boolean;
  errorCode?: string;
  details?: Record<string, unknown>;
}

export interface LogOperationInput {
  event: string;
  message?: string;
  level?: LogLevel;
  operationId?: string;
  correlationId?: string;
  supportId?: string;
  pactId?: string;
  action?: string;
  outcome?: PaymentOperationOutcome;
  details?: Record<string, unknown>;
}

export interface LogStateChangeInput {
  pactId: string;
  action: string;
  fromState: string;
  toState: string;
  operationId?: string;
  correlationId?: string;
  supportId?: string;
  actor?: string;
  revision?: number;
  outcome?: PaymentOperationOutcome;
  details?: Record<string, unknown>;
}

export interface LogFailureInput {
  action: string;
  error: unknown;
  event?: string;
  message?: string;
  operationId?: string;
  correlationId?: string;
  supportId?: string;
  pactId?: string;
  details?: Record<string, unknown>;
}

export interface PaymentStructuredLoggerOptions {
  service?: string;
  now?: () => string;
  generateOperationId?: () => string;
  sink?: (entry: StructuredPaymentLogEntry) => void;
}

/**
 * Generates an opaque, support-friendly operation identifier (`op_<uuid>`).
 */
export function generateOperationId(): string {
  return `op_${randomUUID()}`;
}

/**
 * Validates an untrusted operation ID. Returns null when malformed so callers
 * fail closed and generate a fresh identifier instead of accepting log-injection
 * payloads.
 */
export function parseOperationId(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!OPERATION_ID_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function extractStringProp(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function extractNumberProp(obj: Record<string, unknown>, key: string): number | undefined {
  const val = obj[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

/**
 * Classifies an error for support diagnostics, explicitly distinguishing
 * validation errors, network/provider failures, and retryable failures.
 */
export function classifyFailure(error: unknown): FailureClassification {
  if (!error || typeof error !== 'object') {
    return {
      failureCategory: 'unknown',
      retryable: false,
      errorCode: 'UNKNOWN_ERROR',
    };
  }

  const record = error as Record<string, unknown>;
  const name = extractStringProp(record, 'name') ?? '';
  const code = extractStringProp(record, 'code');
  const message = extractStringProp(record, 'message') ?? '';
  const status =
    extractNumberProp(record, 'providerStatus') ??
    extractNumberProp(record, 'status') ??
    extractNumberProp(record, 'statusCode');
  const explicitRetryable =
    typeof record.retryable === 'boolean' ? record.retryable : undefined;

  // Zod validation errors
  if (name === 'ZodError') {
    return {
      failureCategory: 'validation',
      retryable: false,
      errorCode: 'VALIDATION_ERROR',
    };
  }

  // Known domain / API error codes
  if (code) {
    if (VALIDATION_ERROR_CODES.has(code)) {
      return { failureCategory: 'validation', retryable: false, errorCode: code };
    }
    if (PERMISSION_ERROR_CODES.has(code)) {
      return { failureCategory: 'permission', retryable: false, errorCode: code };
    }
    if (CONFLICT_ERROR_CODES.has(code)) {
      return { failureCategory: 'conflict', retryable: false, errorCode: code };
    }
    if (STATE_ERROR_CODES.has(code)) {
      return { failureCategory: 'state', retryable: false, errorCode: code };
    }
    if (NETWORK_ERROR_CODES.has(code)) {
      return { failureCategory: 'network', retryable: true, errorCode: code };
    }
    if (PROVIDER_RETRYABLE_CODES.has(code)) {
      return {
        failureCategory: 'provider',
        retryable: explicitRetryable ?? true,
        errorCode: code,
      };
    }
    if (PROVIDER_NON_RETRYABLE_CODES.has(code)) {
      return {
        failureCategory: 'provider',
        retryable: false,
        errorCode: code,
      };
    }
  }

  // Network / transport errors by name or message (e.g. fetch failed, AbortError)
  if (
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    /\b(fetch failed|network|socket hang up|timed out|timeout|econnreset|econnrefused|etimedout|enotfound)\b/i.test(
      message,
    )
  ) {
    return {
      failureCategory: 'network',
      retryable: true,
      errorCode: code ?? (name || 'NETWORK_ERROR'),
    };
  }

  // Inspect nested cause for network/provider errors
  if (record.cause && typeof record.cause === 'object' && record.cause !== error) {
    const causeClassification = classifyFailure(record.cause);
    if (causeClassification.failureCategory !== 'unknown') {
      return {
        failureCategory: causeClassification.failureCategory,
        retryable: explicitRetryable ?? causeClassification.retryable,
        errorCode: code ?? causeClassification.errorCode,
      };
    }
  }

  // HTTP / provider status heuristics
  if (status !== undefined) {
    if (status === 400 || status === 422) {
      return {
        failureCategory: 'validation',
        retryable: false,
        errorCode: code ?? 'VALIDATION_ERROR',
      };
    }
    if (status === 401 || status === 403) {
      return {
        failureCategory: 'permission',
        retryable: false,
        errorCode: code ?? (status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN'),
      };
    }
    if (status === 409) {
      return {
        failureCategory: 'conflict',
        retryable: false,
        errorCode: code ?? 'CONFLICT',
      };
    }
    if (status === 429 || status === 502 || status === 503 || status === 504) {
      return {
        failureCategory: 'provider',
        retryable: explicitRetryable ?? true,
        errorCode: code ?? (status === 429 ? 'RATE_LIMITED' : 'SERVICE_UNAVAILABLE'),
      };
    }
    if (status >= 500) {
      return {
        failureCategory: 'unknown',
        retryable: explicitRetryable ?? false,
        errorCode: code ?? 'INTERNAL_ERROR',
      };
    }
  }

  return {
    failureCategory: 'unknown',
    retryable: explicitRetryable ?? false,
    errorCode: code ?? 'INTERNAL_ERROR',
  };
}

function defaultEmitToLogger(entry: StructuredPaymentLogEntry): void {
  const { level, message, ...rest } = entry;
  switch (level) {
    case 'debug':
      logger.debug(message, rest);
      break;
    case 'info':
      logger.info(message, rest);
      break;
    case 'warn':
      logger.warn(message, rest);
      break;
    case 'error':
      logger.error(message, undefined, rest);
      break;
  }
}

/**
 * Privacy-safe structured logger for Payment Pacts workflows.
 *
 * Every emitted entry is stamped with a validated `operationId`, enriched with
 * the active `correlationId` / `requestId` from AsyncLocalStorage, and scrubbed
 * of evidence URLs, tokens, plaintext agreement terms, and signing material.
 */
export class PaymentStructuredLogger {
  private readonly service: string;
  private readonly now: () => string;
  private readonly generateOpId: () => string;
  private readonly sink: (entry: StructuredPaymentLogEntry) => void;

  constructor(options: PaymentStructuredLoggerOptions = {}) {
    this.service = options.service ?? 'pactum-payments';
    this.now = options.now ?? (() => new Date().toISOString());
    this.generateOpId = options.generateOperationId ?? generateOperationId;
    this.sink = options.sink ?? defaultEmitToLogger;
  }

  private resolveOperationId(raw?: string): string {
    const corr = getCorrelationContext();
    return (
      parseOperationId(raw) ??
      parseOperationId(corr?.operationId) ??
      this.generateOpId()
    );
  }

  private resolveCorrelationId(raw?: string): string | undefined {
    const corr = getCorrelationContext();
    return parseCorrelationId(raw) ?? corr?.correlationId;
  }

  private sanitizeDetails(
    details?: Record<string, unknown>,
  ): Record<string, unknown> | undefined {
    if (!details || Object.keys(details).length === 0) {
      return undefined;
    }
    const sanitized = redactSensitiveValue(details);
    if (sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized)) {
      return sanitized as Record<string, unknown>;
    }
    return undefined;
  }

  private emit(entry: StructuredPaymentLogEntry): StructuredPaymentLogEntry {
    this.sink(entry);
    return entry;
  }

  /**
   * Records a structured payment operation event suitable for support lookup.
   */
  public logOperation(input: LogOperationInput): StructuredPaymentLogEntry {
    const corr = getCorrelationContext();
    const operationId = this.resolveOperationId(input.operationId);
    const correlationId = this.resolveCorrelationId(input.correlationId);
    const event = redactSensitiveString(input.event);
    const message = redactSensitiveString(input.message ?? `Payment operation: ${event}`);

    const entry: StructuredPaymentLogEntry = {
      timestamp: this.now(),
      level: input.level ?? 'info',
      service: this.service,
      event,
      message,
      operationId,
    };

    if (correlationId) entry.correlationId = correlationId;
    if (corr?.requestId) entry.requestId = corr.requestId;
    if (input.supportId) entry.supportId = redactSensitiveString(input.supportId);
    if (input.pactId) entry.pactId = redactSensitiveString(input.pactId);
    if (input.action) entry.action = redactSensitiveString(input.action);
    if (input.outcome) entry.outcome = input.outcome;

    const details = this.sanitizeDetails(input.details);
    if (details) entry.details = details;

    return this.emit(entry);
  }

  /**
   * Records a pact or payment state transition with its operation ID and
   * safe metadata so support engineers can trace lifecycle progression without
   * accessing private terms or evidence.
   */
  public logStateChange(input: LogStateChangeInput): StructuredPaymentLogEntry {
    const details: Record<string, unknown> = { ...(input.details ?? {}) };
    if (input.actor !== undefined) {
      details.actor = input.actor;
    }
    if (input.revision !== undefined) {
      details.revision = input.revision;
    }

    const corr = getCorrelationContext();
    const operationId = this.resolveOperationId(input.operationId);
    const correlationId = this.resolveCorrelationId(input.correlationId);
    const safeAction = redactSensitiveString(input.action);
    const safeFrom = redactSensitiveString(input.fromState);
    const safeTo = redactSensitiveString(input.toState);

    const entry: StructuredPaymentLogEntry = {
      timestamp: this.now(),
      level: 'info',
      service: this.service,
      event: 'payment.state_changed',
      message: `Payment state changed (${safeAction}): ${safeFrom} -> ${safeTo}`,
      operationId,
      pactId: redactSensitiveString(input.pactId),
      action: safeAction,
      fromState: safeFrom,
      toState: safeTo,
      outcome: input.outcome ?? 'succeeded',
    };

    if (correlationId) entry.correlationId = correlationId;
    if (corr?.requestId) entry.requestId = corr.requestId;
    if (input.supportId) entry.supportId = redactSensitiveString(input.supportId);

    const sanitizedDetails = this.sanitizeDetails(details);
    if (sanitizedDetails) entry.details = sanitizedDetails;

    return this.emit(entry);
  }

  /**
   * Records a classified failure for support triage, explicitly distinguishing
   * validation errors, network/provider failures, and retryable failures while
   * redacting sensitive data from error messages and details.
   */
  public logFailure(input: LogFailureInput): StructuredPaymentLogEntry {
    const corr = getCorrelationContext();
    const operationId = this.resolveOperationId(input.operationId);
    const correlationId = this.resolveCorrelationId(input.correlationId);
    const classification = classifyFailure(input.error);
    const safeAction = redactSensitiveString(input.action);
    const event = redactSensitiveString(input.event ?? 'payment.operation_failed');
    const level: LogLevel =
      classification.failureCategory === 'validation' ||
      classification.failureCategory === 'permission' ||
      classification.failureCategory === 'conflict' ||
      classification.failureCategory === 'state'
        ? 'warn'
        : 'error';

    const rawDetails: Record<string, unknown> = { ...(input.details ?? {}) };
    if (input.error instanceof Error) {
      rawDetails.errorName = input.error.name;
      rawDetails.errorMessage = redactSensitiveString(input.error.message);
    } else if (input.error !== undefined) {
      rawDetails.error = input.error;
    }

    const entry: StructuredPaymentLogEntry = {
      timestamp: this.now(),
      level,
      service: this.service,
      event,
      message: redactSensitiveString(
        input.message ??
          `Payment operation failed (${safeAction}): ${classification.errorCode} [${classification.failureCategory}]`,
      ),
      operationId,
      action: safeAction,
      outcome: 'failed',
      failureCategory: classification.failureCategory,
      retryable: classification.retryable,
      errorCode: classification.errorCode,
    };

    if (correlationId) entry.correlationId = correlationId;
    if (corr?.requestId) entry.requestId = corr.requestId;
    if (input.supportId) entry.supportId = redactSensitiveString(input.supportId);
    if (input.pactId) entry.pactId = redactSensitiveString(input.pactId);

    const sanitizedDetails = this.sanitizeDetails(rawDetails);
    if (sanitizedDetails) entry.details = sanitizedDetails;

    return this.emit(entry);
  }

  /**
   * Convenience wrapper to sanitize request paths (including query tokens and
   * receipt/evidence routes) before logging.
   */
  public redactPath(rawPath: string): string {
    return redactPathForLogs(rawPath);
  }
}

export const paymentLogger = new PaymentStructuredLogger();
