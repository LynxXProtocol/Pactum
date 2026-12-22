import assert from 'node:assert/strict';
import { test } from 'node:test';
import type * as StellarSdk from '@stellar/stellar-sdk' with { 'resolution-mode': 'import' };
import {
  FeeSponsorshipError,
  FeeSponsorshipPolicy,
  FeeSponsorshipService,
  SponsorshipRecord,
  SponsorshipRpc,
  SponsorshipStore,
} from './feeSponsorship';

const {
  Asset,
  Account,
  Address,
  Keypair,
  Networks,
  Operation,
  rpc: StellarRpc,
  Transaction,
  TransactionBuilder,
} = require('@stellar/stellar-sdk') as typeof StellarSdk; // eslint-disable-line @typescript-eslint/no-require-imports -- CommonJS backend
type Transaction = StellarSdk.Transaction;
type FeeBumpTransaction = StellarSdk.FeeBumpTransaction;
type Keypair = StellarSdk.Keypair;

const now = new Date('2030-01-01T00:00:00Z');
const contractId = 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';
const user = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1));
const sponsor = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2));

class TestStore implements SponsorshipStore {
  readonly records = new Map<string, SponsorshipRecord>();
  reserves = 0;

  async getByHash(hash: string): Promise<SponsorshipRecord | null> {
    return this.records.get(hash) ?? null;
  }

  async reserve(account: string, innerHash: string, quota: number): Promise<SponsorshipRecord> {
    const existing = this.records.get(innerHash);
    if (existing) return existing;
    const dailyCount = [...this.records.values()].filter((row) => row.account === account).length;
    if (dailyCount >= quota) throw new Error('Daily sponsorship quota exceeded.');
    const record: SponsorshipRecord = {
      innerHash,
      account,
      status: 'reserved',
      feeBumpHash: null,
      feeBumpXdr: null,
    };
    this.records.set(innerHash, record);
    this.reserves += 1;
    return record;
  }

  async saveFeeBump(innerHash: string, hash: string, envelope: string): Promise<SponsorshipRecord> {
    const record = this.records.get(innerHash);
    if (!record) throw new Error('Missing reservation.');
    record.feeBumpHash = hash;
    record.feeBumpXdr = envelope;
    return record;
  }

  async setStatus(innerHash: string, status: 'pending' | 'success' | 'failed'): Promise<void> {
    const record = this.records.get(innerHash);
    if (!record) throw new Error('Missing reservation.');
    record.status = status;
    if (status === 'success' || status === 'failed') record.feeBumpXdr = null;
  }
}

class TestRpc implements SponsorshipRpc {
  sequence = '1';
  transactionStatus = StellarRpc.Api.GetTransactionStatus.NOT_FOUND;
  submissionStatus = 'PENDING';
  sends: Array<{ hash: string; fee: string }> = [];

  async getAccount(): Promise<{ sequenceNumber(): string }> {
    return { sequenceNumber: () => this.sequence };
  }

  async getLatestLedger(): Promise<{ sequence: number }> {
    return { sequence: 10 };
  }

  async sendTransaction(
    transaction: Transaction | FeeBumpTransaction,
  ): Promise<{ hash: string; status: string }> {
    this.sends.push({ hash: transaction.hash().toString('hex'), fee: transaction.fee });
    return { hash: this.sends[this.sends.length - 1].hash, status: this.submissionStatus };
  }

  async getTransaction(): Promise<{ status: string }> {
    return { status: this.transactionStatus };
  }
}

function makePolicy(overrides: Partial<FeeSponsorshipPolicy> = {}): FeeSponsorshipPolicy {
  return {
    networkPassphrase: Networks.TESTNET,
    contractId,
    sponsor,
    feePerOperationStroops: 10_000n,
    maxFeeStroops: 25_000n,
    maxUserFeeStroops: 1_000n,
    dailyQuota: 3,
    maxIntentLifetimeSeconds: 300,
    allowedFunctions: new Set(['create_commitment', 'attest', 'dispute']),
    ...overrides,
  };
}

function makeIntent(
  options: {
    functionName?: string;
    caller?: string;
    maxTime?: number;
    fee?: string;
    sequence?: string;
    signer?: Keypair;
  } = {},
): string {
  const transaction = new TransactionBuilder(
    new Account(user.publicKey(), options.sequence ?? '1'),
    {
      fee: options.fee ?? '1000',
      networkPassphrase: Networks.TESTNET,
    },
  )
    .addOperation(
      Operation.invokeContractFunction({
        contract: contractId,
        function: options.functionName ?? 'create_commitment',
        args: [new Address(options.caller ?? user.publicKey()).toScVal()],
      }),
    )
    .setTimebounds(0, options.maxTime ?? Math.floor(now.getTime() / 1000) + 240)
    .build();
  transaction.sign(options.signer ?? user);
  return transaction.toXDR();
}

function makeAssetIntent(): string {
  const transaction = new TransactionBuilder(new Account(user.publicKey(), '1'), {
    fee: '1000',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        destination: sponsor.publicKey(),
        asset: Asset.native(),
        amount: '1',
      }),
    )
    .setTimebounds(0, Math.floor(now.getTime() / 1000) + 240)
    .build();
  transaction.sign(user);
  return transaction.toXDR();
}

