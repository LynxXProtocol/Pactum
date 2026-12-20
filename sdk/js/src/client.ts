/**
 * PactumClient — the primary integration surface for the @pactum/sdk.
 *
 * All Soroban RPC plumbing (XDR encoding/decoding, transaction building,
 * simulation, assembly, signing, and submission) is handled internally so
 * that callers only need to provide typed parameters.
 *
 * Deployed contract address (testnet):
 * CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E
 */
import { Contract, Keypair, StrKey, rpc, scValToNative } from '@stellar/stellar-sdk';
import { DEFAULT_CONTRACT_ID, resolveDeployment, resolveNetwork } from './networks';
import { invokeContract, queryContract, type TxOptions } from './transaction';
import { decodeCommitment, decodeReputation } from './xdr';
import { RegistryBindings } from './payments/generated/registry.js';
import { OptionalPaymentExtensions } from './payments/optional-extension.js';
import type {
  AttestParams,
  Commitment,
  CreateCommitmentParams,
  DisputeParams,
  MutualCancelConsentParams,
  PactumClientConfig,
  Reputation,
  ResolveDisputeParams,
  ValidatedMutualCancellation,
} from './types';
import { CommitmentStatus } from './types';

export interface ResolvePayoutAllocationParams extends ResolveDisputeParams {
  buyerAmount: bigint;
  sellerAmount: bigint;
  fixedFee: bigint;
  totalEscrowAmount: bigint;
  buyerRecipient: string;
  sellerRecipient: string;
  expectedBuyer: string;
  expectedSeller: string;
  expectedFixedFee: bigint;
  feeRecipient?: string | null;
  expectedFeeRecipient?: string;
}

export interface ValidatedAllocation {
  sellerRecipient: string;
  buyerRecipient: string;
  sellerAmount: bigint;
  buyerAmount: bigint;
  fixedFee: bigint;
  feeRecipient?: string | null;
  totalEscrowAmount: bigint;
}
import {
  PactumSettlementError,
  classifySettlementFailure,
  type EscalationResolutionAction,
  type ReviewExpiry,
  type SettlementDiagnostic,
  type SettlementRevalidationResult,
  type TokenRestrictionFailure,
} from './settlement';
import {
  PactumEventType,
  ContractEventMap,
  EventCallback,
  RawSorobanEvent,
  decodeSorobanEvent,
} from './events';

export class PactumClient {
  private readonly opts: TxOptions;
  private listeners: Map<PactumEventType, Set<EventCallback<any>>> = new Map();

  /**
   * Constructs a PactumClient connected to the specified network.
   *
   * @example
   * const client = new PactumClient({ network: 'testnet' });
   */
  constructor(config: PactumClientConfig = { network: 'testnet' }) {
    const targetNetwork = config?.network || 'testnet';
    const { rpcUrl, networkPassphrase } = resolveNetwork(
      targetNetwork,
      config?.rpcUrl,
      config?.networkPassphrase,
    );

    // Route every named network (including explicit contractId overrides) through
    // resolveDeployment so unreviewed or mismatched mainnet IDs always fail closed.
    // Callers needing an explicitly unverified deployment must use network: 'custom'
    // with explicit rpcUrl and networkPassphrase.
    const contractId =
      targetNetwork === 'custom'
        ? (config?.contractId ?? DEFAULT_CONTRACT_ID)
        : resolveDeployment(targetNetwork, 'registry', {
            overrideContractId: config?.contractId,
          }).contractId;

    if (!StrKey.isValidContract(contractId)) {
      throw new Error(
        `PactumClient: invalid contractId '${contractId}'. Expected a valid checksummed 56-character C... contract StrKey.`,
      );
    }

    this.opts = {
      rpcServer: new rpc.Server(rpcUrl, { allowHttp: false }),
      contract: new Contract(contractId),
      networkPassphrase,
    };
  }

  // ─── Event Listener Methods ───────────────────────────────────────────────

