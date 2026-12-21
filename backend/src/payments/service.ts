import {
  DeadlineEscalation,
  DeliveryLedger,
  SettlementError,
  type Clock,
  type DeadlineAssessment,
  type DeliveryApproval,
  type DeliveryApprovalResult,
  type DeliveryEvent,
  type OpenEscalationResult,
  type PactReader,
  type PactSnapshot,
  type PolicyReader,
  type Remedy,
  type SettlementApprovalState,
  type SettlementPolicy,
  type Escalation,
} from '@pactum/settlement';
import { logger } from '../logger/logger';
import { getCorrelationId } from '../logger/correlation';
import { AppError } from './errors';
import {
  InMemoryDeliveryRevisionStore,
  type AppendOutcome,
  type DeliveryEvidenceRef,
  type DeliveryRevisionStore,
  type StoredDeliveryHistory,
  type StoredDeliveryRevision,
} from './deliveryStore';
import {
  MAX_EVIDENCE_PER_REVISION,
  buildEvidenceManifest,
  toEvidenceRef,
  type EvidenceMetadataReader,
} from './evidenceReferences';
import {
  paymentLogger as defaultPaymentLogger,
  type PaymentStructuredLogger,
} from './structuredLogger';

const STELLAR_ADDRESS_PATTERN = /^G[A-Z2-7]{55}$/;

/** Attempts per command when a concurrent writer wins the storage race. */
const MAX_WRITE_ATTEMPTS = 3;

export class InMemoryPactStore implements PactReader {
  private readonly pacts = new Map<string, PactSnapshot>();

  constructor(initial: readonly PactSnapshot[] = []) {
    for (const pact of initial) {
      this.pacts.set(pact.pactId, pact);
    }
  }

  get(pactId: string): PactSnapshot | undefined {
    return this.pacts.get(pactId);
  }

  upsertPact(pact: PactSnapshot): void {
    this.pacts.set(pact.pactId, pact);
  }
}

export class InMemoryPolicyStore implements PolicyReader {
  private readonly policies = new Map<string, SettlementPolicy>();

  constructor(initial: readonly SettlementPolicy[] = []) {
    for (const policy of initial) {
      this.policies.set(`${policy.policyId}:${policy.version}`, policy);
    }
  }

  get(policyId: string, version: number): SettlementPolicy | undefined {
    return this.policies.get(`${policyId}:${version}`);
  }

  upsertPolicy(policy: SettlementPolicy): void {
    this.policies.set(`${policy.policyId}:${policy.version}`, policy);
  }
}

export interface PaymentPactServiceDeps {
  pacts: PactReader;
  policies: PolicyReader;
  clock?: Clock;
  /** Durable delivery history. Defaults to an in-memory store. */
  deliveries?: DeliveryRevisionStore;
  /**
   * Uploaded-evidence metadata (PACT-075). Without it, submissions that
   * reference `evidenceIds` fail closed with 503.
   */
  evidence?: EvidenceMetadataReader;
  paymentLogger?: PaymentStructuredLogger;
}

/**
 * The caller's address, or every address an authenticated session controls.
 * The service acts as whichever of them holds the role the command needs.
 */
export type ActorInput = string | readonly string[] | undefined;

export interface SubmitDeliveryCommand {
  pactId: string;
  actor: ActorInput;
  expectedRevision: number;
  content: string;
  /** Legacy inline evidence payload. Mutually exclusive with `evidenceIds`. */
  evidence?: string;
  /** Ids of evidence the seller uploaded to this pact (PACT-075). */
  evidenceIds?: readonly string[];
  idempotencyKey: string | undefined;
  declaredContentDigest?: string;
  declaredEvidenceDigest?: string;
}

export interface StoredDeliverySubmission {
  readonly revision: StoredDeliveryRevision;
  readonly duplicate: boolean;
}

export interface ApproveDeliveryCommand {
  pactId: string;
  actor: ActorInput;
  revision: number;
  contentDigest: string;
}

export interface OpenEscalationCommand {
  pactId: string;
  actor: string | undefined;
  remedy?: Remedy;
}

export interface WithdrawEscalationCommand {
  pactId: string;
  actor: string | undefined;
}

/** Public view of the approval gate: numbers only, no revision bodies. */
export interface DeliveryApprovalStateView {
  readonly status: SettlementApprovalState['status'];
  readonly latestRevision: number | null;
  readonly approvedRevision: number | null;
}

export interface DeliveryHistoryView {
  readonly pactId: string;
  readonly approvalState: DeliveryApprovalStateView;
  readonly revisions: readonly StoredDeliveryRevision[];
  readonly approvals: readonly DeliveryApproval[];
}

