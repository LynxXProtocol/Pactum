/**
 * Correlation-aware support lookup for Payment Pacts (issue #374).
 *
 * A support reference is an opaque, random `sup_<32 hex>` identifier that links
 * one unsigned payment intent to its canonical transaction status. It is not
 * derived from a pact ID, actor, amount or action, so public lookup IDs cannot
 * be used to enumerate private pacts.
 *
 * Public lookup returns an allowlisted status view only. Private intent fields
 * and transaction diagnostics are available only through the operator path
 * guarded by `createOperatorAuth`.
 */
import { randomBytes, randomUUID } from 'node:crypto';

import { SupportError } from './errors';
import type {
  CreateSupportReferenceInput,
  CreateSupportReferenceResult,
  FailureCategory,
  PublicSupportReference,
  PublicSupportStatus,
  RecordTransactionOutcomeInput,
  SupportDiagnostics,
  SupportLookupOptions,
  SupportRecord,
  TransactionStatus,
} from './types';

const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const CORRELATION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/u;
const SUPPORT_ID = /^sup_[a-f0-9]{32}$/u;
const FINGERPRINT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const TRANSACTION_REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const ERROR_CODE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
const PRINTABLE_MESSAGE = /^[\x20-\x7e]{1,512}$/u;

const TRANSACTION_STATUSES: readonly TransactionStatus[] = [
  'pending',
  'submitted',
  'confirmed',
  'failed',
];

const FAILURE_CATEGORIES: readonly FailureCategory[] = [
  'validation',
  'network',
  'provider',
  'conflict',
  'permission',
  'state',
  'unknown',
];

const NON_RETRYABLE_CATEGORIES = new Set<FailureCategory>([
  'validation',
  'conflict',
  'permission',
  'state',
]);

const CREATE_KEYS = [
  'actor',
  'pactId',
  'action',
  'intentKey',
  'fingerprint',
  'correlationId',
] as const;

const OUTCOME_KEYS = [
  'status',
  'transactionRef',
  'failureCategory',
  'retryable',
  'diagnostic',
] as const;

function defaultSupportId(): string {
  return `sup_${randomBytes(16).toString('hex')}`;
}

function invalid(
  code: 'INVALID_INTENT' | 'INVALID_TRANSACTION_OUTCOME',
  field: string,
  message: string,
): never {
  throw new SupportError(code, message, { details: { field } });
}

function assertPlainObject(
  input: unknown,
  code: 'INVALID_INTENT' | 'INVALID_TRANSACTION_OUTCOME',
  message: string,
): asserts input is Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SupportError(code, message, { details: { field: 'body' } });
  }
}

function assertAllowedKeys(
  input: Record<string, unknown>,
  allowed: readonly string[],
  code: 'INVALID_INTENT' | 'INVALID_TRANSACTION_OUTCOME',
  message: string,
): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      // Do not echo the key or its value: callers can accidentally send private data.
      throw new SupportError(code, message, {
        details: { field: 'body', reason: 'unexpected_field' },
      });
    }
  }
}

function requireSafeRef(
  value: unknown,
  field: string,
  code: 'INVALID_INTENT' | 'INVALID_TRANSACTION_OUTCOME',
  message: string,
): string {
  if (typeof value !== 'string') {
    invalid(code, field, message);
  }
  const trimmed = value.trim();
  if (!SAFE_REF.test(trimmed)) {
    invalid(code, field, message);
  }
  return trimmed;
}

function requireString(
  value: unknown,
  field: string,
  pattern: RegExp,
  code: 'INVALID_INTENT' | 'INVALID_TRANSACTION_OUTCOME',
  message: string,
): string {
  if (typeof value !== 'string') {
    invalid(code, field, message);
  }
  const trimmed = value.trim();
  if (!pattern.test(trimmed)) {
    invalid(code, field, message);
  }
  return trimmed;
}