  /**
   * Registers a strongly typed event listener for contract events.
   * TypeScript strictly enforces that the callback payload matches the specified eventType.
   *
   * @param eventType Event type to listen for ('created' | 'attested' | 'disputed' | 'resolved')
   * @param callback Callback function receiving the strongly typed event payload
   * @returns Unsubscribe cleanup function
   */
  public on<K extends PactumEventType>(eventType: K, callback: EventCallback<K>): () => void {
    if (!this.listeners.has(eventType)) {
      this.listeners.set(eventType, new Set());
    }
    this.listeners.get(eventType)!.add(callback);

    return () => {
      this.off(eventType, callback);
    };
  }

  /**
   * Unsubscribes a callback from a specific event type.
   */
  public off<K extends PactumEventType>(eventType: K, callback: EventCallback<K>): void {
    const callbackSet = this.listeners.get(eventType);
    if (callbackSet) {
      callbackSet.delete(callback);
    }
  }

  /**
   * Manually emits a typed event to all registered listeners.
   */
  public emit<K extends PactumEventType>(
    eventType: K,
    payload: ContractEventMap[K],
    rawEvent?: RawSorobanEvent,
  ): void {
    const callbackSet = this.listeners.get(eventType);
    if (callbackSet) {
      callbackSet.forEach((cb) => {
        try {
          cb(payload, rawEvent);
        } catch (error) {
          console.error(`[PactumClient] Error in '${eventType}' event callback:`, error);
        }
      });
    }
  }

  /**
   * Decodes a raw Soroban XDR / RPC event and dispatches it to registered typed listeners.
   *
   * @param rawEvent Raw Soroban event object containing topics and values
   * @returns True if decoded and dispatched, false otherwise
   */
  public handleRawEvent(rawEvent: RawSorobanEvent): boolean {
    const decoded = decodeSorobanEvent(rawEvent);
    if (!decoded) {
      return false;
    }

    this.emit(decoded.type, decoded.payload, rawEvent);
    return true;
  }

  /**
   * Removes all registered event listeners.
   */
  public removeAllListeners(eventType?: PactumEventType): void {
    if (eventType) {
      this.listeners.delete(eventType);
    } else {
      this.listeners.clear();
    }
  }

  /**
   * Returns the count of registered listeners for an event type.
   */
  public listenerCount(eventType: PactumEventType): number {
    return this.listeners.get(eventType)?.size || 0;
  }

  // ─── Write methods ──────────────────────────────────────────────────────────

  /**
   * Creates and registers a new commitment on-chain.
   *
   * @returns The unique commitment ID assigned by the contract.
   */
  async createCommitment(params: CreateCommitmentParams): Promise<bigint> {
    const attestors = params.attestors ?? [];
    const threshold = params.threshold ?? 0;

    const keypair = Keypair.fromSecret(params.issuerSecret);
    if (keypair.publicKey() !== params.issuer) {
      throw new Error('PactumClient.createCommitment: issuerSecret does not match issuer address.');
    }

    // resolver_address is required on-chain but has no on-chain default. Never fall back to
    // issuer/counterparty here: resolve_dispute's only guard is `caller == resolverAddress`, so
    // that would let a party unilaterally resolve their own dispute. The registry's current
    // arbitrator is the standard, no-custom-resolver choice -- it routes disputes through
    // committee majority vote instead of single-delegate resolution. See CreateCommitmentParams.
    const resolverAddress = params.resolverAddress ?? (await this.getArbitrator());

    const txHash = await invokeContract(
      this.opts,
      params.issuerSecret,
      RegistryBindings.create_commitment({
        issuer: params.issuer,
        counterparty: params.counterparty,
        terms_hash: params.termsHash,
        due_at: params.dueAt,
        resolver_address: resolverAddress,
        oracle: params.oracle,
        schema_id: params.schemaId,
        attestors,
        vote_threshold: threshold,
      }),
    );

    const pollResult = await this.opts.rpcServer.getTransaction(txHash);
    if (
      pollResult.status === rpc.Api.GetTransactionStatus.SUCCESS &&
      'returnValue' in pollResult &&
      pollResult.returnValue != null
    ) {
      return BigInt(scValToNative(pollResult.returnValue));
    }

    throw new Error(
      `PactumClient.createCommitment: transaction succeeded (${txHash}) but return value could not be read.`,
    );
  }

