import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  type ReactNode,
} from 'react';
import {
  connectWallet as connectWithProvider,
  getFreighterAddress,
  isFreighterInstalled,
  isFreighterConnected,
  WalletConnectionError,
  type WalletErrorCode,
  type WalletProvider as WalletProviderName,
} from '../lib/wallet';
import {
  authorityErrorInfo,
  enrollPrimaryDevice as enrollPrimaryDeviceService,
  enrollSecondDevice as enrollSecondDeviceService,
  loadAuthoritySnapshot,
  recoverAccount as recoverAccountService,
  revokeDevice as revokeDeviceService,
  subscribeAuthorityChanges,
} from '../lib/walletAuthority';
import { WalletReadinessError, preflightPaymentReadiness, type PaymentReadinessParams } from '../lib/walletReadiness';
import type { ReadinessIssue, ReadinessResult } from '@pactum/wallet';
import type {
  AccountAuthority,
  AuthorityChangeEvent,
  RecoveryReadiness,
} from '@pactum/wallet';
import {
  getWalletCapabilities,
  type WalletCapabilities,
} from '../lib/wallet-adapters/capability-adapter';
import { clearPrivateDataOnLogout } from '../features/pacts/sessionRecovery';

export interface WalletContextType {
  address: string | null;
  provider: WalletProviderName | null;
  isConnected: boolean;
  isInstalled: boolean;
  isConnecting: boolean;
  error: string | null;
  errorCode: WalletErrorCode | null;
  checkReadiness: (input: Omit<PaymentReadinessParams, 'sourceAddress'>) => Promise<ReadinessResult>;
  authToken: string | null;
  linkedAddresses: string[];
  isAuthenticated: boolean;
  setAuthSession: (token: string, linkedAddresses?: string[]) => void;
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
  token: string;
  linkedAddresses: string[];
}

