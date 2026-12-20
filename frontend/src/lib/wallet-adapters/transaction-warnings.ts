/**
 * Structured transaction review warnings (issue #349).
 *
 * Turns a decoded {@link TransactionExplanation} into a flat, stable list of
 * warnings a review page can render consistently. Every warning carries a
 * stable identifier, a severity, a headline, an explanation, and a source of
 * truth — nothing here is financial advice, and nothing labels an asset,
 * issuer, recipient, or transaction "safe".
 *
 * Trust & language rules (see `docs/stellar-clear-product-plan.md`):
 * - Show "recognized issuer" vs "issuer not recognized by Stellar Clear";
 *   never label an asset safe.
 * - Cover expired, missing-timing, malformed, unsupported, and network-mismatch
 *   states.
 * - Memo guidance must distinguish a known requirement from an unverified one,
 *   and must never overstate what was verified.
 */

import {
  TransactionExplanationError,
  explainTransactionEnvelope,
  type ExplainTransactionOptions,
  type TransactionExplanation,
} from './transaction-explanation';
import {
  RECOGNIZED_ASSET_SOURCE,
  extractIssuerFromAssetId,
  resolveRecognizedAsset,
  type RecognizedAssetSource,
} from './recognized-assets';

/** Stable identifier for the warning model shape. */
export const TRANSACTION_WARNING_MODEL_VERSION = 'stellar-clear-transaction-warnings.v1';

export type WarningSeverity = 'critical' | 'warning' | 'info';

/**
 * Stable identifiers. New warnings must add a new id rather than repurpose one.
 * Kept as a runtime list so docs, fixtures, and tests can assert full coverage.
 */
export const TRANSACTION_WARNING_IDS = Object.freeze([
  'malformed-transaction',
  'oversized-transaction',
  'too-many-operations',
  'unsupported-network',
  'network-mismatch',
  'expired-transaction',
  'missing-time-bounds',
  'unsupported-operation',
  'unknown-issuer',
  'unknown-asset',
  'recognized-issuer',
  'memo-requirement-known',
  'memo-requirement-unverified',
] as const);

export type TransactionWarningId = (typeof TRANSACTION_WARNING_IDS)[number];

export interface ReviewWarning {
  /** Stable identifier; safe to switch on in the review page. */
  readonly id: TransactionWarningId;
  readonly severity: WarningSeverity;
  /** Short, attention-grabbing headline. */
  readonly headline: string;
  /** Plain-language explanation of what was observed and what it means. */
  readonly explanation: string;
  /** Where the claim comes from (e.g. a versioned source or envelope field). */
  readonly sourceOfTruth: string;
  /** Operation index this warning relates to, when operation-scoped. */
  readonly operationIndex?: number;
  /** Asset identifier this warning relates to, when asset-scoped. */
  readonly assetId?: string;
}

/**
 * Approved uncertainty language. Reused verbatim so wording cannot drift into a
 * safety guarantee.
 */
export const UNCERTAINTY_LANGUAGE = Object.freeze({
  issuerNotRecognized: 'Issuer not recognized by Stellar Clear',
  assetNotRecognized: 'Asset not recognized by Stellar Clear',
  issuerRecognized: 'Issuer recognized by Stellar Clear',
  noSafetyGuarantee:
    'Stellar Clear does not provide any safety, legitimacy, or trust guarantee for any asset, issuer, recipient, or transaction.',
});

/** Memo requirement supplied by configuration or a recipient service. */
export interface MemoRequirementDeclaration {
  /** `known` when a source declares the requirement; `unverified` otherwise. */
  readonly status: 'known' | 'unverified';
  /** Optional detail about the requirement (only meaningful when `known`). */
  readonly description?: string;
  /** Source that declares a known requirement (e.g. a service or config key). */
  readonly source?: string;
}

