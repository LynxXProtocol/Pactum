import { Networks } from '@stellar/stellar-sdk';
import {
  isConnected as freighterIsConnected,
  requestAccess as freighterRequestAccess,
  getAddress as freighterGetAddress,
  getNetwork as freighterGetNetwork,
} from '@stellar/freighter-api';
import { isStellarAddress } from './stellar';
import { LedgerAdapter } from './wallet-adapters/ledger-adapter';
import {
  SUPPORTED_TESTNET_PASSPHRASES,
  WalletSessionCoordinator,
  detectWalletEnvironment,
  explainWalletMethod,
  isSupportedWalletNetwork,
  normalizeWalletNetwork,
  type WalletEnvironment,
  type WalletMethod,
  type WalletMethodExplanation,
  type WalletProviderId,
} from '../../../packages/wallet/src/index.ts';

export {
  DEFAULT_PRIVATE_QUERY_PREFIXES,
  PUBLIC_NETWORK_PASSPHRASE,
  STANDALONE_NETWORK_PASSPHRASE,
  SUPPORTED_TESTNET_NETWORK_NAMES,
  SUPPORTED_TESTNET_PASSPHRASES,
  TESTNET_NETWORK_PASSPHRASE,
  WALLET_PROVIDERS,
  WalletSessionCoordinator,
  WalletSessionError,
  WalletSigningError,
  explainWalletMethod,
  getSigningFallbacks,
  getWalletCapabilities,
  invalidatePrivateQueries,
  isProviderAvailableInEnvironment,
  isSupportedWalletNetwork,
  isWalletSessionError,
  normalizeWalletNetwork,
  redactWalletAddress,
  type AuthSessionInput,
  type PrivateQueryCacheAdapter,
  type SessionAssertionOptions,
  type WalletCapabilities,
  type WalletEnvironment,
  type WalletMethod,
  type WalletMethodExplanation,
  type WalletSessionBinding,
  type WalletSessionChangeEvent,
  type WalletSessionChangeReason,
  type WalletSessionCoordinatorOptions,
  type WalletSessionErrorCode,
  type WalletSessionListener,
  type WalletSessionSnapshot,
  type WalletSessionStatus,
  type WalletSyncInput,
} from '../../../packages/wallet/src/index.ts';

export type WalletProvider = WalletProviderId;

export const PACTUM_NETWORK_PASSPHRASE =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_STELLAR_NETWORK_PASSPHRASE) ||
  Networks?.TESTNET ||
  'Test SDF Network ; September 2015';
export const PACTUM_NETWORK_NAME = 'TESTNET';
export const FREIGHTER_HOMEPAGE = 'https://www.freighter.app/';

const ALLOWED_NETWORK_PASSPHRASES: readonly string[] = SUPPORTED_TESTNET_PASSPHRASES.includes(
  PACTUM_NETWORK_PASSPHRASE,
)
  ? SUPPORTED_TESTNET_PASSPHRASES
  : [...SUPPORTED_TESTNET_PASSPHRASES, PACTUM_NETWORK_PASSPHRASE];

/**
 * Host-owned singleton session coordinator (PACT-064).
 *
 * Shared by WalletContext, transaction submission helpers, and federated
 * remotes (via host/WalletContext) so every consumer observes one monotonic
 * epoch and fails closed when account/network/provider changes.
 */
export const walletSession = new WalletSessionCoordinator({
  allowedPassphrases: ALLOWED_NETWORK_PASSPHRASES,
  defaultNetworkPassphrase: PACTUM_NETWORK_PASSPHRASE,
});

/** Browser environment plus this deployment's optional providers. */
export function getWalletEnvironment(): WalletEnvironment {
  const socialLoginConfigured = Boolean(
    typeof import.meta !== 'undefined' &&
      String(import.meta.env?.VITE_WEB3AUTH_CLIENT_ID ?? '').trim(),
  );
  return detectWalletEnvironment({ socialLoginConfigured });
}

/** Capability-aware explanation for the current browser environment. */
export function explainProviderMethod(
  provider: WalletProvider,
  method: WalletMethod,
): WalletMethodExplanation {
  return explainWalletMethod(provider, method, getWalletEnvironment());
}

