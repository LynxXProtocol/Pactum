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
  xdr,
} from '@stellar/stellar-sdk';
import {
  MAX_XDR_BASE64_LENGTH,
  TransactionExplanationError,
  assertExplanationMatchesIntent,
  explainTransactionEnvelope,
} from './transaction-explanation';

// Deterministic Stellar Testnet fixtures (derived from fixed 32-byte seeds — never real keys)
const SOURCE_KP = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1));
const RECIPIENT_KP = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2));
const FEE_SPONSOR_KP = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3));
const OP_SOURCE_KP = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 4));
const ISSUER_KP = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 5));

const TESTNET_USDC_CONTRACT =
  'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const PACTUM_CONTRACT =
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const UNKNOWN_TOKEN_CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 9));

function buildSorobanTxXdr(params: {
  contractId?: string;
  method?: string;
  args?: xdr.ScVal[];
  sequence?: string;
  networkPassphrase?: string;
  opSource?: string;
}): string {
  const account = new Account(SOURCE_KP.publicKey(), params.sequence ?? '100');
  const contract = new Contract(params.contractId ?? PACTUM_CONTRACT);
  const op = contract.call(params.method ?? 'attest', ...(params.args ?? []));
  if (params.opSource) {
    (op as unknown as { source?: string }).source = params.opSource;
  }
  const tx = new TransactionBuilder(account, {
    fee: '100000',
    networkPassphrase: params.networkPassphrase ?? Networks.TESTNET,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();
  return tx.toXDR();
}

describe('explainTransactionEnvelope (PACT-058)', () => {
  it('decodes an expected Soroban pact contract call with canonical hash and signer roles', () => {
    const xdrStr = buildSorobanTxXdr({
      contractId: PACTUM_CONTRACT,
      method: 'attest',
      args: [
        xdr.ScVal.scvU64(xdr.Uint64.fromString('42')),
        xdr.ScVal.scvSymbol('delivered'),
      ],
      sequence: '100',
    });

    const explanation = explainTransactionEnvelope(xdrStr, {
      networkPassphrase: Networks.TESTNET,
      signerAddress: SOURCE_KP.publicKey(),
      expectedContractIds: [PACTUM_CONTRACT],
    });

    expect(explanation.envelopeType).toBe('tx_v1');
    expect(explanation.txHash).toMatch(/^[0-9a-f]{64}$/);
    expect(explanation.sourceAccount).toBe(SOURCE_KP.publicKey());
    expect(explanation.sequence).toBe('101');
    expect(explanation.hasUnsupportedOperations).toBe(false);
    expect(explanation.hasUnsupportedAssets).toBe(false);
    expect(explanation.canAutoApprove).toBe(true);
    expect(explanation.operations).toHaveLength(1);

    const op = explanation.operations[0];
    expect(op.kind).toBe('contract_call');
    if (op.kind === 'contract_call') {
      expect(op.contractId).toBe(PACTUM_CONTRACT);
      expect(op.expectedContract).toBe(true);
      expect(op.functionName).toBe('attest');
      expect(op.knownAction).toBe(true);
      expect(op.actionLabel).toBe('Attest pact outcome');
      expect(op.argsSummary).toEqual(['42', 'delivered']);
    }

    expect(explanation.signerRoles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          address: SOURCE_KP.publicKey(),
          role: 'tx_source',
          isConnectedUser: true,
        }),
        expect.objectContaining({
          address: SOURCE_KP.publicKey(),
          role: 'fee_payer',
          isConnectedUser: true,
        }),
      ]),
    );

    // Canonical intent assertion passes for matching intent
    expect(() =>
      assertExplanationMatchesIntent(explanation, {
        txHash: explanation.txHash,
        networkPassphrase: Networks.TESTNET,
        signerAddress: SOURCE_KP.publicKey(),
        expectedSequence: '101',
        contractId: PACTUM_CONTRACT,
        functionName: 'attest',
      }),
    ).not.toThrow();
  });

  it('decodes SEP-41 token transfer asset, exact amount, sender, and recipient', () => {
    const xdrStr = buildSorobanTxXdr({
      contractId: TESTNET_USDC_CONTRACT,
      method: 'transfer',
      args: [
        new Address(SOURCE_KP.publicKey()).toScVal(),
        new Address(RECIPIENT_KP.publicKey()).toScVal(),
        nativeToScVal(25_500_000n, { type: 'i128' }), // 2.55 USDC
      ],
    });

    const explanation = explainTransactionEnvelope(xdrStr, {
      networkPassphrase: Networks.TESTNET,
      signerAddress: SOURCE_KP.publicKey(),
      expectedContractIds: [TESTNET_USDC_CONTRACT],
    });

    expect(explanation.canAutoApprove).toBe(true);
    const op = explanation.operations[0];
    expect(op.kind).toBe('contract_call');
    if (op.kind === 'contract_call') {
      expect(op.sender).toBe(SOURCE_KP.publicKey());
      expect(op.recipient).toBe(RECIPIENT_KP.publicKey());
      expect(op.transfer).toEqual({
        assetCode: 'USDC',
        assetId: TESTNET_USDC_CONTRACT,
        amountRaw: '25500000',
        amountFormatted: '2.55',
        decimals: 7,
        assetSupported: true,
      });
    }

    expect(() =>
      assertExplanationMatchesIntent(explanation, {
        contractId: TESTNET_USDC_CONTRACT,
        functionName: 'transfer',
        recipient: RECIPIENT_KP.publicKey(),
        assetId: TESTNET_USDC_CONTRACT,
        amountRaw: '25500000',
      }),
    ).not.toThrow();
  });

  it('decodes fee-bump transactions with outer fee payer and inner operation details', () => {
    const innerAccount = new Account(SOURCE_KP.publicKey(), '200');
    const contract = new Contract(PACTUM_CONTRACT);
    const innerTx = new TransactionBuilder(innerAccount, {
      fee: '100000',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        contract.call(
          'release',
          xdr.ScVal.scvU64(xdr.Uint64.fromString('7')),
        ),
      )
      .setTimeout(60)
      .build();

    const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
      FEE_SPONSOR_KP.publicKey(),
      '500000',
      innerTx,
      Networks.TESTNET,
    );

    const explanation = explainTransactionEnvelope(feeBumpTx.toXDR(), {
      networkPassphrase: Networks.TESTNET,
      signerAddress: SOURCE_KP.publicKey(),
      expectedContractIds: [PACTUM_CONTRACT],
    });

    expect(explanation.envelopeType).toBe('fee_bump');
    expect(explanation.feeBump).toEqual({
      feeSource: FEE_SPONSOR_KP.publicKey(),
      maxFeeStroops: '1000000',
      innerTxHash: innerTx.hash().toString('hex'),
      outerSignatureCount: 0,
    });
    expect(explanation.signerRoles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          address: SOURCE_KP.publicKey(),
          role: 'tx_source',
          isConnectedUser: true,
        }),
        expect.objectContaining({
          address: FEE_SPONSOR_KP.publicKey(),
          role: 'fee_payer',
          isConnectedUser: false,
        }),
      ]),
    );
    expect(explanation.summary).toContain('Fee-bump (1000000 stroops max)');
  });

  it('preserves unsupported-operation uncertainty and fails closed on intent check', () => {
    const account = new Account(SOURCE_KP.publicKey(), '300');
    const tx = new TransactionBuilder(account, {
      fee: '100000',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.setOptions({
          masterWeight: 0,
          source: OP_SOURCE_KP.publicKey(),
        }),
      )
      .setTimeout(60)
      .build();

    const explanation = explainTransactionEnvelope(tx.toXDR(), {
      networkPassphrase: Networks.TESTNET,
      signerAddress: SOURCE_KP.publicKey(),
    });

    expect(explanation.hasUnsupportedOperations).toBe(true);
    expect(explanation.canAutoApprove).toBe(false);
    expect(explanation.uncertaintyWarnings.length).toBeGreaterThan(0);
    expect(explanation.operations[0]).toMatchObject({
      kind: 'unsupported',
      supported: false,
      operationType: 'setOptions',
    });
    expect(explanation.signerRoles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          address: OP_SOURCE_KP.publicKey(),
          role: 'op_source',
          operationIndex: 0,
        }),
      ]),
    );

    expect(() =>
      assertExplanationMatchesIntent(explanation, {
        signerAddress: SOURCE_KP.publicKey(),
      }),
    ).toThrow(TransactionExplanationError);

    try {
      assertExplanationMatchesIntent(explanation, {});
    } catch (err) {
      expect((err as TransactionExplanationError).code).toBe(
        'UNSUPPORTED_OPERATION',
      );
    }
  });

  it('rejects oversized XDR input, excessive operations, malformed XDR, and unsupported networks', () => {
    // 1. Oversized base64 input
    const oversized = 'A'.repeat(MAX_XDR_BASE64_LENGTH + 1);
    expect(() => explainTransactionEnvelope(oversized)).toThrow(
      TransactionExplanationError,
    );
    try {
      explainTransactionEnvelope(oversized);
    } catch (err) {
      expect((err as TransactionExplanationError).code).toBe('OVERSIZED_INPUT');
    }

    // 2. Malformed XDR
    expect(() => explainTransactionEnvelope('not-valid-xdr!!!')).toThrow(
      TransactionExplanationError,
    );

    // 3. Unsupported network (Mainnet)
    const mainnetXdr = buildSorobanTxXdr({
      networkPassphrase: Networks.PUBLIC,
    });
    try {
      explainTransactionEnvelope(mainnetXdr, {
        networkPassphrase: Networks.PUBLIC,
      });
      expect.fail('Expected UNSUPPORTED_NETWORK error');
    } catch (err) {
      expect(err).toBeInstanceOf(TransactionExplanationError);
      expect((err as TransactionExplanationError).code).toBe(
        'UNSUPPORTED_NETWORK',
      );
    }

    // 4. Too many operations (> maxOperations)
    const account = new Account(SOURCE_KP.publicKey(), '400');
    const builder = new TransactionBuilder(account, {
      fee: '100000',
      networkPassphrase: Networks.TESTNET,
    });
    for (let i = 0; i < 4; i++) {
      builder.addOperation(
        Operation.payment({
          destination: RECIPIENT_KP.publicKey(),
          asset: Asset.native(),
          amount: '1',
        }),
      );
    }
    const multiOpXdr = builder.setTimeout(60).build().toXDR();
    try {
      explainTransactionEnvelope(multiOpXdr, { maxOperations: 3 });
      expect.fail('Expected TOO_MANY_OPERATIONS error');
    } catch (err) {
      expect(err).toBeInstanceOf(TransactionExplanationError);
      expect((err as TransactionExplanationError).code).toBe(
        'TOO_MANY_OPERATIONS',
      );
    }
  });

  it('flags unsupported classic and Soroban assets and fails closed on intent check', () => {
    // Classic unknown asset
    const account = new Account(SOURCE_KP.publicKey(), '500');
    const customAsset = new Asset('SCAM', ISSUER_KP.publicKey());
    const classicTx = new TransactionBuilder(account, {
      fee: '100000',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: RECIPIENT_KP.publicKey(),
          asset: customAsset,
          amount: '10.0000000',
        }),
      )
      .setTimeout(60)
      .build();

    const classicExp = explainTransactionEnvelope(classicTx.toXDR());
    expect(classicExp.hasUnsupportedAssets).toBe(true);
    expect(classicExp.canAutoApprove).toBe(false);
    expect(() => assertExplanationMatchesIntent(classicExp, {})).toThrow(
      TransactionExplanationError,
    );

    // Soroban unknown token contract
    const unknownTokenXdr = buildSorobanTxXdr({
      contractId: UNKNOWN_TOKEN_CONTRACT,
      method: 'transfer',
      args: [
        new Address(SOURCE_KP.publicKey()).toScVal(),
        new Address(RECIPIENT_KP.publicKey()).toScVal(),
        nativeToScVal(10_000_000n, { type: 'i128' }),
      ],
    });
    const sorobanExp = explainTransactionEnvelope(unknownTokenXdr);
    expect(sorobanExp.hasUnsupportedAssets).toBe(true);
    expect(sorobanExp.canAutoApprove).toBe(false);
  });

  it('detects stale sequence, duplicate/retry determinism, and intent divergence', () => {
    const xdrStr = buildSorobanTxXdr({
      contractId: TESTNET_USDC_CONTRACT,
      method: 'transfer',
      args: [
        new Address(SOURCE_KP.publicKey()).toScVal(),
        new Address(RECIPIENT_KP.publicKey()).toScVal(),
        nativeToScVal(5_000_000n, { type: 'i128' }),
      ],
      sequence: '700',
    });

    // Retry / duplicate submission determinism: identical canonical hash
    const exp1 = explainTransactionEnvelope(xdrStr);
    const exp2 = explainTransactionEnvelope(xdrStr);
    expect(exp1.txHash).toBe(exp2.txHash);

    // Stale state: expectedSequence mismatch
    expect(() =>
      assertExplanationMatchesIntent(exp1, { expectedSequence: '702' }),
    ).toThrow(/Stale transaction sequence/);

    // Altered recipient mismatch
    expect(() =>
      assertExplanationMatchesIntent(exp1, {
        recipient: FEE_SPONSOR_KP.publicKey(),
      }),
    ).toThrow(/differs from the displayed intent/);

    // Altered amount mismatch
    expect(() =>
      assertExplanationMatchesIntent(exp1, { amountRaw: '9999999' }),
    ).toThrow(/differs from the displayed intent/);

    // Altered canonical hash mismatch
    expect(() =>
      assertExplanationMatchesIntent(exp1, { txHash: '0'.repeat(64) }),
    ).toThrow(/Canonical transaction hash/);
  });

  it('redacts long private string arguments so private agreement text is not exposed', () => {
    const privateAgreementText = `CONFIDENTIAL_AGREEMENT_${'x'.repeat(120)}`;
    const xdrStr = buildSorobanTxXdr({
      contractId: PACTUM_CONTRACT,
      method: 'dispute',
      args: [
        xdr.ScVal.scvU64(xdr.Uint64.fromString('9')),
        xdr.ScVal.scvString(privateAgreementText),
      ],
    });

    const explanation = explainTransactionEnvelope(xdrStr, {
      expectedContractIds: [PACTUM_CONTRACT],
    });
    const serialized = JSON.stringify(explanation);
    expect(serialized).not.toContain('CONFIDENTIAL_AGREEMENT');
    expect(serialized).toContain('<redacted-string:');
  });
});
