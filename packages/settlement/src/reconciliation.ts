/**
 * Escrow deposit reconciliation for Payment Pacts (PACT-032 / issue #482).
 *
 * Prevents externally sent, partial, over-funded, or third-party deposits from
 * creating false completion or stuck balances. Unsupported deposits are
 * quarantined with explicit return-to-sender recovery metadata without inventing
 * ownership.
 */
import { digestCanonical } from './canonical.js';
import { fail } from './errors.js';
import {
  assetKey,
  type AssetRef,
  type FundingState,
  type Network,
  type PactReader,
  type PactSnapshot,
} from './types.js';

export type DepositClassification =
  | 'partial_funding'
  | 'exact_funding'
  | 'over_funding'
  | 'third_party_deposit'
  | 'unsupported_asset'
  | 'wrong_network'
  | 'escrow_mismatch'
  | 'post_settlement_deposit'
  | 'over_funding_excess';

export type RecoveryReason =
  | 'third_party_deposit'
  | 'over_funding_excess'
  | 'unsupported_asset'
  | 'wrong_network'
  | 'escrow_mismatch'
  | 'post_settlement_deposit'
  | 'over_funding_excess';

export type RecoveryStatus = 'recoverable' | 'recovered';

export interface EscrowDepositInput {
  readonly depositId: string;
  readonly pactId: string;
  readonly network: Network;
  readonly escrowAddress: string;
  readonly sender: string;
  readonly asset: AssetRef;
  readonly amount: bigint;
  readonly observedAt: number;
}

export interface RecoverableBalance {
  readonly recoveryId: string;
  readonly pactId: string;
  readonly depositId: string;
  readonly reason: RecoveryReason;
  /** Original sender (or buyer for authorized over-funding excess). Never invented. */
  readonly returnTarget: string;
  readonly asset: AssetRef;
  readonly amount: bigint;
  readonly status: RecoveryStatus;
  readonly createdAt: number;
  readonly recoveredAt: number | null;
  readonly recoveryTxHash: string | null;
}

export interface PactFundingLedgerState {
  readonly pactId: string;
  readonly expectedAmount: bigint;
  readonly creditedAmount: bigint;
  readonly shortfall: bigint;
  readonly excessAmount: bigint;
  readonly fundingState: FundingState;
  readonly recoverableTotal: bigint;
}

export interface ReconcileDepositResult {
  readonly depositId: string;
  readonly pactId: string;
  readonly classification: DepositClassification;
  readonly countsTowardFunding: boolean;
  readonly idempotentReplay: boolean;
  readonly fundingState: FundingState;
  readonly creditedAmount: bigint;
  readonly shortfall: bigint;
  readonly excessDelta: bigint;
  readonly recoverableRecord: RecoverableBalance | null;
}

export interface MarkRecoveredInput {
  readonly pactId: string;
  readonly recoveryId: string;
  readonly caller: string;
  readonly recoveryTxHash: string;
  readonly recoveredAt: number;
}

interface StoredDepositRecord {
  readonly fingerprint: string;
  readonly result: ReconcileDepositResult;
}

interface MutablePactAccount {
  creditedAmount: bigint;
  fundingState: FundingState;
  recoverable: Map<string, RecoverableBalance>;
}

const SETTLED_STATES: ReadonlySet<FundingState> = new Set(['released', 'refunded', 'cancelled']);

function assertValidDepositInput(input: EscrowDepositInput): void {
  if (!input.depositId || input.depositId.trim() === '') {
    fail('INVALID_REQUEST', 'depositId must be a non-empty string.');
  }
  if (!input.pactId || input.pactId.trim() === '') {
    fail('INVALID_REQUEST', 'pactId must be a non-empty string.');
  }
  if (!input.sender || input.sender.trim() === '') {
    fail('INVALID_REQUEST', 'sender must be a non-empty address.');
  }
  if (input.amount <= 0n) {
    fail('INVALID_REQUEST', 'Deposit amount must be strictly positive.', {
      depositId: input.depositId,
      pactId: input.pactId,
    });
  }
  if (!Number.isInteger(input.observedAt) || input.observedAt < 0) {
    fail('INVALID_REQUEST', 'observedAt must be a non-negative integer timestamp.', {
      depositId: input.depositId,
    });
  }
}

function depositFingerprint(input: EscrowDepositInput): string {
  return digestCanonical({
    depositId: input.depositId,
    pactId: input.pactId,
    network: input.network,
    escrowAddress: input.escrowAddress,
    sender: input.sender,
    asset: input.asset,
    amount: input.amount.toString(10),
  });
}

