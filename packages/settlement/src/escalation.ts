/**
 * Delivery-deadline escalation (PACT-040 / issue #410).
 *
 * The case this module handles: a seller never submits work, or submits work the
 * buyer never approves, past the pact's canonical due time.
 *
 * Three rules shape the design.
 *
 * 1. **Eligibility is derived, never asserted by the caller.** The deadline is
 *    `canonical dueAt + accepted policy grace`. `dueAt` comes from the pact
 *    snapshot (registry `due_at`), and the grace window comes from the exact
 *    policy version the parties accepted. No client-supplied timestamp and no
 *    ambient configuration can move it.
 * 2. **Escalation offers a remedy, it does not execute one.** Opening an
 *    escalation records the buyer's requested path (refund via the escrow binding
 *    owned by PACT-031, or dispute via PACT-038). Moving funds stays with those
 *    boundaries and their own authorization; this module never signs, releases or
 *    refunds anything.
 * 3. **No automatic reputation effect.** A missed deadline is a fact, not an
 *    adjudication. The escalation record carries `reputationEffect: 'none'` and
 *    nothing here writes reputation, so a buyer cannot farm standing by opening
 *    escalations and a seller is not penalised before an outcome exists.
 */
import { fail } from './errors.js';
import { assertSupportedAsset, assertSupportedNetwork, resolveAcceptedPolicy } from './guards.js';
import type {
  Clock,
  PactReader,
  PactSnapshot,
  PolicyReader,
  Remedy,
  DeliveryRevision,
  SettlementApprovalState,
  SettlementPolicy,
} from './types.js';

/** Read boundary for the delivery state owned by PACT-034 (`DeliveryLedger` satisfies it). */
export interface DeliveryStateReader {
  getSettlementApprovalState(pactId: string): SettlementApprovalState;
}

/**
 * Why a pact is (or is not) escalatable.
 *
 * `eligible` is the only state in which an escalation can be opened. The rest
 * exist so a caller can render an accurate explanation instead of a generic
 * failure.
 */
export type EscalationEligibility =
  /** Deadline (dueAt + grace) has not passed yet. */
  | 'not_due'
  /** Past the deadline with no approved delivery: refund/dispute is available. */
  | 'eligible'
  /** The buyer approved the latest revision; nothing to escalate. */
  | 'delivered'
  /** Nothing has been funded yet, so there is nothing to refund or dispute. */
  | 'not_funded'
  /** Funding state is terminal (released, refunded, cancelled). */
  | 'settled'
  /** A dispute freeze is already in effect (PACT-038). */
  | 'frozen'
  /** Deadline arithmetic is impossible because the canonical due time is invalid. */
  | 'invalid_due_time';

/** Delivery state as seen by the escalation path. */
export type EscalationDeliveryState =
  | 'no_delivery'
  | 'awaiting_approval'
  | 'approval_stale'
  | 'approved';

/** One escalation record. Immutable like delivery revisions. */
export interface Escalation {
  readonly pactId: string;
  /** 1-based attempt number, per pact. Withdrawing and reopening creates a new attempt. */
  readonly attempt: number;
  readonly buyer: string;
  readonly remedy: Remedy;
  /** Canonical due time the eligibility was derived from. */
  readonly dueAt: number;
  /** `dueAt + policy.deadlineGraceSeconds` at the moment the escalation opened. */
  readonly escalatedAt: number;
  readonly deadlineAt: number;
  readonly policyId: string;
  readonly policyVersion: number;
  /** Digest of the latest delivered revision, if the seller did deliver. */
  readonly latestContentDigest: string | null;
  readonly latestRevision: number | null;
  /** Always `'none'`: escalation itself never moves reputation. */
  readonly reputationEffect: 'none';
  readonly status: 'open' | 'withdrawn';
  /** Set when the buyer withdrew the escalation. */
  readonly withdrawnAt: number | null;
}

/**
 * Assessment returned by {@link DeadlineEscalation.assess}.
 *
 * Deterministic: the same pact snapshot, policy, delivery state and clock always
 * produce the same assessment, which is what the fixtures assert.
 */