export interface TransactionWarningContext {
  /** Current time in seconds; defaults to the wall clock. */
  readonly nowSeconds?: number;
  /** The network the user currently has selected, for mismatch detection. */
  readonly selectedNetworkPassphrase?: string;
  /** Declared memo requirement, if any. */
  readonly memoRequirement?: MemoRequirementDeclaration;
  /** Override the recognized-asset source (defaults to the shipped source). */
  readonly recognizedAssetSource?: RecognizedAssetSource;
}

export interface TransactionWarningReport {
  readonly version: string;
  readonly warnings: readonly ReviewWarning[];
  readonly highestSeverity: WarningSeverity | null;
  readonly counts: Readonly<Record<WarningSeverity, number>>;
  /** Version of the recognized-asset source used to produce issuer warnings. */
  readonly recognizedAssetSourceVersion: string;
}

const SEVERITY_ORDER: Readonly<Record<WarningSeverity, number>> = Object.freeze({
  critical: 0,
  warning: 1,
  info: 2,
});

function assembleReport(
  warnings: readonly ReviewWarning[],
  recognizedAssetSourceVersion: string,
): TransactionWarningReport {
  const sorted = [...warnings].sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
  );
  const counts: Record<WarningSeverity, number> = { critical: 0, warning: 0, info: 0 };
  for (const warning of sorted) counts[warning.severity] += 1;
  const highestSeverity =
    counts.critical > 0
      ? 'critical'
      : counts.warning > 0
        ? 'warning'
        : counts.info > 0
          ? 'info'
          : null;
  return {
    version: TRANSACTION_WARNING_MODEL_VERSION,
    warnings: sorted,
    highestSeverity,
    counts,
    recognizedAssetSourceVersion,
  };
}

function assetWarnings(
  transfer: { assetId: string; assetCode: string },
  operationIndex: number,
  source: RecognizedAssetSource,
): ReviewWarning[] {
  const recognized = resolveRecognizedAsset(transfer.assetId, source);
  const issuer = recognized?.issuer ?? extractIssuerFromAssetId(transfer.assetId);

  if (recognized) {
    if (!issuer) return [];
    return [
      {
        id: 'recognized-issuer',
        severity: 'info',
        headline: UNCERTAINTY_LANGUAGE.issuerRecognized,
        explanation: `The issuer ${issuer} for ${transfer.assetCode} appears in Stellar Clear's recognized-issuer source (${source.version}). Appearance in that source is not an endorsement. ${UNCERTAINTY_LANGUAGE.noSafetyGuarantee}`,
        sourceOfTruth: source.version,
        operationIndex,
        assetId: transfer.assetId,
      },
    ];
  }

  if (issuer) {
    return [
      {
        id: 'unknown-issuer',
        severity: 'warning',
        headline: UNCERTAINTY_LANGUAGE.issuerNotRecognized,
        explanation: `The asset ${transfer.assetCode} is issued by ${issuer}, which is not in Stellar Clear's recognized-issuer source (${source.version}). Stellar Clear cannot verify what this asset represents. ${UNCERTAINTY_LANGUAGE.noSafetyGuarantee}`,
        sourceOfTruth: source.version,
        operationIndex,
        assetId: transfer.assetId,
      },
    ];
  }

  return [
    {
      id: 'unknown-asset',
      severity: 'warning',
      headline: UNCERTAINTY_LANGUAGE.assetNotRecognized,
      explanation: `Stellar Clear does not recognize asset ${transfer.assetId} and cannot verify what it represents. ${UNCERTAINTY_LANGUAGE.noSafetyGuarantee}`,
      sourceOfTruth: source.version,
      operationIndex,
      assetId: transfer.assetId,
    },
  ];
}

