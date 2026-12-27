/**
 * Deterministic warning fixtures for the Stellar Clear review page (issue #349).
 *
 * Each fixture drives the real warning builder with a synthetic transaction
 * explanation and records the exact warning a reviewer should see. Fixtures
 * cover every {@link TransactionWarningId} and both known-memo states so UI
 * tests and manual reviews can render every warning state with understandable
 * text. No fixture contains real keys, addresses, or user data.
 */

import {
  TransactionExplanationError,
  type ExplainedPaymentOperation,
  type ExplainedUnsupportedOperation,
  type TransactionExplanation,
} from '../../lib/wallet-adapters/transaction-explanation';
import {
  buildTransactionWarnings,
  buildTransactionWarningsForError,
  type ReviewWarning,
  type TransactionWarningContext,
  type TransactionWarningId,
  type TransactionWarningReport,
  type WarningSeverity,
} from '../../lib/wallet-adapters/transaction-warnings';
import type {
  RecognizedAsset,
  RecognizedAssetSource,
} from '../../lib/wallet-adapters/recognized-assets';

const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const PUBLIC_PASSPHRASE = 'Public Global Stellar Network ; September 2015';
const FIXED_NOW_SECONDS = 1_767_225_600; // 2026-01-01T00:00:00Z
const FUTURE_MAX_TIME = '4102444800'; // 2100-01-01T00:00:00Z

const SOURCE_ADDRESS = `G${'A'.repeat(55)}`;
const RECIPIENT_ADDRESS = `G${'B'.repeat(55)}`;
const ISSUER_ADDRESS = `G${'C'.repeat(55)}`;
const UNKNOWN_TOKEN_CONTRACT = `C${'D'.repeat(55)}`;

const CLASSIC_USDC_ASSET_ID = `USDC:${ISSUER_ADDRESS}`;
const CLASSIC_UNKNOWN_ASSET_ID = `SCAM:${ISSUER_ADDRESS}`;

/**
 * Fixture-only recognized-asset source used to exercise the "issuer recognized"
 * state without implying any real-world endorsement.
 */
export const FIXTURE_RECOGNIZED_ASSET_SOURCE: RecognizedAssetSource = {
  version: 'stellar-clear-recognized-assets.fixture.v1',
  updatedAt: '2026-12-19',
  description:
    'Fixture-only recognized-asset source. Presence is not an endorsement or a safety guarantee.',
  assets: {
    native: {
      assetId: 'native',
      code: 'XLM',
      decimals: 7,
      kind: 'native',
    },
    [CLASSIC_USDC_ASSET_ID]: {
      assetId: CLASSIC_USDC_ASSET_ID,
      code: 'USDC',
      decimals: 7,
      kind: 'classic',
      issuer: ISSUER_ADDRESS,
    },
  } satisfies Record<string, RecognizedAsset>,
};

function paymentOperation(assetCode: string, assetId: string): ExplainedPaymentOperation {
  return {
    kind: 'payment',
    index: 0,
    supported: true,
    operationType: 'payment',
    recipient: RECIPIENT_ADDRESS,
    transfer: {
      assetCode,
      assetId,
      amountRaw: '10000000',
      amountFormatted: '1',
      assetSupported: assetCode !== 'SCAM' && assetCode !== 'UNKNOWN_TOKEN',
    },
    summary: `Send 1 ${assetCode} to ${RECIPIENT_ADDRESS.slice(0, 6)}...${RECIPIENT_ADDRESS.slice(-4)}`,
  };
}

function baseExplanation(overrides: Partial<TransactionExplanation> = {}): TransactionExplanation {
  return {
    envelopeType: 'tx_v1',
    txHash: 'a'.repeat(64),
    networkPassphrase: TESTNET_PASSPHRASE,
    sourceAccount: SOURCE_ADDRESS,
    sequence: '100',
    feeStroops: '100',
    timeBounds: { minTime: '0', maxTime: FUTURE_MAX_TIME },
    memoType: 'none',
    signatureCount: 0,
    operations: [],
    signerRoles: [],
    hasUnsupportedOperations: false,
    hasUnsupportedAssets: false,
    uncertaintyWarnings: [],
    canAutoApprove: false,
    summary: 'Fixture transaction worth reviewing',
    ...overrides,
  };
}

