/**
 * Versioned error contract for PACT-009 and the deterministic mapping from the
 * registry contract's `#[contracterror]` discriminants to stable string codes.
 *
 * Error envelopes never carry private agreement data, credentials, keys or
 * ciphertext. `sanitizeErrorDetails` keeps only primitive values under
 * allowlisted, non-sensitive keys so an error remains diagnosable without
 * leaking private data.
 */

import {
  PACT_API_VERSION,
  PACT_CONTRACT_VERSION,
  PACT_ERROR_ENVELOPE_VERSION,
  type PactApiVersion,
  type PactContractVersion,
} from './versions.js';

export const PACT_ERROR_CODES = [
  // Registry contract errors (1..47 in contracts/registry/src/errors.rs)
  'DUE_AT_IN_PAST',
  'COMMITMENT_NOT_FOUND',
  'ALREADY_RESOLVED',
  'UNAUTHORIZED',
  'INVALID_OUTCOME',
  'ALREADY_INITIALIZED',
  'NOT_ARBITRATOR',
  'DISPUTE_WINDOW_EXPIRED',
  'INVALID_TRANSITION',
  'NOT_INITIALIZED',
  'NOT_AUTHORIZED',
  'OVERFLOW',
  'REENTRANT_CALL',
  'UPGRADE_ADMIN_NOT_SET',
  'UPGRADE_ADMIN_ALREADY_SET',
  'SCHEMA_DOWNGRADE',
  'UNSUPPORTED_SCHEMA_VERSION',
  'MIGRATION_NOT_ENABLED',
  'BATCH_TOO_LARGE',
  'INVALID_MILESTONE_COUNT',
  'INVALID_MILESTONE_INDEX',
  'MILESTONE_ALREADY_ATTESTED',
  'MILESTONE_OUT_OF_ORDER',
  'EMPTY_ARBITRATOR_SET',
  'ALREADY_VOTED',
  'INSUFFICIENT_STAKE',
  'UNBONDING_PENDING',
  'UNBONDING_NOT_ELAPSED',
  'DISPUTE_ACTIVE',
  'STAKING_TOKEN_NOT_SET',
  'ZERO_AMOUNT',
  'NOT_ATTESTOR',
  'ATTESTOR_ALREADY_VOTED',
  'THRESHOLD_INVALID',
  'VOTING_CLOSED',
  'VOTES_NOT_MET',
  'USE_VOTING_RESOLUTION',
  'PROTOCOL_PAUSED',
  'REPUTATION_ARCHIVED',
  'DISPUTE_TOKEN_NOT_SET',
  'INVALID_DISPUTE_STAKE_AMOUNT',
  'ROLLUP_CHALLENGE_PENDING',
  'ROLLUP_PROOF_INVALID',
  'ORACLE_NOT_INITIALIZED',
  'NOT_ADMIN',
  'ADMIN_ALREADY_SET',
  'INVALID_RANGE_PROOF',
  // Versioned API and contract validation errors
  'BAD_REQUEST',
  'VALIDATION_FAILED',
  'NOT_FOUND',
  'INVALID_CURSOR',
  'INVALID_ID',
  'INVALID_AMOUNT',
  'INVALID_LIFECYCLE_STATE',
  'INVALID_DTO',
  'UNSUPPORTED_CONTRACT_VERSION',
  'UNSUPPORTED_EVENT_TOPIC',
  'INVALID_EVENT_ENVELOPE',
  'INVALID_ERROR_ENVELOPE',
  'SERVICE_UNAVAILABLE',
  'INTERNAL_ERROR',
  'UNKNOWN_CONTRACT_ERROR',
] as const;

export type PactErrorCode = (typeof PACT_ERROR_CODES)[number];

export type PactErrorDetails = Readonly<
  Record<string, string | number | boolean | null>
>;

export interface PactErrorBodyV1 {
  readonly code: PactErrorCode;
  readonly message: string;
  readonly status: number;
  readonly retryable: boolean;
  readonly details: PactErrorDetails;
  readonly request_id?: string;
}

export interface PactErrorEnvelopeV1 {
  readonly contract_version: PactContractVersion;
  readonly api_version: PactApiVersion;
  readonly error: PactErrorBodyV1;
}

export interface ContractErrorDescriptor {
  readonly discriminant: number;
  readonly rustName: string;
  readonly code: PactErrorCode;
  readonly status: number;
  readonly retryable: boolean;
}

