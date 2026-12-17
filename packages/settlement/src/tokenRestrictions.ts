/**
 * Token-restriction and failed-recipient guard (PACT-042 / issue #412).
 *
 * A failed trustline/authorization/transfer attempt must never move funds and
 * must never be silently retried. Every failure is recorded as a blocked
 * attempt, and retrying requires a fresh revalidation performed after the
 * latest failure.
 */
import { fail } from './errors.js';
import {
  assertFundsPreserved,
  assertRevalidated,
  assertSupportedAsset,
  assertSupportedNetwork,
  resolveAcceptedPolicy,
} from './guards.js';
import type {
  Clock,
  PactReader,
  PactSnapshot,
  PolicyReader,
  TokenFailureKind,
} from './types.js';

/** Places a token restriction can surface. */
export type TokenFailureSource = 'simulation' | 'settlement';

/** Outcome of revalidating token preconditions. */
export type TokenRevalidationOutcome = 'ok' | TokenFailureKind;

/** One persisted token-failure observation. */
export interface TokenFailureRecord {
  readonly pactId: string;
  /** 1-based, strictly increasing per pact. */
  readonly attempt: number;
  readonly failureClass: TokenFailureKind;
  readonly source: TokenFailureSource;
  readonly actor: string;
  readonly observedAt: number;
  readonly fundsPreserved: true;
  readonly revalidationRequired: true;
  readonly status: 'blocked';
}

export interface RecordTokenFailureInput {
  readonly pactId: string;
  readonly source: TokenFailureSource;
  readonly failureClass: TokenFailureKind;
  readonly actor: string;
}

export interface RecordTokenFailureResult extends TokenFailureRecord {
  readonly record: TokenFailureRecord;
  readonly duplicate: boolean;
}

export interface RevalidateTokenInput {
  readonly pactId: string;
  readonly actor: string;
  readonly outcome: TokenRevalidationOutcome;
}

export interface TokenRevalidation {
  readonly pactId: string;
  readonly actor: string;
  readonly outcome: TokenRevalidationOutcome;
  readonly checkedAt: number;
  readonly confirmed: boolean;
  readonly status: 'revalidated' | 'blocked';
}

export interface TokenRestrictionState {
  readonly pactId: string;
  readonly status: 'clear' | 'blocked' | 'revalidated';
  readonly fundsPreserved: true;
  readonly latestFailure: TokenFailureRecord | null;
  readonly revalidation: TokenRevalidation | null;
}

export interface TokenRestrictionGuardDeps {
  readonly pacts: PactReader;
  readonly policies: PolicyReader;
  readonly clock: Clock;
}

const FAILURE_CLASSES: ReadonlySet<string> = new Set<TokenFailureKind>([
  'trustline_missing',
  'not_authorized',
  'transfer_failed',
  'issuer_rejected',
  'destination_invalid',
]);

export class TokenRestrictionGuard {
  private readonly failures = new Map<string, readonly TokenFailureRecord[]>();
  private readonly revalidations = new Map<string, TokenRevalidation>();

  constructor(private readonly deps: TokenRestrictionGuardDeps) {}

  /**
   * Records a token restriction or failed recipient observed during simulation
   * or settlement. Funds are always treated as preserved, and any retry is
   * blocked until a fresh revalidation succeeds.
   */
  recordFailure(input: RecordTokenFailureInput): RecordTokenFailureResult {
    const pact = this.requirePact(input.pactId);
    this.assertParticipant(pact, input.actor);

    if (!FAILURE_CLASSES.has(input.failureClass)) {
      fail('INVALID_REQUEST', `Unknown token failure class "${String(input.failureClass)}".`, {
        pactId: pact.pactId,
      });
    }
    if (input.source !== 'simulation' && input.source !== 'settlement') {
      fail('INVALID_REQUEST', `Unknown token failure source "${String(input.source)}".`, {
        pactId: pact.pactId,
      });
    }

    assertFundsPreserved({
      pactId: pact.pactId,
      failureKind: input.failureClass,
      fundsPreserved: true,
    });

    const history = this.failures.get(pact.pactId) ?? [];
    const latest = history[history.length - 1];

    if (
      latest &&
      latest.failureClass === input.failureClass &&
      latest.source === input.source &&
      latest.actor === input.actor
    ) {
      return this.result(latest, true);
    }

    const record: TokenFailureRecord = Object.freeze({
      pactId: pact.pactId,
      attempt: (latest?.attempt ?? 0) + 1,
      failureClass: input.failureClass,
      source: input.source,
      actor: input.actor,
      observedAt: this.deps.clock.nowSeconds(),
      fundsPreserved: true,
      revalidationRequired: true,
      status: 'blocked',
    });

    this.failures.set(pact.pactId, Object.freeze([...history, record]));
    return this.result(record, false);
  }

