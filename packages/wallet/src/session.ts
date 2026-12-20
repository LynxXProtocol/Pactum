/**
 * PACT-064 (#424) — Host-owned wallet session synchronization.
 *
 * Keeps wallet identity (address, provider, network, networkPassphrase) and
 * session authorization strictly bound together under a monotonic `epoch`.
 *
 * Guarantees:
 *   1. Any change to address, provider, or network bumps `epoch`, invalidates
 *      the previous authorization session, and flags private queries for
 *      cancellation + removal before notifying subscribers.
 *   2. Unsupported networks fail closed (`status: 'network_mismatch'`,
 *      `supportedNetwork: false`, auth cleared).
 *   3. Stale async completions (sign-in challenges, authority loads, tx
 *      simulations, or wallet prompts started under an earlier epoch) cannot
 *      attach auth tokens to or submit operations under a newer session.
 *   4. Diagnostics, snapshots, events, and errors never expose bearer tokens,
 *      private keys, seed phrases, or private agreement data.
 */

import type { WalletProviderId } from './capabilities';

export const TESTNET_NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
export const STANDALONE_NETWORK_PASSPHRASE = 'Standalone Network ; February 2017';
export const PUBLIC_NETWORK_PASSPHRASE = 'Public Global Stellar Network ; September 2015';

export const SUPPORTED_TESTNET_PASSPHRASES: readonly string[] = Object.freeze([
  TESTNET_NETWORK_PASSPHRASE,
  STANDALONE_NETWORK_PASSPHRASE,
]);

export const SUPPORTED_TESTNET_NETWORK_NAMES: readonly string[] = Object.freeze([
  'TESTNET',
  'TEST',
  'STANDALONE',
  'LOCAL',
]);

export type WalletSessionStatus =
  | 'disconnected'
  | 'connected'
  | 'network_mismatch'
  | 'locked'
  | 'invalidated';

export type WalletSessionChangeReason =
  | 'connect'
  | 'account_changed'
  | 'network_changed'
  | 'provider_changed'
  | 'disconnect'
  | 'auth_set'
  | 'auth_cleared'
  | 'network_unsupported'
  | 'session_expired'
  | 'invalidated'
  | 'external_sync';

export type WalletSessionErrorCode =
  | 'SESSION_DISCONNECTED'
  | 'ACCOUNT_CHANGED'
  | 'NETWORK_MISMATCH'
  | 'PROVIDER_CHANGED'
  | 'STALE_SESSION'
  | 'AUTH_SESSION_MISMATCH'
  | 'AUTH_EXPIRED'
  | 'UNSUPPORTED_NETWORK'
  | 'UNSUPPORTED_ASSET'
  | 'DUPLICATE_SUBMISSION';

/** Redacted, non-sensitive diagnostic snapshot of the current wallet session. */
export interface WalletSessionSnapshot {
  readonly epoch: number;
  readonly status: WalletSessionStatus;
  readonly address: string | null;
  readonly provider: WalletProviderId | null;
  readonly network: string | null;
  readonly networkPassphrase: string | null;
  readonly supportedNetwork: boolean;
  /** True only when a non-expired auth token is bound to the exact current address/network/epoch. */
  readonly authBound: boolean;
  readonly authEpoch: number | null;
  readonly authExpiresAt: number | null;
  readonly updatedAt: number;
}

/** Public transition event emitted whenever host-owned wallet/session state changes. */
export interface WalletSessionChangeEvent {
  readonly reason: WalletSessionChangeReason;
  readonly previous: WalletSessionSnapshot;
  readonly current: WalletSessionSnapshot;
  readonly invalidatedAuth: boolean;
  readonly invalidatedQueries: boolean;
  readonly timestamp: number;
}

/** Binding captured before starting an async flow (sign-in, simulate, approve, sign). */
export interface WalletSessionBinding {
  readonly epoch: number;
  readonly address: string | null;
  readonly provider: WalletProviderId | null;
  readonly networkPassphrase: string | null;
}

