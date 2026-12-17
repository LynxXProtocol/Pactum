/**
 * Idempotent settlement execution (PACT-036 / issue #484).
 *
 * Recovers safely when chain submission or provider responses time out:
 *
 * 1. **Persisted attempts & canonical inspection before retry:** Every
 *    submission attempt is recorded with its sequence, timebounds, fee cap, and
 *    digest before broadcast. If a prior attempt is unresolved (`submitted` or
 *    `timed_out`), the executor inspects canonical ledger/escrow status *before*
 *    allowing a retry—recovering an already-landed transaction instead of
 *    double-paying, blocking while in-flight, and only appending attempt N+1
 *    once the prior attempt is canonically failed or past `maxTime`.
 * 2. **Confirmed transfer & fee accounting gate:** An execution is never marked
 *    `paid` on submission alone. Transitioning to `paid` requires canonical
 *    ledger confirmation, confirmed transfer proof(s) matching `netPayeeAmount`
 *    (and `protocolFeeAmount` if non-zero), bounded network fee accounting, and
 *    exact escrow balance conservation (`preBalance - postBalance === amount`).
 */
import { digestCanonical, isHexDigest } from './canonical.js';
import { fail, isSettlementError } from './errors.js';
import {
  assertFundedAndOpen,
  assertSupportedAsset,
  assertSupportedNetwork,
  resolveAcceptedPolicy,
} from './guards.js';
import {
  assetKey,
  type AssetRef,
  type Clock,
  type Network,
  type PactReader,
  type PactSnapshot,
  type PolicyReader,
  type SettlementApprovalState,
} from './types.js';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STRKEY_LENGTH = 56;
const VERSION_BYTE_CONTRACT = 2 << 3;
const VERSION_BYTE_ED25519_PUBLIC_KEY = 6 << 3;
const VERSION_BYTE_ED25519_SECRET_SEED = 18 << 3;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

const DEFAULT_TX_TIMEOUT_SECONDS = 30;
const MAX_TX_TIMEOUT_SECONDS = 300;
const DEFAULT_MAX_NETWORK_FEE_STROOPS = 1_000_000n;
const DEFAULT_SETTLEMENT_METHOD = 'release';
const DEFAULT_TOKEN_REVALIDATION_TTL_SECONDS = 120;

const SENSITIVE_KEY_NAMES = new Set([
  'secret',
  'secretkey',
  'privatekey',
  'signingkey',
  'seed',
  'mnemonic',
  'buyersecret',
  'issuersecret',
  'callersecret',
  'arbitratorsecret',
]);

export const EXECUTION_NETWORK_PASSPHRASES: Readonly<Record<Exclude<Network, 'custom'>, string>> =
  Object.freeze({
    testnet: 'Test SDF Network ; September 2015',
    mainnet: 'Public Global Stellar Network ; September 2015',
    futurenet: 'Test SDF Future Network ; October 2022',
  });

/** Agreed PACT-035 boundary: approved buyer release authorization. */
export interface SettlementAuthorization {
  readonly authorizationId: string;
  readonly authorizationDigest: string;
  readonly pactId: string;
  readonly buyer: string;
  readonly seller: string;
  readonly network: Network;
  readonly escrowAddress: string;
  readonly asset: AssetRef;
  readonly amount: bigint;
  readonly termsDigest: string;
  readonly revision: number;
  readonly contentDigest: string;
  readonly evidenceDigest: string;
  readonly policyId: string;
  readonly policyVersion: number;
  readonly expiresAt: number;
  readonly status: 'authorized' | 'released' | 'invalidated' | 'expired';
}

export interface SettlementAuthorizationReader {
  get(pactId: string, authorizationId: string): SettlementAuthorization | undefined;
}

export interface ExecutionDeliveryReader {
  getSettlementApprovalState(pactId: string): SettlementApprovalState;
}

export type ExecutionPaymentStatus = 'unpaid' | 'awaiting_confirmation' | 'paid' | 'quarantined';

export type TransactionAttemptStatus =
  | 'prepared'
  | 'submitted'
  | 'timed_out'
  | 'confirmed'
  | 'failed_retryable'
  | 'failed_terminal'
  | 'quarantined';

export type CanonicalTxStatus =
  | 'not_found'
  | 'pending'
  | 'confirmed'
  | 'failed'
  | 'expired'
  | 'contradictory';

/**
 * Classification of token/trustline/authorization/transfer failures observed
 * during simulation or settlement (issue #412).
 *
 * - `trustline_missing`: destination has no trustline for the asset.
 * - `not_authorized`: destination trustline exists but is not authorized by issuer.
 * - `transfer_failed`: token transfer failed (e.g. insufficient balance/allowance).
 * - `issuer_rejected`: asset issuer rejected the operation (e.g. auth revoked).
 * - `destination_invalid`: destination account is invalid or cannot receive the asset.
 */
export type TokenRestrictionKind =
  | 'trustline_missing'
  | 'not_authorized'
  | 'transfer_failed'
  | 'issuer_rejected'
  | 'destination_invalid';

/** Sanitized, diagnosable report of a token restriction failure. */
export interface TokenRestrictionReport {
  readonly kind: TokenRestrictionKind;
  readonly code: string;
  readonly message: string;
  readonly pactId: string;
  readonly destination: string;
  readonly asset: AssetRef;
  readonly stage: 'simulation' | 'submission' | 'settlement';
  readonly retryable: boolean;
  readonly requiresRevalidation: boolean;
  readonly observedAt: number;
}

/** Result of an explicit token precondition revalidation for a destination. */
export interface TokenPreconditionRevalidation {
  readonly pactId: string;
  readonly destination: string;
  readonly asset: AssetRef;
  readonly trustlinePresent: boolean;
  readonly authorized: boolean;
  readonly checkedAt: number;
  readonly expiresAt: number;
  readonly digest: string;
}

/** Persisted record of one concrete chain submission attempt. */
export interface TransactionAttempt {
  readonly attemptId: string;
  readonly attemptNumber: number;
  readonly executionId: string;
  readonly pactId: string;
  readonly idempotencyKey: string;
  readonly authorizationId: string;
  readonly authorizationDigest: string;
  readonly network: Network;
  readonly networkPassphrase: string;
  readonly contractAddress: string;
  readonly asset: AssetRef;
  readonly grossAmount: bigint;
  readonly protocolFeeAmount: bigint;
  readonly netPayeeAmount: bigint;
  readonly feeCollector: string | null;
  readonly maxNetworkFeeStroops: bigint;
  readonly sourceAccount: string;
  readonly payeeAddress: string;
  readonly sequence: bigint;
  readonly minTime: number;
  readonly maxTime: number;
  readonly envelopeDigest: string;
  readonly transactionHash: string | null;
  readonly status: TransactionAttemptStatus;
  readonly canonicalStatus: CanonicalTxStatus | null;
  readonly canonicalLedger: number | null;
  readonly canonicalCheckedAt: number | null;
  readonly failureCode: string | null;
  readonly tokenRestriction?: TokenRestrictionReport | null;
  readonly requiresRevalidation?: boolean;
  readonly createdAt: number;
  readonly submittedAt: number | null;
  readonly resolvedAt: number | null;
}

/** Verified transfer proof extracted from canonical ledger effects/events. */
export interface ConfirmedTransferProof {
  readonly transactionHash: string;
  readonly ledger: number;
  readonly ledgerCloseTime: number;
  readonly fromAddress: string;
  readonly toAddress: string;
  readonly asset: AssetRef;
  readonly amount: bigint;
  readonly protocolFeeTransfer: {
    readonly fromAddress: string;
    readonly toAddress: string;
    readonly asset: AssetRef;
    readonly amount: bigint;
  } | null;
}

/** Reconciled fee and principal accounting required before marking `paid`. */
export interface FeeAccountingRecord {
  readonly grossEscrowAmount: bigint;
  readonly protocolFeeAmount: bigint;
  readonly netPayeeAmount: bigint;
  readonly feeCollector: string | null;
  readonly maxNetworkFeeStroops: bigint;
  readonly chargedNetworkFeeStroops: bigint;
  readonly feeSourceAccount: string;
  readonly escrowBalanceBefore: bigint;
  readonly escrowBalanceAfter: bigint;
}

export interface SettlementExecutionReceipt {
  readonly executionId: string;
  readonly pactId: string;
  readonly authorizationId: string;
  readonly authorizationDigest: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly attemptId: string;
  readonly attemptNumber: number;
  readonly transactionHash: string;
  readonly ledger: number;
  readonly ledgerCloseTime: number;
  readonly escrowAddress: string;
  readonly buyer: string;
  readonly seller: string;
  readonly network: Network;
  readonly asset: AssetRef;
  readonly termsDigest: string;
  readonly revision: number;
  readonly contentDigest: string;
  readonly sequence: bigint;
  readonly transferProof: ConfirmedTransferProof;
  readonly feeAccounting: FeeAccountingRecord;
  readonly paidAt: number;
}

export interface ExecutionRecord {
  readonly executionId: string;
  readonly pactId: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly authorizationId: string;
  readonly authorizationDigest: string;
  readonly paymentStatus: ExecutionPaymentStatus;
  readonly activeAttemptNumber: number | null;
  readonly receipt: SettlementExecutionReceipt | null;
  readonly tokenRevalidation?: TokenPreconditionRevalidation | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface PreparedSettlementTx {
  readonly pactId: string;
  readonly network: Network;
  readonly networkPassphrase: string;
  readonly contractAddress: string;
  readonly method: string;
  readonly asset: AssetRef;
  readonly grossAmount: bigint;
  readonly protocolFeeAmount: bigint;
  readonly netPayeeAmount: bigint;
  readonly feeCollector: string | null;
  readonly maxNetworkFeeStroops: bigint;
  readonly sourceAccount: string;
  readonly payeeAddress: string;
  readonly sequence: bigint;
  readonly minTime: number;
  readonly maxTime: number;
  readonly requiredSigners: readonly string[];
  readonly termsDigest: string;
  readonly revision: number;
  readonly contentDigest: string;
  readonly envelopeDigest: string;
  readonly transactionHash?: string;
  readonly envelopeXdr?: string;
}

export interface SignedSettlementTx {
  readonly signerPublicKey: string;
  readonly signedPayload: string;
  readonly envelopeDigest?: string;
}

export interface CanonicalTransferEvent {
  readonly type: 'payout' | 'protocol_fee' | 'refund' | 'dispute';
  readonly fromAddress: string;
  readonly toAddress: string;
  readonly asset: AssetRef;
  readonly amount: bigint;
  readonly transactionHash: string;
}

export interface CanonicalTransactionInspection {
  readonly status: 'not_found' | 'pending' | 'confirmed' | 'failed' | 'expired';
  readonly transactionHash?: string;
  readonly ledger?: number;
  readonly ledgerCloseTime?: number;
  readonly currentLedgerCloseTime: number;
  readonly chargedNetworkFeeStroops?: bigint;
  readonly feeSourceAccount?: string;
  readonly transfers?: readonly CanonicalTransferEvent[];
  readonly escrowBalance: bigint;
  readonly escrowStatus:
    | 'awaiting_funding'
    | 'funding_pending'
    | 'funded'
    | 'released'
    | 'refunded'
    | 'disputed'
    | 'cancelled';
}

export interface EscrowSnapshot {
  readonly escrowAddress: string;
  readonly network: Network;
  readonly asset: AssetRef;
  readonly balance: bigint;
  readonly status:
    | 'awaiting_funding'
    | 'funding_pending'
    | 'funded'
    | 'released'
    | 'refunded'
    | 'disputed'
    | 'cancelled';
}

export interface SettlementSubmissionResult {
  readonly transactionHash: string;
  readonly status: 'submitted' | 'pending' | 'confirmed';
}

/** Chain / Soroban provider boundary for preparing, submitting, and inspecting settlements. */
export interface SettlementChainAdapter {
  getEscrowState(escrowAddress: string, asset: AssetRef): Promise<EscrowSnapshot>;
  prepareTransaction(input: {
    authorization: SettlementAuthorization;
    attemptNumber: number;
    idempotencyKey: string;
    protocolFeeAmount: bigint;
    netPayeeAmount: bigint;
    feeCollector: string | null;
    maxNetworkFeeStroops: bigint;
    minTime: number;
    maxTime: number;
    expectedSequence?: bigint;
  }): Promise<PreparedSettlementTx>;
  submitTransaction(input: {
    attempt: TransactionAttempt;
    preparedTx: PreparedSettlementTx;
    signedTx: SignedSettlementTx;
  }): Promise<SettlementSubmissionResult>;
  inspectCanonicalTransaction(input: {
    pactId: string;
    escrowAddress: string;
    asset: AssetRef;
    sourceAccount: string;
    sequence: bigint;
    transactionHash: string | null;
    idempotencyKey: string;
  }): Promise<CanonicalTransactionInspection>;
}

/** Wallet / KMS signing boundary. Private keys never enter `@pactum/settlement`. */
export interface SettlementTxSigner {
  signTransaction(
    tx: PreparedSettlementTx,
    authorization: SettlementAuthorization,
  ): Promise<SignedSettlementTx>;
}

/** Optional external XDR verifier (e.g. backed by `@stellar/stellar-sdk`). */
export interface SettlementEnvelopeVerifier {
  verify(
    tx: PreparedSettlementTx,
    authorization: SettlementAuthorization,
    pact: PactSnapshot,
  ): Promise<void> | void;
}

/** Durable persistence boundary for executions, attempts, locks, and consumed sequences. */
export interface SettlementExecutionStore {
  getExecution(pactId: string, idempotencyKey: string): ExecutionRecord | undefined;
  listExecutions(pactId: string): readonly ExecutionRecord[];
  saveExecution(record: ExecutionRecord): void;
  updateExecution(record: ExecutionRecord): void;