function memoWarnings(
  explanation: TransactionExplanation,
  declaration: MemoRequirementDeclaration | undefined,
): ReviewWarning[] {
  const hasMemo = explanation.memoType !== 'none';
  const memoState = hasMemo
    ? `This transaction includes a memo of type "${explanation.memoType}".`
    : 'This transaction has no memo.';

  if (declaration?.status === 'known') {
    const detail = declaration.description ? `: ${declaration.description}` : '';
    const sourceLabel = declaration.source ? ` (${declaration.source})` : '';
    const sourceOfTruth = declaration.source ?? 'Supplied memo requirement declaration';
    if (!hasMemo) {
      return [
        {
          id: 'memo-requirement-known',
          severity: 'warning',
          headline: 'Memo declared required but missing',
          explanation: `The supplied source declares that this transfer requires a memo${sourceLabel}${detail}, but this transaction has no memo. Stellar Clear reports the declaration as supplied and has not independently verified the requirement.`,
          sourceOfTruth,
        },
      ];
    }
    return [
      {
        id: 'memo-requirement-known',
        severity: 'info',
        headline: 'Memo requirement declared',
        explanation: `The supplied source declares that this transfer requires a memo${sourceLabel}${detail}. ${memoState} Stellar Clear reports the declaration as supplied and has not independently verified either the requirement or whether this memo satisfies it.`,
        sourceOfTruth,
      },
    ];
  }

  return [
    {
      id: 'memo-requirement-unverified',
      severity: 'info',
      headline: 'Memo requirement not verified',
      explanation: `${memoState} Stellar Clear could not verify whether the recipient requires a memo, or whether any memo present on this transaction is correct. If a recipient service requires a memo and it is missing or incorrect, the funds may not reach the intended recipient.`,
      sourceOfTruth: 'Memo requirement (unverified)',
    },
  ];
}

function parseTimeSeconds(value: string | undefined): bigint | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;
  try {
    return BigInt(value);
  } catch {
    return undefined;
  }
}

function formatUnixSeconds(seconds: bigint): string {
  const numeric = Number(seconds);
  // JavaScript Date supports ±8.64e15 milliseconds; fall back to raw Unix seconds.
  if (!Number.isFinite(numeric) || Math.abs(numeric) > 8_640_000_000_000) {
    return `${seconds.toString()} (Unix seconds)`;
  }
  return new Date(numeric * 1000).toISOString();
}

/**
 * Build the structured warning report for a decoded transaction explanation.
 * Pure and deterministic for the same inputs and context.
 */
export function buildTransactionWarnings(
  explanation: TransactionExplanation,
  context: TransactionWarningContext = {},
): TransactionWarningReport {
  const source = context.recognizedAssetSource ?? RECOGNIZED_ASSET_SOURCE;
  const rawNow = context.nowSeconds ?? Math.floor(Date.now() / 1000);
  const nowSeconds = Number.isFinite(rawNow)
    ? BigInt(Math.trunc(rawNow))
    : BigInt(Math.floor(Date.now() / 1000));
  const warnings: ReviewWarning[] = [];

  if (
    context.selectedNetworkPassphrase &&
    context.selectedNetworkPassphrase !== explanation.networkPassphrase
  ) {
    warnings.push({
      id: 'network-mismatch',
      severity: 'critical',
      headline: 'Transaction targets a different network',
      explanation: `This transaction was prepared for the Stellar network "${explanation.networkPassphrase}", but the currently selected network is "${context.selectedNetworkPassphrase}". A transaction prepared for one Stellar network is not valid on another and will not have the intended effect.`,
      sourceOfTruth: 'Selected network setting',
    });
  }

  const maxTime = parseTimeSeconds(explanation.timeBounds?.maxTime);
  const hasExpiry = maxTime !== undefined && maxTime > 0n;

  if (hasExpiry && nowSeconds >= maxTime) {
    warnings.push({
      id: 'expired-transaction',
      severity: 'critical',
      headline: 'Transaction has expired',
      explanation: `This transaction expired at ${formatUnixSeconds(maxTime)}. The Stellar network rejects expired transactions.`,
      sourceOfTruth: 'Stellar transaction envelope time bounds',
    });
  } else if (!hasExpiry) {
    warnings.push({
      id: 'missing-time-bounds',
      severity: 'warning',
      headline: 'No expiry information',
      explanation:
        'This transaction has no usable expiry time in its time bounds, so Stellar Clear cannot determine when it expires. Stellar Clear cannot verify how long the transaction remains valid.',
      sourceOfTruth: 'Stellar transaction envelope time bounds',
    });
  }

  for (const operation of explanation.operations) {
    if (operation.kind === 'unsupported') {
      warnings.push({
        id: 'unsupported-operation',
        severity: 'warning',
        headline: 'Unsupported operation',
        explanation: `${operation.summary}. Stellar Clear cannot verify the effects of this operation. ${UNCERTAINTY_LANGUAGE.noSafetyGuarantee}`,
        sourceOfTruth: 'Stellar / Soroban operation decoder',
        operationIndex: operation.index,
      });
      continue;
    }
    if (operation.transfer) {
      warnings.push(...assetWarnings(operation.transfer, operation.index, source));
    }
  }

  warnings.push(...memoWarnings(explanation, context.memoRequirement));

  return assembleReport(warnings, source.version);
}

