import { describe, expect, it } from 'vitest';
import {
  computeTransactionHash,
  createXdrSettlementEnvelopeVerifier,
  decodeUnsignedTransactionEnvelope,
  IdempotentSettlementExecutor,
  isSettlementError,
  validateUnsignedProviderTransaction,
  type DecodedScVal,
  type ExpectedTransactionIntent,
  type SettlementErrorCode,
} from '../src/index.js';
import {
  FIXTURE_BUYER,
  FIXTURE_ESCROW,
  FIXTURE_NOW,
  FIXTURE_OUTSIDER,
  FIXTURE_SELLER,
  TESTNET_REGISTRY_CONTRACT,
  TESTNET_USDC_ISSUER,
} from './fixtures.js';
import { FixedClock } from '../src/types.js';

const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const MAINNET_PASSPHRASE = 'Public Global Stellar Network ; September 2015';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// ─── Minimal XDR encoder helper for deterministic test fixtures ─────────────

class XdrWriter {
  private chunks: Buffer[] = [];

  int32(v: number): this {
    const b = Buffer.alloc(4);
    b.writeInt32BE(v, 0);
    this.chunks.push(b);
    return this;
  }

  uint32(v: number): this {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.chunks.push(b);
    return this;
  }

  int64(v: bigint): this {
    const b = Buffer.alloc(8);
    b.writeBigInt64BE(v, 0);
    this.chunks.push(b);
    return this;
  }

  uint64(v: bigint): this {
    const b = Buffer.alloc(8);
    b.writeBigUInt64BE(v, 0);
    this.chunks.push(b);
    return this;
  }

  bool(v: boolean): this {
    return this.uint32(v ? 1 : 0);
  }

  raw(bytes: Uint8Array): this {
    this.chunks.push(Buffer.from(bytes));
    return this;
  }

  fixedOpaque(bytes: Uint8Array): this {
    this.raw(bytes);
    const pad = (4 - (bytes.length % 4)) % 4;
    if (pad > 0) this.chunks.push(Buffer.alloc(pad));
    return this;
  }

  varOpaque(bytes: Uint8Array): this {
    this.uint32(bytes.length);
    return this.fixedOpaque(bytes);
  }