  /**
   * Attests to the outcome of a commitment.
   *
   * @returns The transaction hash.
   */
  async attest(params: AttestParams): Promise<string> {
    return invokeContract(
      this.opts,
      params.callerSecret,
      RegistryBindings.attest({
        caller: params.caller,
        id: params.id,
        outcome: params.outcome,
      }),
    );
  }

  /**
   * Raises a dispute on an attested commitment within the 7-day dispute window.
   *
   * @returns The transaction hash.
   */
  async dispute(params: DisputeParams): Promise<string> {
    return invokeContract(
      this.opts,
      params.callerSecret,
      RegistryBindings.dispute({ caller: params.caller, id: params.id }),
    );
  }

  /**
   * Verifies that the caller is an authorized party (issuer, counterparty, or
   * designated resolver) before opening a dispute on-chain (#486).
   */
  async disputeWithAuthorization(params: DisputeParams): Promise<string> {
    const commitment = await this.getCommitment(params.id);
    const authorized = new Set<string>([commitment.issuer, commitment.counterparty]);
    if (commitment.resolverAddress) {
      authorized.add(commitment.resolverAddress);
    }
    if (!authorized.has(params.caller)) {
      throw new Error(
        `Caller ${params.caller} is not an authorized party to dispute commitment ${params.id}.`,
      );
    }
    return this.dispute(params);
  }

  /**
   * Rejects a release/settlement attempt while a commitment is disputed, even
   * if an old UI still offers approval (#486).
   */
  async assertReleaseNotDisputed(id: bigint): Promise<void> {
    const commitment = await this.getCommitment(id);
    if (commitment.status === CommitmentStatus.Disputed) {
      throw new Error(`Commitment ${id} is frozen under an active dispute; release is blocked.`);
    }
  }

  /**
   * Resolves a disputed commitment to a final outcome (arbitrator only).
   *
   * @returns The transaction hash.
   */
  async resolveDispute(params: ResolveDisputeParams): Promise<string> {
    return invokeContract(
      this.opts,
      params.arbitratorSecret,
      RegistryBindings.resolve_dispute({
        caller: params.arbitrator,
        id: params.id,
        final_outcome: params.finalOutcome,
      }),
    );
  }

  /**
   * Validates resolver identity, participant-only recipients, fixed fee, and
   * exact sum of buyer/seller allocations against the escrowed amount (#487).
   */
  validateResolverAllocation(
    params: ResolvePayoutAllocationParams,
    expectedResolver?: string,
  ): ValidatedAllocation {
    if (params.arbitrator === params.expectedSeller || params.arbitrator === params.expectedBuyer) {
      throw new Error('Resolver cannot be a party (buyer or seller) to the commitment.');
    }
    if (expectedResolver && params.arbitrator !== expectedResolver) {
      throw new Error(
        `Resolver identity mismatch: expected ${expectedResolver}, got ${params.arbitrator}.`,
      );
    }
    if (params.sellerRecipient !== params.expectedSeller) {
      throw new Error('Seller payout recipient does not match the agreed seller.');
    }
    if (params.buyerRecipient !== params.expectedBuyer) {
      throw new Error('Buyer refund recipient does not match the agreed buyer.');
    }
    if (params.sellerAmount < 0n || params.buyerAmount < 0n || params.fixedFee < 0n) {
      throw new Error('Allocation amounts and fixed fee must be non-negative.');
    }
    if (params.fixedFee !== params.expectedFixedFee) {
      throw new Error(
        `Fixed fee mismatch: expected ${params.expectedFixedFee}, got ${params.fixedFee}.`,
      );
    }
    const feeRecipient = params.feeRecipient ?? null;
    if (params.fixedFee > 0n) {
      if (!feeRecipient) {
        throw new Error('Fee recipient is required when fixedFee > 0.');
      }
      if (
        params.expectedFeeRecipient !== undefined &&
        params.expectedFeeRecipient !== null &&
        feeRecipient !== params.expectedFeeRecipient
      ) {
        throw new Error('Fee recipient does not match the agreed fee recipient.');
      }
    }
    const sum = params.sellerAmount + params.buyerAmount + params.fixedFee;
    if (sum !== params.totalEscrowAmount) {
      throw new Error(
        `Allocation sum (${sum}) must equal total escrowed amount (${params.totalEscrowAmount}).`,
      );
    }

    return {
      sellerRecipient: params.sellerRecipient,
      buyerRecipient: params.buyerRecipient,
      sellerAmount: params.sellerAmount,
      buyerAmount: params.buyerAmount,
      fixedFee: params.fixedFee,
      feeRecipient,
      totalEscrowAmount: params.totalEscrowAmount,
    };
  }

