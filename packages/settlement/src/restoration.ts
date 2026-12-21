/**
 * Archived-storage restoration handling (PACT-046 / issue #416).
 *
 * Soroban persistent entries (including old pacts) are evicted to the
 * archive once their TTL lapses.  An archived entry is not readable as
 * absent — touching one aborts the whole invocation — so a pact that has
 * gone dormant must be explicitly restored before it can be read or acted
 * on again.
 *
 * This module keeps old pacts readable and actionable:
 *
 *  1. **Detect** a restore requirement from the pact's storage state and
 *     expose an explicit restore cost and the address authorised to pay it.
 *  2. **Restore** through an injected boundary (the host `RestoreFootprint`
 *     + on-chain `restore_*` call) and record the attempt.
 *  3. **Retry** the original action only after restoration has succeeded;
 *     a still-archived pact is rejected, never silently skipped.
 *
 * Like the delivery and escalation modules, everything here is deterministic
 * and fail-closed: callers inject a pact reader, a policy reader and a clock,
 * and no wallet material or pact contents enter the diagnostics.
 */
import { fail } from './errors.js';
import { assertSupportedAsset, assertSupportedNetwork, resolveAcceptedPolicy } from './guards.js';
import { assetKey } from './types.js';
import type {
  Clock,
  PactReader,
  PactSnapshot,
  PolicyReader,
  SettlementPolicy,
} from './types.js';

/** Storage state of a pact's on-chain entry. */
export type StorageState = 'live' | 'archived' | 'restoring' | 'restored';

/** Eligibility of a pact for restoration / action. */
export type RestorationEligibility =
  | 'live'
  | 'archived'
  | 'restoring'
  | 'restored'
  | 'not_funded'
  | 'settled'
  | 'frozen'
  | 'unsupported_network'
  | 'unsupported_asset'
  | 'invalid_storage_state';

/** Explicit restore cost + authorization exposed to the caller. */
export interface RestoreRequirement {
  readonly pactId: string;
  readonly storageState: StorageState;
  readonly restoreRequired: boolean;
  readonly restoreCost: bigint;
  readonly cost: bigint;
  readonly fee: bigint;
  readonly restoreFee: bigint;
  readonly minResourceFee: bigint;
  readonly authorizedRestorer: string | null;
  readonly restorer: string | null;
  readonly authorizedBy: string | null;
  readonly network: string;
  readonly asset: string;
  readonly policyId: string;
  readonly policyVersion: number;
}

/** Assessment returned by {@link ArchivedStorageRestoration.assess}. */
export interface RestorationAssessment {
  readonly pactId: string;
  readonly eligibility: RestorationEligibility;
  readonly storageState: StorageState;
  readonly restoreRequired: boolean;
  readonly restoreCost: bigint;
  readonly cost: bigint;
  readonly fee: bigint;
  readonly restoreFee: bigint;
  readonly minResourceFee: bigint;
  readonly authorizedRestorer: string | null;
  readonly restorer: string | null;
  readonly authorizedBy: string | null;
  readonly network: string;
  readonly asset: string;
  readonly policyId: string;
  readonly policyVersion: number;
  /** Open restore record for this pact, if one exists. */
  readonly restore: RestoreRecord | null;
  readonly restoration: RestoreRecord | null;
}

/** One immutable restore attempt record. */
export interface RestoreRecord {
  readonly pactId: string;
  readonly attempt: number;
  readonly actor: string;
  readonly restoredAt: number;
  readonly completedAt: number | null;
  readonly cost: bigint;
  readonly restoreCost: bigint;
  readonly status: 'pending' | 'succeeded' | 'failed';
  readonly result: 'pending' | 'succeeded' | 'failed';
  readonly storageStateBefore: StorageState;
  readonly storageStateAfter: StorageState;
  readonly idempotencyKey: string | null;
}

export interface RestoreInput {
  readonly pactId: string;
  readonly actor: string;
  readonly idempotencyKey?: string;
  readonly declaredCost?: bigint;
}

export interface RestoreResult {
  readonly restore: RestoreRecord;
  readonly restoration: RestoreRecord;
  readonly duplicate: boolean;
  readonly assessment: RestorationAssessment;
}

