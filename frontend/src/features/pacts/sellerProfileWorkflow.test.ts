import { describe, expect, it } from 'vitest';
import {
  createSellerProfileFixtureSnapshot,
  createSellerProfileFixtureTransport,
  FIXTURE_SELLER_ELIGIBLE,
  FIXTURE_SELLER_EMPTY,
  FIXTURE_SELLER_PROFILE_NOW,
  getSellerProfileFixtureLegacy,
  getSellerProfileFixtureSummary,
  type SellerProfileFixtureName,
} from './sellerProfileFixtures';
import { SellerProfileError, type SellerProfileLoadResult } from './sellerProfileTypes';
import {
  initialSellerProfileState,
  sellerProfileReducer,
  toSellerProfileErrorInfo,
  type SellerProfileViewState,
} from './sellerProfileWorkflow';

const NOW = FIXTURE_SELLER_PROFILE_NOW;

function dataFor(name: SellerProfileFixtureName = 'eligible'): SellerProfileLoadResult {
  const summary = getSellerProfileFixtureSummary(name);
  return {
    profile: createSellerProfileFixtureSnapshot(summary, { fetchedAt: NOW }),
    legacy: getSellerProfileFixtureLegacy(name),
    legacyError: null,
  };
}

function readyState(name: SellerProfileFixtureName = 'eligible'): SellerProfileViewState {
  const data = dataFor(name);
  let state = initialSellerProfileState(data.profile.subject);
  state = sellerProfileReducer(state, { type: 'LOAD_STARTED', address: data.profile.subject });
  return sellerProfileReducer(state, {
    type: 'LOAD_SUCCEEDED',
    address: data.profile.subject,
    data,
  });
}

