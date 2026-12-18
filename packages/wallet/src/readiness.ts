/**
 * Fail-closed funding and receiving readiness checks for Stellar payments.
 *
 * This module works only with injected account snapshots and a deterministic
 * request. It never calls a wallet, RPC, or Horizon endpoint. The frontend
 * loader in `frontend/src/lib/walletReadiness.ts` supplies live snapshots; tests
 * supply deterministic Stellar testnet fixtures.
 *
 * Core rules:
 * - network and asset must be supported by the accepted policy;
 * - native XLM must cover the send amount, fee, and the source reserve;
 * - credit assets need authorized source and recipient trustlines;
 * - G recipients must exist and have the right trustline;
 * - C recipients need a deployed contract account and no trustline;
 * - a C account cannot be used as the transaction source;
 * - stale or mismatched account snapshots fail closed.
 */

export type WalletNetwork = 'testnet' | 'futurenet' | 'public' | 'standalone';
export type AccountKind = 'G' | 'C';

export interface NativeAsset {
  readonly kind: 'native';
  readonly code: 'XLM';
  readonly issuer: null;
  /** Optional Stellar Asset Contract id when the asset is addressed as a contract. */
  readonly contractId?: string;
}

export interface CreditAsset {
  readonly kind: 'credit';
  readonly code: string;
  readonly issuer: string;
  /** Optional Stellar Asset Contract id when supplied by the asset manifest. */
  readonly contractId?: string;
}

export interface ContractAsset {
  readonly kind: 'contract';
  readonly contractId: string;
}

export type WalletAsset = NativeAsset | CreditAsset | ContractAsset;

export interface AccountBalance {
  readonly asset: WalletAsset;
  readonly balance: bigint;
  /** Trustline limit (credit assets only). */
  readonly limit?: bigint;
  /** Trustline authorization state (credit assets only). */
  readonly authorized?: boolean;
  /** True when the issuer froze the trustline. */
  readonly frozen?: boolean;
}

export interface AccountSnapshot {
  readonly address: string;
  readonly kind: AccountKind;
  /** For G: funded account exists. For C: contract account is deployed/initialized. */
  readonly exists: boolean;
  readonly balances: readonly AccountBalance[];
  readonly subentryCount?: number;
  readonly numSponsoring?: number;
  readonly numSponsored?: number;
  /** Milliseconds since epoch when this snapshot was loaded (optional, checked for staleness). */
  readonly loadedAt?: number;
}

export interface ReadinessPolicy {
  readonly supportedNetworks?: readonly string[];
  readonly supportedAssets?: readonly string[];
  /** Canonical issuer by asset code, e.g. `{ USDC: 'G...' }`. */
  readonly canonicalIssuers?: Readonly<Record<string, string>>;
  /** Canonical Stellar Asset Contract id by asset key, e.g. `{ 'USDC:G...': 'C...' }`. */
  readonly canonicalContracts?: Readonly<Record<string, string>>;
  readonly baseReserveStroops?: bigint;
  readonly maxSnapshotAgeMs?: number;
}

export interface ReadinessRequest {
  readonly network: WalletNetwork | string;
  readonly asset: WalletAsset;
  /** Amount in the asset's base units (stroops for XLM). */
  readonly amount: bigint;
  readonly source: AccountSnapshot;
  readonly recipient: AccountSnapshot;
  /** Network fee in stroops. Defaults to 0n when the caller has no fee estimate yet. */
  readonly feeStroops?: bigint;
  readonly policy?: ReadinessPolicy;
  /** Fixes "now" for deterministic staleness checks. Defaults to Date.now(). */
  readonly now?: number;
}

export type ReadinessIssueCode =
  | 'UNSUPPORTED_NETWORK'
  | 'UNSUPPORTED_ASSET'
  | 'INVALID_ASSET'
  | 'INVALID_AMOUNT'
  | 'SNAPSHOT_MISMATCH'
  | 'STALE_ACCOUNT_SNAPSHOT'
  | 'ACCOUNT_LOOKUP_FAILED'
  | 'SOURCE_ACCOUNT_MISSING'
  | 'SOURCE_ACCOUNT_KIND_UNSUPPORTED'
  | 'INSUFFICIENT_BALANCE'
  | 'INSUFFICIENT_FEE_RESERVE'
  | 'SOURCE_TRUSTLINE_MISSING'
  | 'SOURCE_TRUSTLINE_UNAUTHORIZED'
  | 'RECIPIENT_ACCOUNT_MISSING'
  | 'RECIPIENT_CONTRACT_MISSING'
  | 'RECIPIENT_TRUSTLINE_MISSING'
  | 'RECIPIENT_TRUSTLINE_UNAUTHORIZED'
  | 'RECIPIENT_TRUSTLINE_LIMIT'
  | 'CONTRACT_ASSET_BALANCE_UNCHECKED';

