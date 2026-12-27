/**
 * Funding prerequisite guidance for Payment Pacts on Stellar Testnet.
 *
 * This module is intentionally framework-free so the UI and tests share one
 * contract. It mirrors the settlement package rules (PACT-032 exact-amount
 * funding, PACT-031 escrow binding): a pact can only be funded after the
 * accepted policy allows the network and asset, the buyer wallet is valid, and
 * the recipient can receive the asset.
 *
 * No secret key is ever accepted or stored here. Only public Stellar addresses
 * (G...) are valid inputs.
 */
import { isStellarAddress } from '../../lib/stellar';

export type NetworkName = 'testnet' | 'futurenet' | 'mainnet' | 'custom';

export interface AssetRef {
  readonly code: string;
  readonly issuer: string | null;
}

export interface RecipientAccountState {
  readonly status: 'ready' | 'missing' | 'missing_trustline';
  /** Address that was actually checked; stale results are ignored. */
  readonly checkedAddress: string;
  readonly detail: string;
}

export type CheckStatus = 'pass' | 'action_required' | 'blocked';

export interface FundingCheck {
  readonly id: 'network' | 'asset' | 'wallet' | 'recipient';
  readonly label: string;
  readonly status: CheckStatus;
  readonly detail: string;
}

export interface FundingPrerequisiteInput {
  /** Connected wallet public address, or null when disconnected. */
  readonly walletAddress: string | null;
  /** Connected network name, or null when the wallet is disconnected. */
  readonly network: string | null;
  /** Asset selected for the pact. */
  readonly asset: AssetRef | null;
  /** Asset keys allow-listed by the accepted policy. Defaults to the testnet launch policy. */
  readonly allowedAssets?: readonly string[];
  /** Recipient (seller) public address entered by the user. */
  readonly recipientAddress: string;
  /** Result of the live recipient readiness check, if one has run. */
  readonly recipientAccount?: RecipientAccountState | null;
}

export interface FundingPrerequisiteReport {
  readonly checks: readonly FundingCheck[];
  readonly ready: boolean;
  readonly blockingReasons: readonly string[];
}

/** The connected wallet network required for Payment Pacts today. */
export const SUPPORTED_NETWORK: NetworkName = 'testnet';

/** Network shown to users in the funding guide. */
export const SUPPORTED_NETWORK_LABEL = 'Stellar Testnet';

/** Native lumen reference. `issuer: null` means the Stellar native asset. */
export const NATIVE_XLM: AssetRef = Object.freeze({ code: 'XLM', issuer: null });

/**
 * Launch policy allow-list. It matches packages/settlement DEFAULT_POLICY
 * (`supportedAssets: ['native']`) and is the only asset supported on Testnet
 * launch today.
 */
export const TESTNET_LAUNCH_SUPPORTED_ASSETS: readonly string[] = Object.freeze(['native']);

export const SUPPORTED_ASSET_LABEL = 'XLM (Stellar native asset)';

export const FRIENDBOT_BASE_URL = 'https://friendbot.stellar.org/';
export const HORIZON_TESTNET_URL = 'https://horizon-testnet.stellar.org';
export const TESTNET_FUNDING_AMOUNT_XLM = 10_000;

/**
 * Explicit product statement. Pactum has no fiat off-ramp integration, so the
 * guide must never imply that users can cash out to a bank account.
 */
export const FIAT_CASH_OUT_NOTICE =
  'Fiat cash-out is not supported. Pactum has no fiat off-ramp or bank withdrawal integration. Testnet XLM has no real-world value.';

const SECRET_KEY_RE = /^S[A-Z2-7]{55}$/;

/** True for a Stellar secret seed. Such values must never be pasted into the app. */
export function isSecretKey(value: string): boolean {
  return SECRET_KEY_RE.test(value.trim());
}

/** Canonical asset key, matching packages/settlement `assetKey`. */
export function assetKey(asset: AssetRef): string {
  const code = asset.code.trim().toUpperCase();
  const issuer = asset.issuer?.trim() ?? '';
  if (!issuer) {
    if (code !== 'XLM') {
      throw new Error(`${asset.code} needs an issuer address. Only XLM may omit an issuer.`);
    }
    return 'native';
  }
  if (!code) throw new Error('Asset code is required.');
  return `${code}:${issuer}`;
}

export function shortenAddress(address: string, start = 6, end = 4): string {
  if (!address || address.length <= start + end) return address;
  return `${address.slice(0, start)}...${address.slice(-end)}`;
}

