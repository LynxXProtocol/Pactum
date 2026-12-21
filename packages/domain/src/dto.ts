/**
 * Versioned pact DTOs and list/cursor responses.
 *
 * The v1 contract keeps the existing snake_case wire names consumers already
 * parse (`terms_hash`, `due_at`, `next_cursor`, `has_more`), but every ID,
 * timestamp and amount is a decimal string so u64/i128 values never lose
 * precision in JSON. Existing numeric/PascalCase payloads are converted by
 * `toPactDtoV1`, and `toLegacyCommitment` maps losslessly-representable DTOs
 * back for callers that have not migrated yet.
 */

import { ContractValidationError, type ValidationIssue } from './errors.js';
import {
  isPactAmountMinor,
  isPactId,
  isPactUnixSeconds,
  normalizePactAmountMinor,
  normalizePactId,
} from './primitives.js';
import {
  isLegacyCommitmentStatus,
  isPactLifecycleState,
  isPactOutcome,
  lifecycleStateFromDbStatus,
  lifecycleStateFromLegacyStatus,
  legacyStatusFromLifecycleState,
  outcomeFromLifecycleState,
  type LegacyCommitmentStatus,
  type PactLifecycleState,
  type PactOutcome,
} from './lifecycle.js';
import {
  PACT_API_VERSION,
  PACT_CONTRACT_VERSION,
  isSupportedContractVersion,
} from './versions.js';
import { PACT_PAYMENT_LIFECYCLE_VERSION, isPactPaymentState, type PactPaymentLifecycleV1 } from './payment-lifecycle.js';

export const PACT_STELLAR_ADDRESS = /^G[A-Z2-7]{55}$/;

export interface PactDtoV1 {
  readonly contract_version: typeof PACT_CONTRACT_VERSION;
  readonly id: string;
  readonly issuer: string;
  readonly counterparty: string;
  readonly terms_hash: string;
  /** Unix timestamp in seconds, as a canonical decimal string. */
  readonly due_at: string;
  readonly status: PactLifecycleState;
  readonly outcome: PactOutcome | null;
  readonly created_at: string | null;
  readonly attested_at: string | null;
  readonly encrypted: boolean;
  /** Known amount in the asset's smallest unit, as a canonical decimal string. */
  readonly amount_minor: string | null;
  /** Known asset code; `null` when not available from the indexer. */
  readonly asset: string | null;
  /** Additive PACT-015 payment state; absent in older v1 payloads. */
  readonly payment_lifecycle?: PactPaymentLifecycleV1;
}

/** Shape accepted from existing backend/frontend callers before v1 adoption. */
export interface LegacyCommitmentLike {
  id: string | number | bigint;
  issuer: string;
  counterparty: string;
  terms_hash?: string;
  due_at: string | number | bigint;
  status: string;
  outcome?: string | null;
  created_at?: string | number | bigint | null;
  attested_at?: string | number | bigint | null;
  encrypted?: boolean;
  amount_minor?: string | number | bigint | null;
  amount?: string | number | bigint | null;
  asset?: string | null;
  db_status?: string;
  db_outcome?: string | null;
}

export interface LegacyCommitment {
  id: number;
  issuer: string;
  counterparty: string;
  terms_hash: string;
  due_at: number;
  status: LegacyCommitmentStatus;
  outcome: LegacyCommitmentStatus | null;
  created_at?: number;
  attested_at?: number | null;
  encrypted?: boolean;
}

function resolveLifecycleState(input: LegacyCommitmentLike): PactLifecycleState | null {
  if (isPactLifecycleState(input.status)) return input.status;
  if (isLegacyCommitmentStatus(input.status)) {
    return lifecycleStateFromLegacyStatus(input.status);
  }
  if (input.db_status !== undefined) {
    return lifecycleStateFromDbStatus(input.db_status, input.db_outcome);
  }
  return lifecycleStateFromDbStatus(input.status, input.outcome ?? null);
}