export interface DeadlineAssessment {
  readonly pactId: string;
  readonly eligibility: EscalationEligibility;
  readonly dueAt: number;
  readonly graceSeconds: number;
  /** `dueAt + graceSeconds`. Past this instant an escalation is allowed. */
  readonly escalationDeadlineAt: number;
  /** Seconds past `escalationDeadlineAt`; `0` while not yet due. */
  readonly overdueSeconds: number;
  /** When `not_due`: the instant eligibility flips. `null` otherwise. */
  readonly nextEvaluationAt: number | null;
  readonly deliveryState: EscalationDeliveryState;
  /** Remedies the accepted policy offers, in policy order. */
  readonly remedies: readonly Remedy[];
  readonly policyId: string;
  readonly policyVersion: number;
  /** Open escalation for this pact, if one exists. */
  readonly escalation: Escalation | null;
}

export type EscalationEvent =
  | {
      readonly type: 'escalation.opened';
      readonly pactId: string;
      readonly attempt: number;
      readonly remedy: Remedy;
      readonly dueAt: number;
      readonly deadlineAt: number;
      readonly observedAt: number;
    }
  | {
      readonly type: 'escalation.duplicate';
      readonly pactId: string;
      readonly attempt: number;
      readonly remedy: Remedy;
      readonly observedAt: number;
    }
  | {
      readonly type: 'escalation.withdrawn';
      readonly pactId: string;
      readonly attempt: number;
      readonly observedAt: number;
    };

export interface OpenEscalationInput {
  readonly pactId: string;
  /** Must be `pact.buyer`. */
  readonly actor: string;
  readonly remedy: Remedy;
}

export interface OpenEscalationResult {
  readonly escalation: Escalation;
  /** `true` when an identical escalation was already open (idempotent replay). */
  readonly duplicate: boolean;
  readonly assessment: DeadlineAssessment;
}

export interface WithdrawEscalationInput {
  readonly pactId: string;
  readonly actor: string;
}

export interface DeadlineEscalationDeps {
  readonly pacts: PactReader;
  readonly policies: PolicyReader;
  readonly delivery: DeliveryStateReader;
  readonly clock: Clock;
  /** Optional audit sink. Events carry ids, remedies and timestamps only. */
  readonly onEvent?: (event: EscalationEvent) => void;
}

/** Funding states that mean the money has already left the escrow. */
const TERMINAL_FUNDING_STATES = new Set(['released', 'refunded', 'cancelled']);

export class DeadlineEscalation {
  private readonly escalations = new Map<string, readonly Escalation[]>();

  constructor(private readonly deps: DeadlineEscalationDeps) {}

  /**
   * Computes eligibility from the canonical due time, the accepted policy grace
   * window and the delivery state.
   *
   * Read-only and side-effect free: safe to call from a UI on every render.
   */
  assess(pactId: string): DeadlineAssessment {
    const pact = this.requirePact(pactId);
    const policy = resolveAcceptedPolicy(pact, this.deps.policies);
    assertSupportedNetwork(pact, policy);
    assertSupportedAsset(pact, policy);

    const deliveryState = summarize(this.deps.delivery.getSettlementApprovalState(pactId));
    const escalation = this.getOpenEscalation(pactId);
    const dueAt = pact.dueAt;
    const graceSeconds = policy.deadlineGraceSeconds;

    const base = {
      pactId,
      dueAt,
      graceSeconds,
      deliveryState,
      remedies: policy.remedies,
      policyId: policy.policyId,
      policyVersion: policy.version,
      escalation,
    } as const;

    if (!Number.isInteger(dueAt) || dueAt <= 0) {
      return {
        ...base,
        eligibility: 'invalid_due_time',
        escalationDeadlineAt: 0,
        overdueSeconds: 0,
        nextEvaluationAt: null,
      };
    }

    const now = this.deps.clock.nowSeconds();
    const escalationDeadlineAt = dueAt + graceSeconds;
    const overdueSeconds = Math.max(0, now - escalationDeadlineAt);

    const notYetDue = (): DeadlineAssessment => ({
      ...base,
      eligibility: 'not_due',
      escalationDeadlineAt,
      overdueSeconds: 0,
      nextEvaluationAt: escalationDeadlineAt,
    });

    // Terminal and frozen states win over the clock: there is nothing to
    // escalate in a pact that never got funded, already settled, or that is
    // already inside a dispute freeze owned by PACT-038.
    if (TERMINAL_FUNDING_STATES.has(pact.fundingState) || pact.lifecycle === 'closed') {
      return {
        ...base,
        eligibility: 'settled',
        escalationDeadlineAt,
        overdueSeconds,
        nextEvaluationAt: null,
      };
    }
    if (pact.fundingState !== 'funded') {
      return {
        ...base,
        eligibility: 'not_funded',
        escalationDeadlineAt,
        overdueSeconds,
        nextEvaluationAt: null,
      };
    }
    if (pact.lifecycle === 'frozen') {
      return {
        ...base,
        eligibility: 'frozen',
        escalationDeadlineAt,
        overdueSeconds,
        nextEvaluationAt: null,
      };
    }
    if (deliveryState === 'approved') {
      return {
        ...base,
        eligibility: 'delivered',
        escalationDeadlineAt,
        overdueSeconds,
        nextEvaluationAt: null,
      };
    }

    if (now < escalationDeadlineAt) {
      return notYetDue();
    }

    if (policy.remedies.length === 0) {
      fail(
        'NO_SUPPORTED_REMEDY',
        `Policy ${policy.policyId}@${policy.version} offers no remedy, so pact ${pactId} cannot be escalated.`,
        { pactId, policyId: policy.policyId, policyVersion: policy.version },
      );
    }

    return {
      ...base,
      eligibility: 'eligible',
      escalationDeadlineAt,
      overdueSeconds,
      nextEvaluationAt: null,
    };
  }

