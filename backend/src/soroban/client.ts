import {
  Account,
  Address,
  Contract,
  FeeBumpTransaction,
  Transaction,
  TransactionBuilder,
  BASE_FEE,
  Keypair,
  Operation,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { randomUUID } from 'node:crypto';
import { getCorrelationId, withCorrelationContext } from '../logger/correlation';
import { logger } from '../logger/logger';
import { SponsorshipBudget } from '../sponsorship/sponsorshipBudget';

export enum CommitmentStatus {
  Pending = 0,
  Fulfilled = 1,
  Late = 2,
  Breached = 3,
  Disputed = 4,
}

export interface SorobanClientConfig {
  rpcUrl: string;
  contractId: string;
  networkPassphrase: string;
  privateKey: string;
  /** Optional pilot sponsorship budget guard (PACT-386). */
  sponsorshipBudget?: SponsorshipBudget;
  /** Estimated stroops reserved per sponsored tx for cap checks (default 250000). */
  estimatedFeeStroopsPerTx?: number;
  /** Maximum fee (stroops) permitted on any assembled unsigned tx before signing (default 10_000_000). */
  maxFeeStroops?: bigint;
  /** Maximum timeout window (seconds) permitted on assembled unsigned tx before signing (default 300). */
  maxTimeoutSeconds?: number;
}

export interface AssembledTxExpectation {
  expectedNetworkPassphrase: string;
  expectedSourceAccount: string;
  expectedSequence: string;
  maxFeeStroops: bigint;
  maxTimeoutSeconds?: number;
  nowSeconds?: number;
  operation:
    | {
        kind: 'invoke_contract';
        contractId: string;
        method: string;
        args: readonly xdr.ScVal[];
        allowedAuthTargets?: readonly { contractId: string; functionName: string }[];
      }
    | {
        kind: 'restore_footprint';
      };
}

const DEFAULT_MAX_FEE_STROOPS = 10_000_000n;
const DEFAULT_MAX_TIMEOUT_SECONDS = 300;

function scAddrToString(scAddress: xdr.ScAddress): string | null {
  try {
    return Address.fromScAddress(scAddress).toString();
  } catch {
    return null;
  }
}

function assertAuthInvocationAllowed(
  invocation: xdr.SorobanAuthorizedInvocation,
  allowedTargets: Set<string>,
): void {
  const fn = invocation.function();
  if (fn.switch().name !== 'sorobanAuthorizedFunctionTypeContractFn') {
    throw new Error('Unexpected contract-creation authorization context in provider transaction.');
  }
  const contractFn = fn.contractFn();
  const targetContract = scAddrToString(contractFn.contractAddress());
  const targetMethod = contractFn.functionName().toString();
  if (!targetContract || !allowedTargets.has(`${targetContract}:${targetMethod}`)) {
    throw new Error(
      `Unexpected Soroban authorization context (${targetContract ?? 'unknown'}:${targetMethod}).`,
    );
  }
  for (const sub of invocation.subInvocations()) {
    assertAuthInvocationAllowed(sub, allowedTargets);
  }
}

/**
 * Validates an assembled unsigned Soroban transaction returned by an RPC
 * provider before signing with the server keypair (PACT-030).
 * Rejects tampered network, source, sequence, fee, timebounds, extra
 * operations, extraSigners, pre-existing signatures, or unexpected auth contexts.
 */
export function validateAssembledTransaction(
  prepared: Transaction | FeeBumpTransaction,
  expected: AssembledTxExpectation,
): void {
  if (prepared instanceof FeeBumpTransaction) {
    throw new Error('Fee-bump wrapped provider transactions are rejected.');
  }
  if (prepared.networkPassphrase !== expected.expectedNetworkPassphrase) {
    throw new Error('Provider transaction network passphrase mismatch.');
  }
  if (prepared.signatures.length > 0) {
    throw new Error('Provider returned a pre-signed transaction envelope.');
  }
  if (prepared.source !== expected.expectedSourceAccount) {
    throw new Error('Provider transaction source account does not match server signer.');
  }
  if (prepared.sequence !== expected.expectedSequence) {
    throw new Error('Provider transaction sequence does not match expected account sequence.');
  }

  let feeStroops: bigint;
  try {
    feeStroops = BigInt(prepared.fee);
  } catch {
    throw new Error('Provider transaction contains an invalid fee.');
  }
  if (feeStroops <= 0n || feeStroops > expected.maxFeeStroops) {
    throw new Error(
      `Provider transaction fee ${feeStroops.toString()} exceeds cap ${expected.maxFeeStroops.toString()}.`,
    );
  }

  const now = expected.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxTimeout = expected.maxTimeoutSeconds ?? DEFAULT_MAX_TIMEOUT_SECONDS;
  const minTime = prepared.timeBounds ? Number(prepared.timeBounds.minTime) : NaN;
  const maxTime = prepared.timeBounds ? Number(prepared.timeBounds.maxTime) : NaN;
  if (
    !Number.isFinite(minTime) ||
    !Number.isFinite(maxTime) ||
    minTime < 0 ||
    maxTime <= 0 ||
    maxTime < minTime ||
    now < minTime ||
    now > maxTime ||
    maxTime - now > maxTimeout
  ) {
    throw new Error('Provider transaction timebounds are missing, expired, or exceed timeout limit.');
  }

  if (prepared.extraSigners && prepared.extraSigners.length > 0) {
    throw new Error('Provider transaction specifies unexpected extraSigners preconditions.');
  }
  if (prepared.operations.length !== 1) {
    throw new Error(
      `Provider transaction must contain exactly 1 operation; received ${prepared.operations.length}.`,
    );
  }

  const op = prepared.operations[0];
  if (op.source !== undefined && op.source !== expected.expectedSourceAccount) {
    throw new Error('Provider transaction overrides operation source account unexpectedly.');
  }

  if (expected.operation.kind === 'restore_footprint') {
    if (op.type !== 'restoreFootprint') {
      throw new Error(`Expected restoreFootprint operation; received '${op.type}'.`);
    }
    return;
  }

  if (op.type !== 'invokeHostFunction') {
    throw new Error(`Expected invokeHostFunction operation; received '${op.type}'.`);
  }
  const hostFn = op.func;
  if (hostFn.switch().name !== 'hostFunctionTypeInvokeContract') {
    throw new Error(`Unexpected host function '${hostFn.switch().name}'.`);
  }

  const invokeArgs = hostFn.invokeContract();
  const actualContractId = scAddrToString(invokeArgs.contractAddress());
  const actualMethod = invokeArgs.functionName().toString();
  if (actualContractId !== expected.operation.contractId) {
    throw new Error('Provider transaction targets a different contract address.');
  }
  if (actualMethod !== expected.operation.method) {
    throw new Error(`Provider transaction invokes unexpected method '${actualMethod}'.`);
  }

  const actualArgs = invokeArgs.args();
  if (actualArgs.length !== expected.operation.args.length) {
    throw new Error('Provider transaction argument count mismatch.');
  }
  for (let i = 0; i < expected.operation.args.length; i += 1) {
    if (actualArgs[i].toXDR('base64') !== expected.operation.args[i].toXDR('base64')) {
      throw new Error(`Provider transaction argument ${i} does not match expected intent.`);
    }
  }

  const allowedTargets = new Set(
    (
      expected.operation.allowedAuthTargets ?? [
        { contractId: expected.operation.contractId, functionName: expected.operation.method },
      ]
    ).map((t) => `${t.contractId}:${t.functionName}`),
  );

  for (const authEntry of op.auth ?? []) {
    const creds = authEntry.credentials();
    const credType = creds.switch().name;
    if (credType === 'sorobanCredentialsAddress') {
      const addrCreds = creds.address();
      const addr = scAddrToString(addrCreds.address());
      if (addr !== expected.expectedSourceAccount) {
        throw new Error('Provider transaction authorization entry references unexpected signer.');
      }
      if (addrCreds.signature().switch().name !== 'scvVoid') {
        throw new Error('Provider transaction authorization entry already carries a signature.');
      }
    } else if (credType !== 'sorobanCredentialsSourceAccount') {
      throw new Error(`Unsupported authorization credential type '${credType}'.`);
    }
    assertAuthInvocationAllowed(authEntry.rootInvocation(), allowedTargets);
  }
}

/**
 * Non-sensitive diagnostic codes surfaced for token-restriction and
 * failed-recipient conditions.  These are stable identifiers only — never
 * include addresses, amounts, or raw host error payloads.
 */
export type TokenRestrictionCode =
  | 'TRUSTLINE_MISSING'
  | 'UNAUTHORIZED'
  | 'TRANSFER_FAILED'
  | 'ISSUER_REJECTED'
  | 'DESTINATION_INVALID'
  | 'UNKNOWN';

export interface TokenRestrictionReport {
  /** Stable, non-sensitive diagnostic code. */
  code: TokenRestrictionCode;
  /** True when the failure is attributable to a token restriction. */
  restricted: boolean;
  /** True when the failure is attributable to the recipient/destination. */
  recipientFailed: boolean;
  /** True when funds were preserved (no partial settlement occurred). */
  fundsPreserved: boolean;
  /** Retry is blocked until revalidation succeeds. */
  retryBlocked: boolean;
  /** Human-readable, non-sensitive summary. */
  message: string;
}

/**
 * Buyer-silence escalation state derived from the canonical due time plus the
 * accepted policy grace window.  Silence is never treated as proof of
 * successful delivery.
 */
export interface BuyerSilenceReview {
  /** Canonical due time (unix seconds) from the agreement. */
  dueAt: number;
  /** Accepted policy grace window in seconds. */
  graceSeconds: number;
  /** Unix seconds when buyer silence becomes reviewable. */
  reviewExpiresAt: number;
  /** Unix seconds at which the agreed resolution action may be applied. */
  resolutionAt: number;
  /** Agreed resolution action for unresolved silence. */
  resolutionAction: 'escalate' | 'refund' | 'release' | 'none';
  /** True once the review window has expired. */
  expired: boolean;
  /** Silence is never proof of successful delivery. */
  proofOfDelivery: false;
}

export interface BuyerSilencePolicy {
  /** Accepted policy grace window in seconds (must be >= 0). */
  graceSeconds: number;
  /** Agreed resolution action applied when the review window expires. */
  resolutionAction: 'escalate' | 'refund' | 'release' | 'none';
}

const TOKEN_RESTRICTION_PATTERNS: Array<{ code: TokenRestrictionCode; pattern: RegExp }> = [
  { code: 'TRUSTLINE_MISSING', pattern: /trustline|trust_line|no trust/i },
  { code: 'UNAUTHORIZED', pattern: /unauthori[sz]ed|not authorized|auth_required|authorization/i },
  { code: 'ISSUER_REJECTED', pattern: /issuer.*(reject|denied|refus)|asset.*not.*issued/i },
  { code: 'DESTINATION_INVALID', pattern: /destination.*(invalid|missing|not.*exist)|invalid.*destination/i },
  { code: 'TRANSFER_FAILED', pattern: /transfer.*(fail|error)|insufficient.*balance|underfunded/i },
];

/**
 * Classifies a simulation or settlement error into a token-restriction /
 * failed-recipient report.  Only stable diagnostic codes are surfaced; raw
 * error payloads are never echoed to callers.
 */
export function classifyTokenRestrictionError(error: unknown): TokenRestrictionReport {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const matched = TOKEN_RESTRICTION_PATTERNS.find(({ pattern }) => pattern.test(raw));

  if (!matched) {
    return {
      code: 'UNKNOWN',
      restricted: false,
      recipientFailed: false,
      fundsPreserved: true,
      retryBlocked: true,
      message: 'Unclassified settlement failure; retry blocked until revalidation.',
    };
  }

  const recipientFailed =
    matched.code === 'DESTINATION_INVALID' || matched.code === 'TRUSTLINE_MISSING';

  return {
    code: matched.code,
    restricted: true,
    recipientFailed,
    fundsPreserved: true,
    retryBlocked: true,
    message: `Settlement blocked (${matched.code}); funds preserved pending revalidation.`,
  };
}

/**
 * Derives the buyer-silence review window from the canonical due time and the
 * accepted policy grace.  Silence never converts into proof of delivery.
 */
export function deriveBuyerSilenceReview(
  dueAt: number,
  policy: BuyerSilencePolicy,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): BuyerSilenceReview {
  if (!Number.isFinite(dueAt) || dueAt < 0) {
    throw new Error('Invalid canonical due time for buyer-silence review');
  }
  if (!Number.isFinite(policy.graceSeconds) || policy.graceSeconds < 0) {
    throw new Error('Invalid policy grace window for buyer-silence review');
  }

  const reviewExpiresAt = dueAt + policy.graceSeconds;
  return {
    dueAt,
    graceSeconds: policy.graceSeconds,
    reviewExpiresAt,
    resolutionAt: reviewExpiresAt,
    resolutionAction: policy.resolutionAction,
    expired: nowSeconds >= reviewExpiresAt,
    proofOfDelivery: false,
  };
}

/**
 * Result of a trust-score query that honours the new Option<u32> contract
 * return type.  `null` means the entry is archived; a number is the live score.
 */
export type TrustScoreResult = number | null;

export interface ResolverAllocationInput {
  commitmentId: number;
  resolverAddress: string;
  sellerRecipient: string;
  buyerRecipient: string;
  expectedSeller: string;
  expectedBuyer: string;
  sellerAmount: bigint;
  buyerAmount: bigint;
  fixedFee: bigint;
  expectedFixedFee: bigint;
  totalEscrowAmount: bigint;
  feeRecipient?: string | null;
  expectedFeeRecipient?: string | null;
  finalOutcome: CommitmentStatus;
}

export class SorobanClient {
  private rpc: rpc.Server;
  private contract: Contract;
  private networkPassphrase: string;
  private keypair: Keypair;
  private sponsorshipBudget?: SponsorshipBudget;
  private estimatedFeeStroopsPerTx: number;
  private maxFeeStroops: bigint;
  private maxTimeoutSeconds: number;

  constructor(config: SorobanClientConfig) {
    this.rpc = new rpc.Server(config.rpcUrl, { allowHttp: true });
    this.contract = new Contract(config.contractId);
    this.networkPassphrase = config.networkPassphrase;
    this.keypair = Keypair.fromSecret(config.privateKey);
    this.sponsorshipBudget = config.sponsorshipBudget;
    this.estimatedFeeStroopsPerTx = config.estimatedFeeStroopsPerTx ?? 250000;
    this.maxFeeStroops = config.maxFeeStroops ?? DEFAULT_MAX_FEE_STROOPS;
    this.maxTimeoutSeconds = config.maxTimeoutSeconds ?? DEFAULT_MAX_TIMEOUT_SECONDS;
  }

  /**
   * Submits an attestation transaction for a commitment
   * @param commitmentId - The ID of the commitment to attest
   * @param outcome - The outcome status (Fulfilled, Late, or Breached)
   * @returns Transaction hash
   */
  async attestCommitment(
    commitmentId: number,
    outcome: CommitmentStatus,
    correlationId?: string,
  ): Promise<string> {
    const resolvedCorrelationId = correlationId ?? getCorrelationId();
    const txAttemptId = `tx_${randomUUID()}`;

    return withCorrelationContext(
      { correlationId: resolvedCorrelationId, txAttemptId },
      async () => {
        try {
          logger.info('Submitting Soroban attest transaction attempt', {
            commitmentId,
            outcome,
            txAttemptId,
          });

          // Build the transaction
          const account = await this.rpc.getAccount(this.keypair.publicKey());
          const attestArgs = [
            nativeToScVal(commitmentId, { type: 'u64' }),
            nativeToScVal(outcome, { type: 'u32' }),
          ];

          const transaction = new TransactionBuilder(account, {
            fee: BASE_FEE,
            networkPassphrase: this.networkPassphrase,
          })
            .addOperation(this.contract.call('attest', ...attestArgs))
            .setTimeout(30)
            .build();

          // Simulate the transaction to get auth requirements
          const simResult = await this.rpc.simulateTransaction(transaction);

          if (rpc.Api.isSimulationError(simResult)) {
            throw new Error(`Simulation error: ${simResult.error}`);
          }

          // Fold the simulated auth entries and resource footprint into the transaction
          const preparedTransaction = rpc.assembleTransaction(transaction, simResult).build();

          // Validate unsigned provider-assembled transaction before signing (PACT-030)
          validateAssembledTransaction(preparedTransaction, {
            expectedNetworkPassphrase: this.networkPassphrase,
            expectedSourceAccount: this.keypair.publicKey(),
            expectedSequence: transaction.sequence,
            maxFeeStroops: this.maxFeeStroops,
            maxTimeoutSeconds: this.maxTimeoutSeconds,
            operation: {
              kind: 'invoke_contract',
              contractId: this.contract.contractId(),
              method: 'attest',
              args: attestArgs,
            },
          });

          // Sign the transaction with the server's private key
          preparedTransaction.sign(this.keypair);

          // Send the transaction
          const sendResult = await this.rpc.sendTransaction(preparedTransaction);

          if (sendResult.errorResult) {
            throw new Error(`Send error: ${sendResult.errorResult}`);
          }

          // Wait for transaction completion
          const result = await this.rpc.pollTransaction(sendResult.hash);

          if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
            logger.info('Soroban attest transaction succeeded', {
              commitmentId,
              txHash: sendResult.hash,
              txAttemptId,
            });
            return sendResult.hash;
          } else {
            throw new Error(`Transaction failed with status: ${result.status}`);
          }
        } catch (error) {
          logger.error('Soroban attest transaction attempt failed', error, {
            commitmentId,
            txAttemptId,
          });
          throw new Error(
            `Failed to attest commitment: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
    );
  }

  /**
   * Get commitment details from the contract
   * @param commitmentId - The ID of the commitment
   * @returns Commitment data
   */
  async getCommitment(commitmentId: number): Promise<any> {
    try {
      const transaction = new TransactionBuilder(this.readOnlyAccount(), {
        fee: BASE_FEE,
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(
          this.contract.call('get_commitment', nativeToScVal(commitmentId, { type: 'u64' })),
        )
        .setTimeout(30)
        .build();

      const simResult = await this.rpc.simulateTransaction(transaction);

      if (rpc.Api.isSimulationError(simResult)) {
        throw new Error(`Simulation error: ${simResult.error}`);
      }

      if (simResult.result) {
        return scValToNative(simResult.result.retval);
      }

      throw new Error('No result returned from simulation');
    } catch (error) {
      throw new Error(
        `Failed to get commitment: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Check if a commitment is overdue
   * @param commitmentId - The ID of the commitment
   * @returns Boolean indicating if commitment is overdue
   */
  async isOverdue(commitmentId: number): Promise<boolean> {
    try {
      const transaction = new TransactionBuilder(this.readOnlyAccount(), {
        fee: BASE_FEE,
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(
          this.contract.call('is_overdue', nativeToScVal(commitmentId, { type: 'u64' })),
        )
        .setTimeout(30)
        .build();

      const simResult = await this.rpc.simulateTransaction(transaction);

      if (rpc.Api.isSimulationError(simResult)) {
        throw new Error(`Simulation error: ${simResult.error}`);
      }

      if (simResult.result) {
        return Boolean(scValToNative(simResult.result.retval));
      }

      throw new Error('No result returned from simulation');
    } catch (error) {
      throw new Error(
        `Failed to check if commitment is overdue: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Queries the trust score for a given Stellar address via simulation.
   *
   * Respects the contract's new `Option<u32>` return type:
   * - Returns the numeric score (0–100) when the entry is live.
   * - Returns `null` when the entry is archived.  On the live chain an archived
   *   entry is signalled by the host, not by the contract: the simulation
   *   succeeds but carries a `restorePreamble` describing the expired entries,
   *   because the host could not run the contract against them.
   *
   * @param address - The Stellar address (G…) to query.
   * @returns The trust score, or `null` if the entry is archived.
   */
  async getTrustScore(address: string): Promise<TrustScoreResult> {
    try {
      const transaction = new TransactionBuilder(this.readOnlyAccount(), {
        fee: BASE_FEE,
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(
          this.contract.call('get_trust_score', nativeToScVal(address, { type: 'address' })),
        )
        .setTimeout(30)
        .build();

      const simResult = await this.rpc.simulateTransaction(transaction);
      if (rpc.Api.isSimulationError(simResult)) {
        throw new Error(`Simulation error: ${simResult.error}`);
      }

      // The archived-entry signal.  The host returns a restore preamble when
      // the read footprint references expired entries instead of running the
      // contract, so surface it as `null` rather than fabricating a score.
      if (rpc.Api.isSimulationRestore(simResult)) {
        return null;
      }

      if (!simResult.result) {
        throw new Error('No result returned from simulation');
      }

      // The contract now returns Option<u32>.  scValToNative maps:
      //   void / none  -> undefined / null
      //   u32 value    -> number
      const native = scValToNative(simResult.result.retval);
      if (native === undefined || native === null) {
        return null;
      }
      return Number(native);
    } catch (error) {
      throw new Error(
        `Failed to get trust score: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Restores an archived reputation entry for `address` and extends its TTL.
   *
   * The contract's `restore_reputation` is permissionless and idempotent: when
   * the entries are live it acts as a pure TTL bump, and when they are archived
   * it extends them once the host has restored them.  This method therefore
   * handles both cases:
   *
   * 1. Simulate the invoke.  If the host returns a `restorePreamble`, one or
   *    more reputation entries are archived, so submit a `RestoreFootprint`
   *    transaction (built from the preamble) to bring them back first.
   * 2. Assemble, sign, and submit the `restore_reputation(address)` invocation,
   *    which extends the entries to the full TTL window and emits
   *    `reputation_restored`.
   *
   * This is **permissionless** — the indexer's keypair pays the fee on behalf
   * of any address that has gone dormant.
   *
   * @param address - The Stellar address whose reputation to restore.
   * @returns The transaction hash of the submitted invoke transaction.
   */
  async restoreReputation(address: string): Promise<string> {
    // PACT-386: TTL/restore bumps are sponsored service-key transactions.
    this.sponsorshipBudget?.reserve(this.estimatedFeeStroopsPerTx);
    try {
      let account = await this.rpc.getAccount(this.keypair.publicKey());

      const restoreArgs = [nativeToScVal(address, { type: 'address' })];
      const buildInvoke = (source: Account) =>
        new TransactionBuilder(source, {
          fee: BASE_FEE,
          networkPassphrase: this.networkPassphrase,
        })
          .addOperation(this.contract.call('restore_reputation', ...restoreArgs))
          .setTimeout(30)
          .build();

      // Step 1: simulate the invoke to discover whether the entries are
      // archived.  The host returns a `restorePreamble` instead of running the
      // contract when the footprint references expired entries.
      let simTx = buildInvoke(account);
      let simResult = await this.rpc.simulateTransaction(simTx);
      if (rpc.Api.isSimulationError(simResult)) {
        throw new Error(`Simulation error: ${simResult.error}`);
      }

      if (rpc.Api.isSimulationRestore(simResult)) {
        // Step 2a: restore the archived entries.  The RestoreFootprint op takes
        // the keys to restore from the preamble's Soroban transaction data.
        const restoreTx = new TransactionBuilder(account, {
          fee: simResult.restorePreamble.minResourceFee,
          networkPassphrase: this.networkPassphrase,
        })
          .setSorobanData(simResult.restorePreamble.transactionData.build())
          .addOperation(Operation.restoreFootprint({}))
          .setTimeout(30)
          .build();

        const restoreSim = await this.rpc.simulateTransaction(restoreTx);
        if (rpc.Api.isSimulationError(restoreSim)) {
          throw new Error(`Restore simulation error: ${restoreSim.error}`);
        }

        const restorePrepared = rpc.assembleTransaction(restoreTx, restoreSim).build();
        validateAssembledTransaction(restorePrepared, {
          expectedNetworkPassphrase: this.networkPassphrase,
          expectedSourceAccount: this.keypair.publicKey(),
          expectedSequence: restoreTx.sequence,
          maxFeeStroops: this.maxFeeStroops,
          maxTimeoutSeconds: this.maxTimeoutSeconds,
          operation: { kind: 'restore_footprint' },
        });
        restorePrepared.sign(this.keypair);

        const restoreSend = await this.rpc.sendTransaction(restorePrepared);
        if (restoreSend.errorResult) {
          throw new Error(`Restore send error: ${restoreSend.errorResult}`);
        }
        const restoreResult = await this.rpc.pollTransaction(restoreSend.hash);
        if (restoreResult.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
          throw new Error(`Restore transaction failed with status: ${restoreResult.status}`);
        }

        // The restore consumed a sequence number; rebuild and re-simulate the
        // invoke against the now-live entries.
        account = await this.rpc.getAccount(this.keypair.publicKey());
        simTx = buildInvoke(account);
        simResult = await this.rpc.simulateTransaction(simTx);
        if (rpc.Api.isSimulationError(simResult)) {
          throw new Error(`Simulation error: ${simResult.error}`);
        }
      }

      // Step 2b: assemble and submit the invoke.  For a live entry this is a
      // pure TTL bump; for a just-restored entry it extends the restored data.
      const preparedTransaction = rpc.assembleTransaction(simTx, simResult).build();
      validateAssembledTransaction(preparedTransaction, {
        expectedNetworkPassphrase: this.networkPassphrase,
        expectedSourceAccount: this.keypair.publicKey(),
        expectedSequence: simTx.sequence,
        maxFeeStroops: this.maxFeeStroops,
        maxTimeoutSeconds: this.maxTimeoutSeconds,
        operation: {
          kind: 'invoke_contract',
          contractId: this.contract.contractId(),
          method: 'restore_reputation',
          args: restoreArgs,
        },
      });
      preparedTransaction.sign(this.keypair);

      const sendResult = await this.rpc.sendTransaction(preparedTransaction);
      if (sendResult.errorResult) {
        throw new Error(`Send error: ${sendResult.errorResult}`);
      }

      const result = await this.rpc.pollTransaction(sendResult.hash);
      if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return sendResult.hash;
      }
      throw new Error(`Transaction failed with status: ${result.status}`);
    } catch (error) {
      throw new Error(
        `Failed to restore reputation: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Proactively extends the TTL (rent) of a live reputation entry so it does
   * not reach the archive threshold.
   *
   * This is used by the TTL monitor to bump high-value addresses before their
   * entries expire, avoiding the more expensive restore path.  It calls
   * `restore_reputation` on the contract which is idempotent — when the entry
   * is still live it only extends the TTL and emits the event.
   *
   * @param address - The Stellar address to bump.
   * @returns The transaction hash of the submitted bump transaction.
   */
  async bumpReputationTtl(address: string): Promise<string> {
    // The contract's restore_reputation function handles both restoration and
    // TTL extension — when the entry is live it acts as a pure bump.
    return this.restoreReputation(address);
  }

  /**
   * Classifies a simulation or settlement failure into a token-restriction /
   * failed-recipient report.  Never echoes raw host payloads.
   */
  classifySettlementError(error: unknown): TokenRestrictionReport {
    return classifyTokenRestrictionError(error);
  }

  /**
   * Revalidates a previously blocked settlement by re-simulating the canonical
   * transaction.  Submission/retry remains blocked until this succeeds.
   *
   * @returns `{ ok: true }` when revalidation passes, otherwise the report.
   */
  async revalidateSettlement(
    commitmentId: number,
    outcome: CommitmentStatus,
  ): Promise<{ ok: boolean; report?: TokenRestrictionReport }> {
    try {
      const account = await this.rpc.getAccount(this.keypair.publicKey());
      const transaction = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(
          this.contract.call(
            'attest',
            nativeToScVal(commitmentId, { type: 'u64' }),
            nativeToScVal(outcome, { type: 'u32' }),
          ),
        )
        .setTimeout(30)
        .build();

      const simResult = await this.rpc.simulateTransaction(transaction);
      if (rpc.Api.isSimulationError(simResult)) {
        return { ok: false, report: classifyTokenRestrictionError(simResult.error) };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, report: classifyTokenRestrictionError(error) };
    }
  }

  /**
   * Exposes the buyer-silence review expiry and agreed resolution action for a
   * commitment, derived from the canonical due time plus accepted policy grace.
   */
  async getBuyerSilenceReview(
    commitmentId: number,
    policy: BuyerSilencePolicy,
    nowSeconds?: number,
  ): Promise<BuyerSilenceReview> {
    const commitment = await this.getCommitment(commitmentId);
    const dueAt = Number(commitment?.due_at ?? commitment?.dueAt);
    if (!Number.isFinite(dueAt)) {
      throw new Error('Commitment is missing a canonical due time');
    }
    return deriveBuyerSilenceReview(dueAt, policy, nowSeconds);
  }

  /**
   * Rejects release while a commitment is disputed even if a stale UI still
   * offers an approval action (#486).
   */
  async assertReleaseNotDisputed(commitmentId: number): Promise<void> {
    const commitment = await this.getCommitment(commitmentId);
    const status = commitment?.status;
    if (
      status === CommitmentStatus.Disputed ||
      status === 'Disputed' ||
      status === 'disputed' ||
      status === 'frozen'
    ) {
      throw new Error(`Commitment ${commitmentId} is disputed; releases are frozen.`);
    }
  }

  /**
   * Verifies that `caller` is an authorized party (issuer/buyer,
   * counterparty/seller, or designated resolver) for opening a dispute (#486).
   */
  async assertAuthorizedDisputeCaller(commitmentId: number, caller: string): Promise<void> {
    const commitment = await this.getCommitment(commitmentId);
    const candidates = [
      commitment?.issuer,
      commitment?.counterparty,
      commitment?.resolver_address,
      commitment?.resolverAddress,
      commitment?.partyA,
      commitment?.partyB,
    ].filter((v): v is string => typeof v === 'string' && v.length > 0);
    if (!candidates.includes(caller)) {
      throw new Error(`Caller ${caller} is not authorized to open a dispute on commitment ${commitmentId}.`);
    }
  }

  /**
   * Validates mutual cancellation consent bound to current state and refund
   * destination, preventing races with approved settlement (#485).
   */
  validateMutualCancellationConsent(input: {
    commitmentId: number;
    buyer: string;
    refundDestination: string;
    expectedStateDigest: string;
    buyerStateDigest: string;
    sellerStateDigest: string;
    buyerApproved: boolean;
    sellerApproved: boolean;
    settlementApprovedOrInFlight?: boolean;
  }): { valid: true; refundDestination: string; stateDigest: string } {
    if (!input.buyerApproved || !input.sellerApproved) {
      throw new Error('Both buyer and seller must consent to mutual cancellation.');
    }
    if (input.settlementApprovedOrInFlight) {
      throw new Error('Cannot mutually cancel while settlement release is approved or in flight.');
    }
    if (input.refundDestination !== input.buyer) {
      throw new Error('Refund destination must match the agreed pact buyer.');
    }
    if (
      !input.expectedStateDigest ||
      input.buyerStateDigest !== input.expectedStateDigest ||
      input.sellerStateDigest !== input.expectedStateDigest
    ) {
      throw new Error('Cancellation consents must bind to the current pact state digest.');
    }
    return {
      valid: true,
      refundDestination: input.refundDestination,
      stateDigest: input.expectedStateDigest,
    };
  }

  /**
   * Read-only calls are simulated, never submitted, so a zero-sequence stub
   * account is enough to build the envelope.
   */
  private readOnlyAccount(): Account {
    return new Account(this.keypair.publicKey(), '0');
  }
}
