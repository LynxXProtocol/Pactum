/**
 * PACT-060 — persistent transaction-attempt lifecycle and resume.
 *
 * This module owns the user-visible progress of one payment intent across a
 * tab close:
 *
 *   prepared -> signing -> submitting -> confirmed | failed | unknown
 *
 * It persists only public coordination metadata (intent id, provider, signer
 * address, network, asset, canonical intent hash, status, transaction hash and
 * ledger). It never persists signed/unsigned XDR, private terms, evidence, or
 * key material.
 *
 * Resume only performs a caller-supplied read-only canonical status check. It
 * never signs, rebuilds, or submits a transaction, so re-opening the app
 * cannot trigger a second payment. An explicit retry of a failed attempt
 * (`prepareRetry`) returns to `prepared`; submission still requires the
 * normal signing guard and wallet prompt.
 */
import {
  WALLET_PROVIDERS,
  getWalletCapabilities,
  isWalletProviderId,
  type WalletProviderId,
} from './capabilities';

export const ATTEMPT_RECORD_VERSION = 'pact-060.v1' as const;
export const ATTEMPT_STORAGE_PREFIX = 'pactum.attempts.v1';
export const DEFAULT_STALE_AFTER_MS = 5 * 60 * 1000;

export type AttemptStatus =
  | 'prepared'
  | 'signing'
  | 'submitting'
  | 'confirmed'
  | 'failed'
  | 'unknown';

export interface TransactionAttempt {
  readonly version: typeof ATTEMPT_RECORD_VERSION;
  readonly intentId: string;
  readonly provider: WalletProviderId;
  readonly signerAddress: string;
  readonly networkPassphrase: string;
  readonly asset: string;
  /** Hash of the exact intent shown to the user before signing. */
  readonly canonicalHash: string;
  readonly status: AttemptStatus;
  /** Number of explicit submission starts; duplicate starts are rejected. */
  readonly attempts: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly transactionHash: string | null;
  readonly ledger: number | null;
  readonly errorCode: string | null;
  readonly stale: boolean;
}

export type AttemptLifecycleErrorCode =
  | 'INVALID_REQUEST'
  | 'INTENT_MISMATCH'
  | 'UNSUPPORTED_NETWORK'
  | 'UNSUPPORTED_ASSET'
  | 'UNSUPPORTED_PROVIDER'
  | 'ATTEMPT_NOT_FOUND'
  | 'INVALID_TRANSITION'
  | 'DUPLICATE_SUBMISSION'
  | 'STALE_ATTEMPT';

export class AttemptLifecycleError extends Error {
  readonly code: AttemptLifecycleErrorCode;
  readonly details: Readonly<Record<string, string | number | boolean | null>>;

  constructor(
    code: AttemptLifecycleErrorCode,
    message: string,
    details: Record<string, string | number | boolean | null> = {},
  ) {
    super(message);
    this.name = 'AttemptLifecycleError';
    this.code = code;
    this.details = details;
  }

  toJSON(): {
    name: string;
    code: AttemptLifecycleErrorCode;
    message: string;
    details: Readonly<Record<string, string | number | boolean | null>>;
  } {
    return { name: this.name, code: this.code, message: this.message, details: this.details };
  }
}

export function isAttemptLifecycleError(value: unknown): value is AttemptLifecycleError {
  return value instanceof AttemptLifecycleError;
}

export interface AttemptPersistence {
  load(intentId: string): Promise<TransactionAttempt | null>;
  save(attempt: TransactionAttempt): Promise<void>;
  list(): Promise<TransactionAttempt[]>;
  remove(intentId: string): Promise<void>;
}

/** Deterministic store for tests and page-session fallback. */
export class InMemoryAttemptPersistence implements AttemptPersistence {
  private readonly records = new Map<string, TransactionAttempt>();

  async load(intentId: string): Promise<TransactionAttempt | null> {
    const found = this.records.get(intentId);
    return found ? { ...found } : null;
  }

  async save(attempt: TransactionAttempt): Promise<void> {
    this.records.set(attempt.intentId, cloneSafeAttempt(attempt));
  }