export type CorrectiveAction =
  | 'SWITCH_NETWORK'
  | 'SELECT_CANONICAL_ASSET'
  | 'SET_VALID_AMOUNT'
  | 'REFRESH_ACCOUNT'
  | 'FUND_SOURCE'
  | 'USE_G_SOURCE'
  | 'TOP_UP_SOURCE'
  | 'ADD_TRUSTLINE'
  | 'AUTHORIZE_TRUSTLINE'
  | 'FUND_RECIPIENT'
  | 'DEPLOY_RECIPIENT_CONTRACT'
  | 'ASK_RECIPIENT_TRUSTLINE'
  | 'RAISE_TRUSTLINE_LIMIT'
  | 'RUN_SIMULATION';

export type ReadinessDetails = Readonly<Record<string, string | number | boolean | null>>;

export interface ReadinessIssue {
  readonly code: ReadinessIssueCode;
  readonly field: 'network' | 'asset' | 'amount' | 'source' | 'recipient' | 'snapshot';
  readonly message: string;
  readonly action: CorrectiveAction;
  readonly guidance: string;
  readonly details: ReadinessDetails;
}

export interface ReadinessResult {
  readonly ready: boolean;
  readonly network: string;
  readonly assetKey: string | null;
  readonly amount: string;
  readonly blockers: readonly ReadinessIssue[];
  readonly warnings: readonly ReadinessIssue[];
  readonly summary: string;
  readonly sourceReserveStroops: string | null;
  readonly sourceAvailableStroops: string | null;
}

export class WalletReadinessError extends Error {
  readonly code: ReadinessIssueCode;
  readonly issues: readonly ReadinessIssue[];

  constructor(issues: readonly ReadinessIssue[]) {
    const first = issues[0];
    super(first?.message ?? 'Wallet readiness check failed.');
    this.name = 'WalletReadinessError';
    this.code = first?.code ?? 'INVALID_ASSET';
    this.issues = Object.freeze([...issues]);
    Object.setPrototypeOf(this, WalletReadinessError.prototype);
  }

  toJSON(): {
    code: ReadinessIssueCode;
    message: string;
    issues: readonly ReadinessIssue[];
  } {
    return { code: this.code, message: this.message, issues: this.issues };
  }
}

const DEFAULT_SUPPORTED_NETWORKS: readonly string[] = ['testnet'];
const DEFAULT_SUPPORTED_ASSETS: readonly string[] = ['native'];
const DEFAULT_BASE_RESERVE_STROOPS = 5_000_000n; // 0.5 XLM
const DEFAULT_MAX_SNAPSHOT_AGE_MS = 60_000;

const G_ADDRESS = /^G[A-Z2-7]{55}$/;
const C_ADDRESS = /^C[A-Z2-7]{55}$/;
const ASSET_CODE = /^[A-Za-z0-9]{1,12}$/;

export function walletAssetKey(asset: WalletAsset): string {
  switch (asset.kind) {
    case 'native':
      return 'native';
    case 'credit':
      return `${asset.code}:${asset.issuer}`;
    case 'contract':
      return `contract:${asset.contractId}`;
  }
}

function assetDisplay(asset: WalletAsset): string {
  switch (asset.kind) {
    case 'native':
      return 'XLM';
    case 'credit':
      return `${asset.code} (issuer ${asset.issuer.slice(0, 6)}...)`;
    case 'contract':
      return `contract asset ${asset.contractId.slice(0, 6)}...`;
  }
}

function issue(
  code: ReadinessIssueCode,
  field: ReadinessIssue['field'],
  message: string,
  action: CorrectiveAction,
  guidance: string,
  details: ReadinessDetails = {},
): ReadinessIssue {
  return { code, field, message, action, guidance, details: Object.freeze({ ...details }) };
}

function accountKindOfAddress(address: string): AccountKind | null {
  if (G_ADDRESS.test(address)) return 'G';
  if (C_ADDRESS.test(address)) return 'C';
  return null;
}

