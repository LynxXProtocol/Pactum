/**
 * Dispute freeze & authorized dispute opening (PACT-038 / issue #486).
 *
 * Prevents funds from moving around an active disagreement:
 * 1. Only authorized pact parties (`buyer`, `seller`, or designated `resolver`)
 *    may open a provider dispute. Outsiders are rejected with
 *    `PROVIDER_ROLE_MISMATCH`.
 * 2. Opening a dispute invokes the configured provider's `dispute` capability
 *    (failing closed if unsupported or rejected) and freezes releases.
 * 3. Any unconsumed `ReleaseAuthorization`s are immediately invalidated with
 *    `'dispute_opened'`, and `getDisputeState` reports `'frozen'` so releases
 *    are rejected even if an old UI still offers approval.
 */
import { canonicalJson, digestCanonical, isHexDigest } from './canonical.js';
import { fail, isSettlementError } from './errors.js';
import {
  assertSupportedAsset,
  assertSupportedNetwork,
  resolveAcceptedPolicy,
} from './guards.js';
import type {
  AuthorizationInvalidationReason,
  DisputeSnapshot,
  DisputeStateReader,
} from './release.js';
import { assertNoSecretMaterial, isValidEscrowAddress } from './strkey.js';
import type {
  Clock,
  DeliveryRevision,
  Network,
  PactReader,
  PactSnapshot,
  PolicyReader,
} from './types.js';

export interface DisputePactSnapshot extends PactSnapshot {
  readonly resolverAddress?: string;
}

export interface DisputeDeliveryReader {
  latestRevision(pactId: string): DeliveryRevision | null;
}

export interface ReleaseInvalidator {
  invalidateAuthorizations(pactId: string, reason: AuthorizationInvalidationReason): unknown;
}

export interface DisputeProviderRequest {
  readonly pactId: string;
  readonly network: Network;
  readonly escrowAddress: string;
  readonly caller: string;
  readonly assetCode: string;
  readonly assetIssuer: string | null;
  readonly amount: bigint;
  readonly reasonDigest: string;
  readonly disputedRevision: number | null;
  readonly idempotencyKey: string;
}

export interface DisputeProviderResult {
  readonly txHash?: string;
  readonly status: 'disputed' | 'frozen';
}

export interface DisputeProvider {
  readonly supportsDispute?: boolean;
  openDispute(request: DisputeProviderRequest): Promise<DisputeProviderResult>;
}

export interface DisputeRecord {
  readonly pactId: string;
  readonly escrowAddress: string;
  readonly status: 'frozen' | 'resolved';
  readonly openedBy: string;
  readonly openedAt: number;
  readonly resolvedBy: string | null;
  readonly resolvedAt: number | null;
  readonly disputedRevision: number | null;
  readonly requiresReapproval: boolean;
  readonly reasonDigest: string;
  readonly disputeDigest: string;
  readonly providerTxHash: string | null;
  readonly idempotencyKey: string;
}

export interface OpenDisputeInput {
  readonly pactId: string;
  readonly caller: string;
  readonly reasonDigest: string;
  readonly disputedRevision?: number;
  readonly idempotencyKey: string;
}

export interface OpenDisputeResult {
  readonly dispute: DisputeRecord;
  readonly duplicate: boolean;
}

export interface ResolveDisputeFreezeInput {
  readonly pactId: string;
  readonly caller: string;
  readonly requiresReapproval?: boolean;
}

export type DisputeFreezeEvent =
  | {
      readonly type: 'dispute.opened';
      readonly pactId: string;
      readonly openedBy: string;
      readonly disputedRevision: number | null;
      readonly disputeDigest: string;
      readonly openedAt: number;
    }
  | {
      readonly type: 'dispute.duplicate';
      readonly pactId: string;
      readonly disputeDigest: string;
      readonly idempotencyKey: string;
    }
  | {
      readonly type: 'dispute.resolved';
      readonly pactId: string;
      readonly resolvedBy: string;
      readonly resolvedAt: number;
    };

export interface DisputeFreezeDeps {
  readonly pacts: PactReader;
  readonly policies: PolicyReader;
  readonly clock: Clock;
  readonly delivery?: DisputeDeliveryReader;
  readonly provider?: DisputeProvider;
  readonly releaseInvalidator?: ReleaseInvalidator;
  readonly onEvent?: (event: DisputeFreezeEvent) => void;
}

interface DisputeIdempotencyEntry {
  readonly fingerprint: string;
  readonly record: DisputeRecord;
}

/**
 * Coordinates authorized dispute opening and release freezing.
 */
