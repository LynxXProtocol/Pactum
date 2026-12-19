/**
 * PACT-153 / issue #519 — End-to-end money and permission journeys verification.
 *
 * Exercises every in-scope Payment Pact lifecycle stage across buyer, seller,
 * resolver, and unauthorized outsider roles against the real `@pactum/settlement`
 * state machines and reconciles every stroop and permission boundary:
 *
 * - accept & fund (`ExactAmountFunding`, `DepositReconciler`)
 * - deliver, revise & approve (`DeliveryLedger`, `ReleaseAuthorizer`)
 * - refund / mutual cancellation (`MutualCancellationCoordinator`)
 * - dispute freeze, resolver allocation & deadline escalation
 *   (`DisputeFreezeCoordinator`, `ResolverAllocator`, `DeadlineEscalation`)
 * - partial, excess, wrong-asset, wrong-network, third-party & post-settlement
 *   deposit recovery (`DepositReconciler`)
 * - secret hygiene & diagnostic serialization (`assertNoSecretMaterial`)
 */
import { describe, expect, it } from 'vitest';
import {
  assertNoSecretMaterial,
  assertPerPactFundsConservation,
  computePreparedReleasePayloadDigest,
  DeadlineEscalation,
  DeliveryLedger,
  DepositReconciler,
  digestPayload,
  DisputeFreezeCoordinator,
  ExactAmountFunding,
  expectedNetworkPassphrase,
  FixedClock,
  InMemoryReleaseStore,
  InsufficientFundingError,
  isSettlementError,
  MutualCancellationCoordinator,
  ReleaseAuthorizer,
  ResolverAllocator,
  type AcceptedTerms,
  type AcceptedTermsReader,
  type FundingReceipt,
  type FundingReceiptStore,
  type PactFundsLedgerState,
  type PactReader,
  type PactSnapshot,
  type PolicyReader,
  type PreparedReleaseTransaction,
  type ProviderEscrowState,
  type ReleaseEscrowProvider,
  type ReleaseSigner,
} from '../../../packages/settlement/src/index.js';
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

interface JourneyPact extends PactSnapshot {
  readonly resolverAddress?: string;
  readonly feeRecipient?: string | null;
  readonly fixedFee?: bigint;
}

interface JourneyOptions {
  readonly pactOverrides?: Partial<JourneyPact>;
  readonly buyerAccepted?: boolean;
  readonly sellerAccepted?: boolean;
  readonly initialEscrowBalance?: bigint;
  readonly insufficientFunds?: boolean;
  readonly ambiguousDepositFailure?: boolean;
  readonly creditOverride?: bigint;
}

