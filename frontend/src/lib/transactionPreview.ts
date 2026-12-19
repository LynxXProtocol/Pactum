/**
 * Transaction preview model (PACT-105 / issue #447).
 *
 * One consistent, fail-closed preview for every money action, built on the
 * bounded PACT-058 explanation (`explainTransactionEnvelope`) instead of
 * duplicating XDR decoding. The preview always names the signer, network,
 * token, amounts, destination and warnings before wallet approval, and it
 * blocks (never merely warns) on:
 *  - intent mismatch between what the user asked for and the prepared
 *    transaction (signer, network, contract/function, token, amount,
 *    destination, or an unexpected transfer),
 *  - unsupported economic operations or unrecognized tokens,
 *  - a disconnected wallet, a stale/expired prepared transaction, and
 *    missing economic details for transfer-like actions.
 *
 * Diagnostics (`diagnosticCode`) carry only the action, status and blocker
 * codes — never addresses, amounts, terms or other private data.
 */
import {
  TransactionExplanationError,
  assertExplanationMatchesIntent,
  type ExpectedTransactionIntent,
  type TransactionExplanation,
} from './wallet-adapters/transaction-explanation';

export type MoneyAction =
  | 'create'
  | 'accept'
  | 'fund'
  | 'submit_delivery'
  | 'approve_release'
  | 'refund'
  | 'dispute'
  | 'resolve_dispute'
  | 'attest'
  | 'transfer'
  | 'init_registry';

export const MONEY_ACTION_LABELS: Readonly<Record<MoneyAction, string>> = Object.freeze({
  create: 'Create payment pact',
  accept: 'Accept pact offer',
  fund: 'Fund pact escrow',
  submit_delivery: 'Submit delivery',
  approve_release: 'Approve and release payment',
  refund: 'Refund pact escrow',
  dispute: 'Open pact dispute',
  resolve_dispute: 'Resolve pact dispute',
  attest: 'Attest pact outcome',
  transfer: 'Transfer token',
  init_registry: 'Initialize registry',
});

/** Actions that move (or release) tokens and therefore must name token, amount and destination. */
const TRANSFER_ACTIONS: ReadonlySet<MoneyAction> = new Set([
  'fund',
  'approve_release',
  'refund',
  'transfer',
  // dispute pulls the stake from the signer; resolve_dispute pays the
  // escrowed stake to the winner. Both must name token/amount/destination.
  'dispute',
  'resolve_dispute',
]);

/**
 * Registry dispute stake amount (contracts/registry DISPUTE_STAKE_AMOUNT),
 * in base units of the registry's configured DisputeToken — which is NOT
 * necessarily XLM. Signing previews must establish the actual token and
 * amount from the prepared transaction (see `authorizedTransfers` in the
 * PACT-058 explanation), never assume this amount is XLM. Retained only for
 * fixture/demo previews that prepare no transaction.
 */
export const DISPUTE_STAKE_AMOUNT_RAW = '100000000';

export interface PreviewToken {
  readonly code: string;
  /** 'native', 'CODE:ISSUER', or a SEP-41 contract id. */
  readonly assetId: string;
  readonly decimals: number;
  /** False for tokens Pactum cannot identify — those are blocked, not guessed. */
  readonly supported: boolean;
}

export interface PreviewAmount {
  readonly label: string;
  /** Exact atomic (base-unit) amount as a decimal integer string. */
  readonly amountRaw: string;
}

export interface MoneyActionIntent {
  readonly action: MoneyAction;
  /** Connected signer address, or null when the wallet is disconnected. */
  readonly signerAddress: string | null;
  readonly networkPassphrase: string;
  readonly token?: PreviewToken | null;
  readonly amounts?: readonly PreviewAmount[];
  /** Recipient / counterparty / escrow the money or pact points at. */
  readonly destination?: string | null;
  readonly destinationLabel?: string;
  readonly contractId?: string;
  readonly functionName?: string;
  readonly warnings?: readonly string[];
  /** When the transaction was prepared (ms epoch); drives the stale check. */
  readonly preparedAtMs?: number;
  /** Extra canonical binding (tx hash, sequence) from the caller. */
  readonly expected?: ExpectedTransactionIntent;
}

export type TransactionPreviewStatus =
  'ready' | 'blocked' | 'wallet-disconnected' | 'loading' | 'empty' | 'error' | 'stale';