export interface WalletSyncInput {
  readonly address: string | null;
  readonly provider: WalletProviderId | null;
  readonly network?: string | null;
  readonly networkPassphrase?: string | null;
  /** Set true when the provider reports a locked wallet. */
  readonly locked?: boolean;
  readonly reason?: WalletSessionChangeReason;
}

export interface AuthSessionInput {
  readonly token: string;
  readonly address: string;
  readonly networkPassphrase?: string | null;
  readonly expectedEpoch?: number;
  readonly linkedAddresses?: readonly string[];
  readonly expiresAt?: number | null;
}

export interface SessionAssertionOptions {
  readonly epoch?: number;
  readonly address?: string | null;
  readonly provider?: WalletProviderId | null;
  readonly networkPassphrase?: string | null;
  readonly requireAuth?: boolean;
  readonly assetId?: string;
  readonly allowedAssets?: readonly string[];
}

export interface WalletSessionErrorOptions {
  readonly details?: Readonly<Record<string, unknown>>;
}

export class WalletSessionError extends Error {
  readonly code: WalletSessionErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: WalletSessionErrorCode,
    message: string,
    options: WalletSessionErrorOptions = {},
  ) {
    super(message);
    this.name = 'WalletSessionError';
    this.code = code;
    this.details = Object.freeze({ ...options.details });
  }

  /** Safe, redacted representation suitable for logs and telemetry. */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      details: this.details,
    };
  }
}

export function isWalletSessionError(value: unknown): value is WalletSessionError {
  return value instanceof WalletSessionError;
}

/** Redacts a Stellar public key for safe logs/errors (never leaks full identity unnecessarily). */
export function redactWalletAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const trimmed = address.trim();
  if (trimmed.length <= 10) return `${trimmed.slice(0, 2)}...`;
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

function normalizeAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const trimmed = address.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function addressesEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.trim().toUpperCase() === b.trim().toUpperCase();
}

export function normalizeWalletNetwork(
  network?: string | null,
  networkPassphrase?: string | null,
): { network: string | null; networkPassphrase: string | null } {
  const cleanNetwork = network?.trim() ? network.trim().toUpperCase() : null;
  const cleanPassphrase = networkPassphrase?.trim() ? networkPassphrase.trim() : null;

  if (cleanPassphrase && !cleanNetwork) {
    if (cleanPassphrase === TESTNET_NETWORK_PASSPHRASE) {
      return { network: 'TESTNET', networkPassphrase: cleanPassphrase };
    }
    if (cleanPassphrase === STANDALONE_NETWORK_PASSPHRASE) {
      return { network: 'STANDALONE', networkPassphrase: cleanPassphrase };
    }
    if (cleanPassphrase === PUBLIC_NETWORK_PASSPHRASE) {
      return { network: 'PUBLIC', networkPassphrase: cleanPassphrase };
    }
  }

  if (cleanNetwork && !cleanPassphrase) {
    if (cleanNetwork === 'TESTNET' || cleanNetwork === 'TEST') {
      return { network: 'TESTNET', networkPassphrase: TESTNET_NETWORK_PASSPHRASE };
    }
    if (cleanNetwork === 'STANDALONE' || cleanNetwork === 'LOCAL') {
      return { network: 'STANDALONE', networkPassphrase: STANDALONE_NETWORK_PASSPHRASE };
    }
    if (cleanNetwork === 'PUBLIC' || cleanNetwork === 'MAINNET') {
      return { network: 'PUBLIC', networkPassphrase: PUBLIC_NETWORK_PASSPHRASE };
    }
  }

  return { network: cleanNetwork, networkPassphrase: cleanPassphrase };
}

/**
 * Returns true only when the supplied network name and/or passphrase match
 * Pactum's allowed networks. Fails closed when an explicit network or
 * passphrase does not match — never treats missing passphrase as allowing an
 * unsupported network name, or missing network name as allowing mainnet.
 */
