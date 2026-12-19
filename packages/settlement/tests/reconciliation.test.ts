import { describe, expect, it } from 'vitest';
import { DepositReconciler, isSettlementError } from '../src/index.js';
import type { PactReader, PactSnapshot } from '../src/types.js';
import {
  FIXTURE_BUYER,
  FIXTURE_ESCROW,
  FIXTURE_NOW,
  FIXTURE_OUTSIDER,
  FIXTURE_SELLER,
  FIXTURE_TERMS_DIGEST,
} from './fixtures.js';

function makeAwaitingPact(overrides: Partial<PactSnapshot> = {}): PactSnapshot {
  return {
    pactId: '101',
    network: 'testnet',
    asset: { code: 'XLM', issuer: null },
    amount: 100_000_000n, // 10 XLM
    escrowAddress: FIXTURE_ESCROW,
    buyer: FIXTURE_BUYER,
    seller: FIXTURE_SELLER,
    termsDigest: FIXTURE_TERMS_DIGEST,
    dueAt: FIXTURE_NOW + 86_400,
    fundingState: 'awaiting_funding',
    lifecycle: 'active',
    acceptedPolicyId: 'policy.testnet.launch',
    acceptedPolicyVersion: 3,
    ...overrides,
  };
}

function makeReader(pact: PactSnapshot): PactReader {
  return {
    get: (id) => (id === pact.pactId ? pact : null),
  };
}