function toOptionalUnixString(
  value: string | number | bigint | null | undefined,
  field: string,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new ContractValidationError('INVALID_ID', `${field} must be a non-negative safe integer.`, [
        { field, code: 'unsafe_unix_time', message: 'Timestamp cannot be represented exactly as a number.' },
      ]);
    }
    return String(value);
  }
  if (typeof value === 'bigint') {
    const asString = value.toString();
    if (value < 0n || !isPactUnixSeconds(asString)) {
      throw new ContractValidationError('INVALID_ID', `${field} must be a non-negative u64 timestamp.`, [
        { field, code: 'invalid_unix_time', message: 'Timestamp must be between 0 and u64::MAX.' },
      ]);
    }
    return asString;
  }
  const trimmed = String(value).trim();
  if (!isPactUnixSeconds(trimmed)) {
    throw new ContractValidationError('INVALID_ID', `${field} must be a canonical decimal timestamp string.`, [
      { field, code: 'invalid_unix_time', message: 'Timestamp must be a non-negative decimal integer string.' },
    ]);
  }
  return trimmed;
}

function normalizeOutcome(
  value: string | null | undefined,
  status: PactLifecycleState,
): PactOutcome | null {
  if (value === undefined || value === null) return null;
  const normalized = value.trim();
  if (isPactOutcome(normalized)) return normalized;
  if (isLegacyCommitmentStatus(normalized)) {
    const mapped = lifecycleStateFromLegacyStatus(normalized);
    return outcomeFromLifecycleState(mapped);
  }
  if (normalized.toLowerCase() === 'fulfilled') return 'fulfilled';
  if (normalized.toLowerCase() === 'late') return 'late';
  if (normalized.toLowerCase() === 'breached') return 'breached';
  // A Disputed/Pending legacy outcome is not a terminal outcome.
  return outcomeFromLifecycleState(status);
}

/**
 * Converts an existing legacy commitment payload to the versioned v1 DTO.
 * Fails closed with `ContractValidationError` for malformed values.
 */
export function toPactDtoV1(input: LegacyCommitmentLike): PactDtoV1 {
  if (typeof input !== 'object' || input === null) {
    throw new ContractValidationError('INVALID_DTO', 'Commitment payload must be an object.');
  }

  const id = normalizePactId(input.id);
  const status = resolveLifecycleState(input);
  if (!status) {
    throw new ContractValidationError(
      'INVALID_LIFECYCLE_STATE',
      `Unsupported lifecycle status: ${String(input.status)}.`,
      [{ field: 'status', code: 'invalid_lifecycle_state', message: 'Status is not a known pact lifecycle state.' }],
    );
  }

  const dueAt = toOptionalUnixString(input.due_at, 'due_at');
  if (dueAt === null) {
    throw new ContractValidationError('INVALID_DTO', 'due_at is required.', [
      { field: 'due_at', code: 'missing_due_at', message: 'due_at is required.' },
    ]);
  }

  const createdAt = toOptionalUnixString(input.created_at, 'created_at');
  const attestedAt = toOptionalUnixString(input.attested_at, 'attested_at');

  const rawAmount = input.amount_minor ?? input.amount ?? null;
  const amountMinor =
    rawAmount === null || rawAmount === undefined
      ? null
      : normalizePactAmountMinor(rawAmount, 'amount_minor');

  const termsHash = input.terms_hash ?? '';
  if (typeof termsHash !== 'string') {
    throw new ContractValidationError('INVALID_DTO', 'terms_hash must be a string.', [
      { field: 'terms_hash', code: 'invalid_terms_hash', message: 'terms_hash must be a string.' },
    ]);
  }

  return Object.freeze({
    contract_version: PACT_CONTRACT_VERSION,
    id,
    issuer: String(input.issuer ?? ''),
    counterparty: String(input.counterparty ?? ''),
    terms_hash: termsHash,
    due_at: dueAt,
    status,
    outcome: normalizeOutcome(input.outcome, status),
    created_at: createdAt,
    attested_at: attestedAt,
    encrypted: input.encrypted === true,
    amount_minor: amountMinor,
    asset: input.asset ?? null,
    // Legacy work status/reputation is not an authoritative payment source.
    payment_lifecycle: Object.freeze({ version: PACT_PAYMENT_LIFECYCLE_VERSION, state: null }),
  });
}