export function isSupportedWalletNetwork(
  network?: string | null,
  networkPassphrase?: string | null,
  allowedPassphrases: readonly string[] = SUPPORTED_TESTNET_PASSPHRASES,
): boolean {
  const normalized = normalizeWalletNetwork(network, networkPassphrase);
  const { network: netName, networkPassphrase: passphrase } = normalized;

  if (!netName && !passphrase) {
    return true;
  }

  if (passphrase) {
    if (!allowedPassphrases.includes(passphrase)) {
      return false;
    }
  }

  if (netName) {
    const allowedNames = new Set<string>();
    for (const p of allowedPassphrases) {
      if (p === TESTNET_NETWORK_PASSPHRASE) {
        allowedNames.add('TESTNET');
        allowedNames.add('TEST');
      } else if (p === STANDALONE_NETWORK_PASSPHRASE) {
        allowedNames.add('STANDALONE');
        allowedNames.add('LOCAL');
      } else if (p === PUBLIC_NETWORK_PASSPHRASE) {
        allowedNames.add('PUBLIC');
        allowedNames.add('MAINNET');
      }
    }
    if (allowedNames.size > 0 && !allowedNames.has(netName)) {
      return false;
    }
  }

  return true;
}

interface BoundAuthRecord {
  readonly token: string;
  readonly linkedAddresses: readonly string[];
  readonly address: string;
  readonly networkPassphrase: string | null;
  readonly epoch: number;
  readonly expiresAt: number | null;
}

export type WalletSessionListener = (event: WalletSessionChangeEvent) => void;

export interface WalletSessionCoordinatorOptions {
  readonly allowedPassphrases?: readonly string[];
  readonly defaultNetworkPassphrase?: string;
  readonly now?: () => number;
  /** Optional listener invoked whenever private queries must be cancelled/removed. */
  readonly onInvalidateQueries?: (event: WalletSessionChangeEvent) => void;
}

export class WalletSessionCoordinator {
  private readonly allowedPassphrases: readonly string[];
  private readonly defaultNetworkPassphrase: string;
  private readonly now: () => number;
  private readonly onInvalidateQueries?: (event: WalletSessionChangeEvent) => void;

  private epoch = 0;
  private status: WalletSessionStatus = 'disconnected';
  private address: string | null = null;
  private provider: WalletProviderId | null = null;
  private network: string | null = null;
  private networkPassphrase: string | null = null;
  private supportedNetwork = true;
  private updatedAt: number;
  private auth: BoundAuthRecord | null = null;

  private readonly listeners = new Set<WalletSessionListener>();
  private readonly activeOperations = new Map<string, number>();

  constructor(options: WalletSessionCoordinatorOptions = {}) {
    this.allowedPassphrases = options.allowedPassphrases ?? SUPPORTED_TESTNET_PASSPHRASES;
    this.defaultNetworkPassphrase = options.defaultNetworkPassphrase ?? TESTNET_NETWORK_PASSPHRASE;
    this.now = options.now ?? (() => Date.now());
    this.onInvalidateQueries = options.onInvalidateQueries;
    this.updatedAt = this.now();
  }

  private isAuthCurrentlyValid(): boolean {
    if (!this.auth) return false;
    if (this.status !== 'connected' || !this.supportedNetwork) return false;
    if (!addressesEqual(this.auth.address, this.address)) return false;
    if (this.auth.epoch !== this.epoch) return false;
    if (this.auth.networkPassphrase !== this.networkPassphrase) return false;
    if (this.auth.expiresAt !== null && this.now() >= this.auth.expiresAt) return false;
    return true;
  }

  getSnapshot(): WalletSessionSnapshot {
    const authValid = this.isAuthCurrentlyValid();
    return Object.freeze({
      epoch: this.epoch,
      status: this.status,
      address: this.address,
      provider: this.provider,
      network: this.network,
      networkPassphrase: this.networkPassphrase,
      supportedNetwork: this.supportedNetwork,
      authBound: authValid,
      authEpoch: authValid && this.auth ? this.auth.epoch : null,
      authExpiresAt: authValid && this.auth ? this.auth.expiresAt : null,
      updatedAt: this.updatedAt,
    });
  }