type Attempt<T> = { readonly done: T } | { readonly retry: true };

function normalizeAddress(address: string): string {
  return address.trim().toUpperCase();
}

function toApprovalStateView(state: SettlementApprovalState): DeliveryApprovalStateView {
  switch (state.status) {
    case 'no_delivery':
      return { status: state.status, latestRevision: null, approvedRevision: null };
    case 'awaiting_approval':
      return {
        status: state.status,
        latestRevision: state.revision.revision,
        approvedRevision: null,
      };
    case 'approved':
    case 'approval_stale':
      return {
        status: state.status,
        latestRevision: state.revision.revision,
        approvedRevision: state.approval.revision,
      };
  }
}

/**
 * Service boundary for Payment Pacts delivery and deadline escalation.
 *
 * Delivery commands (PACT-079 / #430) rebuild a `DeliveryLedger` from the
 * durable store on every call, let it decide, and persist the result. The
 * ledger stays the only place delivery rules live; the store's uniqueness
 * constraints settle races between processes. Audit events are logged only
 * after the decision is stored, and carry ids, digests and timestamps only.
 */
export class PaymentPactService {
  readonly escalation: DeadlineEscalation;
  private readonly paymentLogger: PaymentStructuredLogger;
  private readonly clock: Clock;
  private readonly deliveries: DeliveryRevisionStore;
  /** Approval state read by `DeadlineEscalation`, refreshed before each escalation call. */
  private readonly deliveryStates = new Map<string, SettlementApprovalState>();

  constructor(private readonly deps: PaymentPactServiceDeps) {
    this.clock = deps.clock ?? { nowSeconds: () => Math.floor(Date.now() / 1000) };
    this.deliveries = deps.deliveries ?? new InMemoryDeliveryRevisionStore();
    this.paymentLogger = deps.paymentLogger ?? defaultPaymentLogger;
    this.escalation = new DeadlineEscalation({
      pacts: deps.pacts,
      policies: deps.policies,
      delivery: {
        getSettlementApprovalState: (pactId) =>
          this.deliveryStates.get(pactId) ?? { status: 'no_delivery' },
      },
      clock: this.clock,
      onEvent: (event) => {
        const isWithdraw = event.type === 'escalation.withdrawn';
        this.paymentLogger.logStateChange({
          pactId: event.pactId,
          action: event.type,
          fromState: isWithdraw ? 'escalated' : 'overdue',
          toState: isWithdraw ? 'withdrawn' : 'escalated',
          correlationId: getCorrelationId(),
          details: { ...event },
        });
      },
    });
  }