  /**
   * Opens a refund or dispute escalation for an overdue pact.
   *
   * Rejections: unknown pact, non-buyer caller, unsupported network/asset,
   * deadline not elapsed (`DEADLINE_NOT_ELAPSED`), pact not escalatable
   * (`ESCALATION_NOT_AVAILABLE`), remedy not offered by the accepted policy
   * (`NO_SUPPORTED_REMEDY`).
   *
   * Idempotent per (pact, open escalation): repeating the same call while an
   * escalation with the same remedy is open replays it with `duplicate: true`
   * instead of stacking a second one.
   */
  open(input: OpenEscalationInput): OpenEscalationResult {
    const pact = this.requirePact(input.pactId);

    if (input.actor !== pact.buyer) {
      fail(
        'BUYER_ROLE_REQUIRED',
        `Only the buyer of pact ${pact.pactId} may escalate a missed delivery deadline.`,
        { pactId: pact.pactId, actor: input.actor },
      );
    }

    const assessment = this.assess(pact.pactId);
    const open = assessment.escalation;

    if (assessment.eligibility === 'not_due') {
      fail(
        'DEADLINE_NOT_ELAPSED',
        `Pact ${pact.pactId} is not overdue; escalation opens at ${assessment.escalationDeadlineAt}.`,
        {
          pactId: pact.pactId,
          dueAt: assessment.dueAt,
          graceSeconds: assessment.graceSeconds,
          escalationDeadlineAt: assessment.escalationDeadlineAt,
          nextEvaluationAt: assessment.escalationDeadlineAt,
        },
      );
    }

    if (assessment.eligibility !== 'eligible') {
      fail(
        'ESCALATION_NOT_AVAILABLE',
        `Pact ${pact.pactId} cannot be escalated (eligibility: ${assessment.eligibility}).`,
        {
          pactId: pact.pactId,
          eligibility: assessment.eligibility,
          deliveryState: assessment.deliveryState,
          fundingState: pact.fundingState,
          lifecycle: pact.lifecycle,
        },
      );
    }

    if (!assessment.remedies.includes(input.remedy)) {
      fail(
        'NO_SUPPORTED_REMEDY',
        `Remedy "${input.remedy}" is not offered by policy ${assessment.policyId}@${assessment.policyVersion}.`,
        {
          pactId: pact.pactId,
          remedy: input.remedy,
          supportedRemedies: assessment.remedies.join(','),
          policyId: assessment.policyId,
          policyVersion: assessment.policyVersion,
        },
      );
    }

    if (open) {
      if (open.remedy === input.remedy) {
        this.emit({
          type: 'escalation.duplicate',
          pactId: pact.pactId,
          attempt: open.attempt,
          remedy: open.remedy,
          observedAt: this.deps.clock.nowSeconds(),
        });
        return { escalation: open, duplicate: true, assessment };
      }
      fail(
        'ESCALATION_NOT_AVAILABLE',
        `Pact ${pact.pactId} already has an open escalation (attempt ${open.attempt}, remedy "${open.remedy}"). Withdraw it before requesting "${input.remedy}".`,
        {
          pactId: pact.pactId,
          reason: 'already_open',
          attempt: open.attempt,
          openRemedy: open.remedy,
          requestedRemedy: input.remedy,
        },
      );
    }

    const history = this.escalations.get(pact.pactId) ?? [];
    const attempt = history.length + 1;
    const latest = this.latestRevision(pact.pactId);

    const escalation: Escalation = Object.freeze({
      pactId: pact.pactId,
      attempt,
      buyer: pact.buyer,
      remedy: input.remedy,
      dueAt: assessment.dueAt,
      escalatedAt: this.deps.clock.nowSeconds(),
      deadlineAt: assessment.escalationDeadlineAt,
      policyId: assessment.policyId,
      policyVersion: assessment.policyVersion,
      latestContentDigest: latest?.contentDigest ?? null,
      latestRevision: latest?.revision ?? null,
      reputationEffect: 'none',
      status: 'open',
      withdrawnAt: null,
    });

    this.escalations.set(pact.pactId, Object.freeze([...history, escalation]));

    this.emit({
      type: 'escalation.opened',
      pactId: pact.pactId,
      attempt,
      remedy: input.remedy,
      dueAt: escalation.dueAt,
      deadlineAt: escalation.deadlineAt,
      observedAt: escalation.escalatedAt,
    });

    return { escalation, duplicate: false, assessment };
  }

