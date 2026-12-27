import { publicEnv } from '../lib/publicEnv';
import { clearPrivateDataOnLogout } from '../features/pacts/sessionRecovery';
import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  type ReactNode,
} from 'react';
import {
  PACTUM_NETWORK_PASSPHRASE,
  WalletConnectionError,
  connectWallet as connectWithProvider,
  isFreighterInstalled,
  readFreighterWalletState,
  walletSession,
  watchWalletChanges,
  type ObservedWalletState,
  type SessionAssertionOptions,
  type WalletErrorCode,
  type WalletProvider as WalletProviderName,
  type WalletSessionChangeEvent,
  type WalletSessionListener,
  type WalletSessionStatus,
} from '../lib/wallet';
import { invalidatePrivateQueries } from '../lib/queryClient';
import {
  authorityErrorInfo,
  enrollPrimaryDevice as enrollPrimaryDeviceService,
  enrollSecondDevice as enrollSecondDeviceService,
  loadAuthoritySnapshot,
  recoverAccount as recoverAccountService,
  revokeDevice as revokeDeviceService,
  subscribeAuthorityChanges,
} from '../lib/walletAuthority';
import {
  WalletReadinessError,
  preflightPaymentReadiness,
  type PaymentReadinessParams,
} from '../lib/walletReadiness';
import type {
  AccountAuthority,
  AuthorityChangeEvent,
  ReadinessIssue,
  ReadinessResult,
  RecoveryReadiness,
} from '@pactum/wallet';
import {
  getWalletCapabilities,
  type WalletCapabilities,
} from '../lib/wallet-adapters/capability-adapter';

export interface SetAuthSessionOptions {
  /** Address the auth session was issued for (defaults to active address). */
  address?: string;
  /** Network passphrase the auth session was issued for (defaults to active network). */
  networkPassphrase?: string | null;
  /** Epoch captured before starting the async sign-in challenge. */
  expectedEpoch?: number;
  /** Optional expiry timestamp in ms since epoch. */
  expiresAt?: number | null;
}

export interface WalletContextType {
  address: string | null;
  provider: WalletProviderName | null;
  /** Active Stellar network name (e.g. `TESTNET`, `STANDALONE`, `PUBLIC`). */
  network: string | null;
  /** Active Stellar network passphrase. */
  networkPassphrase: string | null;
  /** True when the active wallet network is supported by Pactum (Testnet/Standalone). */
  supportedNetwork: boolean;
  /** Monotonic host-owned session epoch; increments on every address/network/provider change. */
  sessionEpoch: number;
  /** Canonical session lifecycle status (PACT-064). */
  sessionStatus: WalletSessionStatus;
  /** Most recent host-owned session transition event (redacted; never contains secrets). */
  lastSessionChange: WalletSessionChangeEvent | null;
  /** Fail-closed assertion that the active session matches an expected binding. */
  assertActiveSession: (expected?: SessionAssertionOptions) => void;
  /** Actively re-reads wallet state (address/network) and synchronizes session + remotes. */
  syncWalletState: () => Promise<void>;
  /** Subscribe to host-owned session transition events; returns an unsubscribe function. */
  subscribeSessionChanges: (listener: WalletSessionListener) => () => void;
  isConnected: boolean;
  isInstalled: boolean;
  isConnecting: boolean;
  error: string | null;
  errorCode: WalletErrorCode | null;
  checkReadiness: (input: Omit<PaymentReadinessParams, 'sourceAddress'>) => Promise<ReadinessResult>;
  authToken: string | null;
  linkedAddresses: string[];
  isAuthenticated: boolean;
  setAuthSession: (
    token: string,
    linkedAddresses?: string[],
    options?: SetAuthSessionOptions,
  ) => void;
  clearAuthSession: () => void;
  getAuthHeaders: () => Record<string, string>;
  /** True when the session came from Web2 social login (Web3Auth). */
  isSocialLogin: boolean;
  /** True when the connected address is a Soroban contract account (C...). */
  isContractAccount: boolean;
  /** Authentication standard used for session verification (#491). */
  authStandard: 'ed25519' | 'soroban_check_auth' | null;
  /**
   * Signing capabilities of the connected provider (PACT-053): whether it can sign a
   * `transaction`, an `authEntry`, and an arbitrary `message`. All-false when disconnected or
   * for an unrecognised provider, so UI can render a fail-closed disabled state without a crash.
   */
  capabilities: WalletCapabilities;
  connectWallet: (provider?: WalletProviderName) => Promise<void>;
  disconnectWallet: () => void;
  clearError: () => void;
  /** PACT-057 device authority for the connected account (null when disconnected). */
  authority: AccountAuthority | null;
  /** Whether losing one device would strand the account. */
  recoveryReadiness: RecoveryReadiness | null;
  /** Most recent applied authority changes, newest first — the visible audit trail. */
  authorityChanges: AuthorityChangeEvent[];
  /** Human-readable authority failure, safe to surface (never contains key material). */
  authorityError: string | null;
  refreshAuthority: () => Promise<void>;
  /** Enrolls a device: bootstraps the first credential, or adds a second/backup. */
  enrollDevice: (label: string) => Promise<void>;
  revokeDevice: (credentialId: string) => Promise<void>;
  recoverAccount: (lostCredentialIds: string[], label: string) => Promise<void>;
  /**
   * Identity marker for this WalletContext *module instance*, not just its data. This module is
   * exposed to the dashboard/wizard remotes over Module Federation (see
   * frontend/vite.config.ts `exposes`) so every remote imports the same evaluated module instead
   * of bundling its own copy — if one did, `useContext()` there would silently read that copy's
   * default value (`undefined`, throwing in `useWallet`) rather than this Provider's. Every
   * consumer reading the same `contextModuleId` is a direct, referential proof that they share
   * this one module instance, not just similarly-behaving independent copies. See
   * docs/module-federation.md.
   */
  contextModuleId: string;
}