  /**
   * Enforces resolver identity and allocation invariants before submitting
   * `resolve_dispute` on-chain (#487).
   */
  async resolveDisputeWithAllocation(
    params: ResolvePayoutAllocationParams,
  ): Promise<{ txHash: string; allocation: ValidatedAllocation }> {
    const commitment = await this.getCommitment(params.id);
    if (commitment.status !== CommitmentStatus.Disputed) {
      throw new Error(`Commitment ${params.id} is not in Disputed status.`);
    }
    const allocation = this.validateResolverAllocation(
      params,
      commitment.resolverAddress,
    );
    const txHash = await this.resolveDispute({
      arbitrator: params.arbitrator,
      arbitratorSecret: params.arbitratorSecret,
      id: params.id,
      finalOutcome: params.finalOutcome,
    });
    return { txHash, allocation };
  }

  /**
   * Validates two-party mutual cancellation consent bound to current state
   * and refund destination, preventing races with approved settlement (#485).
   */
  validateMutualCancellation(params: MutualCancelConsentParams): ValidatedMutualCancellation {
    if (!params.buyerApproved || !params.sellerApproved) {
      throw new Error('Both buyer and seller must approve mutual cancellation.');
    }
    if (params.settlementApprovedOrInFlight) {
      throw new Error(
        'Cannot mutually cancel while a settlement release is already approved or in flight.',
      );
    }
    if (params.refundDestination !== params.buyer) {
      throw new Error('Mutual cancellation refund destination must match the agreed buyer.');
    }
    if (
      !params.expectedStateDigest ||
      params.buyerStateDigest !== params.expectedStateDigest ||
      params.sellerStateDigest !== params.expectedStateDigest
    ) {
      throw new Error('Mutual cancellation consents must bind to the exact current state digest.');
    }
    if (params.totalEscrowAmount <= 0n) {
      throw new Error('Total escrowed amount must be positive for full-refund cancellation.');
    }
    return {
      id: params.id,
      buyer: params.buyer,
      seller: params.seller,
      refundDestination: params.refundDestination,
      refundAmount: params.totalEscrowAmount,
      sellerAmount: 0n,
      fixedFee: 0n,
      stateDigest: params.expectedStateDigest,
    };
  }

  // ─── Read methods ───────────────────────────────────────────────────────────

  /**
   * Retrieves a commitment by its unique ID.
   */
  async getCommitment(id: bigint): Promise<Commitment> {
    const stubPublicKey = this.opts.contract.address().toString();
    const val = await queryContract(
      this.opts,
      stubPublicKey,
      RegistryBindings.get_commitment({ id }),
    );
    return decodeCommitment(val);
  }

  /**
   * Returns true if the commitment is still Pending and its due date has passed.
   */
  async isOverdue(id: bigint): Promise<boolean> {
    const stubPublicKey = this.opts.contract.address().toString();
    const val = await queryContract(
      this.opts,
      stubPublicKey,
      RegistryBindings.is_overdue({ id }),
    );
    return Boolean(scValToNative(val));
  }

  /**
   * Retrieves the aggregate reputation for a given address.
   */
  async getReputation(address: string): Promise<Reputation> {
    const stubPublicKey = this.opts.contract.address().toString();
    const val = await queryContract(
      this.opts,
      stubPublicKey,
      RegistryBindings.get_reputation({ address }),
    );
    return decodeReputation(val);
  }

  /**
   * Retrieves the designated arbitrator address from the contract.
   *
   * Returns the first member of the arbitrator set. Prefer {@link getArbitrators}
   * when the committee can have more than one member.
   *
   * @example
   * const arb = await client.getArbitrator();
   */
  async getArbitrator(): Promise<string> {
    const stubPublicKey = this.opts.contract.address().toString();
    const val = await queryContract(
      this.opts,
      stubPublicKey,
      RegistryBindings.get_arbitrator(),
    );
    return String(scValToNative(val));
  }

