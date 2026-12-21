import { describe, expect, it } from 'vitest';
import {
  DeliveryLedger,
  FixedClock,
  MutualCancellationCoordinator,
  SettlementError,
  computeCancellationStateDigest,
  digestPayload,
  type CancellationEvent,
  type ReleaseLockReader,
} from '../src/index.js';
import {
  DEFAULT_POLICY,
  FIXTURE_BUYER,
  FIXTURE_NOW,
  FIXTURE_OUTSIDER,
  FIXTURE_SELLER,
  FixturePactReader,
  FixturePolicyReader,
  makePact,
} from './fixtures.js';

const REASON_DIGEST = digestPayload('mutual-cancel-reason-v1');

function setup(options: { releaseLock?: ReleaseLockReader } = {}) {
  const pacts = new FixturePactReader();
  const policies = new FixturePolicyReader([DEFAULT_POLICY]);
  const clock = new FixedClock(FIXTURE_NOW);
  const delivery = new DeliveryLedger({ pacts, policies, clock });
  const events: CancellationEvent[] = [];

  const pact = makePact({
    lifecycle: 'active',
    fundingState: 'funded',
    amount: 2_500_000n,
    resolverAddress: null,
  });
  pacts.put(pact);

  const coordinator = new MutualCancellationCoordinator({
    pacts,
    policies,
    clock,
    delivery,
    releaseLock: options.releaseLock,
    onEvent: (event) => events.push(event),
  });

  return { pacts, policies, clock, delivery, events, pact, coordinator };
}

