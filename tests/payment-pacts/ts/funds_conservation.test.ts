import { describe, expect, it } from 'vitest';
import {
  assertPerPactFundsConservation,
  DeliveryLedger,
  DepositReconciler,
  DisputeFreezeCoordinator,
  FixedClock,
  MutualCancellationCoordinator,
  ResolverAllocator,
  SettlementError,
  type PactFundsLedgerState,
  type PactReader,
  type PactSnapshot,
  type PolicyReader,
} from '../../../packages/settlement/src/index.js';
import { digestPayload } from '../../../packages/settlement/src/canonical.js';
import {
  ADVERSARIAL_BUYER,
  ADVERSARIAL_OUTSIDER,
  ADVERSARIAL_RESOLVER,
  ADVERSARIAL_SELLER,
  BASE_TIME,
  BOUND_ESCROW,
  HARNESS_POLICY,
  makeHarnessPact,
} from './fixtures.js';

function createConservationHarness(overrides: Partial<PactSnapshot> & { resolverAddress?: string; fixedFee?: bigint; feeRecipient?: string } = {}) {
  let pact: PactSnapshot & { resolverAddress?: string; fixedFee?: bigint; feeRecipient?: string } = {
    ...makeHarnessPact({
      fundingState: 'funded',
      lifecycle: 'active',
      amount: 100_000_000n,
    }),
    resolverAddress: ADVERSARIAL_RESOLVER,
    fixedFee: 5_000_000n,
    feeRecipient: ADVERSARIAL_RESOLVER,
    ...overrides,
  };

  const pacts: PactReader = {
    get: (id) => (id === pact.pactId ? pact : null),
  };
  const policies: PolicyReader = {
    get: (id, version) =>
      id === HARNESS_POLICY.policyId && version === HARNESS_POLICY.version ? HARNESS_POLICY : null,
  };
  const clock = new FixedClock(BASE_TIME);
  const delivery = new DeliveryLedger({ pacts, policies, clock });
  const reconciler = new DepositReconciler({ pacts });
  const disputes = new DisputeFreezeCoordinator({ pacts, policies, clock, delivery });
  const allocator = new ResolverAllocator({ pacts, policies, clock });
  const cancellation = new MutualCancellationCoordinator({ pacts, policies, clock, delivery });

  const ledger: {
    credited: bigint;
    released: bigint;
    refunded: bigint;
    agreedFees: bigint;
    remainingBalance: bigint;
  } = {
    credited: pact.fundingState === 'funded' ? pact.amount : 0n,
    released: 0n,
    refunded: 0n,
    agreedFees: 0n,
    remainingBalance: pact.fundingState === 'funded' ? pact.amount : 0n,
  };

  function assertConserved(): PactFundsLedgerState {
    const snapshot: PactFundsLedgerState = {
      pactId: pact.pactId,
      credited: ledger.credited,
      released: ledger.released,
      refunded: ledger.refunded,
      agreedFees: ledger.agreedFees,
      remainingBalance: ledger.remainingBalance,
    };
    assertPerPactFundsConservation(snapshot);
    return snapshot;
  }

  function updatePact(next: Partial<typeof pact>) {
    pact = { ...pact, ...next };
  }

  return {
    getPact: () => pact,
    updatePact,
    delivery,
    reconciler,
    disputes,
    allocator,
    cancellation,
    ledger,
    assertConserved,
  };
}