  /**
   * Returns the raw bearer token only when strictly bound to the active,
   * supported, non-expired session. Returns `null` otherwise.
   */
  getAuthToken(): string | null {
    if (!this.auth) return null;
    if (!this.isAuthCurrentlyValid()) {
      if (this.auth.expiresAt !== null && this.now() >= this.auth.expiresAt) {
        this.clearAuthSession('session_expired');
      }
      return null;
    }
    return this.auth.token;
  }

  getLinkedAddresses(): readonly string[] {
    if (!this.isAuthCurrentlyValid() || !this.auth) return Object.freeze([]);
    return this.auth.linkedAddresses;
  }

  getAuthHeaders(): Record<string, string> {
    const token = this.getAuthToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  captureBinding(): WalletSessionBinding {
    return Object.freeze({
      epoch: this.epoch,
      address: this.address,
      provider: this.provider,
      networkPassphrase: this.networkPassphrase,
    });
  }

  subscribe(listener: WalletSessionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: WalletSessionChangeEvent): void {
    if (event.invalidatedQueries && this.onInvalidateQueries) {
      try {
        this.onInvalidateQueries(event);
      } catch {
        // Never allow cache-invalidation hook failure to prevent notifying listeners.
      }
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber failures so every remote/consumer stays synchronized.
      }
    }
  }

  /**
   * Synchronizes host-owned session state with an observed wallet state.
   * Returns `null` when nothing meaningful changed (no spurious epoch bumps).
   */
  syncWallet(input: WalletSyncInput): WalletSessionChangeEvent | null {
    const previous = this.getSnapshot();
    const nextAddress = normalizeAddress(input.address);
    const nextProvider = nextAddress ? input.provider : null;
    const locked = input.locked === true;

    const normalizedNet = normalizeWalletNetwork(
      input.network,
      input.networkPassphrase ?? (nextAddress ? this.defaultNetworkPassphrase : null),
    );
    const nextNetwork = nextAddress ? normalizedNet.network : null;
    const nextPassphrase = nextAddress ? normalizedNet.networkPassphrase : null;
    const nextSupported = nextAddress
      ? isSupportedWalletNetwork(nextNetwork, nextPassphrase, this.allowedPassphrases)
      : true;

    let nextStatus: WalletSessionStatus;
    if (!nextAddress) {
      nextStatus = locked ? 'locked' : 'disconnected';
    } else if (!nextSupported) {
      nextStatus = 'network_mismatch';
    } else if (locked) {
      nextStatus = 'locked';
    } else {
      nextStatus = 'connected';
    }

    const addressChanged = !addressesEqual(previous.address, nextAddress);
    const providerChanged = previous.provider !== nextProvider;
    const networkChanged =
      previous.networkPassphrase !== nextPassphrase || previous.network !== nextNetwork;
    const statusChanged = previous.status !== nextStatus;
    const supportChanged = previous.supportedNetwork !== nextSupported;

    if (!addressChanged && !providerChanged && !networkChanged && !statusChanged && !supportChanged) {
      return null;
    }

    let reason: WalletSessionChangeReason = input.reason ?? 'external_sync';
    if (!input.reason) {
      if (!nextAddress) {
        reason = 'disconnect';
      } else if (!nextSupported) {
        reason = 'network_unsupported';
      } else if (!previous.address) {
        reason = 'connect';
      } else if (addressChanged) {
        reason = 'account_changed';
      } else if (networkChanged) {
        reason = 'network_changed';
      } else if (providerChanged) {
        reason = 'provider_changed';
      }
    }

    const mustInvalidate =
      addressChanged || providerChanged || networkChanged || !nextSupported || nextStatus !== 'connected';

    const hadAuth = this.auth !== null;
    if (mustInvalidate) {
      this.epoch += 1;
      this.auth = null;
      this.activeOperations.clear();
    }

    this.address = nextAddress;
    this.provider = nextProvider;
    this.network = nextNetwork;
    this.networkPassphrase = nextPassphrase;
    this.supportedNetwork = nextSupported;
    this.status = nextStatus;
    this.updatedAt = this.now();

    const event: WalletSessionChangeEvent = Object.freeze({
      reason,
      previous,
      current: this.getSnapshot(),
      invalidatedAuth: hadAuth && mustInvalidate,
      invalidatedQueries: mustInvalidate,
      timestamp: this.updatedAt,
    });

    this.emit(event);
    return event;
  }