/** Friendbot link for a public address. Returns null for invalid or secret input. */
export function friendbotUrl(address: string): string | null {
  const trimmed = address.trim();
  if (!isStellarAddress(trimmed) || isSecretKey(trimmed)) return null;
  return `${FRIENDBOT_BASE_URL}?addr=${encodeURIComponent(trimmed)}`;
}

/** Stellar Expert account link for a public address. Returns null for invalid input. */
export function explorerAccountUrl(address: string): string | null {
  const trimmed = address.trim();
  if (!isStellarAddress(trimmed) || isSecretKey(trimmed)) return null;
  return `https://stellar.expert/explorer/testnet/account/${encodeURIComponent(trimmed)}`;
}

function secretKeyDetail(): string {
  return 'This looks like a secret key. Never paste a secret key into Pactum. Use only your public address that starts with G.';
}

/**
 * Assesses whether the user has met the documented prerequisites to fund a
 * Payment Pact. Fails closed: an unchecked recipient or unsupported asset is
 * never reported as ready.
 */
export function assessFundingPrerequisites(
  input: FundingPrerequisiteInput,
): FundingPrerequisiteReport {
  const checks: FundingCheck[] = [];
  const allowedAssets = input.allowedAssets ?? TESTNET_LAUNCH_SUPPORTED_ASSETS;

  // Network
  const network = input.network?.trim().toLowerCase() ?? '';
  if (!input.walletAddress) {
    checks.push({
      id: 'network',
      label: 'Network',
      status: 'action_required',
      detail: `Connect a wallet on ${SUPPORTED_NETWORK_LABEL} to confirm the network.`,
    });
  } else if (network !== SUPPORTED_NETWORK) {
    checks.push({
      id: 'network',
      label: 'Network',
      status: 'blocked',
      detail: `Only ${SUPPORTED_NETWORK_LABEL} is supported for Payment Pacts today. Switch your wallet network and try again.`,
    });
  } else {
    checks.push({
      id: 'network',
      label: 'Network',
      status: 'pass',
      detail: `${SUPPORTED_NETWORK_LABEL} is the supported network.`,
    });
  }

  // Asset
  if (!input.asset) {
    checks.push({
      id: 'asset',
      label: 'Supported asset',
      status: 'blocked',
      detail: 'No asset is selected. The testnet launch policy supports XLM (native).',
    });
  } else {
    let key: string | null = null;
    try {
      key = assetKey(input.asset);
    } catch (error) {
      checks.push({
        id: 'asset',
        label: 'Supported asset',
        status: 'blocked',
        detail: error instanceof Error ? error.message : 'The asset reference is invalid.',
      });
    }
    if (key !== null) {
      if (!allowedAssets.includes(key)) {
        checks.push({
          id: 'asset',
          label: 'Supported asset',
          status: 'blocked',
          detail: `Asset ${key} is not allow-listed by the accepted policy. Testnet launch supports only native XLM. Issued assets need an explicit policy allow-list entry and a recipient trustline.`,
        });
      } else if (key === 'native') {
        checks.push({
          id: 'asset',
          label: 'Supported asset',
          status: 'pass',
          detail: 'XLM (Stellar native asset) is allow-listed by the testnet launch policy.',
        });
      } else {
        checks.push({
          id: 'asset',
          label: 'Supported asset',
          status: 'pass',
          detail: `Asset ${key} is allow-listed by the accepted policy. The recipient must hold a trustline for it.`,
        });
      }
    }
  }

  // Wallet
  const wallet = input.walletAddress?.trim() ?? '';
  if (!wallet) {
    checks.push({
      id: 'wallet',
      label: 'Buyer wallet',
      status: 'action_required',
      detail: 'Connect a Stellar wallet. Use your public address only and never enter a secret key.',
    });
  } else if (isSecretKey(wallet)) {
    checks.push({
      id: 'wallet',
      label: 'Buyer wallet',
      status: 'blocked',
      detail: secretKeyDetail(),
    });
  } else if (!isStellarAddress(wallet)) {
    checks.push({
      id: 'wallet',
      label: 'Buyer wallet',
      status: 'blocked',
      detail: 'The connected wallet address is not a valid Stellar public address.',
    });
  } else {
    checks.push({
      id: 'wallet',
      label: 'Buyer wallet',
      status: 'pass',
      detail: `Connected public address ${shortenAddress(wallet)} can sign the funding transaction.`,
    });
  }

  // Recipient readiness
  const recipient = input.recipientAddress.trim();
  if (!recipient) {
    checks.push({
      id: 'recipient',
      label: 'Recipient readiness',
      status: 'action_required',
      detail: 'Enter the recipient (seller) public address that starts with G, then run the readiness check.',
    });
  } else if (isSecretKey(recipient)) {
    checks.push({
      id: 'recipient',
      label: 'Recipient readiness',
      status: 'blocked',
      detail: secretKeyDetail(),
    });
  } else if (!isStellarAddress(recipient)) {
    checks.push({
      id: 'recipient',
      label: 'Recipient readiness',
      status: 'blocked',
      detail: 'The recipient address is not a valid Stellar public address. It must be 56 characters and start with G.',
    });
  } else if (wallet && recipient.toUpperCase() === wallet.toUpperCase()) {
    checks.push({
      id: 'recipient',
      label: 'Recipient readiness',
      status: 'blocked',
      detail: 'The recipient address must be different from the buyer wallet address.',
    });
  } else {
    const state = input.recipientAccount;
    if (!state || state.checkedAddress.trim().toUpperCase() !== recipient.toUpperCase()) {
      checks.push({
        id: 'recipient',
        label: 'Recipient readiness',
        status: 'action_required',
        detail: 'The address format is valid. Run the readiness check to confirm the recipient account can receive the asset on Testnet.',
      });
    } else if (state.status === 'ready') {
      checks.push({
        id: 'recipient',
        label: 'Recipient readiness',
        status: 'pass',
        detail: state.detail,
      });
    } else if (state.status === 'missing_trustline') {
      checks.push({
        id: 'recipient',
        label: 'Recipient readiness',
        status: 'blocked',
        detail: state.detail,
      });
    } else {
      checks.push({
        id: 'recipient',
        label: 'Recipient readiness',
        status: 'action_required',
        detail: state.detail,
      });
    }
  }

  const blockingReasons = checks
    .filter((check) => check.status === 'blocked')
    .map((check) => check.detail);

  return {
    checks,
    ready: checks.every((check) => check.status === 'pass'),
    blockingReasons,
  };
}