  listAttempts(pactId: string): readonly TransactionAttempt[];
  listAttemptsForExecution(executionId: string): readonly TransactionAttempt[];
  appendAttempt(attempt: TransactionAttempt): void;
  updateAttempt(attempt: TransactionAttempt): void;

  acquireLock(pactId: string): boolean;
  releaseLock(pactId: string): void;

  isSequenceConsumed(sourceAccount: string, sequence: bigint): boolean;
  markSequenceConsumed(sourceAccount: string, sequence: bigint): void;
}

export class InMemorySettlementExecutionStore implements SettlementExecutionStore {
  private readonly executions = new Map<string, ExecutionRecord>();
  private readonly executionsByPact = new Map<string, string[]>();
  private readonly attempts = new Map<string, TransactionAttempt>();
  private readonly attemptsByPact = new Map<string, string[]>();
  private readonly attemptsByExecution = new Map<string, string[]>();
  private readonly locks = new Set<string>();
  private readonly consumedSequences = new Set<string>();

  getExecution(pactId: string, idempotencyKey: string): ExecutionRecord | undefined {
    return this.executions.get(`${pactId}:${idempotencyKey}`);
  }

  listExecutions(pactId: string): readonly ExecutionRecord[] {
    const keys = this.executionsByPact.get(pactId) ?? [];
    const out: ExecutionRecord[] = [];
    for (const k of keys) {
      const entry = this.executions.get(k);
      if (entry) out.push(entry);
    }
    return Object.freeze(out);
  }

  saveExecution(record: ExecutionRecord): void {
    const composite = `${record.pactId}:${record.idempotencyKey}`;
    this.executions.set(composite, Object.freeze({ ...record }));
    const keys = this.executionsByPact.get(record.pactId) ?? [];
    if (!keys.includes(composite)) {
      keys.push(composite);
      this.executionsByPact.set(record.pactId, keys);
    }
  }

  updateExecution(record: ExecutionRecord): void {
    const composite = `${record.pactId}:${record.idempotencyKey}`;
    if (!this.executions.has(composite)) {
      return;
    }
    this.executions.set(composite, Object.freeze({ ...record }));
  }

  listAttempts(pactId: string): readonly TransactionAttempt[] {
    const ids = this.attemptsByPact.get(pactId) ?? [];
    const out: TransactionAttempt[] = [];
    for (const id of ids) {
      const entry = this.attempts.get(id);
      if (entry) out.push(entry);
    }
    return Object.freeze(out);
  }

  listAttemptsForExecution(executionId: string): readonly TransactionAttempt[] {
    const ids = this.attemptsByExecution.get(executionId) ?? [];
    const out: TransactionAttempt[] = [];
    for (const id of ids) {
      const entry = this.attempts.get(id);
      if (entry) out.push(entry);
    }
    return Object.freeze(out);
  }

  appendAttempt(attempt: TransactionAttempt): void {
    this.attempts.set(attempt.attemptId, Object.freeze({ ...attempt }));
    const byPact = this.attemptsByPact.get(attempt.pactId) ?? [];
    if (!byPact.includes(attempt.attemptId)) {
      byPact.push(attempt.attemptId);
      this.attemptsByPact.set(attempt.pactId, byPact);
    }
    const byExec = this.attemptsByExecution.get(attempt.executionId) ?? [];
    if (!byExec.includes(attempt.attemptId)) {
      byExec.push(attempt.attemptId);
      this.attemptsByExecution.set(attempt.executionId, byExec);
    }
  }

  updateAttempt(attempt: TransactionAttempt): void {
    if (!this.attempts.has(attempt.attemptId)) {
      return;
    }
    this.attempts.set(attempt.attemptId, Object.freeze({ ...attempt }));
  }

  acquireLock(pactId: string): boolean {
    if (this.locks.has(pactId)) {
      return false;
    }
    this.locks.add(pactId);
    return true;
  }

  releaseLock(pactId: string): void {
    this.locks.delete(pactId);
  }

  isSequenceConsumed(sourceAccount: string, sequence: bigint): boolean {
    return this.consumedSequences.has(`${sourceAccount}:${sequence.toString(10)}`);
  }

  markSequenceConsumed(sourceAccount: string, sequence: bigint): void {
    this.consumedSequences.add(`${sourceAccount}:${sequence.toString(10)}`);
  }
}

export type ExecutionEvent =
  | {
      readonly type: 'execution.attempt_persisted';
      readonly pactId: string;
      readonly executionId: string;
      readonly attemptId: string;
      readonly attemptNumber: number;
      readonly sequence: string;
      readonly minTime: number;
      readonly maxTime: number;
      readonly observedAt: number;
    }
  | {
      readonly type: 'execution.attempt_timed_out';
      readonly pactId: string;
      readonly executionId: string;
      readonly attemptId: string;
      readonly attemptNumber: number;
      readonly observedAt: number;
    }
  | {
      readonly type: 'execution.attempt_in_flight';
      readonly pactId: string;
      readonly executionId: string;
      readonly attemptId: string;
      readonly canonicalStatus: CanonicalTxStatus;
      readonly observedAt: number;
    }
  | {
      readonly type: 'execution.attempt_failed_retryable';
      readonly pactId: string;
      readonly executionId: string;
      readonly attemptId: string;
      readonly canonicalStatus: CanonicalTxStatus;
      readonly observedAt: number;
    }
  | {
      readonly type: 'execution.duplicate_replay';
      readonly pactId: string;
      readonly executionId: string;
      readonly transactionHash: string;
      readonly observedAt: number;
    }
  | {
      readonly type: 'execution.recovered';
      readonly pactId: string;
      readonly executionId: string;
      readonly attemptId: string;
      readonly transactionHash: string;
      readonly observedAt: number;
    }
  | {
      readonly type: 'execution.paid';
      readonly pactId: string;
      readonly executionId: string;
      readonly attemptId: string;
      readonly transactionHash: string;
      readonly grossAmount: string;
      readonly protocolFeeAmount: string;
      readonly netPayeeAmount: string;
      readonly chargedNetworkFeeStroops: string;
      readonly paidAt: number;
    }
  | {
      readonly type: 'execution.quarantined';
      readonly pactId: string;
      readonly executionId: string;
      readonly attemptId: string;
      readonly reason: string;
      readonly observedAt: number;
    }
  | {
      readonly type: 'execution.token_restriction';
      readonly pactId: string;
      readonly executionId: string;
      readonly attemptId: string;
      readonly kind: TokenRestrictionKind;
      readonly code: string;
      readonly destination: string;
      readonly observedAt: number;
    }
  | {
      readonly type: 'execution.token_revalidated';
      readonly pactId: string;
      readonly executionId: string;
      readonly destination: string;
      readonly digest: string;
      readonly observedAt: number;
    };

export interface ExecuteSettlementInput {
  readonly pactId: string;
  readonly actor: string;
  readonly authorizationId: string;
  readonly idempotencyKey: string;
  readonly expectedAuthorizationDigest?: string;
  readonly expectedSequence?: bigint;
  readonly protocolFeeAmount?: bigint;
  readonly feeCollector?: string | null;
  readonly maxNetworkFeeStroops?: bigint;
  readonly timeoutSeconds?: number;
}

export interface ReconcileSettlementInput {
  readonly pactId: string;
  readonly idempotencyKey: string;
}

export interface RevalidateTokenPreconditionsInput {
  readonly pactId: string;
  readonly idempotencyKey: string;
  readonly destination?: string;
}

export interface SettlementExecutionResult {
  readonly status: ExecutionPaymentStatus | 'failed_retryable';
  readonly execution: ExecutionRecord;
  readonly attempt: TransactionAttempt | null;
  readonly receipt: SettlementExecutionReceipt | null;
  readonly duplicate: boolean;
  readonly recovered: boolean;
}

export interface SettlementExecutorConfig {
  readonly defaultTransactionTimeoutSeconds?: number;
  readonly maxTransactionTimeoutSeconds?: number;
  readonly maxNetworkFeeCapStroops?: bigint;
  readonly expectedMethod?: string;
  readonly customNetworkPassphrase?: string;
  /** How long a token precondition revalidation remains valid before retry. */
  readonly tokenRevalidationTtlSeconds?: number;
}

export interface SettlementExecutorDeps {
  readonly pacts: PactReader;
  readonly policies: PolicyReader;
  readonly authorizations: SettlementAuthorizationReader;
  readonly delivery: ExecutionDeliveryReader;
  readonly adapter: SettlementChainAdapter;
  readonly signer: SettlementTxSigner;
  readonly clock: Clock;
  readonly store?: SettlementExecutionStore;
  readonly envelopeVerifier?: SettlementEnvelopeVerifier;
  readonly config?: SettlementExecutorConfig;
  readonly onEvent?: (event: ExecutionEvent) => void;
}

/** Computes the canonical envelope digest that a prepared settlement transaction must match. */
export function computePreparedSettlementEnvelopeDigest(
  tx: Omit<PreparedSettlementTx, 'envelopeDigest' | 'transactionHash' | 'envelopeXdr'>,
): string {
  return digestCanonical({
    pactId: tx.pactId,
    network: tx.network,
    networkPassphrase: tx.networkPassphrase,
    contractAddress: tx.contractAddress,
    method: tx.method,
    asset: assetKey(tx.asset),
    grossAmount: tx.grossAmount,
    protocolFeeAmount: tx.protocolFeeAmount,
    netPayeeAmount: tx.netPayeeAmount,
    feeCollector: tx.feeCollector,
    maxNetworkFeeStroops: tx.maxNetworkFeeStroops,
    sourceAccount: tx.sourceAccount,
    payeeAddress: tx.payeeAddress,
    sequence: tx.sequence,
    minTime: tx.minTime,
    maxTime: tx.maxTime,
    requiredSigners: [...tx.requiredSigners],
    termsDigest: tx.termsDigest,
    revision: tx.revision,
    contentDigest: tx.contentDigest,
  });
}

export class IdempotentSettlementExecutor {
  private readonly store: SettlementExecutionStore;
  private readonly defaultTimeoutSeconds: number;
  private readonly maxTimeoutSeconds: number;
  private readonly maxNetworkFeeCapStroops: bigint;
  private readonly expectedMethod: string;
  private readonly tokenRevalidationTtlSeconds: number;

  constructor(private readonly deps: SettlementExecutorDeps) {
    this.store = deps.store ?? new InMemorySettlementExecutionStore();
    this.defaultTimeoutSeconds =
      deps.config?.defaultTransactionTimeoutSeconds ?? DEFAULT_TX_TIMEOUT_SECONDS;
    this.maxTimeoutSeconds = deps.config?.maxTransactionTimeoutSeconds ?? MAX_TX_TIMEOUT_SECONDS;
    this.maxNetworkFeeCapStroops =
      deps.config?.maxNetworkFeeCapStroops ?? DEFAULT_MAX_NETWORK_FEE_STROOPS;
    this.expectedMethod = deps.config?.expectedMethod ?? DEFAULT_SETTLEMENT_METHOD;
    this.tokenRevalidationTtlSeconds =
      deps.config?.tokenRevalidationTtlSeconds ?? DEFAULT_TOKEN_REVALIDATION_TTL_SECONDS;
  }