  disconnect(reason: 'disconnect' | 'invalidated' = 'disconnect'): WalletSessionChangeEvent | null {
    return this.syncWallet({
      address: null,
      provider: null,
      network: null,
      networkPassphrase: null,
      reason,
    });
  }

  /**
   * Binds an authentication session strictly to the active wallet address,
   * network passphrase, and epoch. Fails closed if any mismatch or stale epoch
   * is detected (e.g. account switched while sign-in request was in flight).
   */
  setAuthSession(input: AuthSessionInput): WalletSessionChangeEvent {
    const token = typeof input.token === 'string' ? input.token.trim() : '';
    const targetAddress = normalizeAddress(input.address);
    const expiresAt =
      input.expiresAt !== undefined && input.expiresAt !== null ? input.expiresAt : null;

    if (!token) {
      throw new WalletSessionError(
        'AUTH_SESSION_MISMATCH',
        'Cannot bind an empty authentication session token.',
      );
    }

    if (this.status === 'disconnected' || !this.address) {
      throw new WalletSessionError(
        'SESSION_DISCONNECTED',
        'Cannot bind an authentication session while the wallet is disconnected.',
      );
    }

    if (!this.supportedNetwork || this.status === 'network_mismatch') {
      throw new WalletSessionError(
        'UNSUPPORTED_NETWORK',
        'Cannot bind an authentication session on an unsupported Stellar network.',
        { details: { network: this.network, expectedPassphrase: this.defaultNetworkPassphrase } },
      );
    }

    if (this.status === 'locked') {
      throw new WalletSessionError(
        'STALE_SESSION',
        'Cannot bind an authentication session while the wallet is locked.',
      );
    }

    if (input.expectedEpoch !== undefined && input.expectedEpoch !== this.epoch) {
      throw new WalletSessionError(
        'STALE_SESSION',
        'Wallet state changed while signing in. Please sign in again with the active account.',
        { details: { expectedEpoch: input.expectedEpoch, currentEpoch: this.epoch } },
      );
    }

    if (!targetAddress || !addressesEqual(targetAddress, this.address)) {
      throw new WalletSessionError(
        'AUTH_SESSION_MISMATCH',
        'Authentication session does not match the currently connected wallet account.',
        {
          details: {
            expectedAddress: redactWalletAddress(this.address),
            receivedAddress: redactWalletAddress(targetAddress),
          },
        },
      );
    }

    if (
      input.networkPassphrase !== undefined &&
      input.networkPassphrase !== null &&
      input.networkPassphrase !== this.networkPassphrase
    ) {
      throw new WalletSessionError(
        'NETWORK_MISMATCH',
        'Authentication session was issued for a different Stellar network.',
        { details: { activeNetwork: this.network } },
      );
    }

    if (expiresAt !== null && this.now() >= expiresAt) {
      throw new WalletSessionError(
        'AUTH_EXPIRED',
        'The authentication session has already expired. Please sign in again.',
      );
    }

    const previous = this.getSnapshot();
    this.auth = {
      token,
      linkedAddresses: Object.freeze([...(input.linkedAddresses ?? [])]),
      address: this.address,
      networkPassphrase: this.networkPassphrase,
      epoch: this.epoch,
      expiresAt,
    };
    this.updatedAt = this.now();

    const event: WalletSessionChangeEvent = Object.freeze({
      reason: 'auth_set',
      previous,
      current: this.getSnapshot(),
      invalidatedAuth: false,
      invalidatedQueries: false,
      timestamp: this.updatedAt,
    });
    this.emit(event);
    return event;
  }