  /**
   * Withdraws the buyer's open escalation (reversible, buyer-only).
   *
   * A withdrawn escalation keeps its history so the audit trail shows that it
   * happened; reopening a remedy appends a new attempt instead of editing it.
   */
  withdraw(input: WithdrawEscalationInput): Escalation {
    const pact = this.requirePact(input.pactId);

    if (input.actor !== pact.buyer) {
      fail(
        'BUYER_ROLE_REQUIRED',
        `Only the buyer of pact ${pact.pactId} may withdraw its escalation.`,
        {
          pactId: pact.pactId,
          actor: input.actor,
        },
      );
    }

    const open = this.getOpenEscalation(pact.pactId);
    if (!open) {
      fail('ESCALATION_NOT_AVAILABLE', `Pact ${pact.pactId} has no open escalation to withdraw.`, {
        pactId: pact.pactId,
        reason: 'no_open_escalation',
      });
    }

    const withdrawn: Escalation = Object.freeze({
      ...open,
      status: 'withdrawn',
      withdrawnAt: this.deps.clock.nowSeconds(),
    });
    const history = this.escalations.get(pact.pactId) ?? [];
    this.escalations.set(
      pact.pactId,
      Object.freeze(history.map((entry) => (entry.attempt === open.attempt ? withdrawn : entry))),
    );

    this.emit({
      type: 'escalation.withdrawn',
      pactId: pact.pactId,
      attempt: withdrawn.attempt,
      observedAt: withdrawn.withdrawnAt ?? this.deps.clock.nowSeconds(),
    });

    return withdrawn;
  }

  /** Open escalation for a pact, or `null`. */
  getOpenEscalation(pactId: string): Escalation | null {
    const history = this.escalations.get(pactId);
    if (!history) {
      return null;
    }
    for (let index = history.length - 1; index >= 0; index -= 1) {
      const entry = history[index]!;
      if (entry.status === 'open') {
        return entry;
      }
    }
    return null;
  }

  /** Full escalation history for a pact, oldest first. Immutable records. */
  getEscalations(pactId: string): readonly Escalation[] {
    return this.escalations.get(pactId) ?? Object.freeze([] as Escalation[]);
  }

  private latestRevision(pactId: string): DeliveryRevision | null {
    const state = this.deps.delivery.getSettlementApprovalState(pactId);
    return state.status === 'no_delivery' ? null : state.revision;
  }

  private requirePact(pactId: string): PactSnapshot {
    const pact = this.deps.pacts.get(pactId);
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${pactId} not found.`, { pactId });
    }
    return pact;
  }

  private emit(event: EscalationEvent): void {
    this.deps.onEvent?.(event);
  }
}

function summarize(state: SettlementApprovalState): EscalationDeliveryState {
  switch (state.status) {
    case 'approved':
      return 'approved';
    case 'approval_stale':
      return 'approval_stale';
    case 'awaiting_approval':
      return 'awaiting_approval';
    case 'no_delivery':
      return 'no_delivery';
  }
}

/** Convenience: remedies a policy offers for a missed deadline. */
export function offeredRemedies(policy: SettlementPolicy): readonly Remedy[] {
  return policy.remedies;
}
