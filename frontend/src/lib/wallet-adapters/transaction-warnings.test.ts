// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  Account,
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
} from '@stellar/stellar-sdk';
import {
  MAX_XDR_BASE64_LENGTH,
  TransactionExplanationError,
  explainTransactionEnvelope,
  type TransactionExplanation,
} from './transaction-explanation';
import {
  RECOGNIZED_ASSET_SOURCE,
  RECOGNIZED_ASSET_SOURCE_VERSION,
  extractIssuerFromAssetId,
  resolveRecognizedAsset,
  type RecognizedAssetSource,
} from './recognized-assets';
import {
  TRANSACTION_WARNING_IDS,
  TRANSACTION_WARNING_MODEL_VERSION,
  UNCERTAINTY_LANGUAGE,
  buildTransactionWarnings,
  buildTransactionWarningsForError,
  buildTransactionWarningsFromEnvelope,
  warningsForExplanationError,
  type ReviewWarning,
  type TransactionWarningReport,
} from './transaction-warnings';

// Deterministic Testnet fixtures (fixed 32-byte seeds — never real keys).
const SOURCE_KP = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1));
const RECIPIENT_KP = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2));
const ISSUER_KP = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 5));

const UNKNOWN_TOKEN_CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 9));
const CLASSIC_USDC_ASSET_ID = `USDC:${ISSUER_KP.publicKey()}`;

function buildClassicPaymentXdr(
  asset: Asset,
  options: { sequence?: string; networkPassphrase?: string } = {},
): string {
  const account = new Account(SOURCE_KP.publicKey(), options.sequence ?? '100');
  return new TransactionBuilder(account, {
    fee: '100000',
    networkPassphrase: options.networkPassphrase ?? Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        destination: RECIPIENT_KP.publicKey(),
        asset,
        amount: '10.0000000',
      }),
    )
    .setTimeout(60)
    .build()
    .toXDR();
}