  clearAuthSession(
    reason: WalletSessionChangeReason = 'auth_cleared',
  ): WalletSessionChangeEvent | null {
    if (!this.auth) return null;
    const previous = this.getSnapshot();
    this.auth = null;
    this.updatedAt = this.now();

    const event: WalletSessionChangeEvent = Object.freeze({
      reason,
      previous,
      current: this.getSnapshot(),
      invalidatedAuth: true,
      invalidatedQueries: true,
      timestamp: this.updatedAt,
    });
    this.emit(event);
    return event;
  }

  /**
   * Fails closed if the active session no longer matches the expected binding,
   * network policy, auth requirement, or asset allowlist.
   */
  assertSessionMatches(expected: SessionAssertionOptions = {}): void {
    if (!this.address || this.status === 'disconnected' || this.status === 'invalidated') {
      throw new WalletSessionError(
        'SESSION_DISCONNECTED',
        'Wallet is disconnected. Reconnect your account before continuing.',
        { details: { status: this.status, epoch: this.epoch } },
      );
    }

    if (this.status === 'locked') {
      throw new WalletSessionError(
        'STALE_SESSION',
        'Wallet is locked. Unlock your wallet before continuing.',
        { details: { status: this.status, epoch: this.epoch } },
      );
    }

    if (!this.supportedNetwork || this.status === 'network_mismatch') {
      throw new WalletSessionError(
        'UNSUPPORTED_NETWORK',
        `Unsupported wallet network${this.network ? ` (${this.network})` : ''}. Switch to Stellar Testnet or Standalone sandbox.`,
        { details: { network: this.network, epoch: this.epoch } },
      );
    }

    if (expected.epoch !== undefined && expected.epoch !== this.epoch) {
      throw new WalletSessionError(
        'STALE_SESSION',
        'Wallet session changed while this action was in progress. Review and retry with the current account.',
        { details: { expectedEpoch: expected.epoch, currentEpoch: this.epoch } },
      );
    }

    if (expected.address !== undefined && expected.address !== null) {
      if (!addressesEqual(expected.address, this.address)) {
        throw new WalletSessionError(
          'ACCOUNT_CHANGED',
          'Connected wallet account changed. Operation aborted to prevent acting under the wrong account.',
          {
            details: {
              expectedAddress: redactWalletAddress(expected.address),
              activeAddress: redactWalletAddress(this.address),
              epoch: this.epoch,
            },
          },
        );
      }
    }

    if (expected.provider !== undefined && expected.provider !== null) {
      if (expected.provider !== this.provider) {
        throw new WalletSessionError(
          'PROVIDER_CHANGED',
          'Connected wallet provider changed. Please retry with the active wallet provider.',
          {
            details: {
              expectedProvider: expected.provider,
              activeProvider: this.provider,
              epoch: this.epoch,
            },
          },
        );
      }
    }

    if (expected.networkPassphrase !== undefined && expected.networkPassphrase !== null) {
      if (!isSupportedWalletNetwork(null, expected.networkPassphrase, this.allowedPassphrases)) {
        throw new WalletSessionError(
          'UNSUPPORTED_NETWORK',
          'Requested Stellar network passphrase is not supported.',
          { details: { activeNetwork: this.network, epoch: this.epoch } },
        );
      }
      if (this.networkPassphrase && expected.networkPassphrase !== this.networkPassphrase) {
        throw new WalletSessionError(
          'NETWORK_MISMATCH',
          'Connected wallet network does not match the transaction network.',
          { details: { activeNetwork: this.network, epoch: this.epoch } },
        );
      }
    }

    if (expected.assetId && expected.allowedAssets) {
      if (!expected.allowedAssets.includes(expected.assetId)) {
        throw new WalletSessionError(
          'UNSUPPORTED_ASSET',
          `Asset "${expected.assetId}" is not supported for this operation on the active network.`,
          { details: { assetId: expected.assetId, activeNetwork: this.network } },
        );
      }
    }

    if (expected.requireAuth) {
      if (!this.auth) {
        throw new WalletSessionError(
          'AUTH_SESSION_MISMATCH',
          'An authenticated session is required for the active wallet account.',
          { details: { address: redactWalletAddress(this.address), epoch: this.epoch } },
        );
      }
      if (this.auth.expiresAt !== null && this.now() >= this.auth.expiresAt) {
        this.clearAuthSession('session_expired');
        throw new WalletSessionError(
          'AUTH_EXPIRED',
          'Your wallet session has expired. Please sign in again.',
          { details: { address: redactWalletAddress(this.address), epoch: this.epoch } },
        );
      }
      if (!this.isAuthCurrentlyValid()) {
        throw new WalletSessionError(
          'AUTH_SESSION_MISMATCH',
          'Your session authorization does not match the active account or network.',
          { details: { address: redactWalletAddress(this.address), epoch: this.epoch } },
        );
      }
    }
  }

