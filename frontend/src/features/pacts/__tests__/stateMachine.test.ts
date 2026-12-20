import { describe, it, expect } from 'vitest';
import {
  approvalJourneyReducer,
  createInitialJourneyState,
  MAX_DIAGNOSTIC_EVENTS,
} from '../stateMachine';
import { buildCanonicalReleaseIntent, derivePayoutPreview } from '../canonicalIntent';
import type { ApprovalPactView } from '../approvalTypes';

const BUYER = 'GBUYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const OTHER = 'GOTHERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const SELLER = 'GSELLERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const ESCROW = 'CESCROWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

const NOW_MS = 1_760_000_500_000;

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
  };

  return {
    pact: {
      pactId: 'pact-503-001',
      network: 'testnet',
      asset: { code: 'XLM', issuer: null },
      amount: 100_0000000n,
      feeAmount: 1_0000000n,
      decimals: 7,
      escrowAddress: ESCROW,
      buyer: BUYER,
      seller: SELLER,
      termsDigest: 'c'.repeat(64),
      dueAt: 1_760_086_400,
      fundingState: 'funded',
      lifecycle: 'active',
      acceptedPolicyId: 'policy-v1',
      acceptedPolicyVersion: 1,
    },
    approvalState: { status: 'awaiting_approval', revision },
    latestRevision: revision,
    fetchedAtMs: NOW_MS - 5_000,
    snapshotVersion: 'v2',
    ...overrides,
  };
}

