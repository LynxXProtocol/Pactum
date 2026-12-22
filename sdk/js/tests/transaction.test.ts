// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  Account,
  Address,
  Asset,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk';
import { DEFAULT_CONTRACT_ID, validatePreparedTransaction } from '../src/index.js';

const SIGNER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1));
const ATTACKER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2));
const OTHER_CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

describe('validatePreparedTransaction (PACT-030)', () => {
  const now = Math.floor(Date.now() / 1000);
  const contract = new Contract(DEFAULT_CONTRACT_ID);
  const args = [nativeToScVal(1n, { type: 'u64' }), nativeToScVal(1, { type: 'u32' })];

  function buildBase(overrides?: {
    source?: Keypair;
    sequence?: string;
    fee?: string;
    networkPassphrase?: string;
    method?: string;
    callArgs?: xdr.ScVal[];
    targetContract?: Contract;
    extraOp?: boolean;
    auth?: xdr.SorobanAuthorizationEntry[];
    minTime?: number;
    maxTime?: number;
  }) {
    const src = overrides?.source ?? SIGNER;
    const acc = new Account(src.publicKey(), overrides?.sequence ?? '100');
    const builder = new TransactionBuilder(acc, {
      fee: overrides?.fee ?? '100000',
      networkPassphrase: overrides?.networkPassphrase ?? Networks.TESTNET,
      timebounds: {
        minTime: overrides?.minTime ?? now - 10,
        maxTime: overrides?.maxTime ?? now + 60,
      },
    });

    const target = overrides?.targetContract ?? contract;
    const callOp = Operation.invokeHostFunction({
      func: xdr.HostFunction.hostFunctionTypeInvokeContract(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(target.contractId()).toScAddress(),
          functionName: overrides?.method ?? 'attest',
          args: overrides?.callArgs ?? args,
        }),
      ),
      auth: overrides?.auth ?? [],
    });
    builder.addOperation(callOp);

    if (overrides?.extraOp) {
      builder.addOperation(
        Operation.payment({
          destination: ATTACKER.publicKey(),
          asset: Asset.native(),
          amount: '1',
        }),
      );
    }

    return builder.build();
  }

  it('accepts a valid unsigned prepared Soroban contract transaction', () => {
    const tx = buildBase();
    expect(() =>
      validatePreparedTransaction(tx, {
        expectedNetworkPassphrase: Networks.TESTNET,
        expectedSourceAccount: SIGNER.publicKey(),
        expectedSequence: '101',
        expectedContractId: DEFAULT_CONTRACT_ID,
        expectedMethod: 'attest',
        expectedArgs: args,
        nowSeconds: now,
      }),
    ).not.toThrow();
  });

  it('rejects tampered network, source, sequence, fee, method, contract, and args', () => {
    const baseExpected = {
      expectedNetworkPassphrase: Networks.TESTNET,
      expectedSourceAccount: SIGNER.publicKey(),
      expectedSequence: '101',
      expectedContractId: DEFAULT_CONTRACT_ID,
      expectedMethod: 'attest',
      expectedArgs: args,
      nowSeconds: now,
      maxFeeStroops: 500_000n,
    };

    expect(() =>
      validatePreparedTransaction(buildBase({ networkPassphrase: Networks.PUBLIC }), baseExpected),
    ).toThrow(/network passphrase/i);
    expect(() =>
      validatePreparedTransaction(buildBase({ source: ATTACKER }), baseExpected),
    ).toThrow(/source account/i);
    expect(() =>
      validatePreparedTransaction(buildBase({ sequence: '102' }), baseExpected),
    ).toThrow(/sequence/i);
    expect(() =>
      validatePreparedTransaction(buildBase({ fee: '600000' }), baseExpected),
    ).toThrow(/fee/i);
    expect(() =>
      validatePreparedTransaction(buildBase({ method: 'upgrade' }), baseExpected),
    ).toThrow(/method mismatch/i);
    expect(() =>
      validatePreparedTransaction(
        buildBase({ targetContract: new Contract(OTHER_CONTRACT) }),
        baseExpected,
      ),
    ).toThrow(/contract mismatch/i);
    expect(() =>
      validatePreparedTransaction(
        buildBase({
          callArgs: [nativeToScVal(1n, { type: 'u64' }), nativeToScVal(3, { type: 'u32' })],
        }),
        baseExpected,
      ),
    ).toThrow(/argument 1/i);
  });

  it('rejects extra operations and fee-bump wrapped envelopes', () => {
    const baseExpected = {
      expectedNetworkPassphrase: Networks.TESTNET,
      expectedSourceAccount: SIGNER.publicKey(),
      expectedSequence: '101',
      expectedContractId: DEFAULT_CONTRACT_ID,
      expectedMethod: 'attest',
      expectedArgs: args,
      nowSeconds: now,
    };

    expect(() =>
      validatePreparedTransaction(buildBase({ extraOp: true }), baseExpected),
    ).toThrow(/expected exactly 1 operation/i);

    const inner = buildBase();
    const bumped = TransactionBuilder.buildFeeBumpTransaction(
      ATTACKER,
      '200000',
      inner,
      Networks.TESTNET,
    );
    expect(bumped).toBeInstanceOf(FeeBumpTransaction);
    expect(() => validatePreparedTransaction(bumped, baseExpected)).toThrow(/fee-bump/i);
  });

  it('rejects pre-signed transactions and unexpected auth sub-invocations', () => {
    const signed = buildBase();
    signed.sign(SIGNER);
    expect(() =>
      validatePreparedTransaction(signed, {
        expectedNetworkPassphrase: Networks.TESTNET,
        expectedSourceAccount: SIGNER.publicKey(),
        expectedSequence: '101',
        expectedContractId: DEFAULT_CONTRACT_ID,
        expectedMethod: 'attest',
        expectedArgs: args,
        nowSeconds: now,
      }),
    ).toThrow(/pre-signed/i);

    const maliciousAuth = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(DEFAULT_CONTRACT_ID).toScAddress(),
            functionName: 'attest',
            args: [],
          }),
        ),
        subInvocations: [
          new xdr.SorobanAuthorizedInvocation({
            function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
              new xdr.InvokeContractArgs({
                contractAddress: Address.fromString(OTHER_CONTRACT).toScAddress(),
                functionName: 'transfer',
                args: [],
              }),
            ),
            subInvocations: [],
          }),
        ],
      }),
    });

    expect(() =>
      validatePreparedTransaction(buildBase({ auth: [maliciousAuth] }), {
        expectedNetworkPassphrase: Networks.TESTNET,
        expectedSourceAccount: SIGNER.publicKey(),
        expectedSequence: '101',
        expectedContractId: DEFAULT_CONTRACT_ID,
        expectedMethod: 'attest',
        expectedArgs: args,
        nowSeconds: now,
      }),
    ).toThrow(/unexpected authorization context/i);
  });
});