interface HorizonAccountResponse {
  balances?: Array<{
    asset_type?: string;
    asset_code?: string;
    asset_issuer?: string;
    balance?: string;
  }>;
}

/**
 * Live recipient readiness check against Stellar Testnet Horizon.
 *
 * - A missing account (404) is reported as `missing`, not thrown.
 * - A network or Horizon error is thrown so the UI can show an explicit error
 *   state with a retry.
 * - Issued assets also require a matching trustline on the recipient account.
 */
export async function checkRecipientReadiness(
  address: string,
  asset: AssetRef,
  options: { fetcher?: typeof fetch; horizonUrl?: string } = {},
): Promise<RecipientAccountState> {
  const trimmed = address.trim();
  if (isSecretKey(trimmed)) {
    throw new Error('Never enter a secret key. Use the recipient public address that starts with G.');
  }
  if (!isStellarAddress(trimmed)) {
    throw new Error('Enter a valid Stellar public address that starts with G.');
  }

  const fetcher = options.fetcher ?? fetch;
  const horizonUrl = (options.horizonUrl ?? HORIZON_TESTNET_URL).replace(/\/+$/, '');
  const response = await fetcher(`${horizonUrl}/accounts/${encodeURIComponent(trimmed)}`, {
    headers: { Accept: 'application/json' },
  });

  if (response.status === 404) {
    return {
      status: 'missing',
      checkedAddress: trimmed,
      detail: `Recipient account ${shortenAddress(trimmed)} is not active on ${SUPPORTED_NETWORK_LABEL} yet. Ask the recipient to fund their account with Testnet XLM via Friendbot, then check again.`,
    };
  }
  if (!response.ok) {
    throw new Error(`Stellar Horizon returned ${response.status} ${response.statusText}. Try again.`);
  }

  const account = (await response.json()) as HorizonAccountResponse;
  const key = assetKey(asset);
  if (key === 'native') {
    return {
      status: 'ready',
      checkedAddress: trimmed,
      detail: `Recipient account ${shortenAddress(trimmed)} is active on ${SUPPORTED_NETWORK_LABEL} and can receive XLM.`,
    };
  }

  const code = asset.code.trim().toUpperCase();
  const issuer = asset.issuer?.trim() ?? '';
  const hasTrustline = (account.balances ?? []).some(
    (entry) =>
      entry.asset_type !== 'native' &&
      (entry.asset_code ?? '').toUpperCase() === code &&
      (entry.asset_issuer ?? '') === issuer,
  );
  if (!hasTrustline) {
    return {
      status: 'missing_trustline',
      checkedAddress: trimmed,
      detail: `Recipient account is active but has no trustline for ${key}. The recipient must add a trustline before this asset can be released to them.`,
    };
  }
  return {
    status: 'ready',
    checkedAddress: trimmed,
    detail: `Recipient account ${shortenAddress(trimmed)} is active and holds the required trustline for ${key}.`,
  };
}