export type WalletErrorCode =
  'NOT_INSTALLED' | 'CONNECTION_REJECTED' | 'NETWORK_MISMATCH' | 'INVALID_ADDRESS' | 'UNKNOWN';

export class WalletConnectionError extends Error {
  readonly code: WalletErrorCode;

  constructor(code: WalletErrorCode, message: string) {
    super(message);
    this.name = 'WalletConnectionError';
    this.code = code;
  }
}

export interface WalletConnectionResult {
  address: string;
  provider: WalletProvider;
  network?: string;
  networkPassphrase?: string;
}

export interface ObservedWalletState {
  address: string | null;
  network: string | null;
  networkPassphrase: string | null;
  locked?: boolean;
  error?: string;
}

export {
  PASSKEY_SMART_ACCOUNT_SPEC,
  checkPasskeyOnboardingSupport,
  clearStoredPasskeySession,
  isPasskeyContractAddress,
  loadStoredPasskeySession,
  onboardPasskeySmartAccount,
  verifyPasskeySmartAccountCompatibility,
  type PasskeyOnboardingSupport,
  type PasskeySmartAccountSession,
  type SmartAccountCompatibilityReport,
} from './passkeySmartAccount';
export { freighterGetAddress as getFreighterAddress, freighterGetNetwork as getFreighterNetwork };
export {
  MAX_OPERATIONS_PER_TX,
  MAX_SCVAL_DEPTH,
  MAX_SCVAL_ITEMS,
  MAX_XDR_BASE64_LENGTH,
  TransactionExplanationError,
  assertExplanationMatchesIntent,
  explainTransactionEnvelope,
  type ExpectedTransactionIntent,
  type ExplainTransactionOptions,
  type ExplainedAssetAmount,
  type ExplainedFeeBump,
  type ExplainedOperation,
  type ExplainedPaymentOperation,
  type ExplainedSorobanCall,
  type ExplainedUnsupportedOperation,
  type KnownAssetInfo,
  type SignerRole,
  type SignerRoleEntry,
  type TransactionExplanation,
  type TransactionExplanationErrorCode,
} from './wallet-adapters/transaction-explanation';

export function isFreighterInstalled(): boolean {
  return Boolean(
    typeof window !== 'undefined' && (window as unknown as Record<string, unknown>).freighter,
  );
}

export async function isFreighterConnected(): Promise<boolean> {
  try {
    const res = await freighterIsConnected();
    return Boolean(res && res.isConnected);
  } catch (err) {
    console.warn('[wallet] freighter isConnected check failed:', err);
    return isFreighterInstalled();
  }
}

function assertTestnetNetwork(network: string | undefined, passphrase: string | undefined): void {
  if (!isSupportedWalletNetwork(network, passphrase, ALLOWED_NETWORK_PASSPHRASES)) {
    const label = network || passphrase || 'an unsupported network';
    throw new WalletConnectionError(
      'NETWORK_MISMATCH',
      `Freighter is connected to ${label}. Pactum requires Stellar Testnet or Standalone sandbox. ` +
        'Please switch your wallet network to Testnet (Settings → Network) and try again.',
    );
  }
}

/**
 * Reads the current Freighter account and network snapshot without prompting.
 * Never throws on transient extension failures so watchers fail closed safely.
 */
export async function readFreighterWalletState(): Promise<ObservedWalletState> {
  if (!isFreighterInstalled()) {
    return { address: null, network: null, networkPassphrase: null, error: 'NOT_INSTALLED' };
  }

  try {
    const connected = await isFreighterConnected();
    if (!connected) {
      return { address: null, network: null, networkPassphrase: null, locked: true };
    }

    const [addrRes, netRes] = await Promise.all([
      freighterGetAddress().catch((err) => ({ address: '', error: err })),
      freighterGetNetwork().catch((err) => ({ network: '', networkPassphrase: '', error: err })),
    ]);

    const rawAddress = addrRes && !addrRes.error && addrRes.address ? addrRes.address.trim() : '';
    if (!rawAddress) {
      return {
        address: null,
        network: null,
        networkPassphrase: null,
        locked: true,
        error: addrRes?.error ? String(addrRes.error) : undefined,
      };
    }

    if (!isStellarAddress(rawAddress)) {
      return {
        address: null,
        network: null,
        networkPassphrase: null,
        error: 'INVALID_ADDRESS',
      };
    }

    const rawNetwork = netRes && !netRes.error && netRes.network ? netRes.network : undefined;
    const rawPassphrase =
      netRes && !netRes.error && netRes.networkPassphrase ? netRes.networkPassphrase : undefined;
    const normalized = normalizeWalletNetwork(rawNetwork, rawPassphrase);

    return {
      address: rawAddress,
      network: normalized.network,
      networkPassphrase: normalized.networkPassphrase,
    };
  } catch (err) {
    return {
      address: null,
      network: null,
      networkPassphrase: null,
      error: err instanceof Error ? err.message : 'Unable to read Freighter state.',
    };
  }
}

