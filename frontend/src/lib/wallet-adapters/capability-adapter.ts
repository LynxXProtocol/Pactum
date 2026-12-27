/**
 * Unified wallet capability adapter (PACT-053).
 *
 * One explicit boundary for two questions that used to be answered ad-hoc, per call site:
 *
 *   1. "What can the connected wallet actually do?"  → {@link WALLET_CAPABILITIES}
 *   2. "Do it."                                       → {@link signTransactionWithWallet} /
 *                                                       {@link signAuthEntryWithWallet} /
 *                                                       {@link signMessageWithWallet}
 *
 * ## Capability model
 *
 * The application needs exactly three signing capabilities. They map 1:1 onto the SEP-43 /
 * SEP-53 method surface of the Stellar Wallets Kit, which is the provider-agnostic contract
 * this adapter is built on:
 *
 *   - `transaction` — sign a built transaction envelope XDR (SEP-43 `signTransaction`).
 *   - `authEntry`   — sign a Soroban authorization-entry XDR (SEP-43 `signAuthEntry`).
 *   - `message`     — sign an arbitrary message (SEP-53 `signMessage`).
 *
 * ## Provenance of the flags (interface assumptions, pinned)
 *
 * `WALLET_CAPABILITIES` is derived from the *observed* behaviour of
 * `@creit.tech/stellar-wallets-kit@2.8.0`, where each module implements the methods it
 * supports and rejects the rest with a typed `{ code: -3, message: '<X> does not support the
 * "<method>" function' }` object:
 *
 *   - `VarialModule`  (Freighter) — transaction + authEntry + message (delegates to
 *                                   `@stellar/freighter-api` v6).
 *   - `AlbedoModule`              — transaction only; `signAuthEntry`/`signMessage` reject `-3`.
 *   - `LedgerModule`              — transaction only; `signAuthEntry`/`signMessage` reject `-3`.
 *   - `web3auth`                  — transaction only; the social-login keypair is signed locally
 *                                   (see `src/lib/web3auth.ts`) and has no SEP-43/53 surface —
 *                                   this provider is *not* part of the Wallets Kit and is
 *                                   preserved as-is ("preserve working providers where
 *                                   supported").
 *
 * Two providers keep the signing path they already had, because it works and the kit's
 * equivalent would regress it ("preserve working providers where supported"):
 *
 *   - `ledger`   — signs through the existing direct WebUSB/WebBluetooth adapter
 *                  (`./ledger-adapter`). The kit's `LedgerModule` resolves the signing path from
 *                  an address only after `getAddresses()` has been called, so switching would
 *                  break the current connect-then-sign flow.
 *   - `web3auth` — signs locally with the derived in-memory keypair.
 *
 * The kit subpaths / ids used here (`./modules/varial`, `./modules/albedo` and their
 * `VARIAL_ID`/`ALBEDO_ID` exports) are part of the kit's public `exports` map;
 * `./modules/freighter` is a deprecated alias of `./modules/varial`.
 *
 * ## Fail-closed guarantees
 *
 *   - {@link assertWalletCapability} throws {@link UnsupportedWalletCapabilityError} *before*
 *     any wallet interaction, so an unsupported provider is never silently signed by a
 *     different provider's signer. (This replaces the previous behaviour where Albedo — and
 *     any unrecognised provider — fell through to the Freighter signer.)
 *   - The network passphrase is validated against the canonical Pactum network before signing;
 *     a mismatch fails closed (see {@link assertCanonicalNetworkPassphrase}).
 *   - Signing never submits and never mutates the canonical transaction: it returns the signed
 *     XDR produced by the selected provider for the *same* unsigned XDR it was given.
 *   - Errors carry only the provider and capability names — never keys, seeds, or XDR.
 */

import { Networks } from '@stellar/stellar-sdk';
import { PACTUM_NETWORK_PASSPHRASE, type WalletProvider } from '../wallet';
import { signTransactionWithLedger } from './ledger-adapter';