  /**
   * Executes settlement idempotently for a PACT-035 authorized pact.
   *
   * If an unresolved prior attempt exists (`prepared`, `submitted`, or
   * `timed_out`), canonical ledger status is inspected *before* any retry is
   * permitted. Never marks `paid` before confirmed transfer and fee accounting.
   */
  async execute(input: ExecuteSettlementInput): Promise<SettlementExecutionResult> {
    assertNoSecretMaterial(input, 'executeSettlement input');

    const pact = this.requirePact(input.pactId);
    const idempotencyKey = normalizeKey(input.idempotencyKey, 'execute');

    const protocolFeeAmount = input.protocolFeeAmount ?? 0n;
    const feeCollector = input.feeCollector ?? null;
    const maxNetworkFeeStroops = input.maxNetworkFeeStroops ?? DEFAULT_MAX_NETWORK_FEE_STROOPS;
    const timeoutSeconds = input.timeoutSeconds ?? this.defaultTimeoutSeconds;

    if (
      !Number.isInteger(timeoutSeconds) ||
      timeoutSeconds <= 0 ||
      timeoutSeconds > this.maxTimeoutSeconds
    ) {
      fail(
        'TRANSACTION_TIMEOUT',
        `timeoutSeconds must be a positive integer <= ${this.maxTimeoutSeconds}.`,
        { pactId: pact.pactId, timeoutSeconds, maxTimeoutSeconds: this.maxTimeoutSeconds },
      );
    }

    validateFeeParameters(
      pact,
      protocolFeeAmount,
      feeCollector,
      maxNetworkFeeStroops,
      this.maxNetworkFeeCapStroops,
    );
    const netPayeeAmount = pact.amount - protocolFeeAmount;

    const requestFingerprint = digestCanonical({
      pactId: pact.pactId,
      actor: input.actor,
      authorizationId: input.authorizationId,
      expectedAuthorizationDigest: input.expectedAuthorizationDigest ?? null,
      protocolFeeAmount,
      feeCollector,
      maxNetworkFeeStroops,
    });

    const existing = this.store.getExecution(pact.pactId, idempotencyKey);
    if (existing) {
      if (existing.requestFingerprint !== requestFingerprint) {
        fail(
          'IDEMPOTENCY_KEY_REUSED',
          `Idempotency key "${idempotencyKey}" was already used for a different execution on pact ${pact.pactId}.`,
          { pactId: pact.pactId, idempotencyKey, executionId: existing.executionId },
        );
      }
      if (existing.paymentStatus === 'paid' && existing.receipt) {
        const confirmedAttempt =
          this.findAttempt(existing.executionId, existing.receipt.attemptNumber) ?? null;
        this.emit({
          type: 'execution.duplicate_replay',
          pactId: pact.pactId,
          executionId: existing.executionId,
          transactionHash: existing.receipt.transactionHash,
          observedAt: this.deps.clock.nowSeconds(),
        });
        return {
          status: 'paid',
          execution: existing,
          attempt: confirmedAttempt,
          receipt: existing.receipt,
          duplicate: true,
          recovered: false,
        };
      }
      if (existing.paymentStatus === 'quarantined') {
        fail(
          'EXECUTION_QUARANTINED',
          `Execution ${existing.executionId} for pact ${pact.pactId} is quarantined due to contradictory state.`,
          { pactId: pact.pactId, executionId: existing.executionId },
        );
      }
    }

    // Check cross-key pact state before locking or creating any new execution.
    this.assertNoConflictingPactExecution(pact.pactId, idempotencyKey);

    if (input.actor !== pact.buyer) {
      fail('BUYER_ROLE_REQUIRED', `Only the buyer of pact ${pact.pactId} may execute settlement.`, {
        pactId: pact.pactId,
        actor: input.actor,
      });
    }

    if (!this.store.acquireLock(pact.pactId)) {
      fail(
        'ATTEMPT_IN_FLIGHT',
        `Another settlement execution is currently active for pact ${pact.pactId}.`,
        { pactId: pact.pactId, idempotencyKey },
      );
    }

    try {
      let execution = this.store.getExecution(pact.pactId, idempotencyKey);
      if (!execution) {
        const now = this.deps.clock.nowSeconds();
        const executionId = `exec-${digestCanonical({ pactId: pact.pactId, idempotencyKey }).slice(0, 24)}`;
        execution = Object.freeze({
          executionId,
          pactId: pact.pactId,
          idempotencyKey,
          requestFingerprint,
          authorizationId: input.authorizationId,
          authorizationDigest: input.expectedAuthorizationDigest ?? '',
          paymentStatus: 'unpaid',
          activeAttemptNumber: null,
          receipt: null,
          createdAt: now,
          updatedAt: now,
        });
        this.store.saveExecution(execution);
      }

      // Inspect canonical status of any unresolved attempt on THIS execution before retrying.
      const unresolved = this.findUnresolvedAttempt(execution.executionId);
      if (unresolved) {
        const resolved = await this.inspectAndResolveAttempt(pact, execution, unresolved);
        if (resolved.status === 'paid') {
          return resolved;
        }
        if (resolved.status === 'awaiting_confirmation') {
          fail(
            'ATTEMPT_IN_FLIGHT',
            `Attempt #${unresolved.attemptNumber} for pact ${pact.pactId} is still unresolved; inspect canonical status before retrying.`,
            {
              pactId: pact.pactId,
              executionId: execution.executionId,
              attemptId: unresolved.attemptId,
              attemptNumber: unresolved.attemptNumber,
              transactionHash: unresolved.transactionHash,
            },
          );
        }
        // resolved.status === 'failed_retryable': fall through to create next attempt!
        execution = this.store.getExecution(pact.pactId, idempotencyKey)!;
      }

      // Validate upstream PACT-035 authorization, delivery, policy, and live escrow.
      const authorization = this.validateAuthorizationAndDelivery(
        pact,
        input.authorizationId,
        input.expectedAuthorizationDigest,
      );

      // If a prior attempt failed due to a token restriction, require an explicit,
      // fresh revalidation of trustline/authorization before any retry is permitted.
      this.assertTokenRevalidationSatisfied(pact, execution);
      if (execution.authorizationDigest === '') {
        execution = Object.freeze({
          ...execution,
          authorizationDigest: authorization.authorizationDigest,
          updatedAt: this.deps.clock.nowSeconds(),
        });
        this.store.updateExecution(execution);
      }

      await this.fetchValidatedPreSubmitEscrow(pact);

      const priorAttempts = this.store.listAttemptsForExecution(execution.executionId);
      const attemptNumber = priorAttempts.length + 1;
      const now = this.deps.clock.nowSeconds();
      const minTime = now;
      const maxTime = now + timeoutSeconds;

      let preparedTx: PreparedSettlementTx;
      try {
        preparedTx = await this.deps.adapter.prepareTransaction({
          authorization,
          attemptNumber,
          idempotencyKey,
          protocolFeeAmount,
          netPayeeAmount,
          feeCollector,
          maxNetworkFeeStroops,
          minTime,
          maxTime,
          expectedSequence: input.expectedSequence,
        });
      } catch (error) {
        if (isSettlementError(error)) throw error;
        const restriction = classifyTokenRestriction(error, {
          pactId: pact.pactId,
          destination: pact.seller,
          asset: pact.asset,
          stage: 'simulation',
          observedAt: this.deps.clock.nowSeconds(),
        });
        if (restriction) {
          this.recordTokenRestriction(pact, execution, null, restriction);
          fail(
            'TOKEN_RESTRICTION',
            `Token restriction (${restriction.kind}) blocked settlement preparation for pact ${pact.pactId}; funds preserved and revalidation required.`,
            {
              pactId: pact.pactId,
              executionId: execution.executionId,
              kind: restriction.kind,
              code: restriction.code,
              destination: restriction.destination,
              requiresRevalidation: true,
            },
          );
        }
        fail(
          'PROVIDER_OUTAGE',
          `Provider unavailable while preparing settlement attempt #${attemptNumber} for pact ${pact.pactId}.`,
          {
            pactId: pact.pactId,
            executionId: execution.executionId,
            attemptNumber,
            stage: 'prepare',
          },
        );
      }

      await this.validatePreparedTransaction(pact, authorization, preparedTx, {
        protocolFeeAmount,
        netPayeeAmount,
        feeCollector,
        maxNetworkFeeStroops,
        expectedSequence: input.expectedSequence,
      });

      const signedTx = await this.deps.signer.signTransaction(preparedTx, authorization);
      this.validateSignedTransaction(pact, preparedTx, signedTx);

      // Persist the attempt BEFORE network submission so timeouts/crashes are always traceable.
      const attemptId = `attempt-${execution.executionId}-${attemptNumber}`;
      const attempt: TransactionAttempt = Object.freeze({
        attemptId,
        attemptNumber,
        executionId: execution.executionId,
        pactId: pact.pactId,
        idempotencyKey,
        authorizationId: authorization.authorizationId,
        authorizationDigest: authorization.authorizationDigest,
        network: preparedTx.network,
        networkPassphrase: preparedTx.networkPassphrase,
        contractAddress: preparedTx.contractAddress,
        asset: Object.freeze({ ...preparedTx.asset }),
        grossAmount: preparedTx.grossAmount,
        protocolFeeAmount: preparedTx.protocolFeeAmount,
        netPayeeAmount: preparedTx.netPayeeAmount,
        feeCollector: preparedTx.feeCollector,
        maxNetworkFeeStroops: preparedTx.maxNetworkFeeStroops,
        sourceAccount: preparedTx.sourceAccount,
        payeeAddress: preparedTx.payeeAddress,
        sequence: preparedTx.sequence,
        minTime: preparedTx.minTime,
        maxTime: preparedTx.maxTime,
        envelopeDigest: preparedTx.envelopeDigest,
        transactionHash: preparedTx.transactionHash ?? null,
        status: 'prepared',
        canonicalStatus: null,
        canonicalLedger: null,
        canonicalCheckedAt: null,
        failureCode: null,
        createdAt: now,
        submittedAt: null,
        resolvedAt: null,
      });

      this.store.appendAttempt(attempt);
      execution = Object.freeze({
        ...execution,
        paymentStatus: 'awaiting_confirmation',
        activeAttemptNumber: attemptNumber,
        updatedAt: now,
      });
      this.store.updateExecution(execution);

      this.emit({
        type: 'execution.attempt_persisted',
        pactId: pact.pactId,
        executionId: execution.executionId,
        attemptId,
        attemptNumber,
        sequence: preparedTx.sequence.toString(10),
        minTime: preparedTx.minTime,
        maxTime: preparedTx.maxTime,
        observedAt: now,
      });

      let submittedAttempt: TransactionAttempt = Object.freeze({
        ...attempt,
        status: 'submitted',
        submittedAt: this.deps.clock.nowSeconds(),
      });
      this.store.updateAttempt(submittedAttempt);

      let submission: SettlementSubmissionResult;
      try {
        submission = await this.deps.adapter.submitTransaction({
          attempt: submittedAttempt,
          preparedTx,
          signedTx,
        });
      } catch (error) {
        if (isSettlementError(error)) {
          throw error;
        }
        const restriction = classifyTokenRestriction(error, {
          pactId: pact.pactId,
          destination: pact.seller,
          asset: pact.asset,
          stage: 'submission',
          observedAt: this.deps.clock.nowSeconds(),
        });
        if (restriction) {
          this.recordTokenRestriction(pact, execution, submittedAttempt, restriction);
          fail(
            'TOKEN_RESTRICTION',
            `Token restriction (${restriction.kind}) blocked settlement submission for pact ${pact.pactId}; funds preserved and revalidation required.`,
            {
              pactId: pact.pactId,
              executionId: execution.executionId,
              attemptId,
              attemptNumber,
              kind: restriction.kind,
              code: restriction.code,
              destination: restriction.destination,
              requiresRevalidation: true,
            },
          );
        }
        const timedOutAt = this.deps.clock.nowSeconds();
        const timedOutAttempt: TransactionAttempt = Object.freeze({
          ...submittedAttempt,
          status: 'timed_out',
          failureCode: 'PROVIDER_OUTAGE',
        });
        this.store.updateAttempt(timedOutAttempt);
        this.emit({
          type: 'execution.attempt_timed_out',
          pactId: pact.pactId,
          executionId: execution.executionId,
          attemptId,
          attemptNumber,
          observedAt: timedOutAt,
        });
        fail(
          'PROVIDER_OUTAGE',
          `Submission timed out for pact ${pact.pactId} attempt #${attemptNumber}; inspect canonical status before retrying.`,
          {
            pactId: pact.pactId,
            executionId: execution.executionId,
            attemptId,
            attemptNumber,
            recoverable: true,
          },
        );
      }

      assertNoSecretMaterial(submission, 'settlement submission result');
      if (!isHexDigest(submission.transactionHash)) {
        this.quarantineExecution(
          pact.pactId,
          execution,
          submittedAttempt,
          'contradictory',
          'malformed_submission_tx_hash',
        );
        fail(
          'CONTRADICTORY_CANONICAL_STATE',
          `Provider returned a malformed transaction hash for pact ${pact.pactId}.`,
          { pactId: pact.pactId, executionId: execution.executionId, attemptId },
        );
      }

      submittedAttempt = Object.freeze({
        ...submittedAttempt,
        transactionHash: submission.transactionHash,
      });
      this.store.updateAttempt(submittedAttempt);

      // Never mark paid on submission response alone: inspect canonical ledger,
      // confirmed transfer proof, and fee accounting before finalizing.
      return await this.inspectAndResolveAttempt(pact, execution, submittedAttempt);
    } finally {
      this.store.releaseLock(pact.pactId);
    }
  }

