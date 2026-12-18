/**
 * Mutual cancellation and full-refund flow (issue #485).
 *
 * Enforces two-party consent bound to exact current pact state and refund
 * destination, and prevents mutual cancellation from racing with an approved
 * or in-flight settlement release:
 *
 * 1. Both buyer and seller must explicitly consent to the same `stateDigest`
 *    (covering pact terms, escrow, amount, funding state, lifecycle, policy,
 *    and latest delivery revision) and the exact agreed `refundDestination`
 *    (which must match `pact.buyer`).
 * 2. If delivery, terms, or lifecycle state changes after one party consents,
 *    the stale consent is rejected with `CANCELLATION_STATE_MISMATCH`.
 * 3. If a release authorization, reservation, or confirmed settlement already
 *    exists, cancellation is rejected with `SETTLEMENT_ALREADY_APPROVED` or
 *    `RELEASE_IN_PROGRESS`. Conversely, once mutual cancellation is consented
 *    or reserved, `ReleaseAuthorizer` blocks any competing release.
 */
import { canonicalJson, digestCanonical, isHexDigest } from './canonical.js';
import { fail, isSettlementError } from './errors.js';
import {
  assertFundedAndOpen,
  assertSupportedAsset,
  assertSupportedNetwork,
  resolveAcceptedPolicy,
} from './guards.js';
import { assertNoSecretMaterial, isValidAccountAddress, isValidEscrowAddress } from './strkey.js';
import {
  assetKey,
  type Clock,
  type DeliveryRevision,
  type Network,
  type PactReader,
  type PactSnapshot,
  type PolicyReader,
} from './types.js';

export type CancelPartyRole = 'buyer' | 'seller';

export type CancellationStatus = 'none' | 'consented' | 'reserved' | 'refunded' | 'failed';

export interface CancellationDeliveryReader {
  latestRevision(pactId: string): DeliveryRevision | null;
}

export interface ReleaseLockSnapshot {
  readonly pactId: string;
  readonly hasActiveAuthorization?: boolean;
  readonly hasActiveReservation?: boolean;
  readonly hasConfirmedRelease?: boolean;
  readonly status?: string;
}

export interface ReleaseLockReader {
  getReleaseState(pactId: string): ReleaseLockSnapshot | null | undefined;
}

export interface CancellationSnapshot {
  readonly pactId: string;
  readonly status: CancellationStatus;
  readonly stateDigest: string | null;
  readonly refundDestination: string | null;
  readonly updatedAt: number | null;
}

export interface CancellationStateReader {
  getCancellationState(pactId: string): CancellationSnapshot | undefined;
}

export interface RefundProviderRequest {
  readonly pactId: string;
  readonly network: Network;
  readonly escrowAddress: string;
  readonly refundDestination: string;
  readonly assetCode: string;
  readonly assetIssuer: string | null;
  readonly amount: bigint;
  readonly stateDigest: string;
  readonly cancellationDigest: string;
  readonly idempotencyKey: string;
}

export interface RefundProviderResult {
  readonly status: 'refunded' | 'pending' | 'failed';
  readonly txHash?: string;
  readonly detail?: string;
}

export interface RefundProvider {
  refund(request: RefundProviderRequest): Promise<RefundProviderResult>;
  getRefundStatus?(pactId: string, cancellationDigest: string): Promise<RefundProviderResult>;
}

export interface MutualCancelConsent {
  readonly pactId: string;
  readonly actor: string;
  readonly role: CancelPartyRole;
  readonly stateDigest: string;
  readonly termsDigest: string;
  readonly escrowAddress: string;
  readonly refundDestination: string;
  readonly amount: bigint;
  readonly reasonDigest: string;
  readonly consentedAt: number;
  readonly expiresAt: number | null;
  readonly idempotencyKey: string;
}

export interface RecordCancelConsentInput {
  readonly pactId: string;
  readonly actor: string;
  readonly role: CancelPartyRole;
  readonly stateDigest: string;
  readonly termsDigest: string;
  readonly escrowAddress: string;
  readonly refundDestination: string;
  readonly amount: bigint;
  readonly reasonDigest: string;
  readonly expiresAt?: number;
  readonly idempotencyKey: string;
}

export interface RecordCancelConsentResult {
  readonly consent: MutualCancelConsent;
  readonly duplicate: boolean;
  readonly mutualReady: boolean;
}