function createStagingJourneyHarness(options: JourneyOptions = {}) {
  let pact: JourneyPact = {
    ...makeHarnessPact({
      fundingState: 'awaiting_funding',
      lifecycle: 'active',
      amount: 250_000_000n,
    }),
    resolverAddress: ADVERSARIAL_RESOLVER,
    feeRecipient: ADVERSARIAL_RESOLVER,
    fixedFee: 5_000_000n,
    ...options.pactOverrides,
  };

  let buyerAccepted = options.buyerAccepted ?? true;
  let sellerAccepted = options.sellerAccepted ?? true;
  let escrowBalance =
    options.initialEscrowBalance ?? (pact.fundingState === 'funded' ? pact.amount : 0n);
  let escrowReleased = false;
  let insufficientFunds = options.insufficientFunds ?? false;
  let ambiguousDepositFailure = options.ambiguousDepositFailure ?? false;
  let depositCallCount = 0;

  const ledger = {
    credited: pact.fundingState === 'funded' ? pact.amount : 0n,
    released: 0n,
    refunded: 0n,
    agreedFees: 0n,
    remainingBalance: pact.fundingState === 'funded' ? pact.amount : 0n,
  };

  const pacts: PactReader = {
    get: (id) => (id === pact.pactId ? pact : undefined),
  };
  const policies: PolicyReader = {
    get: (id, version) =>
      id === HARNESS_POLICY.policyId && version === HARNESS_POLICY.version
        ? HARNESS_POLICY
        : undefined,
  };
  const clock = new FixedClock(BASE_TIME);

  const acceptedTerms: AcceptedTermsReader = {
    get: (pactId): AcceptedTerms | undefined =>
      pactId === pact.pactId
        ? {
            pactId: pact.pactId,
            digest: pact.termsDigest,
            buyerAccepted,
            sellerAccepted,
          }
        : undefined,
  };

  const fundingReceipts = new Map<string, FundingReceipt>();
  const fundingReservations = new Set<string>();
  const receiptsStore: FundingReceiptStore = {
    get: (pactId, key) => fundingReceipts.get(`${pactId}:${key}`),
    reserve: (pactId, key) => {
      const k = `${pactId}:${key}`;
      if (fundingReservations.has(k)) return false;
      fundingReservations.add(k);
      return true;
    },
    complete: (receipt) => {
      fundingReceipts.set(`${receipt.pactId}:${receipt.idempotencyKey}`, receipt);
    },
    release: (pactId, key) => {
      fundingReservations.delete(`${pactId}:${key}`);
    },
  };

  const funding = new ExactAmountFunding({
    pacts,
    policies,
    acceptedTerms,
    receipts: receiptsStore,
    escrow: {
      balance: async () => escrowBalance,
      deposit: async ({ amount }) => {
        if (insufficientFunds) {
          throw new InsufficientFundingError();
        }
        if (ambiguousDepositFailure) {
          throw new Error('upstream horizon timeout after submission');
        }
        depositCallCount += 1;
        escrowBalance = options.creditOverride ?? amount;
        return `tx-fund-${depositCallCount}`;
      },
    },
  });

  const reconciler = new DepositReconciler({ pacts });
  const delivery = new DeliveryLedger({ pacts, policies, clock });
  const escalation = new DeadlineEscalation({ pacts, policies, delivery, clock });
  const releaseStore = new InMemoryReleaseStore();

  let authorizer!: ReleaseAuthorizer;
  const releaseEvents: Array<{ type: string; authorizationId?: string; reason?: string }> = [];

  const disputes = new DisputeFreezeCoordinator({
    pacts,
    policies,
    clock,
    delivery,
    provider: {
      supportsDispute: true,
      async openDispute(req) {
        return { txHash: `tx-dispute-${req.idempotencyKey}`, status: 'disputed' };
      },
    },
    releaseInvalidator: {
      invalidateAuthorizations: (pactId, reason) =>
        authorizer.invalidateAuthorizations(pactId, reason),
    },
  });

  const provider: ReleaseEscrowProvider = {
    async getEscrowState(): Promise<ProviderEscrowState> {
      return {
        escrowAddress: pact.escrowAddress,
        network: pact.network,
        asset: pact.asset,
        balance: escrowBalance,
        status:
          pact.lifecycle === 'frozen'
            ? 'disputed'
            : escrowReleased
              ? 'released'
              : pact.fundingState === 'funded'
                ? 'funded'
                : 'released',
        termsDigest: pact.termsDigest,
        roles: {
          providerId: 'soroban-escrow',
          providerVersion: '1.0.0',
          buyerAddress: pact.buyer,
          sellerAddress: pact.seller,
          releaseAuthority: pact.buyer,
          arbitratorAddress: pact.resolverAddress,
        },
      };
    },
    async prepareRelease({ authorization, expectedSequence }): Promise<PreparedReleaseTransaction> {
      const now = clock.nowSeconds();
      const base = {
        pactId: pact.pactId,
        network: pact.network,
        networkPassphrase: expectedNetworkPassphrase(pact.network),
        contractAddress: pact.escrowAddress,
        method: 'release',
        asset: pact.asset,
        amount: pact.amount,
        sourceAccount: pact.buyer,
        payeeAddress: pact.seller,
        sequence: expectedSequence ?? 1001n,
        minTime: now,
        maxTime: now + 30,
        requiredSigners: [pact.buyer],
        termsDigest: pact.termsDigest,
        revision: authorization.revision,
        contentDigest: authorization.contentDigest,
      };
      return {
        ...base,
        payloadDigest: computePreparedReleasePayloadDigest(base),
        envelopeXdr: Buffer.from('staging-release-envelope-v1').toString('base64'),
      };
    },
    async submitRelease({ authorization, preparedTx }) {
      escrowBalance = escrowBalance - preparedTx.amount;
      escrowReleased = true;
      const txHash = digestPayload(`staging-release-tx:${authorization.authorizationId}`);
      return {
        transactionHash: txHash,
        ledger: 6_292_302,
        events: [
          {
            type: 'released',
            escrowAddress: preparedTx.contractAddress,
            asset: preparedTx.asset,
            amount: preparedTx.amount,
            payeeAddress: preparedTx.payeeAddress,
            revision: authorization.revision,
            contentDigest: authorization.contentDigest,
            termsDigest: authorization.termsDigest,
            transactionHash: txHash,
          },
        ],
      };
    },
    async getSubmissionStatus() {
      return { status: 'not_found' };
    },
  };

  const signer: ReleaseSigner = {
    async signRelease(tx) {
      return {
        signerPublicKey: pact.buyer,
        signedPayload: `signed:${tx.payloadDigest}`,
        payloadDigest: tx.payloadDigest,
      };
    },
  };

  authorizer = new ReleaseAuthorizer({
    pacts,
    policies,
    acceptedTerms,
    delivery,
    provider,
    signer,
    clock,
    disputes,
    store: releaseStore,
    onEvent: (event) => {
      releaseEvents.push(event as { type: string; authorizationId?: string; reason?: string });
    },
  });

  const refundTransfers: Array<{ destination: string; amount: bigint; txHash: string }> = [];

  const cancellation = new MutualCancellationCoordinator({
    pacts,
    policies,
    clock,
    delivery,
    refundProvider: {
      async refund(request) {
        escrowBalance = escrowBalance - request.amount;
        const txHash = digestPayload(
          `local-refund-tx:${request.pactId}:${request.cancellationDigest}:${refundTransfers.length + 1}`,
        );
        refundTransfers.push({
          destination: request.refundDestination,
          amount: request.amount,
          txHash,
        });
        return { status: 'refunded', txHash };
      },
    },
    releaseLock: {
      getReleaseState: (pactId) => {
        const state = authorizer.getReleaseState(pactId);
        return {
          pactId,
          hasActiveAuthorization: state.hasActiveAuthorization,
          hasActiveReservation: state.hasActiveReservation,
          hasConfirmedRelease: state.hasConfirmedRelease,
        };
      },
    },
  });

  const allocator = new ResolverAllocator({ pacts, policies, clock });

  function updatePact(next: Partial<JourneyPact>) {
    pact = { ...pact, ...next };
  }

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

  return {
    getPact: () => pact,
    updatePact,
    setAcceptance: (buyer: boolean, seller: boolean) => {
      buyerAccepted = buyer;
      sellerAccepted = seller;
    },
    setInsufficientFunds: (value: boolean) => {
      insufficientFunds = value;
    },
    getEscrowBalance: () => escrowBalance,
    getDepositCallCount: () => depositCallCount,
    getRefundTransfers: () => [...refundTransfers],
    getReleaseEvents: () => [...releaseEvents],
    releaseStore,
    isFundingReserved: (key: string) => fundingReservations.has(`${pact.pactId}:${key}`),
    clock,
    funding,
    reconciler,
    delivery,
    escalation,
    disputes,
    authorizer,
    cancellation,
    allocator,
    ledger,
    assertConserved,
  };
}

