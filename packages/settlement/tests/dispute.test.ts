import { describe, expect, it } from 'vitest';
import {
  DeliveryLedger,
  DisputeFreezeCoordinator,
  ExactAmountFunding,
  FixedClock,
  InMemoryReleaseStore,
  ReleaseAuthorizer,
  SettlementError,
  digestPayload,
  type AcceptedTerms,
  type AcceptedTermsReader,
  type DisputeEvent,
  type DisputeFreezeEvent,
  type PreparedReleaseTransaction,
  type ProviderEscrowState,
  type ReleaseEscrowProvider,
  type ReleaseSigner,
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

const REASON_DIGEST = digestPayload('dispute-reason-quality-mismatch');

function setup() {
  const pacts = new FixturePactReader();
  const policies = new FixturePolicyReader([DEFAULT_POLICY]);
  const clock = new FixedClock(FIXTURE_NOW);
  const delivery = new DeliveryLedger({ pacts, policies, clock });
  const events: DisputeFreezeEvent[] = [];

  const pact = {
    ...makePact({
      lifecycle: 'active',
      fundingState: 'funded',
      amount: 1_000_000n,
    }),
    resolverAddress: FIXTURE_ARBITRATOR,
  };
  pacts.put(pact);

  const releaseStore = new InMemoryReleaseStore();
  const disputes = new DisputeFreezeCoordinator({
    pacts,
    policies,
    clock,
    delivery,
    provider: {
      supportsDispute: true,
      async openDispute() {
        return { txHash: 'tx-dispute-1', status: 'disputed' };
      },
    },
    releaseInvalidator: {
      invalidateAuthorizations: (pactId, reason) => {
        for (const auth of releaseStore.listAuthorizations(pactId)) {
          if (auth.status === 'authorized') {
            releaseStore.updateAuthorization({
              ...auth,
              status: 'invalidated',
              invalidationReason: reason,
              invalidatedAt: clock.nowSeconds(),
            });
          }
        }
      },
    },
    onEvent: (event) => events.push(event),
  });

  const acceptedTerms: AcceptedTermsReader = {
    get: (pactId): AcceptedTerms | undefined =>
      pactId === pact.pactId
        ? {
            pactId: pact.pactId,
            digest: pact.termsDigest,
            buyerAccepted: true,
            sellerAccepted: true,
          }
        : undefined,
  };

  const providerState: ProviderEscrowState = {
    escrowAddress: pact.escrowAddress,
    network: pact.network,
    asset: pact.asset,
    balance: pact.amount,
    status: 'funded',
    termsDigest: pact.termsDigest,
    roles: {
      providerId: 'soroban-escrow',
      providerVersion: '1.0.0',
      buyerAddress: pact.buyer,
      sellerAddress: pact.seller,
      releaseAuthority: pact.buyer,
      arbitratorAddress: FIXTURE_ARBITRATOR,
    },
  };

  const provider: ReleaseEscrowProvider = {
    async getEscrowState() {
      return providerState;
    },
    async prepareRelease(input): Promise<PreparedReleaseTransaction> {
      return {
        pactId: input.pactId,
        network: pact.network,
        networkPassphrase: 'Test SDF Network ; September 2015',
        contractAddress: pact.escrowAddress,
        method: 'release',
        asset: pact.asset,
        amount: input.amount,
        recipient: input.seller,
        releaseAuthority: input.buyer,
        sequence: '100',
        timeoutSeconds: input.timeoutSeconds,
        expiresAt: clock.nowSeconds() + input.timeoutSeconds,
        payloadDigest: digestPayload(`${input.pactId}:${input.authorizationId}`),
        envelopeXdr: 'AAAA',
      };
    },
    async submitRelease() {
      return {
        status: 'confirmed',
        transactionHash: 'tx-release-1',
        ledger: 100,
        preBalance: pact.amount,
        postBalance: 0n,
        events: [],
      };
    },
    async getSubmissionStatus() {
      return { status: 'not_found' };
    },
  };

  const signer: ReleaseSigner = {
    async signPreparedRelease({ prepared }) {
      return {
        authorizationId: 'auth',
        payloadDigest: prepared.payloadDigest,
        signedEnvelopeXdr: 'AAAA-signed',
        signerAddress: pact.buyer,
      };
    },
  };

  const authorizer = new ReleaseAuthorizer({
    pacts,
    policies,
    acceptedTerms,
    delivery,
    provider,
    signer,
    clock,
    disputes,
    store: releaseStore,
  });

  return { pact, delivery, disputes, authorizer, events };
}

describe('DisputeFreezeCoordinator (#486)', () => {
  it('allows only authorized parties to open a dispute and rejects outsiders', async () => {
    const { pact, disputes } = setup();

    await expect(
      disputes.openDispute({
        pactId: pact.pactId,
        caller: FIXTURE_OUTSIDER,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'dispute-outsider',
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_ROLE_MISMATCH' });

    const opened = await disputes.openDispute({
      pactId: pact.pactId,
      caller: FIXTURE_BUYER,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'dispute-buyer-1',
    });

    expect(opened.duplicate).toBe(false);
    expect(opened.dispute.status).toBe('frozen');
    expect(opened.dispute.openedBy).toBe(FIXTURE_BUYER);

    const replay = await disputes.openDispute({
      pactId: pact.pactId,
      caller: FIXTURE_BUYER,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'dispute-buyer-1',
    });
    expect(replay.duplicate).toBe(true);
  });

  it('refuses to freeze funded money when no independent resolver is configured', async () => {
    const { pact } = setup();
    const noResolver = { ...pact, resolverAddress: undefined };
    const pacts = new FixturePactReader([noResolver]);
    const coordinator = new DisputeFreezeCoordinator({
      pacts,
      policies: new FixturePolicyReader([DEFAULT_POLICY]),
      clock: new FixedClock(FIXTURE_NOW),
      provider: {
        async openDispute() {
          throw new Error('must not call provider without a resolver');
        },
      },
    });

    await expect(
      coordinator.openDispute({
        pactId: noResolver.pactId,
        caller: FIXTURE_BUYER,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'dispute-no-resolver',
      }),
    ).rejects.toMatchObject({ code: 'RESOLVER_ROLE_REQUIRED' });
    expect(coordinator.getDisputeRecord(pact.pactId)).toBeNull();
  });

  it('freezes releases and invalidates prior approvals even if an old UI still offers approval', async () => {
    const { pact, delivery, disputes, authorizer } = setup();

    const submitted = delivery.submitDelivery({
      pactId: pact.pactId,
      actor: FIXTURE_SELLER,
      expectedRevision: 1,
      content: 'deliverable-v1',
      evidence: 'evidence-v1',
      idempotencyKey: 'deliv-1',
    });

    // Buyer approves & authorizes release BEFORE dispute is opened (old UI holds this authorization).
    const authResult = await authorizer.authorizeRelease({
      pactId: pact.pactId,
      actor: FIXTURE_BUYER,
      revision: submitted.revision.revision,
      contentDigest: submitted.revision.contentDigest,
      termsDigest: pact.termsDigest,
      idempotencyKey: 'auth-pre-dispute',
    });

    // Seller (or buyer) opens a dispute.
    await disputes.openDispute({
      pactId: pact.pactId,
      caller: FIXTURE_SELLER,
      reasonDigest: REASON_DIGEST,
      idempotencyKey: 'dispute-seller-1',
    });

    // Old UI tries to execute the pre-dispute release authorization -> rejected!
    await expect(
      authorizer.executeRelease({
        pactId: pact.pactId,
        actor: FIXTURE_BUYER,
        authorizationId: authResult.authorization.authorizationId,
        idempotencyKey: 'exec-stale-ui',
      }),
    ).rejects.toThrowError(SettlementError);

    // Old UI tries to issue a fresh release authorization while disputed -> rejected!
    await expect(
      authorizer.authorizeRelease({
        pactId: pact.pactId,
        actor: FIXTURE_BUYER,
        revision: submitted.revision.revision,
        contentDigest: submitted.revision.contentDigest,
        termsDigest: pact.termsDigest,
        idempotencyKey: 'auth-during-dispute',
      }),
    ).rejects.toMatchObject({ code: 'DELIVERY_DISPUTED' });

    // Even after resolver marks dispute resolved, old disputed revision cannot be released without re-approval.
    disputes.resolveDispute({
      pactId: pact.pactId,
      caller: FIXTURE_ARBITRATOR,
    });

    await expect(
      authorizer.authorizeRelease({
        pactId: pact.pactId,
        actor: FIXTURE_BUYER,
        revision: submitted.revision.revision,
        contentDigest: submitted.revision.contentDigest,
        termsDigest: pact.termsDigest,
        idempotencyKey: 'auth-after-resolve-same-rev',
      }),
    ).rejects.toMatchObject({ code: 'DELIVERY_DISPUTED' });
  });

  it('fails closed when provider does not support disputes', async () => {
    const pacts = new FixturePactReader();
    const policies = new FixturePolicyReader([DEFAULT_POLICY]);
    const clock = new FixedClock(FIXTURE_NOW);
    const pact = {
      ...makePact({ lifecycle: 'active', fundingState: 'funded' }),
      resolverAddress: FIXTURE_ARBITRATOR,
    };
    pacts.put(pact);

    const disputes = new DisputeFreezeCoordinator({
      pacts,
      policies,
      clock,
      provider: {
        supportsDispute: false,
        async openDispute() {
          throw new Error('should not be called');
        },
      },
    });

    await expect(
      disputes.openDispute({
        pactId: pact.pactId,
        caller: FIXTURE_BUYER,
        reasonDigest: REASON_DIGEST,
        idempotencyKey: 'dispute-unsupported',
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_PROVIDER_CAPABILITY' });

    expect(disputes.getDisputeState(pact.pactId)).toBeUndefined();
  });
});