export interface MutualCancellationRecord {
  readonly pactId: string;
  readonly escrowAddress: string;
  readonly buyer: string;
  readonly seller: string;
  readonly refundDestination: string;
  readonly buyerAmount: bigint;
  readonly sellerAmount: bigint;
  readonly fixedFee: bigint;
  readonly stateDigest: string;
  readonly reasonDigest: string;
  readonly cancellationDigest: string;
  readonly status: 'reserved' | 'refunded' | 'failed';
  readonly txHash: string | null;
  readonly idempotencyKey: string;
  readonly reservedAt: number;
  readonly refundedAt: number | null;
}

export interface ExecuteMutualCancellationInput {
  readonly pactId: string;
  readonly caller: string;
  readonly stateDigest: string;
  readonly refundDestination: string;
  readonly reasonDigest: string;
  readonly idempotencyKey: string;
}

export interface ExecuteMutualCancellationResult {
  readonly cancellation: MutualCancellationRecord;
  readonly duplicate: boolean;
}

export type CancellationEvent =
  | {
      readonly type: 'cancellation.consented';
      readonly pactId: string;
      readonly role: CancelPartyRole;
      readonly stateDigest: string;
      readonly consentedAt: number;
    }
  | {
      readonly type: 'cancellation.reserved';
      readonly pactId: string;
      readonly cancellationDigest: string;
      readonly refundDestination: string;
      readonly amount: bigint;
      readonly reservedAt: number;
    }
  | {
      readonly type: 'cancellation.refunded';
      readonly pactId: string;
      readonly cancellationDigest: string;
      readonly refundDestination: string;
      readonly amount: bigint;
      readonly txHash: string | null;
      readonly refundedAt: number;
    }
  | {
      readonly type: 'cancellation.duplicate';
      readonly pactId: string;
      readonly cancellationDigest: string;
      readonly idempotencyKey: string;
    };

export interface MutualCancellationDeps {
  readonly pacts: PactReader;
  readonly policies: PolicyReader;
  readonly clock: Clock;
  readonly delivery?: CancellationDeliveryReader;
  readonly releaseLock?: ReleaseLockReader;
  readonly refundProvider?: RefundProvider;
  readonly onEvent?: (event: CancellationEvent) => void;
}

/**
 * Computes the canonical digest binding mutual cancellation consent to the
 * pact's current state and refund destination.
 */
export function computeCancellationStateDigest(
  pact: PactSnapshot,
  delivery?: CancellationDeliveryReader,
): string {
  const latest = delivery?.latestRevision(pact.pactId) ?? null;
  return digestCanonical({
    pactId: pact.pactId,
    network: pact.network,
    escrowAddress: pact.escrowAddress,
    asset: assetKey(pact.asset),
    amount: pact.amount,
    termsDigest: pact.termsDigest,
    fundingState: pact.fundingState,
    lifecycle: pact.lifecycle,
    acceptedPolicyId: pact.acceptedPolicyId,
    acceptedPolicyVersion: pact.acceptedPolicyVersion,
    latestRevision: latest ? latest.revision : 0,
    latestContentDigest: latest ? latest.contentDigest : null,
    refundDestination: pact.buyer,
  });
}

interface ConsentIdempotencyEntry {
  readonly fingerprint: string;
  readonly consent: MutualCancelConsent;
}

interface ExecutionIdempotencyEntry {
  readonly fingerprint: string;
  readonly record: MutualCancellationRecord;
}

/**
 * Coordinates two-party mutual cancellation and full-refund execution.
 */
export class MutualCancellationCoordinator implements CancellationStateReader {
  private readonly pacts: PactReader;
  private readonly policies: PolicyReader;
  private readonly clock: Clock;
  private readonly delivery?: CancellationDeliveryReader;
  private readonly releaseLock?: ReleaseLockReader;
  private readonly refundProvider?: RefundProvider;
  private readonly onEvent?: (event: CancellationEvent) => void;

  private readonly consentsByPact = new Map<
    string,
    { buyer?: MutualCancelConsent; seller?: MutualCancelConsent }
  >();
  private readonly consentIdempotency = new Map<string, Map<string, ConsentIdempotencyEntry>>();
  private readonly cancellationsByPact = new Map<string, MutualCancellationRecord>();
  private readonly executionIdempotency = new Map<
    string,
    Map<string, ExecutionIdempotencyEntry>
  >();

