import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export interface CorrelationContext {
  correlationId: string;
  requestId?: string;
  operationId?: string;
  jobId?: string;
  txAttemptId?: string;
}

const CORRELATION_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

export const correlationStorage = new AsyncLocalStorage<CorrelationContext>();

/**
 * Generates a new UUIDv4 correlation ID.
 */
export function generateCorrelationId(): string {
  return randomUUID();
}

/**
 * Validates and normalizes an untrusted correlation ID (e.g. from HTTP headers
 * or job payloads). Returns null if malformed so callers fail closed and
 * generate a fresh ID instead of accepting log-injection or oversized values.
 */
export function parseCorrelationId(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!CORRELATION_ID_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Returns the active correlation context for the current async execution chain.
 */
export function getCorrelationContext(): CorrelationContext | undefined {
  return correlationStorage.getStore();
}

/**
 * Returns the active correlationId, if any.
 */
export function getCorrelationId(): string | undefined {
  return correlationStorage.getStore()?.correlationId;
}

/**
 * Runs `fn` inside a correlation context. Accepts either a full context object
 * or a correlationId string.
 */
export function runWithCorrelation<T>(
  contextOrId: CorrelationContext | string,
  fn: () => T,
): T {
  const context: CorrelationContext =
    typeof contextOrId === 'string'
      ? { correlationId: parseCorrelationId(contextOrId) ?? generateCorrelationId() }
      : {
          ...contextOrId,
          correlationId:
            parseCorrelationId(contextOrId.correlationId) ?? generateCorrelationId(),
        };

  return correlationStorage.run(context, fn);
}

/**
 * Merges `patch` into the active correlation context (or creates a new one if
 * none is active) for the duration of `fn`.
 */
export function withCorrelationContext<T>(
  patch: Partial<CorrelationContext>,
  fn: () => T,
): T {
  const current = correlationStorage.getStore();
  const next: CorrelationContext = {
    correlationId:
      parseCorrelationId(patch.correlationId) ??
      current?.correlationId ??
      generateCorrelationId(),
    requestId: patch.requestId ?? current?.requestId,
    operationId: patch.operationId ?? current?.operationId,
    jobId: patch.jobId ?? current?.jobId,
    txAttemptId: patch.txAttemptId ?? current?.txAttemptId,
  };
  return correlationStorage.run(next, fn);
}
