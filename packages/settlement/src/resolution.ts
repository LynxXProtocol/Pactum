/**
 * Resolver payout and refund allocation (issue #487).
 *
 * Executes a disclosed resolution without arbitrary diversion:
 * - Enforces resolver identity against the pact's designated resolver (never a party).
 * - Restricts payout, refund, and fee recipients to the agreed buyer, seller,
 *   and configured fee recipient.
 * - Validates `sellerAmount + buyerAmount + fixedFee === pact.amount` and exact
 *   fixed-fee matching.
 * - Supports idempotent replay, conflict detection, and mutual cancellation.
 */
import { canonicalJson, digestCanonical, isHexDigest } from './canonical.js';
import { fail } from './errors.js';
import {
  assertSupportedAsset,
  assertSupportedNetwork,
  resolveAcceptedPolicy,
} from './guards.js';
import type { Clock, PactReader, PactSnapshot, PolicyReader } from './types.js';

export type ResolutionOutcomeKind = 'paid' | 'refunded' | 'split_resolved' | 'cancelled';

export interface ResolutionPactSnapshot extends PactSnapshot {
  readonly resolverAddress?: string;
  readonly feeRecipient?: string | null;
  readonly fixedFee?: bigint;
}

export interface ResolutionAllocation {
  readonly pactId: string;
  readonly escrowAddress: string;
  readonly resolver: string;
  readonly seller: string;
  readonly buyer: string;
  readonly sellerAmount: bigint;
  readonly buyerAmount: bigint;
  readonly fixedFee: bigint;
  readonly feeRecipient: string | null;
  readonly totalAmount: bigint;
  readonly outcomeKind: ResolutionOutcomeKind;
  readonly reasonDigest: string;
  readonly resolutionDigest: string;
  readonly idempotencyKey: string;
  readonly resolvedAt: number;
  readonly status: 'allocated' | 'executed';
}

export interface ExecuteResolutionInput {
  readonly pactId: string;
  readonly caller: string;
  readonly expectedResolver?: string;
  readonly sellerRecipient: string;
  readonly buyerRecipient: string;
  readonly sellerAmount: bigint;
  readonly buyerAmount: bigint;
  readonly fixedFee: bigint;
  readonly expectedFixedFee?: bigint;
  readonly feeRecipient?: string | null;
  readonly expectedFeeRecipient?: string | null;
  readonly reasonDigest: string;
  readonly idempotencyKey: string;
  /** Default `true`: requires `pact.lifecycle === 'frozen'` (open dispute). */
  readonly requireFrozen?: boolean;
}

export interface MutualCancelInput {
  readonly pactId: string;
  readonly buyer: string;
  readonly seller: string;
  readonly buyerApproved: boolean;
  readonly sellerApproved: boolean;
  readonly reasonDigest: string;
  readonly idempotencyKey: string;
}

export interface ExecuteResolutionResult {
  readonly allocation: ResolutionAllocation;
  readonly duplicate: boolean;
}

export type ResolutionEvent =
  | {
      readonly type: 'resolution.allocated';
      readonly pactId: string;
      readonly resolutionDigest: string;
      readonly outcomeKind: ResolutionOutcomeKind;
      readonly sellerAmount: bigint;
      readonly buyerAmount: bigint;
      readonly fixedFee: bigint;
      readonly resolvedAt: number;
    }
  | {
      readonly type: 'resolution.duplicate';
      readonly pactId: string;
      readonly resolutionDigest: string;
      readonly idempotencyKey: string;
    }
  | {
      readonly type: 'resolution.executed';
      readonly pactId: string;
      readonly resolutionDigest: string;
      readonly executedAt: number;
    };

export interface ResolverAllocatorDeps {
  readonly pacts: PactReader;
  readonly policies: PolicyReader;
  readonly clock: Clock;
  readonly onEvent?: (event: ResolutionEvent) => void;
}

interface IdempotencyRecord {
  readonly fingerprint: string;
  readonly allocation: ResolutionAllocation;
}

/**
 * Pure, deterministic resolver payout and refund allocator.
 */
export class ResolverAllocator {
  private readonly pacts: PactReader;
  private readonly policies: PolicyReader;
  private readonly clock: Clock;
  private readonly onEvent?: (event: ResolutionEvent) => void;

  private readonly allocationsByPact = new Map<string, ResolutionAllocation>();
  private readonly idempotencyByPact = new Map<string, Map<string, IdempotencyRecord>>();