export class DisputeFreezeCoordinator implements DisputeStateReader {
  private readonly pacts: PactReader;
  private readonly policies: PolicyReader;
  private readonly clock: Clock;
  private readonly delivery?: DisputeDeliveryReader;
  private readonly provider?: DisputeProvider;
  private readonly releaseInvalidator?: ReleaseInvalidator;
  private readonly onEvent?: (event: DisputeFreezeEvent) => void;

  private readonly disputesByPact = new Map<string, DisputeRecord>();
  private readonly idempotencyByPact = new Map<string, Map<string, DisputeIdempotencyEntry>>();

  constructor(deps: DisputeFreezeDeps) {
    this.pacts = deps.pacts;
    this.policies = deps.policies;
    this.clock = deps.clock;
    this.delivery = deps.delivery;
    this.provider = deps.provider;
    this.releaseInvalidator = deps.releaseInvalidator;
    this.onEvent = deps.onEvent;
  }

  getDisputeState(pactId: string): DisputeSnapshot | undefined {
    const record = this.disputesByPact.get(pactId);
    if (!record) {
      return undefined;
    }
    return Object.freeze({
      status: record.status,
      disputedRevision: record.disputedRevision,
      requiresReapproval: record.requiresReapproval,
    });
  }

  getDisputeRecord(pactId: string): DisputeRecord | null {
    return this.disputesByPact.get(pactId) ?? null;
  }