export type PreviewBlockerCode =
  | 'WALLET_DISCONNECTED'
  | 'INTENT_MISMATCH'
  | 'UNSUPPORTED_OPERATION'
  | 'UNSUPPORTED_ASSET'
  | 'UNSUPPORTED_ACTION'
  | 'MISSING_ECONOMIC_DETAILS'
  | 'INVALID_AMOUNT'
  | 'STALE_TRANSACTION'
  | 'PREVIEW_UNAVAILABLE'
  | 'PREVIEW_CONFIRMATION_REQUIRED';

export interface PreviewBlocker {
  readonly code: PreviewBlockerCode;
  readonly message: string;
}

export interface TransactionPreview {
  readonly status: TransactionPreviewStatus;
  readonly action: MoneyAction | null;
  readonly actionLabel: string;
  readonly signerAddress: string | null;
  readonly networkLabel: string;
  readonly networkPassphrase: string | null;
  readonly token: PreviewToken | null;
  readonly amounts: readonly (PreviewAmount & { readonly formatted: string })[];
  readonly destination: string | null;
  readonly destinationLabel: string;
  readonly contractId: string | null;
  readonly functionName: string | null;
  /** Network fee in stroops from the prepared transaction, when known. */
  readonly feeStroops: string | null;
  readonly warnings: readonly string[];
  readonly blockers: readonly PreviewBlocker[];
  /** True only in the `ready` state — the single gate for wallet approval. */
  readonly canConfirm: boolean;
  /** Log-safe code: action + status + blocker codes only. */
  readonly diagnosticCode: string;
}

/** Prepared Soroban transactions here use a 60s timeout; previews go stale with them. */
export const DEFAULT_PREVIEW_MAX_AGE_MS = 60_000;

const NETWORK_LABELS: Readonly<Record<string, string>> = Object.freeze({
  'Test SDF Network ; September 2015': 'Stellar Testnet',
  'Public Global Stellar Network ; September 2015': 'Stellar Mainnet',
  'Standalone Network ; February 2017': 'Stellar Standalone (local)',
});

export function networkLabelForPassphrase(passphrase: string | null | undefined): string {
  if (!passphrase) return 'Unknown network';
  return NETWORK_LABELS[passphrase] ?? 'Unsupported network';
}

/** Exact decimal formatting of an atomic amount; no floating point. */
export function formatPreviewAmount(amountRaw: string, decimals: number): string {
  if (!/^-?\d+$/.test(amountRaw)) return amountRaw;
  const negative = amountRaw.startsWith('-');
  const digits = negative ? amountRaw.slice(1) : amountRaw;
  if (decimals <= 0) return amountRaw;
  const padded = digits.padStart(decimals + 1, '0');
  const whole = padded.slice(0, padded.length - decimals);
  const frac = padded.slice(padded.length - decimals).replace(/0+$/, '');
  return `${negative ? '-' : ''}${frac ? `${whole}.${frac}` : whole}`;
}

function diagnostic(
  action: MoneyAction | null,
  status: TransactionPreviewStatus,
  blockers: readonly PreviewBlocker[],
): string {
  const codes = blockers.map((b) => b.code).join(',');
  return `tx-preview:${action ?? 'none'}:${status}${codes ? `:${codes}` : ''}`;
}

function finish(
  base: Omit<TransactionPreview, 'canConfirm' | 'diagnosticCode'>,
): TransactionPreview {
  return {
    ...base,
    canConfirm: base.status === 'ready' && base.blockers.length === 0,
    diagnosticCode: diagnostic(base.action, base.status, base.blockers),
  };
}

export interface BuildTransactionPreviewInput {
  readonly intent: MoneyActionIntent | null;
  /** PACT-058 explanation of the exact prepared transaction, when available. */
  readonly explanation?: TransactionExplanation | null;
  readonly phase?: 'loading' | 'error';
  readonly errorMessage?: string;
  readonly nowMs?: number;
  readonly maxAgeMs?: number;
}

/**
 * Derives the preview shown before wallet approval. Pure and O(operations).
 * Any divergence between `intent` and the prepared transaction blocks
 * confirmation; the wallet is never asked to approve a blocked preview.
 */