function unsupportedReason(pact: PactSnapshot, input: EscrowDepositInput): RecoveryReason | null {
  if (input.network !== pact.network) {
    return 'wrong_network';
  }
  if (!pact.escrowAddress || input.escrowAddress !== pact.escrowAddress) {
    return 'escrow_mismatch';
  }
  let inputAssetKey: string;
  let pactAssetKey: string;
  try {
    inputAssetKey = assetKey(input.asset);
    pactAssetKey = assetKey(pact.asset);
  } catch {
    return 'unsupported_asset';
  }
  if (inputAssetKey !== pactAssetKey) {
    return 'unsupported_asset';
  }
  if (SETTLED_STATES.has(pact.fundingState) || pact.lifecycle === 'closed') {
    return 'post_settlement_deposit';
  }
  if (input.sender !== pact.buyer) {
    return 'third_party_deposit';
  }
  return null;
}

/**
 * Stateful, deterministic reconciler for escrow deposits.
 *
 * Callers inject a {@link PactReader} so all rules are reproducible against
 * fixed fixtures without network or database dependencies.
 */
export class DepositReconciler {
  private readonly pacts: PactReader;
  private readonly accounts = new Map<string, MutablePactAccount>();
  private readonly deposits = new Map<string, StoredDepositRecord>();

  constructor(deps: { readonly pacts: PactReader }) {
    this.pacts = deps.pacts;
  }

  private getOrInitAccount(pact: PactSnapshot): MutablePactAccount {
    let account = this.accounts.get(pact.pactId);
    if (!account) {
      account = {
        creditedAmount: pact.fundingState === 'funded' ? pact.amount : 0n,
        fundingState: pact.fundingState,
        recoverable: new Map(),
      };
      this.accounts.set(pact.pactId, account);
    }
    return account;
  }

  /**
   * Reconciles a single observed deposit against the pact's accepted binding.
   *
   * - Idempotent on `(depositId, payload)` replays.
   * - Fails closed on `depositId` reuse with conflicting payload.
   * - Quarantines third-party, wrong-asset, wrong-network, escrow-mismatch, and
   *   post-settlement deposits as recoverable to `input.sender`.
   * - Keeps partial deposits in `funding_pending` and exposes over-funding excess
   *   as recoverable to `pact.buyer`.
   */
  reconcileDeposit(input: EscrowDepositInput): ReconcileDepositResult {
    assertValidDepositInput(input);

    const fingerprint = depositFingerprint(input);
    const existing = this.deposits.get(input.depositId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        fail(
          'IDEMPOTENCY_KEY_REUSED',
          `Deposit ${input.depositId} was already recorded with different attributes.`,
          { depositId: input.depositId, pactId: input.pactId },
        );
      }
      return { ...existing.result, idempotentReplay: true };
    }

