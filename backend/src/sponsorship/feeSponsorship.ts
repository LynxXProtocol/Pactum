import type * as StellarSdk from '@stellar/stellar-sdk' with { 'resolution-mode': 'import' };

const { Address, Keypair, Networks, Transaction, TransactionBuilder, rpc, xdr } =
  require('@stellar/stellar-sdk') as typeof StellarSdk; // eslint-disable-line @typescript-eslint/no-require-imports -- CommonJS backend

type Keypair = StellarSdk.Keypair;
type Transaction = StellarSdk.Transaction;
type FeeBumpTransaction = StellarSdk.FeeBumpTransaction;

export type SponsorshipStatus = 'reserved' | 'pending' | 'success' | 'failed';

export interface SponsorshipRecord {
  innerHash: string;
  account: string;
  status: SponsorshipStatus;
  feeBumpHash: string | null;
  feeBumpXdr: string | null;
}

export interface SponsorshipStore {
  getByHash(innerHash: string): Promise<SponsorshipRecord | null>;
  reserve(
    account: string,
    innerHash: string,
    dailyQuota: number,
    now: Date,
  ): Promise<SponsorshipRecord>;
  saveFeeBump(innerHash: string, hash: string, envelope: string): Promise<SponsorshipRecord>;
  setStatus(innerHash: string, status: 'pending' | 'success' | 'failed'): Promise<void>;
}

export interface SponsorshipRpc {
  getAccount(publicKey: string): Promise<{ sequenceNumber(): string }>;
  getLatestLedger(): Promise<{ sequence: number }>;
  sendTransaction(transaction: Transaction | FeeBumpTransaction): Promise<{
    hash: string;
    status: string;
  }>;
  getTransaction(hash: string): Promise<{ status: string }>;
}

export interface FeeSponsorshipPolicy {
  networkPassphrase: string;
  contractId: string;
  sponsor: Keypair;
  feePerOperationStroops: bigint;
  maxFeeStroops: bigint;
  maxUserFeeStroops: bigint;
  dailyQuota: number;
  maxIntentLifetimeSeconds: number;
  allowedFunctions: ReadonlySet<string>;
}

export class FeeSponsorshipError extends Error {
  constructor(
    readonly code: string,
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'FeeSponsorshipError';
  }
}

export interface SponsorshipResult {
  innerHash: string;
  transactionHash: string | null;
  status: 'pending' | 'success' | 'failed';
}

const INVOKE_CONTRACT = xdr.HostFunctionType.hostFunctionTypeInvokeContract().value;

function reject(code: string, statusCode: number, message: string): never {
  throw new FeeSponsorshipError(code, statusCode, message);
}

function parseInnerTransaction(envelope: string, networkPassphrase: string): Transaction {
  let parsed: Transaction | FeeBumpTransaction;
  try {
    parsed = TransactionBuilder.fromXDR(envelope, networkPassphrase);
  } catch {
    return reject('invalid_transaction', 400, 'Transaction envelope is invalid.');
  }

  if (!(parsed instanceof Transaction)) {
    return reject('invalid_transaction', 400, 'Fee-bump envelopes cannot be sponsored.');
  }
  return parsed;
}

function verifySignedIntent(transaction: Transaction): void {
  let sourceKeypair: Keypair;
  try {
    sourceKeypair = Keypair.fromPublicKey(transaction.source);
  } catch {
    return reject('invalid_source', 400, 'Transaction source must be a Stellar account.');
  }

  const hash = transaction.hash();
  const hasValidSourceSignature = transaction.signatures.some((signature) => {
    if (!signature.hint().equals(sourceKeypair.signatureHint())) return false;
    try {
      return sourceKeypair.verify(hash, signature.signature());
    } catch {
      return false;
    }
  });

  if (!hasValidSourceSignature) {
    reject('invalid_signature', 401, 'The transaction is not signed by its source account.');
  }
}