  async list(): Promise<TransactionAttempt[]> {
    return [...this.records.values()].map((attempt) => ({ ...attempt }));
  }

  async remove(intentId: string): Promise<void> {
    this.records.delete(intentId);
  }
}

export interface LocalStorageAttemptPersistenceOptions {
  prefix?: string;
  /** Injectable for tests/SSR; defaults to `globalThis.localStorage`. */
  storage?: Storage;
}

/**
 * Browser-backed persistence so an attempt survives a tab close. Only the
 * allow-listed attempt fields are written, and malformed/unsupported records
 * are ignored instead of being trusted.
 */
export class LocalStorageAttemptPersistence implements AttemptPersistence {
  private readonly prefix: string;
  private readonly storage: Storage | undefined;

  constructor(options: LocalStorageAttemptPersistenceOptions = {}) {
    this.prefix = options.prefix ?? ATTEMPT_STORAGE_PREFIX;
    this.storage =
      options.storage ??
      (typeof globalThis !== 'undefined'
        ? (globalThis as { localStorage?: Storage }).localStorage
        : undefined);
  }

  private requireStorage(): Storage {
    if (!this.storage) {
      throw new AttemptLifecycleError(
        'INVALID_REQUEST',
        'No localStorage is available; inject storage explicitly.',
      );
    }
    return this.storage;
  }

  private key(intentId: string): string {
    return `${this.prefix}:${encodeURIComponent(intentId)}`;
  }

  async load(intentId: string): Promise<TransactionAttempt | null> {
    const raw = this.requireStorage().getItem(this.key(intentId));
    if (!raw) return null;
    return parseStoredAttempt(raw);
  }

  async save(attempt: TransactionAttempt): Promise<void> {
    const safe = cloneSafeAttempt(attempt);
    this.requireStorage().setItem(this.key(safe.intentId), JSON.stringify(safe));
  }

  async list(): Promise<TransactionAttempt[]> {
    const storage = this.requireStorage();
    const results: TransactionAttempt[] = [];
    const prefix = `${this.prefix}:`;
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key || !key.startsWith(prefix)) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      const parsed = parseStoredAttempt(raw);
      if (parsed) results.push(parsed);
    }
    return results.sort((a, b) => a.createdAt - b.createdAt);
  }

  async remove(intentId: string): Promise<void> {
    this.requireStorage().removeItem(this.key(intentId));
  }
}

export interface AttemptTrackerPolicy {
  /** Exact network passphrases this deployment can transact on. */
  readonly supportedNetworkPassphrases: readonly string[];
  /** Exact asset identifiers this deployment supports (for example `XLM`). */
  readonly supportedAssets: readonly string[];
  readonly now?: () => number;
  /** Age after which an unresolved attempt is flagged stale on resume. */
  readonly staleAfterMs?: number;
}

export interface StartAttemptInput {
  readonly intentId: string;
  readonly provider: WalletProviderId;
  readonly signerAddress: string;
  readonly networkPassphrase: string;
  readonly asset: string;
  /** Canonical hash displayed to the user before the wallet prompt. */
  readonly displayedIntentHash: string;
  /** Canonical hash of the freshly prepared transaction. */
  readonly preparedIntentHash: string;
}

export interface CanonicalAttemptStatus {
  readonly status: 'confirmed' | 'failed' | 'pending' | 'not_found';
  readonly transactionHash?: string;
  readonly ledger?: number;
  readonly errorCode?: string;
}

/**
 * Read-only canonical status boundary. Implementations must query chain/indexer
 * state by intent id or transaction hash. They must never submit or repair a
 * transaction.
 */
export type CanonicalAttemptStatusChecker = (
  attempt: TransactionAttempt,
) => Promise<CanonicalAttemptStatus>;

export interface ResumeAttemptResult {
  readonly attempt: TransactionAttempt;
  readonly canonical: CanonicalAttemptStatus | null;
  /** True when a read-only canonical status check completed. */
  readonly resumed: boolean;
  readonly stale: boolean;
}