/** Signing capability the adapter can perform on behalf of a connected wallet. */
export type WalletCapability = 'transaction' | 'authEntry' | 'message';

/** Boolean matrix of which capabilities a provider supports. */
export interface WalletCapabilities {
  readonly transaction: boolean;
  readonly authEntry: boolean;
  readonly message: boolean;
}

/** Capabilities used for unknown/disconnected providers: everything off (fail closed). */
const NO_CAPABILITIES: WalletCapabilities = Object.freeze({
  transaction: false,
  authEntry: false,
  message: false,
});

/**
 * Single source of truth for provider capabilities. See the file header for how each row was
 * derived from `@creit.tech/stellar-wallets-kit@2.8.0`.
 */
export const WALLET_CAPABILITIES: Readonly<Record<WalletProvider, WalletCapabilities>> =
  Object.freeze({
    freighter: Object.freeze({ transaction: true, authEntry: true, message: true }),
    albedo: Object.freeze({ transaction: true, authEntry: false, message: true }),
    ledger: Object.freeze({ transaction: true, authEntry: false, message: false }),
    web3auth: Object.freeze({ transaction: true, authEntry: false, message: false }),
    passkey: Object.freeze({ transaction: false, authEntry: false, message: false }),
  });

/**
 * Error raised when a provider cannot perform a requested capability. Callers should treat this
 * as a terminal, fail-closed outcome (the operation was not signed and must not be submitted).
 */
export class UnsupportedWalletCapabilityError extends Error {
  readonly code = 'UNSUPPORTED_CAPABILITY';
  readonly provider: WalletProvider;
  readonly capability: WalletCapability;

  constructor(provider: WalletProvider, capability: WalletCapability, detail?: string) {
    super(
      detail ??
        `The "${provider}" wallet does not support "${capability}" signing on Pactum. ` +
          'Connect a wallet that supports it (Freighter supports all three) and try again.',
    );
    this.name = 'UnsupportedWalletCapabilityError';
    this.provider = provider;
    this.capability = capability;
  }
}

/**
 * Error raised when the requested network is not the canonical Pactum network. Signing for a
 * transaction built on a different network would produce an intent-divergent, unusable
 * signature, so this fails closed.
 */
export class WalletNetworkError extends Error {
  readonly code = 'NETWORK_MISMATCH';

  constructor(message: string) {
    super(message);
    this.name = 'WalletNetworkError';
  }
}

/**
 * Returns the capability matrix for `provider`. Unknown or missing providers resolve to
 * "nothing supported" rather than throwing, so callers can render a safe disabled state
 * (e.g. a provider persisted by an older build) without a crash.
 */
export function getWalletCapabilities(
  provider: WalletProvider | null | undefined,
): WalletCapabilities {
  if (!provider) return NO_CAPABILITIES;
  return WALLET_CAPABILITIES[provider] ?? NO_CAPABILITIES;
}

/** True when `provider` can perform `capability`. */
export function supportsWalletCapability(
  provider: WalletProvider | null | undefined,
  capability: WalletCapability,
): boolean {
  return getWalletCapabilities(provider)[capability] === true;
}

/**
 * Fails closed: throws {@link UnsupportedWalletCapabilityError} unless `provider` supports
 * `capability`. Call this before performing any wallet interaction.
 */
export function assertWalletCapability(
  provider: WalletProvider,
  capability: WalletCapability,
): void {
  if (!supportsWalletCapability(provider, capability)) {
    throw new UnsupportedWalletCapabilityError(provider, capability);
  }
}

/** Options accepted by every signing helper. */
export interface WalletSignOptions {
  /** Public key of the account that should sign. */
  address: string;
  /** Stellar network passphrase; defaults to the canonical Pactum network. */
  networkPassphrase?: string;
}