function makeService(
  rpc = new TestRpc(),
  store = new TestStore(),
  policy = makePolicy(),
): FeeSponsorshipService {
  return new FeeSponsorshipService(rpc, store, policy, () => now);
}

test('sponsors a valid signed testnet invocation within the fee ceiling', async () => {
  const rpc = new TestRpc();
  const store = new TestStore();
  const result = await makeService(rpc, store).submit(makeIntent());

  assert.equal(result.status, 'pending');
  assert.equal(result.transactionHash, rpc.sends[0].hash);
  assert.ok(BigInt(rpc.sends[0].fee) <= 25_000n);
  assert.equal(store.reserves, 1);
});

test('rejects altered signatures, expired intent, unauthorized caller, and unsupported operation', async () => {
  await assert.rejects(
    makeService().submit(makeIntent({ signer: sponsor })),
    (error: unknown) => error instanceof FeeSponsorshipError && error.code === 'invalid_signature',
  );
  await assert.rejects(
    makeService().submit(makeIntent({ maxTime: Math.floor(now.getTime() / 1000) - 1 })),
    (error: unknown) => error instanceof FeeSponsorshipError && error.code === 'expired_intent',
  );
  await assert.rejects(
    makeService().submit(makeIntent({ caller: sponsor.publicKey() })),
    (error: unknown) => error instanceof FeeSponsorshipError && error.code === 'invalid_intent',
  );
  await assert.rejects(
    makeService().submit(makeIntent({ functionName: 'resolve_dispute' })),
    (error: unknown) =>
      error instanceof FeeSponsorshipError && error.code === 'unsupported_operation',
  );
  await assert.rejects(
    makeService().submit(makeAssetIntent()),
    (error: unknown) =>
      error instanceof FeeSponsorshipError && error.code === 'unsupported_operation',
  );
});

test('retries the same sponsored envelope and resumes to a terminal network status', async () => {
  const rpc = new TestRpc();
  const store = new TestStore();
  const service = makeService(rpc, store);
  const intent = makeIntent();
  const first = await service.submit(intent);
  const second = await service.submit(intent);

  assert.equal(second.transactionHash, first.transactionHash);
  assert.equal(rpc.sends.length, 2);
  assert.equal(store.reserves, 1);

  rpc.transactionStatus = StellarRpc.Api.GetTransactionStatus.SUCCESS;
  const resumed = await service.getStatus(first.innerHash);
  assert.deepEqual(resumed, {
    innerHash: first.innerHash,
    transactionHash: first.transactionHash,
    status: 'success',
  });
  assert.equal(store.records.get(first.innerHash)?.feeBumpXdr, null);
});

test('fails closed for stale sequence, excessive user fee, and unsupported networks', async () => {
  const staleRpc = new TestRpc();
  staleRpc.sequence = '2';
  await assert.rejects(
    makeService(staleRpc).submit(makeIntent()),
    (error: unknown) => error instanceof FeeSponsorshipError && error.code === 'stale_sequence',
  );
  await assert.rejects(
    makeService().submit(makeIntent({ fee: '2000' })),
    (error: unknown) => error instanceof FeeSponsorshipError && error.code === 'fee_limit_exceeded',
  );
  assert.throws(
    () =>
      makeService(
        new TestRpc(),
        new TestStore(),
        makePolicy({
          networkPassphrase: Networks.PUBLIC,
        }),
      ),
    /restricted to Stellar testnet/,
  );
});

test('enforces a per-account quota for distinct signed transactions', async () => {
  const rpc = new TestRpc();
  const store = new TestStore();
  const service = makeService(rpc, store, makePolicy({ dailyQuota: 1 }));
  await service.submit(makeIntent());
  rpc.sequence = '2';
  await assert.rejects(
    service.submit(
      makeIntent({
        maxTime: Math.floor(now.getTime() / 1000) + 180,
        sequence: '2',
      }),
    ),
    /Daily sponsorship quota exceeded/,
  );
});

test('returns a terminal rejection when the Stellar RPC rejects a fee bump', async () => {
  const rpc = new TestRpc();
  const store = new TestStore();
  rpc.submissionStatus = 'ERROR';
  const service = makeService(rpc, store);
  const result = await service.submit(makeIntent());

  assert.equal(result.status, 'failed');
  assert.equal(store.records.get(result.innerHash)?.status, 'failed');
  assert.equal(store.records.get(result.innerHash)?.feeBumpXdr, null);
  assert.equal((await service.submit(makeIntent())).status, 'failed');
  assert.equal(rpc.sends.length, 1);
});

test('restricts submission and status to the authenticated account', async () => {
  const rpc = new TestRpc();
  const store = new TestStore();
  const service = makeService(rpc, store);
  await assert.rejects(
    service.submit(makeIntent(), () => false),
    {
      code: 'account_forbidden',
    },
  );
  assert.equal(store.reserves, 0);
  assert.equal(rpc.sends.length, 0);
  const result = await service.submit(makeIntent(), (account) => account === user.publicKey());
  assert.equal(await service.getStatus(result.innerHash, () => false), null);
  assert.ok(await service.getStatus(result.innerHash, (account) => account === user.publicKey()));
});