function findBalance(
  balances: readonly AccountBalance[],
  assetKey: string,
): AccountBalance | undefined {
  return balances.find((entry) => {
    try {
      return walletAssetKey(entry.asset) === assetKey;
    } catch {
      return false;
    }
  });
}

function isTrustlineUsable(entry: AccountBalance | undefined): boolean {
  return Boolean(entry && entry.authorized === true && entry.frozen !== true);
}

function validateAsset(
  asset: WalletAsset,
  assetKey: string | null,
  policy: Required<Pick<ReadinessPolicy, 'supportedAssets'>> &
    Pick<ReadinessPolicy, 'canonicalIssuers' | 'canonicalContracts'>,
): ReadinessIssue[] {
  const issues: ReadinessIssue[] = [];

  if (asset.kind === 'native') {
    if (asset.code !== 'XLM' || asset.issuer !== null) {
      issues.push(
        issue(
          'INVALID_ASSET',
          'asset',
          'Native XLM must use code XLM and a null issuer.',
          'SELECT_CANONICAL_ASSET',
          'Select native XLM from the network asset manifest.',
        ),
      );
    }
    if (asset.contractId !== undefined && !C_ADDRESS.test(asset.contractId)) {
      issues.push(
        issue(
          'INVALID_ASSET',
          'asset',
          'The native asset contract id is not a valid Stellar contract address.',
          'SELECT_CANONICAL_ASSET',
          'Use the contract id from the canonical asset manifest or remove it.',
        ),
      );
    }
  } else if (asset.kind === 'credit') {
    if (!ASSET_CODE.test(asset.code)) {
      issues.push(
        issue(
          'INVALID_ASSET',
          'asset',
          'The credit asset code must be 1-12 alphanumeric characters.',
          'SELECT_CANONICAL_ASSET',
          'Use the canonical asset code from the issuer manifest.',
          { code: asset.code },
        ),
      );
    }
    if (!G_ADDRESS.test(asset.issuer)) {
      issues.push(
        issue(
          'INVALID_ASSET',
          'asset',
          'The credit asset issuer is not a valid Stellar G address.',
          'SELECT_CANONICAL_ASSET',
          'Use the issuer address from the canonical asset manifest.',
        ),
      );
    }
    if (asset.contractId !== undefined && !C_ADDRESS.test(asset.contractId)) {
      issues.push(
        issue(
          'INVALID_ASSET',
          'asset',
          'The asset contract id is not a valid Stellar contract address.',
          'SELECT_CANONICAL_ASSET',
          'Use the contract id from the canonical asset manifest or remove it.',
        ),
      );
    }
  } else if (asset.kind === 'contract') {
    if (!C_ADDRESS.test(asset.contractId)) {
      issues.push(
        issue(
          'INVALID_ASSET',
          'asset',
          'The contract asset id is not a valid Stellar C address.',
          'SELECT_CANONICAL_ASSET',
          'Use the contract id from the canonical asset manifest.',
        ),
      );
    }
  } else {
    issues.push(
      issue(
        'INVALID_ASSET',
        'asset',
        'The selected asset type is not supported.',
        'SELECT_CANONICAL_ASSET',
        'Select an asset from the canonical network manifest.',
      ),
    );
  }

  if (assetKey && !policy.supportedAssets.includes(assetKey)) {
    issues.push(
      issue(
        'UNSUPPORTED_ASSET',
        'asset',
        `Asset ${assetKey} is not allowed by the accepted asset policy.`,
        'SELECT_CANONICAL_ASSET',
        `Select one of the supported assets: ${policy.supportedAssets.join(', ')}.`,
        { asset: assetKey },
      ),
    );
  }

  if (assetKey && asset.kind === 'credit') {
    const canonicalIssuer = policy.canonicalIssuers?.[asset.code];
    if (canonicalIssuer && canonicalIssuer !== asset.issuer) {
      issues.push(
        issue(
          'UNSUPPORTED_ASSET',
          'asset',
          `Asset ${asset.code} uses an issuer that does not match the canonical manifest.`,
          'SELECT_CANONICAL_ASSET',
          `Use the canonical issuer for ${asset.code} or update the manifest through change approval.`,
          { asset: assetKey },
        ),
      );
    }
  }

  if (assetKey) {
    const canonicalContract = policy.canonicalContracts?.[assetKey];
    const selectedContract =
      asset.kind === 'contract'
        ? asset.contractId
        : asset.kind === 'native' || asset.kind === 'credit'
          ? asset.contractId
          : undefined;
    if (canonicalContract && selectedContract !== canonicalContract) {
      issues.push(
        issue(
          'UNSUPPORTED_ASSET',
          'asset',
          `The selected contract for ${assetKey} does not match the canonical contract.`,
          'SELECT_CANONICAL_ASSET',
          'Use the canonical asset contract from the network manifest, or re-approve a manifest change.',
          { asset: assetKey },
        ),
      );
    }
  }

  return issues;
}