/**
 * Converts a v1 DTO back to the legacy numeric `Commitment` shape expected by
 * current frontend callers. Throws for values that legacy callers cannot
 * represent losslessly (IDs above Number.MAX_SAFE_INTEGER, or lifecycle states
 * `active`/`refunded`/`cancelled` that the legacy status enum lacks).
 */
export function toLegacyCommitment(dto: PactDtoV1): LegacyCommitment {
  const idNumber = Number(dto.id);
  if (!Number.isSafeInteger(idNumber) || idNumber < 0) {
    throw new ContractValidationError('INVALID_ID', 'Pact ID cannot be represented as a legacy safe number.', [
      { field: 'id', code: 'id_not_lossless', message: 'Use the v1 string ID for this pact.' },
    ]);
  }
  const dueAt = Number(dto.due_at);
  if (!Number.isSafeInteger(dueAt) || dueAt < 0) {
    throw new ContractValidationError('INVALID_DTO', 'due_at cannot be represented as a legacy number.', [
      { field: 'due_at', code: 'due_at_not_lossless', message: 'due_at is outside the legacy safe range.' },
    ]);
  }
  const legacyStatus = legacyStatusFromLifecycleState(dto.status);
  if (!legacyStatus) {
    throw new ContractValidationError(
      'INVALID_LIFECYCLE_STATE',
      `Lifecycle state ${dto.status} has no lossless legacy status.`,
      [{ field: 'status', code: 'lifecycle_not_legacy_representable', message: 'State requires the v1 DTO.' }],
    );
  }

  const outcome = dto.outcome ? (legacyStatusFromLifecycleState(dto.outcome) ?? null) : null;
  const createdAt = dto.created_at === null ? undefined : Number(dto.created_at);
  const attestedAt = dto.attested_at === null ? null : Number(dto.attested_at);

  if (createdAt !== undefined && (!Number.isSafeInteger(createdAt) || createdAt < 0)) {
    throw new ContractValidationError('INVALID_DTO', 'created_at cannot be represented as a legacy number.', [
      { field: 'created_at', code: 'created_at_not_lossless', message: 'created_at is outside the legacy safe range.' },
    ]);
  }
  if (attestedAt !== null && (!Number.isSafeInteger(attestedAt) || attestedAt < 0)) {
    throw new ContractValidationError('INVALID_DTO', 'attested_at cannot be represented as a legacy number.', [
      { field: 'attested_at', code: 'attested_at_not_lossless', message: 'attested_at is outside the legacy safe range.' },
    ]);
  }

  return {
    id: idNumber,
    issuer: dto.issuer,
    counterparty: dto.counterparty,
    terms_hash: dto.terms_hash,
    due_at: dueAt,
    status: legacyStatus,
    outcome,
    ...(createdAt !== undefined ? { created_at: createdAt } : {}),
    attested_at: attestedAt,
    ...(dto.encrypted !== undefined ? { encrypted: dto.encrypted } : {}),
  };
}

export interface PactListResponseV1 {
  readonly contract_version: typeof PACT_CONTRACT_VERSION;
  readonly api_version: typeof PACT_API_VERSION;
  readonly items: readonly PactDtoV1[];
  readonly next_cursor: string | null;
  readonly limit: number;
  readonly has_more: boolean;
  readonly filter: Readonly<Record<string, string>>;
}

export interface PactItemResponseV1 {
  readonly contract_version: typeof PACT_CONTRACT_VERSION;
  readonly api_version: typeof PACT_API_VERSION;
  readonly data: PactDtoV1;
}

export interface LegacyListLike {
  items: readonly LegacyCommitmentLike[];
  next_cursor?: string | null;
  limit?: number;
  has_more?: boolean;
  filter?: Record<string, string>;
}

