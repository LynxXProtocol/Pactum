import { describe, expect, it, vi } from 'vitest';
import type { Commitment } from '@/lib/api';
import {
  PACT_CACHE_TTL_MS,
  clearCachedPact,
  evaluateFreshness,
  isReadOnlyFreshness,
  readCachedPact,
  writeCachedPact,
  type CacheStorage,
  type PactRecord,
} from '../freshness';
import {
  LIVE_REVALIDATION_MAX_AGE_MS,
  evaluateLiveAction,
  revalidatePactBeforeAction,
} from '../liveRevalidation';
import { buildPactViewModel, type BuildPactViewModelInput } from '../viewModel';

const ISSUER = 'GBY54VG5G4A7DC4D6YJ6GHD4X4QW2AR43JLYZ2QVWSHKACWK3BLDR5IX';
const COUNTERPARTY = 'GCJUKU7Q2X3Y4Z5A6B7C8D9E2F3G4H5J6K7L8M9N2P3Q4R5S6T7U8V9W2X';
const NOW = 2_000_000_000_000;

const fixtureCommitment: Commitment = {
  id: '42',
  issuer: ISSUER,
  counterparty: COUNTERPARTY,
  terms_hash: 'private-terms-hash-fixture',
  due_at: 1_999_999_999,
  status: 'Pending',
  outcome: null,
  encrypted: true,
};

const safeRecord: PactRecord = {
  id: '42',
  issuer: ISSUER,
  counterparty: COUNTERPARTY,
  due_at: 1_999_999_999,
  status: 'Pending',
  outcome: null,
};

class MemoryStorage implements CacheStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.has(key) ? (this.values.get(key) as string) : null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  raw(): string {
    return [...this.values.values()].join('');
  }
}

function input(overrides: Partial<BuildPactViewModelInput> = {}): BuildPactViewModelInput {
  return {
    kind: 'pact',
    pactId: '42',
    walletAddress: ISSUER,
    loading: false,
    error: null,
    commitment: safeRecord,
    nowMs: NOW,
    ...overrides,
  };
}

describe('pact cache safety', () => {
  it('stores only display-safe fields and never terms hashes or ciphertext', () => {
    const storage = new MemoryStorage();
    expect(writeCachedPact('42', fixtureCommitment, NOW, storage)).toBe(true);
    const raw = storage.raw();
    expect(raw).not.toContain('private-terms-hash-fixture');
    expect(raw).not.toContain('terms_hash');
    expect(raw).not.toContain('encrypted');

    const cached = readCachedPact('42', storage);
    expect(cached).not.toBeNull();
    expect(cached?.record).toEqual(safeRecord);
    expect(cached?.cachedAt).toBe(NOW);
  });

  it('rejects wrong pact ids, corrupted data and mismatched versions', () => {
    const storage = new MemoryStorage();
    writeCachedPact('42', fixtureCommitment, NOW, storage);
    expect(readCachedPact('7', storage)).toBeNull();

    storage.setItem('pactum:pact-view:v1:42', '{not-json');
    expect(readCachedPact('42', storage)).toBeNull();

    storage.setItem(
      'pactum:pact-view:v1:42',
      JSON.stringify({ version: 2, pactId: '42', record: safeRecord, cachedAt: NOW }),
    );
    expect(readCachedPact('42', storage)).toBeNull();
  });

  it('refuses to cache a record whose id does not match the route', () => {
    const storage = new MemoryStorage();
    expect(writeCachedPact('7', fixtureCommitment, NOW, storage)).toBe(false);
    expect(readCachedPact('7', storage)).toBeNull();
  });

  it('clears a cached copy on request', () => {
    const storage = new MemoryStorage();
    writeCachedPact('42', fixtureCommitment, NOW, storage);
    clearCachedPact('42', storage);
    expect(readCachedPact('42', storage)).toBeNull();
  });
});

