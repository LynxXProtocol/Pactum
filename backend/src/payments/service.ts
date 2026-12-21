import {
  DeadlineEscalation,
  DeliveryLedger,
  type Clock,
  type DeadlineAssessment,
  type DeliveryApprovalResult,
  type DeliverySubmission,
  type OpenEscalationResult,
  type PactReader,
  type PactSnapshot,
  type PolicyReader,
  type Remedy,
  type SettlementPolicy,
  type Escalation,
} from '@pactum/settlement';
import { getCorrelationId } from '../logger/correlation';
import { AppError } from './errors';
import {
  paymentLogger as defaultPaymentLogger,
  type PaymentStructuredLogger,
} from './structuredLogger';

const STELLAR_ADDRESS_PATTERN = /^G[A-Z2-7]{55}$/;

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
  paymentLogger?: PaymentStructuredLogger;
}

export interface SubmitDeliveryCommand {
  pactId: string;
  actor: string | undefined;
  expectedRevision: number;
  content: string;
  evidence: string;
  idempotencyKey: string | undefined;
  declaredContentDigest?: string;
  declaredEvidenceDigest?: string;
}

export interface ApproveDeliveryCommand {
  pactId: string;
  actor: string | undefined;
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

/**
 * Service boundary for Payment Pacts delivery and deadline escalation.
 * Enforces actor authentication, idempotency-key requirements, and
 * correlation-tagged audit logging without leaking private agreement terms.
 */
export class PaymentPactService {
  readonly ledger: DeliveryLedger;
  readonly escalation: DeadlineEscalation;
  private readonly paymentLogger: PaymentStructuredLogger;

  constructor(deps: PaymentPactServiceDeps) {
    const clock: Clock = deps.clock ?? { nowSeconds: () => Math.floor(Date.now() / 1000) };
    this.paymentLogger = deps.paymentLogger ?? defaultPaymentLogger;
    this.ledger = new DeliveryLedger({
      pacts: deps.pacts,
      policies: deps.policies,
      clock,
      onEvent: (event) => {
        const isApproval = event.type === 'delivery.approved';
        this.paymentLogger.logStateChange({
          pactId: event.pactId,
          action: event.type,
          fromState: isApproval ? 'delivered' : 'funded',
          toState: isApproval ? 'approved' : 'delivered',
          correlationId: getCorrelationId(),
          details: { ...event },
        });
      },
    });
    this.escalation = new DeadlineEscalation({
      pacts: deps.pacts,
      policies: deps.policies,
      delivery: this.ledger,
      clock,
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

  private assertAuthenticatedActor(actor: string | undefined): string {
    if (!actor || actor.trim().length === 0) {
      throw new AppError({
        code: 'UNAUTHORIZED',
        safeMessage: 'Missing X-Actor-Address authentication header.',
      });
    }
    const normalized = actor.trim().toUpperCase();
    if (!STELLAR_ADDRESS_PATTERN.test(normalized)) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        safeMessage: 'X-Actor-Address must be a valid Stellar public key (G...).',
        details: { field: 'X-Actor-Address' },
      });
    }
    return normalized;
  }

  private assertIdempotencyKey(idempotencyKey: string | undefined): string {
    if (!idempotencyKey || idempotencyKey.trim().length === 0) {
      throw new AppError({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
      });
    }
    return idempotencyKey.trim();
  }

  submitDelivery(cmd: SubmitDeliveryCommand): DeliverySubmission {
    const actor = this.assertAuthenticatedActor(cmd.actor);
    const idempotencyKey = this.assertIdempotencyKey(cmd.idempotencyKey);

    return this.ledger.submitDelivery({
      pactId: cmd.pactId,
      actor,
      expectedRevision: cmd.expectedRevision,
      content: cmd.content,
      evidence: cmd.evidence,
      idempotencyKey,
      declaredContentDigest: cmd.declaredContentDigest,
      declaredEvidenceDigest: cmd.declaredEvidenceDigest,
    });
  }

  approveDelivery(cmd: ApproveDeliveryCommand): DeliveryApprovalResult {
    const actor = this.assertAuthenticatedActor(cmd.actor);

    return this.ledger.approveDelivery({
      pactId: cmd.pactId,
      actor,
      revision: cmd.revision,
      contentDigest: cmd.contentDigest,
    });
  }

  assessEscalation(pactId: string): DeadlineAssessment {
    return this.escalation.assess(pactId);
  }

  openEscalation(cmd: OpenEscalationCommand): OpenEscalationResult {
    const actor = this.assertAuthenticatedActor(cmd.actor);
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