describe('approvalJourneyReducer invariants', () => {
  it('enforces buyer authorization and wallet connection boundaries', () => {
    const view = makeView();
    const preview = derivePayoutPreview(view, NOW_MS / 1000);

    // Disconnected wallet
    const sDisconnected = approvalJourneyReducer(
      createInitialJourneyState(view.pact.pactId, null, 'testnet'),
      { type: 'LOAD_SUCCESS', view, preview, nowMs: NOW_MS },
    );
    expect(sDisconnected.status).toBe('wallet_disconnected');

    // Non-buyer wallet
    const sWrongActor = approvalJourneyReducer(
      createInitialJourneyState(view.pact.pactId, OTHER, 'testnet'),
      { type: 'LOAD_SUCCESS', view, preview, nowMs: NOW_MS },
    );
    expect(sWrongActor.status).toBe('unauthorized');
    expect(sWrongActor.errorCode).toBe('UNAUTHORIZED');

    // Wrong network
    const sWrongNet = approvalJourneyReducer(
      createInitialJourneyState(view.pact.pactId, BUYER, 'mainnet'),
      { type: 'LOAD_SUCCESS', view, preview, nowMs: NOW_MS },
    );
    expect(sWrongNet.status).toBe('unauthorized');
    expect(sWrongNet.errorCode).toBe('NETWORK_MISMATCH');
  });

  it('fails closed when snapshot data is stale', () => {
    const staleView = makeView({ fetchedAtMs: NOW_MS - 120_000 });
    const preview = derivePayoutPreview(staleView, NOW_MS / 1000);

    const state = approvalJourneyReducer(
      createInitialJourneyState(staleView.pact.pactId, BUYER, 'testnet'),
      { type: 'LOAD_SUCCESS', view: staleView, preview, nowMs: NOW_MS, maxStalenessMs: 60_000 },
    );
    expect(state.status).toBe('stale');
    expect(state.errorCode).toBe('STALE_SNAPSHOT');
  });

  it('handles disputed, changed, failed (with idempotent retry), and confirmed outcomes', async () => {
    const view = makeView();
    const preview = derivePayoutPreview(view, NOW_MS / 1000);
    const intent = await buildCanonicalReleaseIntent(view.pact, view.latestRevision!, preview);

    let state = approvalJourneyReducer(
      createInitialJourneyState(view.pact.pactId, BUYER, 'testnet'),
      { type: 'LOAD_SUCCESS', view, preview, nowMs: NOW_MS },
    );
    expect(state.status).toBe('ready');

    state = approvalJourneyReducer(state, { type: 'OPEN_INTENT_REVIEW', intent, nowMs: NOW_MS });
    expect(state.status).toBe('reviewing_intent');

    state = approvalJourneyReducer(state, { type: 'SIGN_START', nowMs: NOW_MS });
    expect(state.status).toBe('signing');
    expect(state.attemptCount).toBe(1);

    // Concurrent double-submit while signing must be ignored
    const doubleSubmit = approvalJourneyReducer(state, { type: 'SIGN_START', nowMs: NOW_MS + 10 });
    expect(doubleSubmit.attemptCount).toBe(1);

    // Transient failure preserves intent & idempotencyKey for retry
    state = approvalJourneyReducer(state, {
      type: 'RELEASE_RESULT',
      nowMs: NOW_MS + 1000,
      result: {
        ok: false,
        code: 'TRANSIENT_RPC_ERROR',
        message: 'Soroban RPC timed out',
        retryable: true,
      },
    });
    expect(state.status).toBe('failed');
    expect(state.retryable).toBe(true);
    expect(state.intent?.idempotencyKey).toBe(intent.idempotencyKey);

    // Retry reuses the exact same intent & idempotencyKey
    state = approvalJourneyReducer(state, { type: 'RETRY_RELEASE', nowMs: NOW_MS + 2000 });
    expect(state.status).toBe('reviewing_intent');
    expect(state.intent?.idempotencyKey).toBe(intent.idempotencyKey);

    state = approvalJourneyReducer(state, { type: 'SIGN_START', nowMs: NOW_MS + 2100 });
    state = approvalJourneyReducer(state, {
      type: 'RELEASE_RESULT',
      nowMs: NOW_MS + 3000,
      result: {
        ok: true,
        confirmation: {
          txHash: 'tx_abc123',
          pactId: view.pact.pactId,
          revision: 2,
          contentDigest: view.latestRevision!.contentDigest,
          netSellerPayout: preview.netSellerPayout.toString(),
          assetKey: 'native',
          confirmedAtMs: NOW_MS + 3000,
          idempotentReplay: false,
        },
      },
    });
    expect(state.status).toBe('confirmed');
    expect(state.confirmation?.txHash).toBe('tx_abc123');
  });

  it('transitions to changed when seller submits a newer revision mid-flight', async () => {
    const view = makeView();
    const preview = derivePayoutPreview(view, NOW_MS / 1000);
    const intent = await buildCanonicalReleaseIntent(view.pact, view.latestRevision!, preview);

    let state = approvalJourneyReducer(
      createInitialJourneyState(view.pact.pactId, BUYER, 'testnet'),
      { type: 'LOAD_SUCCESS', view, preview, nowMs: NOW_MS },
    );
    state = approvalJourneyReducer(state, { type: 'OPEN_INTENT_REVIEW', intent, nowMs: NOW_MS });
    state = approvalJourneyReducer(state, { type: 'SIGN_START', nowMs: NOW_MS });
    state = approvalJourneyReducer(state, {
      type: 'RELEASE_RESULT',
      nowMs: NOW_MS + 500,
      result: {
        ok: false,
        code: 'REVISION_CHANGED',
        message: 'Revision 3 was submitted before approval settled.',
        retryable: false,
        observedRevision: 3,
        observedContentDigest: 'f'.repeat(64),
      },
    });

    expect(state.status).toBe('changed');
    expect(state.intent).toBeNull();
    expect(state.observedRevision).toBe(3);
  });

  it('transitions to disputed when pact is frozen or disputed', () => {
    const disputedView = makeView({
      pact: { ...makeView().pact, lifecycle: 'frozen' },
    });
    const preview = derivePayoutPreview(disputedView, NOW_MS / 1000);

    const state = approvalJourneyReducer(
      createInitialJourneyState(disputedView.pact.pactId, BUYER, 'testnet'),
      { type: 'LOAD_SUCCESS', view: disputedView, preview, nowMs: NOW_MS },
    );
    expect(state.status).toBe('disputed');
  });

  it('aborts in-flight review when wallet account or network changes', async () => {
    const view = makeView();
    const preview = derivePayoutPreview(view, NOW_MS / 1000);
    const intent = await buildCanonicalReleaseIntent(view.pact, view.latestRevision!, preview);

    let state = approvalJourneyReducer(
      createInitialJourneyState(view.pact.pactId, BUYER, 'testnet'),
      { type: 'LOAD_SUCCESS', view, preview, nowMs: NOW_MS },
    );
    state = approvalJourneyReducer(state, { type: 'OPEN_INTENT_REVIEW', intent, nowMs: NOW_MS });
    expect(state.status).toBe('reviewing_intent');

    state = approvalJourneyReducer(state, {
      type: 'WALLET_UPDATED',
      address: OTHER,
      network: 'testnet',
      nowMs: NOW_MS + 100,
    });
    expect(state.status).toBe('unauthorized');
    expect(state.intent).toBeNull();
  });

  it('caps diagnostic event buffer to MAX_DIAGNOSTIC_EVENTS for O(1) memory', () => {
    const view = makeView();
    const preview = derivePayoutPreview(view, NOW_MS / 1000);
    let state = createInitialJourneyState(view.pact.pactId, BUYER, 'testnet');

    for (let i = 0; i < MAX_DIAGNOSTIC_EVENTS + 15; i++) {
      state = approvalJourneyReducer(state, {
        type: 'LOAD_SUCCESS',
        view,
        preview,
        nowMs: NOW_MS + i,
      });
    }
    expect(state.diagnostics.length).toBe(MAX_DIAGNOSTIC_EVENTS);
  });
});