export interface WatchWalletChangesOptions {
  intervalMs?: number;
  readState?: () => Promise<ObservedWalletState>;
  onState: (state: ObservedWalletState) => void;
  onError?: (error: unknown) => void;
}

/**
 * Watches for live account, network, lock, and disconnect changes on the
 * browser wallet (interval + window focus + visibilitychange). Cleans up all
 * timers and listeners via the returned unsubscribe function.
 */
export function watchWalletChanges(options: WatchWalletChangesOptions): () => void {
  const intervalMs = options.intervalMs ?? 2_500;
  const readState = options.readState ?? readFreighterWalletState;
  let disposed = false;
  let checking = false;

  const check = async () => {
    if (disposed || checking) return;
    checking = true;
    try {
      const state = await readState();
      if (!disposed) {
        options.onState(state);
      }
    } catch (err) {
      if (!disposed) {
        options.onError?.(err);
      }
    } finally {
      checking = false;
    }
  };

  const timer = setInterval(() => {
    void check();
  }, intervalMs);

  const handleVisibility = () => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      void check();
    }
  };
  const handleFocus = () => {
    void check();
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('focus', handleFocus);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibility);
  }

  return () => {
    disposed = true;
    clearInterval(timer);
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', handleFocus);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibility);
    }
  };
}

/**
 * Connects via the Freighter browser extension:
 * 1. Verifies the extension is installed & unlocked
 * 2. Requests access (prompts the extension pop-up)
 * 3. Retrieves the public key
 * 4. Verifies the wallet is on Stellar Testnet
 */
export async function connectWithFreighter(): Promise<WalletConnectionResult> {
  if (!isFreighterInstalled()) {
    throw new WalletConnectionError(
      'NOT_INSTALLED',
      'Freighter browser extension was not detected. Please install Freighter from freighter.app.',
    );
  }

  let address = '';

  try {
    const accessRes = await freighterRequestAccess();
    if (accessRes && accessRes.address) {
      address = accessRes.address;
    } else if (accessRes && accessRes.error) {
      throw new WalletConnectionError(
        'CONNECTION_REJECTED',
        String(accessRes.error) || 'Connection request denied in Freighter.',
      );
    }
  } catch (err) {
    if (err instanceof WalletConnectionError) throw err;
    // Fallback: connection may already be allowed
    try {
      const addrRes = await freighterGetAddress();
      if (addrRes && addrRes.address && !addrRes.error) {
        address = addrRes.address;
      }
    } catch (e) {
      console.warn('[wallet] freighter getAddress fallback failed:', e);
    }
    if (!address) {
      throw new WalletConnectionError(
        'CONNECTION_REJECTED',
        'Connection request was rejected or cancelled in Freighter.',
      );
    }
  }

  if (!address) {
    throw new WalletConnectionError(
      'CONNECTION_REJECTED',
      'Unable to retrieve account address from Freighter.',
    );
  }

  if (!isStellarAddress(address)) {
    throw new WalletConnectionError(
      'INVALID_ADDRESS',
      `Freighter returned an invalid Stellar address: ${address}`,
    );
  }

  // Enforce Testnet (fail closed when Freighter reports an unsupported network)
  let network: string | undefined;
  let networkPassphrase: string | undefined;
  try {
    const netRes = await freighterGetNetwork();
    if (netRes && !netRes.error) {
      assertTestnetNetwork(netRes.network, netRes.networkPassphrase);
      const normalized = normalizeWalletNetwork(netRes.network, netRes.networkPassphrase);
      network = normalized.network ?? undefined;
      networkPassphrase = normalized.networkPassphrase ?? undefined;
    }
  } catch (err) {
    if (err instanceof WalletConnectionError) throw err;
    console.warn('[wallet] Unable to verify Freighter network; continuing:', err);
  }

  return {
    address,
    provider: 'freighter',
    network: network ?? PACTUM_NETWORK_NAME,
    networkPassphrase: networkPassphrase ?? PACTUM_NETWORK_PASSPHRASE,
  };
}