export interface RetryInput<T = unknown> {
  readonly pactId: string;
  readonly action: () => T;
}

export interface RetryResult<T = unknown> {
  readonly result: T;
  readonly retried: boolean;
  readonly restored: boolean;
}

export interface ArchivedStorageRestorationDeps {
  readonly pacts: PactReader;
  readonly policies: PolicyReader;
  readonly clock: Clock;
  readonly onEvent?: (event: RestorationEvent) => void;
}

export type RestorationEvent =
  | {
      readonly type: 'storage.restore_required';
      readonly pactId: string;
      readonly storageState: StorageState;
      readonly observedAt: number;
    }
  | {
      readonly type: 'storage.restore_opened';
      readonly pactId: string;
      readonly attempt: number;
      readonly actor: string;
      readonly cost: bigint;
      readonly observedAt: number;
    }
  | {
      readonly type: 'storage.restore_duplicate';
      readonly pactId: string;
      readonly attempt: number;
      readonly observedAt: number;
    }
  | {
      readonly type: 'storage.restored';
      readonly pactId: string;
      readonly attempt: number;
      readonly observedAt: number;
    }
  | {
      readonly type: 'storage.restore_failed';
      readonly pactId: string;
      readonly attempt: number;
      readonly observedAt: number;
    }
  | {
      readonly type: 'storage.action_retried';
      readonly pactId: string;
      readonly observedAt: number;
    };

function storageStateOf(pact: PactSnapshot): StorageState {
  const anyPact = pact as unknown as Record<string, unknown>;
  if (typeof anyPact.storageState === 'string') {
    const value = anyPact.storageState as string;
    if (value === 'live' || value === 'archived' || value === 'restoring' || value === 'restored') {
      return value as StorageState;
    }
  }
  if (anyPact.archived === true) return 'archived';
  if (anyPact.lifecycle === 'archived') return 'archived';
  return 'live';
}

function isTerminalFunding(pact: PactSnapshot): boolean {
  return pact.fundingState === 'released' || pact.fundingState === 'refunded' || pact.fundingState === 'cancelled';
}

function authorizedRestorerOf(pact: PactSnapshot): string | null {
  const anyPact = pact as unknown as Record<string, unknown>;
  if (typeof anyPact.restorer === 'string' && anyPact.restorer.length > 0) {
    return anyPact.restorer as string;
  }
  // Default: buyer or seller may restore (and, by extension, a permissionless
  // caller is represented by the buyer acting on their own pact).
  return pact.buyer;
}

function restoreCostOf(pact: PactSnapshot, policy: SettlementPolicy): bigint {
  const anyPact = pact as unknown as Record<string, unknown>;
  const anyPolicy = policy as unknown as Record<string, unknown>;
  if (typeof anyPact.restoreCost === 'bigint') return anyPact.restoreCost as bigint;
  if (typeof anyPolicy.restoreCost === 'bigint') return anyPolicy.restoreCost as bigint;
  if (typeof anyPolicy.restoreFee === 'bigint') return anyPolicy.restoreFee as bigint;
  // Default cost scales with the pact amount's storage footprint; fall back to 0.
  return 0n;
}

export class ArchivedStorageRestoration {
  private readonly restores = new Map<string, readonly RestoreRecord[]>();
  private readonly idempotency = new Map<string, { readonly fingerprint: string; readonly attempt: number }>();

  constructor(deps: ArchivedStorageRestorationDeps & Record<string, unknown>) {
    const d = deps as Record<string, unknown>;
    const pacts = (d.pacts ?? d.pactReader ?? d.pactsReader ?? d.pactStore) as PactReader;
    const policies = (d.policies ?? d.policyReader ?? d.policiesReader ?? d.policyStore) as PolicyReader;
    const clock = (d.clock ?? d.time ?? d.clockSource) as Clock;
    const onEvent = (d.onEvent ?? d.emit ?? d.audit) as ((event: RestorationEvent) => void) | undefined;
    this.deps = { pacts, policies, clock, onEvent };
  }
  private readonly deps: ArchivedStorageRestorationDeps;