function requireSupportId(value: unknown): string {
  if (typeof value !== 'string' || !SUPPORT_ID.test(value.trim())) {
    throw new SupportError('INVALID_SUPPORT_ID', 'The support reference is not valid.', {
      details: { field: 'supportId' },
    });
  }
  return value.trim();
}

function normalizeFailureCategory(value: unknown): FailureCategory {
  if (typeof value !== 'string' || !FAILURE_CATEGORIES.includes(value as FailureCategory)) {
    invalid(
      'INVALID_TRANSACTION_OUTCOME',
      'failureCategory',
      'Transaction failure category is not supported.',
    );
  }
  return value as FailureCategory;
}

function normalizeDiagnostic(
  value: unknown,
  status: TransactionStatus,
): SupportRecord['transaction']['diagnostic'] {
  const empty = { providerStatus: null, errorCode: null, errorMessage: null };
  if (value === undefined) {
    return empty;
  }
  if (status !== 'failed' || !value || typeof value !== 'object' || Array.isArray(value)) {
    invalid(
      'INVALID_TRANSACTION_OUTCOME',
      'diagnostic',
      'Diagnostics are only accepted for a failed transaction.',
    );
  }
  const diagnostic = value as Record<string, unknown>;
  for (const key of Object.keys(diagnostic)) {
    if (!['providerStatus', 'errorCode', 'errorMessage'].includes(key)) {
      throw new SupportError(
        'INVALID_TRANSACTION_OUTCOME',
        'Diagnostic fields are not supported.',
        {
          details: { field: 'diagnostic', reason: 'unexpected_field' },
        },
      );
    }
  }

  let providerStatus: number | null = null;
  if (diagnostic.providerStatus !== undefined) {
    if (
      typeof diagnostic.providerStatus !== 'number' ||
      !Number.isInteger(diagnostic.providerStatus) ||
      diagnostic.providerStatus < 100 ||
      diagnostic.providerStatus > 599
    ) {
      invalid(
        'INVALID_TRANSACTION_OUTCOME',
        'diagnostic.providerStatus',
        'Provider status must be an HTTP status code between 100 and 599.',
      );
    }
    providerStatus = diagnostic.providerStatus as number;
  }

  let errorCode: string | null = null;
  if (diagnostic.errorCode !== undefined) {
    errorCode = requireString(
      diagnostic.errorCode,
      'diagnostic.errorCode',
      ERROR_CODE,
      'INVALID_TRANSACTION_OUTCOME',
      'Diagnostic error code is invalid.',
    );
  }

  let errorMessage: string | null = null;
  if (diagnostic.errorMessage !== undefined) {
    const rawMessage = diagnostic.errorMessage;
    if (typeof rawMessage !== 'string') {
      invalid(
        'INVALID_TRANSACTION_OUTCOME',
        'diagnostic.errorMessage',
        'Diagnostic error message is invalid.',
      );
    }
    const trimmed = rawMessage.trim();
    if (!PRINTABLE_MESSAGE.test(trimmed)) {
      invalid(
        'INVALID_TRANSACTION_OUTCOME',
        'diagnostic.errorMessage',
        'Diagnostic error message is invalid.',
      );
    }
    errorMessage = trimmed;
  }

  return { providerStatus, errorCode, errorMessage };
}

function derivePublicStatus(transaction: SupportRecord['transaction']): PublicSupportStatus {
  if (transaction.status === 'confirmed') return 'succeeded';
  if (transaction.status === 'failed') return transaction.retryable ? 'needs_retry' : 'failed';
  return 'pending';
}

