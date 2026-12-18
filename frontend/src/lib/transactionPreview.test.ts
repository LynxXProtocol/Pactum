import { describe, expect, it, vi } from 'vitest';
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
import { explainTransactionEnvelope } from './wallet-adapters/transaction-explanation';
import {
  TransactionPreviewBlockedError,
  buildTransactionPreview,
  formatPreviewAmount,
  requireTransactionPreviewApproval,
  DISPUTE_STAKE_AMOUNT_RAW,
  type MoneyActionIntent,
} from './transactionPreview';

const SIGNER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 11));
const SELLER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 12));
const OTHER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 13));
const PACTUM_CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const USDC_CONTRACT = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
// Prepared transactions carry a real 60s envelope timeout, so anchor to now.
const NOW = Date.now();

function sorobanXdr(method: string, args: xdr.ScVal[] = [], contractId = PACTUM_CONTRACT): string {
  const account = new Account(SIGNER.publicKey(), '100');
  const tx = new TransactionBuilder(account, {
    fee: '100000',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  return tx.toXDR();
}

function explain(xdrStr: string) {
  return explainTransactionEnvelope(xdrStr, {
    networkPassphrase: Networks.TESTNET,
    signerAddress: SIGNER.publicKey(),
    expectedContractIds: [PACTUM_CONTRACT, USDC_CONTRACT],
  });
}

const fundIntent: MoneyActionIntent = {
  action: 'fund',
  signerAddress: SIGNER.publicKey(),
  networkPassphrase: Networks.TESTNET,
  token: { code: 'USDC', assetId: USDC_CONTRACT, decimals: 7, supported: true },
  amounts: [{ label: 'Escrow amount', amountRaw: '2500000000' }],
  destination: SELLER.publicKey(),
  destinationLabel: 'Escrow for seller',
  contractId: USDC_CONTRACT,
  functionName: 'transfer',
  preparedAtMs: NOW,
};

function transferXdr(to: string, amount: bigint): string {
  return sorobanXdr(
    'transfer',
    [
      Address.fromString(SIGNER.publicKey()).toScVal(),
      Address.fromString(to).toScVal(),
      nativeToScVal(amount, { type: 'i128' }),
    ],
    USDC_CONTRACT,
  );
}

describe('buildTransactionPreview (PACT-105)', () => {
  it('is ready and names signer, network, token, amount, destination and warnings', () => {
    const preview = buildTransactionPreview({
      intent: fundIntent,
      explanation: explain(transferXdr(SELLER.publicKey(), 2500000000n)),
      nowMs: NOW,
    });
    expect(preview.status).toBe('ready');
    expect(preview.canConfirm).toBe(true);
    expect(preview.signerAddress).toBe(SIGNER.publicKey());
    expect(preview.networkLabel).toBe('Stellar Testnet');
    expect(preview.token?.code).toBe('USDC');
    expect(preview.amounts[0].formatted).toBe('250');
    expect(preview.destination).toBe(SELLER.publicKey());
    expect(preview.warnings.join(' ')).toContain('Testnet');
    expect(preview.feeStroops).toBe('100000');
    // Diagnostics never carry addresses or amounts.
    expect(preview.diagnosticCode).toBe('tx-preview:fund:ready');
    expect(preview.diagnosticCode).not.toContain(SIGNER.publicKey());
  });

  it('blocks destination, amount and signer intent mismatches', () => {
    const wrongDestination = buildTransactionPreview({
      intent: fundIntent,
      explanation: explain(transferXdr(OTHER.publicKey(), 2500000000n)),
      nowMs: NOW,
    });
    expect(wrongDestination.canConfirm).toBe(false);
    expect(wrongDestination.blockers.map((b) => b.code)).toContain('INTENT_MISMATCH');

    const wrongAmount = buildTransactionPreview({
      intent: fundIntent,
      explanation: explain(transferXdr(SELLER.publicKey(), 1n)),
      nowMs: NOW,
    });
    expect(wrongAmount.canConfirm).toBe(false);
    expect(wrongAmount.blockers.map((b) => b.code)).toContain('INTENT_MISMATCH');

    const wrongSigner = buildTransactionPreview({
      intent: { ...fundIntent, signerAddress: OTHER.publicKey() },
      explanation: explain(transferXdr(SELLER.publicKey(), 2500000000n)),
      nowMs: NOW,
    });
    expect(wrongSigner.canConfirm).toBe(false);
    expect(wrongSigner.blockers.map((b) => b.code)).toContain('INTENT_MISMATCH');
  });

  it('blocks unsupported operations and unrecognized tokens', () => {
    const account = new Account(SIGNER.publicKey(), '100');
    const unsupported = new TransactionBuilder(account, {
      fee: '100000',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.bumpSequence({ bumpTo: '200' }))
      .setTimeout(60)
      .build()
      .toXDR();
    const preview = buildTransactionPreview({
      intent: {
        action: 'attest',
        signerAddress: SIGNER.publicKey(),
        networkPassphrase: Networks.TESTNET,
        preparedAtMs: NOW,
      },
      explanation: explain(unsupported),
      nowMs: NOW,
    });
    expect(preview.status).toBe('blocked');
    expect(preview.blockers.map((b) => b.code)).toContain('UNSUPPORTED_OPERATION');

    const unknownToken = StrKey.encodeContract(Buffer.alloc(32, 21));
    const unknownPreview = buildTransactionPreview({
      intent: {
        ...fundIntent,
        token: { code: 'UNKNOWN_TOKEN', assetId: unknownToken, decimals: 7, supported: false },
      },
      nowMs: NOW,
    });
    expect(unknownPreview.canConfirm).toBe(false);
    expect(unknownPreview.blockers.map((b) => b.code)).toContain('UNSUPPORTED_ASSET');
  });

  it('blocks a transfer smuggled into a non-transfer action', () => {
    const preview = buildTransactionPreview({
      intent: {
        action: 'dispute',
        signerAddress: SIGNER.publicKey(),
        networkPassphrase: Networks.TESTNET,
        token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
        amounts: [{ label: 'Dispute stake', amountRaw: DISPUTE_STAKE_AMOUNT_RAW }],
        destination: SELLER.publicKey(),
        contractId: USDC_CONTRACT,
        functionName: 'transfer',
        preparedAtMs: NOW,
      },
      explanation: explain(transferXdr(SELLER.publicKey(), 5n)),
      nowMs: NOW,
    });
    expect(preview.canConfirm).toBe(false);
    expect(preview.blockers.map((b) => b.code)).toContain('INTENT_MISMATCH');
    expect(preview.warnings.join(' ')).toContain('locks the escrow');
  });

  it('explicit wallet-disconnected, loading, empty, error and stale states', () => {
    const disconnected = buildTransactionPreview({
      intent: { ...fundIntent, signerAddress: null },
      nowMs: NOW,
    });
    expect(disconnected.status).toBe('wallet-disconnected');
    expect(disconnected.canConfirm).toBe(false);

    expect(buildTransactionPreview({ intent: null, phase: 'loading' }).status).toBe('loading');
    expect(buildTransactionPreview({ intent: null }).status).toBe('empty');
    const error = buildTransactionPreview({ intent: null, phase: 'error' });
    expect(error.status).toBe('error');
    expect(error.blockers[0].code).toBe('PREVIEW_UNAVAILABLE');

    const stale = buildTransactionPreview({
      intent: { ...fundIntent, preparedAtMs: NOW - 61_000 },
      nowMs: NOW,
    });
    expect(stale.status).toBe('stale');
    expect(stale.canConfirm).toBe(false);
  });

  it('blocks missing economic details and non-positive amounts', () => {
    const missing = buildTransactionPreview({
      intent: {
        action: 'refund',
        signerAddress: SIGNER.publicKey(),
        networkPassphrase: Networks.TESTNET,
      },
      nowMs: NOW,
    });
    expect(missing.blockers.map((b) => b.code)).toContain('MISSING_ECONOMIC_DETAILS');

    const zero = buildTransactionPreview({
      intent: { ...fundIntent, amounts: [{ label: 'Escrow amount', amountRaw: '0' }] },
      nowMs: NOW,
    });
    expect(zero.blockers.map((b) => b.code)).toContain('INVALID_AMOUNT');
  });

  it('matches classic payment amounts in decimal form', () => {
    const account = new Account(SIGNER.publicKey(), '100');
    const payment = new TransactionBuilder(account, {
      fee: '100000',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.payment({
          destination: SELLER.publicKey(),
          asset: Asset.native(),
          amount: '12.5',
        }),
      )
      .setTimeout(60)
      .build()
      .toXDR();
    const preview = buildTransactionPreview({
      intent: {
        action: 'transfer',
        signerAddress: SIGNER.publicKey(),
        networkPassphrase: Networks.TESTNET,
        token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
        amounts: [{ label: 'Amount', amountRaw: '125000000' }],
        destination: SELLER.publicKey(),
        preparedAtMs: NOW,
      },
      explanation: explain(payment),
      nowMs: NOW,
    });
    expect(preview.status).toBe('ready');
  });

  it('rejects an atomic amount that only equals the displayed amount', () => {
    // Intended 250 (2500000000 atomic); prepared transfer is 250 atomic.
    const preview = buildTransactionPreview({
      intent: fundIntent,
      explanation: explain(transferXdr(SELLER.publicKey(), 250n)),
      nowMs: NOW,
    });
    expect(preview.canConfirm).toBe(false);
    expect(preview.blockers.map((b) => b.code)).toContain('INTENT_MISMATCH');
  });

  it('shows the dispute stake debit and blocks missing stake details', () => {
    const disputeXdr = sorobanXdr('dispute', [
      nativeToScVal(9n, { type: 'u64' }),
      xdr.ScVal.scvString('reason'),
    ]);
    const preview = buildTransactionPreview({
      intent: {
        action: 'dispute',
        signerAddress: SIGNER.publicKey(),
        networkPassphrase: Networks.TESTNET,
        token: { code: 'XLM', assetId: 'native', decimals: 7, supported: true },
        amounts: [{ label: 'Dispute stake', amountRaw: DISPUTE_STAKE_AMOUNT_RAW }],
        destination: PACTUM_CONTRACT,
        destinationLabel: 'Dispute stake escrow (registry)',
        contractId: PACTUM_CONTRACT,
        functionName: 'dispute',
        preparedAtMs: NOW,
      },
      explanation: explain(disputeXdr),
      nowMs: NOW,
    });
    expect(preview.status).toBe('ready');
    expect(preview.amounts[0].formatted).toBe('10');
    expect(preview.warnings.join(' ')).toContain('stake is taken from your wallet');

    const missing = buildTransactionPreview({
      intent: {
        action: 'dispute',
        signerAddress: SIGNER.publicKey(),
        networkPassphrase: Networks.TESTNET,
        preparedAtMs: NOW,
      },
      nowMs: NOW,
    });
    expect(missing.blockers.map((b) => b.code)).toContain('MISSING_ECONOMIC_DETAILS');
  });

  it('does not classify a contract resolver as a token transfer on create', () => {
    const resolver = StrKey.encodeContract(Buffer.alloc(32, 31));
    const createXdr = sorobanXdr('create_commitment', [
      Address.fromString(SIGNER.publicKey()).toScVal(),
      Address.fromString(SELLER.publicKey()).toScVal(),
      xdr.ScVal.scvBytes(Buffer.alloc(32, 1)),
      nativeToScVal(1893456000n, { type: 'u64' }),
      Address.fromString(resolver).toScVal(),
      xdr.ScVal.scvVoid(),
      xdr.ScVal.scvVoid(),
      xdr.ScVal.scvVec([]),
      xdr.ScVal.scvU32(0),
    ]);
    const explanation = explain(createXdr);
    expect(explanation.operations[0].kind === 'contract_call' && explanation.operations[0].transfer).toBeFalsy();
    expect(explanation.hasUnsupportedAssets).toBe(false);
    const preview = buildTransactionPreview({
      intent: {
        action: 'create',
        signerAddress: SIGNER.publicKey(),
        networkPassphrase: Networks.TESTNET,
        destination: SELLER.publicKey(),
        contractId: PACTUM_CONTRACT,
        functionName: 'create_commitment',
        preparedAtMs: NOW,
      },
      explanation,
      nowMs: NOW,
    });
    expect(preview.status).toBe('ready');
  });

  it('formats amounts exactly without floats', () => {
    expect(formatPreviewAmount('1', 7)).toBe('0.0000001');
    expect(formatPreviewAmount('12345678901234567890', 7)).toBe('1234567890123.456789');
    expect(formatPreviewAmount('-25000000', 7)).toBe('-2.5');
  });
});

describe('requireTransactionPreviewApproval', () => {
  const ready = buildTransactionPreview({
    intent: fundIntent,
    explanation: explain(transferXdr(SELLER.publicKey(), 2500000000n)),
    nowMs: NOW,
  });

  it('resolves only after explicit confirmation of a ready preview', async () => {
    const confirm = vi.fn(async () => true);
    await expect(requireTransactionPreviewApproval(ready, confirm)).resolves.toBeUndefined();
    expect(confirm).toHaveBeenCalledWith(ready);
  });

  it('throws a diagnosable, private-data-free error on cancel', async () => {
    await expect(
      requireTransactionPreviewApproval(ready, async () => false),
    ).rejects.toBeInstanceOf(TransactionPreviewBlockedError);
  });

  it('never approves a blocked preview even if the UI confirms', async () => {
    const blocked = buildTransactionPreview({
      intent: { ...fundIntent, signerAddress: null },
      nowMs: NOW,
    });
    await expect(
      requireTransactionPreviewApproval(blocked, async () => true),
    ).rejects.toMatchObject({
      diagnosticCode: 'tx-preview:fund:wallet-disconnected:WALLET_DISCONNECTED',
    });
  });
});