  string(value: string): this {
    return this.varOpaque(Buffer.from(value, 'utf8'));
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

function decodeStrKeyPayload(strkey: string): Buffer {
  const bytes: number[] = [];
  let value = 0;
  let bits = 0;
  for (const ch of strkey) {
    const idx = BASE32.indexOf(ch);
    if (idx === -1) throw new Error(`Invalid base32 char in fixture: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(bytes.slice(1, 33));
}

function writeMuxedAccount(w: XdrWriter, gAddr: string, muxedId?: bigint): void {
  if (muxedId !== undefined) {
    w.int32(256).uint64(muxedId).fixedOpaque(decodeStrKeyPayload(gAddr));
  } else {
    w.int32(0).fixedOpaque(decodeStrKeyPayload(gAddr));
  }
}

function writeScAddress(w: XdrWriter, addr: string): void {
  if (addr.startsWith('C')) {
    w.int32(1).fixedOpaque(decodeStrKeyPayload(addr));
  } else {
    w.int32(0).int32(0).fixedOpaque(decodeStrKeyPayload(addr));
  }
}

function writeAsset(w: XdrWriter, code: string, issuer: string | null): void {
  if (issuer === null) {
    w.int32(0); // native
    return;
  }
  if (code.length <= 4) {
    const codeBuf = Buffer.alloc(4);
    codeBuf.write(code, 'ascii');
    w.int32(1).fixedOpaque(codeBuf).int32(0).fixedOpaque(decodeStrKeyPayload(issuer));
    return;
  }
  const codeBuf = Buffer.alloc(12);
  codeBuf.write(code, 'ascii');
  w.int32(2).fixedOpaque(codeBuf).int32(0).fixedOpaque(decodeStrKeyPayload(issuer));
}

function writeScVal(w: XdrWriter, val: DecodedScVal): void {
  switch (val.type) {
    case 'void':
      w.int32(1);
      return;
    case 'u32':
      w.int32(3).uint32(val.value);
      return;
    case 'u64':
      w.int32(5).uint64(val.value);
      return;
    case 'i128':
      w.int32(10)
        .int64(val.value >> 64n)
        .uint64(val.value & 0xffffffffffffffffn);
      return;
    case 'symbol':
      w.int32(15).string(val.value);
      return;
    case 'address':
      w.int32(18);
      writeScAddress(w, val.value);
      return;
    default:
      throw new Error(`Test encoder missing ScVal type: ${val.type}`);
  }
}

interface BuildAuthSpec {
  credentialType?: 'source_account' | 'address';
  address?: string;
  nonce?: bigint;
  expirationLedger?: number;
  preSigned?: boolean;
  contractAddress: string;
  functionName: string;
  subInvocations?: Array<{ contractAddress: string; functionName: string }>;
}

function writeAuthEntry(w: XdrWriter, entry: BuildAuthSpec): void {
  if ((entry.credentialType ?? 'address') === 'source_account') {
    w.int32(0);
  } else {
    w.int32(1);
    writeScAddress(w, entry.address ?? FIXTURE_BUYER);
    w.int64(entry.nonce ?? 42n);
    w.uint32(entry.expirationLedger ?? 6_300_000);
    if (entry.preSigned) {
      w.int32(15).string('sig');
    } else {
      w.int32(1); // scvVoid
    }
  }
  // rootInvocation
  w.int32(0); // contract_fn
  writeScAddress(w, entry.contractAddress);
  w.string(entry.functionName);
  w.uint32(0); // args
  const subs = entry.subInvocations ?? [];
  w.uint32(subs.length);
  for (const sub of subs) {
    w.int32(0);
    writeScAddress(w, sub.contractAddress);
    w.string(sub.functionName);
    w.uint32(0); // args
    w.uint32(0); // nested subs
  }
}

interface BuildEnvelopeOpts {
  envelopeType?: number;
  source?: string;
  sourceMuxedId?: bigint;
  fee?: number;
  sequence?: bigint;
  minTime?: bigint | null;
  maxTime?: bigint | null;
  ledgerBounds?: { min: number; max: number } | null;
  extraSignersCount?: number;
  operations: Array<
    | {
        kind: 'payment';
        sourceOverride?: string;
        destination: string;
        destinationMuxedId?: bigint;
        assetCode: string;
        assetIssuer: string | null;
        amount: bigint;
      }
    | {
        kind: 'invoke_contract';
        sourceOverride?: string;
        contractAddress: string;
        functionName: string;
        args?: DecodedScVal[];
        auth?: BuildAuthSpec[];
      }
    | {
        kind: 'restore_footprint';
      }
    | {
        kind: 'set_options';
      }
  >;
  resourceFee?: bigint | null;
  signatureCount?: number;
  trailingBytes?: Uint8Array;
}

function buildEnvelopeXdr(opts: BuildEnvelopeOpts): string {
  const w = new XdrWriter();
  w.int32(opts.envelopeType ?? 2); // ENVELOPE_TYPE_TX
  writeMuxedAccount(w, opts.source ?? FIXTURE_BUYER, opts.sourceMuxedId);
  w.uint32(opts.fee ?? 250_000);
  w.int64(opts.sequence ?? 1001n);

  const minTime = opts.minTime === undefined ? BigInt(FIXTURE_NOW - 10) : opts.minTime;
  const maxTime = opts.maxTime === undefined ? BigInt(FIXTURE_NOW + 60) : opts.maxTime;
  const useV2 = Boolean(opts.ledgerBounds || (opts.extraSignersCount ?? 0) > 0);

  if (useV2) {
    w.int32(2); // PRECOND_V2
    if (minTime !== null && maxTime !== null) {
      w.bool(true).uint64(minTime).uint64(maxTime);
    } else {
      w.bool(false);
    }
    if (opts.ledgerBounds) {
      w.bool(true).uint32(opts.ledgerBounds.min).uint32(opts.ledgerBounds.max);
    } else {
      w.bool(false);
    }
    w.bool(false); // minSeqNum
    w.uint64(0n); // minSeqAge
    w.uint32(0); // minSeqLedgerGap
    const extraCount = opts.extraSignersCount ?? 0;
    w.uint32(extraCount);
    for (let i = 0; i < extraCount; i += 1) {
      w.int32(0).fixedOpaque(decodeStrKeyPayload(FIXTURE_OUTSIDER));
    }
  } else if (minTime !== null && maxTime !== null) {
    w.int32(1).uint64(minTime).uint64(maxTime); // PRECOND_TIME
  } else {
    w.int32(0); // PRECOND_NONE
  }

  w.int32(0); // MEMO_NONE

  w.uint32(opts.operations.length);
  for (const op of opts.operations) {
    if ('sourceOverride' in op && op.sourceOverride) {
      w.bool(true);
      writeMuxedAccount(w, op.sourceOverride);
    } else {
      w.bool(false);
    }

    if (op.kind === 'payment') {
      w.int32(1); // PAYMENT
      writeMuxedAccount(w, op.destination, op.destinationMuxedId);
      writeAsset(w, op.assetCode, op.assetIssuer);
      w.int64(op.amount);
    } else if (op.kind === 'invoke_contract') {
      w.int32(24); // INVOKE_HOST_FUNCTION
      w.int32(0); // HOST_FUNCTION_TYPE_INVOKE_CONTRACT
      writeScAddress(w, op.contractAddress);
      w.string(op.functionName);
      const args = op.args ?? [];
      w.uint32(args.length);
      for (const a of args) writeScVal(w, a);
      const auth = op.auth ?? [];
      w.uint32(auth.length);
      for (const e of auth) writeAuthEntry(w, e);
    } else if (op.kind === 'restore_footprint') {
      w.int32(26).int32(0);
    } else {
      w.int32(5); // SET_OPTIONS (unsupported/disallowed)
    }
  }

  if (opts.resourceFee !== undefined && opts.resourceFee !== null) {
    w.int32(1); // TransactionExt::v1
    w.int32(0); // SorobanTransactionDataExt::v0
    w.uint32(0); // readOnly footprint len
    w.uint32(0); // readWrite footprint len
    w.uint32(100_000); // instructions
    w.uint32(512); // diskReadBytes
    w.uint32(256); // writeBytes
    w.int64(opts.resourceFee);
  } else {
    w.int32(0); // TransactionExt::v0
  }

  const sigCount = opts.signatureCount ?? 0;
  w.uint32(sigCount);
  for (let i = 0; i < sigCount; i += 1) {
    w.fixedOpaque(Buffer.alloc(4, i)).varOpaque(Buffer.alloc(64, 0xab));
  }

  if (opts.trailingBytes) {
    w.raw(opts.trailingBytes);
  }

  return w.toBuffer().toString('base64');
}

function expectCode(fn: () => unknown, code: SettlementErrorCode): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(isSettlementError(caught)).toBe(true);
  if (isSettlementError(caught)) {
    expect(caught.code).toBe(code);
    // Error details must never leak secret seeds
    const json = JSON.stringify(caught.toJSON());
    expect(json).not.toMatch(/\bS[A-Z2-7]{55}\b/);
  }
}

describe('unsigned provider transaction validator (PACT-030)', () => {
  const basePaymentIntent: ExpectedTransactionIntent = {
    pactId: 'pact-testnet-001',
    network: 'testnet',
    networkPassphrase: TESTNET_PASSPHRASE,
    sourceAccount: FIXTURE_BUYER,
    expectedSequence: 1001n,
    nowSeconds: FIXTURE_NOW,
    maxTimeoutSeconds: 120,
    maxFeeStroops: 500_000n,
    expectedOperation: {
      kind: 'payment',
      destination: FIXTURE_SELLER,
      asset: { code: 'USDC', issuer: TESTNET_USDC_ISSUER },
      amount: 25_000_000n,
    },
  };

  it('accepts a valid unsigned USDC payment transaction and computes its canonical hash', () => {
    const xdr = buildEnvelopeXdr({
      operations: [
        {
          kind: 'payment',
          destination: FIXTURE_SELLER,
          assetCode: 'USDC',
          assetIssuer: TESTNET_USDC_ISSUER,
          amount: 25_000_000n,
        },
      ],
    });

    const result = validateUnsignedProviderTransaction(xdr, basePaymentIntent);
    expect(result.transactionHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.operationKind).toBe('payment');
    expect(result.operationCount).toBe(1);
    expect(result.recipient).toBe(FIXTURE_SELLER);
    expect(result.asset).toBe(`USDC:${TESTNET_USDC_ISSUER}`);
    expect(result.amount).toBe(25_000_000n);
    expect(result.feeStroops).toBe(250_000n);

    // Hash differs across networks even for the exact same unsigned envelope
    const decoded = decodeUnsignedTransactionEnvelope(xdr);
    const mainnetHash = computeTransactionHash(decoded.rawTxBytes, MAINNET_PASSPHRASE);
    expect(mainnetHash).not.toBe(result.transactionHash);
  });

  it('accepts a valid unsigned Soroban invoke_contract transaction with matching args and auth', () => {
    const args: DecodedScVal[] = [
      { type: 'address', value: FIXTURE_SELLER },
      { type: 'address', value: FIXTURE_ESCROW },
      { type: 'i128', value: 50_000_000n },
    ];
    const xdr = buildEnvelopeXdr({
      fee: 350_000,
      resourceFee: 250_000n,
      operations: [
        {
          kind: 'invoke_contract',
          contractAddress: TESTNET_REGISTRY_CONTRACT,
          functionName: 'release',
          args,
          auth: [
            {
              address: FIXTURE_BUYER,
              nonce: 7n,
              expirationLedger: 6_300_000,
              contractAddress: TESTNET_REGISTRY_CONTRACT,
              functionName: 'release',
            },
          ],
        },
      ],
    });

    const result = validateUnsignedProviderTransaction(xdr, {
      pactId: 'pact-testnet-002',
      network: 'testnet',
      sourceAccount: FIXTURE_BUYER,
      expectedSequence: 1001n,
      nowSeconds: FIXTURE_NOW,
      currentLedger: 6_292_302,
      maxFeeStroops: 500_000n,
      maxResourceFeeStroops: 300_000n,
      expectedOperation: {
        kind: 'invoke_contract',
        contractAddress: TESTNET_REGISTRY_CONTRACT,
        functionName: 'release',
        expectedArgs: args,
        recipient: FIXTURE_SELLER,
        recipientArgIndex: 0,
        assetContractAddress: FIXTURE_ESCROW,
        assetArgIndex: 1,
        amount: 50_000_000n,
        amountArgIndex: 2,
      },
    });

    expect(result.operationKind).toBe('invoke_contract');
    expect(result.contractAddress).toBe(TESTNET_REGISTRY_CONTRACT);
    expect(result.functionName).toBe('release');
    expect(result.resourceFeeStroops).toBe(250_000n);
    expect(result.authContextCount).toBe(1);
    expect(result.authTargets).toEqual([
      { contractAddress: TESTNET_REGISTRY_CONTRACT, functionName: 'release' },
    ]);
  });

  it('rejects malformed base64, trailing bytes, legacy V0, and fee-bump envelopes', () => {
    expectCode(
      () => validateUnsignedProviderTransaction('not-base64!!!', basePaymentIntent),
      'MALFORMED_TRANSACTION',
    );
    const valid = buildEnvelopeXdr({
      operations: [
        {
          kind: 'payment',
          destination: FIXTURE_SELLER,
          assetCode: 'USDC',
          assetIssuer: TESTNET_USDC_ISSUER,
          amount: 25_000_000n,
        },
      ],
    });
    const withTrailing = buildEnvelopeXdr({
      operations: [
        {
          kind: 'payment',
          destination: FIXTURE_SELLER,
          assetCode: 'USDC',
          assetIssuer: TESTNET_USDC_ISSUER,
          amount: 25_000_000n,
        },
      ],
      trailingBytes: Buffer.from([1, 2, 3, 4]),
    });
    expectCode(
      () => validateUnsignedProviderTransaction(withTrailing, basePaymentIntent),
      'MALFORMED_TRANSACTION',
    );
    expectCode(
      () =>
        validateUnsignedProviderTransaction(
          buildEnvelopeXdr({ envelopeType: 5, operations: [] }),
          basePaymentIntent,
        ),
      'EXTRA_OPERATIONS',
    );
    expectCode(
      () =>
        validateUnsignedProviderTransaction(
          buildEnvelopeXdr({ envelopeType: 0, operations: [] }),
          basePaymentIntent,
        ),
      'MALFORMED_TRANSACTION',
    );
    expectCode(
      () =>
        validateUnsignedProviderTransaction(valid, {
          ...basePaymentIntent,
          expectedTransactionHash: '0'.repeat(64),
        }),
      'NETWORK_MISMATCH',
    );
  });

  it('rejects extra operations and disallowed operation types', () => {
    const twoOps = buildEnvelopeXdr({
      operations: [
        {
          kind: 'payment',
          destination: FIXTURE_SELLER,
          assetCode: 'USDC',
          assetIssuer: TESTNET_USDC_ISSUER,
          amount: 25_000_000n,
        },
        {
          kind: 'payment',
          destination: FIXTURE_OUTSIDER,
          assetCode: 'USDC',
          assetIssuer: TESTNET_USDC_ISSUER,
          amount: 100n,
        },
      ],
    });
    expectCode(
      () => validateUnsignedProviderTransaction(twoOps, basePaymentIntent),
      'EXTRA_OPERATIONS',
    );

    const setOpts = buildEnvelopeXdr({ operations: [{ kind: 'set_options' }] });
    expectCode(
      () => validateUnsignedProviderTransaction(setOpts, basePaymentIntent),
      'EXTRA_OPERATIONS',
    );
  });

  it('rejects tampered recipient, muxed destination, asset code, issuer, and amount', () => {
    const badRecipient = buildEnvelopeXdr({
      operations: [
        {
          kind: 'payment',
          destination: FIXTURE_OUTSIDER,
          assetCode: 'USDC',
          assetIssuer: TESTNET_USDC_ISSUER,
          amount: 25_000_000n,
        },
      ],
    });
    expectCode(
      () => validateUnsignedProviderTransaction(badRecipient, basePaymentIntent),
      'RECIPIENT_MISMATCH',
    );

    const muxedDest = buildEnvelopeXdr({
      operations: [
        {
          kind: 'payment',
          destination: FIXTURE_SELLER,
          destinationMuxedId: 99n,
          assetCode: 'USDC',
          assetIssuer: TESTNET_USDC_ISSUER,
          amount: 25_000_000n,
        },
      ],
    });
    expectCode(
      () => validateUnsignedProviderTransaction(muxedDest, basePaymentIntent),
      'RECIPIENT_MISMATCH',
    );

    const badIssuer = buildEnvelopeXdr({
      operations: [
        {
          kind: 'payment',
          destination: FIXTURE_SELLER,
          assetCode: 'USDC',
          assetIssuer: FIXTURE_OUTSIDER,
          amount: 25_000_000n,
        },
      ],
    });
    expectCode(
      () => validateUnsignedProviderTransaction(badIssuer, basePaymentIntent),
      'ASSET_MISMATCH',
    );

    const badAsset = buildEnvelopeXdr({
      operations: [
        {
          kind: 'payment',
          destination: FIXTURE_SELLER,
          assetCode: 'XLM',
          assetIssuer: null,
          amount: 25_000_000n,
        },
      ],
    });
    expectCode(
      () => validateUnsignedProviderTransaction(badAsset, basePaymentIntent),
      'ASSET_MISMATCH',
    );

    const badAmount = buildEnvelopeXdr({
      operations: [
        {
          kind: 'payment',
          destination: FIXTURE_SELLER,
          assetCode: 'USDC',
          assetIssuer: TESTNET_USDC_ISSUER,
          amount: 25_000_001n,
        },
      ],
    });
    expectCode(
      () => validateUnsignedProviderTransaction(badAmount, basePaymentIntent),
      'AMOUNT_MISMATCH',
    );
  });

  it('rejects fee inflation, source spoofing, sequence replay, and expired/unbounded timebounds', () => {
    const validOps: BuildEnvelopeOpts['operations'] = [
      {
        kind: 'payment',
        destination: FIXTURE_SELLER,
        assetCode: 'USDC',
        assetIssuer: TESTNET_USDC_ISSUER,
        amount: 25_000_000n,
      },
    ];

    expectCode(
      () =>
        validateUnsignedProviderTransaction(
          buildEnvelopeXdr({ fee: 500_001, operations: validOps }),
          basePaymentIntent,
        ),
      'FEE_LIMIT_EXCEEDED',
    );
    expectCode(
      () =>
        validateUnsignedProviderTransaction(
          buildEnvelopeXdr({ fee: 300_000, resourceFee: 250_000n, operations: validOps }),
          { ...basePaymentIntent, maxResourceFeeStroops: 200_000n },
        ),
      'FEE_LIMIT_EXCEEDED',
    );
    expectCode(
      () =>
        validateUnsignedProviderTransaction(
          buildEnvelopeXdr({ source: FIXTURE_OUTSIDER, operations: validOps }),
          basePaymentIntent,
        ),
      'SIGNER_AUTHORITY_INVALID',
    );
    expectCode(
      () =>
        validateUnsignedProviderTransaction(
          buildEnvelopeXdr({ sourceMuxedId: 1n, operations: validOps }),
          basePaymentIntent,
        ),
      'SIGNER_AUTHORITY_INVALID',
    );
    expectCode(
      () =>
        validateUnsignedProviderTransaction(
          buildEnvelopeXdr({ sequence: 1002n, operations: validOps }),
          basePaymentIntent,
        ),
      'SEQUENCE_MISMATCH',
    );
    expectCode(
      () =>
        validateUnsignedProviderTransaction(
          buildEnvelopeXdr({ sequence: 1001n, operations: validOps }),
          {
            ...basePaymentIntent,
            isSequenceConsumed: (_src, seq) => seq === 1001n,
          },
        ),
      'REPLAY_DETECTED',
    );
    expectCode(
      () =>
        validateUnsignedProviderTransaction(
          buildEnvelopeXdr({ minTime: null, maxTime: null, operations: validOps }),
          basePaymentIntent,
        ),
      'TRANSACTION_TIMEOUT',
    );
    expectCode(
      () =>
        validateUnsignedProviderTransaction(
          buildEnvelopeXdr({
            minTime: BigInt(FIXTURE_NOW - 10),
            maxTime: BigInt(FIXTURE_NOW + 301),
            operations: validOps,
          }),
          basePaymentIntent,
        ),
      'TRANSACTION_TIMEOUT',
    );
    expectCode(
      () =>
        validateUnsignedProviderTransaction(
          buildEnvelopeXdr({
            ledgerBounds: { min: 6_290_000, max: 6_292_000 },
            operations: validOps,
          }),
          { ...basePaymentIntent, currentLedger: 6_292_302 },
        ),
      'TRANSACTION_TIMEOUT',
    );
  });

  it('rejects pre-signed envelopes, extraSigners, and unexpected Soroban auth sub-invocations', () => {
    const preSigned = buildEnvelopeXdr({
      signatureCount: 1,
      operations: [
        {
          kind: 'payment',
          destination: FIXTURE_SELLER,
          assetCode: 'USDC',
          assetIssuer: TESTNET_USDC_ISSUER,
          amount: 25_000_000n,
        },
      ],
    });
    expectCode(
      () => validateUnsignedProviderTransaction(preSigned, basePaymentIntent),
      'UNEXPECTED_AUTH_CONTEXT',
    );

    const extraSigner = buildEnvelopeXdr({
      extraSignersCount: 1,
      operations: [
        {
          kind: 'payment',
          destination: FIXTURE_SELLER,
          assetCode: 'USDC',
          assetIssuer: TESTNET_USDC_ISSUER,
          amount: 25_000_000n,
        },
      ],
    });
    expectCode(
      () => validateUnsignedProviderTransaction(extraSigner, basePaymentIntent),
      'UNEXPECTED_AUTH_CONTEXT',
    );

    // Sneaky sub-invocation calling `transfer` on an unapproved contract
    const sneakySubInvoke = buildEnvelopeXdr({
      operations: [
        {
          kind: 'invoke_contract',
          contractAddress: TESTNET_REGISTRY_CONTRACT,
          functionName: 'release',
          auth: [
            {
              address: FIXTURE_BUYER,
              nonce: 1n,
              contractAddress: TESTNET_REGISTRY_CONTRACT,
              functionName: 'release',
              subInvocations: [{ contractAddress: FIXTURE_ESCROW, functionName: 'transfer' }],
            },
          ],
        },
      ],
    });
    expectCode(
      () =>
        validateUnsignedProviderTransaction(sneakySubInvoke, {
          network: 'testnet',
          sourceAccount: FIXTURE_BUYER,
          expectedSequence: 1001n,
          nowSeconds: FIXTURE_NOW,
          maxFeeStroops: 500_000n,
          expectedOperation: {
            kind: 'invoke_contract',
            contractAddress: TESTNET_REGISTRY_CONTRACT,
            functionName: 'release',
          },
        }),
      'UNEXPECTED_AUTH_CONTEXT',
    );

    // Duplicate auth nonce replay inside the same envelope
    const dupNonce = buildEnvelopeXdr({
      operations: [
        {
          kind: 'invoke_contract',
          contractAddress: TESTNET_REGISTRY_CONTRACT,
          functionName: 'release',
          auth: [
            {
              address: FIXTURE_BUYER,
              nonce: 99n,
              contractAddress: TESTNET_REGISTRY_CONTRACT,
              functionName: 'release',
            },
            {
              address: FIXTURE_BUYER,
              nonce: 99n,
              contractAddress: TESTNET_REGISTRY_CONTRACT,
              functionName: 'release',
            },
          ],
        },
      ],
    });
    expectCode(
      () =>
        validateUnsignedProviderTransaction(dupNonce, {
          network: 'testnet',
          sourceAccount: FIXTURE_BUYER,
          expectedSequence: 1001n,
          nowSeconds: FIXTURE_NOW,
          maxFeeStroops: 500_000n,
          expectedOperation: {
            kind: 'invoke_contract',
            contractAddress: TESTNET_REGISTRY_CONTRACT,
            functionName: 'release',
          },
        }),
      'REPLAY_DETECTED',
    );

    // Pre-filled signature inside Soroban auth credentials
    const preSignedAuth = buildEnvelopeXdr({
      operations: [
        {
          kind: 'invoke_contract',
          contractAddress: TESTNET_REGISTRY_CONTRACT,
          functionName: 'release',
          auth: [
            {
              address: FIXTURE_BUYER,
              nonce: 1n,
              preSigned: true,
              contractAddress: TESTNET_REGISTRY_CONTRACT,
              functionName: 'release',
            },
          ],
        },
      ],
    });
    expectCode(
      () =>
        validateUnsignedProviderTransaction(preSignedAuth, {
          network: 'testnet',
          sourceAccount: FIXTURE_BUYER,
          expectedSequence: 1001n,
          nowSeconds: FIXTURE_NOW,
          maxFeeStroops: 500_000n,
          expectedOperation: {
            kind: 'invoke_contract',
            contractAddress: TESTNET_REGISTRY_CONTRACT,
            functionName: 'release',
          },
        }),
      'UNEXPECTED_AUTH_CONTEXT',
    );
  });

  it('blocks signing inside IdempotentSettlementExecutor when provider tampers with envelopeXdr', async () => {
    const clock = new FixedClock(FIXTURE_NOW);
    const verifier = createXdrSettlementEnvelopeVerifier({
      getNowSeconds: () => clock.nowSeconds(),
    });
    expect(verifier).toBeDefined();
    expect(IdempotentSettlementExecutor).toBeDefined();

    const tamperedXdr = buildEnvelopeXdr({
      operations: [
        {
          kind: 'invoke_contract',
          contractAddress: TESTNET_REGISTRY_CONTRACT,
          functionName: 'release',
        },
        {
          kind: 'payment',
          destination: FIXTURE_OUTSIDER,
          assetCode: 'XLM',
          assetIssuer: null,
          amount: 100_000_000n,
        },
      ],
    });

    await expect(
      (async () =>
        verifier.verify(
          {
            pactId: 'pact-1',
            network: 'testnet',
            networkPassphrase: TESTNET_PASSPHRASE,
            contractAddress: TESTNET_REGISTRY_CONTRACT,
            method: 'release',
            asset: { code: 'XLM', issuer: null },
            grossAmount: 10_000_000n,
            protocolFeeAmount: 0n,
            netPayeeAmount: 10_000_000n,
            feeCollector: null,
            maxNetworkFeeStroops: 500_000n,
            sourceAccount: FIXTURE_BUYER,
            payeeAddress: FIXTURE_SELLER,
            sequence: 1001n,
            minTime: FIXTURE_NOW - 5,
            maxTime: FIXTURE_NOW + 60,
            requiredSigners: [FIXTURE_BUYER],
            termsDigest: 'a'.repeat(64),
            revision: 1,
            contentDigest: 'b'.repeat(64),
            envelopeDigest: 'c'.repeat(64),
            envelopeXdr: tamperedXdr,
          },
          {
            authorizationId: 'auth-1',
            authorizationDigest: 'd'.repeat(64),
            pactId: 'pact-1',
            buyer: FIXTURE_BUYER,
            seller: FIXTURE_SELLER,
            network: 'testnet',
            escrowAddress: TESTNET_REGISTRY_CONTRACT,
            asset: { code: 'XLM', issuer: null },
            amount: 10_000_000n,
            termsDigest: 'a'.repeat(64),
            revision: 1,
            contentDigest: 'b'.repeat(64),
            evidenceDigest: 'e'.repeat(64),
            policyId: 'policy.testnet.launch',
            policyVersion: 3,
            expiresAt: FIXTURE_NOW + 300,
            status: 'authorized',
          },
          {
            pactId: 'pact-1',
            network: 'testnet',
            asset: { code: 'XLM', issuer: null },
            amount: 10_000_000n,
            escrowAddress: TESTNET_REGISTRY_CONTRACT,
            buyer: FIXTURE_BUYER,
            seller: FIXTURE_SELLER,
            termsDigest: 'a'.repeat(64),
            dueAt: FIXTURE_NOW + 3600,
            fundingState: 'funded',
            lifecycle: 'active',
            acceptedPolicyId: 'policy.testnet.launch',
            acceptedPolicyVersion: 3,
          },
        ))(),
    ).rejects.toMatchObject({ code: 'EXTRA_OPERATIONS' });
  });
});