function safeMessageFor(transaction: SupportRecord['transaction']): string {
  if (transaction.status === 'confirmed') {
    return 'The transaction is confirmed.';
  }
  if (transaction.status !== 'failed') {
    return 'The transaction is pending.';
  }

  switch (transaction.failureCategory) {
    case 'validation':
      return 'The request was rejected before submission. No transaction was sent.';
    case 'network':
      return 'The network request failed. You can retry the action.';
    case 'provider':
      return 'The transaction provider reported a failure. You can retry the action.';
    case 'conflict':
      return 'The action conflicted with the current state. Reload and retry.';
    case 'permission':
      return 'The action was not authorized.';
    case 'state':
      return 'The action is not available in the current state.';
    default:
      return 'The transaction failed. Contact support with this reference if it continues.';
  }
}

function staffCopy(record: SupportRecord): SupportRecord {
  return Object.freeze({
    apiVersion: 'v1' as const,
    supportId: record.supportId,
    correlationId: record.correlationId,
    intent: Object.freeze({ ...record.intent }),
    transaction: Object.freeze({
      ...record.transaction,
      diagnostic: Object.freeze({ ...record.transaction.diagnostic }),
    }),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

function publicCopy(record: SupportRecord): PublicSupportReference {
  return Object.freeze({
    apiVersion: 'v1' as const,
    supportId: record.supportId,
    status: derivePublicStatus(record.transaction),
    transactionStatus: record.transaction.status,
    failureCategory: record.transaction.failureCategory,
    retryable: record.transaction.status === 'failed' && record.transaction.retryable,
    safeMessage: safeMessageFor(record.transaction),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

export class SupportLookupService {
  private readonly records = new Map<string, SupportRecord>();
  private readonly scopeIndex = new Map<string, string>();
  private readonly now: () => string;
  private readonly generateSupportId: () => string;
  private readonly generateCorrelationId: () => string;
  private readonly onEvent?: SupportLookupOptions['onEvent'];

  constructor(options: SupportLookupOptions = {}) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.generateSupportId = options.generateSupportId ?? defaultSupportId;
    this.generateCorrelationId = options.generateCorrelationId ?? (() => randomUUID());
    this.onEvent = options.onEvent;
  }

  /**
   * Creates or replays a support reference for one scoped intent.
   *
   * The scope is `(actor, pactId, action, intentKey)`. Replaying the same scope
   * with the same fingerprint returns the same support ID. Reusing the scope
   * with a different fingerprint fails closed with `INTENT_CONFLICT`.
   */
  createReference(input: CreateSupportReferenceInput): CreateSupportReferenceResult {
    assertPlainObject(input, 'INVALID_INTENT', 'Support reference input is invalid.');
    assertAllowedKeys(
      input as Record<string, unknown>,
      CREATE_KEYS,
      'INVALID_INTENT',
      'Support reference input contains unsupported fields. Do not send private terms or secrets.',
    );

    const actor = requireSafeRef(
      (input as Record<string, unknown>).actor,
      'actor',
      'INVALID_INTENT',
      'Actor is required and must be a safe identifier.',
    ).toUpperCase();
    const pactId = requireSafeRef(
      (input as Record<string, unknown>).pactId,
      'pactId',
      'INVALID_INTENT',
      'Pact ID is required and must be a safe identifier.',
    );
    const action = requireSafeRef(
      (input as Record<string, unknown>).action,
      'action',
      'INVALID_INTENT',
      'Action is required and must be a safe identifier.',
    ).toLowerCase();
    const intentKey = requireString(
      (input as Record<string, unknown>).intentKey,
      'intentKey',
      SAFE_REF,
      'INVALID_INTENT',
      'Intent key is required and must be a safe identifier.',
    );
    const fingerprint = requireString(
      (input as Record<string, unknown>).fingerprint,
      'fingerprint',
      FINGERPRINT,
      'INVALID_INTENT',
      'Intent fingerprint is required.',
    );

    const rawCorrelationId = (input as Record<string, unknown>).correlationId;
    let correlationId: string;
    if (rawCorrelationId === undefined) {
      correlationId = this.generateCorrelationId();
      if (typeof correlationId !== 'string' || !CORRELATION_ID.test(correlationId)) {
        throw new SupportError(
          'SUPPORT_LOOKUP_FAILED',
          'Support lookup could not assign a correlation ID.',
        );
      }
    } else {
      correlationId = requireString(
        rawCorrelationId,
        'correlationId',
        CORRELATION_ID,
        'INVALID_INTENT',
        'Correlation ID is invalid.',
      );
    }

    const scopeKey = [actor, pactId, action, intentKey].join('\u0000');
    const existingId = this.scopeIndex.get(scopeKey);
    if (existingId) {
      const existing = this.records.get(existingId)!;
      if (existing.intent.fingerprint !== fingerprint) {
        throw new SupportError(
          'INTENT_CONFLICT',
          'This intent key was already used with a different request fingerprint.',
          { details: { field: 'intentKey', reason: 'fingerprint_mismatch' } },
        );
      }
      this.emit({
        type: 'support.duplicate_replay',
        supportId: existing.supportId,
        correlationId: existing.correlationId,
        transactionStatus: existing.transaction.status,
        failureCategory: existing.transaction.failureCategory,
        retryable: existing.transaction.retryable,
        recordedAt: this.now(),
      });
      return {
        supportId: existing.supportId,
        correlationId: existing.correlationId,
        duplicate: true,
      };
    }

    const supportId = this.generateSupportId();
    if (typeof supportId !== 'string' || !SUPPORT_ID.test(supportId)) {
      throw new SupportError(
        'SUPPORT_LOOKUP_FAILED',
        'Support lookup could not create a support reference.',
      );
    }
    if (this.records.has(supportId)) {
      throw new SupportError(
        'SUPPORT_LOOKUP_FAILED',
        'Support lookup could not create a unique support reference.',
      );
    }

    const timestamp = this.now();
    const record: SupportRecord = {
      apiVersion: 'v1',
      supportId,
      correlationId,
      intent: {
        status: 'unsigned',
        actor,
        pactId,
        action,
        intentKey,
        fingerprint,
        createdAt: timestamp,
      },
      transaction: {
        status: 'pending',
        transactionRef: null,
        failureCategory: null,
        retryable: false,
        attempts: 0,
        diagnostic: { providerStatus: null, errorCode: null, errorMessage: null },
        updatedAt: timestamp,
      },
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    this.records.set(supportId, record);
    this.scopeIndex.set(scopeKey, supportId);

    this.emit({
      type: 'support.reference_created',
      supportId,
      correlationId,
      transactionStatus: record.transaction.status,
      failureCategory: null,
      retryable: false,
      recordedAt: timestamp,
    });

    return { supportId, correlationId, duplicate: false };
  }

  /** Updates the canonical transaction outcome without touching the intent record. */
  recordTransactionOutcome(
    supportIdInput: string,
    input: RecordTransactionOutcomeInput,
  ): PublicSupportReference {
    const supportId = requireSupportId(supportIdInput);
    const record = this.records.get(supportId);
    if (!record) {
      throw new SupportError('SUPPORT_NOT_FOUND', 'Support reference was not found.', {
        details: { supportId },
      });
    }

    assertPlainObject(
      input,
      'INVALID_TRANSACTION_OUTCOME',
      'Transaction outcome input is invalid.',
    );
    assertAllowedKeys(
      input as Record<string, unknown>,
      OUTCOME_KEYS,
      'INVALID_TRANSACTION_OUTCOME',
      'Transaction outcome input contains unsupported fields.',
    );

    const rawStatus = (input as Record<string, unknown>).status;
    if (
      typeof rawStatus !== 'string' ||
      !TRANSACTION_STATUSES.includes(rawStatus as TransactionStatus)
    ) {
      invalid('INVALID_TRANSACTION_OUTCOME', 'status', 'Transaction status is not supported.');
    }
    const status = rawStatus as TransactionStatus;

    const rawRef = (input as Record<string, unknown>).transactionRef;
    let transactionRef: string | null = null;
    if (rawRef !== undefined) {
      transactionRef = requireString(
        rawRef,
        'transactionRef',
        TRANSACTION_REF,
        'INVALID_TRANSACTION_OUTCOME',
        'Transaction reference is invalid.',
      );
    }

    let failureCategory: FailureCategory | null = null;
    let retryable = false;
    let diagnostic = {
      providerStatus: null,
      errorCode: null,
      errorMessage: null,
    } as SupportRecord['transaction']['diagnostic'];

    if (status === 'failed') {
      failureCategory = normalizeFailureCategory(
        (input as Record<string, unknown>).failureCategory,
      );
      const rawRetryable = (input as Record<string, unknown>).retryable;
      if (rawRetryable !== undefined && typeof rawRetryable !== 'boolean') {
        invalid('INVALID_TRANSACTION_OUTCOME', 'retryable', 'Retryable flag must be a boolean.');
      }
      retryable = rawRetryable === true;
      if (retryable && NON_RETRYABLE_CATEGORIES.has(failureCategory)) {
        invalid(
          'INVALID_TRANSACTION_OUTCOME',
          'retryable',
          `Failure category "${failureCategory}" cannot be marked retryable.`,
        );
      }
      diagnostic = normalizeDiagnostic((input as Record<string, unknown>).diagnostic, status);
    } else {
      if (
        (input as Record<string, unknown>).failureCategory !== undefined ||
        ((input as Record<string, unknown>).retryable !== undefined &&
          (input as Record<string, unknown>).retryable !== false) ||
        (input as Record<string, unknown>).diagnostic !== undefined
      ) {
        invalid(
          'INVALID_TRANSACTION_OUTCOME',
          'failureCategory',
          'Failure details are only accepted for a failed transaction.',
        );
      }
    }

    const current = record.transaction;
    if (current.status === 'confirmed') {
      throw new SupportError(
        'INVALID_TRANSITION',
        'A confirmed transaction outcome cannot be changed.',
        { details: { currentStatus: current.status, requestedStatus: status } },
      );
    }
    if (current.status === 'failed' && !current.retryable) {
      throw new SupportError(
        'INVALID_TRANSITION',
        'A terminal failed transaction outcome cannot be changed.',
        { details: { currentStatus: current.status, requestedStatus: status } },
      );
    }

    const timestamp = this.now();
    const attempts =
      status === 'submitted' || status === 'failed' ? current.attempts + 1 : current.attempts;

    record.transaction = {
      status,
      transactionRef: transactionRef ?? current.transactionRef,
      failureCategory,
      retryable,
      attempts,
      diagnostic,
      updatedAt: timestamp,
    };
    record.updatedAt = timestamp;

    this.emit({
      type: 'support.transaction_updated',
      supportId: record.supportId,
      correlationId: record.correlationId,
      transactionStatus: record.transaction.status,
      failureCategory: record.transaction.failureCategory,
      retryable: record.transaction.retryable,
      recordedAt: timestamp,
    });

    return publicCopy(record);
  }

  /** Public lookup. Returns only allowlisted status fields. */
  lookup(supportIdInput: string): PublicSupportReference {
    return publicCopy(this.requireRecord(supportIdInput));
  }

  /** Operator-only diagnostics. Contains private IDs, never agreement terms. */
  getDiagnostics(supportIdInput: string): SupportDiagnostics {
    return staffCopy(this.requireRecord(supportIdInput));
  }

  private requireRecord(supportIdInput: string): SupportRecord {
    const supportId = requireSupportId(supportIdInput);
    const record = this.records.get(supportId);
    if (!record) {
      throw new SupportError('SUPPORT_NOT_FOUND', 'Support reference was not found.', {
        details: { supportId },
      });
    }
    return record;
  }

  private emit(event: Parameters<NonNullable<SupportLookupOptions['onEvent']>>[0]): void {
    this.onEvent?.(event);
  }
}