  constructor(deps: ResolverAllocatorDeps) {
    this.pacts = deps.pacts;
    this.policies = deps.policies;
    this.clock = deps.clock;
    this.onEvent = deps.onEvent;
  }

  /**
   * Validates and records a disclosed resolver payout and refund allocation.
   * Replaying the exact same `idempotencyKey` and payload returns `duplicate: true`.
   */
  resolve(input: ExecuteResolutionInput): ExecuteResolutionResult {
    const key = input.idempotencyKey.trim();
    if (!key) {
      fail('INVALID_REQUEST', 'idempotencyKey must be a non-empty string.', {
        pactId: input.pactId,
      });
    }

    const fingerprint = canonicalJson({
      kind: 'resolve',
      pactId: input.pactId,
      caller: input.caller,
      sellerRecipient: input.sellerRecipient,
      buyerRecipient: input.buyerRecipient,
      sellerAmount: input.sellerAmount,
      buyerAmount: input.buyerAmount,
      fixedFee: input.fixedFee,
      feeRecipient: input.feeRecipient ?? null,
      reasonDigest: input.reasonDigest,
    });

    const existingIdem = this.idempotencyByPact.get(input.pactId)?.get(key);
    if (existingIdem) {
      if (existingIdem.fingerprint !== fingerprint) {
        fail(
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency key was already used with a different resolution payload.',
          { pactId: input.pactId, idempotencyKey: key },
        );
      }
      const latest = this.allocationsByPact.get(input.pactId) ?? existingIdem.allocation;
      this.onEvent?.({
        type: 'resolution.duplicate',
        pactId: input.pactId,
        resolutionDigest: latest.resolutionDigest,
        idempotencyKey: key,
      });
      return Object.freeze({ allocation: latest, duplicate: true });
    }

    const pact = this.loadAndValidatePact(input.pactId, input.requireFrozen ?? true);

    const resolvedExpectedResolver = input.expectedResolver ?? pact.resolverAddress;
    if (!resolvedExpectedResolver) {
      fail('RESOLVER_ROLE_REQUIRED', 'No authorized resolver is configured for this pact.', {
        pactId: input.pactId,
      });
    }
    if (
      input.caller !== resolvedExpectedResolver ||
      input.caller === pact.buyer ||
      input.caller === pact.seller
    ) {
      fail(
        'RESOLVER_ROLE_REQUIRED',
        'Caller is not the authorized independent resolver for this pact.',
        { pactId: input.pactId },
      );
    }
    if (pact.resolverAddress && input.expectedResolver && pact.resolverAddress !== input.expectedResolver) {
      fail('RESOLVER_ROLE_REQUIRED', 'Resolver configuration mismatch.', { pactId: input.pactId });
    }

    if (input.sellerRecipient !== pact.seller) {
      fail(
        'RECIPIENT_MISMATCH',
        'Seller payout recipient must match the agreed pact seller.',
        { pactId: input.pactId },
      );
    }
    if (input.buyerRecipient !== pact.buyer) {
      fail(
        'RECIPIENT_MISMATCH',
        'Buyer refund recipient must match the agreed pact buyer.',
        { pactId: input.pactId },
      );
    }

    const expectedFee = input.expectedFixedFee ?? pact.fixedFee ?? 0n;
    const expectedFeeRecipient =
      input.expectedFeeRecipient !== undefined
        ? input.expectedFeeRecipient
        : (pact.feeRecipient ?? null);
    const feeRecipient = input.feeRecipient ?? null;

    if (input.fixedFee < 0n || input.sellerAmount < 0n || input.buyerAmount < 0n) {
      fail('ALLOCATION_SUM_MISMATCH', 'Allocation amounts and fixed fees must be non-negative.', {
        pactId: input.pactId,
      });
    }
    if (input.fixedFee !== expectedFee) {
      fail('ALLOCATION_SUM_MISMATCH', 'Fixed fee does not match the accepted fee schedule.', {
        pactId: input.pactId,
      });
    }
    if (input.fixedFee > 0n) {
      if (!feeRecipient) {
        fail('RECIPIENT_MISMATCH', 'A fee recipient is required when fixedFee > 0.', {
          pactId: input.pactId,
        });
      }
      if (expectedFeeRecipient !== null && feeRecipient !== expectedFeeRecipient) {
        fail(
          'RECIPIENT_MISMATCH',
          'Fee recipient must match the agreed fee recipient.',
          { pactId: input.pactId },
        );
      }
    }

    const sum = input.sellerAmount + input.buyerAmount + input.fixedFee;
    if (sum !== pact.amount) {
      fail(
        'ALLOCATION_SUM_MISMATCH',
        'Sum of seller payout, buyer refund, and fixed fee must equal the escrowed pact amount.',
        { pactId: input.pactId },
      );
    }

    if (!isHexDigest(input.reasonDigest)) {
      fail('DIGEST_MISMATCH', 'reasonDigest must be a 64-character lowercase hex SHA-256 digest.', {
        pactId: input.pactId,
      });
    }

    if (this.allocationsByPact.has(input.pactId)) {
      fail('RESOLUTION_CONFLICT', 'A resolution allocation has already been recorded for this pact.', {
        pactId: input.pactId,
      });
    }

    const outcomeKind: ResolutionOutcomeKind =
      input.sellerAmount > 0n && input.buyerAmount > 0n
        ? 'split_resolved'
        : input.sellerAmount > 0n
          ? 'paid'
          : 'refunded';

    const resolvedAt = this.clock.nowSeconds();
    const resolutionDigest = digestCanonical({
      pactId: pact.pactId,
      escrowAddress: pact.escrowAddress,
      resolver: input.caller,
      seller: pact.seller,
      buyer: pact.buyer,
      sellerAmount: input.sellerAmount,
      buyerAmount: input.buyerAmount,
      fixedFee: input.fixedFee,
      feeRecipient,
      totalAmount: pact.amount,
      outcomeKind,
      reasonDigest: input.reasonDigest,
    });

    const allocation: ResolutionAllocation = Object.freeze({
      pactId: pact.pactId,
      escrowAddress: pact.escrowAddress,
      resolver: input.caller,
      seller: pact.seller,
      buyer: pact.buyer,
      sellerAmount: input.sellerAmount,
      buyerAmount: input.buyerAmount,
      fixedFee: input.fixedFee,
      feeRecipient,
      totalAmount: pact.amount,
      outcomeKind,
      reasonDigest: input.reasonDigest,
      resolutionDigest,
      idempotencyKey: key,
      resolvedAt,
      status: 'allocated',
    });

    this.allocationsByPact.set(input.pactId, allocation);
    this.recordIdempotency(input.pactId, key, fingerprint, allocation);

    this.onEvent?.({
      type: 'resolution.allocated',
      pactId: pact.pactId,
      resolutionDigest,
      outcomeKind,
      sellerAmount: input.sellerAmount,
      buyerAmount: input.buyerAmount,
      fixedFee: input.fixedFee,
      resolvedAt,
    });

    return Object.freeze({ allocation, duplicate: false });
  }

