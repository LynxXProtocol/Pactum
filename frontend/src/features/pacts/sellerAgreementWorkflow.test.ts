import { describe, expect, it } from 'vitest';
import {
  createInitialSellerState,
  sellerWorkflowReducer,
} from './sellerAgreementWorkflow';
import type { SellerPactRecord } from './sellerAgreementTypes';

const SELLER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const SELLER_2 = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB43G';
const NOW_MS = Date.parse('2026-12-21T12:00:00.000Z');

const SAMPLE_PACT: SellerPactRecord = {
  id: 'pact-1',
  seller: SELLER,
  buyer: null,
  resolver: null,
  status: 'draft',
  currentVersion: 1,
  acceptedVersion: null,
  termsHash: 'd'.repeat(64),
  terms: {
    title: 'Design sprint',
    description: 'Deliver wireframes',
    amountMinor: 1_000_000_000,
    currency: 'XLM',
    dueAt: '2026-12-28T12:00:00.000Z',
  },
  createdAt: '2026-12-21T12:00:00.000Z',
  updatedAt: '2026-12-21T12:00:00.000Z',
  acceptedAt: null,
};

describe('sellerAgreementWorkflow (#502 / PACT-094)', () => {
  it('enforces wallet, network, auth, and account-change transitions safely', () => {
    const disconnected = createInitialSellerState({
      walletAddress: null,
      supportedNetwork: true,
      hasAuthToken: false,
      sessionEpoch: 1,
      nowMs: NOW_MS,
    });
    expect(disconnected.status).toBe('wallet_disconnected');

    const wrongNetwork = sellerWorkflowReducer(disconnected, {
      type: 'WALLET_SYNC',
      walletAddress: SELLER,
      supportedNetwork: false,
      hasAuthToken: false,
      sessionEpoch: 2,
    });
    expect(wrongNetwork.status).toBe('wrong_network');

    const needsAuth = sellerWorkflowReducer(wrongNetwork, {
      type: 'WALLET_SYNC',
      walletAddress: SELLER,
      supportedNetwork: true,
      hasAuthToken: false,
      sessionEpoch: 3,
    });
    expect(needsAuth.status).toBe('auth_required');

    const empty = sellerWorkflowReducer(needsAuth, {
      type: 'WALLET_SYNC',
      walletAddress: SELLER,
      supportedNetwork: true,
      hasAuthToken: true,
      sessionEpoch: 4,
    });
    expect(empty.status).toBe('empty');

    const loaded = sellerWorkflowReducer(empty, {
      type: 'DRAFT_SAVED',
      pact: SAMPLE_PACT,
      versions: [],
      invitations: [],
      message: 'Saved',
    });
    expect(loaded.status).toBe('ready');

    const switched = sellerWorkflowReducer(loaded, {
      type: 'WALLET_SYNC',
      walletAddress: SELLER_2,
      supportedNetwork: true,
      hasAuthToken: false,
      sessionEpoch: 5,
    });
    expect(switched.status).toBe('account_changed');
    expect(switched.draft).toBeNull();
    expect(switched.errorCode).toBe('ACCOUNT_CHANGED');
  });

  it('routes STALE_VERSION to stale state and preserves dirty edits on refresh when requested', () => {
    const initial = createInitialSellerState({
      walletAddress: SELLER,
      supportedNetwork: true,
      hasAuthToken: true,
      sessionEpoch: 1,
      nowMs: NOW_MS,
    });
    const edited = sellerWorkflowReducer(initial, {
      type: 'UPDATE_FIELD',
      field: 'title',
      value: 'My unsaved edited title',
    });
    const stale = sellerWorkflowReducer(edited, {
      type: 'REQUEST_FAILED',
      code: 'STALE_VERSION',
      message: 'Version conflict',
      retryable: true,
    });
    expect(stale.status).toBe('stale');

    const refreshedPreservingEdits = sellerWorkflowReducer(stale, {
      type: 'LOADED_PACT',
      pact: { ...SAMPLE_PACT, currentVersion: 2 },
      versions: [],
      invitations: [],
      resetForm: stale.form,
      preserveDirty: true,
    });
    expect(refreshedPreservingEdits.status).toBe('editing');
    expect(refreshedPreservingEdits.form.title).toBe('My unsaved edited title');
    expect(refreshedPreservingEdits.draft?.currentVersion).toBe(2);
  });
});