const WalletContext = createContext<WalletContextType | undefined>(undefined);

const WALLET_CONTEXT_MODULE_ID =
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `wallet-${Date.now()}-${Math.random()}`;

const LOCAL_STORAGE_KEY = 'pactum_wallet_state';
const SESSION_AUTH_KEY = 'pactum_auth_session';

interface PersistedAuthSession {
  address: string;
  networkPassphrase: string;
  token: string;
  linkedAddresses: string[];
  expiresAt?: number | null;
}

interface PersistedWalletState {
  provider: WalletProviderName | null;
  address: string;
  networkPassphrase?: string;
}

function isKnownProvider(value: unknown): value is WalletProviderName {
  return value === 'freighter' || value === 'albedo' || value === 'ledger' || value === 'web3auth';
}

function loadPersistedState(): PersistedWalletState | null {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedWalletState;
    if (!parsed || !isKnownProvider(parsed.provider) || !parsed.address) {
      return null;
    }
    return parsed;
  } catch (err) {
    console.warn('[WalletContext] Failed to parse persisted state:', err);
    return null;
  }
}

function persistState(
  provider: WalletProviderName,
  address: string,
  networkPassphrase?: string | null,
): void {
  try {
    localStorage.setItem(
      LOCAL_STORAGE_KEY,
      JSON.stringify({
        provider,
        address,
        ...(networkPassphrase ? { networkPassphrase } : {}),
      }),
    );
  } catch (err) {
    console.warn('[WalletContext] Failed to persist wallet state:', err);
  }
}

function clearPersistedState(): void {
  try {
    localStorage.removeItem(LOCAL_STORAGE_KEY);
  } catch (err) {
    console.warn('[WalletContext] Failed to clear persisted state:', err);
  }
}

