import { Address, rpc, xdr } from '@stellar/stellar-sdk';
import {
  WalletReadinessError,
  evaluateReadiness,
  type AccountBalance,
  type AccountSnapshot,
  type ReadinessIssue,
  type ReadinessPolicy,
  type ReadinessRequest,
  type ReadinessResult,
  type WalletAsset,
  type WalletNetwork,
} from '../../../packages/wallet/src/index.ts';

export { WalletReadinessError };

const DEFAULT_HORIZON_URL =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_HORIZON_URL) ||
  'https://horizon-testnet.stellar.org';
const DEFAULT_RPC_URL =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SOROBAN_RPC_URL) ||
  'https://soroban-testnet.stellar.org';
const BASE_UNITS_PER_ASSET = 10_000_000n; // 7 decimal places on Stellar

export interface HorizonBalanceRecord {
  readonly asset_type?: string;
  readonly balance?: string;
  readonly asset_code?: string;
  readonly asset_issuer?: string;
  readonly limit?: string;
  readonly is_authorized?: boolean;
  readonly is_frozen?: boolean;
  readonly liquidity_pool_id?: string;
}

export interface HorizonAccountRecord {
  readonly id?: string;
  readonly account_id?: string;
  readonly balances?: readonly HorizonBalanceRecord[];
  readonly subentry_count?: number;
  readonly num_sponsoring?: number;
  readonly num_sponsored?: number;
}

/**
 * Converts a Stellar decimal amount string ("10.0000000") into exact base
 * units without floating point rounding.
 */