function validateSnapshot(
  snapshot: AccountSnapshot,
  role: 'source' | 'recipient',
  now: number,
  maxAgeMs: number,
): ReadinessIssue[] {
  const issues: ReadinessIssue[] = [];
  const addressKind = accountKindOfAddress(snapshot.address);
  if (!addressKind || addressKind !== snapshot.kind) {
    issues.push(
      issue(
        'SNAPSHOT_MISMATCH',
        'snapshot',
        `The ${role} snapshot account kind does not match its Stellar address.`,
        'REFRESH_ACCOUNT',
        `Reload the ${role} account and check that G and C accounts are not mixed.`,
        { role, address: snapshot.address, kind: snapshot.kind },
      ),
    );
  }
  if (
    snapshot.loadedAt !== undefined &&
    now - snapshot.loadedAt > maxAgeMs
  ) {
    issues.push(
      issue(
        'STALE_ACCOUNT_SNAPSHOT',
        'snapshot',
        `The ${role} account snapshot is stale.`,
        'REFRESH_ACCOUNT',
        `Refresh the ${role} balance and trustline state from the network before signing.`,
        { role, ageMs: now - snapshot.loadedAt, maxAgeMs },
      ),
    );
  }
  return issues;
}

function sourceReserveStroops(snapshot: AccountSnapshot, baseReserve: bigint): bigint {
  const entries = BigInt(Math.max(0, snapshot.subentryCount ?? 0));
  const sponsoring = BigInt(Math.max(0, snapshot.numSponsoring ?? 0));
  const sponsored = BigInt(Math.max(0, snapshot.numSponsored ?? 0));
  const units = 2n + entries + sponsoring - sponsored;
  return units > 0n ? units * baseReserve : 0n;
}

/**
 * Evaluates all readiness rules and returns every blocker with a corrective
 * action. It never throws for an expected validation failure.
 */