const INTENT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const SIGNER_PATTERN = /^G[A-Z2-7]{55}$/;
const ERROR_CODE_PATTERN = /^[A-Z0-9_.-]{1,64}$/;
const ASSET_PATTERN = /^[A-Z0-9]{1,12}(:G[A-Z2-7]{55})?$/;
const ALLOWED_STATUSES: readonly AttemptStatus[] = [
  'prepared',
  'signing',
  'submitting',
  'confirmed',
  'failed',
  'unknown',
];

function invalid(message: string, details: Record<string, string | number | boolean | null> = {}): never {
  throw new AttemptLifecycleError('INVALID_REQUEST', message, details);
}

function assertHash(value: unknown, field: string): string {
  if (typeof value !== 'string' || !HASH_PATTERN.test(value)) {
    invalid(`${field} must be a 64-character lowercase hex hash.`, { field });
  }
  return value;
}

function assertIntentId(value: unknown): string {
  if (typeof value !== 'string' || !INTENT_ID_PATTERN.test(value) || /^S[A-Z2-7]{55}$/.test(value)) {
    invalid('intentId must be a safe identifier of at most 128 characters.');
  }
  return value;
}

function assertErrorCode(value: unknown): string {
  if (typeof value !== 'string') invalid('errorCode must be a string.');
  const normalized = value.trim().toUpperCase();
  if (!ERROR_CODE_PATTERN.test(normalized)) {
    invalid('errorCode must match [A-Z0-9_.-] and be at most 64 characters.');
  }
  return normalized;
}

function sanitizeCanonicalErrorCode(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const normalized = value.trim().toUpperCase();
  return ERROR_CODE_PATTERN.test(normalized) ? normalized : fallback;
}

function cloneSafeAttempt(attempt: TransactionAttempt): TransactionAttempt {
  return {
    version: ATTEMPT_RECORD_VERSION,
    intentId: attempt.intentId,
    provider: attempt.provider,
    signerAddress: attempt.signerAddress,
    networkPassphrase: attempt.networkPassphrase,
    asset: attempt.asset,
    canonicalHash: attempt.canonicalHash,
    status: attempt.status,
    attempts: attempt.attempts,
    createdAt: attempt.createdAt,
    updatedAt: attempt.updatedAt,
    transactionHash: attempt.transactionHash,
    ledger: attempt.ledger,
    errorCode: attempt.errorCode,
    stale: attempt.stale,
  };
}

function parseStoredAttempt(raw: string): TransactionAttempt | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (parsed.version !== ATTEMPT_RECORD_VERSION) return null;
    if (typeof parsed.intentId !== 'string' || !INTENT_ID_PATTERN.test(parsed.intentId)) {
      return null;
    }
    if (!isWalletProviderId(parsed.provider)) return null;
    if (typeof parsed.signerAddress !== 'string' || !SIGNER_PATTERN.test(parsed.signerAddress)) {
      return null;
    }
    if (typeof parsed.networkPassphrase !== 'string' || parsed.networkPassphrase.length === 0) {
      return null;
    }
    if (typeof parsed.asset !== 'string' || !ASSET_PATTERN.test(parsed.asset)) return null;
    if (typeof parsed.canonicalHash !== 'string' || !HASH_PATTERN.test(parsed.canonicalHash)) {
      return null;
    }
    if (
      typeof parsed.status !== 'string' ||
      !ALLOWED_STATUSES.includes(parsed.status as AttemptStatus)
    ) {
      return null;
    }
    if (!Number.isSafeInteger(parsed.attempts) || (parsed.attempts as number) < 0) return null;
    if (!Number.isSafeInteger(parsed.createdAt) || (parsed.createdAt as number) <= 0) return null;
    if (!Number.isSafeInteger(parsed.updatedAt) || (parsed.updatedAt as number) <= 0) return null;
    if (
      parsed.transactionHash !== null &&
      (typeof parsed.transactionHash !== 'string' || !HASH_PATTERN.test(parsed.transactionHash))
    ) {
      return null;
    }
    if (
      parsed.ledger !== null &&
      (!Number.isSafeInteger(parsed.ledger) || (parsed.ledger as number) <= 0)
    ) {
      return null;
    }
    if (
      parsed.errorCode !== null &&
      (typeof parsed.errorCode !== 'string' || !ERROR_CODE_PATTERN.test(parsed.errorCode))
    ) {
      return null;
    }
    if (typeof parsed.stale !== 'boolean') return null;

    return {
      version: ATTEMPT_RECORD_VERSION,
      intentId: parsed.intentId,
      provider: parsed.provider,
      signerAddress: parsed.signerAddress,
      networkPassphrase: parsed.networkPassphrase,
      asset: parsed.asset,
      canonicalHash: parsed.canonicalHash,
      status: parsed.status as AttemptStatus,
      attempts: parsed.attempts as number,
      createdAt: parsed.createdAt as number,
      updatedAt: parsed.updatedAt as number,
      transactionHash: parsed.transactionHash as string | null,
      ledger: parsed.ledger as number | null,
      errorCode: parsed.errorCode as string | null,
      stale: parsed.stale,
    };
  } catch {
    return null;
  }
}

