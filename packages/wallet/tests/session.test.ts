import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PRIVATE_QUERY_PREFIXES,
  PUBLIC_NETWORK_PASSPHRASE,
  STANDALONE_NETWORK_PASSPHRASE,
  TESTNET_NETWORK_PASSPHRASE,
  WalletSessionCoordinator,
  WalletSessionError,
  invalidatePrivateQueries,
  isSupportedWalletNetwork,
  redactWalletAddress,
  type WalletSessionChangeEvent,
} from '../src/index';
import {
  SESSION_FIXTURE_ACCOUNTS,
  SESSION_FIXTURE_ASSETS,
  SESSION_FIXTURE_NETWORKS,
  createRecordingQueryCache,
} from './fixtures/session-fixtures';

const { alice, bob } = SESSION_FIXTURE_ACCOUNTS;

function createClock(start = 1_700_000_000_000) {
  let time = start;
  return {
    now: () => time,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe('PACT-064 wallet session synchronization', () => {
  it('supports connect, auth binding, and disconnect with strict query invalidation', () => {
    const clock = createClock();
    const invalidated: WalletSessionChangeEvent[] = [];
    const events: WalletSessionChangeEvent[] = [];
    const coordinator = new WalletSessionCoordinator({
      now: clock.now,
      onInvalidateQueries: (event) => invalidated.push(event),
    });
    coordinator.subscribe((event) => events.push(event));

    const connectEvent = coordinator.syncWallet({
      address: alice,
      provider: 'freighter',
      ...SESSION_FIXTURE_NETWORKS.testnet,
    });
    expect(connectEvent?.reason).toBe('connect');
    expect(connectEvent?.current.epoch).toBe(1);
    expect(connectEvent?.current.status).toBe('connected');
    expect(connectEvent?.invalidatedQueries).toBe(true);

    // Identical state sync is a no-op (no spurious epoch bump or cache wipe).
    const noop = coordinator.syncWallet({
      address: alice,
      provider: 'freighter',
      ...SESSION_FIXTURE_NETWORKS.testnet,
    });
    expect(noop).toBeNull();
    expect(coordinator.getSnapshot().epoch).toBe(1);

    const authEvent = coordinator.setAuthSession({
      token: 'secret-token-alice',
      address: alice,
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      expectedEpoch: 1,
      linkedAddresses: [alice],
      expiresAt: clock.now() + 60_000,
    });
    expect(authEvent.reason).toBe('auth_set');
    expect(authEvent.current.authBound).toBe(true);
    expect(coordinator.getAuthHeaders()).toEqual({ Authorization: 'Bearer secret-token-alice' });

    // Raw token must never appear in snapshots, events, or diagnostics.
    const serialized = JSON.stringify({
      snapshot: coordinator.getSnapshot(),
      events,
      diag: coordinator.toDiagnosticJSON(),
    });
    expect(serialized).not.toContain('secret-token-alice');

    const disconnectEvent = coordinator.disconnect();
    expect(disconnectEvent?.reason).toBe('disconnect');
    expect(disconnectEvent?.invalidatedAuth).toBe(true);
    expect(disconnectEvent?.invalidatedQueries).toBe(true);
    expect(coordinator.getAuthToken()).toBeNull();
    expect(coordinator.getAuthHeaders()).toEqual({});
    expect(coordinator.getSnapshot().status).toBe('disconnected');
    expect(invalidated.length).toBe(2);
  });

  it('invalidates auth and blocks cross-account leakage when switching Alice to Bob', () => {
    const coordinator = new WalletSessionCoordinator();
    const events: WalletSessionChangeEvent[] = [];
    coordinator.subscribe((event) => events.push(event));

    coordinator.syncWallet({
      address: alice,
      provider: 'freighter',
      ...SESSION_FIXTURE_NETWORKS.testnet,
    });
    const aliceEpoch = coordinator.getSnapshot().epoch;
    coordinator.setAuthSession({
      token: 'alice-private-jwt',
      address: alice,
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      expectedEpoch: aliceEpoch,
    });

    const switchEvent = coordinator.syncWallet({
      address: bob,
      provider: 'freighter',
      ...SESSION_FIXTURE_NETWORKS.testnet,
    });

    expect(switchEvent?.reason).toBe('account_changed');
    expect(switchEvent?.invalidatedAuth).toBe(true);
    expect(switchEvent?.invalidatedQueries).toBe(true);
    expect(switchEvent?.current.epoch).toBe(aliceEpoch + 1);
    expect(coordinator.getAuthToken()).toBeNull();
    expect(coordinator.getAuthHeaders()).toEqual({});
    expect(coordinator.getLinkedAddresses()).toEqual([]);

    // Alice's late sign-in completion must fail closed against Bob's session.
    expect(() =>
      coordinator.setAuthSession({
        token: 'late-alice-jwt',
        address: alice,
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
        expectedEpoch: aliceEpoch,
      }),
    ).toThrowError(WalletSessionError);

    try {
      coordinator.setAuthSession({
        token: 'late-alice-jwt',
        address: bob,
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
        expectedEpoch: aliceEpoch,
      });
      throw new Error('Expected STALE_SESSION');
    } catch (err) {
      expect(err).toBeInstanceOf(WalletSessionError);
      expect((err as WalletSessionError).code).toBe('STALE_SESSION');
      expect(JSON.stringify((err as WalletSessionError).toJSON())).not.toContain('late-alice-jwt');
    }

    // Mismatched address with current epoch also fails closed.
    try {
      coordinator.setAuthSession({
        token: 'wrong-addr-jwt',
        address: alice,
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
        expectedEpoch: coordinator.getSnapshot().epoch,
      });
      throw new Error('Expected AUTH_SESSION_MISMATCH');
    } catch (err) {
      expect(err).toBeInstanceOf(WalletSessionError);
      expect((err as WalletSessionError).code).toBe('AUTH_SESSION_MISMATCH');
      expect(JSON.stringify((err as WalletSessionError).toJSON())).not.toContain(alice);
    }

    expect(events.some((e) => e.reason === 'account_changed')).toBe(true);
  });

  it('fails closed on unsupported networks, spoofed names, and network switches', () => {
    expect(isSupportedWalletNetwork('TESTNET', TESTNET_NETWORK_PASSPHRASE)).toBe(true);
    expect(isSupportedWalletNetwork('STANDALONE', STANDALONE_NETWORK_PASSPHRASE)).toBe(true);
    expect(isSupportedWalletNetwork('PUBLIC', PUBLIC_NETWORK_PASSPHRASE)).toBe(false);
    expect(isSupportedWalletNetwork('FUTURENET', undefined)).toBe(false);
    expect(isSupportedWalletNetwork(undefined, PUBLIC_NETWORK_PASSPHRASE)).toBe(false);
    expect(
      isSupportedWalletNetwork(
        SESSION_FIXTURE_NETWORKS.spoofedTestnetWithMainnetPassphrase.network,
        SESSION_FIXTURE_NETWORKS.spoofedTestnetWithMainnetPassphrase.networkPassphrase,
      ),
    ).toBe(false);

    const coordinator = new WalletSessionCoordinator();
    coordinator.syncWallet({
      address: alice,
      provider: 'freighter',
      ...SESSION_FIXTURE_NETWORKS.testnet,
    });
    coordinator.setAuthSession({
      token: 'testnet-jwt',
      address: alice,
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    });

    // Switch to Standalone invalidates Testnet auth + queries.
    const standaloneSwitch = coordinator.syncWallet({
      address: alice,
      provider: 'freighter',
      ...SESSION_FIXTURE_NETWORKS.standalone,
    });
    expect(standaloneSwitch?.reason).toBe('network_changed');
    expect(standaloneSwitch?.invalidatedAuth).toBe(true);
    expect(coordinator.getAuthToken()).toBeNull();

    // Switch to Public/Mainnet fails closed.
    const mainnetSwitch = coordinator.syncWallet({
      address: alice,
      provider: 'freighter',
      ...SESSION_FIXTURE_NETWORKS.public,
    });
    expect(mainnetSwitch?.reason).toBe('network_unsupported');
    expect(mainnetSwitch?.current.status).toBe('network_mismatch');
    expect(mainnetSwitch?.current.supportedNetwork).toBe(false);

    expect(() =>
      coordinator.assertSessionMatches({ address: alice }),
    ).toThrowError(expect.objectContaining({ code: 'UNSUPPORTED_NETWORK' }));

    expect(() =>
      coordinator.setAuthSession({
        token: 'mainnet-jwt',
        address: alice,
        networkPassphrase: PUBLIC_NETWORK_PASSPHRASE,
      }),
    ).toThrowError(expect.objectContaining({ code: 'UNSUPPORTED_NETWORK' }));

    // Resume/recover cleanly when user switches back to Testnet.
    const recovery = coordinator.syncWallet({
      address: alice,
      provider: 'freighter',
      ...SESSION_FIXTURE_NETWORKS.testnet,
    });
    expect(recovery?.current.status).toBe('connected');
    expect(recovery?.current.supportedNetwork).toBe(true);
    expect(coordinator.setAuthSession({
      token: 'recovered-jwt',
      address: alice,
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    }).current.authBound).toBe(true);
  });

  it('invalidates auth when provider changes or auth expires', () => {
    const clock = createClock();
    const coordinator = new WalletSessionCoordinator({ now: clock.now });

    coordinator.syncWallet({
      address: alice,
      provider: 'freighter',
      ...SESSION_FIXTURE_NETWORKS.testnet,
    });
    coordinator.setAuthSession({
      token: 'short-lived',
      address: alice,
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      expiresAt: clock.now() + 1_000,
    });

    clock.advance(2_000);
    expect(coordinator.getAuthToken()).toBeNull();
    expect(coordinator.getSnapshot().authBound).toBe(false);

    coordinator.setAuthSession({
      token: 'renewed-token',
      address: alice,
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      expiresAt: clock.now() + 60_000,
    });

    const providerSwitch = coordinator.syncWallet({
      address: alice,
      provider: 'albedo',
      ...SESSION_FIXTURE_NETWORKS.testnet,
    });
    expect(providerSwitch?.reason).toBe('provider_changed');
    expect(providerSwitch?.invalidatedAuth).toBe(true);
    expect(coordinator.getAuthToken()).toBeNull();
  });

  it('rejects duplicate concurrent operations, unsupported assets, and allows retry after release', () => {
    const coordinator = new WalletSessionCoordinator();
    coordinator.syncWallet({
      address: alice,
      provider: 'freighter',
      ...SESSION_FIXTURE_NETWORKS.testnet,
    });

    const first = coordinator.beginProtectedOperation('create-pact-1', {
      address: alice,
      provider: 'freighter',
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      assetId: SESSION_FIXTURE_ASSETS.testnetUsdc,
      allowedAssets: SESSION_FIXTURE_ASSETS.allowed,
    });

    expect(() =>
      coordinator.beginProtectedOperation('create-pact-1', {
        address: alice,
        provider: 'freighter',
        networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      }),
    ).toThrowError(expect.objectContaining({ code: 'DUPLICATE_SUBMISSION' }));

    // Releasing allows retry/resume.
    first.release();
    first.release(); // idempotent
    const retry = coordinator.beginProtectedOperation('create-pact-1', {
      address: alice,
      provider: 'freighter',
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
      assetId: SESSION_FIXTURE_ASSETS.native,
      allowedAssets: SESSION_FIXTURE_ASSETS.allowed,
    });
    retry.release();

    // Unsupported asset fails closed.
    expect(() =>
      coordinator.assertSessionMatches({
        address: alice,
        assetId: SESSION_FIXTURE_ASSETS.unsupported,
        allowedAssets: SESSION_FIXTURE_ASSETS.allowed,
      }),
    ).toThrowError(expect.objectContaining({ code: 'UNSUPPORTED_ASSET' }));
  });

  it('isolates failing remote listeners so every consumer still receives updates', () => {
    const coordinator = new WalletSessionCoordinator();
    const healthy = vi.fn();
    const invalidate = vi.fn();
    const broken = vi.fn(() => {
      throw new Error('broken remote');
    });
    const coordinator2 = new WalletSessionCoordinator({ onInvalidateQueries: invalidate });
    coordinator2.subscribe(broken);
    coordinator2.subscribe(healthy);

    coordinator2.syncWallet({
      address: alice,
      provider: 'freighter',
      ...SESSION_FIXTURE_NETWORKS.testnet,
    });

    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(broken).toHaveBeenCalledTimes(1);
    expect(healthy).toHaveBeenCalledTimes(1);
    void coordinator;
  });

  it('cancels, removes, then invalidates private queries in strict order', async () => {
    const { cache, calls } = createRecordingQueryCache();
    await invalidatePrivateQueries(cache);

    const n = DEFAULT_PRIVATE_QUERY_PREFIXES.length;
    expect(calls.length).toBe(n * 3);
    expect(calls.slice(0, n).every((c) => c.op === 'cancel')).toBe(true);
    expect(calls.slice(n, n * 2).every((c) => c.op === 'remove')).toBe(true);
    expect(calls.slice(n * 2).every((c) => c.op === 'invalidate')).toBe(true);
  });

  it('redacts wallet addresses safely for diagnostics', () => {
    expect(redactWalletAddress(alice)).toBe(`${alice.slice(0, 4)}...${alice.slice(-4)}`);
    expect(redactWalletAddress(null)).toBeNull();
    expect(redactWalletAddress('GSHORT')).toBe('GS...');
  });
});