describe('DepositReconciler (#482)', () => {
  it('funds an exact first buyer deposit directly from awaiting_funding', () => {
    const pact = makeAwaitingPact();
    const reconciler = new DepositReconciler({ pacts: makeReader(pact) });

    const result = reconciler.reconcileDeposit({
      depositId: 'dep-exact-first',
      pactId: pact.pactId,
      network: 'testnet',
      escrowAddress: FIXTURE_ESCROW,
      sender: FIXTURE_BUYER,
      asset: { code: 'XLM', issuer: null },
      amount: pact.amount,
      observedAt: FIXTURE_NOW,
    });

    expect(result.classification).toBe('exact_funding');
    expect(result.countsTowardFunding).toBe(true);
    expect(result.fundingState).toBe('funded');
    expect(result.creditedAmount).toBe(pact.amount);
    expect(result.shortfall).toBe(0n);
    expect(result.excessDelta).toBe(0n);
  });

  it('keeps partial buyer deposits in funding_pending until exact amount is reached', () => {
    const pact = makeAwaitingPact();
    const reconciler = new DepositReconciler({ pacts: makeReader(pact) });

    const first = reconciler.reconcileDeposit({
      depositId: 'dep-1',
      pactId: pact.pactId,
      network: 'testnet',
      escrowAddress: FIXTURE_ESCROW,
      sender: FIXTURE_BUYER,
      asset: { code: 'XLM', issuer: null },
      amount: 40_000_000n,
      observedAt: FIXTURE_NOW,
    });

    expect(first.classification).toBe('partial_funding');
    expect(first.countsTowardFunding).toBe(true);
    expect(first.fundingState).toBe('funding_pending');
    expect(first.shortfall).toBe(60_000_000n);

    const second = reconciler.reconcileDeposit({
      depositId: 'dep-2',
      pactId: pact.pactId,
      network: 'testnet',
      escrowAddress: FIXTURE_ESCROW,
      sender: FIXTURE_BUYER,
      asset: { code: 'XLM', issuer: null },
      amount: 60_000_000n,
      observedAt: FIXTURE_NOW + 10,
    });

    expect(second.classification).toBe('exact_funding');
    expect(second.fundingState).toBe('funded');
    expect(second.shortfall).toBe(0n);
    expect(second.excessDelta).toBe(0n);
  });

  it('quarantines third-party deposits as recoverable to original sender without crediting funding', () => {
    const pact = makeAwaitingPact();
    const reconciler = new DepositReconciler({ pacts: makeReader(pact) });

    const res = reconciler.reconcileDeposit({
      depositId: 'dep-third-party',
      pactId: pact.pactId,
      network: 'testnet',
      escrowAddress: FIXTURE_ESCROW,
      sender: FIXTURE_OUTSIDER,
      asset: { code: 'XLM', issuer: null },
      amount: 100_000_000n,
      observedAt: FIXTURE_NOW,
    });

    expect(res.classification).toBe('third_party_deposit');
    expect(res.countsTowardFunding).toBe(false);
    expect(res.fundingState).toBe('awaiting_funding');
    expect(res.creditedAmount).toBe(0n);
    expect(res.recoverableRecord?.returnTarget).toBe(FIXTURE_OUTSIDER);
    expect(res.recoverableRecord?.amount).toBe(100_000_000n);

    const state = reconciler.getFundingState(pact.pactId);
    expect(state.recoverableTotal).toBe(100_000_000n);
    expect(state.fundingState).toBe('awaiting_funding');
  });

  it('tracks over-funding excess as recoverable to buyer and enforces recovery ownership', () => {
    const pact = makeAwaitingPact();
    const reconciler = new DepositReconciler({ pacts: makeReader(pact) });

    const over = reconciler.reconcileDeposit({
      depositId: 'dep-over',
      pactId: pact.pactId,
      network: 'testnet',
      escrowAddress: FIXTURE_ESCROW,
      sender: FIXTURE_BUYER,
      asset: { code: 'XLM', issuer: null },
      amount: 125_000_000n,
      observedAt: FIXTURE_NOW,
    });

    expect(over.classification).toBe('over_funding');
    expect(over.fundingState).toBe('funded');
    expect(over.excessDelta).toBe(25_000_000n);
    expect(over.recoverableRecord?.returnTarget).toBe(FIXTURE_BUYER);

    const recoveryId = over.recoverableRecord!.recoveryId;

    // Outsider cannot claim buyer's over-funding excess.
    try {
      reconciler.markRecovered({
        pactId: pact.pactId,
        recoveryId,
        caller: FIXTURE_OUTSIDER,
        recoveryTxHash: 'tx-outsider',
        recoveredAt: FIXTURE_NOW + 50,
      });
      expect.unreachable('should reject unauthorized recovery');
    } catch (err) {
      expect(isSettlementError(err)).toBe(true);
      if (isSettlementError(err)) {
        expect(err.code).toBe('RECOVERY_UNAUTHORIZED');
      }
    }

    const recovered = reconciler.markRecovered({
      pactId: pact.pactId,
      recoveryId,
      caller: FIXTURE_BUYER,
      recoveryTxHash: 'tx-buyer-refund',
      recoveredAt: FIXTURE_NOW + 60,
    });
    expect(recovered.status).toBe('recovered');
    expect(reconciler.getFundingState(pact.pactId).recoverableTotal).toBe(0n);
  });

  it('is idempotent on identical deposit replays and fails closed on conflicting reuse', () => {
    const pact = makeAwaitingPact();
    const reconciler = new DepositReconciler({ pacts: makeReader(pact) });
    const deposit = {
      depositId: 'dep-replay',
      pactId: pact.pactId,
      network: 'testnet' as const,
      escrowAddress: FIXTURE_ESCROW,
      sender: FIXTURE_BUYER,
      asset: { code: 'XLM', issuer: null },
      amount: 50_000_000n,
      observedAt: FIXTURE_NOW,
    };

    const first = reconciler.reconcileDeposit(deposit);
    const replay = reconciler.reconcileDeposit(deposit);
    expect(first.idempotentReplay).toBe(false);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.creditedAmount).toBe(50_000_000n);

    expect(() =>
      reconciler.reconcileDeposit({
        ...deposit,
        amount: 60_000_000n,
      }),
    ).toThrow();
  });
});