describe('seller profile workflow reducer (PACT-123)', () => {
  it('starts wallet-disconnected without an address and loading with one', () => {
    expect(initialSellerProfileState(null)).toEqual({ phase: 'wallet_disconnected' });
    expect(initialSellerProfileState('   ')).toEqual({ phase: 'wallet_disconnected' });
    expect(initialSellerProfileState(FIXTURE_SELLER_ELIGIBLE.toLowerCase())).toEqual({
      phase: 'loading',
      address: FIXTURE_SELLER_ELIGIBLE,
    });
  });

  it('moves from wallet-disconnected, error and different addresses into loading', () => {
    let state: SellerProfileViewState = { phase: 'wallet_disconnected' };
    state = sellerProfileReducer(state, {
      type: 'LOAD_STARTED',
      address: ` ${FIXTURE_SELLER_EMPTY.toLowerCase()} `,
    });
    expect(state).toEqual({ phase: 'loading', address: FIXTURE_SELLER_EMPTY });

    const errorState = sellerProfileReducer(state, {
      type: 'LOAD_FAILED',
      address: FIXTURE_SELLER_EMPTY,
      error: new SellerProfileError('NOT_FOUND', 'No seller profile was found for this address.'),
    });
    expect(errorState.phase).toBe('error');

    const retry = sellerProfileReducer(errorState, {
      type: 'LOAD_STARTED',
      address: FIXTURE_SELLER_EMPTY,
    });
    expect(retry).toEqual({ phase: 'loading', address: FIXTURE_SELLER_EMPTY });

    const ready = readyState('eligible');
    const switched = sellerProfileReducer(ready, {
      type: 'LOAD_STARTED',
      address: FIXTURE_SELLER_EMPTY,
    });
    expect(switched).toEqual({ phase: 'loading', address: FIXTURE_SELLER_EMPTY });
  });

  it('keeps data visible while refreshing the same address', () => {
    const ready = readyState('eligible');
    expect(ready.phase).toBe('ready');
    if (ready.phase !== 'ready') throw new Error('Expected ready state');

    const refreshing = sellerProfileReducer(ready, {
      type: 'LOAD_STARTED',
      address: FIXTURE_SELLER_ELIGIBLE.toLowerCase(),
    });
    expect(refreshing.phase).toBe('ready');
    if (refreshing.phase !== 'ready') throw new Error('Expected ready state');
    expect(refreshing.refreshing).toBe(true);
    expect(refreshing.data).toBe(ready.data);
    expect(refreshing.refreshError).toBeNull();
  });

  it('loads a snapshot and ignores responses for a different address', () => {
    const data = dataFor('eligible');
    let state = initialSellerProfileState(FIXTURE_SELLER_ELIGIBLE);
    state = sellerProfileReducer(state, {
      type: 'LOAD_STARTED',
      address: FIXTURE_SELLER_ELIGIBLE,
    });
    const loaded = sellerProfileReducer(state, {
      type: 'LOAD_SUCCEEDED',
      address: FIXTURE_SELLER_ELIGIBLE.toLowerCase(),
      data,
    });
    expect(loaded).toEqual({
      phase: 'ready',
      address: FIXTURE_SELLER_ELIGIBLE,
      data,
      refreshing: false,
      refreshError: null,
    });

    const staleResponse = sellerProfileReducer(state, {
      type: 'LOAD_SUCCEEDED',
      address: FIXTURE_SELLER_EMPTY,
      data: dataFor('empty'),
    });
    expect(staleResponse).toBe(state);

    const staleFailure = sellerProfileReducer(state, {
      type: 'LOAD_FAILED',
      address: FIXTURE_SELLER_EMPTY,
      error: new SellerProfileError('NETWORK', 'network down'),
    });
    expect(staleFailure).toBe(state);
  });

  it('exposes retryable and non-retryable first-load errors', () => {
    const loading = initialSellerProfileState(FIXTURE_SELLER_ELIGIBLE);

    const network = sellerProfileReducer(loading, {
      type: 'LOAD_FAILED',
      address: FIXTURE_SELLER_ELIGIBLE,
      error: new SellerProfileError('NETWORK', 'Could not reach the seller profile service.', {
        retryable: true,
      }),
    });
    expect(network).toEqual({
      phase: 'error',
      address: FIXTURE_SELLER_ELIGIBLE,
      error: {
        message: 'Could not reach the seller profile service.',
        code: 'NETWORK',
        retryable: true,
      },
    });

    const notFound = sellerProfileReducer(loading, {
      type: 'LOAD_FAILED',
      address: FIXTURE_SELLER_ELIGIBLE,
      error: new SellerProfileError('NOT_FOUND', 'No seller profile was found.', {
        retryable: false,
      }),
    });
    expect(notFound.phase).toBe('error');
    if (notFound.phase === 'error') {
      expect(notFound.error.retryable).toBe(false);
      expect(notFound.error.code).toBe('NOT_FOUND');
    }
  });

  it('turns a failed refresh into a visible refreshError without discarding the last snapshot', () => {
    const ready = readyState('eligible');
    if (ready.phase !== 'ready') throw new Error('Expected ready state');
    const refreshed = sellerProfileReducer(ready, {
      type: 'LOAD_STARTED',
      address: FIXTURE_SELLER_ELIGIBLE,
    });
    const failed = sellerProfileReducer(refreshed, {
      type: 'LOAD_FAILED',
      address: FIXTURE_SELLER_ELIGIBLE,
      error: new SellerProfileError(
        'SERVER',
        'The seller profile service is temporarily unavailable.',
        {
          status: 503,
          retryable: true,
        },
      ),
    });
    expect(failed.phase).toBe('ready');
    if (failed.phase !== 'ready') throw new Error('Expected ready state');
    expect(failed.data).toBe(ready.data);
    expect(failed.refreshing).toBe(false);
    expect(failed.refreshError).toEqual({
      message: 'The seller profile service is temporarily unavailable.',
      code: 'SERVER',
      retryable: true,
    });

    const dismissed = sellerProfileReducer(failed, { type: 'DISMISS_REFRESH_ERROR' });
    expect(dismissed.phase).toBe('ready');
    if (dismissed.phase === 'ready') expect(dismissed.refreshError).toBeNull();

    const retried = sellerProfileReducer(failed, {
      type: 'LOAD_STARTED',
      address: FIXTURE_SELLER_ELIGIBLE,
    });
    if (retried.phase !== 'ready') throw new Error('Expected ready state');
    expect(retried.refreshError).toBeNull();
    expect(retried.refreshing).toBe(true);

    const updated = dataFor('repeatedCap');
    updated.profile.subject = FIXTURE_SELLER_ELIGIBLE;
    const recovered = sellerProfileReducer(retried, {
      type: 'LOAD_SUCCEEDED',
      address: FIXTURE_SELLER_ELIGIBLE,
      data: updated,
    });
    if (recovered.phase !== 'ready') throw new Error('Expected ready state');
    expect(recovered.data).toBe(updated);
    expect(recovered.refreshing).toBe(false);
    expect(recovered.refreshError).toBeNull();
  });

  it('falls back to an explicit UNKNOWN error for non-typed failures', () => {
    expect(toSellerProfileErrorInfo(new Error('boom'))).toEqual({
      message: 'boom',
      code: 'UNKNOWN',
      retryable: true,
    });
    expect(toSellerProfileErrorInfo(new Error(''))).toEqual({
      message: 'Something went wrong while loading the seller profile.',
      code: 'UNKNOWN',
      retryable: true,
    });
    expect(toSellerProfileErrorInfo('nope')).toEqual({
      message: 'Something went wrong while loading the seller profile.',
      code: 'UNKNOWN',
      retryable: true,
    });
  });

  it('resets to wallet-disconnected when the address is cleared', () => {
    const ready = readyState('eligible');
    expect(sellerProfileReducer(ready, { type: 'WALLET_DISCONNECTED' })).toEqual({
      phase: 'wallet_disconnected',
    });
    const loading = initialSellerProfileState(FIXTURE_SELLER_ELIGIBLE);
    expect(sellerProfileReducer(loading, { type: 'LOAD_STARTED', address: '   ' })).toEqual({
      phase: 'wallet_disconnected',
    });
  });
});