    const pact = this.pacts.get(input.pactId);
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${input.pactId} was not found.`, {
        pactId: input.pactId,
        depositId: input.depositId,
      });
    }

    const account = this.getOrInitAccount(pact);
    const rejectionReason = unsupportedReason(pact, input);

    if (rejectionReason !== null) {
      const recoveryId = `rec_${input.depositId}`;
      const record: RecoverableBalance = {
        recoveryId,
        pactId: pact.pactId,
        depositId: input.depositId,
        reason: rejectionReason,
        returnTarget: input.sender,
        asset: input.asset,
        amount: input.amount,
        status: 'recoverable',
        createdAt: input.observedAt,
        recoveredAt: null,
        recoveryTxHash: null,
      };
      account.recoverable.set(recoveryId, record);

      const shortfall =
        account.creditedAmount >= pact.amount ? 0n : pact.amount - account.creditedAmount;

      const result: ReconcileDepositResult = {
        depositId: input.depositId,
        pactId: pact.pactId,
        classification: rejectionReason,
        countsTowardFunding: false,
        idempotentReplay: false,
        fundingState: account.fundingState,
        creditedAmount: account.creditedAmount,
        shortfall,
        excessDelta: 0n,
        recoverableRecord: record,
      };
      this.deposits.set(input.depositId, { fingerprint, result });
      return result;
    }

    // Authorized buyer deposit matching network, escrow, and asset.
    const previousCredited = account.creditedAmount;
    const nextCredited = previousCredited + input.amount;
    account.creditedAmount = nextCredited;

    let classification: DepositClassification;
    let excessDelta = 0n;
    let recoverableRecord: RecoverableBalance | null = null;

    if (nextCredited < pact.amount) {
      classification = 'partial_funding';
      account.fundingState = 'funding_pending';
    } else if (nextCredited === pact.amount) {
      classification = 'exact_funding';
      account.fundingState = 'funded';
    } else {
      classification = 'over_funding';
      account.fundingState = 'funded';
      const priorExcess = previousCredited > pact.amount ? previousCredited - pact.amount : 0n;
      const totalExcess = nextCredited - pact.amount;
      excessDelta = totalExcess - priorExcess;

      if (excessDelta > 0n) {
        const recoveryId = `rec_excess_${input.depositId}`;
        recoverableRecord = {
          recoveryId,
          pactId: pact.pactId,
          depositId: input.depositId,
          reason: 'over_funding_excess',
          returnTarget: pact.buyer,
          asset: pact.asset,
          amount: excessDelta,
          status: 'recoverable',
          createdAt: input.observedAt,
          recoveredAt: null,
          recoveryTxHash: null,
        };
        account.recoverable.set(recoveryId, recoverableRecord);
      }
    }

    const shortfall = nextCredited >= pact.amount ? 0n : pact.amount - nextCredited;
    const result: ReconcileDepositResult = {
      depositId: input.depositId,
      pactId: pact.pactId,
      classification,
      countsTowardFunding: true,
      idempotentReplay: false,
      fundingState: account.fundingState,
      creditedAmount: nextCredited,
      shortfall,
      excessDelta,
      recoverableRecord,
    };

    this.deposits.set(input.depositId, { fingerprint, result });
    return result;
  }

  /** Returns the current reconciled funding summary for a pact. */
  getFundingState(pactId: string): PactFundingLedgerState {
    const pact = this.pacts.get(pactId);
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${pactId} was not found.`, { pactId });
    }
    const account = this.getOrInitAccount(pact);
    const shortfall =
      account.creditedAmount >= pact.amount ? 0n : pact.amount - account.creditedAmount;
    const excessAmount =
      account.creditedAmount > pact.amount ? account.creditedAmount - pact.amount : 0n;

    let recoverableTotal = 0n;
    for (const item of account.recoverable.values()) {
      if (item.status === 'recoverable') {
        recoverableTotal += item.amount;
      }
    }

    return {
      pactId: pact.pactId,
      expectedAmount: pact.amount,
      creditedAmount: account.creditedAmount,
      shortfall,
      excessAmount,
      fundingState: account.fundingState,
      recoverableTotal,
    };
  }

  /** Lists all quarantined / excess recoverable balances for a pact. */
  listRecoverableBalances(pactId: string): RecoverableBalance[] {
    const pact = this.pacts.get(pactId);
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${pactId} was not found.`, { pactId });
    }
    const account = this.getOrInitAccount(pact);
    return Array.from(account.recoverable.values());
  }

  /**
   * Marks a recoverable balance as recovered back to `returnTarget`.
   *
   * Enforces ownership: only `record.returnTarget` may authorize recovery,
   * and replays with the same `recoveryTxHash` are idempotent.
   */
  markRecovered(input: MarkRecoveredInput): RecoverableBalance {
    if (!input.recoveryTxHash || input.recoveryTxHash.trim() === '') {
      fail('INVALID_REQUEST', 'recoveryTxHash is required.');
    }
    const pact = this.pacts.get(input.pactId);
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${input.pactId} was not found.`, { pactId: input.pactId });
    }
    const account = this.getOrInitAccount(pact);
    const record = account.recoverable.get(input.recoveryId);
    if (!record) {
      fail('RECOVERY_NOT_FOUND', `Recoverable record ${input.recoveryId} not found.`, {
        pactId: input.pactId,
        recoveryId: input.recoveryId,
      });
    }
    if (input.caller !== record.returnTarget) {
      fail(
        'RECOVERY_UNAUTHORIZED',
        `Caller ${input.caller} is not the rightful return target for recovery ${input.recoveryId}.`,
        { pactId: input.pactId, recoveryId: input.recoveryId },
      );
    }
    if (record.status === 'recovered') {
      if (record.recoveryTxHash === input.recoveryTxHash) {
        return record;
      }
      fail(
        'RECOVERY_ALREADY_COMPLETED',
        `Recovery ${input.recoveryId} was already completed with a different transaction.`,
        { pactId: input.pactId, recoveryId: input.recoveryId },
      );
    }

    const updated: RecoverableBalance = {
      ...record,
      status: 'recovered',
      recoveredAt: input.recoveredAt,
      recoveryTxHash: input.recoveryTxHash,
    };
    account.recoverable.set(input.recoveryId, updated);
    return updated;
  }
}
