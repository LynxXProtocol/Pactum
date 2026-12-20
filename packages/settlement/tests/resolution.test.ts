import { describe, expect, it } from 'vitest';
import {
  FixedClock,
  ResolverAllocator,
  SettlementError,
  digestPayload,
  type ResolutionEvent,
} from '../src/index.js';
import {
  DEFAULT_POLICY,
  FIXTURE_ARBITRATOR,
  FIXTURE_BUYER,
  FIXTURE_NOW,
  FIXTURE_OUTSIDER,
  FIXTURE_SELLER,
  FixturePactReader,
  FixturePolicyReader,
  makePact,
} from './fixtures.js';

const REASON_DIGEST = digestPayload('disclosed-resolution-rationale-v1');

function setup(lifecycle: 'active' | 'frozen' | 'closed' = 'frozen') {
  const pacts = new FixturePactReader();
  const policies = new FixturePolicyReader([DEFAULT_POLICY]);
  const clock = new FixedClock(FIXTURE_NOW);
  const events: ResolutionEvent[] = [];

  const pact = makePact({
    lifecycle,
    amount: 1_000_000n,
  });
  pacts.put(pact);

  const allocator = new ResolverAllocator({
    pacts,
    policies,
    clock,
    onEvent: (event) => events.push(event),
  });

  return { pacts, policies, clock, events, pact, allocator };
}