function buildSorobanTransferXdr(contractId: string): string {
  const account = new Account(SOURCE_KP.publicKey(), '200');
  const contract = new Contract(contractId);
  return new TransactionBuilder(account, {
    fee: '100000',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      contract.call(
        'transfer',
        new Address(SOURCE_KP.publicKey()).toScVal(),
        new Address(RECIPIENT_KP.publicKey()).toScVal(),
        nativeToScVal(10_000_000n, { type: 'i128' }),
      ),
    )
    .setTimeout(60)
    .build()
    .toXDR();
}

function buildUnsupportedOperationXdr(): string {
  const account = new Account(SOURCE_KP.publicKey(), '300');
  return new TransactionBuilder(account, {
    fee: '100000',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.setOptions({ masterWeight: 0 }))
    .setTimeout(60)
    .build()
    .toXDR();
}

function buildMultiPaymentXdr(count: number): string {
  const account = new Account(SOURCE_KP.publicKey(), '400');
  const builder = new TransactionBuilder(account, {
    fee: '100000',
    networkPassphrase: Networks.TESTNET,
  });
  for (let i = 0; i < count; i++) {
    builder.addOperation(
      Operation.payment({
        destination: RECIPIENT_KP.publicKey(),
        asset: Asset.native(),
        amount: '1',
      }),
    );
  }
  return builder.setTimeout(60).build().toXDR();
}

function explain(xdrStr: string, networkPassphrase = Networks.TESTNET): TransactionExplanation {
  return explainTransactionEnvelope(xdrStr, { networkPassphrase });
}

function findWarning(
  report: TransactionWarningReport,
  id: ReviewWarning['id'],
): ReviewWarning | undefined {
  return report.warnings.find((warning) => warning.id === id);
}

describe('recognized-asset source (issue #349)', () => {
  it('is versioned and documents that presence is not an endorsement', () => {
    expect(RECOGNIZED_ASSET_SOURCE.version).toBe(RECOGNIZED_ASSET_SOURCE_VERSION);
    expect(RECOGNIZED_ASSET_SOURCE.description).toMatch(/not an endorsement/i);
    expect(resolveRecognizedAsset('native')?.code).toBe('XLM');
    expect(resolveRecognizedAsset(UNKNOWN_TOKEN_CONTRACT)).toBeUndefined();
  });

  it('extracts issuers only from classic CODE:ISSUER identifiers', () => {
    expect(extractIssuerFromAssetId(CLASSIC_USDC_ASSET_ID)).toBe(ISSUER_KP.publicKey());
    expect(extractIssuerFromAssetId('native')).toBeUndefined();
    expect(extractIssuerFromAssetId(UNKNOWN_TOKEN_CONTRACT)).toBeUndefined();
  });

  it('never resolves Object.prototype properties as recognized assets', () => {
    for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      expect(resolveRecognizedAsset(key)).toBeUndefined();
    }
  });
});

describe('buildTransactionWarnings (issue #349)', () => {
  it('never emits asset warnings for a recognized native asset and reports memo guidance', () => {
    const report = buildTransactionWarnings(explain(buildClassicPaymentXdr(Asset.native())));
    expect(report.version).toBe(TRANSACTION_WARNING_MODEL_VERSION);
    expect(report.warnings.map((w) => w.id)).toEqual(['memo-requirement-unverified']);
    expect(report.highestSeverity).toBe('info');
    expect(report.recognizedAssetSourceVersion).toBe(RECOGNIZED_ASSET_SOURCE_VERSION);
  });

  it('warns with approved uncertainty language when an issuer is not recognized', () => {
    const customAsset = new Asset('SCAM', ISSUER_KP.publicKey());
    const report = buildTransactionWarnings(explain(buildClassicPaymentXdr(customAsset)));

    const warning = findWarning(report, 'unknown-issuer');
    expect(warning).toBeDefined();
    expect(warning).toMatchObject({
      id: 'unknown-issuer',
      severity: 'warning',
      headline: UNCERTAINTY_LANGUAGE.issuerNotRecognized,
      sourceOfTruth: RECOGNIZED_ASSET_SOURCE_VERSION,
      assetId: `SCAM:${ISSUER_KP.publicKey()}`,
    });
    expect(warning?.explanation).toContain(ISSUER_KP.publicKey());
    expect(warning?.explanation).toContain(UNCERTAINTY_LANGUAGE.noSafetyGuarantee);
  });

  it('warns with approved uncertainty language when an asset is not recognized', () => {
    const report = buildTransactionWarnings(
      explain(buildSorobanTransferXdr(UNKNOWN_TOKEN_CONTRACT)),
    );

    const warning = findWarning(report, 'unknown-asset');
    expect(warning).toMatchObject({
      id: 'unknown-asset',
      severity: 'warning',
      headline: UNCERTAINTY_LANGUAGE.assetNotRecognized,
      sourceOfTruth: RECOGNIZED_ASSET_SOURCE_VERSION,
      assetId: UNKNOWN_TOKEN_CONTRACT,
    });
    expect(warning?.explanation).toContain(UNCERTAINTY_LANGUAGE.noSafetyGuarantee);
  });

  it('shows a recognized issuer without labelling the asset safe', () => {
    const source: RecognizedAssetSource = {
      version: 'test-recognized-assets.v1',
      updatedAt: '2026-01-01',
      description: 'test source',
      assets: {
        native: { assetId: 'native', code: 'XLM', decimals: 7, kind: 'native' },
        [CLASSIC_USDC_ASSET_ID]: {
          assetId: CLASSIC_USDC_ASSET_ID,
          code: 'USDC',
          decimals: 7,
          kind: 'classic',
          issuer: ISSUER_KP.publicKey(),
        },
      },
    };

    const report = buildTransactionWarnings(
      explain(buildClassicPaymentXdr(new Asset('USDC', ISSUER_KP.publicKey()))),
      { recognizedAssetSource: source },
    );

    const warning = findWarning(report, 'recognized-issuer');
    expect(warning).toMatchObject({
      id: 'recognized-issuer',
      severity: 'info',
      headline: UNCERTAINTY_LANGUAGE.issuerRecognized,
      sourceOfTruth: 'test-recognized-assets.v1',
      assetId: CLASSIC_USDC_ASSET_ID,
    });
    expect(warning?.explanation).toContain(UNCERTAINTY_LANGUAGE.noSafetyGuarantee);
  });

  it('covers an expired transaction', () => {
    const base = explain(buildClassicPaymentXdr(Asset.native()));
    const expired: TransactionExplanation = {
      ...base,
      timeBounds: { minTime: '0', maxTime: '1000' },
    };

    const report = buildTransactionWarnings(expired, { nowSeconds: 2000 });
    const warning = findWarning(report, 'expired-transaction');
    expect(warning?.severity).toBe('critical');
    expect(warning?.sourceOfTruth).toBe('Stellar transaction envelope time bounds');
    expect(warning?.explanation).toContain('expired');
  });

  it('covers a transaction that lacks enough timing information', () => {
    const base = explain(buildClassicPaymentXdr(Asset.native()));
    const noBounds: TransactionExplanation = { ...base, timeBounds: undefined };

    const report = buildTransactionWarnings(noBounds, { nowSeconds: 2000 });
    const warning = findWarning(report, 'missing-time-bounds');
    expect(warning?.severity).toBe('warning');
    expect(warning?.explanation).toContain('cannot determine when it expires');
  });

  it('covers a transaction targeting a different selected network', () => {
    const base = explain(buildClassicPaymentXdr(Asset.native()));
    const report = buildTransactionWarnings(base, {
      selectedNetworkPassphrase: Networks.PUBLIC,
    });

    const warning = findWarning(report, 'network-mismatch');
    expect(warning?.severity).toBe('critical');
    expect(warning?.sourceOfTruth).toBe('Selected network setting');
    expect(report.highestSeverity).toBe('critical');
  });

  it('covers unsupported operations', () => {
    const report = buildTransactionWarnings(explain(buildUnsupportedOperationXdr()));
    const warning = findWarning(report, 'unsupported-operation');
    expect(warning?.severity).toBe('warning');
    expect(warning?.operationIndex).toBe(0);
    expect(warning?.sourceOfTruth).toBe('Stellar / Soroban operation decoder');
  });

  it('distinguishes a declared memo requirement from an unverified one', () => {
    const base = explain(buildClassicPaymentXdr(Asset.native()));

    const known = buildTransactionWarnings(base, {
      memoRequirement: {
        status: 'known',
        description: 'Recipient service requires a memo ID',
        source: 'recipient-service-config',
      },
    });
    const knownWarning = findWarning(known, 'memo-requirement-known');
    expect(knownWarning?.severity).toBe('warning');
    expect(knownWarning?.explanation).toContain('declares that this transfer requires a memo');
    expect(knownWarning?.explanation).toContain('this transaction has no memo');
    expect(knownWarning?.explanation).toContain('has not independently verified');
    expect(knownWarning?.sourceOfTruth).toBe('recipient-service-config');

    const unverified = buildTransactionWarnings(base, {
      memoRequirement: { status: 'unverified' },
    });
    const unverifiedWarning = findWarning(unverified, 'memo-requirement-unverified');
    expect(unverifiedWarning?.severity).toBe('info');
    expect(unverifiedWarning?.explanation).toContain('could not verify');
    expect(unverifiedWarning?.explanation).toContain('funds may not reach the intended recipient');
  });

  it('does not overstate a memo that is present when the requirement is declared', () => {
    const base: TransactionExplanation = {
      ...explain(buildClassicPaymentXdr(Asset.native())),
      memoType: 'text',
    };
    const report = buildTransactionWarnings(base, {
      memoRequirement: {
        status: 'known',
        description: 'Recipient service requires a memo ID',
        source: 'recipient-service-config',
      },
    });
    const warning = findWarning(report, 'memo-requirement-known');
    expect(warning?.severity).toBe('info');
    expect(warning?.explanation).toContain('includes a memo of type "text"');
    expect(warning?.explanation).toContain('has not independently verified');
    expect(warning?.explanation).toContain('whether this memo satisfies it');
    expect(`${warning?.headline} ${warning?.explanation}`).not.toMatch(
      /\b(?:memo is|memo was)\s+(?:verified|valid|correct|accepted)\b/i,
    );
  });

  it('treats a zero maxTime as missing timing information and tolerates large timestamps', () => {
    const base = explain(buildClassicPaymentXdr(Asset.native()));
    const zeroMaxTime: TransactionExplanation = {
      ...base,
      timeBounds: { minTime: '0', maxTime: '0' },
    };
    const zeroReport = buildTransactionWarnings(zeroMaxTime, { nowSeconds: 2000 });
    expect(findWarning(zeroReport, 'missing-time-bounds')).toBeDefined();
    expect(findWarning(zeroReport, 'expired-transaction')).toBeUndefined();

    const hugeMaxTime: TransactionExplanation = {
      ...base,
      timeBounds: { minTime: '0', maxTime: '18446744073709551615' },
    };
    expect(() => buildTransactionWarnings(hugeMaxTime, { nowSeconds: 2000 })).not.toThrow();
    expect(
      findWarning(
        buildTransactionWarnings(hugeMaxTime, { nowSeconds: 2000 }),
        'expired-transaction',
      ),
    ).toBeUndefined();

    const hugeExpired: TransactionExplanation = {
      ...base,
      timeBounds: { minTime: '0', maxTime: '18446744073709551615' },
    };
    const hugeExpiredWarning = findWarning(
      buildTransactionWarnings(hugeExpired, { nowSeconds: 1e20 }),
      'expired-transaction',
    );
    expect(hugeExpiredWarning?.explanation).toContain('18446744073709551615');
  });

  it('is deterministic for the same inputs', () => {
    const xdrStr = buildClassicPaymentXdr(new Asset('SCAM', ISSUER_KP.publicKey()));
    const first = buildTransactionWarnings(explain(xdrStr));
    const second = buildTransactionWarnings(explain(xdrStr));
    expect(first).toEqual(second);
  });
});

describe('malformed, oversized, excessive, and unsupported-network states (issue #349)', () => {
  it('maps a malformed envelope to a structured warning instead of throwing', () => {
    const report = buildTransactionWarningsFromEnvelope('not-valid-xdr!!!');
    expect(findWarning(report, 'malformed-transaction')?.severity).toBe('critical');
  });

  it('maps an oversized envelope to a structured warning', () => {
    const report = buildTransactionWarningsFromEnvelope('A'.repeat(MAX_XDR_BASE64_LENGTH + 1));
    expect(findWarning(report, 'oversized-transaction')?.severity).toBe('critical');
  });

  it('maps too many operations to a structured warning', () => {
    const report = buildTransactionWarningsFromEnvelope(buildMultiPaymentXdr(4), {
      maxOperations: 3,
    });
    expect(findWarning(report, 'too-many-operations')?.severity).toBe('warning');
  });

  it('maps an unsupported network to a structured warning', () => {
    const mainnetXdr = buildClassicPaymentXdr(Asset.native(), {
      networkPassphrase: Networks.PUBLIC,
    });
    const report = buildTransactionWarningsFromEnvelope(mainnetXdr, {
      networkPassphrase: Networks.PUBLIC,
    });
    expect(findWarning(report, 'unsupported-network')?.severity).toBe('critical');
  });

  it('maps an unknown explanation error to the malformed warning', () => {
    const warnings = warningsForExplanationError(
      new TransactionExplanationError('INVALID_XDR', 'x'),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].id).toBe('malformed-transaction');
  });

  it('maps UNSUPPORTED_OPERATION errors to an unsupported-operation warning, not malformed', () => {
    const warnings = warningsForExplanationError(
      new TransactionExplanationError('UNSUPPORTED_OPERATION', 'x'),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      id: 'unsupported-operation',
      severity: 'warning',
      headline: 'Unsupported operation',
      sourceOfTruth: 'Stellar / Soroban operation decoder',
    });
  });

  it('builds a versioned report for explanation errors via buildTransactionWarningsForError', () => {
    const report = buildTransactionWarningsForError(
      new TransactionExplanationError('UNSUPPORTED_NETWORK', 'x'),
    );
    expect(report.version).toBe(TRANSACTION_WARNING_MODEL_VERSION);
    expect(report.recognizedAssetSourceVersion).toBe(RECOGNIZED_ASSET_SOURCE_VERSION);
    expect(report.highestSeverity).toBe('critical');
    expect(report.counts).toEqual({ critical: 1, warning: 0, info: 0 });
    expect(report.warnings.map((warning) => warning.id)).toEqual(['unsupported-network']);
  });
});