export function buildTransactionPreview(input: BuildTransactionPreviewInput): TransactionPreview {
  const { intent, explanation } = input;
  const nowMs = input.nowMs ?? Date.now();

  if (!intent) {
    const status: TransactionPreviewStatus =
      input.phase === 'loading' ? 'loading' : input.phase === 'error' ? 'error' : 'empty';
    return finish({
      status,
      action: null,
      actionLabel: 'Transaction preview',
      signerAddress: null,
      networkLabel: 'Unknown network',
      networkPassphrase: null,
      token: null,
      amounts: [],
      destination: null,
      destinationLabel: 'Destination',
      contractId: null,
      functionName: null,
      feeStroops: null,
      warnings: [],
      blockers:
        status === 'error'
          ? [
              {
                code: 'PREVIEW_UNAVAILABLE',
                message:
                  input.errorMessage ??
                  'The transaction preview could not be prepared. Nothing was sent.',
              },
            ]
          : [],
    });
  }

  const blockers: PreviewBlocker[] = [];
  const warnings: string[] = [...(intent.warnings ?? [])];
  const amounts = intent.amounts ?? [];
  const token = intent.token ?? null;
  const isTransfer = TRANSFER_ACTIONS.has(intent.action);

  if (!Object.prototype.hasOwnProperty.call(MONEY_ACTION_LABELS, intent.action)) {
    blockers.push({
      code: 'UNSUPPORTED_ACTION',
      message:
        'This economic operation is not supported by Pactum previews and cannot be approved here.',
    });
  }

  if (!intent.signerAddress) {
    blockers.push({
      code: 'WALLET_DISCONNECTED',
      message: 'Connect your wallet to review and approve this action.',
    });
  }

  if (isTransfer) {
    if (!token || amounts.length === 0 || !intent.destination) {
      blockers.push({
        code: 'MISSING_ECONOMIC_DETAILS',
        message:
          'This action moves funds, but its token, amount or destination is missing, so it cannot be approved.',
      });
    }
  }
  if (token && !token.supported) {
    blockers.push({
      code: 'UNSUPPORTED_ASSET',
      message: `Token ${token.code} is not a recognized Pactum asset and cannot be approved here.`,
    });
  }
  for (const amount of amounts) {
    if (!/^\d+$/.test(amount.amountRaw) || BigInt(amount.amountRaw) <= 0n) {
      blockers.push({
        code: 'INVALID_AMOUNT',
        message: `The ${amount.label.toLowerCase()} amount is not a positive exact amount.`,
      });
      break;
    }
  }

  // Stale: prepared too long ago, or the envelope's own time bound has passed.
  const maxAgeMs = input.maxAgeMs ?? DEFAULT_PREVIEW_MAX_AGE_MS;
  const preparedStale = intent.preparedAtMs !== undefined && nowMs - intent.preparedAtMs > maxAgeMs;
  const maxTime = explanation?.timeBounds?.maxTime;
  const envelopeExpired =
    maxTime !== undefined && maxTime !== '0' && Number(maxTime) * 1000 <= nowMs;
  if (preparedStale || envelopeExpired) {
    blockers.push({
      code: 'STALE_TRANSACTION',
      message:
        'This prepared transaction has expired. Rebuild it to review fresh amounts and fees.',
    });
  }

  if (explanation) {
    if (explanation.hasUnsupportedOperations) {
      blockers.push({
        code: 'UNSUPPORTED_OPERATION',
        message:
          'The prepared transaction contains an operation Pactum cannot verify, so it cannot be approved.',
      });
    }
    if (explanation.hasUnsupportedAssets) {
      blockers.push({
        code: 'UNSUPPORTED_ASSET',
        message:
          'The prepared transaction references an unrecognized token and cannot be approved.',
      });
    }
    for (const warning of explanation.uncertaintyWarnings) {
      if (!warnings.includes(warning)) warnings.push(warning);
    }

    // Bind the displayed intent to the exact prepared transaction (PACT-058).
    const primaryAmount = amounts[0];
    try {
      assertExplanationMatchesIntent(explanation, {
        ...intent.expected,
        networkPassphrase: intent.networkPassphrase,
        ...(intent.signerAddress ? { signerAddress: intent.signerAddress } : {}),
        ...(intent.contractId ? { contractId: intent.contractId } : {}),
        ...(intent.functionName ? { functionName: intent.functionName } : {}),
      });
      // Token/amount/destination are matched here rather than through the
      // PACT-058 assertion because classic payment operations report decimal
      // amounts while Soroban transfers report atomic amounts; both must
      // equal the exact amount shown to the user.
      if (isTransfer && token && primaryAmount && intent.destination) {
        // Compare in the operation's own unit: Soroban contract transfers
        // report atomic amounts, classic payments report decimal amounts.
        // Never compare an atomic string against a formatted display value
        // (250 atomic would otherwise pass for a displayed 250).
        const decimalToAtomic = (value: string): string | null => {
          const m = /^(\d+)(?:\.(\d+))?$/.exec(value);
          if (!m) return null;
          const frac = m[2] ?? '';
          if (frac.length > token.decimals && /[^0]/.test(frac.slice(token.decimals))) return null;
          return (BigInt(m[1]) * 10n ** BigInt(token.decimals) +
            BigInt(frac.slice(0, token.decimals).padEnd(token.decimals, '0') || '0')).toString();
        };
        const amountMatches = (op: (typeof explanation.operations)[number]) => {
          if (op.kind === 'unsupported' || !op.transfer) return false;
          const actual =
            op.kind === 'payment'
              ? decimalToAtomic(op.transfer.amountRaw)
              : op.transfer.amountRaw;
          return actual === primaryAmount.amountRaw;
        };
        const transferOps = explanation.operations.filter(
          (op) =>
            (op.kind === 'payment' || op.kind === 'contract_call') &&
            op.transfer !== undefined,
        );
        // Sub-call transfers the signer authorizes inside auth entries —
        // e.g. the dispute stake the registry pulls through its configured
        // DisputeToken contract. These are decoded from the exact prepared
        // transaction, so they (not an assumed XLM stake) are authoritative.
        const authorizedTransfers = explanation.operations.flatMap((op) =>
          op.kind === 'contract_call' ? (op.authorizedTransfers ?? []) : [],
        );
        const matches =
          transferOps.some(
            (op) =>
              op.kind !== 'unsupported' &&
              op.recipient === intent.destination &&
              op.transfer?.assetId === token.assetId &&
              amountMatches(op),
          ) ||
          authorizedTransfers.some(
            (authorized) =>
              authorized.to === intent.destination &&
              authorized.transfer.assetId === token.assetId &&
              authorized.transfer.amountRaw === primaryAmount.amountRaw,
          );
        if (!matches) {
          const isStakeAction =
            intent.action === 'dispute' || intent.action === 'resolve_dispute';
          blockers.push({
            code: 'INTENT_MISMATCH',
            message:
              isStakeAction && authorizedTransfers.length === 0 && transferOps.length === 0
                ? 'The dispute stake token and amount could not be established from the prepared transaction, so signing was blocked. The registry stake is paid in its configured dispute token, which is not assumed to be XLM.'
                : 'The prepared transaction token, amount or destination differs from the preview, so it was blocked before wallet approval.',
          });
        }
      }
    } catch (err) {
      if (err instanceof TransactionExplanationError) {
        const alreadyBlocked = blockers.some(
          (b) =>
            (err.code === 'UNSUPPORTED_OPERATION' && b.code === 'UNSUPPORTED_OPERATION') ||
            (err.code === 'INTENT_MISMATCH' && b.code === 'UNSUPPORTED_ASSET'),
        );
        if (!alreadyBlocked) {
          blockers.push({
            code:
              err.code === 'UNSUPPORTED_OPERATION' ? 'UNSUPPORTED_OPERATION' : 'INTENT_MISMATCH',
            message:
              'The prepared transaction does not match the action you asked for, so it was blocked before wallet approval.',
          });
        }
      } else {
        throw err;
      }
    }

    // A non-transfer action must not smuggle a token transfer past the preview.
    if (!isTransfer) {
      const unexpected = explanation.operations.some(
        (op) =>
          op.kind !== 'unsupported' &&
          (op.transfer !== undefined ||
            (op.kind === 'contract_call' && (op.authorizedTransfers?.length ?? 0) > 0)),
      );
      if (unexpected && !blockers.some((b) => b.code === 'INTENT_MISMATCH')) {
        blockers.push({
          code: 'INTENT_MISMATCH',
          message:
            'The prepared transaction moves tokens, but this action should not, so it was blocked before wallet approval.',
        });
      }
    }
  } else if (input.phase === 'error') {
    blockers.push({
      code: 'PREVIEW_UNAVAILABLE',
      message:
        input.errorMessage ?? 'The transaction preview could not be prepared. Nothing was sent.',
    });
  }

  if (networkLabelForPassphrase(intent.networkPassphrase) === 'Stellar Testnet') {
    warnings.push('Stellar Testnet: no mainnet funds will move.');
  }
  if (intent.action === 'approve_release') {
    warnings.push('Releasing escrowed funds is final and cannot be reversed.');
  }
  if (intent.action === 'dispute') {
    warnings.push('Opening a dispute locks the escrow until an arbitrator resolves it.');
    warnings.push('The dispute stake is taken from your wallet when you sign.');
  }
  if (intent.action === 'resolve_dispute') {
    warnings.push('The escrowed dispute stake is paid to the winning party; your wallet is not debited.');
  }

  const status: TransactionPreviewStatus = !intent.signerAddress
    ? 'wallet-disconnected'
    : blockers.some((b) => b.code === 'STALE_TRANSACTION')
      ? 'stale'
      : input.phase === 'loading'
        ? 'loading'
        : input.phase === 'error'
          ? 'error'
          : blockers.length > 0
            ? 'blocked'
            : 'ready';

  return finish({
    status,
    action: intent.action,
    actionLabel: MONEY_ACTION_LABELS[intent.action] ?? 'Unsupported action',
    signerAddress: intent.signerAddress,
    networkLabel: networkLabelForPassphrase(intent.networkPassphrase),
    networkPassphrase: intent.networkPassphrase,
    token,
    amounts: amounts.map((a) => ({
      ...a,
      formatted: formatPreviewAmount(a.amountRaw, token?.decimals ?? 7),
    })),
    destination: intent.destination ?? null,
    destinationLabel: intent.destinationLabel ?? 'Destination',
    contractId: intent.contractId ?? null,
    functionName: intent.functionName ?? null,
    feeStroops: explanation?.feeStroops ?? null,
    warnings,
    blockers,
  });
}