  constructor(deps: MutualCancellationDeps) {
    this.pacts = deps.pacts;
    this.policies = deps.policies;
    this.clock = deps.clock;
    this.delivery = deps.delivery;
    this.releaseLock = deps.releaseLock;
    this.refundProvider = deps.refundProvider;
    this.onEvent = deps.onEvent;
  }

  getCurrentStateDigest(pactId: string): string {
    const pact = this.loadOpenFundedPact(pactId);
    return computeCancellationStateDigest(pact, this.delivery);
  }

  getCancellationState(pactId: string): CancellationSnapshot | undefined {
    const record = this.cancellationsByPact.get(pactId);
    if (record) {
      return Object.freeze({
        pactId,
        status: record.status,
        stateDigest: record.stateDigest,
        refundDestination: record.refundDestination,
        updatedAt: record.refundedAt ?? record.reservedAt,
      });
    }
    const consents = this.consentsByPact.get(pactId);
    if (consents && (consents.buyer || consents.seller)) {
      const latest = consents.buyer ?? consents.seller!;
      return Object.freeze({
        pactId,
        status: 'consented',
        stateDigest: latest.stateDigest,
        refundDestination: latest.refundDestination,
        updatedAt: latest.consentedAt,
      });
    }
    return undefined;
  }

  getCancellationRecord(pactId: string): MutualCancellationRecord | null {
    return this.cancellationsByPact.get(pactId) ?? null;
  }

  /**
   * Records one party's explicit cancellation consent bound to current state
   * and refund destination.
   */
  recordConsent(input: RecordCancelConsentInput): RecordCancelConsentResult {
    assertNoSecretMaterial(input, 'recordConsent input');
    const key = input.idempotencyKey.trim();
    if (!key) {
      fail('INVALID_REQUEST', 'idempotencyKey must be a non-empty string.', {
        pactId: input.pactId,
      });
    }

    const fingerprint = canonicalJson({
      kind: 'cancel_consent',
      pactId: input.pactId,
      actor: input.actor,
      role: input.role,
      stateDigest: input.stateDigest,
      termsDigest: input.termsDigest,
      escrowAddress: input.escrowAddress,
      refundDestination: input.refundDestination,
      amount: input.amount,
      reasonDigest: input.reasonDigest,
      expiresAt: input.expiresAt ?? null,
    });

    const idemScope = `${input.pactId}:${input.role}:${input.actor}`;
    const existingIdem = this.consentIdempotency.get(idemScope)?.get(key);
    if (existingIdem) {
      if (existingIdem.fingerprint !== fingerprint) {
        fail(
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency key was already used with a different cancellation consent payload.',
          { pactId: input.pactId, idempotencyKey: key },
        );
      }
      const pair = this.consentsByPact.get(input.pactId);
      const mutualReady = Boolean(
        pair?.buyer &&
          pair?.seller &&
          pair.buyer.stateDigest === pair.seller.stateDigest &&
          pair.buyer.refundDestination === pair.seller.refundDestination,
      );
      return Object.freeze({
        consent: existingIdem.consent,
        duplicate: true,
        mutualReady,
      });
    }

    const pact = this.loadOpenFundedPact(input.pactId);
    this.assertNoCompetingRelease(pact.pactId);

    if (input.role === 'buyer' && input.actor !== pact.buyer) {
      fail('BUYER_ROLE_REQUIRED', `Actor ${input.actor} is not the pact buyer.`, {
        pactId: pact.pactId,
      });
    }
    if (input.role === 'seller' && input.actor !== pact.seller) {
      fail('SELLER_ROLE_REQUIRED', `Actor ${input.actor} is not the pact seller.`, {
        pactId: pact.pactId,
      });
    }

    if (
      !isValidAccountAddress(input.refundDestination) ||
      input.refundDestination !== pact.buyer
    ) {
      fail(
        'RECIPIENT_MISMATCH',
        'Mutual cancellation refundDestination must match the agreed pact buyer.',
        { pactId: pact.pactId },
      );
    }

    if (input.termsDigest !== pact.termsDigest) {
      fail('TERMS_MISMATCH', 'Consent termsDigest does not match accepted pact terms.', {
        pactId: pact.pactId,
      });
    }
    if (input.escrowAddress !== pact.escrowAddress) {
      fail('CONTRACT_MISMATCH', 'Consent escrowAddress does not match bound pact escrow.', {
        pactId: pact.pactId,
      });
    }
    if (input.amount !== pact.amount) {
      fail('AMOUNT_MISMATCH', 'Consent amount does not match funded pact amount.', {
        pactId: pact.pactId,
      });
    }
    if (!isHexDigest(input.reasonDigest)) {
      fail('DIGEST_MISMATCH', 'reasonDigest must be a 64-character lowercase hex SHA-256 digest.', {
        pactId: pact.pactId,
      });
    }

    const currentStateDigest = computeCancellationStateDigest(pact, this.delivery);
    if (input.stateDigest !== currentStateDigest) {
      fail(
        'CANCELLATION_STATE_MISMATCH',
        'Cancellation consent stateDigest does not match current pact state.',
        {
          pactId: pact.pactId,
          expectedStateDigest: currentStateDigest,
          receivedStateDigest: input.stateDigest,
        },
      );
    }

    const now = this.clock.nowSeconds();
    if (input.expiresAt !== undefined && (!Number.isFinite(input.expiresAt) || input.expiresAt <= now)) {
      fail('AUTHORIZATION_EXPIRED', 'Cancellation consent has already expired.', {
        pactId: pact.pactId,
      });
    }

    const consent: MutualCancelConsent = Object.freeze({
      pactId: pact.pactId,
      actor: input.actor,
      role: input.role,
      stateDigest: currentStateDigest,
      termsDigest: pact.termsDigest,
      escrowAddress: pact.escrowAddress,
      refundDestination: pact.buyer,
      amount: pact.amount,
      reasonDigest: input.reasonDigest,
      consentedAt: now,
      expiresAt: input.expiresAt ?? null,
      idempotencyKey: key,
    });

    const pair = this.consentsByPact.get(pact.pactId) ?? {};
    if (input.role === 'buyer') {
      pair.buyer = consent;
    } else {
      pair.seller = consent;
    }
    this.consentsByPact.set(pact.pactId, pair);

    let idemMap = this.consentIdempotency.get(idemScope);
    if (!idemMap) {
      idemMap = new Map();
      this.consentIdempotency.set(idemScope, idemMap);
    }
    idemMap.set(key, { fingerprint, consent });

    this.onEvent?.({
      type: 'cancellation.consented',
      pactId: pact.pactId,
      role: input.role,
      stateDigest: currentStateDigest,
      consentedAt: now,
    });

    const mutualReady = Boolean(
      pair.buyer &&
        pair.seller &&
        pair.buyer.stateDigest === currentStateDigest &&
        pair.seller.stateDigest === currentStateDigest &&
        pair.buyer.refundDestination === pair.seller.refundDestination,
    );

    return Object.freeze({ consent, duplicate: false, mutualReady });
  }