/**
 * Owns the persistent attempt state machine. Every transition validates its
 * predecessor and fails closed instead of guessing.
 */
export class TransactionAttemptTracker {
  private readonly persistence: AttemptPersistence;
  private readonly supportedNetworks: ReadonlySet<string>;
  private readonly supportedAssets: ReadonlySet<string>;
  private readonly now: () => number;
  private readonly staleAfterMs: number;

  constructor(persistence: AttemptPersistence, policy: AttemptTrackerPolicy) {
    if (!persistence) invalid('Attempt persistence is required.');
    if (!policy || !Array.isArray(policy.supportedNetworkPassphrases) || policy.supportedNetworkPassphrases.length === 0) {
      invalid('At least one supported network passphrase is required.');
    }
    if (!Array.isArray(policy.supportedAssets) || policy.supportedAssets.length === 0) {
      invalid('At least one supported asset is required.');
    }
    if (policy.supportedNetworkPassphrases.some((value) => typeof value !== 'string' || value.length === 0)) {
      invalid('Supported network passphrases must be non-empty strings.');
    }
    if (policy.supportedAssets.some((value) => typeof value !== 'string' || !ASSET_PATTERN.test(value))) {
      invalid('Supported assets must use the canonical asset identifier format.');
    }
    const staleAfterMs = policy.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
    if (!Number.isFinite(staleAfterMs) || staleAfterMs <= 0) {
      invalid('staleAfterMs must be a positive number.');
    }

    this.persistence = persistence;
    this.supportedNetworks = new Set(policy.supportedNetworkPassphrases);
    this.supportedAssets = new Set(policy.supportedAssets);
    this.now = policy.now ?? Date.now;
    this.staleAfterMs = staleAfterMs;
  }

  async getAttempt(intentId: string): Promise<TransactionAttempt | null> {
    return this.persistence.load(assertIntentId(intentId));
  }

  async listAttempts(): Promise<TransactionAttempt[]> {
    return this.persistence.list();
  }