  /**
   * Reserves an in-flight protected operation key scoped to the active epoch.
   * Rejects concurrent duplicate submissions for the same key/epoch.
   */
  beginProtectedOperation(
    operationKey: string,
    expected: SessionAssertionOptions = {},
  ): { binding: WalletSessionBinding; release: () => void } {
    this.assertSessionMatches(expected);
    const scopedKey = `${this.epoch}:${operationKey}`;
    if (this.activeOperations.has(scopedKey)) {
      throw new WalletSessionError(
        'DUPLICATE_SUBMISSION',
        'This operation is already in progress for the current wallet session.',
        { details: { epoch: this.epoch } },
      );
    }
    this.activeOperations.set(scopedKey, this.now());
    const binding = this.captureBinding();
    let released = false;
    return {
      binding,
      release: () => {
        if (released) return;
        released = true;
        this.activeOperations.delete(scopedKey);
      },
    };
  }

  /** Redacted diagnostic payload safe for support bundles or UI error drawers. */
  toDiagnosticJSON(): Record<string, unknown> {
    const snap = this.getSnapshot();
    return {
      epoch: snap.epoch,
      status: snap.status,
      address: redactWalletAddress(snap.address),
      provider: snap.provider,
      network: snap.network,
      supportedNetwork: snap.supportedNetwork,
      authBound: snap.authBound,
      authEpoch: snap.authEpoch,
      activeOperationCount: this.activeOperations.size,
      updatedAt: snap.updatedAt,
    };
  }
}

/** Minimal TanStack Query-compatible interface so this package stays React-free. */
export interface PrivateQueryCacheAdapter {
  cancelQueries(filters: { queryKey: readonly unknown[] }): Promise<unknown>;
  removeQueries(filters: { queryKey: readonly unknown[] }): void;
  invalidateQueries(filters: { queryKey: readonly unknown[] }): Promise<unknown>;
}

/** Default top-level query prefixes considered account- or network-scoped. */
export const DEFAULT_PRIVATE_QUERY_PREFIXES: readonly (readonly unknown[])[] = Object.freeze([
  Object.freeze(['commitments']),
  Object.freeze(['commitments-local']),
  Object.freeze(['reputation']),
  Object.freeze(['authority']),
  Object.freeze(['wallet-readiness']),
  Object.freeze(['pacts']),
]);

/**
 * Cancels in-flight private queries and removes their cached data so one
 * account can never observe another account's cached state (even transiently),
 * then triggers invalidation for active observers.
 */
export async function invalidatePrivateQueries(
  queryClient: PrivateQueryCacheAdapter,
  prefixes: readonly (readonly unknown[])[] = DEFAULT_PRIVATE_QUERY_PREFIXES,
): Promise<void> {
  await Promise.all(
    prefixes.map((queryKey) => queryClient.cancelQueries({ queryKey })),
  );
  for (const queryKey of prefixes) {
    queryClient.removeQueries({ queryKey });
  }
  await Promise.all(
    prefixes.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
  );
}