/**
 * Stable mapping of every `contracts/registry/src/errors.rs` discriminant.
 * The Rust enum keeps its numeric discriminants; the API surface uses these
 * stable string codes so a numeric contract error never leaks ambiguous raw
 * numbers to clients.
 */
export const PACT_CONTRACT_ERRORS: readonly ContractErrorDescriptor[] = Object.freeze([
  { discriminant: 1, rustName: 'DueAtInPast', code: 'DUE_AT_IN_PAST', status: 422, retryable: false },
  { discriminant: 2, rustName: 'CommitmentNotFound', code: 'COMMITMENT_NOT_FOUND', status: 404, retryable: false },
  { discriminant: 3, rustName: 'AlreadyResolved', code: 'ALREADY_RESOLVED', status: 409, retryable: false },
  { discriminant: 4, rustName: 'Unauthorized', code: 'UNAUTHORIZED', status: 403, retryable: false },
  { discriminant: 5, rustName: 'InvalidOutcome', code: 'INVALID_OUTCOME', status: 422, retryable: false },
  { discriminant: 6, rustName: 'AlreadyInitialized', code: 'ALREADY_INITIALIZED', status: 409, retryable: false },
  { discriminant: 7, rustName: 'NotArbitrator', code: 'NOT_ARBITRATOR', status: 403, retryable: false },
  { discriminant: 8, rustName: 'DisputeWindowExpired', code: 'DISPUTE_WINDOW_EXPIRED', status: 409, retryable: false },
  { discriminant: 9, rustName: 'InvalidTransition', code: 'INVALID_TRANSITION', status: 409, retryable: false },
  { discriminant: 10, rustName: 'NotInitialized', code: 'NOT_INITIALIZED', status: 503, retryable: false },
  { discriminant: 11, rustName: 'NotAuthorized', code: 'NOT_AUTHORIZED', status: 403, retryable: false },
  { discriminant: 12, rustName: 'Overflow', code: 'OVERFLOW', status: 422, retryable: false },
  { discriminant: 13, rustName: 'ReentrantCall', code: 'REENTRANT_CALL', status: 409, retryable: false },
  { discriminant: 14, rustName: 'UpgradeAdminNotSet', code: 'UPGRADE_ADMIN_NOT_SET', status: 409, retryable: false },
  { discriminant: 15, rustName: 'UpgradeAdminAlreadySet', code: 'UPGRADE_ADMIN_ALREADY_SET', status: 409, retryable: false },
  { discriminant: 16, rustName: 'SchemaDowngrade', code: 'SCHEMA_DOWNGRADE', status: 409, retryable: false },
  { discriminant: 17, rustName: 'UnsupportedSchemaVersion', code: 'UNSUPPORTED_SCHEMA_VERSION', status: 422, retryable: false },
  { discriminant: 18, rustName: 'MigrationNotEnabled', code: 'MIGRATION_NOT_ENABLED', status: 409, retryable: false },
  { discriminant: 19, rustName: 'BatchTooLarge', code: 'BATCH_TOO_LARGE', status: 422, retryable: false },
  { discriminant: 20, rustName: 'InvalidMilestoneCount', code: 'INVALID_MILESTONE_COUNT', status: 422, retryable: false },
  { discriminant: 21, rustName: 'InvalidMilestoneIndex', code: 'INVALID_MILESTONE_INDEX', status: 422, retryable: false },
  { discriminant: 22, rustName: 'MilestoneAlreadyAttested', code: 'MILESTONE_ALREADY_ATTESTED', status: 409, retryable: false },
  { discriminant: 23, rustName: 'MilestoneOutOfOrder', code: 'MILESTONE_OUT_OF_ORDER', status: 409, retryable: false },
  { discriminant: 24, rustName: 'EmptyArbitratorSet', code: 'EMPTY_ARBITRATOR_SET', status: 422, retryable: false },
  { discriminant: 25, rustName: 'AlreadyVoted', code: 'ALREADY_VOTED', status: 409, retryable: false },
  { discriminant: 26, rustName: 'InsufficientStake', code: 'INSUFFICIENT_STAKE', status: 403, retryable: false },
  { discriminant: 27, rustName: 'UnbondingPending', code: 'UNBONDING_PENDING', status: 409, retryable: false },
  { discriminant: 28, rustName: 'UnbondingNotElapsed', code: 'UNBONDING_NOT_ELAPSED', status: 409, retryable: false },
  { discriminant: 29, rustName: 'DisputeActive', code: 'DISPUTE_ACTIVE', status: 409, retryable: false },
  { discriminant: 30, rustName: 'StakingTokenNotSet', code: 'STAKING_TOKEN_NOT_SET', status: 409, retryable: false },
  { discriminant: 31, rustName: 'ZeroAmount', code: 'ZERO_AMOUNT', status: 422, retryable: false },
  { discriminant: 32, rustName: 'NotAttestor', code: 'NOT_ATTESTOR', status: 403, retryable: false },
  { discriminant: 33, rustName: 'AttestorAlreadyVoted', code: 'ATTESTOR_ALREADY_VOTED', status: 409, retryable: false },
  { discriminant: 34, rustName: 'ThresholdInvalid', code: 'THRESHOLD_INVALID', status: 422, retryable: false },
  { discriminant: 35, rustName: 'VotingClosed', code: 'VOTING_CLOSED', status: 409, retryable: false },
  { discriminant: 36, rustName: 'VotesNotMet', code: 'VOTES_NOT_MET', status: 409, retryable: false },
  { discriminant: 37, rustName: 'UseVotingResolution', code: 'USE_VOTING_RESOLUTION', status: 409, retryable: false },
  { discriminant: 38, rustName: 'ProtocolPaused', code: 'PROTOCOL_PAUSED', status: 503, retryable: true },
  { discriminant: 39, rustName: 'ReputationArchived', code: 'REPUTATION_ARCHIVED', status: 409, retryable: true },
  { discriminant: 40, rustName: 'DisputeTokenNotSet', code: 'DISPUTE_TOKEN_NOT_SET', status: 409, retryable: false },
  { discriminant: 41, rustName: 'InvalidDisputeStakeAmount', code: 'INVALID_DISPUTE_STAKE_AMOUNT', status: 422, retryable: false },
  { discriminant: 42, rustName: 'RollupChallengePending', code: 'ROLLUP_CHALLENGE_PENDING', status: 409, retryable: true },
  { discriminant: 43, rustName: 'RollupProofInvalid', code: 'ROLLUP_PROOF_INVALID', status: 422, retryable: false },
  { discriminant: 44, rustName: 'OracleNotInitialized', code: 'ORACLE_NOT_INITIALIZED', status: 503, retryable: true },
  { discriminant: 45, rustName: 'NotAdmin', code: 'NOT_ADMIN', status: 403, retryable: false },
  { discriminant: 46, rustName: 'AdminAlreadySet', code: 'ADMIN_ALREADY_SET', status: 409, retryable: false },
  { discriminant: 47, rustName: 'InvalidRangeProof', code: 'INVALID_RANGE_PROOF', status: 422, retryable: false },
]);