export interface WarningFixtureExpectation {
  readonly severity: WarningSeverity;
  readonly headline: string;
  /** Plain-language fragments a reader must be able to see in the explanation. */
  readonly explanationIncludes: readonly string[];
  readonly sourceOfTruth: string;
  readonly assetId?: string;
  readonly operationIndex?: number;
}

export interface TransactionWarningFixture {
  /** Stable fixture name for test runtimes and manual inspection. */
  readonly name: string;
  /** Plain-language description of the scenario being rendered. */
  readonly description: string;
  /** Warning id this fixture guarantees is present in its report. */
  readonly warningId: TransactionWarningId;
  readonly report: TransactionWarningReport;
  readonly expected: WarningFixtureExpectation;
}

function makeFixture(params: {
  name: string;
  description: string;
  warningId: TransactionWarningId;
  report: TransactionWarningReport;
  expected: WarningFixtureExpectation;
}): TransactionWarningFixture {
  return params;
}

function buildAssetFixture(params: {
  name: string;
  description: string;
  warningId: TransactionWarningId;
  explanation: TransactionExplanation;
  context?: TransactionWarningContext;
  expected: WarningFixtureExpectation;
}): TransactionWarningFixture {
  return makeFixture({
    name: params.name,
    description: params.description,
    warningId: params.warningId,
    report: buildTransactionWarnings(params.explanation, {
      nowSeconds: FIXED_NOW_SECONDS,
      ...params.context,
    }),
    expected: params.expected,
  });
}

function buildErrorFixture(params: {
  name: string;
  description: string;
  warningId: TransactionWarningId;
  error: TransactionExplanationError;
  expected: WarningFixtureExpectation;
}): TransactionWarningFixture {
  return makeFixture({
    name: params.name,
    description: params.description,
    warningId: params.warningId,
    report: buildTransactionWarningsForError(params.error, { nowSeconds: FIXED_NOW_SECONDS }),
    expected: params.expected,
  });
}

const NO_SAFETY_GUARANTEE =
  'Stellar Clear does not provide any safety, legitimacy, or trust guarantee for any asset, issuer, recipient, or transaction.';