  private actorAddresses(actor: ActorInput): string[] {
    const raw = typeof actor === 'string' ? [actor] : [...(actor ?? [])];
    const addresses = raw.map(normalizeAddress).filter((address) => address.length > 0);
    if (addresses.length === 0) {
      throw new AppError({
        code: 'UNAUTHORIZED',
        safeMessage: 'Missing X-Actor-Address authentication header.',
      });
    }
    if (!addresses.every((address) => STELLAR_ADDRESS_PATTERN.test(address))) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        safeMessage: 'X-Actor-Address must be a valid Stellar public key (G...).',
        details: { field: 'X-Actor-Address' },
      });
    }
    return addresses;
  }

  /** The address holding `roleAddress`, if the caller controls it; else the first address. */
  private actAs(addresses: readonly string[], roleAddress: string): string {
    const wanted = normalizeAddress(roleAddress);
    return addresses.find((address) => address === wanted) ?? addresses[0]!;
  }

  private assertAuthenticatedActor(actor: string | undefined): string {
    return this.actorAddresses(actor)[0]!;
  }

  private assertIdempotencyKey(idempotencyKey: string | undefined): string {
    if (!idempotencyKey || idempotencyKey.trim().length === 0) {
      throw new AppError({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
      });
    }
    return idempotencyKey.trim();
  }

  private requirePact(pactId: string): PactSnapshot {
    const pact = this.deps.pacts.get(pactId);
    if (!pact) {
      throw new SettlementError('PACT_NOT_FOUND', `Pact ${pactId} was not found.`, { pactId });
    }
    return pact;
  }

  private ledgerFor(history: StoredDeliveryHistory, events?: DeliveryEvent[]): DeliveryLedger {
    const ledger = new DeliveryLedger({
      pacts: this.deps.pacts,
      policies: this.deps.policies,
      clock: this.clock,
      onEvent: events ? (event) => events.push(event) : undefined,
    });
    try {
      ledger.restore(history);
    } catch (error) {
      logger.error('Stored delivery history failed validation', {
        correlationId: getCorrelationId(),
        pactId: history.pactId,
      });
      throw new AppError({ code: 'INTERNAL_ERROR', cause: error });
    }
    return ledger;
  }

  private logEvents(events: readonly DeliveryEvent[]): void {
    for (const event of events) {
      const isApproval = event.type === 'delivery.approved';
      this.paymentLogger.logStateChange({
        pactId: event.pactId,
        action: event.type,
        fromState: isApproval ? 'delivered' : 'funded',
        toState: isApproval ? 'approved' : 'delivered',
        correlationId: getCorrelationId(),
        details: { ...event },
      });
    }
  }

  /**
   * Runs `decide` against freshly loaded history until its write is stored, or
   * gives up with `exhausted` after {@link MAX_WRITE_ATTEMPTS} lost races.
   */
  private async withLedger<T>(
    pactId: string,
    decide: (ledger: DeliveryLedger, history: StoredDeliveryHistory) => Promise<Attempt<T>>,
    exhausted: () => Error,
  ): Promise<T> {
    for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
      const events: DeliveryEvent[] = [];
      const history = await this.deliveries.loadHistory(pactId);
      const outcome = await decide(this.ledgerFor(history, events), history);
      if ('done' in outcome) {
        this.logEvents(events);
        return outcome.done;
      }
      logger.warn('Delivery write lost a concurrent race; reloading', {
        correlationId: getCorrelationId(),
        pactId,
        attempt,
      });
    }
    throw exhausted();
  }

  private async resolveEvidence(
    pact: PactSnapshot,
    cmd: SubmitDeliveryCommand,
  ): Promise<{ payload: string; refs: DeliveryEvidenceRef[] }> {
    if (cmd.evidenceIds === undefined) {
      if (cmd.evidence === undefined) {
        throw new AppError({
          code: 'VALIDATION_ERROR',
          safeMessage: 'Send evidenceIds (uploaded evidence) or evidence.',
          details: { field: 'evidenceIds' },
        });
      }
      return { payload: cmd.evidence, refs: [] };
    }
    if (cmd.evidence !== undefined) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        safeMessage: 'Send either evidenceIds or evidence, not both.',
        details: { field: 'evidence' },
      });
    }

    const ids = cmd.evidenceIds.map((id) => id.trim());
    if (
      ids.length === 0 ||
      ids.length > MAX_EVIDENCE_PER_REVISION ||
      ids.some((id) => id.length === 0) ||
      new Set(ids).size !== ids.length
    ) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        safeMessage: `evidenceIds must list 1 to ${MAX_EVIDENCE_PER_REVISION} distinct ids.`,
        details: { field: 'evidenceIds' },
      });
    }
    if (!this.deps.evidence) {
      throw new AppError({
        code: 'SERVICE_UNAVAILABLE',
        safeMessage: 'Uploaded evidence cannot be linked right now. Retry later.',
        internalMessage: 'No evidence metadata reader is configured',
      });
    }

    const seller = normalizeAddress(pact.seller);
    const refs: DeliveryEvidenceRef[] = [];
    for (const evidenceId of [...ids].sort()) {
      const record = await this.deps.evidence.getById(evidenceId);
      // Evidence on another pact is reported exactly like missing evidence.
      if (!record || record.pactId !== pact.pactId) {
        throw new AppError({
          code: 'EVIDENCE_REFERENCE_INVALID',
          details: { evidenceId, reason: 'not_found' },
        });
      }
      if (normalizeAddress(record.uploaderId) !== seller) {
        throw new AppError({
          code: 'EVIDENCE_REFERENCE_INVALID',
          details: { evidenceId, reason: 'not_uploaded_by_seller' },
        });
      }
      refs.push(toEvidenceRef(record));
    }
    return { payload: buildEvidenceManifest(pact.pactId, refs), refs };
  }

  async submitDelivery(cmd: SubmitDeliveryCommand): Promise<StoredDeliverySubmission> {
    const addresses = this.actorAddresses(cmd.actor);
    const idempotencyKey = this.assertIdempotencyKey(cmd.idempotencyKey);
    const pact = this.requirePact(cmd.pactId);
    const actor = this.actAs(addresses, pact.seller);
    // Checked before evidence is resolved so a non-seller learns nothing about evidence ids.
    if (actor !== normalizeAddress(pact.seller)) {
      throw new SettlementError(
        'SELLER_ROLE_REQUIRED',
        `Only the seller of pact ${pact.pactId} may submit delivery revisions.`,
        { pactId: pact.pactId },
      );
    }
    const { payload, refs } = await this.resolveEvidence(pact, cmd);

    return this.withLedger<StoredDeliverySubmission>(
      pact.pactId,
      async (ledger, history) => {
        const result = ledger.submitDelivery({
          pactId: pact.pactId,
          actor: pact.seller,
          expectedRevision: cmd.expectedRevision,
          content: cmd.content,
          evidence: payload,
          idempotencyKey,
          declaredContentDigest: cmd.declaredContentDigest,
          declaredEvidenceDigest: cmd.declaredEvidenceDigest,
        });
        if (result.duplicate) {
          const stored = history.revisions[result.revision.revision - 1]!;
          return { done: { revision: stored, duplicate: true } };
        }
        const stored: StoredDeliveryRevision = { ...result.revision, evidence: refs };
        const outcome: AppendOutcome = await this.deliveries.appendRevision(stored);
        return outcome === 'inserted'
          ? { done: { revision: stored, duplicate: false } }
          : { retry: true };
      },
      () =>
        new SettlementError(
          'REVISION_CONFLICT',
          `Pact ${pact.pactId} is receiving concurrent delivery revisions. Reload the latest revisions and retry.`,
          { pactId: pact.pactId, expectedRevision: cmd.expectedRevision },
        ),
    );
  }

  async approveDelivery(cmd: ApproveDeliveryCommand): Promise<DeliveryApprovalResult> {
    const addresses = this.actorAddresses(cmd.actor);
    const pact = this.requirePact(cmd.pactId);
    const actor = this.actAs(addresses, pact.buyer);

    return this.withLedger<DeliveryApprovalResult>(
      pact.pactId,
      async (ledger) => {
        const result = ledger.approveDelivery({
          pactId: pact.pactId,
          actor: actor === normalizeAddress(pact.buyer) ? pact.buyer : actor,
          revision: cmd.revision,
          contentDigest: cmd.contentDigest,
        });
        if (result.duplicate) return { done: result };
        const outcome = await this.deliveries.appendApproval(result.approval);
        return outcome === 'inserted' ? { done: result } : { retry: true };
      },
      () =>
        new SettlementError(
          'STALE_REVISION',
          `Pact ${pact.pactId} changed while revision ${cmd.revision} was being approved. Reload and retry.`,
          { pactId: pact.pactId, requestedRevision: cmd.revision },
        ),
    );
  }

  /**
   * Revision history for a pact, oldest first, with each revision's linked
   * evidence and its previous-revision reference. Only the buyer and seller
   * may read it.
   */
  async listDeliveries(pactId: string, actor: ActorInput): Promise<DeliveryHistoryView> {
    const addresses = this.actorAddresses(actor);
    const pact = this.requirePact(pactId);
    const parties = [pact.seller, pact.buyer].map(normalizeAddress);
    if (!addresses.some((address) => parties.includes(address))) {
      throw new AppError({
        code: 'FORBIDDEN',
        safeMessage: 'Only the pact buyer or seller may read its delivery revisions.',
      });
    }
    const history = await this.deliveries.loadHistory(pact.pactId);
    const state = this.ledgerFor(history).getSettlementApprovalState(pact.pactId);
    return {
      pactId: pact.pactId,
      approvalState: toApprovalStateView(state),
      revisions: history.revisions,
      approvals: history.approvals,
    };
  }

  /** Current approval gate for a pact, read from the durable store. */
  async getSettlementApprovalState(pactId: string): Promise<SettlementApprovalState> {
    const history = await this.deliveries.loadHistory(pactId);
    return this.ledgerFor(history).getSettlementApprovalState(pactId);
  }

  private async refreshDeliveryState(pactId: string): Promise<void> {
    if (!this.deps.pacts.get(pactId)) return;
    this.deliveryStates.set(pactId, await this.getSettlementApprovalState(pactId));
  }

  async assessEscalation(pactId: string): Promise<DeadlineAssessment> {
    await this.refreshDeliveryState(pactId);
    return this.escalation.assess(pactId);
  }

  async openEscalation(cmd: OpenEscalationCommand): Promise<OpenEscalationResult> {
    const actor = this.assertAuthenticatedActor(cmd.actor);
    await this.refreshDeliveryState(cmd.pactId);
    return this.escalation.open({
      pactId: cmd.pactId,
      actor,
      remedy: cmd.remedy ?? 'refund',
    });
  }

  withdrawEscalation(cmd: WithdrawEscalationCommand): Escalation {
    const actor = this.assertAuthenticatedActor(cmd.actor);
    return this.escalation.withdraw({
      pactId: cmd.pactId,
      actor,
    });
  }
}
