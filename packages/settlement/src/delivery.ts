/**
 * Delivery revisions and buyer approval binding (PACT-034 / issue #409).
 *
 * The rule this module enforces: a buyer's approval covers one exact delivered
 * revision, identified by revision number *and* content digest. A seller can
 * keep submitting revisions, but every new revision invalidates the previous
 * approval as a settlement gate, because {@link DeliveryLedger.assertSettlementApproved}
 * only accepts an approval whose revision and digest match the latest revision.
 *
 * Stored revisions are frozen and append-only: the record for revision N never
 * changes, even when revision N+1 arrives.
 */
import { digestCanonical, sha256Hex, toBytes } from './canonical.js';
import { fail } from './errors.js';
import {
  assertFundedAndOpen,
  assertSupportedAsset,
  assertSupportedNetwork,
  resolveAcceptedPolicy,
} from './guards.js';
import type {
  Clock,
  DeliveryApproval,
  DeliveryRevision,
  DeliverySubmission,
  PactReader,
  PactSnapshot,
  PolicyReader,
  SettlementApprovalState,
} from './types.js';

/** Public, non-sensitive audit event emitted by the ledger. */
export type DeliveryEvent =
  | {
      readonly type: 'delivery.revision_recorded';
      readonly pactId: string;
      readonly revision: number;
      readonly contentDigest: string;
      readonly evidenceDigest: string;
      readonly previousRevision: number | null;
      readonly recordedAt: number;
    }
  | {
      readonly type: 'delivery.revision_duplicate';
      readonly pactId: string;
      readonly revision: number;
      readonly idempotencyKey: string;
      readonly recordedAt: number;
    }
  | {
      readonly type: 'delivery.approved';
      readonly pactId: string;
      readonly revision: number;
      readonly contentDigest: string;
      readonly approvedAt: number;
    }
  | {
      readonly type: 'delivery.approval_duplicate';
      readonly pactId: string;
      readonly revision: number;
      readonly approvedAt: number;
    }
  | {
      readonly type: 'delivery.approval_invalidated';
      readonly pactId: string;
      readonly approvedRevision: number;
      readonly latestRevision: number;
      readonly observedAt: number;
    };

export interface SubmitDeliveryInput {
  readonly pactId: string;
  /** Address of the caller. Must equal the pact seller. */
  readonly actor: string;
  /** 1-based revision number the caller believes it is creating. */
  readonly expectedRevision: number;
  /** Work artifact bytes, or a string payload interpreted as UTF-8. */
  readonly content: Uint8Array | string;
  /** Evidence bundle bytes submitted with this revision. */
  readonly evidence: Uint8Array | string;
  /** Caller-supplied retry key. Scoped to the pact. */
  readonly idempotencyKey: string;
  /** Optional client-computed digest, verified against the received bytes. */
  readonly declaredContentDigest?: string;
  /** Optional client-computed evidence digest, verified against the bytes. */
  readonly declaredEvidenceDigest?: string;
}

export interface ApproveDeliveryInput {
  readonly pactId: string;
  /** Address of the caller. Must equal the pact buyer. */
  readonly actor: string;
  /** Revision being approved. Must be the latest revision. */
  readonly revision: number;
  /** Digest of the exact artifact being approved. Must match the stored one. */
  readonly contentDigest: string;
}

export interface DeliveryApprovalResult {
  readonly approval: DeliveryApproval;
  readonly duplicate: boolean;
}

/** Persisted delivery history for one pact, oldest first (see {@link DeliveryLedger.restore}). */
export interface DeliveryHistory {
  readonly pactId: string;
  readonly revisions: readonly DeliveryRevision[];
  readonly approvals: readonly DeliveryApproval[];
}

const HEX_DIGEST = /^[0-9a-f]{64}$/;

export interface DeliveryLedgerDeps {
  readonly pacts: PactReader;
  readonly policies: PolicyReader;
  readonly clock: Clock;
  /** Optional audit sink. Events carry ids, digests and timestamps only. */
  readonly onEvent?: (event: DeliveryEvent) => void;
}