export function toPactListResponseV1(
  input: LegacyListLike,
  options: { limit?: number; hasMore?: boolean } = {},
): PactListResponseV1 {
  const items = input.items.map(toPactDtoV1);
  const limit = options.limit ?? input.limit ?? items.length;
  const hasMore = options.hasMore ?? input.has_more ?? input.next_cursor != null;
  const nextCursor = hasMore ? (input.next_cursor ?? null) : null;

  if (hasMore && nextCursor === null) {
    throw new ContractValidationError('INVALID_CURSOR', 'has_more=true requires a next_cursor.', [
      { field: 'next_cursor', code: 'missing_next_cursor', message: 'Provide next_cursor when has_more is true.' },
    ]);
  }

  return Object.freeze({
    contract_version: PACT_CONTRACT_VERSION,
    api_version: PACT_API_VERSION,
    items: Object.freeze(items),
    next_cursor: nextCursor,
    limit,
    has_more: hasMore,
    filter: Object.freeze({ ...(input.filter ?? {}) }),
  });
}

const LIFECYCLE_STATE_SET = new Set<string>([
  'pending',
  'active',
  'fulfilled',
  'late',
  'breached',
  'disputed',
  'refunded',
  'cancelled',
]);

/** Validates an unknown value as a v1 DTO. Collects every issue for diagnostics. */
export function validatePactDtoV1(value: unknown): {
  valid: boolean;
  issues: readonly ValidationIssue[];
} {
  const issues: ValidationIssue[] = [];
  const push = (field: string, code: string, message: string) => {
    issues.push({ field, code, message });
  };

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    push('$', 'not_object', 'Pact DTO must be an object.');
    return { valid: false, issues };
  }

  const dto = value as Record<string, unknown>;
  if (!isSupportedContractVersion(dto.contract_version)) {
    push(
      'contract_version',
      'unsupported_contract_version',
      `Expected contract_version ${PACT_CONTRACT_VERSION}.`,
    );
  }
  if (!isPactId(dto.id)) {
    push('id', 'invalid_id', 'id must be a canonical string identifier.');
  }
  if (typeof dto.issuer !== 'string' || !PACT_STELLAR_ADDRESS.test(dto.issuer)) {
    push('issuer', 'invalid_issuer', 'issuer must be a valid Stellar G... address.');
  }
  if (typeof dto.counterparty !== 'string' || !PACT_STELLAR_ADDRESS.test(dto.counterparty)) {
    push('counterparty', 'invalid_counterparty', 'counterparty must be a valid Stellar G... address.');
  }
  if (typeof dto.terms_hash !== 'string') {
    push('terms_hash', 'invalid_terms_hash', 'terms_hash must be a string.');
  }
  if (!isPactUnixSeconds(dto.due_at)) {
    push('due_at', 'invalid_due_at', 'due_at must be a canonical u64 decimal string.');
  }
  if (typeof dto.status !== 'string' || !LIFECYCLE_STATE_SET.has(dto.status)) {
    push('status', 'invalid_lifecycle_state', 'status must be a canonical lifecycle state.');
  }
  if (dto.outcome !== null && !isPactOutcome(dto.outcome)) {
    push('outcome', 'invalid_outcome', 'outcome must be fulfilled, late, breached or null.');
  }
  if (dto.created_at !== null && !isPactUnixSeconds(dto.created_at)) {
    push('created_at', 'invalid_created_at', 'created_at must be a canonical u64 decimal string or null.');
  }
  if (dto.attested_at !== null && !isPactUnixSeconds(dto.attested_at)) {
    push('attested_at', 'invalid_attested_at', 'attested_at must be a canonical u64 decimal string or null.');
  }
  if (typeof dto.encrypted !== 'boolean') {
    push('encrypted', 'invalid_encrypted', 'encrypted must be a boolean.');
  }
  if (dto.amount_minor !== null && !isPactAmountMinor(dto.amount_minor)) {
    push('amount_minor', 'invalid_amount', 'amount_minor must be a canonical i128 decimal string or null.');
  }
  if (dto.asset !== null && (typeof dto.asset !== 'string' || dto.asset.length === 0)) {
    push('asset', 'invalid_asset', 'asset must be a non-empty string or null.');
  }
  if (dto.payment_lifecycle !== undefined) {
    const payment = dto.payment_lifecycle;
    if (typeof payment !== 'object' || payment === null || Array.isArray(payment)) {
      push('payment_lifecycle', 'invalid_payment_lifecycle', 'payment_lifecycle must be an object.');
    } else {
      const snapshot = payment as Record<string, unknown>;
      if (snapshot.version !== PACT_PAYMENT_LIFECYCLE_VERSION) {
        push('payment_lifecycle.version', 'unsupported_payment_lifecycle_version', `Expected ${PACT_PAYMENT_LIFECYCLE_VERSION}.`);
      }
      if (snapshot.state !== null && !isPactPaymentState(snapshot.state)) {
        push('payment_lifecycle.state', 'invalid_payment_state', 'state must be a known payment state or null.');
      }
    }
  }

  if (
    typeof dto.status === 'string' &&
    LIFECYCLE_STATE_SET.has(dto.status) &&
    dto.outcome !== null &&
    isPactOutcome(dto.outcome)
  ) {
    const expected = outcomeFromLifecycleState(dto.status as PactLifecycleState);
    if (expected !== dto.outcome && (dto.status === 'pending' || dto.status === 'disputed')) {
      push('outcome', 'non_terminal_outcome', 'pending/disputed pacts must have outcome=null.');
    }
  }

  return { valid: issues.length === 0, issues };
}