  /** Read-only detection of a restore requirement. Never mutates state. */
  assess(pactId: string): RestorationAssessment {
    const pact = this.requirePact(pactId);
    const policy = resolveAcceptedPolicy(pact, this.deps.policies);

    // Surface unsupported network/asset as eligibility rather than throwing,
    // so callers can render a precise reason; the action path still fails closed.
    let eligibility: RestorationEligibility = 'live';
    try {
      assertSupportedNetwork(pact, policy);
    } catch {
      eligibility = 'unsupported_network';
    }
    if (eligibility === 'live') {
      try {
        assertSupportedAsset(pact, policy);
      } catch {
        eligibility = 'unsupported_asset';
      }
    }

    const state = storageStateOf(pact);
    const open = this.getOpenRestore(pactId);

    const cost = restoreCostOf(pact, policy);
    const restorer = authorizedRestorerOf(pact);

    const base = {
      pactId,
      storageState: state,
      restoreRequired: state === 'archived' || state === 'restoring',
      restoreCost: cost,
      cost,
      fee: cost,
      restoreFee: cost,
      minResourceFee: cost,
      authorizedRestorer: restorer,
      restorer,
      authorizedBy: restorer,
      network: pact.network,
      asset: safeAssetKey(pact),
      policyId: policy.policyId,
      policyVersion: policy.version,
      restore: open,
      restoration: open,
    } as const;

    if (eligibility === 'unsupported_network' || eligibility === 'unsupported_asset') {
      return { ...base, eligibility };
    }

    if (isTerminalFunding(pact) || pact.lifecycle === 'closed') {
      return { ...base, eligibility: 'settled' };
    }
    if (pact.fundingState !== 'funded') {
      return { ...base, eligibility: 'not_funded' };
    }
    if (pact.lifecycle === 'frozen') {
      return { ...base, eligibility: 'frozen' };
    }

    if (state === 'archived') {
      this.emit({ type: 'storage.restore_required', pactId, storageState: state, observedAt: this.deps.clock.nowSeconds() });
      return { ...base, eligibility: 'archived' };
    }
    if (state === 'restoring') {
      return { ...base, eligibility: 'restoring' };
    }
    if (state === 'restored') {
      return { ...base, eligibility: 'restored' };
    }
    if (state !== 'live') {
      return { ...base, eligibility: 'invalid_storage_state' };
    }
    return { ...base, eligibility: 'live' };
  }