  /**
   * Executes a full refund once both buyer and seller have consented to the
   * exact current state and refund destination, and no settlement release is
   * active or confirmed.
   */
  async executeMutualCancellation(
    input: ExecuteMutualCancellationInput,
  ): Promise<ExecuteMutualCancellationResult> {
    assertNoSecretMaterial(input, 'executeMutualCancellation input');
    const key = input.idempotencyKey.trim();
    if (!key) {
      fail('INVALID_REQUEST', 'idempotencyKey must be a non-empty string.', {
        pactId: input.pactId,
      });
    }

    const fingerprint = canonicalJson({
      kind: 'execute_mutual_cancel',
      pactId: input.pactId,
      caller: input.caller,
      stateDigest: input.stateDigest,
      refundDestination: input.refundDestination,
      reasonDigest: input.reasonDigest,
    });

    const existingIdem = this.executionIdempotency.get(input.pactId)?.get(key);
    if (existingIdem) {
      if (existingIdem.fingerprint !== fingerprint) {
        fail(
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency key was already used with a different mutual cancellation payload.',
          { pactId: input.pactId, idempotencyKey: key },
        );
      }
      const latest = this.cancellationsByPact.get(input.pactId) ?? existingIdem.record;
      this.onEvent?.({
        type: 'cancellation.duplicate',
        pactId: input.pactId,
        cancellationDigest: latest.cancellationDigest,
        idempotencyKey: key,
      });
      return Object.freeze({ cancellation: latest, duplicate: true });
    }

    const pact = this.loadOpenFundedPact(input.pactId);
    if (input.caller !== pact.buyer && input.caller !== pact.seller) {
      fail(
        'PROVIDER_ROLE_MISMATCH',
        'Only the pact buyer or seller may execute mutual cancellation.',
        { pactId: pact.pactId },
      );
    }

    this.assertNoCompetingRelease(pact.pactId);

    const existingRecord = this.cancellationsByPact.get(pact.pactId);
    if (existingRecord && existingRecord.status !== 'failed') {
      fail(
        'CANCELLATION_IN_PROGRESS',
        `Mutual cancellation is already ${existingRecord.status} for pact ${pact.pactId}.`,
        { pactId: pact.pactId, status: existingRecord.status },
      );
    }

    if (
      !isValidAccountAddress(input.refundDestination) ||
      input.refundDestination !== pact.buyer
    ) {
      fail(
        'RECIPIENT_MISMATCH',
        'Mutual cancellation refundDestination must match the agreed pact buyer.',
        { pactId: pact.pactId },
      );
    }

    const currentStateDigest = computeCancellationStateDigest(pact, this.delivery);
    if (input.stateDigest !== currentStateDigest) {
      fail(
        'CANCELLATION_STATE_MISMATCH',
        'Current pact state changed; mutual cancellation stateDigest is stale.',
        {
          pactId: pact.pactId,
          expectedStateDigest: currentStateDigest,
          receivedStateDigest: input.stateDigest,
        },
      );
    }

    const pair = this.consentsByPact.get(pact.pactId);
    if (!pair?.buyer || !pair?.seller) {
      fail(
        'CANCELLATION_NOT_MUTUAL',
        'Both buyer and seller consents are required before executing mutual cancellation.',
        { pactId: pact.pactId },
      );
    }

    const now = this.clock.nowSeconds();
    for (const consent of [pair.buyer, pair.seller]) {
      if (consent.expiresAt !== null && now > consent.expiresAt) {
        fail('AUTHORIZATION_EXPIRED', `Cancellation consent for ${consent.role} has expired.`, {
          pactId: pact.pactId,
          role: consent.role,
        });
      }
      if (consent.stateDigest !== currentStateDigest) {
        fail(
          'CANCELLATION_STATE_MISMATCH',
          `Cancellation consent for ${consent.role} is bound to a stale pact state.`,
          { pactId: pact.pactId, role: consent.role },
        );
      }
      if (consent.refundDestination !== pact.buyer) {
        fail(
          'RECIPIENT_MISMATCH',
          `Cancellation consent for ${consent.role} has a mismatched refund destination.`,
          { pactId: pact.pactId, role: consent.role },
        );
      }
    }

    if (!isHexDigest(input.reasonDigest)) {
      fail('DIGEST_MISMATCH', 'reasonDigest must be a 64-character lowercase hex SHA-256 digest.', {
        pactId: pact.pactId,
      });
    }

    const cancellationDigest = digestCanonical({
      pactId: pact.pactId,
      escrowAddress: pact.escrowAddress,
      buyer: pact.buyer,
      seller: pact.seller,
      refundDestination: pact.buyer,
      buyerAmount: pact.amount,
      sellerAmount: 0n,
      fixedFee: 0n,
      stateDigest: currentStateDigest,
      reasonDigest: input.reasonDigest,
    });

    const reserved: MutualCancellationRecord = Object.freeze({
      pactId: pact.pactId,
      escrowAddress: pact.escrowAddress,
      buyer: pact.buyer,
      seller: pact.seller,
      refundDestination: pact.buyer,
      buyerAmount: pact.amount,
      sellerAmount: 0n,
      fixedFee: 0n,
      stateDigest: currentStateDigest,
      reasonDigest: input.reasonDigest,
      cancellationDigest,
      status: 'reserved',
      txHash: null,
      idempotencyKey: key,
      reservedAt: now,
      refundedAt: null,
    });

    this.cancellationsByPact.set(pact.pactId, reserved);
    this.recordExecutionIdempotency(pact.pactId, key, fingerprint, reserved);

    this.onEvent?.({
      type: 'cancellation.reserved',
      pactId: pact.pactId,
      cancellationDigest,
      refundDestination: pact.buyer,
      amount: pact.amount,
      reservedAt: now,
    });

    if (!this.refundProvider) {
      const refunded: MutualCancellationRecord = Object.freeze({
        ...reserved,
        status: 'refunded',
        refundedAt: now,
      });
      this.cancellationsByPact.set(pact.pactId, refunded);
      this.recordExecutionIdempotency(pact.pactId, key, fingerprint, refunded);
      this.onEvent?.({
        type: 'cancellation.refunded',
        pactId: pact.pactId,
        cancellationDigest,
        refundDestination: pact.buyer,
        amount: pact.amount,
        txHash: null,
        refundedAt: now,
      });
      return Object.freeze({ cancellation: refunded, duplicate: false });
    }

    try {
      const result = await this.refundProvider.refund({
        pactId: pact.pactId,
        network: pact.network,
        escrowAddress: pact.escrowAddress,
        refundDestination: pact.buyer,
        assetCode: pact.asset.code,
        assetIssuer: pact.asset.issuer,
        amount: pact.amount,
        stateDigest: currentStateDigest,
        cancellationDigest,
        idempotencyKey: key,
      });

      if (result.status === 'refunded') {
        const refundedAt = this.clock.nowSeconds();
        const refunded: MutualCancellationRecord = Object.freeze({
          ...reserved,
          status: 'refunded',
          txHash: result.txHash ?? null,
          refundedAt,
        });
        this.cancellationsByPact.set(pact.pactId, refunded);
        this.recordExecutionIdempotency(pact.pactId, key, fingerprint, refunded);
        this.onEvent?.({
          type: 'cancellation.refunded',
          pactId: pact.pactId,
          cancellationDigest,
          refundDestination: pact.buyer,
          amount: pact.amount,
          txHash: refunded.txHash,
          refundedAt,
        });
        return Object.freeze({ cancellation: refunded, duplicate: false });
      }

      if (result.status === 'pending') {
        return Object.freeze({ cancellation: reserved, duplicate: false });
      }

      const failedRecord: MutualCancellationRecord = Object.freeze({
        ...reserved,
        status: 'failed',
      });
      this.cancellationsByPact.set(pact.pactId, failedRecord);
      this.recordExecutionIdempotency(pact.pactId, key, fingerprint, failedRecord);
      fail('TRANSFER_FAILED', result.detail ?? 'Refund provider rejected mutual cancellation.', {
        pactId: pact.pactId,
        cancellationDigest,
      });
    } catch (err) {
      if (isSettlementError(err)) {
        throw err;
      }
      // Keep reservation intact on ambiguous provider outage so caller can reconcile.
      fail(
        'PROVIDER_OUTAGE',
        'Refund provider submission failed or timed out; cancellation remains reserved for reconciliation.',
        { pactId: pact.pactId, cancellationDigest },
      );
    }
  }