/**
 * Connects via Albedo (web wallet) using the official intent SDK.
 * Opens an Albedo pop-up where the user selects an account.
 * Signing intents later enforce `network: 'testnet'`.
 */
export async function connectWithAlbedo(): Promise<WalletConnectionResult> {
  try {
    // Loaded at the point of use: the Albedo intent SDK is a browser-only UMD bundle that
    // throws at import time when no global object exists to attach to. Importing it at module
    // top level would break the Node test runner and SSR just by importing this module, so it
    // is loaded lazily here (mirrors how the Ledger transports are imported).
    const { default: albedo } = await import('@albedo-link/intent');
    const res = await albedo.publicKey({});
    if (!res || !res.pubkey) {
      throw new WalletConnectionError(
        'CONNECTION_REJECTED',
        'Albedo connection was rejected or cancelled.',
      );
    }
    if (!isStellarAddress(res.pubkey)) {
      throw new WalletConnectionError(
        'INVALID_ADDRESS',
        `Albedo returned an invalid Stellar address: ${res.pubkey}`,
      );
    }
    return { address: res.pubkey, provider: 'albedo' };
  } catch (err) {
    if (err instanceof WalletConnectionError) throw err;
    throw new WalletConnectionError(
      'CONNECTION_REJECTED',
      err instanceof Error ? err.message : 'Failed to connect with Albedo wallet.',
    );
  }
}

/**
 * Connects directly to a Ledger Nano hardware wallet over WebUSB/WebBluetooth
 * (no browser extension involved). Prompts the browser's native device picker,
 * then reads the Stellar public key from the Ledger Stellar app.
 */
export async function connectWithLedger(): Promise<WalletConnectionResult> {
  try {
    const address = await LedgerAdapter.connect();
    if (!address || !isStellarAddress(address)) {
      throw new WalletConnectionError(
        'INVALID_ADDRESS',
        'Ledger returned an invalid Stellar address. Ensure the Stellar app is open on the device.',
      );
    }
    return { address, provider: 'ledger' };
  } catch (err) {
    if (err instanceof WalletConnectionError) throw err;
    throw new WalletConnectionError(
      'CONNECTION_REJECTED',
      err instanceof Error ? err.message : 'Failed to connect to Ledger device.',
    );
  }
}

export async function connectWithPasskey(): Promise<WalletConnectionResult> {
  try {
    const { onboardPasskeySmartAccount } = await import('./passkeySmartAccount');
    const session = await onboardPasskeySmartAccount();
    return { address: session.address, provider: 'passkey' };
  } catch (err) {
    if (err instanceof WalletConnectionError) throw err;
    throw new WalletConnectionError(
      'CONNECTION_REJECTED',
      err instanceof Error ? err.message : 'Passkey smart-account onboarding is unsupported or was cancelled.',
    );
  }
}

export async function connectWallet(provider: WalletProvider): Promise<WalletConnectionResult> {
  if (provider === 'albedo') return connectWithAlbedo();
  if (provider === 'ledger') return connectWithLedger();
  if (provider === 'web3auth') {
    const { connectWithWeb3Auth } = await import('./web3auth');
    return connectWithWeb3Auth();
  }
  if (provider === 'passkey') return connectWithPasskey();
  return connectWithFreighter();
}

export function truncateAddress(address: string, start = 6, end = 4): string {
  if (!address || address.length <= start + end) return address;
  return `${address.substring(0, start)}...${address.substring(address.length - end)}`;
}