  /**
   * Inspects canonical ledger status for an existing execution's latest attempt
   * without submitting a new transaction.
   */
  async reconcile(input: ReconcileSettlementInput): Promise<SettlementExecutionResult> {
    assertNoSecretMaterial(input, 'reconcileSettlement input');

    const pact = this.requirePact(input.pactId);
    const idempotencyKey = normalizeKey(input.idempotencyKey, 'reconcile');

    const existing = this.store.getExecution(pact.pactId, idempotencyKey);
    if (!existing) {
      fail(
        'AUTHORIZATION_NOT_FOUND',
        `No execution record found for pact ${pact.pactId} and key "${idempotencyKey}".`,
        { pactId: pact.pactId, idempotencyKey },
      );
    }

    if (existing.paymentStatus === 'paid' && existing.receipt) {
      const attempt =
        this.findAttempt(existing.executionId, existing.receipt.attemptNumber) ?? null;
      return {
        status: 'paid',
        execution: existing,
        attempt,
        receipt: existing.receipt,
        duplicate: false,
        recovered: false,
      };
    }

    if (existing.paymentStatus === 'quarantined') {
      fail(
        'EXECUTION_QUARANTINED',
        `Execution ${existing.executionId} for pact ${pact.pactId} is quarantined.`,
        { pactId: pact.pactId, executionId: existing.executionId },
      );
    }

    const attempts = this.store.listAttemptsForExecution(existing.executionId);
    const latest = attempts.length > 0 ? attempts[attempts.length - 1]! : null;
    if (!latest) {
      return {
        status: existing.paymentStatus,
        execution: existing,
        attempt: null,
        receipt: null,
        duplicate: false,
        recovered: false,
      };
    }

    if (latest.status === 'failed_retryable') {
      return {
        status: 'failed_retryable',
        execution: existing,
        attempt: latest,
        receipt: null,
        duplicate: false,
        recovered: false,
      };
    }

    if (!this.store.acquireLock(pact.pactId)) {
      fail(
        'ATTEMPT_IN_FLIGHT',
        `Settlement execution for pact ${pact.pactId} is currently locked by another worker.`,
        { pactId: pact.pactId, executionId: existing.executionId },
      );
    }

    try {
      return await this.inspectAndResolveAttempt(pact, existing, latest);
    } finally {
      this.store.releaseLock(pact.pactId);
    }
  }

  /**
   * Explicitly revalidates token preconditions (trustline presence and issuer
   * authorization) for the destination before a retry is permitted after a
   * token restriction failure. Fails closed if the destination is still
   * restricted.
   */
  async revalidateTokenPreconditions(
    input: RevalidateTokenPreconditionsInput,
  ): Promise<TokenPreconditionRevalidation> {
    assertNoSecretMaterial(input, 'revalidateTokenPreconditions input');

    const pact = this.requirePact(input.pactId);
    const idempotencyKey = normalizeKey(input.idempotencyKey, 'revalidateTokenPreconditions');
    const destination = input.destination ?? pact.seller;

    if (!isValidAccountAddress(destination)) {
      fail('INVALID_REQUEST', `Destination "${destination}" is not a valid Stellar account.`, {
        pactId: pact.pactId,
      });
    }

    const execution = this.store.getExecution(pact.pactId, idempotencyKey);
    if (!execution) {
      fail(
        'AUTHORIZATION_NOT_FOUND',
        `No execution record found for pact ${pact.pactId} and key "${idempotencyKey}".`,
        { pactId: pact.pactId, idempotencyKey },
      );
    }

    const policy = resolveAcceptedPolicy(pact, this.deps.policies);
    assertSupportedNetwork(pact, policy);
    assertSupportedAsset(pact, policy);

    const now = this.deps.clock.nowSeconds();
    const revalidation = await this.performTokenPreconditionCheck(
      pact,
      destination,
      now,
    );

    if (!revalidation.trustlinePresent || !revalidation.authorized) {
      const kind: TokenRestrictionKind = !revalidation.trustlinePresent
        ? 'trustline_missing'
        : 'not_authorized';
      const restriction: TokenRestrictionReport = Object.freeze({
        kind,
        code: kind === 'trustline_missing' ? 'TOKEN_TRUSTLINE_MISSING' : 'TOKEN_NOT_AUTHORIZED',
        message:
          kind === 'trustline_missing'
            ? `Destination ${destination} has no trustline for asset ${pact.asset.code}.`
            : `Destination ${destination} trustline for asset ${pact.asset.code} is not authorized.`,
        pactId: pact.pactId,
        destination,
        asset: Object.freeze({ ...pact.asset }),
        stage: 'simulation',
        retryable: true,
        requiresRevalidation: true,
        observedAt: now,
      });
      this.recordTokenRestriction(pact, execution, null, restriction);
      fail(
        'TOKEN_RESTRICTION',
        `Token restriction (${kind}) still present for destination ${destination} on pact ${pact.pactId}.`,
        {
          pactId: pact.pactId,
          executionId: execution.executionId,
          kind,
          destination,
          requiresRevalidation: true,
        },
      );
    }

    const updatedExecution: ExecutionRecord = Object.freeze({
      ...execution,
      tokenRevalidation: revalidation,
      updatedAt: now,
    });
    this.store.updateExecution(updatedExecution);

    this.emit({
      type: 'execution.token_revalidated',
      pactId: pact.pactId,
      executionId: execution.executionId,
      destination,
      digest: revalidation.digest,
      observedAt: now,
    });

    return revalidation;
  }

  getExecution(pactId: string, idempotencyKey: string): ExecutionRecord | undefined {
    return this.store.getExecution(pactId, idempotencyKey);
  }

  getAttempts(pactId: string): readonly TransactionAttempt[] {
    return this.store.listAttempts(pactId);
  }