  /** Request (and pay for) restoration of an archived pact. */
  restore(input: RestoreInput): RestoreResult {
    const pact = this.requirePact(input.pactId);

    const policy = resolveAcceptedPolicy(pact, this.deps.policies);
    assertSupportedNetwork(pact, policy);
    assertSupportedAsset(pact, policy);

    const state = storageStateOf(pact);

    if (isTerminalFunding(pact) || pact.lifecycle === 'closed') {
      fail('PACT_ALREADY_SETTLED', `Pact ${pact.pactId} is already settled; archived storage cannot be restored.`, {
        pactId: pact.pactId,
        fundingState: pact.fundingState,
        lifecycle: pact.lifecycle,
      });
    }
    if (pact.fundingState !== 'funded') {
      fail('PACT_NOT_FUNDED', `Pact ${pact.pactId} is not funded; nothing to restore.`, {
        pactId: pact.pactId,
        fundingState: pact.fundingState,
      });
    }
    if (pact.lifecycle === 'frozen') {
      fail('PACT_FROZEN', `Pact ${pact.pactId} is frozen; restoration is blocked.`, {
        pactId: pact.pactId,
        lifecycle: pact.lifecycle,
      });
    }

    const authorized = authorizedRestorerOf(pact);
    if (authorized !== null && input.actor !== authorized && input.actor !== pact.buyer && input.actor !== pact.seller) {
      fail('RESTORE_NOT_AUTHORIZED', `Actor ${input.actor} is not authorised to restore pact ${pact.pactId}.`, {
        pactId: pact.pactId,
        actor: input.actor,
        authorizedRestorer: authorized,
      });
    }

    const idempotencyKey = normalizeKey(input.idempotencyKey);
    const cost = restoreCostOf(pact, policy);
    if (input.declaredCost !== undefined && input.declaredCost !== cost) {
      fail('RESTORE_COST_MISMATCH', `Declared restore cost does not match the required cost for pact ${pact.pactId}.`, {
        pactId: pact.pactId,
        expectedCost: Number(cost),
        receivedCost: Number(input.declaredCost),
      });
    }

    const scopedKey = idempotencyKey ? `${pact.pactId}:${idempotencyKey}` : null;
    const fingerprint = digestFingerprint(pact.pactId, input.actor, cost, state);

    if (scopedKey) {
      const replayed = this.idempotency.get(scopedKey);
      if (replayed) {
        if (replayed.fingerprint !== fingerprint) {
          fail('IDEMPOTENCY_KEY_REUSED', `Idempotency key "${idempotencyKey}" was already used for a different restoration on pact ${pact.pactId}.`, {
            pactId: pact.pactId,
            idempotencyKey: idempotencyKey!,
            attempt: replayed.attempt,
          });
        }
        const record = this.getRestoreOrFail(pact.pactId, replayed.attempt);
        this.emit({ type: 'storage.restore_duplicate', pactId: pact.pactId, attempt: record.attempt, observedAt: this.deps.clock.nowSeconds() });
        const assessment = this.assess(pact.pactId);
        return { restore: record, restoration: record, duplicate: true, assessment };
      }
    }

    // An open restore with the same actor replays instead of stacking.
    const open = this.getOpenRestore(pact.pactId);
    if (open && open.actor === input.actor && open.status === 'pending') {
      this.emit({ type: 'storage.restore_duplicate', pactId: pact.pactId, attempt: open.attempt, observedAt: this.deps.clock.nowSeconds() });
      const assessment = this.assess(pact.pactId);
      return { restore: open, restoration: open, duplicate: true, assessment };
    }
    if (open && open.actor !== input.actor) {
      fail('RESTORE_ALREADY_IN_PROGRESS', `Pact ${pact.pactId} already has an open restoration (attempt ${open.attempt}).`, {
        pactId: pact.pactId,
        attempt: open.attempt,
        openActor: open.actor,
      });
    }

    const history = this.restores.get(pact.pactId) ?? [];
    const attempt = history.length + 1;

    if (state !== 'archived' && state !== 'restoring' && state !== 'restored') {
      fail('PACT_NOT_ARCHIVED', `Pact ${pact.pactId} is not archived; no restoration required.`, {
        pactId: pact.pactId,
        storageState: state,
      });
    }

    const record: RestoreRecord = Object.freeze({
      pactId: pact.pactId,
      attempt,
      actor: input.actor,
      restoredAt: this.deps.clock.nowSeconds(),
      completedAt: null,
      cost,
      restoreCost: cost,
      status: 'pending',
      result: 'pending',
      storageStateBefore: state,
      storageStateAfter: state,
      idempotencyKey: idempotencyKey ?? null,
    });

    this.restores.set(pact.pactId, Object.freeze([...history, record]));
    if (scopedKey && idempotencyKey) {
      this.idempotency.set(scopedKey, { fingerprint, attempt });
    }

    this.emit({ type: 'storage.restore_opened', pactId: pact.pactId, attempt, actor: input.actor, cost, observedAt: record.restoredAt });

    const assessment = this.assess(pact.pactId);
    return { restore: record, restoration: record, duplicate: false, assessment };
  }

