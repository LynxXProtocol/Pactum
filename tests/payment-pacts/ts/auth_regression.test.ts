import { describe, expect, it } from 'vitest';
import {
  DomainError,
  formatOnChainId,
  parseBaseUnits,
  parseDecimalAmountToBaseUnits,
  parseOnChainId,
} from '../../../packages/domain/src/index.js';
import { isSettlementError } from '../../../packages/settlement/src/index.js';
import {
  ADVERSARIAL_BUYER,
  ADVERSARIAL_OUTSIDER,
  ADVERSARIAL_RESOLVER,
  ADVERSARIAL_SELLER,
  BASE_TIME,
  BOUND_ESCROW,
  createHarnessContext,
  makeHarnessPact,
} from './fixtures.js';

describe('Payment Pacts Authorization & Boundary Regression Harness (#477)', () => {
  it('rejects unsafe numeric IDs and fractional base units at the payment boundary', () => {
    expect(() => parseOnChainId(Number.MAX_SAFE_INTEGER + 1)).toThrow(DomainError);
    expect(formatOnChainId('18446744073709551610')).toBe('18446744073709551610');
    expect(() => parseBaseUnits('100.5')).toThrow(DomainError);
    expect(() => parseDecimalAmountToBaseUnits('1.00000001', 7)).toThrow(DomainError);
  });

  it('blocks adversarial seller/outsider from forging delivery approval or hijacking recovery', () => {
    const fundedPact = makeHarnessPact({ fundingState: 'funded' });
    const { delivery, reconciler } = createHarnessContext(fundedPact);

    // Outsider cannot submit delivery on behalf of seller.
    try {
      delivery.submitDelivery({
        pactId: fundedPact.pactId,
        caller: ADVERSARIAL_OUTSIDER,
        artifactPayload: 'forged-artifact',
        idempotencyKey: 'idem-outsider',
      });
      expect.unreachable('outsider must be rejected');
    } catch (err) {
      expect(isSettlementError(err)).toBe(true);
      if (isSettlementError(err)) {
        expect(err.code).toBe('SELLER_ROLE_REQUIRED');
      }
    }

    // Seller submits valid delivery, then tries to self-approve (buyer role required).
    const submitted = delivery.submitDelivery({
      pactId: fundedPact.pactId,
      caller: ADVERSARIAL_SELLER,
      artifactPayload: 'real-deliverable-v1',
      idempotencyKey: 'idem-seller-1',
    });

    try {
      delivery.approveDelivery({
        pactId: fundedPact.pactId,
        caller: ADVERSARIAL_SELLER,
        revision: submitted.revision.revision,
        approvedArtifactDigest: submitted.revision.artifactDigest,
      });
      expect.unreachable('seller cannot self-approve');
    } catch (err) {
      expect(isSettlementError(err)).toBe(true);
      if (isSettlementError(err)) {
        expect(err.code).toBe('BUYER_ROLE_REQUIRED');
      }
    }

    // Third-party deposit cannot be recovered by resolver or seller, only by sender.
    const thirdParty = reconciler.reconcileDeposit({
      depositId: 'dep-adv-1',
      pactId: fundedPact.pactId,
      network: 'testnet',
      escrowAddress: BOUND_ESCROW,
      sender: ADVERSARIAL_OUTSIDER,
      asset: { code: 'XLM', issuer: null },
      amount: 50_000_000n,
      observedAt: BASE_TIME,
    });

    expect(() =>
      reconciler.markRecovered({
        pactId: fundedPact.pactId,
        recoveryId: thirdParty.recoverableRecord!.recoveryId,
        caller: ADVERSARIAL_RESOLVER,
        recoveryTxHash: 'tx-hijack',
        recoveredAt: BASE_TIME + 10,
      }),
    ).toThrow();

    expect(() =>
      reconciler.markRecovered({
        pactId: fundedPact.pactId,
        recoveryId: thirdParty.recoverableRecord!.recoveryId,
        caller: ADVERSARIAL_BUYER,
        recoveryTxHash: 'tx-buyer-hijack',
        recoveredAt: BASE_TIME + 11,
      }),
    ).toThrow();
  });

  it('prevents replay with mutated payload on idempotent endpoints', () => {
    const fundedPact = makeHarnessPact({ fundingState: 'funded' });
    const { delivery } = createHarnessContext(fundedPact);

    const first = delivery.submitDelivery({
      pactId: fundedPact.pactId,
      caller: ADVERSARIAL_SELLER,
      artifactPayload: 'deliverable-a',
      idempotencyKey: 'shared-key',
    });
    const replay = delivery.submitDelivery({
      pactId: fundedPact.pactId,
      caller: ADVERSARIAL_SELLER,
      artifactPayload: 'deliverable-a',
      idempotencyKey: 'shared-key',
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.revision.revision).toBe(first.revision.revision);

    expect(() =>
      delivery.submitDelivery({
        pactId: fundedPact.pactId,
        caller: ADVERSARIAL_SELLER,
        artifactPayload: 'deliverable-b-mutated',
        idempotencyKey: 'shared-key',
      }),
    ).toThrow();
  });
});
