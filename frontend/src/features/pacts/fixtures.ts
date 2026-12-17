/**
 * Deterministic fixtures for the Approval & Payment-Release Journey (#503).
 *
 * Used when upstream backend/contract dependencies (PACT-035/036/060/079/080/082)
 * are not yet deployed, and for reproducible interaction / accessibility walkthroughs.
 */
import type {
  ApprovalPactView,
  PactApprovalDataSource,
  PayoutReleaseGateway,
  ReleaseGatewayResult,
} from './types';

export const FIXTURE_BUYER = 'GBUYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const FIXTURE_SELLER = 'GSELLERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const FIXTURE_ESCROW = 'CESCROWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export type FixtureScenario =
  | 'ready'
  | 'empty'
  | 'stale'
  | 'disputed'
  | 'changed_on_release'
  | 'fail_once_then_confirm'
  | 'user_rejected';

export function buildFixtureApprovalView(
  pactId: string,
  scenario: FixtureScenario,
  nowMs: number = Date.now(),
): ApprovalPactView | null {
  if (scenario === 'empty') {
    return null;
  }

  const revision = {
    pactId,
    revision: 2,
    seller: FIXTURE_SELLER,
    contentDigest: '4f3c2b1a9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b',
    evidenceDigest: '9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b',
    submittedAt: Math.floor((nowMs - 3_600_000) / 1000),
    previousRevision: 1,
    previousContentDigest: '1111111111111111111111111111111111111111111111111111111111111111',
    summary: 'Milestone 2 delivery bundle (verified SHA-256 artifact)',
  };

  return {
    pact: {
      pactId,
      network: 'testnet',
      asset: { code: 'XLM', issuer: null },
      amount: 500_0000000n,
      feeAmount: 5_0000000n,
      decimals: 7,
      escrowAddress: FIXTURE_ESCROW,
      buyer: FIXTURE_BUYER,
      seller: FIXTURE_SELLER,
      termsDigest: '7777777777777777777777777777777777777777777777777777777777777777',
      dueAt: Math.floor((nowMs + 86_400_000) / 1000),
      fundingState: 'funded',
      lifecycle: scenario === 'disputed' ? 'frozen' : 'active',
      acceptedPolicyId: 'policy-standard-v1',
      acceptedPolicyVersion: 1,
    },
    approvalState: { status: 'awaiting_approval', revision },
    latestRevision: revision,
    fetchedAtMs: scenario === 'stale' ? nowMs - 120_000 : nowMs,
    snapshotVersion: 'v2',
  };
}

export function createFixtureDataSource(scenario: FixtureScenario): PactApprovalDataSource {
  let refreshed = false;
  return {
    async fetchApprovalView(pactId: string): Promise<ApprovalPactView | null> {
      const effectiveScenario = scenario === 'stale' && refreshed ? 'ready' : scenario;
      refreshed = true;
      return buildFixtureApprovalView(pactId, effectiveScenario, Date.now());
    },
  };
}

export function createFixtureReleaseGateway(scenario: FixtureScenario): PayoutReleaseGateway {
  const seenKeys = new Set<string>();
  let attempts = 0;

  return {
    async executeRelease({ intent, signerAddress, connectedNetwork }): Promise<ReleaseGatewayResult> {
      attempts += 1;

      if (signerAddress !== intent.buyer) {
        return {
          ok: false,
          code: 'UNAUTHORIZED',
          message: 'Connected wallet does not match the pact buyer.',
          retryable: false,
        };
      }

      if (connectedNetwork !== intent.network) {
        return {
          ok: false,
          code: 'NETWORK_MISMATCH',
          message: `Wallet network (${connectedNetwork}) does not match pact network (${intent.network}).`,
          retryable: false,
        };
      }

      if (scenario === 'disputed') {
        return {
          ok: false,
          code: 'PACT_DISPUTED',
          message: 'Pact was frozen by an active dispute before release could execute.',
          retryable: false,
        };
      }

      if (scenario === 'changed_on_release') {
        return {
          ok: false,
          code: 'REVISION_CHANGED',
          message: 'Seller submitted revision 3 while you were reviewing revision 2.',
          retryable: false,
          observedRevision: intent.revision + 1,
          observedContentDigest: 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
        };
      }

      if (scenario === 'user_rejected') {
        return {
          ok: false,
          code: 'USER_REJECTED',
          message: 'Wallet signature was declined by the user.',
          retryable: true,
        };
      }

      if (scenario === 'fail_once_then_confirm' && attempts === 1) {
        return {
          ok: false,
          code: 'TRANSIENT_RPC_ERROR',
          message: 'Temporary Soroban RPC timeout. Safe to retry with the same idempotency key.',
          retryable: true,
        };
      }

      const idempotentReplay = seenKeys.has(intent.idempotencyKey);
      seenKeys.add(intent.idempotencyKey);

      return {
        ok: true,
        confirmation: {
          txHash: `tx_${intent.intentDigest.slice(0, 24)}`,
          pactId: intent.pactId,
          revision: intent.revision,
          contentDigest: intent.contentDigest,
          netSellerPayout: intent.netSellerPayout,
          assetKey: intent.assetKey,
          confirmedAtMs: Date.now(),
          idempotentReplay,
        },
      };
    },
  };
}