export class DeliveryLedger {
  private readonly revisions = new Map<string, readonly DeliveryRevision[]>();
  private readonly approvals = new Map<string, readonly DeliveryApproval[]>();
  private readonly idempotency = new Map<
    string,
    { readonly fingerprint: string; readonly revision: number }
  >();

  constructor(private readonly deps: DeliveryLedgerDeps) {}

  /**
   * Records a new delivery revision under seller authorization.
   *
   * Rejections, in order: unknown pact, non-seller caller, empty artifact or
   * evidence, digest mismatch, reused idempotency key with a different payload,
   * unfunded/settled/frozen pact, stale `expectedRevision`, revision limit.
   *
   * An idempotent replay is answered *before* state checks so a network retry
   * that arrives after settlement still returns the original receipt instead of
   * a spurious "already settled" error.
   */
  submitDelivery(input: SubmitDeliveryInput): DeliverySubmission {
    const pact = this.requirePact(input.pactId);

    if (input.actor !== pact.seller) {
      fail(
        'SELLER_ROLE_REQUIRED',
        `Only the seller of pact ${pact.pactId} may submit delivery revisions.`,
        { pactId: pact.pactId, actor: input.actor },
      );
    }

    const policy = resolveAcceptedPolicy(pact, this.deps.policies);
    assertSupportedNetwork(pact, policy);
    assertSupportedAsset(pact, policy);

    const idempotencyKey = normalizeKey(input.idempotencyKey);
    const contentBytes = toBytes(input.content);
    if (contentBytes.length === 0) {
      fail('DELIVERY_EMPTY', `Delivery revision for pact ${pact.pactId} has empty content.`, {
        pactId: pact.pactId,
        field: 'content',
      });
    }
    const evidenceBytes = toBytes(input.evidence);
    if (evidenceBytes.length === 0) {
      fail('DELIVERY_EMPTY', `Delivery revision for pact ${pact.pactId} has empty evidence.`, {
        pactId: pact.pactId,
        field: 'evidence',
      });
    }

    const contentDigest = sha256Hex(contentBytes);
    const evidenceDigest = sha256Hex(evidenceBytes);
    assertDeclaredDigest(pact.pactId, 'content', input.declaredContentDigest, contentDigest);
    assertDeclaredDigest(pact.pactId, 'evidence', input.declaredEvidenceDigest, evidenceDigest);

    const scopedKey = `${pact.pactId}:${idempotencyKey}`;
    const fingerprint = digestCanonical({
      pactId: pact.pactId,
      expectedRevision: input.expectedRevision,
      contentDigest,
      evidenceDigest,
    });

    const replayed = this.idempotency.get(scopedKey);
    if (replayed) {
      if (replayed.fingerprint !== fingerprint) {
        fail(
          'IDEMPOTENCY_KEY_REUSED',
          `Idempotency key "${idempotencyKey}" was already used for a different delivery on pact ${pact.pactId}.`,
          { pactId: pact.pactId, idempotencyKey, revision: replayed.revision },
        );
      }
      const revision = this.getRevisionOrFail(pact.pactId, replayed.revision);
      this.emit({
        type: 'delivery.revision_duplicate',
        pactId: pact.pactId,
        revision: revision.revision,
        idempotencyKey,
        recordedAt: this.deps.clock.nowSeconds(),
      });
      return { revision, duplicate: true };
    }

    assertFundedAndOpen(pact);

    const revisions = this.revisions.get(pact.pactId) ?? [];
    const latest = revisions.length > 0 ? revisions[revisions.length - 1]! : null;
    const nextRevision = (latest?.revision ?? 0) + 1;

    if (input.expectedRevision !== nextRevision) {
      fail(
        'REVISION_CONFLICT',
        `Pact ${pact.pactId} expects revision ${nextRevision}, received ${input.expectedRevision}. Reload the latest revisions and retry.`,
        {
          pactId: pact.pactId,
          expectedRevision: input.expectedRevision,
          currentRevision: latest?.revision ?? 0,
          nextRevision,
        },
      );
    }

    if (nextRevision > policy.revisionLimit) {
      fail(
        'REVISION_LIMIT_EXCEEDED',
        `Pact ${pact.pactId} allows ${policy.revisionLimit} delivery revisions; revision ${nextRevision} exceeds it.`,
        {
          pactId: pact.pactId,
          revisionLimit: policy.revisionLimit,
          attemptedRevision: nextRevision,
          policyId: policy.policyId,
          policyVersion: policy.version,
        },
      );
    }

    const revision: DeliveryRevision = Object.freeze({
      pactId: pact.pactId,
      revision: nextRevision,
      seller: pact.seller,
      contentDigest,
      evidenceDigest,
      submittedAt: this.deps.clock.nowSeconds(),
      previousRevision: latest?.revision ?? null,
      previousContentDigest: latest?.contentDigest ?? null,
      idempotencyKey,
    });

    this.revisions.set(pact.pactId, Object.freeze([...revisions, revision]));
    this.idempotency.set(scopedKey, { fingerprint, revision: revision.revision });

    this.emit({
      type: 'delivery.revision_recorded',
      pactId: pact.pactId,
      revision: revision.revision,
      contentDigest,
      evidenceDigest,
      previousRevision: revision.previousRevision,
      recordedAt: revision.submittedAt,
    });

    return { revision, duplicate: false };
  }