export function isPactDtoV1(value: unknown): value is PactDtoV1 {
  return validatePactDtoV1(value).valid;
}

export function assertPactDtoV1(value: unknown): asserts value is PactDtoV1 {
  const result = validatePactDtoV1(value);
  if (!result.valid) {
    throw new ContractValidationError('INVALID_DTO', 'Invalid versioned pact DTO.', result.issues);
  }
}

export function validatePactListResponseV1(value: unknown): {
  valid: boolean;
  issues: readonly ValidationIssue[];
} {
  const issues: ValidationIssue[] = [];
  const push = (field: string, code: string, message: string) => {
    issues.push({ field, code, message });
  };

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    push('$', 'not_object', 'List response must be an object.');
    return { valid: false, issues };
  }
  const response = value as Record<string, unknown>;
  if (!isSupportedContractVersion(response.contract_version)) {
    push('contract_version', 'unsupported_contract_version', `Expected contract_version ${PACT_CONTRACT_VERSION}.`);
  }
  if (response.api_version !== PACT_API_VERSION) {
    push('api_version', 'unsupported_api_version', `Expected api_version ${PACT_API_VERSION}.`);
  }
  if (!Array.isArray(response.items)) {
    push('items', 'invalid_items', 'items must be an array.');
  } else {
    response.items.forEach((item, index) => {
      const result = validatePactDtoV1(item);
      for (const issue of result.issues) {
        push(`items.${index}.${issue.field}`, issue.code, issue.message);
      }
    });
  }
  if (typeof response.limit !== 'number' || !Number.isInteger(response.limit) || response.limit < 1) {
    push('limit', 'invalid_limit', 'limit must be a positive integer.');
  }
  if (typeof response.has_more !== 'boolean') {
    push('has_more', 'invalid_has_more', 'has_more must be a boolean.');
  }
  if (response.next_cursor !== null && typeof response.next_cursor !== 'string') {
    push('next_cursor', 'invalid_next_cursor', 'next_cursor must be a string or null.');
  }
  if (response.has_more === true && response.next_cursor === null) {
    push('next_cursor', 'missing_next_cursor', 'has_more=true requires a next_cursor.');
  }
  if (response.has_more === false && response.next_cursor !== null) {
    push('next_cursor', 'unexpected_next_cursor', 'has_more=false must have next_cursor=null.');
  }
  if (typeof response.filter !== 'object' || response.filter === null || Array.isArray(response.filter)) {
    push('filter', 'invalid_filter', 'filter must be an object.');
  } else {
    for (const [key, val] of Object.entries(response.filter as Record<string, unknown>)) {
      if (typeof val !== 'string') {
        push(`filter.${key}`, 'invalid_filter_value', 'Filter values must be strings.');
      }
    }
  }

  return { valid: issues.length === 0, issues };
}

export function assertPactListResponseV1(value: unknown): asserts value is PactListResponseV1 {
  const result = validatePactListResponseV1(value);
  if (!result.valid) {
    throw new ContractValidationError('INVALID_DTO', 'Invalid versioned pact list response.', result.issues);
  }
}