  private async inspectAndResolveAttempt(
    pact: PactSnapshot,
    execution: ExecutionRecord,
    attempt: TransactionAttempt,
  ): Promise<SettlementExecutionResult> {
    let inspection: CanonicalTransactionInspection;
    try {
      inspection = await this.deps.adapter.inspectCanonicalTransaction({
        pactId: pact.pactId,
        escrowAddress: pact.escrowAddress,
        asset: pact.asset,
        sourceAccount: attempt.sourceAccount,
        sequence: attempt.sequence,
        transactionHash: attempt.transactionHash,
        idempotencyKey: attempt.idempotencyKey,
      });
    } catch (error) {
      if (isSettlementError(error)) throw error;
      const restriction = classifyTokenRestriction(error, {
        pactId: pact.pactId,
        destination: pact.seller,
        asset: pact.asset,
        stage: 'settlement',
        observedAt: this.deps.clock.nowSeconds(),
      });
      if (restriction) {
        this.recordTokenRestriction(pact, execution, attempt, restriction);
        fail(
          'TOKEN_RESTRICTION',
          `Token restriction (${restriction.kind}) observed while inspecting settlement for pact ${pact.pactId}; funds preserved and revalidation required.`,
          {
            pactId: pact.pactId,
            executionId: execution.executionId,
            attemptId: attempt.attemptId,
            kind: restriction.kind,
            code: restriction.code,
            destination: restriction.destination,
            requiresRevalidation: true,
          },
        );
      }
      fail(
        'PROVIDER_OUTAGE',
        `Canonical transaction inspection failed for pact ${pact.pactId} attempt #${attempt.attemptNumber}.`,
        {
          pactId: pact.pactId,
          executionId: execution.executionId,
          attemptId: attempt.attemptId,
          attemptNumber: attempt.attemptNumber,
          recoverable: true,
        },
      );
    }

    assertNoSecretMaterial(inspection, 'canonical transaction inspection');
    const checkedAt = this.deps.clock.nowSeconds();

    if (inspection.status === 'pending') {
      if (
        inspection.escrowStatus === 'released' ||
        inspection.escrowStatus === 'refunded' ||
        inspection.escrowStatus === 'disputed' ||
        (inspection.transfers && inspection.transfers.length > 0)
      ) {
        this.quarantineExecution(
          pact.pactId,
          execution,
          attempt,
          'contradictory',
          `pending_contradicts_escrow_${inspection.escrowStatus}`,
        );
        fail(
          'CONTRADICTORY_CANONICAL_STATE',
          `Canonical inspection reports pending transaction while escrow/transfers show "${inspection.escrowStatus}".`,
          { pactId: pact.pactId, executionId: execution.executionId, attemptId: attempt.attemptId },
        );
      }

      const updatedAttempt: TransactionAttempt = Object.freeze({
        ...attempt,
        transactionHash: inspection.transactionHash ?? attempt.transactionHash,
        canonicalStatus: 'pending',
        canonicalCheckedAt: checkedAt,
      });
      this.store.updateAttempt(updatedAttempt);
      this.emit({
        type: 'execution.attempt_in_flight',
        pactId: pact.pactId,
        executionId: execution.executionId,
        attemptId: attempt.attemptId,
        canonicalStatus: 'pending',
        observedAt: checkedAt,
      });
      return {
        status: 'awaiting_confirmation',
        execution,
        attempt: updatedAttempt,
        receipt: null,
        duplicate: false,
        recovered: false,
      };
    }

    if (inspection.status === 'not_found') {
      const transfersObserved = (inspection.transfers?.length ?? 0) > 0;
      if (
        transfersObserved ||
        inspection.escrowStatus === 'released' ||
        inspection.escrowBalance !== pact.amount
      ) {
        this.quarantineExecution(
          pact.pactId,
          execution,
          attempt,
          'contradictory',
          'not_found_contradicts_escrow_movement',
        );
        fail(
          'CONTRADICTORY_CANONICAL_STATE',
          `Canonical inspection did not find transaction for pact ${pact.pactId}, yet escrow state/balance indicates movement.`,
          {
            pactId: pact.pactId,
            executionId: execution.executionId,
            escrowStatus: inspection.escrowStatus,
            observedBalance: inspection.escrowBalance.toString(10),
          },
        );
      }

      // On Stellar, a transaction with `maxTime` can still land until ledgerCloseTime > maxTime.
      if (inspection.currentLedgerCloseTime <= attempt.maxTime) {
        const updatedAttempt: TransactionAttempt = Object.freeze({
          ...attempt,
          canonicalStatus: 'not_found',
          canonicalCheckedAt: checkedAt,
        });
        this.store.updateAttempt(updatedAttempt);
        this.emit({
          type: 'execution.attempt_in_flight',
          pactId: pact.pactId,
          executionId: execution.executionId,
          attemptId: attempt.attemptId,
          canonicalStatus: 'not_found',
          observedAt: checkedAt,
        });
        return {
          status: 'awaiting_confirmation',
          execution,
          attempt: updatedAttempt,
          receipt: null,
          duplicate: false,
          recovered: false,
        };
      }

      // Ledger time passed maxTime without inclusion -> safe to mark failed_retryable.
      const expiredAttempt: TransactionAttempt = Object.freeze({
        ...attempt,
        status: 'failed_retryable',
        canonicalStatus: 'expired',
        canonicalCheckedAt: checkedAt,
        failureCode: 'TRANSACTION_TIMEOUT',
        resolvedAt: checkedAt,
      });
      this.store.updateAttempt(expiredAttempt);
      this.emit({
        type: 'execution.attempt_failed_retryable',
        pactId: pact.pactId,
        executionId: execution.executionId,
        attemptId: attempt.attemptId,
        canonicalStatus: 'expired',
        observedAt: checkedAt,
      });
      return {
        status: 'failed_retryable',
        execution,
        attempt: expiredAttempt,
        receipt: null,
        duplicate: false,
        recovered: false,
      };
    }

    if (inspection.status === 'failed' || inspection.status === 'expired') {
      const hasPayoutOrFee =
        inspection.transfers?.some((t) => t.type === 'payout' || t.type === 'protocol_fee') ??
        false;
      if (
        hasPayoutOrFee ||
        inspection.escrowStatus === 'released' ||
        inspection.escrowBalance !== pact.amount
      ) {
        this.quarantineExecution(
          pact.pactId,
          execution,
          attempt,
          'contradictory',
          `${inspection.status}_contradicts_escrow_state`,
        );
        fail(
          'CONTRADICTORY_CANONICAL_STATE',
          `Canonical transaction status is "${inspection.status}" while escrow balance/transfers indicate funds moved.`,
          {
            pactId: pact.pactId,
            executionId: execution.executionId,
            canonicalStatus: inspection.status,
            escrowStatus: inspection.escrowStatus,
            observedBalance: inspection.escrowBalance.toString(10),
          },
        );
      }

      const failedAttempt: TransactionAttempt = Object.freeze({
        ...attempt,
        transactionHash: inspection.transactionHash ?? attempt.transactionHash,
        status: 'failed_retryable',
        canonicalStatus: inspection.status,
        canonicalLedger: inspection.ledger ?? null,
        canonicalCheckedAt: checkedAt,
        failureCode: inspection.status === 'expired' ? 'TRANSACTION_TIMEOUT' : 'PROVIDER_OUTAGE',
        resolvedAt: checkedAt,
      });
      this.store.updateAttempt(failedAttempt);
      this.emit({
        type: 'execution.attempt_failed_retryable',
        pactId: pact.pactId,
        executionId: execution.executionId,
        attemptId: attempt.attemptId,
        canonicalStatus: inspection.status,
        observedAt: checkedAt,
      });
      return {
        status: 'failed_retryable',
        execution,
        attempt: failedAttempt,
        receipt: null,
        duplicate: false,
        recovered: false,
      };
    }

    // inspection.status === 'confirmed'
    // Hard gate: NEVER mark paid without valid ledger metadata, confirmed transfer proof,
    // and reconciled fee accounting + fund conservation.
    const txHash = inspection.transactionHash ?? attempt.transactionHash;
    if (!txHash || !isHexDigest(txHash)) {
      this.quarantineExecution(
        pact.pactId,
        execution,
        attempt,
        'contradictory',
        'confirmed_without_valid_tx_hash',
      );
      fail(
        'CONTRADICTORY_CANONICAL_STATE',
        `Confirmed canonical inspection missing valid transaction hash for pact ${pact.pactId}.`,
        { pactId: pact.pactId, executionId: execution.executionId, attemptId: attempt.attemptId },
      );
    }

    if (
      !Number.isInteger(inspection.ledger) ||
      (inspection.ledger ?? 0) <= 0 ||
      !Number.isInteger(inspection.ledgerCloseTime) ||
      (inspection.ledgerCloseTime ?? 0) <= 0
    ) {
      fail(
        'TRANSFER_NOT_CONFIRMED',
        `Confirmed transaction ${txHash} is missing closed ledger metadata.`,
        { pactId: pact.pactId, executionId: execution.executionId, transactionHash: txHash },
      );
    }

    const ledger = inspection.ledger!;
    const ledgerCloseTime = inspection.ledgerCloseTime!;

    const transferProof = this.verifyConfirmedTransferProof(
      pact,
      execution,
      attempt,
      txHash,
      ledger,
      ledgerCloseTime,
      inspection,
    );

    const feeAccounting = this.verifyFeeAccountingAndConservation(
      pact,
      execution,
      attempt,
      inspection,
    );

    const wasTimedOutOrPriorUnresolved = attempt.status === 'timed_out';
    const confirmedAttempt: TransactionAttempt = Object.freeze({
      ...attempt,
      transactionHash: txHash,
      status: 'confirmed',
      canonicalStatus: 'confirmed',
      canonicalLedger: ledger,
      canonicalCheckedAt: checkedAt,
      failureCode: null,
      resolvedAt: checkedAt,
    });
    this.store.updateAttempt(confirmedAttempt);
    this.store.markSequenceConsumed(attempt.sourceAccount, attempt.sequence);

    const authorization = this.deps.authorizations.get(pact.pactId, attempt.authorizationId);
    const receipt: SettlementExecutionReceipt = Object.freeze({
      executionId: execution.executionId,
      pactId: pact.pactId,
      authorizationId: attempt.authorizationId,
      authorizationDigest: attempt.authorizationDigest,
      idempotencyKey: execution.idempotencyKey,
      requestFingerprint: execution.requestFingerprint,
      attemptId: confirmedAttempt.attemptId,
      attemptNumber: confirmedAttempt.attemptNumber,
      transactionHash: txHash,
      ledger,
      ledgerCloseTime,
      escrowAddress: pact.escrowAddress,
      buyer: pact.buyer,
      seller: pact.seller,
      network: pact.network,
      asset: Object.freeze({ ...pact.asset }),
      termsDigest: authorization?.termsDigest ?? pact.termsDigest,
      revision: authorization?.revision ?? 0,
      contentDigest: authorization?.contentDigest ?? '',
      sequence: confirmedAttempt.sequence,
      transferProof,
      feeAccounting,
      paidAt: checkedAt,
    });

    const paidExecution: ExecutionRecord = Object.freeze({
      ...execution,
      paymentStatus: 'paid',
      activeAttemptNumber: confirmedAttempt.attemptNumber,
      receipt,
      updatedAt: checkedAt,
    });
    this.store.updateExecution(paidExecution);

    if (wasTimedOutOrPriorUnresolved) {
      this.emit({
        type: 'execution.recovered',
        pactId: pact.pactId,
        executionId: execution.executionId,
        attemptId: confirmedAttempt.attemptId,
        transactionHash: txHash,
        observedAt: checkedAt,
      });
    }

    this.emit({
      type: 'execution.paid',
      pactId: pact.pactId,
      executionId: execution.executionId,
      attemptId: confirmedAttempt.attemptId,
      transactionHash: txHash,
      grossAmount: feeAccounting.grossEscrowAmount.toString(10),
      protocolFeeAmount: feeAccounting.protocolFeeAmount.toString(10),
      netPayeeAmount: feeAccounting.netPayeeAmount.toString(10),
      chargedNetworkFeeStroops: feeAccounting.chargedNetworkFeeStroops.toString(10),
      paidAt: checkedAt,
    });

    return {
      status: 'paid',
      execution: paidExecution,
      attempt: confirmedAttempt,
      receipt,
      duplicate: false,
      recovered: wasTimedOutOrPriorUnresolved,
    };
  }

  private verifyConfirmedTransferProof(
    pact: PactSnapshot,
    execution: ExecutionRecord,
    attempt: TransactionAttempt,
    txHash: string,
    ledger: number,
    ledgerCloseTime: number,
    inspection: CanonicalTransactionInspection,
  ): ConfirmedTransferProof {
    const transfers = inspection.transfers ?? [];
    if (transfers.length === 0) {
      fail(
        'TRANSFER_NOT_CONFIRMED',
        `Transaction ${txHash} confirmed without any transfer records; pact ${pact.pactId} remains unpaid.`,
        { pactId: pact.pactId, executionId: execution.executionId, transactionHash: txHash },
      );
    }

    const contradictory = transfers.find((t) => t.type === 'refund' || t.type === 'dispute');
    if (contradictory) {
      this.quarantineExecution(
        pact.pactId,
        execution,
        attempt,
        'contradictory',
        `contradictory_transfer_${contradictory.type}`,
      );
      fail(
        'CONTRADICTORY_CANONICAL_STATE',
        `Contradictory "${contradictory.type}" transfer observed during settlement of pact ${pact.pactId}.`,
        { pactId: pact.pactId, executionId: execution.executionId, transactionHash: txHash },
      );
    }

    const payouts = transfers.filter((t) => t.type === 'payout');
    if (payouts.length !== 1) {
      this.quarantineExecution(
        pact.pactId,
        execution,
        attempt,
        'contradictory',
        `unexpected_payout_count_${payouts.length}`,
      );
      fail(
        payouts.length === 0 ? 'TRANSFER_NOT_CONFIRMED' : 'CONTRADICTORY_CANONICAL_STATE',
        `Expected exactly 1 payout transfer for pact ${pact.pactId}, observed ${payouts.length}.`,
        { pactId: pact.pactId, executionId: execution.executionId, payoutCount: payouts.length },
      );
    }

    const payout = payouts[0]!;
    if (
      payout.transactionHash !== txHash ||
      payout.fromAddress !== pact.escrowAddress ||
      payout.toAddress !== pact.seller ||
      !assetsEqual(payout.asset, pact.asset)
    ) {
      this.quarantineExecution(
        pact.pactId,
        execution,
        attempt,
        'contradictory',
        'payout_target_or_asset_mismatch',
      );
      fail(
        'CONTRADICTORY_CANONICAL_STATE',
        `Confirmed payout transfer parties/asset contradict pact ${pact.pactId}.`,
        { pactId: pact.pactId, executionId: execution.executionId, transactionHash: txHash },
      );
    }

    if (payout.amount !== attempt.netPayeeAmount) {
      fail(
        payout.amount < attempt.netPayeeAmount
          ? 'TRANSFER_NOT_CONFIRMED'
          : 'CONTRADICTORY_CANONICAL_STATE',
        `Confirmed payout amount (${payout.amount.toString(10)}) does not equal expected net payee amount (${attempt.netPayeeAmount.toString(10)}).`,
        {
          pactId: pact.pactId,
          executionId: execution.executionId,
          expectedAmount: attempt.netPayeeAmount.toString(10),
          observedAmount: payout.amount.toString(10),
        },
      );
    }

    const feeTransfers = transfers.filter((t) => t.type === 'protocol_fee');
    let protocolFeeTransfer: ConfirmedTransferProof['protocolFeeTransfer'] = null;
    if (attempt.protocolFeeAmount > 0n) {
      if (feeTransfers.length !== 1) {
        fail(
          'FEE_ACCOUNTING_FAILED',
          `Expected 1 protocol fee transfer for pact ${pact.pactId}, observed ${feeTransfers.length}.`,
          { pactId: pact.pactId, executionId: execution.executionId },
        );
      }
      const feeTx = feeTransfers[0]!;
      if (
        feeTx.transactionHash !== txHash ||
        feeTx.fromAddress !== pact.escrowAddress ||
        feeTx.toAddress !== attempt.feeCollector ||
        !assetsEqual(feeTx.asset, pact.asset) ||
        feeTx.amount !== attempt.protocolFeeAmount
      ) {
        this.quarantineExecution(
          pact.pactId,
          execution,
          attempt,
          'contradictory',
          'protocol_fee_transfer_mismatch',
        );
        fail(
          'FEE_ACCOUNTING_FAILED',
          `Confirmed protocol fee transfer does not match fee accounting for pact ${pact.pactId}.`,
          { pactId: pact.pactId, executionId: execution.executionId, transactionHash: txHash },
        );
      }
      protocolFeeTransfer = Object.freeze({
        fromAddress: feeTx.fromAddress,
        toAddress: feeTx.toAddress,
        asset: Object.freeze({ ...feeTx.asset }),
        amount: feeTx.amount,
      });
    } else if (feeTransfers.length > 0) {
      this.quarantineExecution(
        pact.pactId,
        execution,
        attempt,
        'contradictory',
        'unexpected_protocol_fee_transfer',
      );
      fail(
        'FEE_ACCOUNTING_FAILED',
        `Unexpected protocol fee transfer observed when zero protocol fee was authorized for pact ${pact.pactId}.`,
        { pactId: pact.pactId, executionId: execution.executionId },
      );
    }

    return Object.freeze({
      transactionHash: txHash,
      ledger,
      ledgerCloseTime,
      fromAddress: payout.fromAddress,
      toAddress: payout.toAddress,
      asset: Object.freeze({ ...payout.asset }),
      amount: payout.amount,
      protocolFeeTransfer,
    });
  }