describe('seller profile fixture transport', () => {
  async function loadWithTransport(
    transport: ReturnType<typeof createSellerProfileFixtureTransport>,
    address: string,
  ): Promise<SellerProfileViewState> {
    let state = initialSellerProfileState(address);
    state = sellerProfileReducer(state, { type: 'LOAD_STARTED', address });
    try {
      const data = await transport.fetchProfile(address);
      return sellerProfileReducer(state, { type: 'LOAD_SUCCEEDED', address, data });
    } catch (error) {
      return sellerProfileReducer(state, { type: 'LOAD_FAILED', address, error });
    }
  }

  it('loads deterministic eligible, repeated-cap and empty profiles by address', async () => {
    const transport = createSellerProfileFixtureTransport();
    const eligible = await loadWithTransport(transport, FIXTURE_SELLER_ELIGIBLE);
    expect(eligible.phase).toBe('ready');
    if (eligible.phase !== 'ready') throw new Error('Expected ready state');
    expect(eligible.data.profile.eligible).toBe(true);
    expect(eligible.data.profile.uncertainty.level).toBe('low');
    expect(eligible.data.legacy?.fulfilled).toBe(5);
    expect(eligible.data.legacyError).toBeNull();

    const emptyTransport = createSellerProfileFixtureTransport({
      summary: getSellerProfileFixtureSummary('empty'),
      legacy: null,
    });
    const empty = await loadWithTransport(emptyTransport, FIXTURE_SELLER_EMPTY);
    if (empty.phase !== 'ready') throw new Error('Expected ready state');
    expect(empty.data.profile.diagnostics.inputRecords).toBe(0);
    expect(empty.data.profile.uncertainty.level).toBe('high');
    expect(empty.data.legacy).toBeNull();
  });

  it('supports a one-shot network failure followed by a successful retry', async () => {
    const transport = createSellerProfileFixtureTransport({ failNextLoad: true });
    const failed = await loadWithTransport(transport, FIXTURE_SELLER_ELIGIBLE);
    expect(failed.phase).toBe('error');
    if (failed.phase !== 'error') throw new Error('Expected error state');
    expect(failed.error.code).toBe('NETWORK');
    expect(failed.error.retryable).toBe(true);

    const recovered = await loadWithTransport(transport, FIXTURE_SELLER_ELIGIBLE);
    expect(recovered.phase).toBe('ready');
    expect(transport.getCalls()).toHaveLength(2);
  });

  it('marks one load as server-stale and then returns a fresh projection', async () => {
    const transport = createSellerProfileFixtureTransport({ staleNextLoad: true });
    const first = await transport.fetchProfile(FIXTURE_SELLER_ELIGIBLE);
    expect(first.profile.freshness.serverMarkedStale).toBe(true);
    expect(first.profile.freshness.source).toBe('server_projection');
    expect(first.profile.uncertaintySource).toBe('server');

    const second = await transport.fetchProfile(FIXTURE_SELLER_ELIGIBLE);
    expect(second.profile.freshness.serverMarkedStale).toBe(false);
  });

  it('returns legacy failures without blocking the verified profile', async () => {
    const transport = createSellerProfileFixtureTransport({
      legacyError: 'Legacy attestation service is unreachable.',
    });
    const result = await transport.fetchProfile(FIXTURE_SELLER_ELIGIBLE);
    expect(result.profile.eligible).toBe(true);
    expect(result.legacy).toBeNull();
    expect(result.legacyError).toBe('Legacy attestation service is unreachable.');
  });

  it('returns typed errors for unknown, invalid and aborted requests', async () => {
    const transport = createSellerProfileFixtureTransport();
    await expect(transport.fetchProfile(FIXTURE_SELLER_EMPTY)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      retryable: false,
    });
    await expect(transport.fetchProfile('bad-address')).rejects.toMatchObject({
      code: 'INVALID_ADDRESS',
      retryable: false,
    });
    const controller = new AbortController();
    controller.abort();
    await expect(
      transport.fetchProfile(FIXTURE_SELLER_ELIGIBLE, controller.signal),
    ).rejects.toMatchObject({ code: 'ABORTED' });
  });
});