/** Map a decode/explanation failure to a structured, renderable warning. */
export function warningsForExplanationError(error: unknown): readonly ReviewWarning[] {
  const code = error instanceof TransactionExplanationError ? error.code : undefined;

  switch (code) {
    case 'OVERSIZED_INPUT':
      return [
        {
          id: 'oversized-transaction',
          severity: 'critical',
          headline: 'Transaction data is too large to review',
          explanation:
            'The transaction envelope exceeds the maximum size Stellar Clear will decode, so it cannot be reviewed here. Do not sign a transaction you cannot review.',
          sourceOfTruth: 'Stellar Clear decode bounds',
        },
      ];
    case 'TOO_MANY_OPERATIONS':
      return [
        {
          id: 'too-many-operations',
          severity: 'warning',
          headline: 'Transaction has too many operations to review',
          explanation:
            'The transaction contains more operations than Stellar Clear will review at once, so some effects may not be shown. Review the full transaction in a wallet that lists every operation.',
          sourceOfTruth: 'Stellar Clear decode bounds',
        },
      ];
    case 'UNSUPPORTED_NETWORK':
      return [
        {
          id: 'unsupported-network',
          severity: 'critical',
          headline: 'Unsupported network',
          explanation:
            'This transaction targets a Stellar network Stellar Clear does not support, so its effects cannot be reviewed here.',
          sourceOfTruth: 'Stellar Clear supported network list',
        },
      ];
    case 'UNSUPPORTED_OPERATION':
      return [
        {
          id: 'unsupported-operation',
          severity: 'warning',
          headline: 'Unsupported operation',
          explanation: `This transaction contains an operation that Stellar Clear cannot explain, so its effects cannot be verified here. ${UNCERTAINTY_LANGUAGE.noSafetyGuarantee}`,
          sourceOfTruth: 'Stellar / Soroban operation decoder',
        },
      ];
    case 'INVALID_XDR':
    default:
      return [
        {
          id: 'malformed-transaction',
          severity: 'critical',
          headline: 'Transaction could not be read',
          explanation:
            'Stellar Clear could not decode this transaction envelope. It may be malformed or truncated. Do not sign a transaction you cannot review.',
          sourceOfTruth: 'Stellar Clear decoder',
        },
      ];
  }
}

/**
 * Build a full report for a decode/explanation failure. Useful for callers
 * that decode transactions elsewhere and still want one renderable report shape.
 */
export function buildTransactionWarningsForError(
  error: unknown,
  context: TransactionWarningContext = {},
): TransactionWarningReport {
  const source = context.recognizedAssetSource ?? RECOGNIZED_ASSET_SOURCE;
  return assembleReport(warningsForExplanationError(error), source.version);
}

/**
 * Decode a base64 envelope and build its warning report in one step. Decode
 * failures become structured warnings instead of throwing, so a review page can
 * render every state consistently.
 */
export function buildTransactionWarningsFromEnvelope(
  base64Xdr: string,
  explainOptions: ExplainTransactionOptions = {},
  context: TransactionWarningContext = {},
): TransactionWarningReport {
  try {
    const explanation = explainTransactionEnvelope(base64Xdr, explainOptions);
    return buildTransactionWarnings(explanation, context);
  } catch (error) {
    return buildTransactionWarningsForError(error, context);
  }
}