describe('ResolverAllocator (#487)', () => {
  it('allocates a split resolution with exact sum and fixed fee, and replays idempotently', () => {
    const { pact, allocator, events } = setup('frozen');

    const first = allocator.resolve({
      pactId: pact.pactId,
      caller: FIXTURE_ARBITRATOR,
      expectedResolver: FIXTURE_ARBITRATOR,
      sellerRecipient: FIXTURE_SELLER,
      buyerRecipient: FIXTURE_BUYER,
      sellerAmount: 650_000n,
      buyerAmount: 300_000n,
      fixedFee: 50_000n,
      expectedFixedFee: 50_000n,
      feeRecipient: FIXTURE_ARBITRATOR,
      expectedFeeRecipient: FIXTURE_ARBITRATOR,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'res-1',
    });

    expect(first.duplicate).toBe(false);
    expect(first.allocation.outcomeKind).toBe('split_resolved');
    expect(first.allocation.status).toBe('allocated');
    expect(first.allocation.totalAmount).toBe(1_000_000n);

    const replay = allocator.resolve({
      pactId: pact.pactId,
      caller: FIXTURE_ARBITRATOR,
      expectedResolver: FIXTURE_ARBITRATOR,
      sellerRecipient: FIXTURE_SELLER,
      buyerRecipient: FIXTURE_BUYER,
      sellerAmount: 650_000n,
      buyerAmount: 300_000n,
      fixedFee: 50_000n,
      expectedFixedFee: 50_000n,
      feeRecipient: FIXTURE_ARBITRATOR,
      expectedFeeRecipient: FIXTURE_ARBITRATOR,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'res-1',
    });

    expect(replay.duplicate).toBe(true);
    expect(replay.allocation.resolutionDigest).toBe(first.allocation.resolutionDigest);
    expect(events.map((e) => e.type)).toEqual(['resolution.allocated', 'resolution.duplicate']);

    const executed = allocator.markExecuted(pact.pactId);
    expect(executed.status).toBe('executed');
    expect(allocator.markExecuted(pact.pactId).status).toBe('executed');
  });

  it('rejects non-resolver callers and party self-resolution', () => {
    const { pact, allocator } = setup('frozen');

    for (const caller of [FIXTURE_OUTSIDER, FIXTURE_BUYER, FIXTURE_SELLER]) {
      expect(() =>
        allocator.resolve({
          pactId: pact.pactId,
          caller,
          expectedResolver: FIXTURE_ARBITRATOR,
          sellerRecipient: FIXTURE_SELLER,
          buyerRecipient: FIXTURE_BUYER,
          sellerAmount: 1_000_000n,
          buyerAmount: 0n,
          fixedFee: 0n,
          expectedFixedFee: 0n,
          reasonDigest: REASON_DIGEST,
          idempotencyKey: `bad-${caller}`,
        }),
      ).toThrowError(SettlementError);
    }
  });

  it('rejects arbitrary recipient diversion and allocation sum mismatches', () => {
    const { pact, allocator } = setup('frozen');

    expect(() =>
      allocator.resolve({
        pactId: pact.pactId,
        caller: FIXTURE_ARBITRATOR,
        expectedResolver: FIXTURE_ARBITRATOR,
        sellerRecipient: FIXTURE_OUTSIDER,
        buyerRecipient: FIXTURE_BUYER,
        sellerAmount: 1_000_000n,
        buyerAmount: 0n,
        fixedFee: 0n,
        expectedFixedFee: 0n,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'divert-1',
      }),
    ).toThrowError(/RECIPIENT_MISMATCH|agreed pact seller/);

    expect(() =>
      allocator.resolve({
        pactId: pact.pactId,
        caller: FIXTURE_ARBITRATOR,
        expectedResolver: FIXTURE_ARBITRATOR,
        sellerRecipient: FIXTURE_SELLER,
        buyerRecipient: FIXTURE_BUYER,
        sellerAmount: 500_000n,
        buyerAmount: 400_000n,
        fixedFee: 0n,
        expectedFixedFee: 0n,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'sum-1',
      }),
    ).toThrowError(/escrowed pact amount/);
  });

  it('requires frozen lifecycle for dispute resolution and rejects conflicting replays', () => {
    const activeSetup = setup('active');
    expect(() =>
      activeSetup.allocator.resolve({
        pactId: activeSetup.pact.pactId,
        caller: FIXTURE_ARBITRATOR,
        expectedResolver: FIXTURE_ARBITRATOR,
        sellerRecipient: FIXTURE_SELLER,
        buyerRecipient: FIXTURE_BUYER,
        sellerAmount: 1_000_000n,
        buyerAmount: 0n,
        fixedFee: 0n,
        expectedFixedFee: 0n,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'not-frozen',
      }),
    ).toThrowError(/frozen/);

    const frozenSetup = setup('frozen');
    frozenSetup.allocator.resolve({
      pactId: frozenSetup.pact.pactId,
      caller: FIXTURE_ARBITRATOR,
      expectedResolver: FIXTURE_ARBITRATOR,
      sellerRecipient: FIXTURE_SELLER,
      buyerRecipient: FIXTURE_BUYER,
      sellerAmount: 1_000_000n,
      buyerAmount: 0n,
      fixedFee: 0n,
      expectedFixedFee: 0n,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'k1',
    });

    expect(() =>
      frozenSetup.allocator.resolve({
        pactId: frozenSetup.pact.pactId,
        caller: FIXTURE_ARBITRATOR,
        expectedResolver: FIXTURE_ARBITRATOR,
        sellerRecipient: FIXTURE_SELLER,
        buyerRecipient: FIXTURE_BUYER,
        sellerAmount: 0n,
        buyerAmount: 1_000_000n,
        fixedFee: 0n,
        expectedFixedFee: 0n,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'k2',
      }),
    ).toThrowError(/already been recorded/);
  });

  it('supports mutual cancellation only when both buyer and seller approve', () => {
    const { pact, allocator } = setup('active');

    expect(() =>
      allocator.mutualCancel({
        pactId: pact.pactId,
        buyer: FIXTURE_BUYER,
        seller: FIXTURE_SELLER,
        buyerApproved: true,
        sellerApproved: false,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'cancel-1',
      }),
    ).toThrowError(/Both buyer and seller approvals/);

    const res = allocator.mutualCancel({
      pactId: pact.pactId,
      buyer: FIXTURE_BUYER,
      seller: FIXTURE_SELLER,
      buyerApproved: true,
      sellerApproved: true,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'cancel-2',
    });

    expect(res.duplicate).toBe(false);
    expect(res.allocation.outcomeKind).toBe('cancelled');
    expect(res.allocation.buyerAmount).toBe(1_000_000n);
    expect(res.allocation.sellerAmount).toBe(0n);
  });
});