function inspectAllowedOperation(transaction: Transaction, policy: FeeSponsorshipPolicy): string {
  if (transaction.operations.length !== 1) {
    return reject('unsupported_operation', 400, 'Exactly one sponsored operation is allowed.');
  }

  const operation = transaction.operations[0];
  if (!operation || operation.type !== 'invokeHostFunction' || operation.source) {
    return reject(
      'unsupported_operation',
      400,
      'Only a source-account Soroban contract call is supported.',
    );
  }

  const hostFunction = operation.func;
  if (hostFunction.switch().value !== INVOKE_CONTRACT) {
    return reject(
      'unsupported_operation',
      400,
      'Only direct Soroban contract calls are supported.',
    );
  }

  const invocation = hostFunction.invokeContract();
  const contractAddress = Address.fromScAddress(invocation.contractAddress()).toString();
  const rawFunctionName = invocation.functionName();
  const functionName = Buffer.isBuffer(rawFunctionName)
    ? rawFunctionName.toString()
    : rawFunctionName;
  if (contractAddress !== policy.contractId || !policy.allowedFunctions.has(functionName)) {
    return reject(
      'unsupported_operation',
      400,
      'This contract operation is not eligible for sponsorship.',
    );
  }

  const callerArgument = invocation.args()[0];
  if (!callerArgument) {
    return reject('invalid_intent', 400, 'The contract call has no authorizing account argument.');
  }

  try {
    if (Address.fromScVal(callerArgument).toString() !== transaction.source) {
      return reject(
        'invalid_intent',
        400,
        'The contract caller must match the signed transaction source.',
      );
    }
  } catch (error) {
    if (error instanceof FeeSponsorshipError) throw error;
    return reject(
      'invalid_intent',
      400,
      'The contract caller argument is not a valid account address.',
    );
  }

  return functionName;
}

function validateExpiry(transaction: Transaction, policy: FeeSponsorshipPolicy, now: Date): void {
  const bounds = transaction.timeBounds;
  if (!bounds) {
    reject('invalid_expiry', 400, 'A time-bounded transaction is required.');
  }

  const nowSeconds = Math.floor(now.getTime() / 1000);
  const minTime = BigInt(bounds.minTime);
  const maxTime = BigInt(bounds.maxTime);
  if (maxTime <= BigInt(nowSeconds) || minTime > BigInt(nowSeconds)) {
    reject('expired_intent', 400, 'The signed transaction is expired or not yet valid.');
  }
  if (maxTime > BigInt(nowSeconds + policy.maxIntentLifetimeSeconds)) {
    reject('invalid_expiry', 400, 'The transaction expiry exceeds the allowed sponsorship window.');
  }
}

function validateFee(transaction: Transaction, policy: FeeSponsorshipPolicy): void {
  const userFee = BigInt(transaction.fee);
  if (
    userFee < 0n ||
    userFee > policy.maxUserFeeStroops ||
    policy.feePerOperationStroops < userFee * 10n ||
    policy.feePerOperationStroops > policy.maxFeeStroops
  ) {
    reject('fee_limit_exceeded', 400, 'The signed transaction exceeds the sponsorship fee policy.');
  }
}

function validateLedgerBounds(transaction: Transaction, latestLedger: number): void {
  const bounds = transaction.ledgerBounds;
  if (!bounds) return;

  if (
    latestLedger < bounds.minLedger ||
    (bounds.maxLedger !== 0 && latestLedger > bounds.maxLedger)
  ) {
    reject('stale_intent', 409, 'The signed transaction ledger bounds are stale.');
  }
}

function isTerminalStatus(status: SponsorshipStatus): status is 'success' | 'failed' {
  return status === 'success' || status === 'failed';
}

export class FeeSponsorshipService {
  constructor(
    private readonly rpc: SponsorshipRpc,
    private readonly store: SponsorshipStore,
    private readonly policy: FeeSponsorshipPolicy,
    private readonly clock: () => Date = () => new Date(),
  ) {
    if (policy.networkPassphrase !== Networks.TESTNET) {
      throw new Error('Fee sponsorship is restricted to Stellar testnet.');
    }
    if (
      !Number.isInteger(policy.dailyQuota) ||
      policy.dailyQuota < 1 ||
      !Number.isInteger(policy.maxIntentLifetimeSeconds) ||
      policy.maxIntentLifetimeSeconds < 1 ||
      policy.feePerOperationStroops <= 0n ||
      policy.maxFeeStroops < policy.feePerOperationStroops * 2n ||
      policy.maxUserFeeStroops < 0n
    ) {
      throw new Error('Invalid fee sponsorship policy.');
    }
  }