interface PersistedWalletState {
  provider: WalletProviderName | null;
  address: string;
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

function persistState(provider: WalletProviderName, address: string): void {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify({ provider, address }));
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

function loadAuthSession(expectedAddress: string | null): PersistedAuthSession | null {
  if (!expectedAddress) return null;
  try {
    const raw = sessionStorage.getItem(SESSION_AUTH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedAuthSession;
    if (
      !parsed ||
      typeof parsed.token !== 'string' ||
      parsed.address?.toUpperCase() !== expectedAddress.toUpperCase()
    ) {
      return null;
    }
    return {
      address: parsed.address,
      token: parsed.token,
      linkedAddresses: Array.isArray(parsed.linkedAddresses) ? parsed.linkedAddresses : [],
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
  const [address, setAddress] = useState<string | null>(null);
  const [provider, setProvider] = useState<WalletProviderName | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(true);
  const [isConnecting, setIsConnecting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<WalletErrorCode | null>(null);
  const [authority, setAuthority] = useState<AccountAuthority | null>(null);
  const [recoveryReadiness, setRecoveryReadiness] = useState<RecoveryReadiness | null>(null);
  const [authorityChanges, setAuthorityChanges] = useState<AuthorityChangeEvent[]>([]);
  const [authorityError, setAuthorityError] = useState<string | null>(null);

  const [authToken, setAuthToken] = useState<string | null>(null);
  const [linkedAddresses, setLinkedAddresses] = useState<string[]>([]);

  const setAuthSession = useCallback(
    (token: string, nextLinkedAddresses: string[] = []) => {
      setAuthToken(token);
      setLinkedAddresses(nextLinkedAddresses);
      if (address) {
        persistAuthSession({ address, token, linkedAddresses: nextLinkedAddresses });
      }
    },
    [address],
  );

  const clearAuthSession = useCallback(() => {
    setAuthToken(null);
    setLinkedAddresses([]);
    clearPersistedAuthSession();
  }, []);

  const getAuthHeaders = useCallback((): Record<string, string> => {
    return authToken ? { Authorization: `Bearer ${authToken}` } : {};
  }, [authToken]);

  useEffect(() => {
    if (!address) {
      setAuthToken(null);
      setLinkedAddresses([]);
      return;
    }
    const existing = loadAuthSession(address);
    if (existing) {
      setAuthToken(existing.token);
      setLinkedAddresses(existing.linkedAddresses);
    } else {
      setAuthToken(null);
      setLinkedAddresses([]);
    }
  }, [address]);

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

  // ── PACT-057: device authority ─────────────────────────────────────────────
  const refreshAuthority = useCallback(async () => {
    if (!address) {
      setAuthority(null);
      setRecoveryReadiness(null);
      return;
    }
    try {
      const snapshot = await loadAuthoritySnapshot(address);
      setAuthority(snapshot.authority);
      setRecoveryReadiness(snapshot.readiness);
    } catch (err) {
      console.warn('[WalletContext] Failed to load authority:', err);
    }
  }, [address]);

  // Reload authority whenever the connected account changes.
  useEffect(() => {
    if (!address) {
      setAuthority(null);
      setRecoveryReadiness(null);
      setAuthorityChanges([]);
      return;
    }
    void refreshAuthority();
  }, [address, refreshAuthority]);

  // Surface applied authority changes (the visible audit trail).
  useEffect(() => subscribeAuthorityChanges((change) => {
    setAuthorityChanges((prev) => [change, ...prev].slice(0, 25));
  }), []);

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
          setAddress(persisted.address);
          setProvider('albedo');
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
            setAddress(restored.address);
            setProvider('web3auth');
          } else if (isMounted) {
            clearPersistedState();
          }
        } catch (err) {
          console.warn('[WalletContext] Web3Auth restore failed:', err);
        }
        return;
      }

      const installed = isFreighterInstalled();
      setIsInstalled(installed);
      if (!installed) return;

      try {
        const connected = await isFreighterConnected();
        if (!connected) return;

        const addrRes = await getFreighterAddress();
        if (isMounted && addrRes?.address && !addrRes.error) {
          setAddress(addrRes.address);
          setProvider('freighter');
        }
      } catch (err) {
        console.warn('[WalletContext] Auto-connect error:', err);
      }
    };

    restoreSession();

    return () => {
      isMounted = false;
    };
  }, []);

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

        setAddress(result.address);
        setProvider(result.provider);
        persistState(result.provider, result.address);
      } catch (err) {
        console.error(`[WalletContext] Connection error (${walletProvider}):`, err);
        applyError(err);
      } finally {
        setIsConnecting(false);
      }
    },
    [applyError],
  );

  const checkReadiness = useCallback(
    async (input: Omit<PaymentReadinessParams, 'sourceAddress'>): Promise<ReadinessResult> => {
      if (!address) {
        const missingSigner: ReadinessIssue = {
          code: 'SOURCE_ACCOUNT_MISSING',
          field: 'source',
          message: 'Connect a wallet before checking payment readiness.',
          action: 'FUND_SOURCE',
          guidance: 'Connect the source wallet, then run the readiness check again.',
          details: {},
        };
        throw new WalletReadinessError([missingSigner]);
      }
      return preflightPaymentReadiness({ ...input, sourceAddress: address });
    },
    [address],
  );

  const disconnectWallet = useCallback(() => {
    const wasSocial = provider === 'web3auth';
    setAddress(null);
    setProvider(null);
    clearPersistedState();
    clearAuthSession();
    // PACT-106: clear private session material on logout while owner-bound
    // safe drafts stay on this device for the same account.
    try {
      clearPrivateDataOnLogout(
        typeof localStorage !== 'undefined' ? localStorage : undefined,
        typeof sessionStorage !== 'undefined' ? sessionStorage : undefined,
      );
    } catch {
      // Logout must still complete if storage is unavailable.
    }
    if (wasSocial) {
      void import('../lib/web3auth').then(({ logoutWeb3Auth }) => logoutWeb3Auth());
    }
  }, [provider, clearAuthSession]);

  useEffect(() => {
    // VITE_E2E_DIAGNOSTICS, not DEV: needs to be readable from a real production build served
    // via `vite preview` too, since `import.meta.env.DEV` is false for any built bundle
    // regardless of --mode. Off by default in every real deployment. See
    // docs/module-federation.md.
    if (import.meta.env.VITE_E2E_DIAGNOSTICS === 'true') {
      (window as unknown as Record<string, unknown>).__PACTUM_WALLET_PROVIDER_MODULE_ID__ =
        WALLET_CONTEXT_MODULE_ID;
    }
  }, []);

  return (
    <WalletContext.Provider
      value={{
        address,
        provider,
        isConnected: Boolean(address),
        isInstalled,
        isConnecting,
        error,
        errorCode,
        checkReadiness,
        authToken,
        linkedAddresses,
        isAuthenticated: Boolean(address && authToken),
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