const CONTRACT_ERRORS_BY_DISCRIMINANT = new Map<number, ContractErrorDescriptor>(
  PACT_CONTRACT_ERRORS.map((descriptor) => [descriptor.discriminant, descriptor]),
);

export function contractErrorByDiscriminant(
  discriminant: number,
): ContractErrorDescriptor | undefined {
  return CONTRACT_ERRORS_BY_DISCRIMINANT.get(discriminant);
}

const SENSITIVE_DETAIL_KEY = /(secret|seed|private|password|passphrase|token|key|ciphertext|terms|preimage|signature|mnemonic)/i;

/**
 * Keeps only flat, JSON-safe primitive details and drops sensitive-looking
 * keys. Nested objects/arrays are dropped instead of being serialized blindly.
 */
export function sanitizeErrorDetails(
  details: Record<string, unknown> | undefined,
): PactErrorDetails {
  const safe: Record<string, string | number | boolean | null> = {};
  if (!details) return Object.freeze(safe);

  for (const [key, value] of Object.entries(details)) {
    if (!/^[a-z][a-z0-9_]{0,63}$/i.test(key)) continue;
    if (SENSITIVE_DETAIL_KEY.test(key)) continue;
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null
    ) {
      safe[key] = typeof value === 'number' && !Number.isFinite(value) ? null : value;
    }
  }
  return Object.freeze(safe);
}

export interface ToErrorEnvelopeInput {
  code: PactErrorCode;
  message: string;
  status?: number;
  retryable?: boolean;
  details?: Record<string, unknown>;
  requestId?: string;
}

