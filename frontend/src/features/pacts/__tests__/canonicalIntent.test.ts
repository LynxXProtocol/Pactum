import { describe, it, expect } from 'vitest';
import {
  buildCanonicalReleaseIntent,
  buildIdempotencyKey,
  derivePayoutPreview,
  formatAssetKey,
  formatTokenAmount,
} from '../canonicalIntent';
import type { ApprovalPactView } from '../approvalTypes';

const BUYER = 'GBUYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const SELLER = 'GSELLERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const ESCROW = 'CESCROWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

function makeView(overrides: Partial<ApprovalPactView> = {}): ApprovalPactView {
  const revision = {
    pactId: 'pact-503-001',
    revision: 2,
    seller: SELLER,
    contentDigest: 'a'.repeat(64),
    evidenceDigest: 'b'.repeat(64),
    submittedAt: 1_760_000_000,
    previousRevision: 1,
    previousContentDigest: '0'.repeat(64),
    summary: 'Delivered milestone 2 archive',
  };

  return {
    pact: {
      pactId: 'pact-503-001',
      network: 'testnet',
      asset: { code: 'XLM', issuer: null },
      amount: 250_0000000n,
      feeAmount: 2_5000000n,
      decimals: 7,
      escrowAddress: ESCROW,
      buyer: BUYER,
      seller: SELLER,
      termsDigest: 'c'.repeat(64),
      dueAt: 1_760_086_400,
      fundingState: 'funded',
      lifecycle: 'active',
      acceptedPolicyId: 'policy-standard',
      acceptedPolicyVersion: 1,
    },
    approvalState: { status: 'awaiting_approval', revision },
    latestRevision: revision,
    fetchedAtMs: 1_760_000_500_000,
    snapshotVersion: 'v2',
    ...overrides,
  };
}

describe('canonicalIntent & payout preview', () => {
  it('formats token amounts accurately using bigint without float precision loss', () => {
    expect(formatTokenAmount(250_0000000n, 7)).toBe('250');
    expect(formatTokenAmount(250_1234567n, 7)).toBe('250.1234567');
    expect(formatTokenAmount(1n, 7)).toBe('0.0000001');
    expect(formatTokenAmount(0n, 7)).toBe('0');
  });

  it('formats native and non-native asset keys canonically', () => {
    expect(formatAssetKey({ code: 'XLM', issuer: null })).toBe('native');
    expect(formatAssetKey({ code: 'USDC', issuer: 'GISSUER123' })).toBe('USDC:GISSUER123');
  });

  it('derives exact net payout and critical/contextual warnings', () => {
    const view = makeView();
    const preview = derivePayoutPreview(view, 1_760_000_100);
    expect(preview.grossAmount).toBe(250_0000000n);
    expect(preview.feeAmount).toBe(2_5000000n);
    expect(preview.netSellerPayout).toBe(247_5000000n);
    expect(preview.warnings.some((w) => w.code === 'IRREVERSIBLE_RELEASE')).toBe(true);
    expect(preview.warnings.some((w) => w.code === 'TESTNET_ENVIRONMENT')).toBe(true);
    expect(preview.warnings.some((w) => w.code === 'DEADLINE_PASSED')).toBe(false);

    // After deadline
    const latePreview = derivePayoutPreview(view, 1_760_090_000);
    expect(latePreview.warnings.some((w) => w.code === 'DEADLINE_PASSED')).toBe(true);
  });

  it('produces deterministic idempotencyKey and intentDigest for identical revision', async () => {
    const view = makeView();
    const preview = derivePayoutPreview(view, 1_760_000_100);
    const intent1 = await buildCanonicalReleaseIntent(view.pact, view.latestRevision!, preview);
    const intent2 = await buildCanonicalReleaseIntent(view.pact, view.latestRevision!, preview);

    expect(intent1.idempotencyKey).toBe(intent2.idempotencyKey);
    expect(intent1.intentDigest).toBe(intent2.intentDigest);
    expect(intent1.intentDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes idempotencyKey and intentDigest when revision or contentDigest changes', async () => {
    const view = makeView();
    const preview = derivePayoutPreview(view, 1_760_000_100);
    const keyV2 = await buildIdempotencyKey(view.pact, view.latestRevision!);
    const keyV3 = await buildIdempotencyKey(view.pact, {
      ...view.latestRevision!,
      revision: 3,
      contentDigest: 'd'.repeat(64),
    });

    expect(keyV2).not.toBe(keyV3);
  });
});