  async startAttempt(input: StartAttemptInput): Promise<TransactionAttempt> {
    if (!input || typeof input !== 'object') invalid('Attempt input is required.');
    const intentId = assertIntentId(input.intentId);
    if (!isWalletProviderId(input.provider) || !WALLET_PROVIDERS[input.provider]) {
      throw new AttemptLifecycleError(
        'UNSUPPORTED_PROVIDER',
        'The wallet provider is not supported for payment attempts.',
      );
    }
    if (!getWalletCapabilities(input.provider).transaction) {
      throw new AttemptLifecycleError(
        'UNSUPPORTED_PROVIDER',
        'The wallet provider cannot sign payment transactions.',
      );
    }
    if (typeof input.signerAddress !== 'string' || !SIGNER_PATTERN.test(input.signerAddress)) {
      invalid('signerAddress must be a valid Stellar G account address.');
    }
    if (!this.supportedNetworks.has(input.networkPassphrase)) {
      throw new AttemptLifecycleError(
        'UNSUPPORTED_NETWORK',
        'This network is not supported for payment attempts.',
        { network: typeof input.networkPassphrase === 'string' ? input.networkPassphrase : null },
      );
    }
    if (!this.supportedAssets.has(input.asset)) {
      throw new AttemptLifecycleError(
        'UNSUPPORTED_ASSET',
        'This asset is not supported for payment attempts.',
        { asset: typeof input.asset === 'string' ? input.asset : null },
      );
    }
    const displayed = assertHash(input.displayedIntentHash, 'displayedIntentHash');
    const prepared = assertHash(input.preparedIntentHash, 'preparedIntentHash');
    if (displayed !== prepared) {
      throw new AttemptLifecycleError(
        'INTENT_MISMATCH',
        'The prepared transaction does not match the intent shown to the user.',
        { expectedHash: displayed, actualHash: prepared },
      );
    }

    const existing = await this.persistence.load(intentId);
    if (existing) {
      const sameIntent =
        existing.provider === input.provider &&
        existing.signerAddress === input.signerAddress &&
        existing.networkPassphrase === input.networkPassphrase &&
        existing.asset === input.asset &&
        existing.canonicalHash === displayed;
      if (!sameIntent) {
        throw new AttemptLifecycleError(
          'STALE_ATTEMPT',
          'This intent id is already bound to a different transaction intent.',
          { intentId, expectedHash: existing.canonicalHash, actualHash: displayed },
        );
      }
      return existing;
    }

    const timestamp = this.now();
    const attempt: TransactionAttempt = {
      version: ATTEMPT_RECORD_VERSION,
      intentId,
      provider: input.provider,
      signerAddress: input.signerAddress,
      networkPassphrase: input.networkPassphrase,
      asset: input.asset,
      canonicalHash: displayed,
      status: 'prepared',
      attempts: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
      transactionHash: null,
      ledger: null,
      errorCode: null,
      stale: false,
    };
    await this.persistence.save(attempt);
    return attempt;
  }

  async beginSigning(intentId: string): Promise<TransactionAttempt> {
    const attempt = await this.requireAttempt(intentId);
    if (attempt.status !== 'prepared') {
      throw this.invalidTransition(attempt, 'beginSigning');
    }
    return this.saveNext(attempt, { status: 'signing', errorCode: null });
  }

  /**
   * Starts the single submission for this attempt. A second call while the
   * first is submitting fails with DUPLICATE_SUBMISSION instead of paying twice.
   */
  async beginSubmission(intentId: string): Promise<TransactionAttempt> {
    const attempt = await this.requireAttempt(intentId);
    if (attempt.status === 'submitting') {
      throw new AttemptLifecycleError(
        'DUPLICATE_SUBMISSION',
        'A submission for this intent is already in progress.',
        { intentId: attempt.intentId, attempts: attempt.attempts },
      );
    }
    if (attempt.status !== 'signing') {
      throw this.invalidTransition(attempt, 'beginSubmission');
    }
    return this.saveNext(attempt, {
      status: 'submitting',
      attempts: attempt.attempts + 1,
      errorCode: null,
    });
  }

  async markConfirmed(
    intentId: string,
    confirmed: { transactionHash: string; ledger: number },
  ): Promise<TransactionAttempt> {
    const attempt = await this.requireAttempt(intentId);
    const transactionHash = assertHash(confirmed?.transactionHash, 'transactionHash');
    if (!Number.isSafeInteger(confirmed?.ledger) || confirmed.ledger <= 0) {
      invalid('ledger must be a positive integer.');
    }
    if (attempt.status === 'confirmed') {
      if (attempt.transactionHash === transactionHash && attempt.ledger === confirmed.ledger) {
        return attempt;
      }
      throw new AttemptLifecycleError(
        'STALE_ATTEMPT',
        'This attempt is already confirmed with a different transaction.',
        { intentId: attempt.intentId },
      );
    }
    if (!['signing', 'submitting', 'unknown'].includes(attempt.status)) {
      throw this.invalidTransition(attempt, 'markConfirmed');
    }
    if (attempt.transactionHash && attempt.transactionHash !== transactionHash) {
      throw new AttemptLifecycleError(
        'STALE_ATTEMPT',
        'The confirmed transaction hash does not match the recorded attempt.',
        { intentId: attempt.intentId, expectedHash: attempt.transactionHash, actualHash: transactionHash },
      );
    }
    return this.saveNext(attempt, {
      status: 'confirmed',
      transactionHash,
      ledger: confirmed.ledger,
      errorCode: null,
      stale: false,
    });
  }