function assertCanonicalNetworkPassphrase(networkPassphrase: string | undefined): string {
  const resolved = networkPassphrase ?? PACTUM_NETWORK_PASSPHRASE;
  if (resolved !== PACTUM_NETWORK_PASSPHRASE) {
    throw new WalletNetworkError(
      'Refusing to sign for a non-Pactum network. Pactum signs on Stellar Testnet only.',
    );
  }
  return resolved;
}

// ── Stellar Wallets Kit integration ─────────────────────────────────────────────
//
// The kit is loaded lazily so the Wallets Kit (and its provider SDKs) is only pulled in when a
// wallet actually signs — the rest of the app pays nothing for it. `getKit()` initialises the
// kit exactly once with the modules for the providers it supports.

type StellarWalletsKitModule = typeof import('@creit.tech/stellar-wallets-kit');
type StellarWalletsKitStatic = StellarWalletsKitModule['StellarWalletsKit'];

/** Providers routed through the Wallets Kit. `ledger`/`web3auth` keep their own paths. */
type KitProvider = 'freighter' | 'albedo';

let kitPromise: Promise<StellarWalletsKitStatic> | null = null;
const kitWalletIds: Partial<Record<KitProvider, string>> = {};

async function getKit(): Promise<StellarWalletsKitStatic> {
  if (!kitPromise) {
    kitPromise = (async () => {
      const [kit, varial, albedo] = await Promise.all([
        import('@creit.tech/stellar-wallets-kit'),
        import('@creit.tech/stellar-wallets-kit/modules/varial'),
        import('@creit.tech/stellar-wallets-kit/modules/albedo'),
      ]);

      kitWalletIds.freighter = varial.VARIAL_ID;
      kitWalletIds.albedo = albedo.ALBEDO_ID;

      kit.StellarWalletsKit.init({
        modules: [new varial.VarialModule(), new albedo.AlbedoModule()],
        network: Networks.TESTNET,
      });

      return kit.StellarWalletsKit;
    })();
  }
  return kitPromise;
}

async function selectKitWallet(provider: KitProvider): Promise<StellarWalletsKitStatic> {
  const kit = await getKit();
  const walletId = kitWalletIds[provider];
  if (!walletId) {
    // Should be unreachable: every KitProvider is registered in getKit().
    throw new UnsupportedWalletCapabilityError(provider, 'transaction');
  }
  kit.setWallet(walletId);
  return kit;
}

/**
 * Normalises a rejection from the kit or a provider into an {@link Error}. The kit reports
 * unsupported methods as `{ code: -3, message }`; surfacing that as our typed
 * {@link UnsupportedWalletCapabilityError} keeps a single, diagnosable failure shape.
 */
function normalizeSigningError(
  provider: WalletProvider,
  capability: WalletCapability,
  err: unknown,
): Error {
  if (err && typeof err === 'object' && (err as { code?: unknown }).code === -3) {
    const detail = (err as { message?: unknown }).message;
    return new UnsupportedWalletCapabilityError(
      provider,
      capability,
      typeof detail === 'string' ? detail : undefined,
    );
  }
  if (err instanceof Error) return err;
  return new Error(
    typeof err === 'string' ? err : `Failed to sign ${capability} with the ${provider} wallet.`,
  );
}

// ── Public signing boundary ─────────────────────────────────────────────────────

/**
 * Signs a built transaction envelope and returns the signed XDR. Fails closed for providers
 * without the `transaction` capability and for a non-canonical network.
 */