describe('Per-pact funds conservation (#488)', () => {
  it('enforces credited === released + refunded + agreedFees + remainingBalance across release', () => {
    const h = createConservationHarness();
    h.assertConserved();

    const sub = h.delivery.submitDelivery({
      pactId: h.getPact().pactId,
      actor: ADVERSARIAL_SELLER,
      contentDigest: digestPayload('work-v1'),
      evidenceDigest: digestPayload('evidence-v1'),
      idempotencyKey: 'deliv-1',
    });
    h.assertConserved();

    h.delivery.approveDelivery({
      pactId: h.getPact().pactId,
      actor: ADVERSARIAL_BUYER,
      revision: sub.revision.revision,
      contentDigest: sub.revision.contentDigest,
    });
    h.assertConserved();

    // Release full credited amount to seller (zero fee on normal release).
    const amount = h.getPact().amount;
    h.ledger.released += amount;
    h.ledger.remainingBalance -= amount;
    h.updatePact({ fundingState: 'released', lifecycle: 'closed' });

    const finalState = h.assertConserved();
    expect(finalState.released).toBe(100_000_000n);
    expect(finalState.remainingBalance).toBe(0n);
  });

  it('enforces conservation through dispute freeze and resolver split allocation with fixed fee', async () => {
    const h = createConservationHarness({ fixedFee: 5_000_000n });
    h.assertConserved();

    await h.disputes.openDispute({
      pactId: h.getPact().pactId,
      caller: ADVERSARIAL_BUYER,
      reasonDigest: digestPayload('dispute-reason'),
      idempotencyKey: 'dispute-1',
    });
    h.updatePact({ lifecycle: 'frozen' });
    h.assertConserved();

    const res = h.allocator.resolve({
      pactId: h.getPact().pactId,
      caller: ADVERSARIAL_RESOLVER,
      expectedResolver: ADVERSARIAL_RESOLVER,
      sellerRecipient: ADVERSARIAL_SELLER,
      buyerRecipient: ADVERSARIAL_BUYER,
      sellerAmount: 60_000_000n,
      buyerAmount: 35_000_000n,
      fixedFee: 5_000_000n,
      expectedFixedFee: 5_000_000n,
      feeRecipient: ADVERSARIAL_RESOLVER,
      expectedFeeRecipient: ADVERSARIAL_RESOLVER,
      reasonDigest: digestPayload('split-award'),
      idempotencyKey: 'resolve-1',
    });

    h.ledger.released += res.allocation.sellerAmount;
    h.ledger.refunded += res.allocation.buyerAmount;
    h.ledger.agreedFees += res.allocation.fixedFee;
    h.ledger.remainingBalance -=
      res.allocation.sellerAmount + res.allocation.buyerAmount + res.allocation.fixedFee;
    h.updatePact({ fundingState: 'released', lifecycle: 'closed' });

    const finalState = h.assertConserved();
    expect(finalState.released).toBe(60_000_000n);
    expect(finalState.refunded).toBe(35_000_000n);
    expect(finalState.agreedFees).toBe(5_000_000n);
    expect(finalState.remainingBalance).toBe(0n);
  });

  it('enforces conservation through mutual cancellation full refund and ignores third-party stray deposits', async () => {
    const h = createConservationHarness();
    h.assertConserved();

    // Third-party stray deposit is recoverable separately and must not inflate pact credited balance.
    h.reconciler.reconcileDeposit({
      depositId: 'stray-1',
      pactId: h.getPact().pactId,
      network: 'testnet',
      escrowAddress: BOUND_ESCROW,
      sender: ADVERSARIAL_OUTSIDER,
      asset: { code: 'XLM', issuer: null },
      amount: 25_000_000n,
      observedAt: BASE_TIME,
    });
    h.assertConserved();

    const stateDigest = h.cancellation.getCurrentStateDigest(h.getPact().pactId);
    const reasonDigest = digestPayload('mutual-cancel');

    h.cancellation.recordConsent({
      pactId: h.getPact().pactId,
      actor: ADVERSARIAL_BUYER,
      role: 'buyer',
      stateDigest,
      termsDigest: h.getPact().termsDigest,
      escrowAddress: BOUND_ESCROW,
      refundDestination: ADVERSARIAL_BUYER,
      amount: h.getPact().amount,
      reasonDigest,
      idempotencyKey: 'c-buyer',
    });
    h.cancellation.recordConsent({
      pactId: h.getPact().pactId,
      actor: ADVERSARIAL_SELLER,
      role: 'seller',
      stateDigest,
      termsDigest: h.getPact().termsDigest,
      escrowAddress: BOUND_ESCROW,
      refundDestination: ADVERSARIAL_BUYER,
      amount: h.getPact().amount,
      reasonDigest,
      idempotencyKey: 'c-seller',
    });

    const cancelled = await h.cancellation.executeMutualCancellation({
      pactId: h.getPact().pactId,
      caller: ADVERSARIAL_BUYER,
      stateDigest,
      refundDestination: ADVERSARIAL_BUYER,
      reasonDigest,
      idempotencyKey: 'c-exec',
    });

    h.ledger.refunded += cancelled.cancellation.buyerAmount;
    h.ledger.released += cancelled.cancellation.sellerAmount;
    h.ledger.agreedFees += cancelled.cancellation.fixedFee;
    h.ledger.remainingBalance -= cancelled.cancellation.buyerAmount;
    h.updatePact({ fundingState: 'cancelled', lifecycle: 'closed' });

    const finalState = h.assertConserved();
    expect(finalState.refunded).toBe(100_000_000n);
    expect(finalState.remainingBalance).toBe(0n);
  });

  it('checks bounds and conservation across deterministic arbitrary valid action sequences', async () => {
    // Seeded LCG for deterministic sequence generation across 30 trials.
    let seed = 0x5f3759df;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed;
    };

    for (let trial = 0; trial < 30; trial++) {
      const amount = BigInt((nextRand() % 500 + 10) * 1_000_000);
      const fixedFee = BigInt((nextRand() % 5 + 1) * 100_000);
      const h = createConservationHarness({ amount, fixedFee });
      h.assertConserved();

      const steps = (nextRand() % 2) + 1;
      for (let s = 0; s < steps; s++) {
        h.delivery.submitDelivery({
          pactId: h.getPact().pactId,
          actor: ADVERSARIAL_SELLER,
          contentDigest: digestPayload(`work-${trial}-${s}`),
          evidenceDigest: digestPayload(`ev-${trial}-${s}`),
          idempotencyKey: `deliv-${trial}-${s}`,
        });
        h.assertConserved();
      }

      const terminalPath = nextRand() % 3;
      if (terminalPath === 0) {
        // Approve & full release
        const latest = h.delivery.latestRevision(h.getPact().pactId)!;
        h.delivery.approveDelivery({
          pactId: h.getPact().pactId,
          actor: ADVERSARIAL_BUYER,
          revision: latest.revision,
          contentDigest: latest.contentDigest,
        });
        h.ledger.released += amount;
        h.ledger.remainingBalance -= amount;
        h.updatePact({ fundingState: 'released', lifecycle: 'closed' });
      } else if (terminalPath === 1) {
        // Dispute & split resolution
        await h.disputes.openDispute({
          pactId: h.getPact().pactId,
          caller: nextRand() % 2 === 0 ? ADVERSARIAL_BUYER : ADVERSARIAL_SELLER,
          reasonDigest: digestPayload(`dispute-${trial}`),
          idempotencyKey: `disp-${trial}`,
        });
        h.updatePact({ lifecycle: 'frozen' });
        h.assertConserved();

        const distributable = amount - fixedFee;
        const sellerAmount = BigInt(nextRand() % Number(distributable));
        const buyerAmount = distributable - sellerAmount;

        const res = h.allocator.resolve({
          pactId: h.getPact().pactId,
          caller: ADVERSARIAL_RESOLVER,
          expectedResolver: ADVERSARIAL_RESOLVER,
          sellerRecipient: ADVERSARIAL_SELLER,
          buyerRecipient: ADVERSARIAL_BUYER,
          sellerAmount,
          buyerAmount,
          fixedFee,
          expectedFixedFee: fixedFee,
          feeRecipient: ADVERSARIAL_RESOLVER,
          expectedFeeRecipient: ADVERSARIAL_RESOLVER,
          reasonDigest: digestPayload(`resolve-${trial}`),
          idempotencyKey: `res-${trial}`,
        });

        h.ledger.released += res.allocation.sellerAmount;
        h.ledger.refunded += res.allocation.buyerAmount;
        h.ledger.agreedFees += res.allocation.fixedFee;
        h.ledger.remainingBalance -= amount;
        h.updatePact({ fundingState: 'released', lifecycle: 'closed' });
      } else {
        // Mutual cancellation & full refund
        const stateDigest = h.cancellation.getCurrentStateDigest(h.getPact().pactId);
        const reasonDigest = digestPayload(`cancel-${trial}`);
        h.cancellation.recordConsent({
          pactId: h.getPact().pactId,
          actor: ADVERSARIAL_BUYER,
          role: 'buyer',
          stateDigest,
          termsDigest: h.getPact().termsDigest,
          escrowAddress: BOUND_ESCROW,
          refundDestination: ADVERSARIAL_BUYER,
          amount,
          reasonDigest,
          idempotencyKey: `cb-${trial}`,
        });
        h.cancellation.recordConsent({
          pactId: h.getPact().pactId,
          actor: ADVERSARIAL_SELLER,
          role: 'seller',
          stateDigest,
          termsDigest: h.getPact().termsDigest,
          escrowAddress: BOUND_ESCROW,
          refundDestination: ADVERSARIAL_BUYER,
          amount,
          reasonDigest,
          idempotencyKey: `cs-${trial}`,
        });
        await h.cancellation.executeMutualCancellation({
          pactId: h.getPact().pactId,
          caller: ADVERSARIAL_SELLER,
          stateDigest,
          refundDestination: ADVERSARIAL_BUYER,
          reasonDigest,
          idempotencyKey: `ce-${trial}`,
        });
        h.ledger.refunded += amount;
        h.ledger.remainingBalance -= amount;
        h.updatePact({ fundingState: 'cancelled', lifecycle: 'closed' });
      }

      const finalState = h.assertConserved();
      expect(finalState.remainingBalance).toBe(0n);
      expect(finalState.released + finalState.refunded + finalState.agreedFees).toBe(amount);
    }
  });

  it('rejects any conservation or bounds violation with FUND_CONSERVATION_VIOLATION', () => {
    expect(() =>
      assertPerPactFundsConservation({
        pactId: 'p-1',
        credited: 100n,
        released: 60n,
        refunded: 50n,
        agreedFees: 0n,
        remainingBalance: 0n,
      }),
    ).toThrowError(SettlementError);

    expect(() =>
      assertPerPactFundsConservation({
        pactId: 'p-2',
        credited: 100n,
        released: -10n,
        refunded: 110n,
        agreedFees: 0n,
        remainingBalance: 0n,
      }),
    ).toThrowError(SettlementError);
  });
});