  /**
   * Retrieves the full set of designated arbitrators.
   *
   * Disputes on committee-routed commitments are settled by a majority vote of
   * this set rather than by a single point of trust.
   *
   * @example
   * const arbitrators = await client.getArbitrators();
   */
  async getArbitrators(): Promise<string[]> {
    const stubPublicKey = this.opts.contract.address().toString();
    const val = await queryContract(
      this.opts,
      stubPublicKey,
      RegistryBindings.get_arbitrators(),
    );
    return scValToNative(val) as string[];
  }

  // ─── Buyer-silence escalation (PACT-041) ───────────────────────────────────

  /**
   * Reads the buyer-silence review expiry for a commitment.
   *
   * The expiry is the point after which silence from the buyer no longer blocks
   * the agreement. Silence is never treated as proof of successful delivery;
   * it only unlocks the agreed resolution action.
   *
   * Fails closed with a {@link PactumSettlementError} (code
   * `UNSUPPORTED_CONTRACT_CAPABILITY`) when the deployed contract does not
   * expose the review-expiry view.
   */
  async getReviewExpiry(id: bigint): Promise<ReviewExpiry> {
    const stubPublicKey = this.opts.contract.address().toString();
    let val: Awaited<ReturnType<typeof queryContract>>;
    try {
      val = await queryContract(
        this.opts,
        stubPublicKey,
        OptionalPaymentExtensions.get_review_expiry(id),
      );
    } catch (err) {
      throw new PactumSettlementError(
        'UNSUPPORTED_CONTRACT_CAPABILITY',
        'PactumClient.getReviewExpiry: contract does not expose get_review_expiry.',
        { commitmentId: id.toString(), cause: err instanceof Error ? err.message : String(err) },
      );
    }
    const native = scValToNative(val) as
      { expiry?: bigint | number; expired?: boolean } | bigint | number;
    if (native == null) {
      throw new PactumSettlementError(
        'REVIEW_EXPIRY_UNAVAILABLE',
        'PactumClient.getReviewExpiry: contract returned no review expiry.',
        { commitmentId: id.toString() },
      );
    }
    const expiryAt =
      typeof native === 'object' && 'expiry' in native
        ? BigInt(native.expiry ?? 0)
        : BigInt(native as bigint | number);
    const expired =
      typeof native === 'object' && 'expired' in native
        ? Boolean(native.expired)
        : expiryAt > 0n && BigInt(Math.floor(Date.now() / 1000)) >= expiryAt;
    return { commitmentId: id, expiryAt, expired };
  }

  /**
   * Reads the resolution action agreed for buyer silence on a commitment.
   *
   * The action describes what happens when the review window lapses without a
   * buyer response. It never implies delivery was proven.
   */
  async getEscalationResolutionAction(id: bigint): Promise<EscalationResolutionAction> {
    const stubPublicKey = this.opts.contract.address().toString();
    let val: Awaited<ReturnType<typeof queryContract>>;
    try {
      val = await queryContract(
        this.opts,
        stubPublicKey,
        OptionalPaymentExtensions.get_escalation_resolution_action(id),
      );
    } catch (err) {
      throw new PactumSettlementError(
        'UNSUPPORTED_CONTRACT_CAPABILITY',
        'PactumClient.getEscalationResolutionAction: contract does not expose get_escalation_resolution_action.',
        { commitmentId: id.toString(), cause: err instanceof Error ? err.message : String(err) },
      );
    }
    const native = scValToNative(val);
    const action = typeof native === 'string' ? native : native == null ? '' : String(native);
    if (!action) {
      throw new PactumSettlementError(
        'ESCALATION_ACTION_UNAVAILABLE',
        'PactumClient.getEscalationResolutionAction: contract returned no resolution action.',
        { commitmentId: id.toString() },
      );
    }
    return {
      commitmentId: id,
      action: action as EscalationResolutionAction['action'],
      treatsSilenceAsDelivery: false,
    };
  }