describe('warning shape and language guards (issue #349)', () => {
  const scenarios: ReviewWarning[] = [
    ...buildTransactionWarnings(
      explain(buildClassicPaymentXdr(new Asset('SCAM', ISSUER_KP.publicKey()))),
    ).warnings,
    ...buildTransactionWarnings(explain(buildSorobanTransferXdr(UNKNOWN_TOKEN_CONTRACT))).warnings,
    ...buildTransactionWarnings(explain(buildUnsupportedOperationXdr())).warnings,
    ...buildTransactionWarnings(explain(buildClassicPaymentXdr(Asset.native())), {
      selectedNetworkPassphrase: Networks.PUBLIC,
      memoRequirement: { status: 'known', description: 'needs memo', source: 'config' },
    }).warnings,
    ...warningsForExplanationError(new TransactionExplanationError('OVERSIZED_INPUT', 'x')),
    ...warningsForExplanationError(new TransactionExplanationError('TOO_MANY_OPERATIONS', 'x')),
    ...warningsForExplanationError(new TransactionExplanationError('UNSUPPORTED_NETWORK', 'x')),
    ...warningsForExplanationError(new TransactionExplanationError('INVALID_XDR', 'x')),
  ];

  it('every warning exposes a stable id, severity, headline, explanation, and source of truth', () => {
    expect(scenarios.length).toBeGreaterThan(0);
    for (const warning of scenarios) {
      expect(typeof warning.id).toBe('string');
      expect(warning.id.length).toBeGreaterThan(0);
      expect(['critical', 'warning', 'info']).toContain(warning.severity);
      expect(warning.headline.length).toBeGreaterThan(0);
      expect(warning.explanation.length).toBeGreaterThan(0);
      expect(warning.sourceOfTruth.length).toBeGreaterThan(0);
    }
  });

  it('never phrases a warning as a safety guarantee or financial advice', () => {
    const affirmativeClaim =
      /\b(?:is|are|was|were)\s+(?:safe|legitimate|trusted|guaranteed)\b|\bguaranteed\b|\blegitimate\b|\btrusted\b|\bverified as\b|\brisk[- ]free\b|\bwe recommend\b|\byou should (?:buy|sell|invest|send|sign)\b|\bsafe to sign\b/i;
    for (const warning of scenarios) {
      expect(`${warning.headline} ${warning.explanation}`).not.toMatch(affirmativeClaim);
    }
  });

  it('exposes the full stable warning identifier list without duplicates', () => {
    expect(new Set(TRANSACTION_WARNING_IDS).size).toBe(TRANSACTION_WARNING_IDS.length);
    expect(TRANSACTION_WARNING_IDS).toEqual(
      expect.arrayContaining([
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
      ]),
    );
  });
});