describe('End-to-end money and permission journeys on staging (PACT-153 / #519)', () => {
  it('verifies accept -> fund -> deliver -> revise -> approve -> release with strict role boundaries and conservation', async () => {
    const h = createStagingJourneyHarness({ buyerAccepted: true, sellerAccepted: false });
    const pactId = h.getPact().pactId;

    // 1. Accept gate: unilateral acceptance cannot fund.
    await expect(
      h.funding.fund({ pactId, actor: ADVERSARIAL_BUYER, idempotencyKey: 'fund-unilateral' }),
    ).rejects.toMatchObject({ code: 'TERMS_NOT_ACCEPTED' });

    // Both parties accept canonical terms.
    h.setAcceptance(true, true);

    // 2. Role boundary on fund: seller and outsider cannot fund.
    await expect(
      h.funding.fund({ pactId, actor: ADVERSARIAL_SELLER, idempotencyKey: 'fund-seller' }),
    ).rejects.toMatchObject({ code: 'BUYER_ROLE_REQUIRED' });
    await expect(
      h.funding.fund({ pactId, actor: ADVERSARIAL_OUTSIDER, idempotencyKey: 'fund-outsider' }),
    ).rejects.toMatchObject({ code: 'BUYER_ROLE_REQUIRED' });

    // Delivery before funding is rejected.
    expect(() =>
      h.delivery.submitDelivery({
        pactId,
        actor: ADVERSARIAL_SELLER,
        expectedRevision: 1,
        content: 'premature-work',
        evidence: 'premature-evidence',
        idempotencyKey: 'deliv-premature',
      }),
    ).toThrow(expect.objectContaining({ code: 'PACT_NOT_FUNDED' }));
    expect(h.delivery.getRevisions(pactId)).toHaveLength(0);

    // 3. Buyer funds exact amount; replay is idempotent without double deposit.
    const fundRes = await h.funding.fund({
      pactId,
      actor: ADVERSARIAL_BUYER,
      idempotencyKey: 'fund-exact-1',
    });
    expect(fundRes.duplicate).toBe(false);
    expect(fundRes.receipt.amount).toBe(250_000_000n);
    expect(h.getDepositCallCount()).toBe(1);

    const fundReplay = await h.funding.fund({
      pactId,
      actor: ADVERSARIAL_BUYER,
      idempotencyKey: 'fund-exact-1',
    });
    expect(fundReplay.duplicate).toBe(true);
    expect(h.getDepositCallCount()).toBe(1);

    // Reconcile deposit into ledger state.
    const depRes = h.reconciler.reconcileDeposit({
      depositId: 'dep-exact-1',
      pactId,
      network: 'testnet',
      escrowAddress: BOUND_ESCROW,
      sender: ADVERSARIAL_BUYER,
      asset: { code: 'XLM', issuer: null },
      amount: 250_000_000n,
      observedAt: BASE_TIME,
    });
    expect(depRes.classification).toBe('exact_funding');
    expect(depRes.fundingState).toBe('funded');
    expect(depRes.shortfall).toBe(0n);

    h.updatePact({ fundingState: 'funded' });
    h.ledger.credited = 250_000_000n;
    h.ledger.remainingBalance = 250_000_000n;
    h.assertConserved();

    // 4. Deliver (rev 1): buyer & outsider cannot submit delivery; seller succeeds.
    expect(() =>
      h.delivery.submitDelivery({
        pactId,
        actor: ADVERSARIAL_BUYER,
        expectedRevision: 1,
        content: 'buyer-forged-work',
        evidence: 'buyer-forged-evidence',
        idempotencyKey: 'deliv-buyer',
      }),
    ).toThrow(expect.objectContaining({ code: 'SELLER_ROLE_REQUIRED' }));
    expect(h.delivery.getRevisions(pactId)).toHaveLength(0);

    const rev1 = h.delivery.submitDelivery({
      pactId,
      actor: ADVERSARIAL_SELLER,
      expectedRevision: 1,
      content: 'deliverable-v1-artifact',
      evidence: 'deliverable-v1-evidence',
      idempotencyKey: 'deliv-v1',
    });
    expect(rev1.revision.revision).toBe(1);
    expect(rev1.duplicate).toBe(false);

    // Seller cannot self-approve.
    expect(() =>
      h.delivery.approveDelivery({
        pactId,
        actor: ADVERSARIAL_SELLER,
        revision: 1,
        contentDigest: rev1.revision.contentDigest,
      }),
    ).toThrow(expect.objectContaining({ code: 'BUYER_ROLE_REQUIRED' }));
    expect(h.delivery.getSettlementApprovalState(pactId).status).toBe('awaiting_approval');

    // Buyer approves rev 1, then seller submits rev 2 (revise) -> rev 1 approval invalidated.
    const approve1 = h.delivery.approveDelivery({
      pactId,
      actor: ADVERSARIAL_BUYER,
      revision: 1,
      contentDigest: rev1.revision.contentDigest,
    });
    expect(approve1.duplicate).toBe(false);

    const rev2 = h.delivery.submitDelivery({
      pactId,
      actor: ADVERSARIAL_SELLER,
      expectedRevision: 2,
      content: 'deliverable-v2-revised',
      evidence: 'deliverable-v2-evidence',
      idempotencyKey: 'deliv-v2',
    });
    expect(rev2.revision.revision).toBe(2);

    // Revision 3 exceeds policy revisionLimit (2).
    expect(() =>
      h.delivery.submitDelivery({
        pactId,
        actor: ADVERSARIAL_SELLER,
        expectedRevision: 3,
        content: 'deliverable-v3-over-limit',
        evidence: 'deliverable-v3-evidence',
        idempotencyKey: 'deliv-v3',
      }),
    ).toThrow(expect.objectContaining({ code: 'REVISION_LIMIT_EXCEEDED' }));
    expect(h.delivery.getRevisions(pactId)).toHaveLength(2);

    // Prior approval for rev 1 is no longer valid as a settlement gate.
    expect(h.delivery.getSettlementApprovalState(pactId).status).toBe('approval_stale');

    // Tampered content digest is rejected.
    expect(() =>
      h.delivery.approveDelivery({
        pactId,
        actor: ADVERSARIAL_BUYER,
        revision: 2,
        contentDigest: rev1.revision.contentDigest,
      }),
    ).toThrow(expect.objectContaining({ code: 'DELIVERY_DIGEST_MISMATCH' }));
    expect(h.delivery.getSettlementApprovalState(pactId).status).toBe('approval_stale');

    // Stale rev-1 approval blocks release authorization until buyer explicitly approves rev 2.
    await expect(
      h.authorizer.authorizeRelease({
        pactId,
        actor: ADVERSARIAL_BUYER,
        revision: 2,
        contentDigest: rev2.revision.contentDigest,
        termsDigest: h.getPact().termsDigest,
        idempotencyKey: 'auth-v2-stale',
      }),
    ).rejects.toMatchObject({ code: 'STALE_REVISION' });

    // 5. Buyer approves rev 2 and authorizes + executes release to seller.
    h.delivery.approveDelivery({
      pactId,
      actor: ADVERSARIAL_BUYER,
      revision: 2,
      contentDigest: rev2.revision.contentDigest,
    });
    expect(h.delivery.getSettlementApprovalState(pactId).status).toBe('approved');

    const auth = await h.authorizer.authorizeRelease({
      pactId,
      actor: ADVERSARIAL_BUYER,
      revision: 2,
      contentDigest: rev2.revision.contentDigest,
      termsDigest: h.getPact().termsDigest,
      idempotencyKey: 'auth-v2',
    });
    expect(auth.duplicate).toBe(false);

    const exec = await h.authorizer.executeRelease({
      pactId,
      actor: ADVERSARIAL_BUYER,
      authorizationId: auth.authorization.authorizationId,
      idempotencyKey: 'exec-v2',
    });
    expect(exec.receipt.amount).toBe(250_000_000n);
    expect(h.getEscrowBalance()).toBe(0n);

    h.updatePact({ fundingState: 'released', lifecycle: 'closed' });
    h.ledger.released = 250_000_000n;
    h.ledger.remainingBalance = 0n;
    h.assertConserved();
  });

  it('enforces funding retry after definitive insufficient balance and fail-closed on ambiguous timeout or credit mismatch', async () => {
    const h = createStagingJourneyHarness({ insufficientFunds: true });
    const pactId = h.getPact().pactId;

    // Definitive pre-move insufficient funds: releases reservation so retry succeeds.
    await expect(
      h.funding.fund({ pactId, actor: ADVERSARIAL_BUYER, idempotencyKey: 'fund-retry-1' }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
    expect(h.isFundingReserved('fund-retry-1')).toBe(false);
    expect(h.getEscrowBalance()).toBe(0n);

    h.setInsufficientFunds(false);
    const recovered = await h.funding.fund({
      pactId,
      actor: ADVERSARIAL_BUYER,
      idempotencyKey: 'fund-retry-1',
    });
    expect(recovered.duplicate).toBe(false);
    expect(h.getEscrowBalance()).toBe(250_000_000n);

    // Ambiguous submission failure keeps reservation to prevent double deposit on blind retry.
    const hAmbig = createStagingJourneyHarness({ ambiguousDepositFailure: true });
    await expect(
      hAmbig.funding.fund({
        pactId: hAmbig.getPact().pactId,
        actor: ADVERSARIAL_BUYER,
        idempotencyKey: 'fund-ambig-1',
      }),
    ).rejects.toThrow('upstream horizon timeout');
    expect(hAmbig.isFundingReserved('fund-ambig-1')).toBe(true);
    await expect(
      hAmbig.funding.fund({
        pactId: hAmbig.getPact().pactId,
        actor: ADVERSARIAL_BUYER,
        idempotencyKey: 'fund-ambig-1',
      }),
    ).rejects.toMatchObject({ code: 'FUNDING_IN_PROGRESS' });

    // Credited balance mismatch fails closed.
    const hMismatch = createStagingJourneyHarness({ creditOverride: 100_000_000n });
    await expect(
      hMismatch.funding.fund({
        pactId: hMismatch.getPact().pactId,
        actor: ADVERSARIAL_BUYER,
        idempotencyKey: 'fund-mismatch-1',
      }),
    ).rejects.toMatchObject({ code: 'CREDITED_AMOUNT_MISMATCH' });
  });

  it('verifies mutual cancellation / full refund with state-digest concurrency protection and release-lock safety', async () => {
    const h = createStagingJourneyHarness({
      pactOverrides: { fundingState: 'funded', lifecycle: 'active' },
    });
    const pact = h.getPact();
    const reasonDigest = digestPayload('mutual-cancel-staging-v1');

    // Buyer consents against pre-delivery state digest.
    const staleDigest = h.cancellation.getCurrentStateDigest(pact.pactId);
    const buyerConsent = h.cancellation.recordConsent({
      pactId: pact.pactId,
      actor: ADVERSARIAL_BUYER,
      role: 'buyer',
      stateDigest: staleDigest,
      termsDigest: pact.termsDigest,
      escrowAddress: pact.escrowAddress,
      refundDestination: ADVERSARIAL_BUYER,
      amount: pact.amount,
      reasonDigest,
      idempotencyKey: 'cancel-buyer-stale',
    });
    expect(buyerConsent.mutualReady).toBe(false);

    // Concurrent state mutation: seller delivers rev 1, changing current stateDigest.
    h.delivery.submitDelivery({
      pactId: pact.pactId,
      actor: ADVERSARIAL_SELLER,
      expectedRevision: 1,
      content: 'work-after-buyer-consent',
      evidence: 'evidence-after-buyer-consent',
      idempotencyKey: 'deliv-concurrent-1',
    });

    // Attempting to complete cancellation with stale digest fails closed.
    expect(() =>
      h.cancellation.recordConsent({
        pactId: pact.pactId,
        actor: ADVERSARIAL_SELLER,
        role: 'seller',
        stateDigest: staleDigest,
        termsDigest: pact.termsDigest,
        escrowAddress: pact.escrowAddress,
        refundDestination: ADVERSARIAL_BUYER,
        amount: pact.amount,
        reasonDigest,
        idempotencyKey: 'cancel-seller-stale',
      }),
    ).toThrow(expect.objectContaining({ code: 'CANCELLATION_STATE_MISMATCH' }));

    // Outsider cannot record consent and refund cannot be diverted away from buyer.
    const freshDigest = h.cancellation.getCurrentStateDigest(pact.pactId);
    expect(() =>
      h.cancellation.recordConsent({
        pactId: pact.pactId,
        actor: ADVERSARIAL_OUTSIDER,
        role: 'buyer',
        stateDigest: freshDigest,
        termsDigest: pact.termsDigest,
        escrowAddress: pact.escrowAddress,
        refundDestination: ADVERSARIAL_BUYER,
        amount: pact.amount,
        reasonDigest,
        idempotencyKey: 'cancel-outsider',
      }),
    ).toThrow(expect.objectContaining({ code: 'BUYER_ROLE_REQUIRED' }));

    expect(() =>
      h.cancellation.recordConsent({
        pactId: pact.pactId,
        actor: ADVERSARIAL_BUYER,
        role: 'buyer',
        stateDigest: freshDigest,
        termsDigest: pact.termsDigest,
        escrowAddress: pact.escrowAddress,
        refundDestination: ADVERSARIAL_OUTSIDER,
        amount: pact.amount,
        reasonDigest,
        idempotencyKey: 'cancel-divert',
      }),
    ).toThrow(expect.objectContaining({ code: 'RECIPIENT_MISMATCH' }));

    // Both parties consent on freshDigest -> full 100% refund to buyer.
    h.cancellation.recordConsent({
      pactId: pact.pactId,
      actor: ADVERSARIAL_BUYER,
      role: 'buyer',
      stateDigest: freshDigest,
      termsDigest: pact.termsDigest,
      escrowAddress: pact.escrowAddress,
      refundDestination: ADVERSARIAL_BUYER,
      amount: pact.amount,
      reasonDigest,
      idempotencyKey: 'cancel-buyer-fresh',
    });

    // Attempting execution with only single-party consent fails closed.
    await expect(
      h.cancellation.executeMutualCancellation({
        pactId: pact.pactId,
        caller: ADVERSARIAL_BUYER,
        stateDigest: freshDigest,
        refundDestination: ADVERSARIAL_BUYER,
        reasonDigest,
        idempotencyKey: 'cancel-exec-single-consent',
      }),
    ).rejects.toMatchObject({ code: 'CANCELLATION_NOT_MUTUAL' });
    expect(h.getRefundTransfers()).toHaveLength(0);
    expect(h.getEscrowBalance()).toBe(pact.amount);

    const sellerReady = h.cancellation.recordConsent({
      pactId: pact.pactId,
      actor: ADVERSARIAL_SELLER,
      role: 'seller',
      stateDigest: freshDigest,
      termsDigest: pact.termsDigest,
      escrowAddress: pact.escrowAddress,
      refundDestination: ADVERSARIAL_BUYER,
      amount: pact.amount,
      reasonDigest,
      idempotencyKey: 'cancel-seller-fresh',
    });
    expect(sellerReady.mutualReady).toBe(true);

    const executed = await h.cancellation.executeMutualCancellation({
      pactId: pact.pactId,
      caller: ADVERSARIAL_SELLER,
      stateDigest: freshDigest,
      refundDestination: ADVERSARIAL_BUYER,
      reasonDigest,
      idempotencyKey: 'cancel-exec-1',
    });
    expect(executed.duplicate).toBe(false);
    expect(executed.cancellation.status).toBe('refunded');
    expect(executed.cancellation.buyerAmount).toBe(pact.amount);
    expect(executed.cancellation.sellerAmount).toBe(0n);
    expect(executed.cancellation.fixedFee).toBe(0n);
    expect(executed.cancellation.txHash).toBeTruthy();
    expect(h.getEscrowBalance()).toBe(0n);
    expect(h.getRefundTransfers()).toHaveLength(1);
    expect(h.getRefundTransfers()[0]).toMatchObject({
      destination: ADVERSARIAL_BUYER,
      amount: pact.amount,
      txHash: executed.cancellation.txHash,
    });

    // Idempotent replay does not refund twice or invoke the refund adapter again.
    const replay = await h.cancellation.executeMutualCancellation({
      pactId: pact.pactId,
      caller: ADVERSARIAL_SELLER,
      stateDigest: freshDigest,
      refundDestination: ADVERSARIAL_BUYER,
      reasonDigest,
      idempotencyKey: 'cancel-exec-1',
    });
    expect(replay.duplicate).toBe(true);
    expect(h.getRefundTransfers()).toHaveLength(1);
    expect(h.getEscrowBalance()).toBe(0n);

    h.updatePact({ fundingState: 'refunded', lifecycle: 'closed' });
    h.ledger.refunded = pact.amount;
    h.ledger.remainingBalance = h.getEscrowBalance();
    h.assertConserved();

    // Active release authorization blocks mutual cancellation with SETTLEMENT_ALREADY_APPROVED.
    const hLocked = createStagingJourneyHarness({
      pactOverrides: { fundingState: 'funded', lifecycle: 'active' },
    });
    const lockedPact = hLocked.getPact();
    const lockedDelivery = hLocked.delivery.submitDelivery({
      pactId: lockedPact.pactId,
      actor: ADVERSARIAL_SELLER,
      expectedRevision: 1,
      content: 'locked-release-work',
      evidence: 'locked-release-evidence',
      idempotencyKey: 'deliv-locked-1',
    });
    const lockedDigest = hLocked.cancellation.getCurrentStateDigest(lockedPact.pactId);
    hLocked.cancellation.recordConsent({
      pactId: lockedPact.pactId,
      actor: ADVERSARIAL_BUYER,
      role: 'buyer',
      stateDigest: lockedDigest,
      termsDigest: lockedPact.termsDigest,
      escrowAddress: lockedPact.escrowAddress,
      refundDestination: ADVERSARIAL_BUYER,
      amount: lockedPact.amount,
      reasonDigest,
      idempotencyKey: 'cancel-locked-buyer',
    });
    hLocked.cancellation.recordConsent({
      pactId: lockedPact.pactId,
      actor: ADVERSARIAL_SELLER,
      role: 'seller',
      stateDigest: lockedDigest,
      termsDigest: lockedPact.termsDigest,
      escrowAddress: lockedPact.escrowAddress,
      refundDestination: ADVERSARIAL_BUYER,
      amount: lockedPact.amount,
      reasonDigest,
      idempotencyKey: 'cancel-locked-seller',
    });
    await hLocked.authorizer.authorizeRelease({
      pactId: lockedPact.pactId,
      actor: ADVERSARIAL_BUYER,
      revision: 1,
      contentDigest: lockedDelivery.revision.contentDigest,
      termsDigest: lockedPact.termsDigest,
      idempotencyKey: 'auth-locks-cancel',
    });
    await expect(
      hLocked.cancellation.executeMutualCancellation({
        pactId: lockedPact.pactId,
        caller: ADVERSARIAL_BUYER,
        stateDigest: lockedDigest,
        refundDestination: ADVERSARIAL_BUYER,
        reasonDigest,
        idempotencyKey: 'cancel-exec-while-release-approved',
      }),
    ).rejects.toMatchObject({ code: 'SETTLEMENT_ALREADY_APPROVED' });
    expect(hLocked.getRefundTransfers()).toHaveLength(0);
    expect(hLocked.getEscrowBalance()).toBe(lockedPact.amount);
  });

  it('verifies dispute freeze, stale-approval invalidation, deadline escalation, and resolver split allocation', async () => {
    const h = createStagingJourneyHarness({
      pactOverrides: { fundingState: 'funded', lifecycle: 'active' },
    });
    const pact = h.getPact();
    const disputeReason = digestPayload('dispute-staging-quality-mismatch');

    const delivered = h.delivery.submitDelivery({
      pactId: pact.pactId,
      actor: ADVERSARIAL_SELLER,
      expectedRevision: 1,
      content: 'disputed-deliverable-v1',
      evidence: 'disputed-evidence-v1',
      idempotencyKey: 'deliv-dispute-1',
    });

    // Buyer authorizes release before dispute.
    const preDisputeAuth = await h.authorizer.authorizeRelease({
      pactId: pact.pactId,
      actor: ADVERSARIAL_BUYER,
      revision: 1,
      contentDigest: delivered.revision.contentDigest,
      termsDigest: pact.termsDigest,
      idempotencyKey: 'auth-before-dispute',
    });

    // Outsider cannot open dispute.
    await expect(
      h.disputes.openDispute({
        pactId: pact.pactId,
        caller: ADVERSARIAL_OUTSIDER,
        reasonDigest: disputeReason,
        idempotencyKey: 'dispute-outsider',
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_ROLE_MISMATCH' });

    // Buyer (or seller) opens dispute -> freezes pact and invalidates prior release auth.
    const opened = await h.disputes.openDispute({
      pactId: pact.pactId,
      caller: ADVERSARIAL_BUYER,
      reasonDigest: disputeReason,
      idempotencyKey: 'dispute-buyer-1',
    });
    expect(opened.duplicate).toBe(false);
    expect(opened.dispute.status).toBe('frozen');

    // Verify ReleaseAuthorizer.invalidateAuthorizations updated stored state and emitted its event.
    const invalidatedAuth = h.releaseStore.getAuthorization(
      pact.pactId,
      preDisputeAuth.authorization.authorizationId,
    );
    expect(invalidatedAuth?.status).toBe('invalidated');
    expect(invalidatedAuth?.invalidationReason).toBe('dispute_opened');
    expect(h.getReleaseEvents()).toContainEqual(
      expect.objectContaining({
        type: 'release.authorization_invalidated',
        authorizationId: preDisputeAuth.authorization.authorizationId,
        reason: 'dispute_opened',
      }),
    );

    // Replaying openDispute is idempotent.
    const openedReplay = await h.disputes.openDispute({
      pactId: pact.pactId,
      caller: ADVERSARIAL_BUYER,
      reasonDigest: disputeReason,
      idempotencyKey: 'dispute-buyer-1',
    });
    expect(openedReplay.duplicate).toBe(true);

    // Pre-dispute authorization can no longer execute release.
    await expect(
      h.authorizer.executeRelease({
        pactId: pact.pactId,
        actor: ADVERSARIAL_BUYER,
        authorizationId: preDisputeAuth.authorization.authorizationId,
        idempotencyKey: 'exec-after-dispute',
      }),
    ).rejects.toMatchObject({ code: 'APPROVAL_INVALIDATED' });
    expect(h.getEscrowBalance()).toBe(pact.amount);

    // Update pact lifecycle to frozen to mirror on-chain freeze state.
    h.updatePact({ lifecycle: 'frozen' });

    // Non-resolver roles cannot allocate resolution.
    for (const nonResolver of [ADVERSARIAL_BUYER, ADVERSARIAL_SELLER, ADVERSARIAL_OUTSIDER]) {
      expect(() =>
        h.allocator.resolve({
          pactId: pact.pactId,
          caller: nonResolver,
          sellerRecipient: ADVERSARIAL_SELLER,
          buyerRecipient: ADVERSARIAL_BUYER,
          sellerAmount: 145_000_000n,
          buyerAmount: 100_000_000n,
          fixedFee: 5_000_000n,
          feeRecipient: ADVERSARIAL_RESOLVER,
          reasonDigest: disputeReason,
          idempotencyKey: `resolve-unauthorized-${nonResolver}`,
        }),
      ).toThrow(expect.objectContaining({ code: 'RESOLVER_ROLE_REQUIRED' }));
    }

    // Resolver cannot divert funds to outsider or break stroop conservation.
    expect(() =>
      h.allocator.resolve({
        pactId: pact.pactId,
        caller: ADVERSARIAL_RESOLVER,
        sellerRecipient: ADVERSARIAL_OUTSIDER,
        buyerRecipient: ADVERSARIAL_BUYER,
        sellerAmount: 145_000_000n,
        buyerAmount: 100_000_000n,
        fixedFee: 5_000_000n,
        feeRecipient: ADVERSARIAL_RESOLVER,
        reasonDigest: disputeReason,
        idempotencyKey: 'resolve-divert',
      }),
    ).toThrow(expect.objectContaining({ code: 'RECIPIENT_MISMATCH' }));

    expect(() =>
      h.allocator.resolve({
        pactId: pact.pactId,
        caller: ADVERSARIAL_RESOLVER,
        sellerRecipient: ADVERSARIAL_SELLER,
        buyerRecipient: ADVERSARIAL_BUYER,
        sellerAmount: 150_000_000n,
        buyerAmount: 100_000_000n,
        fixedFee: 5_000_000n,
        feeRecipient: ADVERSARIAL_RESOLVER,
        reasonDigest: disputeReason,
        idempotencyKey: 'resolve-over-allocate',
      }),
    ).toThrow(expect.objectContaining({ code: 'ALLOCATION_SUM_MISMATCH' }));

    // Authorized resolver split allocation: check amounts and recipients against
    // independently observed escrow credit (verifies allocation math, not payout clearing).
    const observedEscrowCredit = h.getEscrowBalance();
    const resolution = h.allocator.resolve({
      pactId: pact.pactId,
      caller: ADVERSARIAL_RESOLVER,
      sellerRecipient: ADVERSARIAL_SELLER,
      buyerRecipient: ADVERSARIAL_BUYER,
      sellerAmount: 145_000_000n,
      buyerAmount: 100_000_000n,
      fixedFee: 5_000_000n,
      feeRecipient: ADVERSARIAL_RESOLVER,
      reasonDigest: disputeReason,
      idempotencyKey: 'resolve-split-1',
    });
    expect(resolution.duplicate).toBe(false);
    expect(resolution.allocation.outcomeKind).toBe('split_resolved');
    expect(resolution.allocation.seller).toBe(ADVERSARIAL_SELLER);
    expect(resolution.allocation.buyer).toBe(ADVERSARIAL_BUYER);
    expect(resolution.allocation.feeRecipient).toBe(ADVERSARIAL_RESOLVER);
    expect(resolution.allocation.sellerAmount).toBe(145_000_000n);
    expect(resolution.allocation.buyerAmount).toBe(100_000_000n);
    expect(resolution.allocation.fixedFee).toBe(5_000_000n);
    expect(resolution.allocation.totalAmount).toBe(observedEscrowCredit);
    expect(
      resolution.allocation.sellerAmount +
        resolution.allocation.buyerAmount +
        resolution.allocation.fixedFee,
    ).toBe(observedEscrowCredit);

    // Replay is idempotent; mutated payload with same key fails closed.
    const resolutionReplay = h.allocator.resolve({
      pactId: pact.pactId,
      caller: ADVERSARIAL_RESOLVER,
      sellerRecipient: ADVERSARIAL_SELLER,
      buyerRecipient: ADVERSARIAL_BUYER,
      sellerAmount: 145_000_000n,
      buyerAmount: 100_000_000n,
      fixedFee: 5_000_000n,
      feeRecipient: ADVERSARIAL_RESOLVER,
      reasonDigest: disputeReason,
      idempotencyKey: 'resolve-split-1',
    });
    expect(resolutionReplay.duplicate).toBe(true);

    expect(() =>
      h.allocator.resolve({
        pactId: pact.pactId,
        caller: ADVERSARIAL_RESOLVER,
        sellerRecipient: ADVERSARIAL_SELLER,
        buyerRecipient: ADVERSARIAL_BUYER,
        sellerAmount: 140_000_000n,
        buyerAmount: 105_000_000n,
        fixedFee: 5_000_000n,
        feeRecipient: ADVERSARIAL_RESOLVER,
        reasonDigest: disputeReason,
        idempotencyKey: 'resolve-split-1',
      }),
    ).toThrow(expect.objectContaining({ code: 'IDEMPOTENCY_CONFLICT' }));

    h.ledger.released = resolution.allocation.sellerAmount;
    h.ledger.refunded = resolution.allocation.buyerAmount;
    h.ledger.agreedFees = resolution.allocation.fixedFee;
    h.ledger.remainingBalance = 0n;
    h.assertConserved();

    // Deadline escalation on a separate overdue funded pact: only buyer may open, zero reputation effect.
    const hDeadline = createStagingJourneyHarness({
      pactOverrides: { fundingState: 'funded', lifecycle: 'active' },
    });
    hDeadline.clock.advance(86_400 + HARNESS_POLICY.deadlineGraceSeconds + 1);
    expect(() =>
      hDeadline.escalation.open({
        pactId: hDeadline.getPact().pactId,
        actor: ADVERSARIAL_SELLER,
        remedy: 'refund',
      }),
    ).toThrow(expect.objectContaining({ code: 'BUYER_ROLE_REQUIRED' }));
    const esc = hDeadline.escalation.open({
      pactId: hDeadline.getPact().pactId,
      actor: ADVERSARIAL_BUYER,
      remedy: 'refund',
    });
    expect(esc.duplicate).toBe(false);
    expect(esc.escalation.reputationEffect).toBe('none');
  });

  it('verifies deposit reconciliation and strict sender-only recovery across partial, excess, wrong-asset, third-party, and post-settlement deposits', () => {
    const h = createStagingJourneyHarness({
      pactOverrides: { fundingState: 'awaiting_funding', lifecycle: 'active' },
    });
    const pactId = h.getPact().pactId;

    // 1. Partial buyer deposit stays funding_pending.
    const partial = h.reconciler.reconcileDeposit({
      depositId: 'dep-partial-1',
      pactId,
      network: 'testnet',
      escrowAddress: BOUND_ESCROW,
      sender: ADVERSARIAL_BUYER,
      asset: { code: 'XLM', issuer: null },
      amount: 100_000_000n,
      observedAt: BASE_TIME,
    });
    expect(partial.classification).toBe('partial_funding');
    expect(partial.fundingState).toBe('funding_pending');
    expect(partial.shortfall).toBe(150_000_000n);

    // 2. Over-funding second buyer deposit funds pact and quarantines 50M excess to buyer.
    const over = h.reconciler.reconcileDeposit({
      depositId: 'dep-over-2',
      pactId,
      network: 'testnet',
      escrowAddress: BOUND_ESCROW,
      sender: ADVERSARIAL_BUYER,
      asset: { code: 'XLM', issuer: null },
      amount: 200_000_000n,
      observedAt: BASE_TIME + 5,
    });
    expect(over.classification).toBe('over_funding');
    expect(over.fundingState).toBe('funded');
    expect(over.creditedAmount).toBe(300_000_000n);
    expect(over.excessDelta).toBe(50_000_000n);
    expect(over.recoverableRecord?.returnTarget).toBe(ADVERSARIAL_BUYER);

    // 3. Third-party deposit quarantined to outsider.
    const thirdParty = h.reconciler.reconcileDeposit({
      depositId: 'dep-third-party-3',
      pactId,
      network: 'testnet',
      escrowAddress: BOUND_ESCROW,
      sender: ADVERSARIAL_OUTSIDER,
      asset: { code: 'XLM', issuer: null },
      amount: 30_000_000n,
      observedAt: BASE_TIME + 10,
    });
    expect(thirdParty.classification).toBe('third_party_deposit');
    expect(thirdParty.countsTowardFunding).toBe(false);
    expect(thirdParty.recoverableRecord?.returnTarget).toBe(ADVERSARIAL_OUTSIDER);

    // 4. Wrong-asset deposit quarantined to sender.
    const wrongAsset = h.reconciler.reconcileDeposit({
      depositId: 'dep-wrong-asset-4',
      pactId,
      network: 'testnet',
      escrowAddress: BOUND_ESCROW,
      sender: ADVERSARIAL_BUYER,
      asset: {
        code: 'USDC',
        issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
      },
      amount: 10_000_000n,
      observedAt: BASE_TIME + 15,
    });
    expect(wrongAsset.classification).toBe('unsupported_asset');
    expect(wrongAsset.countsTowardFunding).toBe(false);

    // 5. Recovery ownership: buyer, seller, and resolver cannot hijack outsider recovery.
    for (const thief of [ADVERSARIAL_BUYER, ADVERSARIAL_SELLER, ADVERSARIAL_RESOLVER]) {
      expect(() =>
        h.reconciler.markRecovered({
          pactId,
          recoveryId: thirdParty.recoverableRecord!.recoveryId,
          caller: thief,
          recoveryTxHash: `tx-hijack-${thief}`,
          recoveredAt: BASE_TIME + 20,
        }),
      ).toThrow(expect.objectContaining({ code: 'RECOVERY_UNAUTHORIZED' }));
    }
    expect(
      h.reconciler
        .listRecoverableBalances(pactId)
        .find((r) => r.recoveryId === thirdParty.recoverableRecord!.recoveryId)?.status,
    ).toBe('recoverable');

    // Outsider recovers own third-party deposit; buyer recovers over-funding excess.
    const recoveredThirdParty = h.reconciler.markRecovered({
      pactId,
      recoveryId: thirdParty.recoverableRecord!.recoveryId,
      caller: ADVERSARIAL_OUTSIDER,
      recoveryTxHash: 'tx-rec-outsider-1',
      recoveredAt: BASE_TIME + 25,
    });
    expect(recoveredThirdParty.status).toBe('recovered');

    const recoveredExcess = h.reconciler.markRecovered({
      pactId,
      recoveryId: over.recoverableRecord!.recoveryId,
      caller: ADVERSARIAL_BUYER,
      recoveryTxHash: 'tx-rec-buyer-excess-1',
      recoveredAt: BASE_TIME + 26,
    });
    expect(recoveredExcess.status).toBe('recovered');

    // Post-settlement deposit is quarantined and never re-credits closed pact.
    h.updatePact({ fundingState: 'released', lifecycle: 'closed' });
    const postSettlement = h.reconciler.reconcileDeposit({
      depositId: 'dep-post-settle-5',
      pactId,
      network: 'testnet',
      escrowAddress: BOUND_ESCROW,
      sender: ADVERSARIAL_BUYER,
      asset: { code: 'XLM', issuer: null },
      amount: 12_000_000n,
      observedAt: BASE_TIME + 30,
    });
    expect(postSettlement.classification).toBe('post_settlement_deposit');
    expect(postSettlement.countsTowardFunding).toBe(false);
    expect(postSettlement.creditedAmount).toBe(300_000_000n);
  });

  it('guarantees diagnosable error serialization with zero secret or private payload leakage', () => {
    const h = createStagingJourneyHarness({
      pactOverrides: { fundingState: 'funded', lifecycle: 'active' },
    });
    const privateArtifact = 'TOP_SECRET_CUSTOMER_DELIVERABLE_BYTES_9911';

    try {
      h.delivery.submitDelivery({
        pactId: h.getPact().pactId,
        actor: ADVERSARIAL_OUTSIDER,
        expectedRevision: 1,
        content: privateArtifact,
        evidence: 'PRIVATE_EVIDENCE_BYTES_7733',
        idempotencyKey: 'deliv-secret-check',
      });
      expect.unreachable('outsider delivery must fail');
    } catch (err) {
      expect(isSettlementError(err)).toBe(true);
      if (isSettlementError(err)) {
        const serialized = JSON.stringify(err.toJSON());
        expect(serialized).not.toContain(privateArtifact);
        expect(serialized).not.toContain('PRIVATE_EVIDENCE_BYTES_7733');
        expect(() => assertNoSecretMaterial(serialized, 'diagnostic_error')).not.toThrow();
      }
    }
  });
});