export const TRANSACTION_WARNING_FIXTURES: readonly TransactionWarningFixture[] = Object.freeze([
  buildErrorFixture({
    name: 'malformed-transaction',
    description: 'The envelope cannot be decoded and the reviewer is told not to sign it.',
    warningId: 'malformed-transaction',
    error: new TransactionExplanationError('INVALID_XDR', 'Fixture malformed envelope'),
    expected: {
      severity: 'critical',
      headline: 'Transaction could not be read',
      explanationIncludes: ['could not decode', 'malformed or truncated', 'Do not sign'],
      sourceOfTruth: 'Stellar Clear decoder',
    },
  }),
  buildErrorFixture({
    name: 'oversized-transaction',
    description: 'The envelope exceeds decode bounds and is not silently summarized.',
    warningId: 'oversized-transaction',
    error: new TransactionExplanationError('OVERSIZED_INPUT', 'Fixture oversized envelope'),
    expected: {
      severity: 'critical',
      headline: 'Transaction data is too large to review',
      explanationIncludes: ['exceeds the maximum size', 'cannot be reviewed here', 'Do not sign'],
      sourceOfTruth: 'Stellar Clear decode bounds',
    },
  }),
  buildErrorFixture({
    name: 'too-many-operations',
    description: 'The transaction has more operations than the review surface will decode.',
    warningId: 'too-many-operations',
    error: new TransactionExplanationError('TOO_MANY_OPERATIONS', 'Fixture excessive operations'),
    expected: {
      severity: 'warning',
      headline: 'Transaction has too many operations to review',
      explanationIncludes: [
        'more operations than Stellar Clear will review',
        'some effects may not be shown',
      ],
      sourceOfTruth: 'Stellar Clear decode bounds',
    },
  }),
  buildErrorFixture({
    name: 'unsupported-network',
    description: 'The transaction targets a Stellar network Stellar Clear does not support.',
    warningId: 'unsupported-network',
    error: new TransactionExplanationError('UNSUPPORTED_NETWORK', 'Fixture unsupported network'),
    expected: {
      severity: 'critical',
      headline: 'Unsupported network',
      explanationIncludes: [
        'Stellar network Stellar Clear does not support',
        'cannot be reviewed here',
      ],
      sourceOfTruth: 'Stellar Clear supported network list',
    },
  }),
  buildAssetFixture({
    name: 'network-mismatch',
    description: 'The transaction was prepared for a different network than the one selected.',
    warningId: 'network-mismatch',
    explanation: baseExplanation(),
    context: { selectedNetworkPassphrase: PUBLIC_PASSPHRASE },
    expected: {
      severity: 'critical',
      headline: 'Transaction targets a different network',
      explanationIncludes: [
        'prepared for the Stellar network',
        'currently selected network',
        'not valid on another',
      ],
      sourceOfTruth: 'Selected network setting',
    },
  }),
  buildAssetFixture({
    name: 'expired-transaction',
    description: 'The envelope maxTime is in the past relative to the review clock.',
    warningId: 'expired-transaction',
    explanation: baseExplanation({ timeBounds: { minTime: '0', maxTime: '1000' } }),
    context: { nowSeconds: 2000 },
    expected: {
      severity: 'critical',
      headline: 'Transaction has expired',
      explanationIncludes: ['expired at 1970-01-01T00:16:40.000Z', 'rejects expired transactions'],
      sourceOfTruth: 'Stellar transaction envelope time bounds',
    },
  }),
  buildAssetFixture({
    name: 'missing-time-bounds',
    description: 'The envelope has no usable maxTime, so expiry cannot be determined.',
    warningId: 'missing-time-bounds',
    explanation: baseExplanation({ timeBounds: undefined }),
    expected: {
      severity: 'warning',
      headline: 'No expiry information',
      explanationIncludes: [
        'cannot determine when it expires',
        'cannot verify how long the transaction remains valid',
      ],
      sourceOfTruth: 'Stellar transaction envelope time bounds',
    },
  }),
  buildAssetFixture({
    name: 'unsupported-operation',
    description: 'The transaction contains an operation the explanation model cannot interpret.',
    warningId: 'unsupported-operation',
    explanation: baseExplanation({
      operations: [
        {
          kind: 'unsupported',
          index: 0,
          supported: false,
          operationType: 'setOptions',
          uncertaintyReason: 'Unsupported classic operation in fixture',
          summary: 'Unsupported operation: setOptions',
        } satisfies ExplainedUnsupportedOperation,
      ],
      hasUnsupportedOperations: true,
    }),
    expected: {
      severity: 'warning',
      headline: 'Unsupported operation',
      explanationIncludes: [
        'Stellar Clear cannot verify the effects of this operation',
        NO_SAFETY_GUARANTEE,
      ],
      sourceOfTruth: 'Stellar / Soroban operation decoder',
      operationIndex: 0,
    },
  }),
  buildAssetFixture({
    name: 'unknown-issuer',
    description: 'A classic asset issuer is absent from the versioned recognized-asset source.',
    warningId: 'unknown-issuer',
    explanation: baseExplanation({
      operations: [paymentOperation('SCAM', CLASSIC_UNKNOWN_ASSET_ID)],
      hasUnsupportedAssets: true,
    }),
    context: {
      memoRequirement: { status: 'known', description: 'Memo noted', source: 'fixture-config' },
    },
    expected: {
      severity: 'warning',
      headline: 'Issuer not recognized by Stellar Clear',
      explanationIncludes: [
        ISSUER_ADDRESS,
        'cannot verify what this asset represents',
        NO_SAFETY_GUARANTEE,
      ],
      sourceOfTruth: 'stellar-clear-recognized-assets.v1',
      assetId: CLASSIC_UNKNOWN_ASSET_ID,
      operationIndex: 0,
    },
  }),
  buildAssetFixture({
    name: 'unknown-asset',
    description: 'A contract asset is absent from the versioned recognized-asset source.',
    warningId: 'unknown-asset',
    explanation: baseExplanation({
      operations: [paymentOperation('UNKNOWN_TOKEN', UNKNOWN_TOKEN_CONTRACT)],
      hasUnsupportedAssets: true,
    }),
    context: {
      memoRequirement: { status: 'known', description: 'Memo noted', source: 'fixture-config' },
    },
    expected: {
      severity: 'warning',
      headline: 'Asset not recognized by Stellar Clear',
      explanationIncludes: [
        UNKNOWN_TOKEN_CONTRACT,
        'cannot verify what it represents',
        NO_SAFETY_GUARANTEE,
      ],
      sourceOfTruth: 'stellar-clear-recognized-assets.v1',
      assetId: UNKNOWN_TOKEN_CONTRACT,
      operationIndex: 0,
    },
  }),
  buildAssetFixture({
    name: 'recognized-issuer',
    description:
      'A classic asset issuer matches the supplied recognized-asset source without implying safety.',
    warningId: 'recognized-issuer',
    explanation: baseExplanation({
      operations: [paymentOperation('USDC', CLASSIC_USDC_ASSET_ID)],
      hasUnsupportedAssets: false,
    }),
    context: {
      recognizedAssetSource: FIXTURE_RECOGNIZED_ASSET_SOURCE,
      memoRequirement: { status: 'known', description: 'Memo noted', source: 'fixture-config' },
    },
    expected: {
      severity: 'info',
      headline: 'Issuer recognized by Stellar Clear',
      explanationIncludes: ['appears in Stellar Clear', 'not an endorsement', NO_SAFETY_GUARANTEE],
      sourceOfTruth: 'stellar-clear-recognized-assets.fixture.v1',
      assetId: CLASSIC_USDC_ASSET_ID,
      operationIndex: 0,
    },
  }),
  buildAssetFixture({
    name: 'memo-requirement-known-missing',
    description: 'A supplied source declares a memo requirement, and the transaction has no memo.',
    warningId: 'memo-requirement-known',
    explanation: baseExplanation({ memoType: 'none' }),
    context: {
      memoRequirement: {
        status: 'known',
        description: 'Recipient service requires a memo ID',
        source: 'recipient-service-config',
      },
    },
    expected: {
      severity: 'warning',
      headline: 'Memo declared required but missing',
      explanationIncludes: [
        'declares that this transfer requires a memo',
        'this transaction has no memo',
        'has not independently verified',
      ],
      sourceOfTruth: 'recipient-service-config',
    },
  }),
  buildAssetFixture({
    name: 'memo-requirement-known-present',
    description:
      'A supplied source declares a memo requirement and a memo is present, without claiming it is correct.',
    warningId: 'memo-requirement-known',
    explanation: baseExplanation({ memoType: 'text' }),
    context: {
      memoRequirement: {
        status: 'known',
        description: 'Recipient service requires a memo ID',
        source: 'recipient-service-config',
      },
    },
    expected: {
      severity: 'info',
      headline: 'Memo requirement declared',
      explanationIncludes: [
        'includes a memo of type "text"',
        'has not independently verified',
        'whether this memo satisfies it',
      ],
      sourceOfTruth: 'recipient-service-config',
    },
  }),
  buildAssetFixture({
    name: 'memo-requirement-unverified',
    description:
      'No memo requirement source is available, so Stellar Clear states it could not verify one.',
    warningId: 'memo-requirement-unverified',
    explanation: baseExplanation({ memoType: 'none' }),
    expected: {
      severity: 'info',
      headline: 'Memo requirement not verified',
      explanationIncludes: [
        'could not verify whether the recipient requires a memo',
        'funds may not reach the intended recipient',
      ],
      sourceOfTruth: 'Memo requirement (unverified)',
    },
  }),
]);

export function findFixtureWarning(fixture: TransactionWarningFixture): ReviewWarning | undefined {
  return fixture.report.warnings.find((warning) => warning.id === fixture.warningId);
}