const DEFAULT_STATUS_BY_CODE: Partial<Record<PactErrorCode, number>> = {
  BAD_REQUEST: 400,
  VALIDATION_FAILED: 422,
  NOT_FOUND: 404,
  INVALID_CURSOR: 400,
  INVALID_ID: 422,
  INVALID_AMOUNT: 422,
  UNSUPPORTED_CONTRACT_VERSION: 400,
  UNSUPPORTED_EVENT_TOPIC: 422,
  INVALID_EVENT_ENVELOPE: 422,
  INVALID_ERROR_ENVELOPE: 500,
  SERVICE_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
  UNKNOWN_CONTRACT_ERROR: 502,
};

export function toErrorEnvelope(input: ToErrorEnvelopeInput): PactErrorEnvelopeV1 {
  const status =
    input.status ?? DEFAULT_STATUS_BY_CODE[input.code] ?? (input.code === 'INVALID_DTO' ? 422 : 400);
  const body: PactErrorBodyV1 = {
    code: input.code,
    message: input.message,
    status,
    retryable: input.retryable ?? (status === 429 || status === 502 || status === 503),
    details: sanitizeErrorDetails(input.details),
    ...(input.requestId ? { request_id: input.requestId } : {}),
  };

  return Object.freeze({
    contract_version: PACT_ERROR_ENVELOPE_VERSION,
    api_version: PACT_API_VERSION,
    error: Object.freeze(body),
  });
}

/**
 * Maps a registry contract error discriminant (or a Rust variant name) to the
 * versioned error envelope. Unknown values fail closed as
 * `UNKNOWN_CONTRACT_ERROR` and never become a successful response.
 */
export function fromContractError(
  error: number | string,
  context: { requestId?: string; details?: Record<string, unknown> } = {},
): PactErrorEnvelopeV1 {
  let descriptor: ContractErrorDescriptor | undefined;

  if (typeof error === 'number') {
    descriptor = contractErrorByDiscriminant(error);
  } else {
    descriptor = PACT_CONTRACT_ERRORS.find((item) => item.rustName === error);
  }

  if (!descriptor) {
    return toErrorEnvelope({
      code: 'UNKNOWN_CONTRACT_ERROR',
      message: 'Unrecognized registry contract error.',
      status: 502,
      retryable: false,
      details: { ...context.details, contract_error: typeof error === 'number' ? error : null },
      requestId: context.requestId,
    });
  }

  return toErrorEnvelope({
    code: descriptor.code,
    message: `Registry contract error: ${descriptor.rustName}.`,
    status: descriptor.status,
    retryable: descriptor.retryable,
    details: { ...context.details, contract_error: descriptor.discriminant },
    requestId: context.requestId,
  });
}

export interface ValidationIssue {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

export interface ValidationResult {
  readonly valid: boolean;
  readonly issues: readonly ValidationIssue[];
}

/**
 * Versioned, fail-closed validation error thrown by DTO/event/primitive
 * validators. It carries a stable code and safe structural details only.
 */
export class ContractValidationError extends Error {
  readonly code: PactErrorCode;
  readonly issues: readonly ValidationIssue[];
  readonly details: PactErrorDetails;

  constructor(
    code: PactErrorCode,
    message: string,
    issues: readonly ValidationIssue[] = [],
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ContractValidationError';
    this.code = code;
    this.issues = Object.freeze([...issues]);
    this.details = sanitizeErrorDetails(details);
    Object.setPrototypeOf(this, ContractValidationError.prototype);
  }

  /** Wire-safe error envelope for this validation failure. */
  toEnvelope(requestId?: string): PactErrorEnvelopeV1 {
    return toErrorEnvelope({
      code: this.code,
      message: this.message,
      details: {
        ...this.details,
        ...(this.issues.length > 0 ? { issue_count: this.issues.length } : {}),
      },
      requestId,
    });
  }
}

export function isContractValidationError(error: unknown): error is ContractValidationError {
  return error instanceof ContractValidationError;
}

export function validatePactErrorEnvelopeV1(value: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  const push = (field: string, code: string, message: string) => {
    issues.push({ field, code, message });
  };

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    push('$', 'not_object', 'Error envelope must be an object.');
    return { valid: false, issues };
  }