describe('pact data freshness', () => {
  it('marks live data as live only while online', () => {
    expect(
      evaluateFreshness({ origin: 'live', cachedAt: NOW, nowMs: NOW, online: true }),
    ).toBe('live');
    expect(
      evaluateFreshness({ origin: 'live', cachedAt: NOW, nowMs: NOW, online: false }),
    ).toBe('offline-cache');
  });

  it('marks cached copies as fresh, stale or offline and always read-only', () => {
    const fresh = evaluateFreshness({
      origin: 'cache',
      cachedAt: NOW - PACT_CACHE_TTL_MS + 1,
      nowMs: NOW,
      online: true,
    });
    const stale = evaluateFreshness({
      origin: 'cache',
      cachedAt: NOW - PACT_CACHE_TTL_MS - 1,
      nowMs: NOW,
      online: true,
    });
    const offline = evaluateFreshness({
      origin: 'cache',
      cachedAt: NOW,
      nowMs: NOW,
      online: false,
    });

    expect(fresh).toBe('fresh-cache');
    expect(stale).toBe('stale-cache');
    expect(offline).toBe('offline-cache');
    expect(isReadOnlyFreshness(fresh)).toBe(true);
    expect(isReadOnlyFreshness(stale)).toBe(true);
    expect(isReadOnlyFreshness(offline)).toBe(true);
    expect(isReadOnlyFreshness('live')).toBe(false);
  });
});

describe('live action gate', () => {
  it('denies cached data even when the copy is fresh', () => {
    const decision = evaluateLiveAction({
      action: 'report-settlement',
      online: true,
      origin: 'cache',
      revalidatedAt: null,
      nowMs: NOW,
      pactId: '42',
      revalidatedPactId: '42',
    });
    expect(decision.allowed).toBe(false);
    if (decision.allowed) return;
    expect(decision.reason).toBe('no-live-revalidation');
  });

  it('denies offline and stale live checks', () => {
    const offline = evaluateLiveAction({
      action: 'sign',
      online: false,
      origin: 'live',
      revalidatedAt: NOW,
      nowMs: NOW,
    });
    expect(offline.allowed).toBe(false);
    if (!offline.allowed) expect(offline.reason).toBe('offline');

    const stale = evaluateLiveAction({
      action: 'sign',
      online: true,
      origin: 'live',
      revalidatedAt: NOW - LIVE_REVALIDATION_MAX_AGE_MS - 1,
      nowMs: NOW,
    });
    expect(stale.allowed).toBe(false);
    if (!stale.allowed) expect(stale.reason).toBe('stale-revalidation');
  });

  it('allows a recent live check for the matching pact only', () => {
    const allowed = evaluateLiveAction({
      action: 'sign',
      online: true,
      origin: 'live',
      revalidatedAt: NOW - 1_000,
      nowMs: NOW,
      pactId: '42',
      revalidatedPactId: '42',
    });
    expect(allowed.allowed).toBe(true);

    const mismatch = evaluateLiveAction({
      action: 'sign',
      online: true,
      origin: 'live',
      revalidatedAt: NOW - 1_000,
      nowMs: NOW,
      pactId: '42',
      revalidatedPactId: '7',
    });
    expect(mismatch.allowed).toBe(false);
    if (!mismatch.allowed) expect(mismatch.reason).toBe('pact-mismatch');
  });

  it('revalidates live before an action and refreshes the safe cache', async () => {
    const storage = new MemoryStorage();
    const fetcher = vi.fn().mockResolvedValue(fixtureCommitment);
    const decision = await revalidatePactBeforeAction({
      action: 'report-settlement',
      pactId: '42',
      fetcher,
      isOnline: () => true,
      now: () => NOW,
      storage,
    });

    expect(fetcher).toHaveBeenCalledWith('42');
    expect(decision.allowed).toBe(true);
    const cached = readCachedPact('42', storage);
    expect(cached?.record).toEqual(safeRecord);
    expect(cached?.cachedAt).toBe(NOW);
  });

  it('fails closed when offline, missing, mismatched or throwing', async () => {
    const storage = new MemoryStorage();
    writeCachedPact('42', fixtureCommitment, NOW, storage);

    const offlineFetcher = vi.fn();
    const offline = await revalidatePactBeforeAction({
      action: 'sign',
      pactId: '42',
      fetcher: offlineFetcher,
      isOnline: () => false,
      storage,
    });
    expect(offline.allowed).toBe(false);
    if (!offline.allowed) expect(offline.reason).toBe('offline');
    expect(offlineFetcher).not.toHaveBeenCalled();
    expect(readCachedPact('42', storage)).not.toBeNull();

    const missing = await revalidatePactBeforeAction({
      action: 'sign',
      pactId: '42',
      fetcher: async () => null,
      isOnline: () => true,
      now: () => NOW,
      storage,
    });
    expect(missing.allowed).toBe(false);
    if (!missing.allowed) expect(missing.reason).toBe('pact-not-found');
    expect(readCachedPact('42', storage)).toBeNull();

    const mismatch = await revalidatePactBeforeAction({
      action: 'sign',
      pactId: '42',
      fetcher: async () => ({ ...fixtureCommitment, id: '7' }),
      isOnline: () => true,
      now: () => NOW,
      storage,
    });
    expect(mismatch.allowed).toBe(false);
    if (!mismatch.allowed) expect(mismatch.reason).toBe('pact-mismatch');

    const failed = await revalidatePactBeforeAction({
      action: 'sign',
      pactId: '42',
      fetcher: async () => {
        throw new Error('network down');
      },
      isOnline: () => true,
      now: () => NOW,
      storage,
    });
    expect(failed.allowed).toBe(false);
    if (!failed.allowed) expect(failed.reason).toBe('revalidation-failed');
  });
});