  /**
   * Executes a mutual cancellation agreed to by both buyer and seller before settlement,
   * returning 100% of escrowed funds to the buyer with zero fee.
   */
  mutualCancel(input: MutualCancelInput): ExecuteResolutionResult {
    const key = input.idempotencyKey.trim();
    if (!key) {
      fail('INVALID_REQUEST', 'idempotencyKey must be a non-empty string.', {
        pactId: input.pactId,
      });
    }

    const fingerprint = canonicalJson({
      kind: 'mutual_cancel',
      pactId: input.pactId,
      buyer: input.buyer,
      seller: input.seller,
      reasonDigest: input.reasonDigest,
    });

    const existingIdem = this.idempotencyByPact.get(input.pactId)?.get(key);
    if (existingIdem) {
      if (existingIdem.fingerprint !== fingerprint) {
        fail(
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency key was already used with a different cancellation payload.',
          { pactId: input.pactId, idempotencyKey: key },
        );
      }
      const latest = this.allocationsByPact.get(input.pactId) ?? existingIdem.allocation;
      return Object.freeze({ allocation: latest, duplicate: true });
    }

    const pact = this.loadAndValidatePact(input.pactId, false);
    if (input.buyer !== pact.buyer || input.seller !== pact.seller) {
      fail('RECIPIENT_MISMATCH', 'Mutual cancellation participants must match the pact buyer and seller.', {
        pactId: input.pactId,
      });
    }
    if (!input.buyerApproved || !input.sellerApproved) {
      fail('CANCELLATION_NOT_MUTUAL', 'Both buyer and seller approvals are required for mutual cancellation.', {
        pactId: input.pactId,
      });
    }
    if (!isHexDigest(input.reasonDigest)) {
      fail('DIGEST_MISMATCH', 'reasonDigest must be a 64-character lowercase hex SHA-256 digest.', {
        pactId: input.pactId,
      });
    }
    if (this.allocationsByPact.has(input.pactId)) {
      fail('RESOLUTION_CONFLICT', 'A resolution or cancellation has already been recorded for this pact.', {
        pactId: input.pactId,
      });
    }

    const resolvedAt = this.clock.nowSeconds();
    const resolutionDigest = digestCanonical({
      pactId: pact.pactId,
      escrowAddress: pact.escrowAddress,
      resolver: 'mutual',
      seller: pact.seller,
      buyer: pact.buyer,
      sellerAmount: 0n,
      buyerAmount: pact.amount,
      fixedFee: 0n,
      feeRecipient: null,
      totalAmount: pact.amount,
      outcomeKind: 'cancelled',
      reasonDigest: input.reasonDigest,
    });

    const allocation: ResolutionAllocation = Object.freeze({
      pactId: pact.pactId,
      escrowAddress: pact.escrowAddress,
      resolver: 'mutual',
      seller: pact.seller,
      buyer: pact.buyer,
      sellerAmount: 0n,
      buyerAmount: pact.amount,
      fixedFee: 0n,
      feeRecipient: null,
      totalAmount: pact.amount,
      outcomeKind: 'cancelled',
      reasonDigest: input.reasonDigest,
      resolutionDigest,
      idempotencyKey: key,
      resolvedAt,
      status: 'allocated',
    });

    this.allocationsByPact.set(input.pactId, allocation);
    this.recordIdempotency(input.pactId, key, fingerprint, allocation);

    this.onEvent?.({
      type: 'resolution.allocated',
      pactId: pact.pactId,
      resolutionDigest,
      outcomeKind: 'cancelled',
      sellerAmount: 0n,
      buyerAmount: pact.amount,
      fixedFee: 0n,
      resolvedAt,
    });

    return Object.freeze({ allocation, duplicate: false });
  }