  async markFailed(intentId: string, errorCode: string): Promise<TransactionAttempt> {
    const attempt = await this.requireAttempt(intentId);
    const code = assertErrorCode(errorCode);
    if (attempt.status === 'failed') return attempt;
    if (!['prepared', 'signing', 'submitting', 'unknown'].includes(attempt.status)) {
      throw this.invalidTransition(attempt, 'markFailed');
    }
    return this.saveNext(attempt, { status: 'failed', errorCode: code, stale: false });
  }

  async markUnknown(intentId: string, errorCode: string): Promise<TransactionAttempt> {
    const attempt = await this.requireAttempt(intentId);
    const code = assertErrorCode(errorCode);
    if (attempt.status === 'unknown') {
      return attempt.errorCode === code ? attempt : this.saveNext(attempt, { errorCode: code });
    }
    if (!['signing', 'submitting'].includes(attempt.status)) {
      throw this.invalidTransition(attempt, 'markUnknown');
    }
    return this.saveNext(attempt, { status: 'unknown', errorCode: code });
  }

  /**
   * Explicit user retry only. It is permitted after a defensively failed attempt
   * that never produced a transaction hash, and requires a fresh canonical
   * intent hash matching the newly displayed intent.
   */
  async prepareRetry(
    intentId: string,
    input: { displayedIntentHash: string; preparedIntentHash: string },
  ): Promise<TransactionAttempt> {
    const attempt = await this.requireAttempt(intentId);
    const displayed = assertHash(input?.displayedIntentHash, 'displayedIntentHash');
    const prepared = assertHash(input?.preparedIntentHash, 'preparedIntentHash');
    if (displayed !== prepared) {
      throw new AttemptLifecycleError(
        'INTENT_MISMATCH',
        'The prepared transaction does not match the intent shown to the user.',
        { expectedHash: displayed, actualHash: prepared },
      );
    }
    if (attempt.status !== 'failed' || attempt.transactionHash !== null) {
      throw new AttemptLifecycleError(
        'INVALID_TRANSITION',
        'Only a failed attempt with no transaction hash can be prepared for retry.',
        { intentId: attempt.intentId, status: attempt.status },
      );
    }
    return this.saveNext(attempt, {
      status: 'prepared',
      canonicalHash: displayed,
      errorCode: null,
      stale: false,
    });
  }