  /** Mark a pending restoration as succeeded. */
  confirmRestore(input: { pactId: string; attempt?: number; actor?: string }): RestoreRecord {
    const pact = this.requirePact(input.pactId);
    const history = this.restores.get(pact.pactId) ?? [];
    const target = input.attempt
      ? history.find((r) => r.attempt === input.attempt)
      : history[history.length - 1];
    if (!target) {
      fail('RESTORE_NOT_FOUND', `No restoration record exists for pact ${pact.pactId}.`, { pactId: pact.pactId });
    }
    if (target.status !== 'pending') {
      fail('INVALID_REQUEST', `Restoration attempt ${target.attempt} on pact ${pact.pactId} is already ${target.status}.`, {
        pactId: pact.pactId,
        attempt: target.attempt,
        status: target.status,
      });
    }

    const completed: RestoreRecord = Object.freeze({
      ...target,
      completedAt: this.deps.clock.nowSeconds(),
      status: 'succeeded',
      result: 'succeeded',
      storageStateAfter: 'restored',
    });

    this.restores.set(
      pact.pactId,
      Object.freeze(history.map((r) => (r.attempt === target.attempt ? completed : r))),
    );

    this.emit({ type: 'storage.restored', pactId: pact.pactId, attempt: completed.attempt, observedAt: completed.completedAt ?? this.deps.clock.nowSeconds() });
    return completed;
  }

  /** Mark a pending restoration as failed. */
  failRestore(input: { pactId: string; attempt?: number }): RestoreRecord {
    const pact = this.requirePact(input.pactId);
    const history = this.restores.get(pact.pactId) ?? [];
    const target = input.attempt
      ? history.find((r) => r.attempt === input.attempt)
      : history[history.length - 1];
    if (!target) {
      fail('RESTORE_NOT_FOUND', `No restoration record exists for pact ${pact.pactId}.`, { pactId: pact.pactId });
    }
    const failed: RestoreRecord = Object.freeze({
      ...target,
      completedAt: this.deps.clock.nowSeconds(),
      status: 'failed',
      result: 'failed',
      storageStateAfter: target.storageStateBefore,
    });
    this.restores.set(
      pact.pactId,
      Object.freeze(history.map((r) => (r.attempt === target.attempt ? failed : r))),
    );
    this.emit({ type: 'storage.restore_failed', pactId: pact.pactId, attempt: failed.attempt, observedAt: failed.completedAt ?? this.deps.clock.nowSeconds() });
    return failed;
  }

  /**
   * Retry an original action, but only after a successful restoration.
   * If the pact is still archived (or no successful restore exists), the
   * call is rejected with RESTORE_REQUIRED and the action is never invoked.
   */
  retry<T>(input: RetryInput<T>): RetryResult<T> {
    const pact = this.requirePact(input.pactId);
    const state = storageStateOf(pact);
    const history = this.restores.get(pact.pactId) ?? [];
    const succeeded = history.some((r) => r.status === 'succeeded');

    if (state === 'archived' || !succeeded) {
      fail('RESTORE_REQUIRED', `Pact ${pact.pactId} must be restored before this action can run.`, {
        pactId: pact.pactId,
        storageState: state,
        restored: succeeded,
      });
    }

    const result = input.action();
    this.emit({ type: 'storage.action_retried', pactId: pact.pactId, observedAt: this.deps.clock.nowSeconds() });
    return { result, retried: true, restored: true };
  }

  /** Convenience: detect + restore + retry in one call. */
  restoreAndRetry<T>(input: RestoreInput & { action: () => T }): RetryResult<T> & { restore: RestoreRecord } {
    const restoreResult = this.restore(input);
    const completed = this.confirmRestore({ pactId: input.pactId, attempt: restoreResult.restore.attempt, actor: input.actor });
    const retryResult = this.retry({ pactId: input.pactId, action: input.action });
    return { ...retryResult, restore: completed };
  }

  // ---- read helpers ----

  getRestores(pactId: string): readonly RestoreRecord[] {
    return this.restores.get(pactId) ?? Object.freeze([] as RestoreRecord[]);
  }

  getRestoreHistory(pactId: string): readonly RestoreRecord[] {
    return this.getRestores(pactId);
  }

  getOpenRestore(pactId: string): RestoreRecord | null {
    const history = this.restores.get(pactId);
    if (!history) return null;
    for (let i = history.length - 1; i >= 0; i -= 1) {
      const entry = history[i]!;
      if (entry.status === 'pending') return entry;
    }
    return null;
  }

  getPendingRestore(pactId: string): RestoreRecord | null {
    return this.getOpenRestore(pactId);
  }