  /**
   * Records buyer approval bound to the exact latest revision and digest.
   *
   * Approving anything other than the latest revision is a conflict: that is
   * what stops a stale approval from settling a swapped artifact.
   */
  approveDelivery(input: ApproveDeliveryInput): DeliveryApprovalResult {
    const pact = this.requirePact(input.pactId);

    if (input.actor !== pact.buyer) {
      fail(
        'BUYER_ROLE_REQUIRED',
        `Only the buyer of pact ${pact.pactId} may approve a delivery revision.`,
        { pactId: pact.pactId, actor: input.actor },
      );
    }

    assertFundedAndOpen(pact);

    const latest = this.latestRevision(pact.pactId);
    if (!latest) {
      fail('REVISION_NOT_FOUND', `Pact ${pact.pactId} has no delivery revision to approve.`, {
        pactId: pact.pactId,
      });
    }

    if (input.revision !== latest.revision) {
      fail(
        'STALE_REVISION',
        `Pact ${pact.pactId} latest revision is ${latest.revision}; approval for revision ${input.revision} is stale.`,
        { pactId: pact.pactId, requestedRevision: input.revision, latestRevision: latest.revision },
      );
    }

    if (input.contentDigest !== latest.contentDigest) {
      fail(
        'DIGEST_MISMATCH',
        `Approval digest does not match the delivered revision ${latest.revision} of pact ${pact.pactId}.`,
        {
          pactId: pact.pactId,
          revision: latest.revision,
          expectedContentDigest: latest.contentDigest,
          receivedContentDigest: input.contentDigest,
        },
      );
    }

    const existing = this.findApproval(pact.pactId, latest.revision);
    if (existing) {
      this.emit({
        type: 'delivery.approval_duplicate',
        pactId: pact.pactId,
        revision: latest.revision,
        approvedAt: this.deps.clock.nowSeconds(),
      });
      return { approval: existing, duplicate: true };
    }

    const approval: DeliveryApproval = Object.freeze({
      pactId: pact.pactId,
      revision: latest.revision,
      contentDigest: latest.contentDigest,
      buyer: pact.buyer,
      approvedAt: this.deps.clock.nowSeconds(),
    });

    const history = this.approvals.get(pact.pactId) ?? [];
    this.approvals.set(pact.pactId, Object.freeze([...history, approval]));

    this.emit({
      type: 'delivery.approved',
      pactId: pact.pactId,
      revision: approval.revision,
      contentDigest: approval.contentDigest,
      approvedAt: approval.approvedAt,
    });

    return { approval, duplicate: false };
  }