export function parseStellarAmountToBaseUnits(amount: string): bigint {
  const trimmed = amount.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid Stellar amount: ${amount}`);
  }
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [wholePart = '0', fractionPart = ''] = unsigned.split('.');
  if (fractionPart.length > 7 && /[1-9]/.test(fractionPart.slice(7))) {
    throw new Error(`Stellar amount has more than 7 decimal places: ${amount}`);
  }
  const fraction = fractionPart.slice(0, 7).padEnd(7, '0');
  const units = BigInt(wholePart || '0') * BASE_UNITS_PER_ASSET + BigInt(fraction || '0');
  return negative ? -units : units;
}

function optionalBaseUnits(value: string | undefined, label: string): bigint | undefined {
  if (value === undefined) return undefined;
  try {
    return parseStellarAmountToBaseUnits(value);
  } catch {
    throw new WalletReadinessError([
      lookupIssue(`Horizon returned an invalid ${label} amount.`),
    ]);
  }
}

/**
 * Converts a Horizon account record into the package's deterministic account
 * snapshot. Unsupported balance types (for example liquidity pool shares) are
 * skipped rather than guessed.
 */
export function parseHorizonAccountSnapshot(
  address: string,
  payload: HorizonAccountRecord,
  loadedAt: number = Date.now(),
): AccountSnapshot {
  const balances: AccountBalance[] = [];
  for (const entry of payload.balances ?? []) {
    if (!entry.balance) continue;
    if (entry.asset_type === 'native') {
      balances.push({
        asset: { kind: 'native', code: 'XLM', issuer: null },
        balance: parseStellarAmountToBaseUnits(entry.balance),
      });
      continue;
    }
    if (
      (entry.asset_type === 'credit_alphanum4' ||
        entry.asset_type === 'credit_alphanum12' ||
        (!entry.asset_type && entry.asset_code && entry.asset_issuer)) &&
      entry.asset_code &&
      entry.asset_issuer
    ) {
      balances.push({
        asset: {
          kind: 'credit',
          code: entry.asset_code,
          issuer: entry.asset_issuer,
        },
        balance: parseStellarAmountToBaseUnits(entry.balance),
        limit: optionalBaseUnits(entry.limit, 'trustline limit'),
        // Fail closed: only an explicit authorization flag is accepted.
        authorized: entry.is_authorized === true,
        frozen: entry.is_frozen === true,
      });
    }
  }

  return {
    address: payload.account_id ?? payload.id ?? address,
    kind: 'G',
    exists: true,
    balances,
    subentryCount: payload.subentry_count ?? 0,
    numSponsoring: payload.num_sponsoring ?? 0,
    numSponsored: payload.num_sponsored ?? 0,
    loadedAt,
  };
}

function lookupIssue(message: string, details: Record<string, string | number | boolean | null> = {}): ReadinessIssue {
  return {
    code: 'ACCOUNT_LOOKUP_FAILED',
    field: 'snapshot',
    message,
    action: 'REFRESH_ACCOUNT',
    guidance: 'Check the network connection and refresh the account state before signing.',
    details: Object.freeze({ ...details }),
  };
}

export interface FetchAccountSnapshotOptions {
  readonly horizonUrl?: string;
  readonly rpcUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: number;
  /** Injected contract-account existence lookup for offline/deterministic callers. */
  readonly contractExists?: (address: string) => boolean | Promise<boolean>;
}

async function fetchHorizonSnapshot(
  address: string,
  options: FetchAccountSnapshotOptions,
): Promise<AccountSnapshot> {
  const horizonUrl = (options.horizonUrl ?? DEFAULT_HORIZON_URL).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now();
  let response: Response;
  try {
    response = await fetchImpl(`${horizonUrl}/accounts/${encodeURIComponent(address)}`, {
      headers: { Accept: 'application/json' },
    });
  } catch {
    throw new WalletReadinessError([lookupIssue('Could not reach Horizon to load the account.')]);
  }

  if (response.status === 404) {
    return {
      address,
      kind: 'G',
      exists: false,
      balances: [],
      subentryCount: 0,
      numSponsoring: 0,
      numSponsored: 0,
      loadedAt: now,
    };
  }
  if (!response.ok) {
    throw new WalletReadinessError([
      lookupIssue('Horizon account lookup failed.', { status: response.status }),
    ]);
  }
  let payload: HorizonAccountRecord;
  try {
    payload = (await response.json()) as HorizonAccountRecord;
  } catch {
    throw new WalletReadinessError([lookupIssue('Horizon returned unreadable account data.')]);
  }
  return parseHorizonAccountSnapshot(address, payload, now);
}

async function fetchContractSnapshot(
  address: string,
  options: FetchAccountSnapshotOptions,
): Promise<AccountSnapshot> {
  const now = options.now ?? Date.now();
  if (options.contractExists) {
    const exists = await options.contractExists(address);
    return { address, kind: 'C', exists: Boolean(exists), balances: [], loadedAt: now };
  }

  try {
    const server = new rpc.Server((options.rpcUrl ?? DEFAULT_RPC_URL), { allowHttp: true });
    const ledgerKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: Address.fromString(address).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
      }),
    );
    const response = await server.getLedgerEntries(ledgerKey);
    return {
      address,
      kind: 'C',
      exists: response.entries.length > 0,
      balances: [],
      loadedAt: now,
    };
  } catch {
    throw new WalletReadinessError([
      lookupIssue('Could not look up the recipient contract account on Soroban RPC.', {
        address,
      }),
    ]);
  }
}

/**
 * Loads an account snapshot for a G account from Horizon or a C contract
 * account from Soroban RPC (or the injected contractExists callback).
 */
export async function fetchAccountSnapshot(
  address: string,
  options: FetchAccountSnapshotOptions = {},
): Promise<AccountSnapshot> {
  if (/^C[A-Z2-7]{55}$/.test(address)) {
    return fetchContractSnapshot(address, options);
  }
  if (/^G[A-Z2-7]{55}$/.test(address)) {
    return fetchHorizonSnapshot(address, options);
  }
  throw new WalletReadinessError([
    lookupIssue('The account address is not a valid Stellar G or C address.', { address }),
  ]);
}

export interface PaymentReadinessParams {
  readonly network: WalletNetwork | string;
  readonly asset: WalletAsset;
  readonly amount: bigint;
  readonly sourceAddress: string;
  readonly recipientAddress: string;
  readonly feeStroops?: bigint;
  readonly policy?: ReadinessPolicy;
  readonly now?: number;
  readonly sourceSnapshot?: AccountSnapshot;
  readonly recipientSnapshot?: AccountSnapshot;
  readonly horizonUrl?: string;
  readonly rpcUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly contractExists?: (address: string) => boolean | Promise<boolean>;
}

/** Optional readiness input accepted by Soroban submission helpers. */
export type WalletReadinessCheckInput = Omit<
  PaymentReadinessParams,
  'sourceAddress' | 'feeStroops'
> & {
  readonly feeStroops?: bigint;
};

function requestFromParams(
  params: PaymentReadinessParams,
  source: AccountSnapshot,
  recipient: AccountSnapshot,
): ReadinessRequest {
  return {
    network: params.network,
    asset: params.asset,
    amount: params.amount,
    source,
    recipient,
    feeStroops: params.feeStroops,
    policy: params.policy,
    now: params.now,
  };
}

/**
 * Loads missing snapshots and returns the readiness evaluation without
 * throwing for expected funding/trustline blockers.
 */
export async function preflightPaymentReadiness(
  params: PaymentReadinessParams,
): Promise<ReadinessResult> {
  const snapshotOptions: FetchAccountSnapshotOptions = {
    horizonUrl: params.horizonUrl,
    rpcUrl: params.rpcUrl,
    fetchImpl: params.fetchImpl,
    now: params.now,
    contractExists: params.contractExists,
  };
  const [source, recipient] = await Promise.all([
    params.sourceSnapshot ?? fetchAccountSnapshot(params.sourceAddress, snapshotOptions),
    params.recipientSnapshot ?? fetchAccountSnapshot(params.recipientAddress, snapshotOptions),
  ]);
  return evaluateReadiness(requestFromParams(params, source, recipient));
}

/**
 * Same as preflightPaymentReadiness, but throws WalletReadinessError when any
 * blocker exists. Signing paths call this to fail closed before prompting.
 */
export async function assertPaymentReadiness(
  params: PaymentReadinessParams,
): Promise<ReadinessResult> {
  const result = await preflightPaymentReadiness(params);
  if (!result.ready) {
    throw new WalletReadinessError(result.blockers);
  }
  return result;
}