  /**
   * Opens a provider dispute for an authorized party and freezes all releases.
   */
  async openDispute(input: OpenDisputeInput): Promise<OpenDisputeResult> {
    assertNoSecretMaterial(input, 'openDispute input');
    const key = input.idempotencyKey.trim();
    if (!key) {
      fail('INVALID_REQUEST', 'idempotencyKey must be a non-empty string.', {
        pactId: input.pactId,
      });
    }

    const fingerprint = canonicalJson({
      kind: 'open_dispute',
      pactId: input.pactId,
      caller: input.caller,
      reasonDigest: input.reasonDigest,
      disputedRevision: input.disputedRevision ?? null,
    });

    const existingIdem = this.idempotencyByPact.get(input.pactId)?.get(key);
    if (existingIdem) {
      if (existingIdem.fingerprint !== fingerprint) {
        fail(
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency key was already used with a different dispute payload.',
          { pactId: input.pactId, idempotencyKey: key },
        );
      }
      const latest = this.disputesByPact.get(input.pactId) ?? existingIdem.record;
      this.onEvent?.({
        type: 'dispute.duplicate',
        pactId: input.pactId,
        disputeDigest: latest.disputeDigest,
        idempotencyKey: key,
      });
      return Object.freeze({ dispute: latest, duplicate: true });
    }

    const pact = this.pacts.get(input.pactId) as DisputePactSnapshot | undefined;
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${input.pactId} was not found.`, { pactId: input.pactId });
    }
    if (!isValidEscrowAddress(pact.escrowAddress)) {
      fail('ESCROW_NOT_BOUND', `Pact ${pact.pactId} does not have a valid bound escrow.`, {
        pactId: pact.pactId,
      });
    }

    const policy = resolveAcceptedPolicy(pact, this.policies);
    assertSupportedNetwork(pact, policy);
    assertSupportedAsset(pact, policy);

    if (
      pact.fundingState === 'released' ||
      pact.fundingState === 'refunded' ||
      pact.fundingState === 'cancelled' ||
      pact.lifecycle === 'closed'
    ) {
      fail('PACT_ALREADY_SETTLED', `Pact ${pact.pactId} is already settled.`, {
        pactId: pact.pactId,
        fundingState: pact.fundingState,
      });
    }
    if (pact.fundingState !== 'funded') {
      fail('PACT_NOT_FUNDED', `Pact ${pact.pactId} is not funded.`, {
        pactId: pact.pactId,
        fundingState: pact.fundingState,
      });
    }

    const authorizedCallers = new Set<string>([pact.buyer, pact.seller]);
    if (pact.resolverAddress) {
      authorizedCallers.add(pact.resolverAddress);
    }
    if (!input.caller || !authorizedCallers.has(input.caller)) {
      fail(
        'PROVIDER_ROLE_MISMATCH',
        `Caller ${input.caller || '<empty>'} is not authorized to open a dispute on pact ${pact.pactId}.`,
        { pactId: pact.pactId },
      );
    }

    if (!isHexDigest(input.reasonDigest)) {
      fail('DIGEST_MISMATCH', 'reasonDigest must be a 64-character lowercase hex SHA-256 digest.', {
        pactId: pact.pactId,
      });
    }

    const existing = this.disputesByPact.get(pact.pactId);
    if (existing && existing.status === 'frozen') {
      fail('DISPUTE_ALREADY_OPEN', `Pact ${pact.pactId} already has an open dispute freeze.`, {
        pactId: pact.pactId,
      });
    }

    if (
      !pact.resolverAddress ||
      pact.resolverAddress === pact.buyer ||
      pact.resolverAddress === pact.seller
    ) {
      fail(
        'RESOLVER_ROLE_REQUIRED',
        `Pact ${pact.pactId} needs an independent designated resolver before a dispute can freeze its funds.`,
        { pactId: pact.pactId },
      );
    }

    const disputedRevision =
      input.disputedRevision ?? this.delivery?.latestRevision(pact.pactId)?.revision ?? null;

    let providerTxHash: string | null = null;
    if (this.provider) {
      if (this.provider.supportsDispute === false) {
        fail(
          'UNSUPPORTED_PROVIDER_CAPABILITY',
          `Escrow provider for pact ${pact.pactId} does not support opening disputes.`,
          { pactId: pact.pactId },
        );
      }
      try {
        const providerRes = await this.provider.openDispute({
          pactId: pact.pactId,
          network: pact.network,
          escrowAddress: pact.escrowAddress,
          caller: input.caller,
          assetCode: pact.asset.code,
          assetIssuer: pact.asset.issuer,
          amount: pact.amount,
          reasonDigest: input.reasonDigest,
          disputedRevision,
          idempotencyKey: key,
        });
        providerTxHash = providerRes.txHash ?? null;
      } catch (err) {
        if (isSettlementError(err)) {
          throw err;
        }
        fail('PROVIDER_OUTAGE', 'Provider dispute submission failed; dispute was not opened.', {
          pactId: pact.pactId,
        });
      }
    }

    const openedAt = this.clock.nowSeconds();
    const disputeDigest = digestCanonical({
      pactId: pact.pactId,
      escrowAddress: pact.escrowAddress,
      openedBy: input.caller,
      disputedRevision,
      reasonDigest: input.reasonDigest,
      openedAt,
    });

    const record: DisputeRecord = Object.freeze({
      pactId: pact.pactId,
      escrowAddress: pact.escrowAddress,
      status: 'frozen',
      openedBy: input.caller,
      openedAt,
      resolvedBy: null,
      resolvedAt: null,
      disputedRevision,
      requiresReapproval: true,
      reasonDigest: input.reasonDigest,
      disputeDigest,
      providerTxHash,
      idempotencyKey: key,
    });

    this.disputesByPact.set(pact.pactId, record);
    let idemMap = this.idempotencyByPact.get(pact.pactId);
    if (!idemMap) {
      idemMap = new Map();
      this.idempotencyByPact.set(pact.pactId, idemMap);
    }
    idemMap.set(key, { fingerprint, record });

    // Invalidate any unconsumed release authorizations immediately.
    this.releaseInvalidator?.invalidateAuthorizations(pact.pactId, 'dispute_opened');

    this.onEvent?.({
      type: 'dispute.opened',
      pactId: pact.pactId,
      openedBy: input.caller,
      disputedRevision,
      disputeDigest,
      openedAt,
    });

    return Object.freeze({ dispute: record, duplicate: false });
  }

  /**
   * Marks a frozen dispute as resolved by the designated resolver while
   * preserving `requiresReapproval` so stale pre-dispute approvals stay blocked.
   */
  resolveDispute(input: ResolveDisputeFreezeInput): DisputeRecord {
    const existing = this.disputesByPact.get(input.pactId);
    if (!existing) {
      fail('PACT_NOT_FOUND', `No dispute recorded for pact ${input.pactId}.`, {
        pactId: input.pactId,
      });
    }
    const pact = this.pacts.get(input.pactId) as DisputePactSnapshot | undefined;
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${input.pactId} was not found.`, { pactId: input.pactId });
    }
    if (
      !pact.resolverAddress ||
      input.caller !== pact.resolverAddress ||
      input.caller === pact.buyer ||
      input.caller === pact.seller
    ) {
      fail('RESOLVER_ROLE_REQUIRED', 'Only the designated non-party resolver may resolve the dispute.', {
        pactId: input.pactId,
      });
    }
    if (existing.status === 'resolved') {
      return existing;
    }

    const resolvedAt = this.clock.nowSeconds();
    const updated: DisputeRecord = Object.freeze({
      ...existing,
      status: 'resolved',
      resolvedBy: input.caller,
      resolvedAt,
      requiresReapproval: input.requiresReapproval ?? true,
    });
    this.disputesByPact.set(input.pactId, updated);
    this.onEvent?.({
      type: 'dispute.resolved',
      pactId: input.pactId,
      resolvedBy: input.caller,
      resolvedAt,
    });
    return updated;
  }
}