  /**
   * Loads persisted delivery history for one pact into this ledger (PACT-079).
   *
   * Lets a caller keep revisions and approvals in durable storage and rebuild
   * the ledger before each command, so the rules above stay the only place the
   * delivery decisions are made. The history is checked before anything is
   * loaded, and the call throws a plain `Error` (a server fault, never a
   * client error) when the history is inconsistent:
   *
   * - every record belongs to `pactId`;
   * - revisions are contiguous from 1, each `previousRevision` /
   *   `previousContentDigest` points at the revision before it, and digests
   *   are 64-char hex;
   * - idempotency keys are unique per pact;
   * - every approval covers a recorded revision and its exact content digest.
   *
   * The pact must not already have history in this ledger. Restoring does not
   * emit events, because nothing new happened.
   */
  restore(history: DeliveryHistory): void {
    const { pactId, revisions, approvals } = history;
    if (this.revisions.has(pactId) || this.approvals.has(pactId)) {
      throw new Error(`Delivery history for pact ${pactId} is already loaded.`);
    }

    const keys = new Set<string>();
    revisions.forEach((revision, index) => {
      const expected = index + 1;
      const previous = index > 0 ? revisions[index - 1]! : null;
      if (
        revision.pactId !== pactId ||
        revision.revision !== expected ||
        revision.previousRevision !== (previous?.revision ?? null) ||
        revision.previousContentDigest !== (previous?.contentDigest ?? null) ||
        !HEX_DIGEST.test(revision.contentDigest) ||
        !HEX_DIGEST.test(revision.evidenceDigest) ||
        keys.has(revision.idempotencyKey)
      ) {
        throw new Error(
          `Delivery history for pact ${pactId} is inconsistent at revision ${expected}.`,
        );
      }
      keys.add(revision.idempotencyKey);
    });

    for (const approval of approvals) {
      const covered = revisions[approval.revision - 1];
      if (
        approval.pactId !== pactId ||
        !covered ||
        covered.contentDigest !== approval.contentDigest
      ) {
        throw new Error(
          `Delivery approval history for pact ${pactId} does not match its revisions.`,
        );
      }
    }

    const frozenRevisions = revisions.map((revision) => Object.freeze({ ...revision }));
    if (frozenRevisions.length > 0) {
      this.revisions.set(pactId, Object.freeze(frozenRevisions));
    }
    if (approvals.length > 0) {
      this.approvals.set(
        pactId,
        Object.freeze(approvals.map((approval) => Object.freeze({ ...approval }))),
      );
    }
    for (const revision of frozenRevisions) {
      this.idempotency.set(`${pactId}:${revision.idempotencyKey}`, {
        fingerprint: digestCanonical({
          pactId,
          expectedRevision: revision.revision,
          contentDigest: revision.contentDigest,
          evidenceDigest: revision.evidenceDigest,
        }),
        revision: revision.revision,
      });
    }
  }

  /** All revisions recorded for a pact, oldest first. Immutable records. */
  getRevisions(pactId: string): readonly DeliveryRevision[] {
    return this.revisions.get(pactId) ?? Object.freeze([]);
  }

  /** Latest revision, or `null` when the seller has not delivered. */
  latestRevision(pactId: string): DeliveryRevision | null {
    const revisions = this.revisions.get(pactId);
    if (!revisions || revisions.length === 0) {
      return null;
    }
    return revisions[revisions.length - 1]!;
  }

  /** Approval history for a pact, oldest first. */
  getApprovals(pactId: string): readonly DeliveryApproval[] {
    return this.approvals.get(pactId) ?? Object.freeze([]);
  }