export function evaluateReadiness(request: ReadinessRequest): ReadinessResult {
  const policy = request.policy ?? {};
  const supportedNetworks = policy.supportedNetworks ?? DEFAULT_SUPPORTED_NETWORKS;
  const supportedAssets = policy.supportedAssets ?? DEFAULT_SUPPORTED_ASSETS;
  const baseReserve = policy.baseReserveStroops ?? DEFAULT_BASE_RESERVE_STROOPS;
  const maxSnapshotAgeMs = policy.maxSnapshotAgeMs ?? DEFAULT_MAX_SNAPSHOT_AGE_MS;
  const now = request.now ?? Date.now();
  const feeStroops = request.feeStroops ?? 0n;

  const blockers: ReadinessIssue[] = [];
  const warnings: ReadinessIssue[] = [];
  const network = String(request.network).trim().toLowerCase();

  if (!supportedNetworks.map((entry) => entry.toLowerCase()).includes(network)) {
    blockers.push(
      issue(
        'UNSUPPORTED_NETWORK',
        'network',
        `Network "${network}" is not supported for this payment.`,
        'SWITCH_NETWORK',
        `Switch the wallet to one of the supported networks: ${supportedNetworks.join(', ')}.`,
        { network },
      ),
    );
  }

  const amountValid = request.amount > 0n;
  if (!amountValid) {
    blockers.push(
      issue(
        'INVALID_AMOUNT',
        'amount',
        'The payment amount must be greater than zero.',
        'SET_VALID_AMOUNT',
        'Enter a positive amount in the asset base units before signing.',
        { amount: request.amount.toString() },
      ),
    );
  }

  const feeValid = feeStroops >= 0n;
  if (!feeValid) {
    blockers.push(
      issue(
        'INVALID_AMOUNT',
        'amount',
        'The network fee cannot be negative.',
        'SET_VALID_AMOUNT',
        'Recompute the network fee from the prepared transaction.',
        { feeStroops: feeStroops.toString() },
      ),
    );
  }

  let assetKey: string | null = null;
  try {
    assetKey = walletAssetKey(request.asset);
  } catch {
    assetKey = null;
  }

  const assetIssues = validateAsset(request.asset, assetKey, {
    supportedAssets: [...supportedAssets],
    canonicalIssuers: policy.canonicalIssuers,
    canonicalContracts: policy.canonicalContracts,
  });
  blockers.push(...assetIssues);
  const assetUsable = assetIssues.length === 0 && assetKey !== null;

  blockers.push(...validateSnapshot(request.source, 'source', now, maxSnapshotAgeMs));
  blockers.push(...validateSnapshot(request.recipient, 'recipient', now, maxSnapshotAgeMs));

  let reserve: bigint | null = null;
  let available: bigint | null = null;

  if (request.source.kind !== 'G') {
    blockers.push(
      issue(
        'SOURCE_ACCOUNT_KIND_UNSUPPORTED',
        'source',
        'A C contract account cannot be the transaction source for wallet signing.',
        'USE_G_SOURCE',
        "Use the contract's G fee-sponsoring account as the transaction source and authorize the C account with Soroban auth.",
        { sourceKind: request.source.kind },
      ),
    );
  } else if (!request.source.exists) {
    blockers.push(
      issue(
        'SOURCE_ACCOUNT_MISSING',
        'source',
        'The source account is not funded on this network.',
        'FUND_SOURCE',
        'Fund the source account with XLM before signing, then refresh the account snapshot.',
        { address: request.source.address },
      ),
    );
  } else {
    reserve = sourceReserveStroops(request.source, baseReserve);
    const nativeEntry = findBalance(request.source.balances, 'native');
    const nativeBalance = nativeEntry?.balance ?? 0n;
    available = nativeBalance > reserve ? nativeBalance - reserve : 0n;

    if (amountValid && feeValid && assetUsable && request.asset.kind === 'native') {
      const required = request.amount + feeStroops;
      if (available < required) {
        blockers.push(
          issue(
            'INSUFFICIENT_BALANCE',
            'source',
            'The source account does not have enough XLM for the amount, fee, and reserve.',
            'TOP_UP_SOURCE',
            `Add at least ${(required - available).toString()} stroops of XLM to the source account, or reduce the amount.`,
            {
              asset: 'native',
              required: required.toString(),
              available: available.toString(),
              reserve: reserve.toString(),
              deficit: (required - available).toString(),
            },
          ),
        );
      }
    } else if (feeValid && available < feeStroops) {
      blockers.push(
        issue(
          'INSUFFICIENT_FEE_RESERVE',
          'source',
          'The source account does not have enough spendable XLM for the network fee after its reserve.',
          'TOP_UP_SOURCE',
          'Add XLM to the source account so it can pay the fee and keep its minimum reserve.',
          {
            feeStroops: feeStroops.toString(),
            available: available.toString(),
            reserve: reserve.toString(),
            deficit: (feeStroops - available).toString(),
          },
        ),
      );
    }

    if (amountValid && assetUsable && request.asset.kind === 'credit') {
      const isIssuer = request.asset.issuer === request.source.address;
      if (!isIssuer) {
        const sourceLine = findBalance(request.source.balances, assetKey!);
        if (!sourceLine) {
          blockers.push(
            issue(
              'SOURCE_TRUSTLINE_MISSING',
              'source',
              `The source account has no trustline for ${assetKey}.`,
              'ADD_TRUSTLINE',
              `Add a trustline for ${assetKey} in the source wallet before signing.`,
              { asset: assetKey, address: request.source.address },
            ),
          );
        } else if (!isTrustlineUsable(sourceLine)) {
          blockers.push(
            issue(
              'SOURCE_TRUSTLINE_UNAUTHORIZED',
              'source',
              `The source trustline for ${assetKey} is not authorized.`,
              'AUTHORIZE_TRUSTLINE',
              'Ask the asset issuer to authorize the source trustline, or select another asset.',
              {
                asset: assetKey,
                frozen: sourceLine.frozen === true,
                authorized: sourceLine.authorized === true,
              },
            ),
          );
        } else if (sourceLine.balance < request.amount) {
          blockers.push(
            issue(
              'INSUFFICIENT_BALANCE',
              'source',
              `The source account does not have enough ${request.asset.code}.`,
              'TOP_UP_SOURCE',
              `Add at least ${(request.amount - sourceLine.balance).toString()} base units of ${request.asset.code} to the source account.`,
              {
                asset: assetKey,
                required: request.amount.toString(),
                available: sourceLine.balance.toString(),
                deficit: (request.amount - sourceLine.balance).toString(),
              },
            ),
          );
        }
      }
    } else if (assetUsable && request.asset.kind === 'contract') {
      warnings.push(
        issue(
          'CONTRACT_ASSET_BALANCE_UNCHECKED',
          'asset',
          'Contract asset balance is not part of the classic account snapshot.',
          'RUN_SIMULATION',
          'Run transaction simulation to confirm the contract token balance before signing.',
          { asset: assetKey },
        ),
      );
    }
  }

  if (request.recipient.kind === 'C') {
    if (!request.recipient.exists) {
      blockers.push(
        issue(
          'RECIPIENT_CONTRACT_MISSING',
          'recipient',
          'The recipient contract account is not deployed or initialized on this network.',
          'DEPLOY_RECIPIENT_CONTRACT',
          'Deploy or initialize the recipient contract account, then refresh the recipient snapshot.',
          { address: request.recipient.address },
        ),
      );
    }
    // C accounts receive Stellar assets without classic trustlines.
  } else if (!request.recipient.exists) {
    blockers.push(
      issue(
        'RECIPIENT_ACCOUNT_MISSING',
        'recipient',
        'The recipient G account is not funded on this network.',
        'FUND_RECIPIENT',
        request.asset.kind === 'credit'
          ? `Fund the recipient account with XLM, then ask them to add a trustline for ${assetKey}.`
          : 'Fund the recipient account with XLM before sending the payment.',
        { address: request.recipient.address },
      ),
    );
  } else if (amountValid && assetUsable && request.asset.kind === 'credit') {
    const recipientLine = findBalance(request.recipient.balances, assetKey!);
    if (!recipientLine) {
      blockers.push(
        issue(
          'RECIPIENT_TRUSTLINE_MISSING',
          'recipient',
          `The recipient G account has no trustline for ${assetKey}.`,
          'ASK_RECIPIENT_TRUSTLINE',
          `Ask the recipient to add a trustline for ${assetKey}, then refresh the recipient snapshot.`,
          { asset: assetKey, address: request.recipient.address },
        ),
      );
    } else if (!isTrustlineUsable(recipientLine)) {
      blockers.push(
        issue(
          'RECIPIENT_TRUSTLINE_UNAUTHORIZED',
          'recipient',
          `The recipient trustline for ${assetKey} is not authorized to receive.`,
          'AUTHORIZE_TRUSTLINE',
          'Ask the asset issuer to authorize the recipient trustline, then refresh the recipient snapshot.',
          {
            asset: assetKey,
            address: request.recipient.address,
            frozen: recipientLine.frozen === true,
            authorized: recipientLine.authorized === true,
          },
        ),
      );
    } else if (
      recipientLine.limit !== undefined &&
      recipientLine.balance + request.amount > recipientLine.limit
    ) {
      blockers.push(
        issue(
          'RECIPIENT_TRUSTLINE_LIMIT',
          'recipient',
          `The recipient trustline limit for ${assetKey} is too low for this payment.`,
          'RAISE_TRUSTLINE_LIMIT',
          'Ask the recipient to raise the trustline limit, then refresh the recipient snapshot.',
          {
            asset: assetKey,
            limit: recipientLine.limit.toString(),
            balance: recipientLine.balance.toString(),
            amount: request.amount.toString(),
          },
        ),
      );
    }
  }

  const ready = blockers.length === 0;
  const displayAsset = assetUsable ? assetDisplay(request.asset) : 'asset';
  const summary = ready
    ? `Ready to send ${request.amount.toString()} base units of ${displayAsset} on ${network}.`
    : `Blocked: ${blockers[0]?.message ?? 'readiness check failed.'}`;

  return {
    ready,
    network,
    assetKey,
    amount: request.amount.toString(),
    blockers,
    warnings,
    summary,
    sourceReserveStroops: reserve === null ? null : reserve.toString(),
    sourceAvailableStroops: available === null ? null : available.toString(),
  };
}

/**
 * Throws a WalletReadinessError when any blocker exists. UI and signing paths
 * use this to fail closed before building or signing a transaction.
 */
export function assertReadiness(request: ReadinessRequest): ReadinessResult {
  const result = evaluateReadiness(request);
  if (!result.ready) {
    throw new WalletReadinessError(result.blockers);
  }
  return result;
}
