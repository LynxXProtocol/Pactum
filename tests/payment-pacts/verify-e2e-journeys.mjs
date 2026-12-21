/**
 * Directly executable Node test runner for PACT-153 / issue #519:
 * "Verify end-to-end money and permission journeys on staging".
 *
 * Uses Node's built-in `node:test` + `node:assert/strict` against the compiled
 * `@pactum/settlement` bundle (`../../packages/settlement/dist/index.mjs`) and
 * the committed synthetic testnet role fixtures (`./roles.js`, `./fixtures.js`).
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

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
} from '../../packages/settlement/dist/index.mjs';
import { ROLE_PUBLIC_KEYS } from './roles.js';
import { buildFixtures } from './fixtures.js';

const STAGING_BUYER = ROLE_PUBLIC_KEYS.testnet.buyer;
const STAGING_SELLER = ROLE_PUBLIC_KEYS.testnet.seller;
const STAGING_RESOLVER = ROLE_PUBLIC_KEYS.testnet.resolver;
const STAGING_OUTSIDER = 'GAVPK5AYGCPM5CESQQUJJCNLUSGW3UZEYAZM4TRX6B6LTNA7CJY6BLGH';
const STAGING_ESCROW = 'CCLVGFF5QV2GSBGS77YBK7XZFDNMUWYKPRJCX7RXFW3PTHVKU477DKLT';
const BASE_TIME = 1_797_360_000;
const TERMS_DIGEST = digestPayload('pactum-staging-e2e-terms-v1');

const STAGING_POLICY = Object.freeze({
  policyId: 'policy.staging.v1',
  version: 1,
  revisionLimit: 2,
  deadlineGraceSeconds: 3_600,
  supportedNetworks: Object.freeze(['testnet']),
  supportedAssets: Object.freeze(['native']),
  remedies: Object.freeze(['refund', 'dispute']),
});

function createHarness(options = {}) {
  let pact = {
    pactId: '18446744073709551610',
    network: 'testnet',
    asset: { code: 'XLM', issuer: null },
    amount: 250_000_000n,
    escrowAddress: STAGING_ESCROW,
    buyer: STAGING_BUYER,
    seller: STAGING_SELLER,
    resolverAddress: STAGING_RESOLVER,
    feeRecipient: STAGING_RESOLVER,
    fixedFee: 5_000_000n,
    termsDigest: TERMS_DIGEST,
    dueAt: BASE_TIME + 86_400,
    fundingState: 'awaiting_funding',
    lifecycle: 'active',
    acceptedPolicyId: STAGING_POLICY.policyId,
    acceptedPolicyVersion: STAGING_POLICY.version,
    ...(options.pactOverrides ?? {}),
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

  const pacts = { get: (id) => (id === pact.pactId ? pact : undefined) };
  const policies = {
    get: (id, version) =>
      id === STAGING_POLICY.policyId && version === STAGING_POLICY.version
        ? STAGING_POLICY
        : undefined,
  };
  const clock = new FixedClock(BASE_TIME);

  const acceptedTerms = {
    get: (pactId) =>
      pactId === pact.pactId
        ? { pactId: pact.pactId, digest: pact.termsDigest, buyerAccepted, sellerAccepted }
        : undefined,
  };

  const fundingReceipts = new Map();
  const fundingReservations = new Set();
  const receiptsStore = {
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
        if (insufficientFunds) throw new InsufficientFundingError();
        if (ambiguousDepositFailure) throw new Error('upstream horizon timeout');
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

  let authorizer;
  const releaseEvents = [];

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

  const provider = {
    async getEscrowState() {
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
    async prepareRelease({ authorization, expectedSequence }) {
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

  const signer = {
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
      releaseEvents.push(event);
    },
  });

  const refundTransfers = [];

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

  return {
    getPact: () => pact,
    updatePact: (next) => {
      pact = { ...pact, ...next };
    },
    setAcceptance: (b, s) => {
      buyerAccepted = b;
      sellerAccepted = s;
    },
    setInsufficientFunds: (v) => {
      insufficientFunds = v;
    },
    getEscrowBalance: () => escrowBalance,
    getDepositCallCount: () => depositCallCount,
    getRefundTransfers: () => [...refundTransfers],
    getReleaseEvents: () => [...releaseEvents],
    releaseStore,
    isFundingReserved: (key) => fundingReservations.has(`${pact.pactId}:${key}`),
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
    assertConserved: () => {
      assertPerPactFundsConservation({
        pactId: pact.pactId,
        credited: ledger.credited,
        released: ledger.released,
        refunded: ledger.refunded,
        agreedFees: ledger.agreedFees,
        remainingBalance: ledger.remainingBalance,
      });
    },
  };
}

describe('PACT-153 (#519) End-to-End Money and Permission Journeys on Staging', () => {
  test('1. accept -> fund -> deliver -> revise -> approve -> release (roles, revision invalidation, conservation)', async () => {
    const h = createHarness({ buyerAccepted: true, sellerAccepted: false });
    const pactId = h.getPact().pactId;

    await assert.rejects(
      () => h.funding.fund({ pactId, actor: STAGING_BUYER, idempotencyKey: 'fund-unilateral' }),
      (err) => isSettlementError(err) && err.code === 'TERMS_NOT_ACCEPTED',
    );

    h.setAcceptance(true, true);

    await assert.rejects(
      () => h.funding.fund({ pactId, actor: STAGING_SELLER, idempotencyKey: 'fund-seller' }),
      (err) => isSettlementError(err) && err.code === 'BUYER_ROLE_REQUIRED',
    );
    await assert.rejects(
      () => h.funding.fund({ pactId, actor: STAGING_OUTSIDER, idempotencyKey: 'fund-outsider' }),
      (err) => isSettlementError(err) && err.code === 'BUYER_ROLE_REQUIRED',
    );

    assert.throws(
      () =>
        h.delivery.submitDelivery({
          pactId,
          actor: STAGING_SELLER,
          expectedRevision: 1,
          content: 'premature-work',
          evidence: 'premature-evidence',
          idempotencyKey: 'deliv-premature',
        }),
      (err) => isSettlementError(err) && err.code === 'PACT_NOT_FUNDED',
    );
    assert.equal(h.delivery.getRevisions(pactId).length, 0);

    const fundRes = await h.funding.fund({
      pactId,
      actor: STAGING_BUYER,
      idempotencyKey: 'fund-exact-1',
    });
    assert.equal(fundRes.duplicate, false);
    assert.equal(fundRes.receipt.amount, 250_000_000n);
    assert.equal(h.getDepositCallCount(), 1);

    const fundReplay = await h.funding.fund({
      pactId,
      actor: STAGING_BUYER,
      idempotencyKey: 'fund-exact-1',
    });
    assert.equal(fundReplay.duplicate, true);
    assert.equal(h.getDepositCallCount(), 1);

    const depRes = h.reconciler.reconcileDeposit({
      depositId: 'dep-exact-1',
      pactId,
      network: 'testnet',
      escrowAddress: STAGING_ESCROW,
      sender: STAGING_BUYER,
      asset: { code: 'XLM', issuer: null },
      amount: 250_000_000n,
      observedAt: BASE_TIME,
    });
    assert.equal(depRes.classification, 'exact_funding');
    assert.equal(depRes.fundingState, 'funded');
    assert.equal(depRes.shortfall, 0n);

    h.updatePact({ fundingState: 'funded' });
    h.ledger.credited = 250_000_000n;
    h.ledger.remainingBalance = 250_000_000n;
    h.assertConserved();

    assert.throws(
      () =>
        h.delivery.submitDelivery({
          pactId,
          actor: STAGING_BUYER,
          expectedRevision: 1,
          content: 'forged-by-buyer',
          evidence: 'forged-evidence',
          idempotencyKey: 'deliv-buyer',
        }),
      (err) => isSettlementError(err) && err.code === 'SELLER_ROLE_REQUIRED',
    );
    assert.equal(h.delivery.getRevisions(pactId).length, 0);

    const rev1 = h.delivery.submitDelivery({
      pactId,
      actor: STAGING_SELLER,
      expectedRevision: 1,
      content: 'deliverable-v1',
      evidence: 'evidence-v1',
      idempotencyKey: 'deliv-v1',
    });
    assert.equal(rev1.revision.revision, 1);

    assert.throws(
      () =>
        h.delivery.approveDelivery({
          pactId,
          actor: STAGING_SELLER,
          revision: 1,
          contentDigest: rev1.revision.contentDigest,
        }),
      (err) => isSettlementError(err) && err.code === 'BUYER_ROLE_REQUIRED',
    );
    assert.equal(h.delivery.getSettlementApprovalState(pactId).status, 'awaiting_approval');

    h.delivery.approveDelivery({
      pactId,
      actor: STAGING_BUYER,
      revision: 1,
      contentDigest: rev1.revision.contentDigest,
    });

    const rev2 = h.delivery.submitDelivery({
      pactId,
      actor: STAGING_SELLER,
      expectedRevision: 2,
      content: 'deliverable-v2',
      evidence: 'evidence-v2',
      idempotencyKey: 'deliv-v2',
    });
    assert.equal(rev2.revision.revision, 2);
    assert.equal(h.delivery.getSettlementApprovalState(pactId).status, 'approval_stale');

    assert.throws(
      () =>
        h.delivery.submitDelivery({
          pactId,
          actor: STAGING_SELLER,
          expectedRevision: 3,
          content: 'deliverable-v3',
          evidence: 'evidence-v3',
          idempotencyKey: 'deliv-v3',
        }),
      (err) => isSettlementError(err) && err.code === 'REVISION_LIMIT_EXCEEDED',
    );
    assert.equal(h.delivery.getRevisions(pactId).length, 2);
    assert.equal(h.delivery.getSettlementApprovalState(pactId).status, 'approval_stale');

    // Stale rev-1 approval blocks release authorization until buyer explicitly approves rev 2.
    await assert.rejects(
      () =>
        h.authorizer.authorizeRelease({
          pactId,
          actor: STAGING_BUYER,
          revision: 2,
          contentDigest: rev2.revision.contentDigest,
          termsDigest: h.getPact().termsDigest,
          idempotencyKey: 'auth-v2-stale',
        }),
      (err) => isSettlementError(err) && err.code === 'STALE_REVISION',
    );

    h.delivery.approveDelivery({
      pactId,
      actor: STAGING_BUYER,
      revision: 2,
      contentDigest: rev2.revision.contentDigest,
    });
    assert.equal(h.delivery.getSettlementApprovalState(pactId).status, 'approved');

    const auth = await h.authorizer.authorizeRelease({
      pactId,
      actor: STAGING_BUYER,
      revision: 2,
      contentDigest: rev2.revision.contentDigest,
      termsDigest: h.getPact().termsDigest,
      idempotencyKey: 'auth-v2',
    });
    assert.equal(auth.duplicate, false);

    const exec = await h.authorizer.executeRelease({
      pactId,
      actor: STAGING_BUYER,
      authorizationId: auth.authorization.authorizationId,
      idempotencyKey: 'exec-v2',
    });
    assert.equal(exec.receipt.amount, 250_000_000n);
    assert.equal(h.getEscrowBalance(), 0n);

    h.updatePact({ fundingState: 'released', lifecycle: 'closed' });
    h.ledger.released = 250_000_000n;
    h.ledger.remainingBalance = 0n;
    h.assertConserved();
  });

  test('2. funding failure, retry, ambiguous timeout reservation, and credit mismatch guard', async () => {
    const h = createHarness({ insufficientFunds: true });
    const pactId = h.getPact().pactId;

    await assert.rejects(
      () => h.funding.fund({ pactId, actor: STAGING_BUYER, idempotencyKey: 'fund-retry-1' }),
      (err) => isSettlementError(err) && err.code === 'INSUFFICIENT_FUNDS',
    );
    assert.equal(h.isFundingReserved('fund-retry-1'), false);
    assert.equal(h.getEscrowBalance(), 0n);

    h.setInsufficientFunds(false);
    const recovered = await h.funding.fund({
      pactId,
      actor: STAGING_BUYER,
      idempotencyKey: 'fund-retry-1',
    });
    assert.equal(recovered.duplicate, false);
    assert.equal(h.getEscrowBalance(), 250_000_000n);

    const hAmbig = createHarness({ ambiguousDepositFailure: true });
    await assert.rejects(
      () =>
        hAmbig.funding.fund({
          pactId: hAmbig.getPact().pactId,
          actor: STAGING_BUYER,
          idempotencyKey: 'fund-ambig-1',
        }),
      /upstream horizon timeout/,
    );
    assert.equal(hAmbig.isFundingReserved('fund-ambig-1'), true);
    await assert.rejects(
      () =>
        hAmbig.funding.fund({
          pactId: hAmbig.getPact().pactId,
          actor: STAGING_BUYER,
          idempotencyKey: 'fund-ambig-1',
        }),
      (err) => isSettlementError(err) && err.code === 'FUNDING_IN_PROGRESS',
    );

    const hMismatch = createHarness({ creditOverride: 100_000_000n });
    await assert.rejects(
      () =>
        hMismatch.funding.fund({
          pactId: hMismatch.getPact().pactId,
          actor: STAGING_BUYER,
          idempotencyKey: 'fund-mismatch-1',
        }),
      (err) => isSettlementError(err) && err.code === 'CREDITED_AMOUNT_MISMATCH',
    );
  });

  test('3. mutual cancellation / full refund with stale-digest concurrency protection', async () => {
    const h = createHarness({ pactOverrides: { fundingState: 'funded', lifecycle: 'active' } });
    const pact = h.getPact();
    const reasonDigest = digestPayload('mutual-cancel-staging-v1');

    const staleDigest = h.cancellation.getCurrentStateDigest(pact.pactId);
    const buyerConsent = h.cancellation.recordConsent({
      pactId: pact.pactId,
      actor: STAGING_BUYER,
      role: 'buyer',
      stateDigest: staleDigest,
      termsDigest: pact.termsDigest,
      escrowAddress: pact.escrowAddress,
      refundDestination: STAGING_BUYER,
      amount: pact.amount,
      reasonDigest,
      idempotencyKey: 'cancel-buyer-stale',
    });
    assert.equal(buyerConsent.mutualReady, false);

    h.delivery.submitDelivery({
      pactId: pact.pactId,
      actor: STAGING_SELLER,
      expectedRevision: 1,
      content: 'work-after-consent',
      evidence: 'evidence-after-consent',
      idempotencyKey: 'deliv-concurrent-1',
    });

    assert.throws(
      () =>
        h.cancellation.recordConsent({
          pactId: pact.pactId,
          actor: STAGING_SELLER,
          role: 'seller',
          stateDigest: staleDigest,
          termsDigest: pact.termsDigest,
          escrowAddress: pact.escrowAddress,
          refundDestination: STAGING_BUYER,
          amount: pact.amount,
          reasonDigest,
          idempotencyKey: 'cancel-seller-stale',
        }),
      (err) => isSettlementError(err) && err.code === 'CANCELLATION_STATE_MISMATCH',
    );

    const freshDigest = h.cancellation.getCurrentStateDigest(pact.pactId);
    assert.throws(
      () =>
        h.cancellation.recordConsent({
          pactId: pact.pactId,
          actor: STAGING_OUTSIDER,
          role: 'buyer',
          stateDigest: freshDigest,
          termsDigest: pact.termsDigest,
          escrowAddress: pact.escrowAddress,
          refundDestination: STAGING_BUYER,
          amount: pact.amount,
          reasonDigest,
          idempotencyKey: 'cancel-outsider',
        }),
      (err) => isSettlementError(err) && err.code === 'BUYER_ROLE_REQUIRED',
    );

    assert.throws(
      () =>
        h.cancellation.recordConsent({
          pactId: pact.pactId,
          actor: STAGING_BUYER,
          role: 'buyer',
          stateDigest: freshDigest,
          termsDigest: pact.termsDigest,
          escrowAddress: pact.escrowAddress,
          refundDestination: STAGING_OUTSIDER,
          amount: pact.amount,
          reasonDigest,
          idempotencyKey: 'cancel-divert',
        }),
      (err) => isSettlementError(err) && err.code === 'RECIPIENT_MISMATCH',
    );

    h.cancellation.recordConsent({
      pactId: pact.pactId,
      actor: STAGING_BUYER,
      role: 'buyer',
      stateDigest: freshDigest,
      termsDigest: pact.termsDigest,
      escrowAddress: pact.escrowAddress,
      refundDestination: STAGING_BUYER,
      amount: pact.amount,
      reasonDigest,
      idempotencyKey: 'cancel-buyer-fresh',
    });

    await assert.rejects(
      () =>
        h.cancellation.executeMutualCancellation({
          pactId: pact.pactId,
          caller: STAGING_BUYER,
          stateDigest: freshDigest,
          refundDestination: STAGING_BUYER,
          reasonDigest,
          idempotencyKey: 'cancel-exec-single-consent',
        }),
      (err) => isSettlementError(err) && err.code === 'CANCELLATION_NOT_MUTUAL',
    );
    assert.equal(h.getRefundTransfers().length, 0);
    assert.equal(h.getEscrowBalance(), pact.amount);

    const sellerReady = h.cancellation.recordConsent({
      pactId: pact.pactId,
      actor: STAGING_SELLER,
      role: 'seller',
      stateDigest: freshDigest,
      termsDigest: pact.termsDigest,
      escrowAddress: pact.escrowAddress,
      refundDestination: STAGING_BUYER,
      amount: pact.amount,
      reasonDigest,
      idempotencyKey: 'cancel-seller-fresh',
    });
    assert.equal(sellerReady.mutualReady, true);

    const executed = await h.cancellation.executeMutualCancellation({
      pactId: pact.pactId,
      caller: STAGING_SELLER,
      stateDigest: freshDigest,
      refundDestination: STAGING_BUYER,
      reasonDigest,
      idempotencyKey: 'cancel-exec-1',
    });
    assert.equal(executed.duplicate, false);
    assert.equal(executed.cancellation.status, 'refunded');
    assert.equal(executed.cancellation.buyerAmount, pact.amount);
    assert.equal(executed.cancellation.sellerAmount, 0n);
    assert.ok(executed.cancellation.txHash);
    assert.equal(h.getEscrowBalance(), 0n);
    assert.equal(h.getRefundTransfers().length, 1);
    assert.equal(h.getRefundTransfers()[0].destination, STAGING_BUYER);
    assert.equal(h.getRefundTransfers()[0].amount, pact.amount);
    assert.equal(h.getRefundTransfers()[0].txHash, executed.cancellation.txHash);

    const replay = await h.cancellation.executeMutualCancellation({
      pactId: pact.pactId,
      caller: STAGING_SELLER,
      stateDigest: freshDigest,
      refundDestination: STAGING_BUYER,
      reasonDigest,
      idempotencyKey: 'cancel-exec-1',
    });
    assert.equal(replay.duplicate, true);
    assert.equal(h.getRefundTransfers().length, 1);
    assert.equal(h.getEscrowBalance(), 0n);

    h.updatePact({ fundingState: 'refunded', lifecycle: 'closed' });
    h.ledger.refunded = pact.amount;
    h.ledger.remainingBalance = h.getEscrowBalance();
    h.assertConserved();

    // Active release authorization blocks mutual cancellation with SETTLEMENT_ALREADY_APPROVED.
    const hLocked = createHarness({ pactOverrides: { fundingState: 'funded', lifecycle: 'active' } });
    const lockedPact = hLocked.getPact();
    const lockedDelivery = hLocked.delivery.submitDelivery({
      pactId: lockedPact.pactId,
      actor: STAGING_SELLER,
      expectedRevision: 1,
      content: 'locked-release-work',
      evidence: 'locked-release-evidence',
      idempotencyKey: 'deliv-locked-1',
    });
    const lockedDigest = hLocked.cancellation.getCurrentStateDigest(lockedPact.pactId);
    hLocked.cancellation.recordConsent({
      pactId: lockedPact.pactId,
      actor: STAGING_BUYER,
      role: 'buyer',
      stateDigest: lockedDigest,
      termsDigest: lockedPact.termsDigest,
      escrowAddress: lockedPact.escrowAddress,
      refundDestination: STAGING_BUYER,
      amount: lockedPact.amount,
      reasonDigest,
      idempotencyKey: 'cancel-locked-buyer',
    });
    hLocked.cancellation.recordConsent({
      pactId: lockedPact.pactId,
      actor: STAGING_SELLER,
      role: 'seller',
      stateDigest: lockedDigest,
      termsDigest: lockedPact.termsDigest,
      escrowAddress: lockedPact.escrowAddress,
      refundDestination: STAGING_BUYER,
      amount: lockedPact.amount,
      reasonDigest,
      idempotencyKey: 'cancel-locked-seller',
    });
    await hLocked.authorizer.authorizeRelease({
      pactId: lockedPact.pactId,
      actor: STAGING_BUYER,
      revision: 1,
      contentDigest: lockedDelivery.revision.contentDigest,
      termsDigest: lockedPact.termsDigest,
      idempotencyKey: 'auth-locks-cancel',
    });
    await assert.rejects(
      () =>
        hLocked.cancellation.executeMutualCancellation({
          pactId: lockedPact.pactId,
          caller: STAGING_BUYER,
          stateDigest: lockedDigest,
          refundDestination: STAGING_BUYER,
          reasonDigest,
          idempotencyKey: 'cancel-exec-while-release-approved',
        }),
      (err) => isSettlementError(err) && err.code === 'SETTLEMENT_ALREADY_APPROVED',
    );
    assert.equal(hLocked.getRefundTransfers().length, 0);
    assert.equal(hLocked.getEscrowBalance(), lockedPact.amount);
  });

  test('4. dispute freeze, stale-approval invalidation, deadline escalation, and resolver split allocation', async () => {
    const h = createHarness({ pactOverrides: { fundingState: 'funded', lifecycle: 'active' } });
    const pact = h.getPact();
    const disputeReason = digestPayload('dispute-staging-quality-mismatch');

    const delivered = h.delivery.submitDelivery({
      pactId: pact.pactId,
      actor: STAGING_SELLER,
      expectedRevision: 1,
      content: 'disputed-deliverable-v1',
      evidence: 'disputed-evidence-v1',
      idempotencyKey: 'deliv-dispute-1',
    });

    const preDisputeAuth = await h.authorizer.authorizeRelease({
      pactId: pact.pactId,
      actor: STAGING_BUYER,
      revision: 1,
      contentDigest: delivered.revision.contentDigest,
      termsDigest: pact.termsDigest,
      idempotencyKey: 'auth-before-dispute',
    });

    await assert.rejects(
      () =>
        h.disputes.openDispute({
          pactId: pact.pactId,
          caller: STAGING_OUTSIDER,
          reasonDigest: disputeReason,
          idempotencyKey: 'dispute-outsider',
        }),
      (err) => isSettlementError(err) && err.code === 'PROVIDER_ROLE_MISMATCH',
    );

    const opened = await h.disputes.openDispute({
      pactId: pact.pactId,
      caller: STAGING_BUYER,
      reasonDigest: disputeReason,
      idempotencyKey: 'dispute-buyer-1',
    });
    assert.equal(opened.duplicate, false);
    assert.equal(opened.dispute.status, 'frozen');

    // Verify ReleaseAuthorizer.invalidateAuthorizations updated stored state and emitted its event.
    const invalidatedAuth = h.releaseStore.getAuthorization(
      pact.pactId,
      preDisputeAuth.authorization.authorizationId,
    );
    assert.equal(invalidatedAuth?.status, 'invalidated');
    assert.equal(invalidatedAuth?.invalidationReason, 'dispute_opened');
    assert.ok(
      h
        .getReleaseEvents()
        .some(
          (ev) =>
            ev.type === 'release.authorization_invalidated' &&
            ev.authorizationId === preDisputeAuth.authorization.authorizationId &&
            ev.reason === 'dispute_opened',
        ),
    );

    await assert.rejects(
      () =>
        h.authorizer.executeRelease({
          pactId: pact.pactId,
          actor: STAGING_BUYER,
          authorizationId: preDisputeAuth.authorization.authorizationId,
          idempotencyKey: 'exec-after-dispute',
        }),
      (err) => isSettlementError(err) && err.code === 'APPROVAL_INVALIDATED',
    );
    assert.equal(h.getEscrowBalance(), pact.amount);

    h.updatePact({ lifecycle: 'frozen' });

    for (const nonResolver of [STAGING_BUYER, STAGING_SELLER, STAGING_OUTSIDER]) {
      assert.throws(
        () =>
          h.allocator.resolve({
            pactId: pact.pactId,
            caller: nonResolver,
            sellerRecipient: STAGING_SELLER,
            buyerRecipient: STAGING_BUYER,
            sellerAmount: 145_000_000n,
            buyerAmount: 100_000_000n,
            fixedFee: 5_000_000n,
            feeRecipient: STAGING_RESOLVER,
            reasonDigest: disputeReason,
            idempotencyKey: `resolve-unauth-${nonResolver}`,
          }),
        (err) => isSettlementError(err) && err.code === 'RESOLVER_ROLE_REQUIRED',
      );
    }

    // Verify allocation math and recipients against independently observed escrow credit
    // (this verifies allocation accounting only, not that on-chain payouts cleared).
    const observedEscrowCredit = h.getEscrowBalance();
    const resolution = h.allocator.resolve({
      pactId: pact.pactId,
      caller: STAGING_RESOLVER,
      sellerRecipient: STAGING_SELLER,
      buyerRecipient: STAGING_BUYER,
      sellerAmount: 145_000_000n,
      buyerAmount: 100_000_000n,
      fixedFee: 5_000_000n,
      feeRecipient: STAGING_RESOLVER,
      reasonDigest: disputeReason,
      idempotencyKey: 'resolve-split-1',
    });
    assert.equal(resolution.duplicate, false);
    assert.equal(resolution.allocation.outcomeKind, 'split_resolved');
    assert.equal(resolution.allocation.seller, STAGING_SELLER);
    assert.equal(resolution.allocation.buyer, STAGING_BUYER);
    assert.equal(resolution.allocation.feeRecipient, STAGING_RESOLVER);
    assert.equal(resolution.allocation.sellerAmount, 145_000_000n);
    assert.equal(resolution.allocation.buyerAmount, 100_000_000n);
    assert.equal(resolution.allocation.fixedFee, 5_000_000n);
    assert.equal(resolution.allocation.totalAmount, observedEscrowCredit);
    assert.equal(
      resolution.allocation.sellerAmount +
        resolution.allocation.buyerAmount +
        resolution.allocation.fixedFee,
      observedEscrowCredit,
    );

    const replay = h.allocator.resolve({
      pactId: pact.pactId,
      caller: STAGING_RESOLVER,
      sellerRecipient: STAGING_SELLER,
      buyerRecipient: STAGING_BUYER,
      sellerAmount: 145_000_000n,
      buyerAmount: 100_000_000n,
      fixedFee: 5_000_000n,
      feeRecipient: STAGING_RESOLVER,
      reasonDigest: disputeReason,
      idempotencyKey: 'resolve-split-1',
    });
    assert.equal(replay.duplicate, true);

    h.ledger.released = resolution.allocation.sellerAmount;
    h.ledger.refunded = resolution.allocation.buyerAmount;
    h.ledger.agreedFees = resolution.allocation.fixedFee;
    h.ledger.remainingBalance = 0n;
    h.assertConserved();

    const hDeadline = createHarness({
      pactOverrides: { fundingState: 'funded', lifecycle: 'active' },
    });
    hDeadline.clock.advance(86_400 + STAGING_POLICY.deadlineGraceSeconds + 1);
    assert.throws(
      () =>
        hDeadline.escalation.open({
          pactId: hDeadline.getPact().pactId,
          actor: STAGING_SELLER,
          remedy: 'refund',
        }),
      (err) => isSettlementError(err) && err.code === 'BUYER_ROLE_REQUIRED',
    );
    const esc = hDeadline.escalation.open({
      pactId: hDeadline.getPact().pactId,
      actor: STAGING_BUYER,
      remedy: 'refund',
    });
    assert.equal(esc.duplicate, false);
    assert.equal(esc.escalation.reputationEffect, 'none');
  });

  test('5. deposit reconciliation and strict sender-only recovery across partial, excess, third-party, wrong-asset & post-settlement', () => {
    const h = createHarness({
      pactOverrides: { fundingState: 'awaiting_funding', lifecycle: 'active' },
    });
    const pactId = h.getPact().pactId;

    const partial = h.reconciler.reconcileDeposit({
      depositId: 'dep-partial-1',
      pactId,
      network: 'testnet',
      escrowAddress: STAGING_ESCROW,
      sender: STAGING_BUYER,
      asset: { code: 'XLM', issuer: null },
      amount: 100_000_000n,
      observedAt: BASE_TIME,
    });
    assert.equal(partial.classification, 'partial_funding');
    assert.equal(partial.fundingState, 'funding_pending');
    assert.equal(partial.shortfall, 150_000_000n);

    const over = h.reconciler.reconcileDeposit({
      depositId: 'dep-over-2',
      pactId,
      network: 'testnet',
      escrowAddress: STAGING_ESCROW,
      sender: STAGING_BUYER,
      asset: { code: 'XLM', issuer: null },
      amount: 200_000_000n,
      observedAt: BASE_TIME + 5,
    });
    assert.equal(over.classification, 'over_funding');
    assert.equal(over.fundingState, 'funded');
    assert.equal(over.creditedAmount, 300_000_000n);
    assert.equal(over.excessDelta, 50_000_000n);
    assert.equal(over.recoverableRecord.returnTarget, STAGING_BUYER);

    const thirdParty = h.reconciler.reconcileDeposit({
      depositId: 'dep-third-party-3',
      pactId,
      network: 'testnet',
      escrowAddress: STAGING_ESCROW,
      sender: STAGING_OUTSIDER,
      asset: { code: 'XLM', issuer: null },
      amount: 30_000_000n,
      observedAt: BASE_TIME + 10,
    });
    assert.equal(thirdParty.classification, 'third_party_deposit');
    assert.equal(thirdParty.countsTowardFunding, false);
    assert.equal(thirdParty.recoverableRecord.returnTarget, STAGING_OUTSIDER);

    const wrongAsset = h.reconciler.reconcileDeposit({
      depositId: 'dep-wrong-asset-4',
      pactId,
      network: 'testnet',
      escrowAddress: STAGING_ESCROW,
      sender: STAGING_BUYER,
      asset: {
        code: 'USDC',
        issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
      },
      amount: 10_000_000n,
      observedAt: BASE_TIME + 15,
    });
    assert.equal(wrongAsset.classification, 'unsupported_asset');
    assert.equal(wrongAsset.countsTowardFunding, false);

    for (const thief of [STAGING_BUYER, STAGING_SELLER, STAGING_RESOLVER]) {
      assert.throws(
        () =>
          h.reconciler.markRecovered({
            pactId,
            recoveryId: thirdParty.recoverableRecord.recoveryId,
            caller: thief,
            recoveryTxHash: `tx-hijack-${thief}`,
            recoveredAt: BASE_TIME + 20,
          }),
        (err) => isSettlementError(err) && err.code === 'RECOVERY_UNAUTHORIZED',
      );
    }
    // Rightful sender's recovery record remains pending and available after rejected hijack attempts.
    assert.equal(
      h.reconciler
        .listRecoverableBalances(pactId)
        .find((r) => r.recoveryId === thirdParty.recoverableRecord.recoveryId)?.status,
      'recoverable',
    );

    const recOutsider = h.reconciler.markRecovered({
      pactId,
      recoveryId: thirdParty.recoverableRecord.recoveryId,
      caller: STAGING_OUTSIDER,
      recoveryTxHash: 'tx-rec-outsider-1',
      recoveredAt: BASE_TIME + 25,
    });
    assert.equal(recOutsider.status, 'recovered');

    const recExcess = h.reconciler.markRecovered({
      pactId,
      recoveryId: over.recoverableRecord.recoveryId,
      caller: STAGING_BUYER,
      recoveryTxHash: 'tx-rec-buyer-excess-1',
      recoveredAt: BASE_TIME + 26,
    });
    assert.equal(recExcess.status, 'recovered');

    h.updatePact({ fundingState: 'released', lifecycle: 'closed' });
    const postSettle = h.reconciler.reconcileDeposit({
      depositId: 'dep-post-settle-5',
      pactId,
      network: 'testnet',
      escrowAddress: STAGING_ESCROW,
      sender: STAGING_BUYER,
      asset: { code: 'XLM', issuer: null },
      amount: 12_000_000n,
      observedAt: BASE_TIME + 30,
    });
    assert.equal(postSettle.classification, 'post_settlement_deposit');
    assert.equal(postSettle.countsTowardFunding, false);
    assert.equal(postSettle.creditedAmount, 300_000_000n);
  });

  test('6. secret hygiene, diagnostic safety, and committed fixture compatibility', () => {
    const h = createHarness({ pactOverrides: { fundingState: 'funded', lifecycle: 'active' } });
    const privateArtifact = 'TOP_SECRET_CUSTOMER_DELIVERABLE_BYTES_9911';

    let caught;
    try {
      h.delivery.submitDelivery({
        pactId: h.getPact().pactId,
        actor: STAGING_OUTSIDER,
        expectedRevision: 1,
        content: privateArtifact,
        evidence: 'PRIVATE_EVIDENCE_BYTES_7733',
        idempotencyKey: 'deliv-secret-check',
      });
    } catch (err) {
      caught = err;
    }
    assert.equal(isSettlementError(caught), true);
    const serialized = JSON.stringify(caught.toJSON());
    assert.equal(serialized.includes(privateArtifact), false);
    assert.equal(serialized.includes('PRIVATE_EVIDENCE_BYTES_7733'), false);
    assert.doesNotThrow(() => assertNoSecretMaterial(serialized, 'diagnostic_error'));

    // Committed testnet fixture set remains intact and matches role keys.
    const fixtureData = buildFixtures('testnet');
    assert.equal(fixtureData.pacts.length, 6);
    assert.equal(fixtureData.pacts[0].buyer, STAGING_BUYER);
    assert.equal(fixtureData.pacts[0].seller, STAGING_SELLER);
    assert.equal(fixtureData.pacts[0].resolver, STAGING_RESOLVER);
  });
});