function loadAuthSession(
  expectedAddress: string | null,
  expectedNetworkPassphrase: string | null,
): PersistedAuthSession | null {
  if (!expectedAddress || !expectedNetworkPassphrase) return null;
  try {
    const raw = sessionStorage.getItem(SESSION_AUTH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedAuthSession>;
    // Fail closed: require matching address, network passphrase, and non-expired token.
    if (
      !parsed ||
      typeof parsed.token !== 'string' ||
      !parsed.token.trim() ||
      parsed.address?.toUpperCase() !== expectedAddress.toUpperCase() ||
      typeof parsed.networkPassphrase !== 'string' ||
      parsed.networkPassphrase !== expectedNetworkPassphrase
    ) {
      return null;
    }
    if (typeof parsed.expiresAt === 'number' && Date.now() >= parsed.expiresAt) {
      return null;
    }
    return {
      address: parsed.address,
      networkPassphrase: parsed.networkPassphrase,
      token: parsed.token,
      linkedAddresses: Array.isArray(parsed.linkedAddresses) ? parsed.linkedAddresses : [],
      expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : null,
    };
  } catch {
    return null;
  }
}

function persistAuthSession(session: PersistedAuthSession): void {
  try {
    sessionStorage.setItem(SESSION_AUTH_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function clearPersistedAuthSession(): void {
  try {
    sessionStorage.removeItem(SESSION_AUTH_KEY);
  } catch {
    // Ignore
  }
}

export const WalletProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const initialSnapshot = walletSession.getSnapshot();
  const [address, setAddress] = useState<string | null>(initialSnapshot.address);
  const [provider, setProvider] = useState<WalletProviderName | null>(initialSnapshot.provider);
  const [network, setNetwork] = useState<string | null>(initialSnapshot.network);
  const [networkPassphrase, setNetworkPassphrase] = useState<string | null>(
    initialSnapshot.networkPassphrase,
  );
  const [supportedNetwork, setSupportedNetwork] = useState<boolean>(
    initialSnapshot.supportedNetwork,
  );
  const [sessionEpoch, setSessionEpoch] = useState<number>(initialSnapshot.epoch);
  const [sessionStatus, setSessionStatus] = useState<WalletSessionStatus>(initialSnapshot.status);
  const [lastSessionChange, setLastSessionChange] = useState<WalletSessionChangeEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(true);
  const [isConnecting, setIsConnecting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<WalletErrorCode | null>(null);
  const [authority, setAuthority] = useState<AccountAuthority | null>(null);
  const [recoveryReadiness, setRecoveryReadiness] = useState<RecoveryReadiness | null>(null);
  const [authorityChanges, setAuthorityChanges] = useState<AuthorityChangeEvent[]>([]);
  const [authorityError, setAuthorityError] = useState<string | null>(null);

  const [authToken, setAuthToken] = useState<string | null>(walletSession.getAuthToken());
  const [linkedAddresses, setLinkedAddresses] = useState<string[]>([
    ...walletSession.getLinkedAddresses(),
  ]);
  const [watchingFreighter, setWatchingFreighter] = useState<boolean>(false);

  // Track active provider in a ref for async callbacks & cleanup.
  const providerRef = useRef<WalletProviderName | null>(provider);
  useEffect(() => {
    providerRef.current = provider;
  }, [provider]);

  const syncFromSnapshot = useCallback((event: WalletSessionChangeEvent) => {
    const snap = event.current;
    setAddress(snap.address);
    setProvider(snap.provider);
    setNetwork(snap.network);
    setNetworkPassphrase(snap.networkPassphrase);
    setSupportedNetwork(snap.supportedNetwork);
    setSessionEpoch(snap.epoch);
    setSessionStatus(snap.status);
    setLastSessionChange(event);
    setAuthToken(walletSession.getAuthToken());
    setLinkedAddresses([...walletSession.getLinkedAddresses()]);

    if (event.invalidatedAuth || event.invalidatedQueries) {
      // The initial connection must leave the persisted session available for
      // the address and network validation effect below.
      if (event.previous.address || event.reason !== 'connect') {
        clearPersistedAuthSession();
      }
      void invalidatePrivateQueries();
    }

    if (
      event.reason === 'account_changed' ||
      event.reason === 'network_changed' ||
      event.reason === 'network_unsupported' ||
      event.reason === 'provider_changed' ||
      event.reason === 'disconnect' ||
      event.reason === 'invalidated'
    ) {
      setAuthority(null);
      setRecoveryReadiness(null);
      setAuthorityChanges([]);
      setAuthorityError(null);
    }

    if (snap.status === 'network_mismatch') {
      setErrorCode('NETWORK_MISMATCH');
      setError(
        `Wallet is connected to ${snap.network ?? 'an unsupported network'}. Pactum requires Stellar Testnet or Standalone sandbox. Please switch your wallet network to Testnet.`,
      );
    } else if (
      snap.status === 'connected' &&
      snap.supportedNetwork &&
      event.previous.status === 'network_mismatch'
    ) {
      setError(null);
      setErrorCode(null);
    }
  }, []);

  // Single host-owned subscription keeping React state, storage, and query cache synchronized.
  useEffect(() => walletSession.subscribe(syncFromSnapshot), [syncFromSnapshot]);

  const setAuthSession = useCallback(
    (
      token: string,
      nextLinkedAddresses: string[] = [],
      options: SetAuthSessionOptions = {},
    ) => {
      const snap = walletSession.getSnapshot();
      const targetAddress = options.address ?? snap.address ?? '';
      const targetNetwork = options.networkPassphrase ?? snap.networkPassphrase;
      walletSession.setAuthSession({
        token,
        address: targetAddress,
        networkPassphrase: targetNetwork,
        expectedEpoch: options.expectedEpoch,
        linkedAddresses: nextLinkedAddresses,
        expiresAt: options.expiresAt,
      });
      const updated = walletSession.getSnapshot();
      if (updated.address && updated.networkPassphrase) {
        persistAuthSession({
          address: updated.address,
          networkPassphrase: updated.networkPassphrase,
          token,
          linkedAddresses: nextLinkedAddresses,
          expiresAt: options.expiresAt ?? null,
        });
      }
    },
    [],
  );

  const clearAuthSession = useCallback(() => {
    clearPersistedAuthSession();
    const event = walletSession.clearAuthSession('auth_cleared');
    if (!event) {
      setAuthToken(null);
      setLinkedAddresses([]);
      void invalidatePrivateQueries();
    }
  }, []);

  const getAuthHeaders = useCallback((): Record<string, string> => {
    return walletSession.getAuthHeaders();
  }, []);

  const assertActiveSession = useCallback((expected: SessionAssertionOptions = {}) => {
    walletSession.assertSessionMatches(expected);
  }, []);

  const subscribeSessionChanges = useCallback((listener: WalletSessionListener) => {
    return walletSession.subscribe(listener);
  }, []);

  // Restore persisted auth session only when it strictly matches the active address & network.
  useEffect(() => {
    if (!address || !networkPassphrase || !supportedNetwork || sessionStatus !== 'connected') {
      return;
    }
    if (walletSession.getAuthToken()) {
      return;
    }
    const existing = loadAuthSession(address, networkPassphrase);
    if (!existing) {
      clearPersistedAuthSession();
      return;
    }
    try {
      walletSession.setAuthSession({
        token: existing.token,
        address: existing.address,
        networkPassphrase: existing.networkPassphrase,
        expectedEpoch: walletSession.getSnapshot().epoch,
        linkedAddresses: existing.linkedAddresses,
        expiresAt: existing.expiresAt ?? null,
      });
    } catch {
      clearPersistedAuthSession();
    }
  }, [address, networkPassphrase, supportedNetwork, sessionStatus, sessionEpoch]);

  const applyError = useCallback((err: unknown) => {
    if (err instanceof WalletConnectionError) {
      setErrorCode(err.code);
      setError(err.message);
    } else {
      setErrorCode('UNKNOWN');
      setError(err instanceof Error ? err.message : 'Failed to connect with wallet.');
    }
  }, []);

  const clearError = useCallback(() => {
    setError(null);
    setErrorCode(null);
  }, []);

  const applyObservedFreighterState = useCallback((state: ObservedWalletState) => {
    if (state.error === 'INVALID_ADDRESS') {
      walletSession.disconnect('invalidated');
      clearPersistedState();
      setErrorCode('INVALID_ADDRESS');
      setError('Freighter returned an invalid Stellar address. Session cleared.');
      return;
    }

    if (state.error === 'NOT_INSTALLED') {
      setIsInstalled(false);
      walletSession.disconnect('invalidated');
      clearPersistedState();
      return;
    }

    if (!state.address) {
      walletSession.syncWallet({
        address: null,
        provider: null,
        network: null,
        networkPassphrase: null,
        locked: state.locked === true,
        reason: 'disconnect',
      });
      return;
    }

    const event = walletSession.syncWallet({
      address: state.address,
      provider: 'freighter',
      network: state.network,
      networkPassphrase: state.networkPassphrase,
    });

    if (event) {
      persistState(
        'freighter',
        state.address,
        event.current.networkPassphrase ?? state.networkPassphrase,
      );
    }
  }, []);

  const syncWalletState = useCallback(async () => {
    if (providerRef.current !== 'freighter' && !watchingFreighter) return;
    const state = await readFreighterWalletState();
    applyObservedFreighterState(state);
  }, [applyObservedFreighterState, watchingFreighter]);

  // Live Freighter watcher: keeps host + remotes synchronized on account/network/lock changes.
  useEffect(() => {
    if (!watchingFreighter) return;
    return watchWalletChanges({
      onState: applyObservedFreighterState,
      onError: (err) => {
        console.warn('[WalletContext] Freighter watcher error:', err);
      },
    });
  }, [watchingFreighter, applyObservedFreighterState]);

  // ── PACT-057: device authority ─────────────────────────────────────────────
  const refreshAuthority = useCallback(async () => {
    const snap = walletSession.getSnapshot();
    if (!snap.address || snap.status !== 'connected' || !snap.supportedNetwork) {
      setAuthority(null);
      setRecoveryReadiness(null);
      return;
    }
    const capturedEpoch = snap.epoch;
    const capturedAddress = snap.address;
    try {
      const snapshot = await loadAuthoritySnapshot(capturedAddress);
      // Discard stale authority responses if wallet changed while loading.
      const current = walletSession.getSnapshot();
      if (current.epoch !== capturedEpoch || current.address !== capturedAddress) {
        return;
      }
      setAuthority(snapshot.authority);
      setRecoveryReadiness(snapshot.readiness);
    } catch (err) {
      console.warn('[WalletContext] Failed to load authority:', err);
    }
  }, []);

  // Reload authority whenever the connected account or session epoch changes.
  useEffect(() => {
    if (!address || !supportedNetwork || sessionStatus !== 'connected') {
      setAuthority(null);
      setRecoveryReadiness(null);
      setAuthorityChanges([]);
      return;
    }
    void refreshAuthority();
  }, [address, supportedNetwork, sessionStatus, sessionEpoch, refreshAuthority]);

  // Surface applied authority changes only for the active account.
  useEffect(
    () =>
      subscribeAuthorityChanges((change) => {
        const activeAddress = walletSession.getSnapshot().address;
        if (!activeAddress || change.account.toUpperCase() !== activeAddress.toUpperCase()) {
          return;
        }
        setAuthorityChanges((prev) => [change, ...prev].slice(0, 25));
      }),
    [],
  );

  const runAuthorityAction = useCallback(
    async (action: () => Promise<unknown>) => {
      setAuthorityError(null);
      try {
        await action();
      } catch (err) {
        setAuthorityError(authorityErrorInfo(err).message);
      } finally {
        await refreshAuthority();
      }
    },
    [refreshAuthority],
  );

  const enrollDevice = useCallback(
    async (label: string) => {
      if (!address) return;
      const active = authority?.credentials.filter((c) => c.status === 'active') ?? [];
      if (active.length === 0) {
        // Bootstrapping the account's very first credential.
        await runAuthorityAction(() => enrollPrimaryDeviceService(address, label));
        return;
      }
      await runAuthorityAction(() =>
        enrollSecondDeviceService(address, label, active[0]!.id),
      );
    },
    [address, authority, runAuthorityAction],
  );

  const revokeDevice = useCallback(
    async (credentialId: string) => {
      if (!address) return;
      const authorizer = authority?.credentials.find(
        (c) => c.status === 'active' && c.id !== credentialId,
      )?.id;
      if (!authorizer) {
        setAuthorityError('Another active device is required to authorize this revocation.');
        return;
      }
      await runAuthorityAction(() => revokeDeviceService(address, credentialId, authorizer));
    },
    [address, authority, runAuthorityAction],
  );

  const recoverAccount = useCallback(
    async (lostCredentialIds: string[], label: string) => {
      if (!address) return;
      const survivor = authority?.credentials.find(
        (c) => c.status === 'active' && !lostCredentialIds.includes(c.id),
      )?.id;
      if (!survivor) {
        setAuthorityError('No surviving device can authorize recovery.');
        return;
      }
      await runAuthorityAction(() =>
        recoverAccountService(address, lostCredentialIds, label, survivor),
      );
    },
    [address, authority, runAuthorityAction],
  );

  // Auto-connect check on mount: restore persisted session (public key only, no secrets).
  useEffect(() => {
    let isMounted = true;

    const restoreSession = async () => {
      const persisted = loadPersistedState();
      if (!persisted) return;

      if (persisted.provider === 'albedo') {
        if (isMounted) {
          walletSession.syncWallet({
            address: persisted.address,
            provider: 'albedo',
            networkPassphrase: persisted.networkPassphrase ?? PACTUM_NETWORK_PASSPHRASE,
            reason: 'connect',
          });
        }
        return;
      }

      if (persisted.provider === 'ledger') {
        return;
      }

      if (persisted.provider === 'web3auth') {
        try {
          const { restoreWeb3AuthSession } = await import('../lib/web3auth');
          const restored = await restoreWeb3AuthSession(persisted.address);
          if (isMounted && restored) {
            walletSession.syncWallet({
              address: restored.address,
              provider: 'web3auth',
              networkPassphrase: PACTUM_NETWORK_PASSPHRASE,
              reason: 'connect',
            });
          } else if (isMounted) {
            clearPersistedState();
            walletSession.disconnect('invalidated');
          }
        } catch (err) {
          console.warn('[WalletContext] Web3Auth restore failed:', err);
        }
        return;
      }

      const installed = isFreighterInstalled();
      if (isMounted) setIsInstalled(installed);
      if (!installed) {
        clearPersistedAuthSession();
        return;
      }

      try {
        const state = await readFreighterWalletState();
        if (!isMounted) return;
        setWatchingFreighter(true);
        applyObservedFreighterState(state);
      } catch (err) {
        console.warn('[WalletContext] Auto-connect error:', err);
      }
    };

    void restoreSession();

    return () => {
      isMounted = false;
    };
  }, [applyObservedFreighterState]);

  const connectWallet = useCallback(
    async (walletProvider: WalletProviderName = 'freighter') => {
      setIsConnecting(true);
      setError(null);
      setErrorCode(null);

      try {
        if (walletProvider === 'freighter') {
          setIsInstalled(isFreighterInstalled());
        }

        const result = await connectWithProvider(walletProvider);
        const nextNetworkPassphrase = result.networkPassphrase ?? PACTUM_NETWORK_PASSPHRASE;

        walletSession.syncWallet({
          address: result.address,
          provider: result.provider,
          network: result.network,
          networkPassphrase: nextNetworkPassphrase,
          reason: walletSession.getSnapshot().address ? undefined : 'connect',
        });
        persistState(result.provider, result.address, nextNetworkPassphrase);
        setWatchingFreighter(result.provider === 'freighter');
      } catch (err) {
        console.error(`[WalletContext] Connection error (${walletProvider}):`, err);
        if (err instanceof WalletConnectionError && err.code === 'NETWORK_MISMATCH') {
          setWatchingFreighter(walletProvider === 'freighter');
          clearPersistedAuthSession();
          void invalidatePrivateQueries();
        }
        applyError(err);
      } finally {
        setIsConnecting(false);
      }
    },
    [applyError],
  );

  const checkReadiness = useCallback(
    async (input: Omit<PaymentReadinessParams, 'sourceAddress'>): Promise<ReadinessResult> => {
      if (!address || !supportedNetwork || sessionStatus !== 'connected') {
        const missingSigner: ReadinessIssue = {
          code: 'SOURCE_ACCOUNT_MISSING',
          field: 'source',
          message: supportedNetwork
            ? 'Connect a wallet before checking payment readiness.'
            : 'Switch your wallet to Stellar Testnet before checking payment readiness.',
          action: 'FUND_SOURCE',
          guidance: supportedNetwork
            ? 'Connect the source wallet, then run the readiness check again.'
            : 'Switch your wallet network to Testnet, then run the readiness check again.',
          details: {},
        };
        throw new WalletReadinessError([missingSigner]);
      }
      return preflightPaymentReadiness({ ...input, sourceAddress: address });
    },
    [address, supportedNetwork, sessionStatus],
  );

  const disconnectWallet = useCallback(() => {
    const wasSocial = providerRef.current === 'web3auth';
    setWatchingFreighter(false);
    clearPersistedState();
    clearAuthSession();
    clearPersistedAuthSession();
    try {
      clearPrivateDataOnLogout(
        typeof localStorage !== 'undefined' ? localStorage : undefined,
        typeof sessionStorage !== 'undefined' ? sessionStorage : undefined,
      );
    } catch {
      // Logout must still complete if storage is unavailable.
    }
    const event = walletSession.disconnect('disconnect');
    if (!event) {
      void invalidatePrivateQueries();
    }
    setError(null);
    setErrorCode(null);
    if (wasSocial) {
      void import('../lib/web3auth').then(({ logoutWeb3Auth }) => logoutWeb3Auth());
    }
  }, []);

  useEffect(() => {
    // NEXT_PUBLIC_E2E_DIAGNOSTICS, not DEV: needs to be readable from a real production build served
    // via `vite preview` too, since `publicEnv.DEV` is false for any built bundle
    // regardless of --mode. Off by default in every real deployment. See
    // docs/module-federation.md.
    if (publicEnv.NEXT_PUBLIC_E2E_DIAGNOSTICS === 'true') {
      (window as unknown as Record<string, unknown>).__PACTUM_WALLET_PROVIDER_MODULE_ID__ =
        WALLET_CONTEXT_MODULE_ID;
    }
  }, []);

  return (
    <WalletContext.Provider
      value={{
        address,
        provider,
        network,
        networkPassphrase,
        supportedNetwork,
        sessionEpoch,
        sessionStatus,
        lastSessionChange,
        assertActiveSession,
        syncWalletState,
        subscribeSessionChanges,
        isConnected: Boolean(address && supportedNetwork && sessionStatus === 'connected'),
        isInstalled,
        isConnecting,
        error,
        errorCode,
        checkReadiness,
        authToken,
        linkedAddresses,
        isAuthenticated: Boolean(
          address && authToken && supportedNetwork && sessionStatus === 'connected',
        ),
        setAuthSession,
        clearAuthSession,
        getAuthHeaders,
        isSocialLogin: provider === 'web3auth',
        isContractAccount: Boolean(address && /^C[A-Z2-7]{55}$/i.test(address)),
        authStandard: address
          ? /^C[A-Z2-7]{55}$/i.test(address)
            ? 'soroban_check_auth'
            : 'ed25519'
          : null,
        capabilities: getWalletCapabilities(provider),
        connectWallet,
        disconnectWallet,
        clearError,
        authority,
        recoveryReadiness,
        authorityChanges,
        authorityError,
        refreshAuthority,
        enrollDevice,
        revokeDevice,
        recoverAccount,
        contextModuleId: WALLET_CONTEXT_MODULE_ID,
      }}
    >
      {children}
    </WalletContext.Provider>
  );
};

export const useWallet = (): WalletContextType => {
  const context = useContext(WalletContext);
  if (!context) {
    throw new Error('useWallet must be used within a WalletProvider');
  }
  return context;
};