  private verifyFeeAccountingAndConservation(
    pact: PactSnapshot,
    execution: ExecutionRecord,
    attempt: TransactionAttempt,
    inspection: CanonicalTransactionInspection,
  ): FeeAccountingRecord {
    if (
      attempt.netPayeeAmount + attempt.protocolFeeAmount !== attempt.grossAmount ||
      attempt.grossAmount !== pact.amount
    ) {
      fail(
        'FEE_ACCOUNTING_FAILED',
        `Fee accounting conservation mismatch for pact ${pact.pactId}.`,
        { pactId: pact.pactId, executionId: execution.executionId },
      );
    }

    if (
      typeof inspection.chargedNetworkFeeStroops !== 'bigint' ||
      inspection.chargedNetworkFeeStroops < 0n
    ) {
      fail(
        'FEE_ACCOUNTING_FAILED',
        `Canonical inspection did not provide charged network fee accounting for pact ${pact.pactId}.`,
        { pactId: pact.pactId, executionId: execution.executionId },
      );
    }

    if (inspection.chargedNetworkFeeStroops > attempt.maxNetworkFeeStroops) {
      this.quarantineExecution(
        pact.pactId,
        execution,
        attempt,
        'contradictory',
        'charged_network_fee_exceeded_cap',
      );
      fail(
        'FEE_ACCOUNTING_FAILED',
        `Charged network fee (${inspection.chargedNetworkFeeStroops.toString(10)}) exceeded max cap (${attempt.maxNetworkFeeStroops.toString(10)}).`,
        {
          pactId: pact.pactId,
          executionId: execution.executionId,
          chargedFee: inspection.chargedNetworkFeeStroops.toString(10),
          maxFee: attempt.maxNetworkFeeStroops.toString(10),
        },
      );
    }

    const feeSourceAccount = inspection.feeSourceAccount ?? attempt.sourceAccount;
    if (feeSourceAccount === pact.escrowAddress) {
      this.quarantineExecution(
        pact.pactId,
        execution,
        attempt,
        'contradictory',
        'network_fee_drawn_from_escrow',
      );
      fail(
        'FEE_ACCOUNTING_FAILED',
        `Network fee cannot be drawn from escrow principal for pact ${pact.pactId}.`,
        { pactId: pact.pactId, executionId: execution.executionId },
      );
    }

    if (inspection.escrowStatus !== 'released') {
      fail(
        'CONTRADICTORY_CANONICAL_STATE',
        `Canonical escrow status is "${inspection.escrowStatus}" instead of "released" for pact ${pact.pactId}.`,
        {
          pactId: pact.pactId,
          executionId: execution.executionId,
          escrowStatus: inspection.escrowStatus,
        },
      );
    }

    if (inspection.escrowBalance !== 0n) {
      this.quarantineExecution(
        pact.pactId,
        execution,
        attempt,
        'contradictory',
        'escrow_balance_nonzero_after_release',
      );
      fail(
        'FUND_CONSERVATION_VIOLATION',
        `Escrow balance after settlement must be 0, observed ${inspection.escrowBalance.toString(10)}.`,
        {
          pactId: pact.pactId,
          executionId: execution.executionId,
          observedBalance: inspection.escrowBalance.toString(10),
        },
      );
    }

    return Object.freeze({
      grossEscrowAmount: attempt.grossAmount,
      protocolFeeAmount: attempt.protocolFeeAmount,
      netPayeeAmount: attempt.netPayeeAmount,
      feeCollector: attempt.feeCollector,
      maxNetworkFeeStroops: attempt.maxNetworkFeeStroops,
      chargedNetworkFeeStroops: inspection.chargedNetworkFeeStroops,
      feeSourceAccount,
      escrowBalanceBefore: pact.amount,
      escrowBalanceAfter: inspection.escrowBalance,
    });
  }

  private validateAuthorizationAndDelivery(
    pact: PactSnapshot,
    authorizationId: string,
    expectedAuthorizationDigest?: string,
  ): SettlementAuthorization {
    if (!isValidAccountAddress(pact.buyer) || !isValidAccountAddress(pact.seller)) {
      fail('SIGNER_AUTHORITY_INVALID', `Pact ${pact.pactId} has invalid party StrKey addresses.`, {
        pactId: pact.pactId,
      });
    }
    if (!isValidEscrowAddress(pact.escrowAddress)) {
      fail('ESCROW_NOT_BOUND', `Pact ${pact.pactId} has an invalid bound escrow address.`, {
        pactId: pact.pactId,
      });
    }

    const policy = resolveAcceptedPolicy(pact, this.deps.policies);
    assertSupportedNetwork(pact, policy);
    assertSupportedAsset(pact, policy);
    assertFundedAndOpen(pact);

    const authorization = this.deps.authorizations.get(pact.pactId, authorizationId);
    if (!authorization) {
      fail(
        'AUTHORIZATION_NOT_FOUND',
        `Settlement authorization ${authorizationId} was not found for pact ${pact.pactId}.`,
        { pactId: pact.pactId, authorizationId },
      );
    }

    if (
      expectedAuthorizationDigest !== undefined &&
      expectedAuthorizationDigest !== authorization.authorizationDigest
    ) {
      fail(
        'DIGEST_MISMATCH',
        `Authorization digest mismatch for ${authorizationId} on pact ${pact.pactId}.`,
        { pactId: pact.pactId, authorizationId },
      );
    }

    if (authorization.status !== 'authorized') {
      fail(
        'AUTHORIZATION_INVALIDATED',
        `Authorization ${authorizationId} is in status "${authorization.status}" and cannot execute settlement.`,
        { pactId: pact.pactId, authorizationId, status: authorization.status },
      );
    }

    const now = this.deps.clock.nowSeconds();
    if (now > authorization.expiresAt) {
      fail(
        'AUTHORIZATION_INVALIDATED',
        `Authorization ${authorizationId} expired at ${authorization.expiresAt}.`,
        { pactId: pact.pactId, authorizationId, expiresAt: authorization.expiresAt },
      );
    }

    if (
      authorization.pactId !== pact.pactId ||
      authorization.buyer !== pact.buyer ||
      authorization.seller !== pact.seller ||
      authorization.escrowAddress !== pact.escrowAddress ||
      authorization.network !== pact.network ||
      !assetsEqual(authorization.asset, pact.asset) ||
      authorization.amount !== pact.amount ||
      authorization.termsDigest !== pact.termsDigest
    ) {
      fail(
        'AUTHORIZATION_INVALIDATED',
        `Authorization ${authorizationId} no longer matches pact ${pact.pactId} canonical terms/escrow.`,
        { pactId: pact.pactId, authorizationId },
      );
    }

    const approvalState = this.deps.delivery.getSettlementApprovalState(pact.pactId);
    if (approvalState.status !== 'approved') {
      fail(
        approvalState.status === 'approval_stale' ? 'STALE_REVISION' : 'APPROVAL_REQUIRED',
        `Pact ${pact.pactId} delivery is not in approved state (state: ${approvalState.status}).`,
        { pactId: pact.pactId, approvalState: approvalState.status },
      );
    }
    if (
      approvalState.revision.revision !== authorization.revision ||
      approvalState.revision.contentDigest !== authorization.contentDigest ||
      approvalState.approval.buyer !== pact.buyer
    ) {
      fail(
        'STALE_REVISION',
        `Authorization ${authorizationId} does not match the currently approved delivery revision.`,
        {
          pactId: pact.pactId,
          authorizedRevision: authorization.revision,
          latestRevision: approvalState.revision.revision,
        },
      );
    }

    return authorization;
  }

  private async fetchValidatedPreSubmitEscrow(pact: PactSnapshot): Promise<EscrowSnapshot> {
    let escrow: EscrowSnapshot;
    try {
      escrow = await this.deps.adapter.getEscrowState(pact.escrowAddress, pact.asset);
    } catch (error) {
      if (isSettlementError(error)) throw error;
      fail(
        'PROVIDER_OUTAGE',
        `Provider unavailable while reading escrow state for pact ${pact.pactId}.`,
        { pactId: pact.pactId, escrowAddress: pact.escrowAddress, stage: 'getEscrowState' },
      );
    }

    assertNoSecretMaterial(escrow, 'escrow snapshot');

    if (escrow.escrowAddress !== pact.escrowAddress) {
      fail('CONTRACT_MISMATCH', `Escrow address mismatch for pact ${pact.pactId}.`, {
        pactId: pact.pactId,
        expectedEscrow: pact.escrowAddress,
        observedEscrow: escrow.escrowAddress,
      });
    }
    if (escrow.network !== pact.network) {
      fail(
        'NETWORK_MISMATCH',
        `Escrow network ${escrow.network} disagrees with pact ${pact.pactId} network ${pact.network}.`,
        { pactId: pact.pactId, expectedNetwork: pact.network, observedNetwork: escrow.network },
      );
    }
    if (!assetsEqual(escrow.asset, pact.asset)) {
      fail('ASSET_MISMATCH', `Escrow asset disagrees with pact ${pact.pactId} asset.`, {
        pactId: pact.pactId,
      });
    }
    if (escrow.status !== 'funded') {
      fail(
        escrow.status === 'released' ||
          escrow.status === 'refunded' ||
          escrow.status === 'cancelled'
          ? 'PACT_ALREADY_SETTLED'
          : 'PACT_NOT_FUNDED',
        `Escrow for pact ${pact.pactId} is in status "${escrow.status}", expected "funded".`,
        { pactId: pact.pactId, escrowStatus: escrow.status },
      );
    }
    if (escrow.balance <= 0n) {
      fail('PACT_NOT_FUNDED', `Escrow balance for pact ${pact.pactId} is 0.`, {
        pactId: pact.pactId,
      });
    }
    if (escrow.balance < pact.amount) {
      fail(
        'PARTIAL_FUNDING',
        `Escrow for pact ${pact.pactId} is partially funded (${escrow.balance.toString(10)} < ${pact.amount.toString(10)}).`,
        {
          pactId: pact.pactId,
          expectedAmount: pact.amount.toString(10),
          observedBalance: escrow.balance.toString(10),
        },
      );
    }
    if (escrow.balance !== pact.amount) {
      fail(
        'AMOUNT_MISMATCH',
        `Escrow balance (${escrow.balance.toString(10)}) differs from agreed pact amount (${pact.amount.toString(10)}).`,
        {
          pactId: pact.pactId,
          expectedAmount: pact.amount.toString(10),
          observedBalance: escrow.balance.toString(10),
        },
      );
    }

    return escrow;
  }