  /**
   * Triggers the agreed buyer-silence escalation action for a commitment.
   *
   * Preconditions are checked before submission: the review window must have
   * expired and the agreed action must be readable. Silence is never converted
   * into proof of successful delivery; the resulting outcome is whatever the
   * agreed resolution action specifies.
   *
   * @returns The transaction hash.
   */
  async triggerBuyerSilenceEscalation(params: {
    id: bigint;
    caller: string;
    callerSecret: string;
  }): Promise<string> {
    const keypair = Keypair.fromSecret(params.callerSecret);
    if (keypair.publicKey() !== params.caller) {
      throw new PactumSettlementError(
        'CALLER_SECRET_MISMATCH',
        'PactumClient.triggerBuyerSilenceEscalation: callerSecret does not match caller address.',
        { commitmentId: params.id.toString() },
      );
    }

    const expiry = await this.getReviewExpiry(params.id);
    if (!expiry.expired) {
      throw new PactumSettlementError(
        'REVIEW_WINDOW_NOT_EXPIRED',
        'PactumClient.triggerBuyerSilenceEscalation: buyer review window has not expired.',
        { commitmentId: params.id.toString(), expiryAt: expiry.expiryAt.toString() },
      );
    }

    const resolution = await this.getEscalationResolutionAction(params.id);
    if (resolution.treatsSilenceAsDelivery) {
      throw new PactumSettlementError(
        'SILENCE_AS_DELIVERY_FORBIDDEN',
        'PactumClient.triggerBuyerSilenceEscalation: refusing to treat silence as delivery proof.',
        { commitmentId: params.id.toString() },
      );
    }

    return invokeContract(
      this.opts,
      params.callerSecret,
      OptionalPaymentExtensions.escalate_buyer_silence(params.caller, params.id),
    );
  }

  // ─── Token restrictions & failed recipients (PACT-042) ─────────────────────

  /**
   * Classifies a token-restriction or failed-recipient failure from a
   * simulation or settlement error.
   *
   * Returns a structured, non-sensitive diagnostic. Never throws for
   * unrecognized errors: they are classified as `UNKNOWN_SETTLEMENT_FAILURE`
   * so callers can fail closed.
   */
  classifySettlementFailure(error: unknown): SettlementDiagnostic {
    return classifySettlementFailure(error);
  }

  /**
   * Surfaces classified token-restriction / failed-recipient diagnostics for a
   * commitment by simulating the settlement path.
   *
   * Fails closed on unsupported network/asset configurations.
   */
  async diagnoseSettlement(params: {
    id: bigint;
    caller: string;
    asset?: string;
  }): Promise<SettlementDiagnostic> {
    const stubPublicKey = this.opts.contract.address().toString();
    try {
      await queryContract(
        this.opts,
        stubPublicKey,
        RegistryBindings.get_commitment({ id: params.id }),
      );
    } catch (err) {
      return classifySettlementFailure(err);
    }
    if (params.asset !== undefined && !/^[A-Z0-9]{1,12}$/.test(params.asset)) {
      return {
        code: 'UNSUPPORTED_ASSET',
        recoverable: false,
        requiresRevalidation: true,
        message: 'Unsupported asset identifier.',
      };
    }
    return {
      code: 'REVALIDATION_UNAVAILABLE',
      recoverable: false,
      requiresRevalidation: true,
      message: 'Settlement preconditions cannot be verified by this client.',
    };
  }

  /**
   * Revalidates a commitment before retrying a failed settlement.
   *
   * Preserves funds: no transfer is attempted here. Returns whether the
   * commitment is safe to retry and the classified diagnostic if not.
   */
  async revalidateBeforeRetry(params: {
    id: bigint;
    caller: string;
    asset?: string;
  }): Promise<SettlementRevalidationResult> {
    const diagnostic = await this.diagnoseSettlement(params);
    const failure: TokenRestrictionFailure | null =
      diagnostic.code === 'NO_FAILURE_DETECTED' ? null : diagnostic;
    return {
      commitmentId: params.id,
      canRetry: failure === null,
      diagnostic: failure,
    };
  }

  // ─── Type re-exports for convenience ────────────────────────────────────────

  /** CommitmentStatus enum values, accessible as PactumClient.Status. */
  static readonly Status = {
    Pending: 0 as CommitmentStatus,
    Fulfilled: 1 as CommitmentStatus,
    Late: 2 as CommitmentStatus,
    Breached: 3 as CommitmentStatus,
    Disputed: 4 as CommitmentStatus,
  } as const;
}
