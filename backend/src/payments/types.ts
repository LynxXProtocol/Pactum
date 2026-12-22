/**
 * Payment Pacts support correlation types (issue #374).
 *
 * Design boundary:
 * - PACT-021 owns the shared API error codes and correlation-ID contract. This
 *   module consumes a correlation ID and uses the same `X-Correlation-ID` header.
 * - PACT-072 owns the durable intent/idempotency store. This module keeps the
 *   unsigned intent and the canonical transaction outcome in separate fields and
 *   scopes idempotency by actor, pact and action.
 * - PACT-082 owns versioned payment receipts. This module exposes only support
 *   status, never terms, amounts, private evidence or receipt contents.
 */

export type TransactionStatus = 'pending' | 'submitted' | 'confirmed' | 'failed';

export type FailureCategory =
  | 'validation'
  | 'network'
  | 'provider'
  | 'conflict'
  | 'permission'
  | 'state'
  | 'unknown';

export type PublicSupportStatus = 'pending' | 'succeeded' | 'failed' | 'needs_retry';

export type IntentStatus = 'unsigned';

export interface CreateSupportReferenceInput {
  /** Party that initiated the intent. Private; never returned by public lookup. */
  actor: string;
  /** Pact the intent belongs to. Private; never returned by public lookup. */
  pactId: string;
  /** Action name, for example `submit_delivery`. */
  action: string;
  /** Intent key supplied by the payment command boundary. */
  intentKey: string;
  /** Fingerprint of the request payload, checked on idempotent replay. */
  fingerprint: string;
  /** Optional incoming correlation ID from PACT-021 middleware. */
  correlationId?: string;
}

export interface CreateSupportReferenceResult {
  supportId: string;
  correlationId: string;
  /** True when the same scoped intent/fingerprint already had a reference. */
  duplicate: boolean;
}

export interface TransactionDiagnosticInput {
  providerStatus?: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface RecordTransactionOutcomeInput {
  status: TransactionStatus;
  transactionRef?: string;
  failureCategory?: FailureCategory;
  retryable?: boolean;
  /** Stored for authorized operators only. Never returned by public lookup or logged. */
  diagnostic?: TransactionDiagnosticInput;
}

/** Safe public support reference. This is the only shape returned to users. */
export interface PublicSupportReference {
  apiVersion: 'v1';
  supportId: string;
  status: PublicSupportStatus;
  transactionStatus: TransactionStatus;
  failureCategory: FailureCategory | null;
  retryable: boolean;
  safeMessage: string;
  createdAt: string;
  updatedAt: string;
}

/** Internal intent record. Kept separate from the transaction outcome (PACT-072). */
export interface SupportIntentRecord {
  status: IntentStatus;
  actor: string;
  pactId: string;
  action: string;
  intentKey: string;
  fingerprint: string;
  createdAt: string;
}

/** Internal canonical transaction outcome record. */
export interface SupportTransactionRecord {
  status: TransactionStatus;
  transactionRef: string | null;
  failureCategory: FailureCategory | null;
  retryable: boolean;
  attempts: number;
  diagnostic: {
    providerStatus: number | null;
    errorCode: string | null;
    errorMessage: string | null;
  };
  updatedAt: string;
}

export interface SupportRecord {
  apiVersion: 'v1';
  supportId: string;
  correlationId: string;
  intent: SupportIntentRecord;
  transaction: SupportTransactionRecord;
  createdAt: string;
  updatedAt: string;
}

/** Operator-only diagnostics response. Contains private IDs but no terms/evidence. */
export interface SupportDiagnostics extends SupportRecord {}

/** Public audit event. Contains correlation metadata only, never private payloads. */
export interface SupportAuditEvent {
  type:
    | 'support.reference_created'
    | 'support.duplicate_replay'
    | 'support.transaction_updated';
  supportId: string;
  correlationId: string;
  transactionStatus: TransactionStatus;
  failureCategory: FailureCategory | null;
  retryable: boolean;
  recordedAt: string;
}

export interface SupportLookupOptions {
  now?: () => string;
  generateSupportId?: () => string;
  generateCorrelationId?: () => string;
  onEvent?: (event: SupportAuditEvent) => void;
}