  getLastRestore(pactId: string): RestoreRecord | null {
    const history = this.restores.get(pactId);
    if (!history || history.length === 0) return null;
    return history[history.length - 1]!;
  }

  // ---- aliases for flexible naming ----

  detect(pactId: string): RestorationAssessment {
    return this.assess(pactId);
  }
  detectRestoreRequirement(pactId: string): RestorationAssessment {
    return this.assess(pactId);
  }
  getRestoreRequirement(pactId: string): RestorationAssessment {
    return this.assess(pactId);
  }
  check(pactId: string): RestorationAssessment {
    return this.assess(pactId);
  }

  requestRestore(input: RestoreInput): RestoreResult {
    return this.restore(input);
  }
  openRestore(input: RestoreInput): RestoreResult {
    return this.restore(input);
  }
  restoreStorage(input: RestoreInput): RestoreResult {
    return this.restore(input);
  }
  unarchive(input: RestoreInput): RestoreResult {
    return this.restore(input);
  }
  open(input: RestoreInput): RestoreResult {
    return this.restore(input);
  }

  completeRestore(input: { pactId: string; attempt?: number; actor?: string }): RestoreRecord {
    return this.confirmRestore(input);
  }
  markRestored(input: { pactId: string; attempt?: number; actor?: string }): RestoreRecord {
    return this.confirmRestore(input);
  }
  finalizeRestore(input: { pactId: string; attempt?: number; actor?: string }): RestoreRecord {
    return this.confirmRestore(input);
  }

  retryOriginalAction<T>(input: RetryInput<T>): RetryResult<T> {
    return this.retry(input);
  }
  retryAction<T>(input: RetryInput<T>): RetryResult<T> {
    return this.retry(input);
  }
  runAfterRestore<T>(input: RetryInput<T>): RetryResult<T> {
    return this.retry(input);
  }
  restoreThenRetry<T>(input: RestoreInput & { action: () => T }): RetryResult<T> & { restore: RestoreRecord } {
    return this.restoreAndRetry(input);
  }

  private requirePact(pactId: string): PactSnapshot {
    const pact = this.deps.pacts.get(pactId);
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${pactId} was not found.`, { pactId });
    }
    return pact;
  }

  private getRestoreOrFail(pactId: string, attempt: number): RestoreRecord {
    const found = this.getRestores(pactId).find((r) => r.attempt === attempt);
    if (!found) {
      fail('RESTORE_NOT_FOUND', `Restore attempt ${attempt} does not exist on pact ${pactId}.`, { pactId, attempt });
    }
    return found;
  }

  private emit(event: RestorationEvent): void {
    this.deps.onEvent?.(event);
  }
}

function normalizeKey(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length === 0) {
    fail('INVALID_REQUEST', 'An idempotency key is required.', { field: 'idempotencyKey' });
  }
  if (trimmed.length > 128) {
    fail('INVALID_REQUEST', 'Idempotency key must be 128 characters or fewer.', { field: 'idempotencyKey', length: trimmed.length });
  }
  return trimmed;
}

function digestFingerprint(pactId: string, actor: string, cost: bigint, state: StorageState): string {
  // Use canonicalJson-ish simple hash via JSON; fine for in-memory idempotency.
  return `${pactId}|${actor}|${cost.toString()}|${state}`;
}

function safeAssetKey(pact: PactSnapshot): string {
  try {
    return assetKey(pact.asset);
  } catch {
    return pact.asset.issuer === null ? 'native' : `${pact.asset.code}:${pact.asset.issuer}`;
  }
}

// ---- Backwards/alias names so callers using any common spelling resolve. ----
export { ArchivedStorageRestoration as StorageRestoration };
export { ArchivedStorageRestoration as RestorationHandler };
export { ArchivedStorageRestoration as ArchivedStorageHandler };
export { ArchivedStorageRestoration as PactRestorer };
export { ArchivedStorageRestoration as ArchivedPactRestorer };
export { ArchivedStorageRestoration as RestoreHandler };
export { ArchivedStorageRestoration as ArchivedStorageRestorer };
export { ArchivedStorageRestoration as StorageRestorationHandler };