  /** Transitions an allocated resolution to `'executed'` idempotently. */
  markExecuted(pactId: string): ResolutionAllocation {
    const existing = this.allocationsByPact.get(pactId);
    if (!existing) {
      fail('PACT_NOT_FOUND', `No resolution allocation recorded for pact ${pactId}.`, { pactId });
    }
    if (existing.status === 'executed') {
      return existing;
    }
    const updated: ResolutionAllocation = Object.freeze({
      ...existing,
      status: 'executed',
    });
    this.allocationsByPact.set(pactId, updated);
    this.onEvent?.({
      type: 'resolution.executed',
      pactId,
      resolutionDigest: updated.resolutionDigest,
      executedAt: this.clock.nowSeconds(),
    });
    return updated;
  }

  getResolution(pactId: string): ResolutionAllocation | null {
    return this.allocationsByPact.get(pactId) ?? null;
  }

  private loadAndValidatePact(pactId: string, requireFrozen: boolean): ResolutionPactSnapshot {
    const pact = this.pacts.get(pactId) as ResolutionPactSnapshot | undefined;
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${pactId} was not found.`, { pactId });
    }
    const policy = resolveAcceptedPolicy(pact, this.policies);
    assertSupportedNetwork(pact, policy);
    assertSupportedAsset(pact, policy);

    if (pact.fundingState === 'released' || pact.fundingState === 'refunded' || pact.fundingState === 'cancelled') {
      fail('PACT_ALREADY_SETTLED', `Pact ${pactId} is already in terminal funding state ${pact.fundingState}.`, {
        pactId,
        fundingState: pact.fundingState,
      });
    }
    if (pact.fundingState !== 'funded') {
      fail('PACT_NOT_FUNDED', `Pact ${pactId} is not funded (current: ${pact.fundingState}).`, {
        pactId,
        fundingState: pact.fundingState,
      });
    }
    if (pact.lifecycle === 'closed') {
      fail('PACT_ALREADY_SETTLED', `Pact ${pactId} lifecycle is closed.`, { pactId });
    }
    if (requireFrozen && pact.lifecycle !== 'frozen') {
      fail('PACT_NOT_FROZEN', `Pact ${pactId} must be frozen under an open dispute before resolver allocation.`, {
        pactId,
        lifecycle: pact.lifecycle,
      });
    }
    if (!requireFrozen && pact.lifecycle === 'frozen') {
      fail('PACT_FROZEN', `Pact ${pactId} is frozen under an active dispute.`, { pactId });
    }
    return pact;
  }

  private recordIdempotency(
    pactId: string,
    key: string,
    fingerprint: string,
    allocation: ResolutionAllocation,
  ): void {
    let map = this.idempotencyByPact.get(pactId);
    if (!map) {
      map = new Map();
      this.idempotencyByPact.set(pactId, map);
    }
    map.set(key, { fingerprint, allocation });
  }
}
