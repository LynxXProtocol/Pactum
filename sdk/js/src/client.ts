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
import { Contract, Keypair, rpc, scValToNative } from '@stellar/stellar-sdk';
import { DEFAULT_CONTRACT_ID, resolveNetwork } from './networks';
import { invokeContract, queryContract, type TxOptions } from './transaction';
import {
  encodeAddress,
  encodeAddressVec,
  encodeBytes32,
  encodeCommitmentStatus,
  encodeOptionAddress,
  encodeOptionU32,
  encodeU32,
  encodeU64,
  decodeCommitment,
  decodeReputation,
} from './xdr';
import type {
  AttestParams,
  Commitment,
  CommitmentStatus,
  CreateCommitmentParams,
  DisputeParams,
  PactumClientConfig,
  Reputation,
  ResolveDisputeParams,
  ResolvePayoutAllocationParams,
  ValidatedAllocation,
} from './types';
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

    const contractId = config?.contractId ?? DEFAULT_CONTRACT_ID;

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

    const txHash = await invokeContract(this.opts, params.issuerSecret, 'create_commitment', [
      encodeAddress(params.issuer),
      encodeAddress(params.counterparty),
      encodeBytes32(params.termsHash),
      encodeU64(params.dueAt),
      encodeAddress(resolverAddress),
      encodeOptionAddress(params.oracle),
      encodeOptionU32(params.schemaId),
      encodeAddressVec(attestors),
      encodeU32(threshold),
    ]);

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
    return invokeContract(this.opts, params.callerSecret, 'attest', [
      encodeAddress(params.caller),
      encodeU64(params.id),
      encodeCommitmentStatus(params.outcome),
    ]);
  }

  /**
   * Raises a dispute on an attested commitment within the 7-day dispute window.
   *
   * @returns The transaction hash.
   */
  async dispute(params: DisputeParams): Promise<string> {
    return invokeContract(this.opts, params.callerSecret, 'dispute', [
      encodeAddress(params.caller),
      encodeU64(params.id),
    ]);
  }

  /**
   * Resolves a disputed commitment to a final outcome (arbitrator only).
   *
   * @returns The transaction hash.
   */
  async resolveDispute(params: ResolveDisputeParams): Promise<string> {
    return invokeContract(this.opts, params.arbitratorSecret, 'resolve_dispute', [
      encodeAddress(params.arbitrator),
      encodeU64(params.id),
      encodeCommitmentStatus(params.finalOutcome),
    ]);
  }

  /**
   * Validates resolver identity, participant-only recipients, fixed fee, and
   * exact sum of buyer/seller allocations against the escrowed amount (#487).
   */
  validateResolverAllocation(
    params: ResolvePayoutAllocationParams,
    expectedResolver?: string,
  ): ValidatedAllocation {
    if (
      params.arbitrator === params.expectedSeller ||
      params.arbitrator === params.expectedBuyer
    ) {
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
    const allocation = this.validateResolverAllocation(params, commitment.resolverAddress);
    const txHash = await this.resolveDispute({
      arbitrator: params.arbitrator,
      arbitratorSecret: params.arbitratorSecret,
      id: params.id,
      finalOutcome: params.finalOutcome,
    });
    return { txHash, allocation };
  }

  // ─── Read methods ───────────────────────────────────────────────────────────

  /**
   * Retrieves a commitment by its unique ID.
   */
  async getCommitment(id: bigint): Promise<Commitment> {
    const stubPublicKey = this.opts.contract.address().toString();
    const val = await queryContract(this.opts, stubPublicKey, 'get_commitment', [encodeU64(id)]);
    return decodeCommitment(val);
  }

  /**
   * Returns true if the commitment is still Pending and its due date has passed.
   */
  async isOverdue(id: bigint): Promise<boolean> {
    const stubPublicKey = this.opts.contract.address().toString();
    const val = await queryContract(this.opts, stubPublicKey, 'is_overdue', [encodeU64(id)]);
    return Boolean(scValToNative(val));
  }

  /**
   * Retrieves the aggregate reputation for a given address.
   */
  async getReputation(address: string): Promise<Reputation> {
    const stubPublicKey = this.opts.contract.address().toString();
    const val = await queryContract(this.opts, stubPublicKey, 'get_reputation', [
      encodeAddress(address),
    ]);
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
    const val = await queryContract(this.opts, stubPublicKey, 'get_arbitrator', []);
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
    const val = await queryContract(this.opts, stubPublicKey, 'get_arbitrators', []);
    return scValToNative(val) as string[];
  }

  /**
   * Retrieves the payment-backed reputation summary for an address (#490).
   */
  async getPaidReputation(address: string): Promise<Record<string, unknown>> {
    const stubPublicKey = this.opts.contract.address().toString();
    const val = await queryContract(this.opts, stubPublicKey, 'get_paid_reputation', [
      encodeAddress(address),
    ]);
    return scValToNative(val) as Record<string, unknown>;
  }

  /**
   * Retrieves the verified paid outcome record for a commitment, if finalized (#490).
   */
  async getPaidOutcome(id: bigint): Promise<Record<string, unknown> | null> {
    const stubPublicKey = this.opts.contract.address().toString();
    const val = await queryContract(this.opts, stubPublicKey, 'get_paid_outcome', [
      encodeU64(id),
    ]);
    const decoded = scValToNative(val);
    return (decoded as Record<string, unknown> | null) ?? null;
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