export async function signTransactionWithWallet(
  provider: WalletProvider,
  unsignedXdr: string,
  options: WalletSignOptions,
): Promise<string> {
  assertWalletCapability(provider, 'transaction');
  const networkPassphrase = assertCanonicalNetworkPassphrase(options.networkPassphrase);

  // web3auth signs locally with the derived in-memory keypair.
  if (provider === 'web3auth') {
    const { signTransactionWithWeb3Auth } = await import('../web3auth');
    const signed = signTransactionWithWeb3Auth(unsignedXdr, networkPassphrase);
    if (!signed) throw new Error('The social-login wallet returned an empty signature.');
    return signed;
  }

  // Ledger keeps its existing direct WebUSB/WebBluetooth adapter (preserved as-is).
  if (provider === 'ledger') {
    const signed = await signTransactionWithLedger(unsignedXdr, networkPassphrase);
    if (!signed) throw new Error('Ledger returned an empty signed transaction.');
    return signed;
  }

  if (provider !== 'freighter' && provider !== 'albedo') {
    throw new UnsupportedWalletCapabilityError(provider, 'transaction');
  }
  try {
    const kit = await selectKitWallet(provider);
    const { signedTxXdr } = await kit.signTransaction(unsignedXdr, {
      networkPassphrase,
      address: options.address,
    });
    if (!signedTxXdr) throw new Error(`${provider} returned an empty signed transaction.`);
    return signedTxXdr;
  } catch (err) {
    throw normalizeSigningError(provider, 'transaction', err);
  }
}

/**
 * Signs a Soroban authorization entry (SEP-43 `signAuthEntry`) and returns the signed entry
 * XDR. Fails closed for providers without the `authEntry` capability.
 */
export async function signAuthEntryWithWallet(
  provider: WalletProvider,
  authEntryXdr: string,
  options: WalletSignOptions,
): Promise<string> {
  assertWalletCapability(provider, 'authEntry');
  const networkPassphrase = assertCanonicalNetworkPassphrase(options.networkPassphrase);

  try {
    const kit = await selectKitWallet(provider as KitProvider);
    const { signedAuthEntry } = await kit.signAuthEntry(authEntryXdr, {
      networkPassphrase,
      address: options.address,
    });
    if (!signedAuthEntry) throw new Error(`${provider} returned an empty signed auth entry.`);
    return signedAuthEntry;
  } catch (err) {
    throw normalizeSigningError(provider, 'authEntry', err);
  }
}

/** Result of a SEP-53 message signature. */
export interface WalletMessageSignature {
  signedMessage: string;
  signerAddress?: string;
}

/**
 * Signs an arbitrary message (SEP-53 `signMessage`). Fails closed for providers without the
 * `message` capability — this is what gates the sign-to-derive terms-encryption flow, which
 * today only Freighter can perform.
 */
export async function signMessageWithWallet(
  provider: WalletProvider,
  message: string,
  options: WalletSignOptions,
): Promise<WalletMessageSignature> {
  assertWalletCapability(provider, 'message');
  const networkPassphrase = assertCanonicalNetworkPassphrase(options.networkPassphrase);

  if (provider === 'albedo') {
    const { default: albedo } = await import('@albedo-link/intent');
    const result = await albedo.signMessage({ message, pubkey: options.address });
    if (!result || result.pubkey !== options.address || !/^[a-fA-F0-9]{128}$/.test(result.message_signature)) {
      throw new Error('Albedo returned an invalid message signature or a different account.');
    }
    return { signedMessage: Buffer.from(result.message_signature, 'hex').toString('base64'), signerAddress: result.pubkey };
  }

  try {
    const kit = await selectKitWallet(provider as KitProvider);
    const { signedMessage, signerAddress } = await kit.signMessage(message, {
      networkPassphrase,
      address: options.address,
    });
    if (!signedMessage) throw new Error(`${provider} returned an empty message signature.`);
    return { signedMessage, signerAddress };
  } catch (err) {
    throw normalizeSigningError(provider, 'message', err);
  }
}

/** @internal test helper — clears the memoised kit so a fresh one can be initialised. */
export function __resetCapabilityAdapterForTests(): void {
  kitPromise = null;
  for (const key of Object.keys(kitWalletIds) as KitProvider[]) {
    delete kitWalletIds[key];
  }
}