  /**
   * Resumes one attempt using only a read-only canonical status check.
   * It never calls signing or submission.
   */
  async resumeAttempt(
    intentId: string,
    checkCanonicalStatus: CanonicalAttemptStatusChecker,
  ): Promise<ResumeAttemptResult> {
    if (typeof checkCanonicalStatus !== 'function') {
      invalid('A read-only canonical status checker is required.');
    }
    const attempt = await this.requireAttempt(intentId);
    if (attempt.status === 'confirmed' || attempt.status === 'failed') {
      return { attempt, canonical: null, resumed: false, stale: false };
    }

    const timestamp = this.now();
    const stale = timestamp - attempt.updatedAt > this.staleAfterMs;
    let canonical: CanonicalAttemptStatus;
    try {
      canonical = await checkCanonicalStatus(attempt);
    } catch {
      const nextStatus = attempt.status === 'prepared' || attempt.status === 'signing'
        ? attempt.status
        : 'unknown';
      const updated = await this.saveNext(attempt, {
        status: nextStatus,
        errorCode: 'STATUS_UNAVAILABLE',
        stale: true,
      });
      return { attempt: updated, canonical: null, resumed: false, stale: true };
    }

    if (
      !canonical ||
      typeof canonical !== 'object' ||
      !['confirmed', 'failed', 'pending', 'not_found'].includes(canonical.status)
    ) {
      const updated = await this.saveNext(attempt, {
        status: 'unknown',
        errorCode: 'MALFORMED_CANONICAL_STATUS',
        stale: true,
      });
      return { attempt: updated, canonical: null, resumed: false, stale: true };
    }

    if (canonical.status === 'confirmed') {
      const validHash =
        typeof canonical.transactionHash === 'string' &&
        HASH_PATTERN.test(canonical.transactionHash);
      const validLedger =
        typeof canonical.ledger === 'number' &&
        Number.isSafeInteger(canonical.ledger) &&
        canonical.ledger > 0;
      if (!validHash || !validLedger) {
        const updated = await this.saveNext(attempt, {
          status: 'unknown',
          errorCode: 'MALFORMED_CANONICAL_STATUS',
          stale: true,
        });
        return { attempt: updated, canonical: null, resumed: false, stale: true };
      }
      if (attempt.transactionHash && attempt.transactionHash !== canonical.transactionHash) {
        const updated = await this.saveNext(attempt, {
          status: 'unknown',
          errorCode: 'CANONICAL_CONFLICT',
          stale: true,
        });
        return {
          attempt: updated,
          canonical: {
            status: 'confirmed',
            transactionHash: canonical.transactionHash,
            ledger: canonical.ledger,
          },
          resumed: true,
          stale: true,
        };
      }
      const updated = await this.saveNext(attempt, {
        status: 'confirmed',
        transactionHash: canonical.transactionHash,
        ledger: canonical.ledger,
        errorCode: null,
        stale: false,
      });
      return { attempt: updated, canonical, resumed: true, stale: false };
    }

    if (canonical.status === 'failed') {
      const updated = await this.saveNext(attempt, {
        status: 'failed',
        errorCode: sanitizeCanonicalErrorCode(canonical.errorCode, 'CANONICAL_FAILED'),
        stale: false,
      });
      return { attempt: updated, canonical, resumed: true, stale: false };
    }

    if (canonical.status === 'pending') {
      const updated = await this.saveNext(attempt, {
        status: 'submitting',
        attempts: Math.max(attempt.attempts, 1),
        errorCode: null,
        stale: false,
      });
      return { attempt: updated, canonical, resumed: true, stale: false };
    }

    // canonical.status === 'not_found'
    if (attempt.status === 'prepared' || attempt.status === 'signing') {
      const updated = await this.saveNext(attempt, {
        status: 'failed',
        errorCode: 'NOT_SUBMITTED',
        stale: false,
      });
      return { attempt: updated, canonical, resumed: true, stale: false };
    }
    const updated = await this.saveNext(attempt, {
      status: 'unknown',
      errorCode: 'CANONICAL_STATUS_MISSING',
      stale,
    });
    return { attempt: updated, canonical, resumed: true, stale };
  }

  /** Checks every unresolved persisted attempt, never submitting a payment. */
  async resumeAll(checkCanonicalStatus: CanonicalAttemptStatusChecker): Promise<ResumeAttemptResult[]> {
    const attempts = await this.persistence.list();
    const results: ResumeAttemptResult[] = [];
    for (const attempt of attempts) {
      const result = await this.resumeAttempt(attempt.intentId, checkCanonicalStatus);
      if (result.resumed || result.attempt.status !== attempt.status) results.push(result);
    }
    return results;
  }

  private async requireAttempt(intentId: string): Promise<TransactionAttempt> {
    const id = assertIntentId(intentId);
    const attempt = await this.persistence.load(id);
    if (!attempt) {
      throw new AttemptLifecycleError('ATTEMPT_NOT_FOUND', 'No payment attempt exists for this intent.', {
        intentId: id,
      });
    }
    return attempt;
  }

  private invalidTransition(attempt: TransactionAttempt, operation: string): AttemptLifecycleError {
    return new AttemptLifecycleError(
      'INVALID_TRANSITION',
      `Cannot ${operation} while the attempt is ${attempt.status}.`,
      { intentId: attempt.intentId, status: attempt.status },
    );
  }

  private async saveNext(
    attempt: TransactionAttempt,
    patch: Partial<Pick<
      TransactionAttempt,
      'status' | 'attempts' | 'canonicalHash' | 'transactionHash' | 'ledger' | 'errorCode' | 'stale'
    >>,
  ): Promise<TransactionAttempt> {
    const next: TransactionAttempt = cloneSafeAttempt({
      ...attempt,
      ...patch,
      updatedAt: this.now(),
    });
    await this.persistence.save(next);
    return next;
  }
}