  async submit(
    envelope: string,
    canAccessAccount?: (account: string) => boolean,
  ): Promise<SponsorshipResult> {
    if (envelope.length > 200_000) {
      reject('invalid_transaction', 413, 'Transaction envelope is too large.');
    }

    const transaction = parseInnerTransaction(envelope, this.policy.networkPassphrase);
    verifySignedIntent(transaction);
    if (canAccessAccount && !canAccessAccount(transaction.source)) {
      reject(
        'account_forbidden',
        403,
        'The authenticated account cannot sponsor this transaction.',
      );
    }
    inspectAllowedOperation(transaction, this.policy);
    validateFee(transaction, this.policy);

    const innerHash = transaction.hash().toString('hex');
    let record = await this.store.getByHash(innerHash);
    if (record && isTerminalStatus(record.status)) {
      return {
        innerHash,
        transactionHash: record.feeBumpHash,
        status: record.status,
      };
    }

    const now = this.clock();
    if (!record) {
      validateExpiry(transaction, this.policy, now);
      const account = await this.rpc.getAccount(transaction.source);
      if (BigInt(transaction.sequence) !== BigInt(account.sequenceNumber()) + 1n) {
        reject('stale_sequence', 409, 'The signed transaction sequence is stale.');
      }

      const latestLedger = await this.rpc.getLatestLedger();
      validateLedgerBounds(transaction, latestLedger.sequence);
      record = await this.store.reserve(transaction.source, innerHash, this.policy.dailyQuota, now);
      if (isTerminalStatus(record.status)) {
        return {
          innerHash,
          transactionHash: record.feeBumpHash,
          status: record.status,
        };
      }
    }

    if (record.status === 'pending' && record.feeBumpHash) {
      const existingResult = await this.rpc.getTransaction(record.feeBumpHash);
      if (existingResult.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        await this.store.setStatus(innerHash, 'success');
        return { innerHash, transactionHash: record.feeBumpHash, status: 'success' };
      }
      if (existingResult.status === rpc.Api.GetTransactionStatus.FAILED) {
        await this.store.setStatus(innerHash, 'failed');
        return { innerHash, transactionHash: record.feeBumpHash, status: 'failed' };
      }
      if (existingResult.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) {
        return { innerHash, transactionHash: record.feeBumpHash, status: 'pending' };
      }
      validateExpiry(transaction, this.policy, now);
    }

    let feeBumpEnvelope = record.feeBumpXdr;
    let feeBumpHash = record.feeBumpHash;
    if (!feeBumpEnvelope || !feeBumpHash) {
      validateExpiry(transaction, this.policy, now);
      let feeBump;
      try {
        feeBump = TransactionBuilder.buildFeeBumpTransaction(
          this.policy.sponsor,
          this.policy.feePerOperationStroops.toString(),
          transaction,
          this.policy.networkPassphrase,
        );
        if (BigInt(feeBump.fee) > this.policy.maxFeeStroops) {
          reject(
            'fee_limit_exceeded',
            400,
            'The fee-bump transaction exceeds the sponsorship fee ceiling.',
          );
        }
        feeBump.sign(this.policy.sponsor);
      } catch (error) {
        if (error instanceof FeeSponsorshipError) throw error;
        reject('fee_bump_failed', 503, 'The fee-bump transaction could not be prepared.');
      }
      feeBumpEnvelope = feeBump.toXDR();
      feeBumpHash = feeBump.hash().toString('hex');
      record = await this.store.saveFeeBump(innerHash, feeBumpHash, feeBumpEnvelope);
      feeBumpEnvelope = record.feeBumpXdr;
      feeBumpHash = record.feeBumpHash;
      if (!feeBumpEnvelope || !feeBumpHash) {
        reject('sponsorship_unavailable', 503, 'The sponsorship request could not be persisted.');
      }
    }

    let sendResult: { hash: string; status: string };
    try {
      const prepared = TransactionBuilder.fromXDR(feeBumpEnvelope, this.policy.networkPassphrase);
      if (prepared instanceof Transaction) {
        reject(
          'sponsorship_unavailable',
          503,
          'Persisted sponsorship envelope has an invalid type.',
        );
      }
      sendResult = await this.rpc.sendTransaction(prepared);
    } catch (error) {
      if (error instanceof FeeSponsorshipError) throw error;
      reject('provider_error', 503, 'The Stellar provider did not accept the sponsorship request.');
    }

    if (sendResult.status === 'ERROR') {
      await this.store.setStatus(innerHash, 'failed');
      return { innerHash, transactionHash: feeBumpHash, status: 'failed' };
    }

    if (sendResult.status !== 'PENDING' && sendResult.status !== 'DUPLICATE') {
      reject(
        'provider_error',
        503,
        'The Stellar provider returned an unsupported submission status.',
      );
    }

    await this.store.setStatus(innerHash, 'pending');
    return { innerHash, transactionHash: feeBumpHash, status: 'pending' };
  }