/**
 * Derives the dispute-stake preview intent (token, amount, destination)
 * from the stake transfer the signer authorizes in the exact prepared
 * transaction, or null when the prepared transaction does not establish
 * one. The registry pulls the stake through its configured DisputeToken
 * contract, so the token is whatever that transfer names — never assumed
 * to be XLM. A null result leaves the intent without economic details and
 * the preview blocks signing.
 */
export function stakeIntentFromExplanation(
  explanation: TransactionExplanation,
): Pick<MoneyActionIntent, 'token' | 'amounts' | 'destination'> | null {
  for (const op of explanation.operations) {
    if (op.kind !== 'contract_call') continue;
    const authorized = op.authorizedTransfers?.[0];
    if (!authorized) continue;
    return {
      token: {
        code: authorized.transfer.assetCode,
        assetId: authorized.transfer.assetId,
        decimals: authorized.transfer.decimals ?? 7,
        supported: authorized.transfer.assetSupported,
      },
      amounts: [{ label: 'Dispute stake', amountRaw: authorized.transfer.amountRaw }],
      destination: authorized.to,
    };
  }
  return null;
}

/** Error thrown when the user cancels, or a blocked preview reaches signing. */
export class TransactionPreviewBlockedError extends Error {
  readonly diagnosticCode: string;
  constructor(
    preview: TransactionPreview,
    cancelled = false,
    blocker?: PreviewBlocker,
  ) {
    super(
      cancelled
        ? 'Transaction preview cancelled. Nothing was sent to your wallet.'
        : (blocker?.message ??
            preview.blockers[0]?.message ??
            'Transaction preview blocked this action before wallet approval.'),
    );
    this.name = 'TransactionPreviewBlockedError';
    this.diagnosticCode = blocker
      ? `${preview.diagnosticCode}:${blocker.code}`
      : preview.diagnosticCode;
  }
}