  /**
   * Reports whether settlement is authorised for the current revision.
   *
   * `approved` is the only state that permits release. `approval_stale` means a
   * newer revision superseded the buyer's approval.
   */
  getSettlementApprovalState(pactId: string): SettlementApprovalState {
    const latest = this.latestRevision(pactId);
    if (!latest) {
      return { status: 'no_delivery' };
    }

    const history = this.approvals.get(pactId) ?? [];
    const exact = history.find((approval) => approval.revision === latest.revision);

    if (exact && exact.contentDigest === latest.contentDigest) {
      return { status: 'approved', revision: latest, approval: exact };
    }

    // An approval exists but does not cover the latest revision: either the buyer
    // approved a revision that has since been superseded, or (defensively) the
    // digest recorded with the approval differs from the stored revision.
    const previous = exact ?? history[history.length - 1];
    if (previous) {
      this.emit({
        type: 'delivery.approval_invalidated',
        pactId,
        approvedRevision: previous.revision,
        latestRevision: latest.revision,
        observedAt: this.deps.clock.nowSeconds(),
      });
      return { status: 'approval_stale', revision: latest, approval: previous };
    }

    return { status: 'awaiting_approval', revision: latest };
  }

  /**
   * Settlement gate. Throws unless the buyer approved the latest revision's
   * exact digest.
   */
  assertSettlementApproved(pactId: string): DeliveryApproval {
    const state = this.getSettlementApprovalState(pactId);
    switch (state.status) {
      case 'approved':
        return state.approval;
      case 'no_delivery':
        fail(
          'APPROVAL_REQUIRED',
          `Pact ${pactId} cannot settle: the seller has not submitted a delivery revision.`,
          { pactId, approvalState: 'no_delivery' },
        );
        break;
      case 'awaiting_approval':
        fail(
          'APPROVAL_REQUIRED',
          `Pact ${pactId} cannot settle: revision ${state.revision.revision} is awaiting buyer approval.`,
          {
            pactId,
            approvalState: 'awaiting_approval',
            revision: state.revision.revision,
            contentDigest: state.revision.contentDigest,
          },
        );
        break;
      case 'approval_stale':
        fail(
          'STALE_REVISION',
          `Pact ${pactId} cannot settle: approval covers revision ${state.approval.revision} but revision ${state.revision.revision} is the latest delivery.`,
          {
            pactId,
            approvalState: 'approval_stale',
            approvedRevision: state.approval.revision,
            latestRevision: state.revision.revision,
          },
        );
        break;
    }
  }

  private findApproval(pactId: string, revision: number): DeliveryApproval | undefined {
    const history = this.approvals.get(pactId);
    if (!history) {
      return undefined;
    }
    return history.find((approval) => approval.revision === revision);
  }

  private getRevisionOrFail(pactId: string, revision: number): DeliveryRevision {
    const found = this.getRevisions(pactId).find((entry) => entry.revision === revision);
    if (!found) {
      fail('REVISION_NOT_FOUND', `Revision ${revision} does not exist on pact ${pactId}.`, {
        pactId,
        revision,
      });
    }
    return found;
  }

  private requirePact(pactId: string): PactSnapshot {
    const pact = this.deps.pacts.get(pactId);
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${pactId} was not found.`, { pactId });
    }
    return pact;
  }

  private emit(event: DeliveryEvent): void {
    this.deps.onEvent?.(event);
  }
}

function normalizeKey(value: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length === 0) {
    fail('INVALID_REQUEST', 'An idempotency key is required for delivery submission.', {
      field: 'idempotencyKey',
    });
  }
  if (trimmed.length > 128) {
    fail('INVALID_REQUEST', 'Idempotency key must be 128 characters or fewer.', {
      field: 'idempotencyKey',
      length: trimmed.length,
    });
  }
  return trimmed;
}

function assertDeclaredDigest(
  pactId: string,
  field: 'content' | 'evidence',
  declared: string | undefined,
  computed: string,
): void {
  if (declared === undefined) {
    return;
  }
  if (declared !== computed) {
    fail(
      'DIGEST_MISMATCH',
      `Declared ${field} digest does not match the received bytes for pact ${pactId}.`,
      { pactId, field, expectedDigest: computed, receivedDigest: declared },
    );
  }
}