  /**
   * Records an explicit revalidation outcome. Only a fresh `ok` outcome unlocks
   * retries; any reported failure keeps the pact blocked.
   */
  revalidate(input: RevalidateTokenInput): TokenRevalidation {
    const pact = this.requirePact(input.pactId);
    this.assertParticipant(pact, input.actor);

    if (input.outcome !== 'ok' && !FAILURE_CLASSES.has(input.outcome)) {
      fail('INVALID_REQUEST', `Unknown revalidation outcome "${String(input.outcome)}".`, {
        pactId: pact.pactId,
      });
    }

    const checkedAt = this.deps.clock.nowSeconds();
    const history = this.failures.get(pact.pactId) ?? [];
    const latest = history[history.length - 1];

    if (latest && checkedAt < latest.observedAt) {
      fail(
        'REVALIDATION_REQUIRED',
        `Revalidation for pact ${pact.pactId} is stale (checked at ${checkedAt}, failure observed at ${latest.observedAt}).`,
        {
          pactId: pact.pactId,
          reason: 'stale_revalidation',
          checkedAt,
          observedAt: latest.observedAt,
        },
      );
    }

    const confirmed = input.outcome === 'ok';
    const revalidation: TokenRevalidation = Object.freeze({
      pactId: pact.pactId,
      actor: input.actor,
      outcome: input.outcome,
      checkedAt,
      confirmed,
      status: confirmed ? 'revalidated' : 'blocked',
    });
    this.revalidations.set(pact.pactId, revalidation);
    return revalidation;
  }

  /**
   * Blocks retries after a token failure unless a fresh revalidation performed
   * after the latest failure confirmed the preconditions.
   */
  assertRetryAllowed(pactId: string): void {
    const pact = this.requirePact(pactId);
    const history = this.failures.get(pact.pactId) ?? [];
    const latest = history[history.length - 1];
    if (!latest) {
      return;
    }

    const revalidation = this.revalidations.get(pact.pactId);
    if (!revalidation) {
      fail(
        'REVALIDATION_REQUIRED',
        `Pact ${pact.pactId} requires an explicit revalidation before retrying after ${latest.failureClass}.`,
        {
          pactId: pact.pactId,
          reason: 'revalidation_required',
          failureClass: latest.failureClass,
        },
      );
    }
    if (revalidation.checkedAt < latest.observedAt) {
      fail(
        'REVALIDATION_REQUIRED',
        `Revalidation for pact ${pact.pactId} is stale (checked at ${revalidation.checkedAt}, failure observed at ${latest.observedAt}).`,
        {
          pactId: pact.pactId,
          reason: 'stale_revalidation',
          checkedAt: revalidation.checkedAt,
          observedAt: latest.observedAt,
        },
      );
    }
    if (!revalidation.confirmed) {
      fail(
        'REVALIDATION_REQUIRED',
        `Revalidation for pact ${pact.pactId} did not confirm the preconditions after ${latest.failureClass}.`,
        {
          pactId: pact.pactId,
          reason: 'revalidation_failed',
          failureClass: latest.failureClass,
          outcome: revalidation.outcome,
        },
      );
    }

    assertRevalidated(
      {
        pactId: pact.pactId,
        failureKind: latest.failureClass,
        observedAt: latest.observedAt,
      },
      {
        confirmed: revalidation.confirmed,
        checkedAt: revalidation.checkedAt,
      },
    );
  }

  /** Current guard state for a pact. */
  getState(pactId: string): TokenRestrictionState {
    const history = this.failures.get(pactId) ?? [];
    const latestFailure = history[history.length - 1] ?? null;
    const revalidation = this.revalidations.get(pactId) ?? null;

    let status: TokenRestrictionState['status'] = 'clear';
    if (latestFailure) {
      status =
        revalidation &&
        revalidation.confirmed &&
        revalidation.checkedAt >= latestFailure.observedAt
          ? 'revalidated'
          : 'blocked';
    }

    return Object.freeze({
      pactId,
      status,
      fundsPreserved: true,
      latestFailure,
      revalidation,
    });
  }

  /** Recorded failure history for a pact, oldest first. */
  getHistory(pactId: string): readonly TokenFailureRecord[] {
    return this.failures.get(pactId) ?? [];
  }

  private requirePact(pactId: string): PactSnapshot {
    const pact = this.deps.pacts.get(pactId);
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${pactId} was not found.`, { pactId });
    }
    const policy = resolveAcceptedPolicy(pact, this.deps.policies);
    assertSupportedNetwork(pact, policy);
    assertSupportedAsset(pact, policy);
    return pact;
  }

  private assertParticipant(pact: PactSnapshot, actor: string): void {
    if (actor !== pact.buyer && actor !== pact.seller) {
      fail(
        'INVALID_REQUEST',
        `Actor ${actor} is not a party to pact ${pact.pactId}.`,
        { pactId: pact.pactId, reason: 'actor_not_participant' },
      );
    }
  }

  private result(
    record: TokenFailureRecord,
    duplicate: boolean,
  ): RecordTokenFailureResult {
    return Object.freeze({
      ...record,
      record,
      duplicate,
    });
  }
}