describe('Stellar Clear documentation guards (issue #349)', () => {
  const readDoc = (relativePath: string): string =>
    readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');

  it('documents the trust-and-language rules, approved uncertainty language, and every warning id', () => {
    const plan = readDoc('../../../../docs/stellar-clear-product-plan.md');
    expect(plan).toContain(RECOGNIZED_ASSET_SOURCE_VERSION);
    expect(plan).toContain(TRANSACTION_WARNING_MODEL_VERSION);
    expect(plan).toContain('not financial advice');
    expect(plan).toContain('Security and language review record');
    for (const phrase of Object.values(UNCERTAINTY_LANGUAGE)) {
      expect(plan).toContain(phrase);
    }
    for (const id of TRANSACTION_WARNING_IDS) {
      expect(plan).toContain(`\`${id}\``);
    }
  });

  it('documents the versioned recognized-asset issuer source and its non-endorsement meaning', () => {
    const sourceDoc = readDoc('../../../../docs/stellar-clear-recognized-assets.md');
    expect(sourceDoc).toContain(RECOGNIZED_ASSET_SOURCE_VERSION);
    expect(sourceDoc).toMatch(/not an endorsement/i);
    for (const assetId of Object.keys(RECOGNIZED_ASSET_SOURCE.assets)) {
      expect(sourceDoc).toContain(assetId);
    }
  });
});