  async getStatus(
    innerHash: string,
    canAccessAccount?: (account: string) => boolean,
  ): Promise<SponsorshipResult | null> {
    let record = await this.store.getByHash(innerHash);
    if (!record || (canAccessAccount && !canAccessAccount(record.account))) return null;

    if (record.status === 'pending' && record.feeBumpHash) {
      const result = await this.rpc.getTransaction(record.feeBumpHash);
      if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        await this.store.setStatus(innerHash, 'success');
        record = { ...record, status: 'success' };
      } else if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
        await this.store.setStatus(innerHash, 'failed');
        record = { ...record, status: 'failed' };
      }
    }

    if (record.status === 'reserved') {
      return { innerHash, transactionHash: null, status: 'pending' };
    }
    return {
      innerHash,
      transactionHash: record.feeBumpHash,
      status: record.status,
    };
  }
}

export function createFeeSponsorshipPolicyFromEnv(
  env: NodeJS.ProcessEnv,
): FeeSponsorshipPolicy | null {
  const privateKey = env.FEE_SPONSOR_PRIVATE_KEY;
  if (!privateKey) return null;

  const networkPassphrase = env.SOROBAN_NETWORK_PASSPHRASE ?? Networks.TESTNET;
  const contractId = env.SOROBAN_CONTRACT_ID;
  if (!contractId) throw new Error('SOROBAN_CONTRACT_ID is required to enable fee sponsorship.');
  if (new Address(contractId).type !== 'contract') {
    throw new Error('SOROBAN_CONTRACT_ID must be a valid contract address.');
  }

  const feePerOperationStroops = BigInt(env.FEE_SPONSOR_FEE_PER_OPERATION_STROOPS ?? '70000');
  const maxFeeStroops = BigInt(env.FEE_SPONSOR_MAX_FEE_STROOPS ?? '150000');
  const maxUserFeeStroops = BigInt(env.FEE_SPONSOR_MAX_USER_FEE_STROOPS ?? '7000');
  const dailyQuota = Number(env.FEE_SPONSOR_DAILY_QUOTA ?? '3');
  const maxIntentLifetimeSeconds = Number(env.FEE_SPONSOR_MAX_INTENT_SECONDS ?? '300');

  if (networkPassphrase !== Networks.TESTNET) {
    throw new Error('FEE_SPONSOR_PRIVATE_KEY may only be enabled for Stellar testnet.');
  }

  return {
    networkPassphrase,
    contractId,
    sponsor: Keypair.fromSecret(privateKey),
    feePerOperationStroops,
    maxFeeStroops,
    maxUserFeeStroops,
    dailyQuota,
    maxIntentLifetimeSeconds,
    allowedFunctions: new Set(['create_commitment', 'attest', 'dispute']),
  };
}
