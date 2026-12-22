import { describe, expect, it } from 'vitest';
import type { Commitment } from '@/lib/api';
import { buildPactViewModel, type BuildPactViewModelInput } from '../viewModel';

const ISSUER = 'GBY54VG5G4A7DC4D6YJ6GHD4X4QW2AR43JLYZ2QVWSHKACWK3BLDR5IX';
const COUNTERPARTY = 'GCJUKU7Q2X3Y4Z5A6B7C8D9E2F3G4H5J6K7L8M9N2P3Q4R5S6T7U8V9W2X';
const OUTSIDER = 'GD4UFB7Q2X3Y4Z5A6B7C8D9E2F3G4H5J6K7L8M9N2P3Q4R5S6T7U8V9W2X';
const NOW = 2_000_000_000_000;

const baseCommitment: Commitment = {
  id: '42',
  issuer: ISSUER,
  counterparty: COUNTERPARTY,
  terms_hash: 'hash-fixture',
  due_at: 1_999_999_999,
  status: 'Pending',
  outcome: null,
  encrypted: true,
};

function input(overrides: Partial<BuildPactViewModelInput> = {}): BuildPactViewModelInput {
  return {
    kind: 'pact',
    pactId: '42',
    walletAddress: null,
    loading: false,
    error: null,
    commitment: baseCommitment,
    nowMs: NOW,
    ...overrides,
  };
}

describe('pact view model', () => {
  it('hides private pact details until a wallet connects', () => {
    const view = buildPactViewModel(input());
    expect(view).toEqual({ state: 'wallet-required', kind: 'pact', pactId: '42' });
    expect(JSON.stringify(view)).not.toContain(ISSUER);
    expect(JSON.stringify(view)).not.toContain('hash-fixture');
  });

  it('restricts private pacts to issuer or counterparty', () => {
    const view = buildPactViewModel(input({ walletAddress: OUTSIDER }));
    expect(view.state).toBe('restricted');
    expect(JSON.stringify(view)).not.toContain(COUNTERPARTY);
  });

  it('shows a private pact to a party without terms or terms hash', () => {
    const view = buildPactViewModel(input({ walletAddress: ISSUER }));
    expect(view.state).toBe('ready');
    if (view.state !== 'ready') return;
    expect(view.summary.parties).toHaveLength(2);
    expect(view.summary.stale).toBe(true);
    expect(JSON.stringify(view)).not.toContain('hash-fixture');
  });

  it('renders public invites with no parties before wallet connection', () => {
    const view = buildPactViewModel(input({ kind: 'invite', pactId: '42' }));
    expect(view.state).toBe('ready');
    if (view.state !== 'ready') return;
    expect(view.summary.parties).toBeNull();
    expect(view.summary.stale).toBe(true);
  });

  it('derives a receipt reference only for receipt routes with an outcome', () => {
    const pending = buildPactViewModel(input({ kind: 'receipt' }));
    expect(pending.state).toBe('ready');
    if (pending.state === 'ready') expect(pending.summary.settlementRef).toBeNull();

    const settled = buildPactViewModel(
      input({
        kind: 'receipt',
        commitment: { ...baseCommitment, status: 'Fulfilled', outcome: 'Fulfilled' },
      }),
    );
    expect(settled.state).toBe('ready');
    if (settled.state === 'ready') {
      expect(settled.summary.settlementRef).toBe('pact-42-fulfilled');
      expect(settled.summary.stale).toBe(false);
    }
  });

  it('keeps loading, empty and error states explicit', () => {
    const authorized = { walletAddress: ISSUER };
    expect(buildPactViewModel(input({ ...authorized, loading: true })).state).toBe('loading');
    expect(buildPactViewModel(input({ ...authorized, commitment: null })).state).toBe('empty');
    expect(buildPactViewModel(input({ ...authorized, error: 'Network unavailable' })).state).toBe('error');
    expect(
      buildPactViewModel(input({ kind: 'invite', loading: true, error: 'ignored while loading' }))
        .state,
    ).toBe('loading');
  });
});
