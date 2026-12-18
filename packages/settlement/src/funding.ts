/** Exact amount funding orchestration. Chain-specific escrow calls stay behind
 * the PACT-031 adapter; this module owns acceptance, policy and balance checks. */
import { fail } from './errors.js';
import { assertSupportedAsset, assertSupportedNetwork, resolveAcceptedPolicy } from './guards.js';
import type { AssetRef, PactReader, PolicyReader } from './types.js';

export interface AcceptedTerms {
  readonly pactId: string;
  readonly digest: string;
  readonly buyerAccepted: boolean;
  readonly sellerAccepted: boolean;
}
export interface AcceptedTermsReader { get(pactId: string): AcceptedTerms | undefined }
export interface FundingReceipt {
  readonly idempotencyKey: string;
  readonly pactId: string;
  readonly amount: bigint;
  readonly transactionHash: string;
}
/** Durable implementation must atomically reserve by pact/key and persist result. */
export interface FundingReceiptStore {
  get(pactId: string, idempotencyKey: string): FundingReceipt | undefined;
  reserve(pactId: string, idempotencyKey: string, amount: bigint): boolean;
  complete(receipt: FundingReceipt): void;
  release(pactId: string, idempotencyKey: string): void;
}
/** PACT-031 adapter: escrow identity and exact asset units are already bound. */
export interface FundingEscrow {
  balance(escrow: string, asset: AssetRef): Promise<bigint>;
  /**
   * Throw `InsufficientFundingError` only for a definitive rejection before
   * any funds move. Other failures may be ambiguous and keep the reservation.
   */
  deposit(input: { escrow: string; buyer: string; asset: AssetRef; amount: bigint; idempotencyKey: string }): Promise<string>;
}
/** Definitive buyer-balance rejection; safe to retry after the wallet is funded. */
export class InsufficientFundingError extends Error {
  constructor() {
    super('Buyer has insufficient available balance.');
    this.name = 'InsufficientFundingError';
  }
}
export interface FundPactInput { pactId: string; actor: string; idempotencyKey: string }
export interface FundPactResult { receipt: FundingReceipt; duplicate: boolean }

export class ExactAmountFunding {
  constructor(private readonly deps: { pacts: PactReader; policies: PolicyReader; acceptedTerms: AcceptedTermsReader; receipts: FundingReceiptStore; escrow: FundingEscrow }) {}

  async fund(input: FundPactInput): Promise<FundPactResult> {
    const pact = this.deps.pacts.get(input.pactId);
    if (!pact) fail('PACT_NOT_FOUND', `Pact ${input.pactId} was not found.`, { pactId: input.pactId });
    const existing = this.deps.receipts.get(pact.pactId, input.idempotencyKey);
    if (existing) return { receipt: existing, duplicate: true };
    if (input.actor !== pact.buyer) fail('BUYER_ROLE_REQUIRED', 'Only the pact buyer may fund it.', { pactId: pact.pactId });
    if (pact.fundingState !== 'awaiting_funding') fail('FUNDING_STATE_CONFLICT', `Pact ${pact.pactId} is not awaiting funding.`, { pactId: pact.pactId, fundingState: pact.fundingState });
    const terms = this.deps.acceptedTerms.get(pact.pactId);
    if (!terms || terms.pactId !== pact.pactId || terms.digest !== pact.termsDigest || !terms.buyerAccepted || !terms.sellerAccepted)
      fail('TERMS_NOT_ACCEPTED', `Both parties must accept the current terms before funding pact ${pact.pactId}.`, { pactId: pact.pactId });
    const policy = resolveAcceptedPolicy(pact, this.deps.policies);
    assertSupportedNetwork(pact, policy);
    assertSupportedAsset(pact, policy);
    if (pact.amount <= 0n || !input.idempotencyKey.trim()) fail('INVALID_REQUEST', 'A positive agreed amount and idempotency key are required.', { pactId: pact.pactId });
    if (!pact.escrowAddress) fail('ESCROW_NOT_BOUND', `Pact ${pact.pactId} has no bound escrow.`, { pactId: pact.pactId });
    if (!this.deps.receipts.reserve(pact.pactId, input.idempotencyKey, pact.amount)) {
      const replay = this.deps.receipts.get(pact.pactId, input.idempotencyKey);
      if (replay) return { receipt: replay, duplicate: true };
      fail('FUNDING_IN_PROGRESS', `A funding attempt is already reserved for pact ${pact.pactId}.`, { pactId: pact.pactId });
    }
    let depositAttempted = false;
    try {
      const before = await this.deps.escrow.balance(pact.escrowAddress, pact.asset);
      if (before !== 0n) fail('ESCROW_BALANCE_CONFLICT', 'Escrow balance is not empty before funding.', { pactId: pact.pactId, observedBalance: before.toString() });
      depositAttempted = true;
      const transactionHash = await this.deps.escrow.deposit({ escrow: pact.escrowAddress, buyer: pact.buyer, asset: pact.asset, amount: pact.amount, idempotencyKey: input.idempotencyKey });
      const credited = await this.deps.escrow.balance(pact.escrowAddress, pact.asset);
      if (credited !== pact.amount) fail('CREDITED_AMOUNT_MISMATCH', 'Escrow credited balance does not equal the agreed amount.', { pactId: pact.pactId, expectedAmount: pact.amount.toString(), observedBalance: credited.toString() });
      const receipt = Object.freeze({ pactId: pact.pactId, idempotencyKey: input.idempotencyKey, amount: pact.amount, transactionHash });
      this.deps.receipts.complete(receipt);
      return { receipt, duplicate: false };
    } catch (error) {
      if (depositAttempted && error instanceof InsufficientFundingError) {
        this.deps.receipts.release(pact.pactId, input.idempotencyKey);
        fail('INSUFFICIENT_FUNDS', error.message, { pactId: pact.pactId });
      }
      if (!depositAttempted) {
        this.deps.receipts.release(pact.pactId, input.idempotencyKey);
      }
      // Keep a reservation after ambiguous submission failures: blindly releasing
      // it could let a retry create a second deposit. Reconciliation owns recovery.
      throw error;
    }
  }
}