/**
 * Gate used by every signing path: shows the preview via `confirm` and only
 * resolves when the user explicitly approves a `ready` preview. Blocked,
 * stale, disconnected, loading, empty and error previews never reach the
 * wallet.
 *
 * Fail closed without a confirmation handler: `confirm` is required, and a
 * missing handler (e.g. an untyped caller omitting `onPreview`) blocks
 * signing even for a `ready` preview — a money action must never reach the
 * wallet without the preview being shown and explicitly confirmed.
 */
export async function requireTransactionPreviewApproval(
  preview: TransactionPreview,
  confirm: (preview: TransactionPreview) => Promise<boolean>,
): Promise<void> {
  if (typeof confirm !== 'function') {
    throw new TransactionPreviewBlockedError(preview, false, {
      code: 'PREVIEW_CONFIRMATION_REQUIRED',
      message:
        'No transaction preview confirmation handler was provided, so this action was blocked before wallet approval. Nothing was sent.',
    });
  }
  if (!preview.canConfirm) {
    // Still surface blocked previews to the UI so the user sees why.
    await confirm(preview).catch(() => false);
    throw new TransactionPreviewBlockedError(preview);
  }
  if (!(await confirm(preview))) {
    throw new TransactionPreviewBlockedError(preview, true);
  }
}