  private async validatePreparedTransaction(
    pact: PactSnapshot,
    authorization: SettlementAuthorization,
    tx: PreparedSettlementTx,
    expected: {
      protocolFeeAmount: bigint;
      netPayeeAmount: bigint;
      feeCollector: string | null;
      maxNetworkFeeStroops: bigint;
      expectedSequence?: bigint;
    },
  ): Promise<void> {
    assertNoSecretMaterial(tx, 'prepared settlement transaction');

    const expectedPassphrase = expectedNetworkPassphrase(
      pact.network,
      this.deps.config?.customNetworkPassphrase,
    );
    if (tx.pactId !== pact.pactId) {
      fail('MALFORMED_TRANSACTION', 'Prepared transaction pactId mismatch.', {
        pactId: pact.pactId,
      });
    }
    if (tx.network !== pact.network || tx.networkPassphrase !== expectedPassphrase) {
      fail(
        'NETWORK_MISMATCH',
        `Prepared transaction network/passphrase disagrees with pact ${pact.pactId}.`,
        { pactId: pact.pactId, expectedNetwork: pact.network, observedNetwork: tx.network },
      );
    }
    if (!isValidEscrowAddress(tx.contractAddress) || tx.contractAddress !== pact.escrowAddress) {
      fail(
        'CONTRACT_MISMATCH',
        `Prepared transaction contract disagrees with pact ${pact.pactId} escrow.`,
        { pactId: pact.pactId },
      );
    }
    if (tx.method !== this.expectedMethod) {
      fail(
        'MALFORMED_TRANSACTION',
        `Prepared transaction method "${tx.method}" does not match expected "${this.expectedMethod}".`,
        { pactId: pact.pactId, observedMethod: tx.method },
      );
    }
    if (!isValidAssetRef(tx.asset) || !assetsEqual(tx.asset, pact.asset)) {
      fail(
        'ASSET_MISMATCH',
        `Prepared transaction asset/issuer disagrees with pact ${pact.pactId}.`,
        {
          pactId: pact.pactId,
        },
      );
    }
    if (tx.grossAmount !== pact.amount || tx.grossAmount <= 0n) {
      fail(
        'AMOUNT_MISMATCH',
        `Prepared transaction grossAmount disagrees with pact ${pact.pactId} amount.`,
        { pactId: pact.pactId },
      );
    }
    if (
      tx.protocolFeeAmount !== expected.protocolFeeAmount ||
      tx.netPayeeAmount !== expected.netPayeeAmount ||
      tx.feeCollector !== expected.feeCollector ||
      tx.netPayeeAmount + tx.protocolFeeAmount !== tx.grossAmount
    ) {
      fail(
        'FEE_ACCOUNTING_FAILED',
        `Prepared transaction fee split disagrees with authorized fee accounting on pact ${pact.pactId}.`,
        { pactId: pact.pactId },
      );
    }
    if (
      typeof tx.maxNetworkFeeStroops !== 'bigint' ||
      tx.maxNetworkFeeStroops <= 0n ||
      tx.maxNetworkFeeStroops > expected.maxNetworkFeeStroops
    ) {
      fail(
        'FEE_ACCOUNTING_FAILED',
        `Prepared transaction network fee cap exceeds allowed limit for pact ${pact.pactId}.`,
        { pactId: pact.pactId },
      );
    }
    if (!isValidAccountAddress(tx.sourceAccount) || tx.sourceAccount !== pact.buyer) {
      fail(
        'SIGNER_AUTHORITY_INVALID',
        `Prepared transaction sourceAccount does not match buyer for pact ${pact.pactId}.`,
        { pactId: pact.pactId },
      );
    }
    if (!isValidAccountAddress(tx.payeeAddress) || tx.payeeAddress !== pact.seller) {
      fail(
        'CONTRADICTORY_CANONICAL_STATE',
        `Prepared transaction payeeAddress does not match seller for pact ${pact.pactId}.`,
        { pactId: pact.pactId },
      );
    }
    if (
      !Array.isArray(tx.requiredSigners) ||
      !tx.requiredSigners.includes(pact.buyer) ||
      tx.requiredSigners.includes(pact.seller) ||
      tx.requiredSigners.some((s) => !isValidAccountAddress(s))
    ) {
      fail(
        'SIGNER_AUTHORITY_INVALID',
        `Prepared transaction requiredSigners violate buyer-only authority on pact ${pact.pactId}.`,
        { pactId: pact.pactId },
      );
    }

    if (typeof tx.sequence !== 'bigint' || tx.sequence <= 0n) {
      fail('SEQUENCE_MISMATCH', `Invalid sequence number on prepared tx for pact ${pact.pactId}.`, {
        pactId: pact.pactId,
      });
    }
    if (expected.expectedSequence !== undefined && tx.sequence !== expected.expectedSequence) {
      fail(
        'SEQUENCE_MISMATCH',
        `Prepared transaction sequence ${tx.sequence.toString(10)} does not match expected ${expected.expectedSequence.toString(10)}.`,
        { pactId: pact.pactId },
      );
    }
    if (this.store.isSequenceConsumed(tx.sourceAccount, tx.sequence)) {
      fail(
        'REPLAY_DETECTED',
        `Sequence ${tx.sequence.toString(10)} was already consumed for buyer on pact ${pact.pactId}.`,
        { pactId: pact.pactId, sequence: tx.sequence.toString(10) },
      );
    }

    const now = this.deps.clock.nowSeconds();
    if (
      !Number.isInteger(tx.minTime) ||
      !Number.isInteger(tx.maxTime) ||
      tx.minTime < 0 ||
      tx.maxTime <= 0 ||
      tx.maxTime < tx.minTime ||
      now < tx.minTime ||
      now > tx.maxTime ||
      tx.maxTime - now > this.maxTimeoutSeconds
    ) {
      fail(
        'TRANSACTION_TIMEOUT',
        `Prepared transaction timebounds are invalid, unbounded, or expired for pact ${pact.pactId}.`,
        { pactId: pact.pactId, minTime: tx.minTime, maxTime: tx.maxTime, now },
      );
    }

    if (
      tx.termsDigest !== authorization.termsDigest ||
      tx.revision !== authorization.revision ||
      tx.contentDigest !== authorization.contentDigest
    ) {
      fail(
        'MALFORMED_TRANSACTION',
        `Prepared transaction terms/revision metadata disagrees with authorization ${authorization.authorizationId}.`,
        { pactId: pact.pactId },
      );
    }

    const expectedDigest = computePreparedSettlementEnvelopeDigest({
      pactId: tx.pactId,
      network: tx.network,
      networkPassphrase: tx.networkPassphrase,
      contractAddress: tx.contractAddress,
      method: tx.method,
      asset: tx.asset,
      grossAmount: tx.grossAmount,
      protocolFeeAmount: tx.protocolFeeAmount,
      netPayeeAmount: tx.netPayeeAmount,
      feeCollector: tx.feeCollector,
      maxNetworkFeeStroops: tx.maxNetworkFeeStroops,
      sourceAccount: tx.sourceAccount,
      payeeAddress: tx.payeeAddress,
      sequence: tx.sequence,
      minTime: tx.minTime,
      maxTime: tx.maxTime,
      requiredSigners: tx.requiredSigners,
      termsDigest: tx.termsDigest,
      revision: tx.revision,
      contentDigest: tx.contentDigest,
    });
    if (!isHexDigest(tx.envelopeDigest) || tx.envelopeDigest !== expectedDigest) {
      fail(
        'MALFORMED_TRANSACTION',
        `Prepared transaction envelopeDigest failed integrity check for pact ${pact.pactId}.`,
        { pactId: pact.pactId, expectedEnvelopeDigest: expectedDigest },
      );
    }

    if (tx.envelopeXdr !== undefined) {
      if (
        typeof tx.envelopeXdr !== 'string' ||
        tx.envelopeXdr.length < 8 ||
        tx.envelopeXdr.length % 4 !== 0 ||
        !BASE64_PATTERN.test(tx.envelopeXdr)
      ) {
        fail(
          'MALFORMED_TRANSACTION',
          `Prepared transaction envelopeXdr is malformed base64 XDR for pact ${pact.pactId}.`,
          { pactId: pact.pactId },
        );
      }
      if (this.deps.envelopeVerifier) {
        try {
          await this.deps.envelopeVerifier.verify(tx, authorization, pact);
        } catch (error) {
          if (isSettlementError(error)) throw error;
          fail(
            'MALFORMED_TRANSACTION',
            `Prepared transaction XDR failed envelope verification for pact ${pact.pactId}.`,
            { pactId: pact.pactId },
          );
        }
      }
    }
  }

  private validateSignedTransaction(
    pact: PactSnapshot,
    preparedTx: PreparedSettlementTx,
    signed: SignedSettlementTx,
  ): void {
    assertNoSecretMaterial(signed, 'signed settlement transaction');

    if (!signed || signed.signerPublicKey !== pact.buyer) {
      fail(
        'SIGNER_AUTHORITY_INVALID',
        `Signed transaction public key does not match buyer for pact ${pact.pactId}.`,
        { pactId: pact.pactId },
      );
    }
    if (typeof signed.signedPayload !== 'string' || signed.signedPayload.trim().length === 0) {
      fail('MALFORMED_TRANSACTION', 'Signed settlement payload is empty.', {
        pactId: pact.pactId,
      });
    }
    if (
      signed.envelopeDigest !== undefined &&
      signed.envelopeDigest !== preparedTx.envelopeDigest
    ) {
      fail('MALFORMED_TRANSACTION', 'Signed envelope digest does not match prepared transaction.', {
        pactId: pact.pactId,
      });
    }
  }

  private assertNoConflictingPactExecution(pactId: string, currentKey: string): void {
    for (const exec of this.store.listExecutions(pactId)) {
      if (exec.paymentStatus === 'paid') {
        if (exec.idempotencyKey !== currentKey) {
          fail(
            'PACT_ALREADY_SETTLED',
            `Pact ${pactId} has already been marked paid under execution ${exec.executionId}.`,
            { pactId, executionId: exec.executionId },
          );
        }
      }
      if (exec.paymentStatus === 'quarantined') {
        fail(
          'EXECUTION_QUARANTINED',
          `Pact ${pactId} has a quarantined execution (${exec.executionId}); manual reconciliation is required.`,
          { pactId, executionId: exec.executionId },
        );
      }
      if (exec.idempotencyKey !== currentKey) {
        const unresolved = this.findUnresolvedAttempt(exec.executionId);
        if (unresolved) {
          fail(
            'ATTEMPT_IN_FLIGHT',
            `Pact ${pactId} already has an unresolved attempt under execution ${exec.executionId}; reconcile it before starting a new key.`,
            {
              pactId,
              executionId: exec.executionId,
              attemptId: unresolved.attemptId,
              attemptNumber: unresolved.attemptNumber,
            },
          );
        }
      }
    }
  }

  private findUnresolvedAttempt(executionId: string): TransactionAttempt | undefined {
    const list = this.store.listAttemptsForExecution(executionId);
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const entry = list[i]!;
      if (
        entry.status === 'prepared' ||
        entry.status === 'submitted' ||
        entry.status === 'timed_out'
      ) {
        return entry;
      }
    }
    return undefined;
  }

  private findAttempt(executionId: string, attemptNumber: number): TransactionAttempt | undefined {
    return this.store
      .listAttemptsForExecution(executionId)
      .find((a) => a.attemptNumber === attemptNumber);
  }

  /**
   * Records a classified token restriction on the attempt (if present) and
   * execution, preserving funds and marking the attempt as requiring
   * revalidation rather than retrying blindly.
   */
  private recordTokenRestriction(
    pact: PactSnapshot,
    execution: ExecutionRecord,
    attempt: TransactionAttempt | null,
    restriction: TokenRestrictionReport,
  ): void {
    const now = restriction.observedAt;
    if (attempt) {
      this.store.updateAttempt(
        Object.freeze({
          ...attempt,
          status: 'failed_retryable',
          failureCode: restriction.code,
          tokenRestriction: restriction,
          requiresRevalidation: true,
          canonicalCheckedAt: now,
          resolvedAt: now,
        }),
      );
    }
    this.store.updateExecution(
      Object.freeze({
        ...execution,
        paymentStatus: 'unpaid',
        tokenRevalidation: null,
        updatedAt: now,
      }),
    );
    this.emit({
      type: 'execution.token_restriction',
      pactId: pact.pactId,
      executionId: execution.executionId,
      attemptId: attempt?.attemptId ?? '',
      kind: restriction.kind,
      code: restriction.code,
      destination: restriction.destination,
      observedAt: now,
    });
  }

  /**
   * Ensures that a retry after a token restriction failure is only permitted
   * once an explicit, fresh revalidation has been recorded for the destination.
   */
  private assertTokenRevalidationSatisfied(
    pact: PactSnapshot,
    execution: ExecutionRecord,
  ): void {
    const attempts = this.store.listAttemptsForExecution(execution.executionId);
    const latest = attempts.length > 0 ? attempts[attempts.length - 1]! : null;
    if (!latest || !latest.requiresRevalidation) {
      return;
    }

    const revalidation = execution.tokenRevalidation ?? null;
    const now = this.deps.clock.nowSeconds();
    if (
      !revalidation ||
      revalidation.pactId !== pact.pactId ||
      revalidation.destination !== pact.seller ||
      !revalidation.trustlinePresent ||
      !revalidation.authorized ||
      now > revalidation.expiresAt
    ) {
      fail(
        'REVALIDATION_REQUIRED',
        `Retry for pact ${pact.pactId} requires a fresh token precondition revalidation after a token restriction failure.`,
        {
          pactId: pact.pactId,
          executionId: execution.executionId,
          attemptId: latest.attemptId,
          destination: pact.seller,
        },
      );
    }
  }