describe('offline and cached view model states', () => {
  it('renders an offline-only state when nothing is cached', () => {
    const view = buildPactViewModel(
      input({ commitment: null, online: false, origin: null }),
    );
    expect(view.state).toBe('offline');
  });

  it('renders a read-only cached view when offline and denies live actions', () => {
    const view = buildPactViewModel(
      input({
        kind: 'invite',
        walletAddress: null,
        online: false,
        origin: 'cache',
        cachedAt: NOW - 1_000,
        revalidatedAt: null,
      }),
    );
    expect(view.state).toBe('ready');
    if (view.state !== 'ready') return;
    expect(view.dataFreshness).toBe('offline-cache');
    expect(view.readOnly).toBe(true);
    expect(view.liveActions.sign.allowed).toBe(false);
    expect(view.liveActions['report-settlement'].allowed).toBe(false);
    if (!view.liveActions.sign.allowed) expect(view.liveActions.sign.reason).toBe('offline');
    expect(JSON.stringify(view)).not.toContain('private-terms-hash-fixture');
  });

  it('keeps a failed live refresh as a read-only cache notice', () => {
    const view = buildPactViewModel(
      input({
        kind: 'receipt',
        online: true,
        origin: 'cache',
        cachedAt: NOW - 1_000,
        revalidatedAt: null,
        error: 'Request failed: 503 Service Unavailable',
      }),
    );
    expect(view.state).toBe('ready');
    if (view.state !== 'ready') return;
    expect(view.readOnly).toBe(true);
    expect(view.notice).toBe('Request failed: 503 Service Unavailable');
    expect(view.liveActions['report-settlement'].allowed).toBe(false);
  });

  it('allows live actions only with recent live data for the same pact', () => {
    const view = buildPactViewModel(
      input({
        online: true,
        origin: 'live',
        cachedAt: NOW,
        revalidatedAt: NOW,
      }),
    );
    expect(view.state).toBe('ready');
    if (view.state !== 'ready') return;
    expect(view.readOnly).toBe(false);
    expect(view.liveActions.sign.allowed).toBe(true);
    expect(view.liveActions['report-settlement'].allowed).toBe(true);
  });

  it('does not show cached private pact details to an outsider', () => {
    const view = buildPactViewModel(
      input({
        walletAddress: 'GD4UFB7Q2X3Y4Z5A6B7C8D9E2F3G4H5J6K7L8M9N2P3Q4R5S6T7U8V9W2X',
        online: true,
        origin: 'cache',
        cachedAt: NOW,
        revalidatedAt: null,
      }),
    );
    expect(view.state).toBe('restricted');
  });
});
