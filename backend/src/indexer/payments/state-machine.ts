import {
  PACT_PAYMENT_LIFECYCLE_VERSION,
  evaluatePactPaymentTransition,
  type PactFundingState,
} from '@pactum/domain';
import {
  CanonicalPaymentEvent,
  PaymentProjectionRecord,
  PaymentTransitionError,
} from './types';

function targetPaymentStateForEvent(
  current: PaymentProjectionRecord | null,
  event: CanonicalPaymentEvent,
): { nextPaymentState: PactFundingState; nextEscrowStatus: string } {
  const currentPaymentState: PactFundingState = current?.paymentState ?? 'draft';

  if (event.source === 'provider') {
    switch (event.kind) {
      case 'deployed':
        return {
          nextPaymentState: 'awaiting_funding',
          nextEscrowStatus: 'deployed',
        };
      case 'funding_pending':
        return {
          nextPaymentState: 'funding_pending',
          nextEscrowStatus: 'funding_pending',
        };
      case 'funded':
        return {
          nextPaymentState: 'funded',
          nextEscrowStatus: 'funded',
        };
      case 'approved':
        if (currentPaymentState !== 'funded') {
          throw new PaymentTransitionError(
            `Cannot apply provider approved event while pact ${event.pactId} is in ${currentPaymentState}.`,
          );
        }
        return {
          nextPaymentState: 'funded',
          nextEscrowStatus: 'approved',
        };
      case 'disputed':
        if (currentPaymentState !== 'funded') {
          throw new PaymentTransitionError(
            `Cannot apply provider disputed event while pact ${event.pactId} is in ${currentPaymentState}.`,
          );
        }
        return {
          nextPaymentState: 'funded',
          nextEscrowStatus: 'disputed',
        };
      case 'released':
        return {
          nextPaymentState: 'released',
          nextEscrowStatus: 'released',
        };
      case 'refunded':
        return {
          nextPaymentState: 'refunded',
          nextEscrowStatus: 'refunded',
        };
      case 'cancelled':
        return {
          nextPaymentState: 'cancelled',
          nextEscrowStatus: 'cancelled',
        };
    }
  }

  // Registry settlement lifecycle events (`stlmtv1`).
  switch (event.kind) {
    case 'created':
      return {
        nextPaymentState: 'awaiting_funding',
        nextEscrowStatus: current?.escrowStatus ?? 'deployed',
      };
    case 'attested':
    case 'milestone_attested':
    case 'disputed':
    case 'resolved':
      if (!current) {
        throw new PaymentTransitionError(
          `Cannot apply registry ${event.kind} event before pact ${event.pactId} has a payment projection.`,
        );
      }
      if (
        currentPaymentState === 'released' ||
        currentPaymentState === 'refunded' ||
        currentPaymentState === 'cancelled'
      ) {
        throw new PaymentTransitionError(
          `Cannot apply registry ${event.kind} event to terminal pact ${event.pactId} (${currentPaymentState}).`,
        );
      }
      return {
        nextPaymentState: currentPaymentState,
        nextEscrowStatus: event.kind === 'disputed' ? 'disputed' : current.escrowStatus,
      };
    case 'confirmed':
      return {
        nextPaymentState: 'released',
        nextEscrowStatus: 'released',
      };
    case 'failed':
      if (currentPaymentState === 'funding_pending') {
        return {
          nextPaymentState: 'awaiting_funding',
          nextEscrowStatus: 'deployed',
        };
      }
      throw new PaymentTransitionError(
        `Cannot apply registry failed event while pact ${event.pactId} is in ${currentPaymentState}.`,
      );
  }
}

/**
 * Pure transition function for projecting a confirmed canonical payment event
 * onto an existing (or initial) `PaymentProjectionRecord`.
 *
 * Enforces:
 * - Monotonic ledger ordering (stale/out-of-order events from an earlier ledger fail closed).
 * - `PACT_PAYMENT_TRANSITIONS` (`@pactum/domain` `pact-015.v1`) whenever `paymentState` changes.
 * - Consistent pact amount/parties when already bound.
 */
export function applyPaymentEventToProjection(
  current: PaymentProjectionRecord | null,
  event: CanonicalPaymentEvent,
  nowIso: string = new Date().toISOString(),
): PaymentProjectionRecord {
  if (current && event.ledgerSequence < current.lastEventLedger) {
    throw new PaymentTransitionError(
      `Out-of-order event at ledger ${event.ledgerSequence} behind projected ledger ${current.lastEventLedger} for pact ${event.pactId}.`,
    );
  }

  const { nextPaymentState, nextEscrowStatus } = targetPaymentStateForEvent(current, event);
  const currentPaymentState: PactFundingState = current?.paymentState ?? 'draft';

  if (nextPaymentState !== currentPaymentState) {
    const decision = evaluatePactPaymentTransition(
      PACT_PAYMENT_LIFECYCLE_VERSION,
      currentPaymentState,
      nextPaymentState,
    );
    if (!decision.ok) {
      throw new PaymentTransitionError(
        `Invalid payment transition for pact ${event.pactId}: ${currentPaymentState} -> ${nextPaymentState}.`,
      );
    }
  }

  const providerEvent = event.source === 'provider' ? event : null;

  return {
    pactId: event.pactId,
    paymentState: nextPaymentState,
    escrowStatus: nextEscrowStatus,
    amountStroops:
      event.amountStroops !== '0' || !current
        ? event.amountStroops
        : current.amountStroops,
    assetCode: event.asset?.code ?? current?.assetCode ?? null,
    assetIssuer: event.asset?.issuer ?? current?.assetIssuer ?? null,
    escrowAddress: providerEvent?.escrowAddress ?? current?.escrowAddress ?? null,
    buyer: providerEvent?.buyer ?? current?.buyer ?? null,
    seller: providerEvent?.seller ?? current?.seller ?? null,
    lastEventIdentity: event.eventIdentity,
    lastEventLedger: event.ledgerSequence,
    lastOperationId: event.operationId,
    updatedAt: nowIso,
  };
}