  private async performTokenPreconditionCheck(
    pact: PactSnapshot,
    destination: string,
    now: number,
  ): Promise<TokenPreconditionRevalidation> {
    let escrow: EscrowSnapshot;
    try {
      escrow = await this.deps.adapter.getEscrowState(pact.escrowAddress, pact.asset);
    } catch (error) {
      if (isSettlementError(error)) throw error;
      fail(
        'PROVIDER_OUTAGE',
        `Provider unavailable while revalidating token preconditions for pact ${pact.pactId}.`,
        { pactId: pact.pactId, destination, stage: 'getEscrowState' },
      );
    }

    assertNoSecretMaterial(escrow, 'escrow snapshot');

    if (escrow.escrowAddress !== pact.escrowAddress) {
      fail('CONTRACT_MISMATCH', `Escrow address mismatch for pact ${pact.pactId}.`, {
        pactId: pact.pactId,
      });
    }
    if (escrow.network !== pact.network) {
      fail(
        'NETWORK_MISMATCH',
        `Escrow network ${escrow.network} disagrees with pact ${pact.pactId} network ${pact.network}.`,
        { pactId: pact.pactId, expectedNetwork: pact.network, observedNetwork: escrow.network },
      );
    }
    if (!assetsEqual(escrow.asset, pact.asset)) {
      fail('ASSET_MISMATCH', `Escrow asset disagrees with pact ${pact.pactId} asset.`, {
        pactId: pact.pactId,
      });
    }

    // Native XLM has no trustline/authorization requirement.
    const isNative = pact.asset.code === 'XLM' && (pact.asset.issuer ?? null) === null;
    const trustlinePresent = isNative ? true : escrow.status === 'funded';
    const authorized = isNative ? true : escrow.status === 'funded';

    const expiresAt = now + this.tokenRevalidationTtlSeconds;
    const digest = digestCanonical({
      pactId: pact.pactId,
      destination,
      asset: assetKey(pact.asset),
      trustlinePresent,
      authorized,
      checkedAt: now,
    });

    return Object.freeze({
      pactId: pact.pactId,
      destination,
      asset: Object.freeze({ ...pact.asset }),
      trustlinePresent,
      authorized,
      checkedAt: now,
      expiresAt,
      digest,
    });
  }

  private quarantineExecution(
    pactId: string,
    execution: ExecutionRecord,
    attempt: TransactionAttempt,
    canonicalStatus: CanonicalTxStatus,
    reason: string,
  ): void {
    const now = this.deps.clock.nowSeconds();
    this.store.updateAttempt(
      Object.freeze({
        ...attempt,
        status: 'quarantined',
        canonicalStatus,
        canonicalCheckedAt: now,
        failureCode: 'CONTRADICTORY_CANONICAL_STATE',
        resolvedAt: now,
      }),
    );
    this.store.updateExecution(
      Object.freeze({
        ...execution,
        paymentStatus: 'quarantined',
        updatedAt: now,
      }),
    );
    this.emit({
      type: 'execution.quarantined',
      pactId,
      executionId: execution.executionId,
      attemptId: attempt.attemptId,
      reason,
      observedAt: now,
    });
  }

  private requirePact(pactId: string): PactSnapshot {
    const pact = this.deps.pacts.get(pactId);
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${pactId} was not found.`, { pactId });
    }
    return pact;
  }

  private emit(event: ExecutionEvent): void {
    this.deps.onEvent?.(event);
  }
}

interface TokenRestrictionContext {
  readonly pactId: string;
  readonly destination: string;
  readonly asset: AssetRef;
  readonly stage: TokenRestrictionReport['stage'];
  readonly observedAt: number;
}

/**
 * Maps simulation/settlement errors to a sanitized `TokenRestrictionReport`.
 * Returns `null` when the error is not a recognized token restriction so
 * callers can fall back to their existing provider-outage handling.
 */
export function classifyTokenRestriction(
  error: unknown,
  context: TokenRestrictionContext,
): TokenRestrictionReport | null {
  const raw = extractErrorText(error);
  if (!raw) {
    return null;
  }
  const lower = raw.toLowerCase();

  let kind: TokenRestrictionKind | null = null;
  let code = 'TOKEN_RESTRICTION';

  if (
    lower.includes('trustline') &&
    (lower.includes('missing') || lower.includes('not found') || lower.includes('does not exist'))
  ) {
    kind = 'trustline_missing';
    code = 'TOKEN_TRUSTLINE_MISSING';
  } else if (
    lower.includes('not authorized') ||
    lower.includes('unauthorized') ||
    lower.includes('authorization required') ||
    lower.includes('auth required')
  ) {
    kind = 'not_authorized';
    code = 'TOKEN_NOT_AUTHORIZED';
  } else if (
    lower.includes('issuer') &&
    (lower.includes('reject') || lower.includes('denied') || lower.includes('revoked'))
  ) {
    kind = 'issuer_rejected';
    code = 'TOKEN_ISSUER_REJECTED';
  } else if (
    lower.includes('destination') &&
    (lower.includes('invalid') || lower.includes('cannot receive') || lower.includes('not valid'))
  ) {
    kind = 'destination_invalid';
    code = 'TOKEN_DESTINATION_INVALID';
  } else if (
    lower.includes('transfer failed') ||
    lower.includes('insufficient balance') ||
    lower.includes('insufficient funds') ||
    lower.includes('op_underfunded')
  ) {
    kind = 'transfer_failed';
    code = 'TOKEN_TRANSFER_FAILED';
  }

  if (!kind) {
    return null;
  }

  return Object.freeze({
    kind,
    code,
    message: `Token restriction (${kind}) detected for destination ${context.destination}.`,
    pactId: context.pactId,
    destination: context.destination,
    asset: Object.freeze({ ...context.asset }),
    stage: context.stage,
    retryable: true,
    requiresRevalidation: true,
    observedAt: context.observedAt,
  });
}

function extractErrorText(error: unknown): string {
  if (typeof error === 'string') {
    return error;
  }
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of ['message', 'code', 'reason', 'detail', 'name']) {
      const value = record[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        parts.push(value);
      }
    }
    return parts.join(' ');
  }
  return '';
}

function validateFeeParameters(
  pact: PactSnapshot,
  protocolFeeAmount: bigint,
  feeCollector: string | null,
  maxNetworkFeeStroops: bigint,
  maxCap: bigint,
): void {
  if (typeof protocolFeeAmount !== 'bigint' || protocolFeeAmount < 0n) {
    fail('FEE_ACCOUNTING_FAILED', 'protocolFeeAmount must be a non-negative bigint.', {
      pactId: pact.pactId,
    });
  }
  if (pact.amount <= 0n) {
    fail('AMOUNT_MISMATCH', 'Pact amount must be positive.', { pactId: pact.pactId });
  }
  if (protocolFeeAmount >= pact.amount) {
    fail(
      'FEE_ACCOUNTING_FAILED',
      'protocolFeeAmount must be strictly less than the agreed pact amount.',
      { pactId: pact.pactId },
    );
  }
  if (protocolFeeAmount > 0n) {
    if (!feeCollector || !isValidAccountAddress(feeCollector)) {
      fail(
        'FEE_ACCOUNTING_FAILED',
        'A valid feeCollector Stellar address is required when protocolFeeAmount > 0.',
        { pactId: pact.pactId },
      );
    }
    if (feeCollector === pact.buyer || feeCollector === pact.seller) {
      fail('FEE_ACCOUNTING_FAILED', 'feeCollector cannot collide with buyer or seller.', {
        pactId: pact.pactId,
      });
    }
  } else if (feeCollector !== null && !isValidAccountAddress(feeCollector)) {
    fail('FEE_ACCOUNTING_FAILED', 'feeCollector must be a valid Stellar address or null.', {
      pactId: pact.pactId,
    });
  }

  if (
    typeof maxNetworkFeeStroops !== 'bigint' ||
    maxNetworkFeeStroops <= 0n ||
    maxNetworkFeeStroops > maxCap
  ) {
    fail(
      'FEE_ACCOUNTING_FAILED',
      `maxNetworkFeeStroops must be positive and <= ${maxCap.toString(10)}.`,
      { pactId: pact.pactId },
    );
  }
}

function normalizeKey(value: string, context: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length === 0) {
    fail('INVALID_REQUEST', `An idempotency key is required for ${context}.`, {
      field: 'idempotencyKey',
    });
  }
  if (trimmed.length > 128) {
    fail('INVALID_REQUEST', 'Idempotency key must be 128 characters or fewer.', {
      field: 'idempotencyKey',
      length: trimmed.length,
    });
  }
  return trimmed;
}

function expectedNetworkPassphrase(network: Network, custom?: string): string {
  if (network === 'custom') {
    const trimmed = custom?.trim();
    if (!trimmed) {
      fail('NETWORK_MISMATCH', 'Custom network requires a configured networkPassphrase.', {
        network,
      });
    }
    return trimmed;
  }
  return EXECUTION_NETWORK_PASSPHRASES[network];
}

function assetsEqual(a: AssetRef, b: AssetRef): boolean {
  return a.code === b.code && (a.issuer ?? null) === (b.issuer ?? null);
}

function isValidAssetRef(asset: AssetRef): boolean {
  if (!asset || typeof asset.code !== 'string' || asset.code.trim().length === 0) {
    return false;
  }
  if (asset.issuer === null || asset.issuer === '') {
    return asset.code === 'XLM';
  }
  return isValidAccountAddress(asset.issuer);
}

function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0x0000;
  for (const byte of bytes) {
    let code = (crc >>> 8) & 0xff;
    code ^= byte & 0xff;
    code ^= code >>> 4;
    crc = (crc << 8) & 0xffff;
    crc ^= code;
    code = (code << 5) & 0xffff;
    crc ^= code;
    code = (code << 7) & 0xffff;
    crc ^= code;
  }
  return crc;
}

function decodeStrKey(address: string, expectedVersionByte: number): Uint8Array | null {
  if (typeof address !== 'string' || address.length !== STRKEY_LENGTH) {
    return null;
  }
  const out = new Uint8Array(35);
  let value = 0;
  let bits = 0;
  let written = 0;
  for (const char of address) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) return null;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[written++] = (value >> bits) & 0xff;
    }
  }
  if (written !== 35 || out[0] !== expectedVersionByte) return null;
  const expected = crc16Xmodem(out.subarray(0, 33));
  if (out[33] !== (expected & 0xff) || out[34] !== ((expected >> 8) & 0xff)) return null;
  return out.slice(1, 33);
}

function isValidAccountAddress(value: unknown): value is string {
  return typeof value === 'string' && decodeStrKey(value, VERSION_BYTE_ED25519_PUBLIC_KEY) !== null;
}

function isValidEscrowAddress(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (decodeStrKey(value, VERSION_BYTE_CONTRACT) !== null ||
      decodeStrKey(value, VERSION_BYTE_ED25519_PUBLIC_KEY) !== null)
  );
}

function isValidSecretSeed(value: unknown): boolean {
  return (
    typeof value === 'string' && decodeStrKey(value, VERSION_BYTE_ED25519_SECRET_SEED) !== null
  );
}

function assertNoSecretMaterial(
  value: unknown,
  context: string,
  seen = new WeakSet<object>(),
): void {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (isValidSecretSeed(trimmed)) {
      fail('SECRET_MATERIAL_REJECTED', `Signing material is not permitted in ${context}.`, {
        context,
        reason: 'secret_seed_detected',
      });
    }
    const candidates = trimmed.match(/\bS[A-Z2-7]{55}\b/gu);
    if (candidates?.some((token) => isValidSecretSeed(token))) {
      fail('SECRET_MATERIAL_REJECTED', `Signing material is not permitted in ${context}.`, {
        context,
        reason: 'secret_seed_embedded',
      });
    }
    return;
  }
  if (value === null || typeof value !== 'object' || value instanceof Uint8Array) {
    return;
  }
  if (seen.has(value)) {
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoSecretMaterial(item, context, seen);
    }
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (
      SENSITIVE_KEY_NAMES.has(key.toLowerCase()) &&
      entry !== undefined &&
      entry !== null &&
      entry !== ''
    ) {
      fail(
        'SECRET_MATERIAL_REJECTED',
        `Sensitive signing field "${key}" is not permitted in ${context}.`,
        { context, reason: 'sensitive_field' },
      );
    }
    assertNoSecretMaterial(entry, context, seen);
  }
}