describe('MutualCancellationCoordinator (#485)', () => {
  it('binds two-party consent to current state and refund destination and refunds 100%', async () => {
    const { pact, coordinator, events } = setup();
    const stateDigest = coordinator.getCurrentStateDigest(pact.pactId);

    const buyerConsent = coordinator.recordConsent({
      pactId: pact.pactId,
      actor: FIXTURE_BUYER,
      role: 'buyer',
      stateDigest,
      termsDigest: pact.termsDigest,
      escrowAddress: pact.escrowAddress,
      refundDestination: FIXTURE_BUYER,
      amount: pact.amount,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'consent-buyer-1',
    });
    expect(buyerConsent.mutualReady).toBe(false);

    const sellerConsent = coordinator.recordConsent({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      role: 'seller',
      stateDigest,
      termsDigest: pact.termsDigest,
      escrowAddress: pact.escrowAddress,
      refundDestination: FIXTURE_BUYER,
      amount: pact.amount,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'consent-seller-1',
    });
    expect(sellerConsent.mutualReady).toBe(true);

    const exec = await coordinator.executeMutualCancellation({
      pactId: pact.pactId,
      caller: FIXTURE_BUYER,
      stateDigest,
      refundDestination: FIXTURE_BUYER,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'exec-cancel-1',
    });

    expect(exec.duplicate).toBe(false);
    expect(exec.cancellation.status).toBe('refunded');
    expect(exec.cancellation.buyerAmount).toBe(pact.amount);
    expect(exec.cancellation.sellerAmount).toBe(0n);
    expect(exec.cancellation.fixedFee).toBe(0n);
    expect(exec.cancellation.refundDestination).toBe(FIXTURE_BUYER);
    expect(exec.cancellation.stateDigest).toBe(stateDigest);

    const replay = await coordinator.executeMutualCancellation({
      pactId: pact.pactId,
      caller: FIXTURE_BUYER,
      stateDigest,
      refundDestination: FIXTURE_BUYER,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'exec-cancel-1',
    });
    expect(replay.duplicate).toBe(true);
    expect(replay.cancellation.cancellationDigest).toBe(exec.cancellation.cancellationDigest);
    expect(events.some((e) => e.type === 'cancellation.refunded')).toBe(true);
  });

  it('rejects execution when only one party has consented', async () => {
    const { pact, coordinator } = setup();
    const stateDigest = coordinator.getCurrentStateDigest(pact.pactId);

    coordinator.recordConsent({
      pactId: pact.pactId,
      actor: FIXTURE_BUYER,
      role: 'buyer',
      stateDigest,
      termsDigest: pact.termsDigest,
      escrowAddress: pact.escrowAddress,
      refundDestination: FIXTURE_BUYER,
      amount: pact.amount,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'consent-buyer-only',
    });

    await expect(
      coordinator.executeMutualCancellation({
        pactId: pact.pactId,
        caller: FIXTURE_BUYER,
        stateDigest,
        refundDestination: FIXTURE_BUYER,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'exec-single-party',
      }),
    ).rejects.toMatchObject({ code: 'CANCELLATION_NOT_MUTUAL' });
  });

  it('rejects stale consent when pact state changes after consent (e.g. new delivery revision)', async () => {
    const { pact, delivery, coordinator } = setup();
    const initialDigest = coordinator.getCurrentStateDigest(pact.pactId);

    coordinator.recordConsent({
      pactId: pact.pactId,
      actor: FIXTURE_BUYER,
      role: 'buyer',
      stateDigest: initialDigest,
      termsDigest: pact.termsDigest,
      escrowAddress: pact.escrowAddress,
      refundDestination: FIXTURE_BUYER,
      amount: pact.amount,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'consent-before-delivery',
    });

    delivery.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: 'new-work-v1',
      evidence: 'new-evidence-v1',
      idempotencyKey: 'deliv-1',
    });

    const updatedDigest = computeCancellationStateDigest(pact, delivery);
    expect(updatedDigest).not.toBe(initialDigest);

    // Seller consenting to old stateDigest fails.
    expect(() =>
      coordinator.recordConsent({
        pactId: pact.pactId,
        actor: FIXTURE_SELLER,
        role: 'seller',
        stateDigest: initialDigest,
        termsDigest: pact.termsDigest,
        escrowAddress: pact.escrowAddress,
        refundDestination: FIXTURE_BUYER,
        amount: pact.amount,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'consent-seller-stale',
      }),
    ).toThrowError(SettlementError);

    // Even if seller consents to the new digest, buyer's old consent is stale.
    coordinator.recordConsent({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      role: 'seller',
      stateDigest: updatedDigest,
      termsDigest: pact.termsDigest,
      escrowAddress: pact.escrowAddress,
      refundDestination: FIXTURE_BUYER,
      amount: pact.amount,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'consent-seller-fresh',
    });

    await expect(
      coordinator.executeMutualCancellation({
        pactId: pact.pactId,
        caller: FIXTURE_SELLER,
        stateDigest: updatedDigest,
        refundDestination: FIXTURE_BUYER,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'exec-stale-buyer',
      }),
    ).rejects.toMatchObject({ code: 'CANCELLATION_STATE_MISMATCH' });
  });

  it('rejects diversion of refund destination or outsider participation', () => {
    const { pact, coordinator } = setup();
    const stateDigest = coordinator.getCurrentStateDigest(pact.pactId);

    expect(() =>
      coordinator.recordConsent({
        pactId: pact.pactId,
        actor: FIXTURE_BUYER,
        role: 'buyer',
        stateDigest,
        termsDigest: pact.termsDigest,
        escrowAddress: pact.escrowAddress,
        refundDestination: FIXTURE_OUTSIDER,
        amount: pact.amount,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'divert-1',
      }),
    ).toThrowError(SettlementError);

    expect(() =>
      coordinator.recordConsent({
        pactId: pact.pactId,
        actor: FIXTURE_OUTSIDER,
        role: 'seller',
        stateDigest,
        termsDigest: pact.termsDigest,
        escrowAddress: pact.escrowAddress,
        refundDestination: FIXTURE_BUYER,
        amount: pact.amount,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'outsider-1',
      }),
    ).toThrowError(SettlementError);
  });

  it('prevents mutual cancellation from racing with an approved or in-flight settlement release', () => {
    const releaseLock: ReleaseLockReader = {
      getReleaseState: (pactId) => ({
        pactId,
        hasActiveAuthorization: true,
        hasActiveReservation: false,
        hasConfirmedRelease: false,
      }),
    };
    const { pact, coordinator } = setup({ releaseLock });
    const stateDigest = coordinator.getCurrentStateDigest(pact.pactId);

    expect(() =>
      coordinator.recordConsent({
        pactId: pact.pactId,
        actor: FIXTURE_BUYER,
        role: 'buyer',
        stateDigest,
        termsDigest: pact.termsDigest,
        escrowAddress: pact.escrowAddress,
        refundDestination: FIXTURE_BUYER,
        amount: pact.amount,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'race-1',
      }),
    ).toThrowError(SettlementError);
  });
});