  const record = value as Record<string, unknown>;
  if (record.contract_version !== PACT_CONTRACT_VERSION) {
    push(
      'contract_version',
      'unsupported_contract_version',
      `Expected contract_version ${PACT_CONTRACT_VERSION}.`,
    );
  }
  if (record.api_version !== PACT_API_VERSION) {
    push('api_version', 'unsupported_api_version', `Expected api_version ${PACT_API_VERSION}.`);
  }

  const error = record.error;
  if (typeof error !== 'object' || error === null || Array.isArray(error)) {
    push('error', 'missing_error', 'Error body is required.');
    return { valid: issues.length === 0, issues };
  }

  const body = error as Record<string, unknown>;
  if (typeof body.code !== 'string' || !(PACT_ERROR_CODES as readonly string[]).includes(body.code)) {
    push('error.code', 'unknown_error_code', 'error.code must be a known PactErrorCode.');
  }
  if (typeof body.message !== 'string' || body.message.length === 0) {
    push('error.message', 'invalid_message', 'error.message must be a non-empty string.');
  }
  if (typeof body.status !== 'number' || !Number.isInteger(body.status) || body.status < 400 || body.status > 599) {
    push('error.status', 'invalid_status', 'error.status must be an HTTP error status.');
  }
  if (typeof body.retryable !== 'boolean') {
    push('error.retryable', 'invalid_retryable', 'error.retryable must be a boolean.');
  }
  if (typeof body.details !== 'object' || body.details === null || Array.isArray(body.details)) {
    push('error.details', 'invalid_details', 'error.details must be an object.');
  } else {
    for (const [key, detail] of Object.entries(body.details as Record<string, unknown>)) {
      if (SENSITIVE_DETAIL_KEY.test(key)) {
        push(`error.details.${key}`, 'sensitive_detail', 'Sensitive detail key is not allowed.');
      }
      const allowed =
        detail === null ||
        typeof detail === 'string' ||
        typeof detail === 'boolean' ||
        (typeof detail === 'number' && Number.isFinite(detail));
      if (!allowed) {
        push(`error.details.${key}`, 'invalid_detail_value', 'Detail values must be primitives.');
      }
    }
  }
  if (body.request_id !== undefined && typeof body.request_id !== 'string') {
    push('error.request_id', 'invalid_request_id', 'error.request_id must be a string.');
  }

  return { valid: issues.length === 0, issues };
}

export function assertPactErrorEnvelopeV1(
  value: unknown,
): asserts value is PactErrorEnvelopeV1 {
  const result = validatePactErrorEnvelopeV1(value);
  if (!result.valid) {
    throw new ContractValidationError(
      'INVALID_ERROR_ENVELOPE',
      'Invalid versioned error envelope.',
      result.issues,
    );
  }
}

// --- upstream payment-boundary domain primitives (merged) ---

export type DomainErrorCode =
  | 'INVALID_ON_CHAIN_ID'
  | 'ON_CHAIN_ID_OVERFLOW'
  | 'INVALID_BASE_UNITS'
  | 'FRACTIONAL_BASE_UNITS'
  | 'AMOUNT_OVERFLOW'
  | 'UNSUPPORTED_DECIMALS'
  | 'INVALID_DECIMAL_AMOUNT';

const STATUS_BY_CODE: Readonly<Record<DomainErrorCode, number>> = {
  INVALID_ON_CHAIN_ID: 400,
  ON_CHAIN_ID_OVERFLOW: 400,
  INVALID_BASE_UNITS: 400,
  FRACTIONAL_BASE_UNITS: 422,
  AMOUNT_OVERFLOW: 422,
  UNSUPPORTED_DECIMALS: 422,
  INVALID_DECIMAL_AMOUNT: 400,
};

export type DomainErrorDetails = Readonly<Record<string, string | number | boolean | null>>;

export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly status: number;
  readonly details: DomainErrorDetails;

  constructor(code: DomainErrorCode, message: string, details: DomainErrorDetails = {}) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = STATUS_BY_CODE[code];
    this.details = Object.freeze({ ...details });
    Object.setPrototypeOf(this, DomainError.prototype);
  }

  toJSON(): {
    code: DomainErrorCode;
    status: number;
    message: string;
    details: DomainErrorDetails;
  } {
    return {
      code: this.code,
      status: this.status,
      message: this.message,
      details: this.details,
    };
  }
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}

export function failDomain(
  code: DomainErrorCode,
  message: string,
  details: DomainErrorDetails = {},
): never {
  throw new DomainError(code, message, details);
}