  private loadOpenFundedPact(pactId: string): PactSnapshot {
    const pact = this.pacts.get(pactId);
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${pactId} was not found.`, { pactId });
    }
    if (!isValidEscrowAddress(pact.escrowAddress)) {
      fail('ESCROW_NOT_BOUND', `Pact ${pactId} does not have a valid bound escrow.`, { pactId });
    }
    const policy = resolveAcceptedPolicy(pact, this.policies);
    assertSupportedNetwork(pact, policy);
    assertSupportedAsset(pact, policy);
    assertFundedAndOpen(pact);
    return pact;
  }

  private assertNoCompetingRelease(pactId: string): void {
    const release = this.releaseLock?.getReleaseState(pactId);
    if (!release) {
      return;
    }
    if (release.hasConfirmedRelease || release.status === 'released') {
      fail('PACT_ALREADY_SETTLED', `Pact ${pactId} already has a confirmed release.`, { pactId });
    }
    if (release.hasActiveReservation || release.status === 'reserved' || release.status === 'pending_submission') {
      fail(
        'RELEASE_IN_PROGRESS',
        `Pact ${pactId} has an active release reservation; mutual cancellation cannot race with settlement.`,
        { pactId },
      );
    }
    if (release.hasActiveAuthorization) {
      fail(
        'SETTLEMENT_ALREADY_APPROVED',
        `Pact ${pactId} has an active release authorization; mutual cancellation cannot race with approved settlement.`,
        { pactId },
      );
    }
  }

  private recordExecutionIdempotency(
    pactId: string,
    key: string,
    fingerprint: string,
    record: MutualCancellationRecord,
  ): void {
    let map = this.executionIdempotency.get(pactId);
    if (!map) {
      map = new Map();
      this.executionIdempotency.set(pactId, map);
    }
    map.set(key, { fingerprint, record });
  }
}
