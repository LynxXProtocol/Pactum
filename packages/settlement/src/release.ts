/**
 * Buyer approval binding and release authorization (PACT-035 / issue #483).
 *
 * Enforces the trust boundary between off-chain delivery/terms state
 * (PACT-032 + PACT-034) and on-chain/provider fund release:
 *
 * 1. Approval is bound to exact accepted terms (`termsDigest`), the latest
 *    immutable delivery revision (`revision`, `contentDigest`, `evidenceDigest`),
 *    pinned policy (`policyId`, `policyVersion`), exact escrow binding
 *    (`network`, `escrowAddress`, `asset`, `amount`), and verified provider role
 *    mapping (`buyerAddress`, `sellerAddress`, `releaseAuthority`).
 * 2. A disputed or changed delivery (`STALE_REVISION`, `PACT_FROZEN`,
 *    `DELIVERY_DISPUTED`) permanently invalidates any unconsumed prior
 *    authorization so old approvals can never release changed or disputed work.
 * 3. Adversarial chain/provider validation verifies network passphrase, contract,
 *    asset/issuer, exact amount (rejecting partial funding), sequence/replay,
 *    bounded timeout, signer authority, and absence of secret material *before*
 *    signing or submitting.
 * 4. Ambiguous submissions / provider outages preserve the reservation and
 *    require explicit reconciliation (`reconcileRelease`) checking event
 *    consistency and fund conservation (`preBalance - postBalance === amount`).
 */
import { digestCanonical, isHexDigest } from './canonical.js';
import { fail, isSettlementError } from './errors.js';
import type { CancellationStateReader } from './cancellation.js';
import type { AcceptedTermsReader, FundingReceipt } from './funding.js';
import {
  assertFundedAndOpen,
  assertSupportedAsset,
  assertSupportedNetwork,
  resolveAcceptedPolicy,
} from './guards.js';
import {
  assertNoSecretMaterial,
  expectedNetworkPassphrase,
  isValidAccountAddress,
  isValidEscrowAddress,
} from './strkey.js';
import {
  assetKey,
  type AssetRef,
  type Clock,
  type DeliveryApproval,
  type DeliveryRevision,
  type Network,
  type PactReader,
  type PactSnapshot,
  type PolicyReader,
  type SettlementApprovalState,
} from './types.js';

const DEFAULT_AUTHORIZATION_TTL_SECONDS = 900;
const MAX_AUTHORIZATION_TTL_SECONDS = 86_400;
const DEFAULT_TX_TIMEOUT_SECONDS = 30;
const MAX_TX_TIMEOUT_SECONDS = 300;
const DEFAULT_RELEASE_METHOD = 'release';

const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

const BUYER_ROLE_KEYS = new Set([
  'buyer',
  'approver',
  'releasesigner',
  'release_signer',
  'depositor',
  'payer',
]);

const SELLER_ROLE_KEYS = new Set([
  'seller',
  'serviceprovider',
  'service_provider',
  'receiver',
  'payee',
  'beneficiary',
]);

const ARBITRATOR_ROLE_KEYS = new Set([
  'arbitrator',
  'disputeresolver',
  'dispute_resolver',
  'resolver',
]);

/** Read/sync boundary for PACT-034 (`DeliveryLedger` satisfies this interface). */
export interface ReleaseDeliveryReader {
  latestRevision(pactId: string): DeliveryRevision | null;
  getSettlementApprovalState(pactId: string): SettlementApprovalState;
  approveDelivery?(input: {
    pactId: string;
    actor: string;
    revision: number;
    contentDigest: string;
  }): { readonly approval: DeliveryApproval; readonly duplicate: boolean };
}

/** Optional PACT-038 boundary describing active or resolved disputes on a pact. */
export interface DisputeSnapshot {
  readonly status: 'none' | 'open' | 'disputed' | 'frozen' | 'resolved';
  readonly disputedRevision?: number | null;
  /** When true (default), an approval from before/on the disputed revision cannot be reused. */
  readonly requiresReapproval?: boolean;
}

export interface DisputeStateReader {
  getDisputeState(pactId: string): DisputeSnapshot | undefined;
}

/** Optional PACT-032 read boundary to verify exact-amount funding receipts. */
export interface FundingReceiptReader {
  getCompletedByPact?(pactId: string): FundingReceipt | undefined;
}

/** Provider role mapping verified before authorization and before release submission. */
export interface ProviderRoleMapping {
  readonly providerId: string;
  readonly providerVersion: string;
  readonly buyerAddress: string;
  readonly sellerAddress: string;
  readonly releaseAuthority: string;
  readonly arbitratorAddress?: string | null;
  readonly roleMap?: Readonly<Record<string, string>>;
}

/** Live provider/chain view of the escrow bound to a pact. */
export interface ProviderEscrowState {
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
  readonly termsDigest?: string;
  readonly roles: ProviderRoleMapping;
}

/** Structured release transaction prepared by the provider before signing. */
export interface PreparedReleaseTransaction {
  readonly pactId: string;
  readonly network: Network;
  readonly networkPassphrase: string;
  readonly contractAddress: string;
  readonly method: string;
  readonly asset: AssetRef;
  readonly amount: bigint;
  readonly sourceAccount: string;
  readonly payeeAddress: string;
  readonly sequence: bigint;
  readonly minTime: number;
  readonly maxTime: number;
  readonly requiredSigners: readonly string[];
  readonly termsDigest: string;
  readonly revision: number;
  readonly contentDigest: string;
  readonly payloadDigest: string;
  readonly envelopeXdr?: string;
}

export interface PrepareReleaseTxInput {
  readonly authorization: ReleaseAuthorization;
  readonly idempotencyKey: string;
  readonly minTime: number;
  readonly maxTime: number;
  readonly expectedSequence?: bigint;
}

export interface SignedReleaseTransaction {
  readonly signerPublicKey: string;
  readonly signedPayload: string;
  readonly payloadDigest?: string;
}

export interface ProviderReleaseEvent {
  readonly type: 'released' | 'refunded' | 'disputed' | 'cancelled';
  readonly escrowAddress: string;
  readonly asset: AssetRef;
  readonly amount: bigint;
  readonly payeeAddress?: string;
  readonly revision?: number;
  readonly contentDigest?: string;
  readonly termsDigest?: string;
  readonly transactionHash: string;
}

export interface ProviderReleaseSubmission {
  readonly transactionHash: string;
  readonly ledger?: number;
  readonly events?: readonly ProviderReleaseEvent[];
}

export interface ProviderSubmissionStatus {
  readonly status: 'confirmed' | 'pending' | 'failed' | 'expired' | 'not_found';
  readonly transactionHash?: string;
  readonly ledger?: number;
  readonly events?: readonly ProviderReleaseEvent[];
}

/** Provider adapter boundary (PACT-031 / Soroban escrow contract). */
export interface ReleaseEscrowProvider {
  getEscrowState(escrowAddress: string, asset: AssetRef): Promise<ProviderEscrowState>;
  prepareRelease(input: PrepareReleaseTxInput): Promise<PreparedReleaseTransaction>;
  submitRelease(input: {
    authorization: ReleaseAuthorization;
    preparedTx: PreparedReleaseTransaction;
    signedTx: SignedReleaseTransaction;
    idempotencyKey: string;
  }): Promise<ProviderReleaseSubmission>;
  getSubmissionStatus(input: {
    pactId: string;
    escrowAddress: string;
    idempotencyKey: string;
    transactionHash?: string;
  }): Promise<ProviderSubmissionStatus>;
}

/** Wallet / KMS signing boundary. Private keys never enter `@pactum/settlement`. */
export interface ReleaseSigner {
  signRelease(
    tx: PreparedReleaseTransaction,
    authorization: ReleaseAuthorization,
  ): Promise<SignedReleaseTransaction>;
}

/** Optional external XDR verifier (e.g. backed by `@stellar/stellar-sdk`). */
export interface ReleaseEnvelopeVerifier {
  verify(
    tx: PreparedReleaseTransaction,
    authorization: ReleaseAuthorization,
    pact: PactSnapshot,
  ): Promise<void> | void;
}

export type AuthorizationStatus = 'authorized' | 'released' | 'invalidated' | 'expired';

export type AuthorizationInvalidationReason =
  | 'delivery_changed'
  | 'dispute_opened'
  | 'terms_changed'
  | 'superseded'
  | 'settled_elsewhere';

/** Immutable buyer release authorization bound to terms, revision, and provider roles. */
export interface ReleaseAuthorization {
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
  readonly providerRoles: ProviderRoleMapping;
  readonly nonce: number;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly status: AuthorizationStatus;
  readonly invalidatedAt: number | null;
  readonly invalidationReason: AuthorizationInvalidationReason | null;
}

/** Confirmed, replay-safe receipt for an executed release. */
export interface ReleaseReceipt {
  readonly pactId: string;
  readonly authorizationId: string;
  readonly authorizationDigest: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly buyer: string;
  readonly seller: string;
  readonly escrowAddress: string;
  readonly network: Network;
  readonly asset: AssetRef;
  readonly amount: bigint;
  readonly termsDigest: string;
  readonly revision: number;
  readonly contentDigest: string;
  readonly evidenceDigest: string;
  readonly sequence: bigint;
  readonly transactionHash: string;
  readonly ledger: number | null;
  readonly releasedAt: number;
}

export type ExecutionReservationStatus =
  | 'pending_preparation'
  | 'pending_submission'
  | 'confirmed'
  | 'failed_recoverable'
  | 'contradiction';

export interface ReleaseReservation {
  readonly pactId: string;
  readonly idempotencyKey: string;
  readonly authorizationId: string;
  readonly requestFingerprint: string;
  readonly amount: bigint;
  readonly status: ExecutionReservationStatus;
  readonly sequence: bigint | null;
  readonly transactionHash: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** Durable persistence boundary for authorizations, reservations, sequences, and receipts. */
export interface ReleaseStore {
  getAuthorization(pactId: string, authorizationId: string): ReleaseAuthorization | undefined;
  getAuthorizationByIdempotencyKey(
    pactId: string,
    idempotencyKey: string,
  ): ReleaseAuthorization | undefined;
  listAuthorizations(pactId: string): readonly ReleaseAuthorization[];
  saveAuthorization(authorization: ReleaseAuthorization): void;
  updateAuthorization(authorization: ReleaseAuthorization): void;

  getReceipt(pactId: string, idempotencyKey: string): ReleaseReceipt | undefined;
  getCompletedReceiptByPact(pactId: string): ReleaseReceipt | undefined;
  completeReceipt(receipt: ReleaseReceipt): void;

  getReservation(pactId: string, idempotencyKey: string): ReleaseReservation | undefined;
  hasActiveReservationForPact(pactId: string, excludeIdempotencyKey?: string): boolean;
  reserveExecution(reservation: ReleaseReservation): boolean;
  updateReservation(reservation: ReleaseReservation): void;
  releaseReservation(pactId: string, idempotencyKey: string): void;

  isSequenceConsumed(sourceAccount: string, sequence: bigint): boolean;
  markSequenceConsumed(sourceAccount: string, sequence: bigint): void;
}

export class InMemoryReleaseStore implements ReleaseStore {
  private readonly authorizations = new Map<string, ReleaseAuthorization>();
  private readonly authorizationsByPact = new Map<string, string[]>();
  private readonly authIdempotencyIndex = new Map<string, string>();
  private readonly receipts = new Map<string, ReleaseReceipt>();
  private readonly completedByPact = new Map<string, ReleaseReceipt>();
  private readonly reservations = new Map<string, ReleaseReservation>();
  private readonly consumedSequences = new Set<string>();

  getAuthorization(pactId: string, authorizationId: string): ReleaseAuthorization | undefined {
    return this.authorizations.get(`${pactId}:${authorizationId}`);
  }

  getAuthorizationByIdempotencyKey(
    pactId: string,
    idempotencyKey: string,
  ): ReleaseAuthorization | undefined {
    const authId = this.authIdempotencyIndex.get(`${pactId}:${idempotencyKey}`);
    return authId ? this.getAuthorization(pactId, authId) : undefined;
  }

  listAuthorizations(pactId: string): readonly ReleaseAuthorization[] {
    const ids = this.authorizationsByPact.get(pactId) ?? [];
    const list: ReleaseAuthorization[] = [];
    for (const id of ids) {
      const entry = this.authorizations.get(`${pactId}:${id}`);
      if (entry) list.push(entry);
    }
    return Object.freeze(list);
  }

  saveAuthorization(authorization: ReleaseAuthorization): void {
    const key = `${authorization.pactId}:${authorization.authorizationId}`;
    this.authorizations.set(key, authorization);
    this.authIdempotencyIndex.set(
      `${authorization.pactId}:${authorization.idempotencyKey}`,
      authorization.authorizationId,
    );
    const list = this.authorizationsByPact.get(authorization.pactId) ?? [];
    if (!list.includes(authorization.authorizationId)) {
      list.push(authorization.authorizationId);
      this.authorizationsByPact.set(authorization.pactId, list);
    }
  }

  updateAuthorization(authorization: ReleaseAuthorization): void {
    const key = `${authorization.pactId}:${authorization.authorizationId}`;
    if (!this.authorizations.has(key)) {
      return;
    }
    this.authorizations.set(key, authorization);
  }

  getReceipt(pactId: string, idempotencyKey: string): ReleaseReceipt | undefined {
    return this.receipts.get(`${pactId}:${idempotencyKey}`);
  }

  getCompletedReceiptByPact(pactId: string): ReleaseReceipt | undefined {
    return this.completedByPact.get(pactId);
  }

  completeReceipt(receipt: ReleaseReceipt): void {
    this.receipts.set(`${receipt.pactId}:${receipt.idempotencyKey}`, receipt);
    this.completedByPact.set(receipt.pactId, receipt);
    const existing = this.reservations.get(`${receipt.pactId}:${receipt.idempotencyKey}`);
    if (existing) {
      this.reservations.set(
        `${receipt.pactId}:${receipt.idempotencyKey}`,
        Object.freeze({
          ...existing,
          status: 'confirmed',
          sequence: receipt.sequence,
          transactionHash: receipt.transactionHash,
          updatedAt: receipt.releasedAt,
        }),
      );
    }
  }

  getReservation(pactId: string, idempotencyKey: string): ReleaseReservation | undefined {
    return this.reservations.get(`${pactId}:${idempotencyKey}`);
  }

  hasActiveReservationForPact(pactId: string, excludeIdempotencyKey?: string): boolean {
    for (const entry of this.reservations.values()) {
      if (entry.pactId !== pactId) continue;
      if (excludeIdempotencyKey && entry.idempotencyKey === excludeIdempotencyKey) continue;
      if (
        entry.status === 'pending_preparation' ||
        entry.status === 'pending_submission' ||
        entry.status === 'contradiction'
      ) {
        return true;
      }
    }
    return false;
  }

  reserveExecution(reservation: ReleaseReservation): boolean {
    const key = `${reservation.pactId}:${reservation.idempotencyKey}`;
    const existing = this.reservations.get(key);
    if (existing && existing.status !== 'failed_recoverable') {
      return false;
    }
    if (this.hasActiveReservationForPact(reservation.pactId, reservation.idempotencyKey)) {
      return false;
    }
    this.reservations.set(key, Object.freeze({ ...reservation }));
    return true;
  }

  updateReservation(reservation: ReleaseReservation): void {
    const key = `${reservation.pactId}:${reservation.idempotencyKey}`;
    this.reservations.set(key, Object.freeze({ ...reservation }));
  }

  releaseReservation(pactId: string, idempotencyKey: string): void {
    const key = `${pactId}:${idempotencyKey}`;
    const existing = this.reservations.get(key);
    if (existing && existing.status === 'pending_preparation') {
      this.reservations.delete(key);
    }
  }

  isSequenceConsumed(sourceAccount: string, sequence: bigint): boolean {
    return this.consumedSequences.has(`${sourceAccount}:${sequence.toString(10)}`);
  }

  markSequenceConsumed(sourceAccount: string, sequence: bigint): void {
    this.consumedSequences.add(`${sourceAccount}:${sequence.toString(10)}`);
  }
}

export type ReleaseEvent =
  | {
      readonly type: 'release.authorized';
      readonly pactId: string;
      readonly authorizationId: string;
      readonly authorizationDigest: string;
      readonly revision: number;
      readonly contentDigest: string;
      readonly termsDigest: string;
      readonly issuedAt: number;
      readonly expiresAt: number;
    }
  | {
      readonly type: 'release.authorization_duplicate';
      readonly pactId: string;
      readonly authorizationId: string;
      readonly revision: number;
      readonly observedAt: number;
    }
  | {
      readonly type: 'release.authorization_invalidated';
      readonly pactId: string;
      readonly authorizationId: string;
      readonly reason: AuthorizationInvalidationReason;
      readonly revision: number;
      readonly observedAt: number;
    }
  | {
      readonly type: 'release.authorization_expired';
      readonly pactId: string;
      readonly authorizationId: string;
      readonly observedAt: number;
    }
  | {
      readonly type: 'release.execution_duplicate';
      readonly pactId: string;
      readonly authorizationId: string;
      readonly transactionHash: string;
      readonly observedAt: number;
    }
  | {
      readonly type: 'release.submission_ambiguous';
      readonly pactId: string;
      readonly authorizationId: string;
      readonly idempotencyKey: string;
      readonly transactionHash: string | null;
      readonly observedAt: number;
    }
  | {
      readonly type: 'release.contradiction_detected';
      readonly pactId: string;
      readonly authorizationId: string;
      readonly idempotencyKey: string;
      readonly reason: string;
      readonly observedAt: number;
    }
  | {
      readonly type: 'release.confirmed';
      readonly pactId: string;
      readonly authorizationId: string;
      readonly revision: number;
      readonly contentDigest: string;
      readonly termsDigest: string;
      readonly amount: string;
      readonly transactionHash: string;
      readonly releasedAt: number;
    }
  | {
      readonly type: 'release.recovered';
      readonly pactId: string;
      readonly authorizationId: string;
      readonly idempotencyKey: string;
      readonly transactionHash: string;
      readonly recoveredAt: number;
    }
  | {
      readonly type: 'release.recovery_reset';
      readonly pactId: string;
      readonly authorizationId: string;
      readonly idempotencyKey: string;
      readonly status: 'failed' | 'expired' | 'not_found';
      readonly observedAt: number;
    };

export interface AuthorizeReleaseInput {
  readonly pactId: string;
  readonly actor: string;
  readonly termsDigest: string;
  readonly revision: number;
  readonly contentDigest: string;
  readonly evidenceDigest?: string;
  readonly idempotencyKey: string;
  readonly ttlSeconds?: number;
  readonly expectedProviderId?: string;
  readonly expectedProviderVersion?: string;
}

export interface AuthorizeReleaseResult {
  readonly authorization: ReleaseAuthorization;
  readonly duplicate: boolean;
}

export interface ExecuteReleaseInput {
  readonly pactId: string;
  readonly actor: string;
  readonly authorizationId: string;
  readonly idempotencyKey: string;
  readonly expectedAuthorizationDigest?: string;
  readonly expectedSequence?: bigint;
  readonly timeoutSeconds?: number;
}

export interface ExecuteReleaseResult {
  readonly receipt: ReleaseReceipt;
  readonly duplicate: boolean;
  readonly recovered: boolean;
}

export interface ReconcileReleaseInput {
  readonly pactId: string;
  readonly idempotencyKey: string;
}

export interface ReconcileReleaseResult {
  readonly status: 'confirmed' | 'pending' | 'failed_recoverable';
  readonly receipt: ReleaseReceipt | null;
  readonly recovered: boolean;
}

export interface ReleaseStateSummary {
  readonly pactId: string;
  readonly activeAuthorization: ReleaseAuthorization | null;
  readonly completedReceipt: ReleaseReceipt | null;
  readonly authorizationCount: number;
  readonly hasActiveAuthorization?: boolean;
  readonly hasActiveReservation?: boolean;
  readonly hasConfirmedRelease?: boolean;
}

export interface ReleaseAuthorizerConfig {
  readonly defaultAuthorizationTtlSeconds?: number;
  readonly maxAuthorizationTtlSeconds?: number;
  readonly defaultTransactionTimeoutSeconds?: number;
  readonly maxTransactionTimeoutSeconds?: number;
  readonly expectedReleaseMethod?: string;
  readonly customNetworkPassphrase?: string;
}

export interface ReleaseAuthorizerDeps {
  readonly pacts: PactReader;
  readonly policies: PolicyReader;
  readonly acceptedTerms: AcceptedTermsReader;
  readonly delivery: ReleaseDeliveryReader;
  readonly provider: ReleaseEscrowProvider;
  readonly signer: ReleaseSigner;
  readonly clock: Clock;
  readonly disputes?: DisputeStateReader;
  readonly cancellations?: CancellationStateReader;
  readonly fundingReceipts?: FundingReceiptReader;
  readonly envelopeVerifier?: ReleaseEnvelopeVerifier;
  readonly store?: ReleaseStore;
  readonly config?: ReleaseAuthorizerConfig;
  readonly onEvent?: (event: ReleaseEvent) => void;
}

/** Computes the canonical payload digest that a prepared release transaction must match. */
export function computePreparedReleasePayloadDigest(
  tx: Omit<PreparedReleaseTransaction, 'payloadDigest' | 'envelopeXdr'>,
): string {
  return digestCanonical({
    pactId: tx.pactId,
    network: tx.network,
    networkPassphrase: tx.networkPassphrase,
    contractAddress: tx.contractAddress,
    method: tx.method,
    asset: assetKey(tx.asset),
    amount: tx.amount,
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

/** Validates provider role mapping against the canonical pact parties and role semantics. */
export function validateProviderRoleMapping(
  pact: PactSnapshot,
  mapping: ProviderRoleMapping,
): void {
  assertNoSecretMaterial(mapping, 'provider role mapping');

  if (!mapping || typeof mapping !== 'object') {
    fail('PROVIDER_ROLE_MISMATCH', 'Provider role mapping is missing.', { pactId: pact.pactId });
  }
  if (!mapping.providerId || !mapping.providerId.trim()) {
    fail('PROVIDER_ROLE_MISMATCH', 'Provider role mapping requires a non-empty providerId.', {
      pactId: pact.pactId,
    });
  }
  if (!mapping.providerVersion || !mapping.providerVersion.trim()) {
    fail('PROVIDER_ROLE_MISMATCH', 'Provider role mapping requires a pinned providerVersion.', {
      pactId: pact.pactId,
      providerId: mapping.providerId,
    });
  }
  if (!isValidAccountAddress(mapping.buyerAddress) || mapping.buyerAddress !== pact.buyer) {
    fail(
      'PROVIDER_ROLE_MISMATCH',
      `Provider buyer role does not match pact ${pact.pactId} buyer.`,
      { pactId: pact.pactId, providerId: mapping.providerId },
    );
  }
  if (!isValidAccountAddress(mapping.sellerAddress) || mapping.sellerAddress !== pact.seller) {
    fail(
      'PROVIDER_ROLE_MISMATCH',
      `Provider seller role does not match pact ${pact.pactId} seller.`,
      { pactId: pact.pactId, providerId: mapping.providerId },
    );
  }
  if (!isValidAccountAddress(mapping.releaseAuthority) || mapping.releaseAuthority !== pact.buyer) {
    fail(
      'PROVIDER_ROLE_MISMATCH',
      `Provider releaseAuthority must map to pact ${pact.pactId} buyer.`,
      { pactId: pact.pactId, providerId: mapping.providerId },
    );
  }

  if (mapping.arbitratorAddress !== undefined && mapping.arbitratorAddress !== null) {
    if (!isValidAccountAddress(mapping.arbitratorAddress)) {
      fail(
        'PROVIDER_ROLE_MISMATCH',
        `Provider arbitrator address is invalid for pact ${pact.pactId}.`,
        { pactId: pact.pactId, providerId: mapping.providerId },
      );
    }
    if (mapping.arbitratorAddress === pact.buyer || mapping.arbitratorAddress === pact.seller) {
      fail(
        'PROVIDER_ROLE_MISMATCH',
        `Provider arbitrator cannot collide with buyer or seller on pact ${pact.pactId}.`,
        { pactId: pact.pactId, providerId: mapping.providerId },
      );
    }
  }

  if (mapping.roleMap) {
    for (const [rawRole, address] of Object.entries(mapping.roleMap)) {
      const role = rawRole.toLowerCase();
      if (!isValidAccountAddress(address)) {
        fail(
          'PROVIDER_ROLE_MISMATCH',
          `Provider role "${rawRole}" maps to an invalid Stellar address.`,
          { pactId: pact.pactId, role: rawRole },
        );
      }
      if (BUYER_ROLE_KEYS.has(role) && address !== pact.buyer) {
        fail(
          'PROVIDER_ROLE_MISMATCH',
          `Provider buyer-side role "${rawRole}" does not map to pact buyer.`,
          { pactId: pact.pactId, role: rawRole },
        );
      }
      if (SELLER_ROLE_KEYS.has(role) && address !== pact.seller) {
        fail(
          'PROVIDER_ROLE_MISMATCH',
          `Provider seller-side role "${rawRole}" does not map to pact seller.`,
          { pactId: pact.pactId, role: rawRole },
        );
      }
      if (ARBITRATOR_ROLE_KEYS.has(role)) {
        if (address === pact.buyer || address === pact.seller) {
          fail(
            'PROVIDER_ROLE_MISMATCH',
            `Provider arbitrator role "${rawRole}" cannot map to buyer or seller.`,
            { pactId: pact.pactId, role: rawRole },
          );
        }
        if (mapping.arbitratorAddress && address !== mapping.arbitratorAddress) {
          fail(
            'PROVIDER_ROLE_MISMATCH',
            `Provider arbitrator role "${rawRole}" conflicts with arbitratorAddress.`,
            { pactId: pact.pactId, role: rawRole },
          );
        }
      }
    }
  }
}

export class ReleaseAuthorizer {
  private readonly store: ReleaseStore;
  private readonly defaultTtlSeconds: number;
  private readonly maxTtlSeconds: number;
  private readonly defaultTxTimeoutSeconds: number;
  private readonly maxTxTimeoutSeconds: number;
  private readonly expectedMethod: string;

  constructor(private readonly deps: ReleaseAuthorizerDeps) {
    this.store = deps.store ?? new InMemoryReleaseStore();
    this.defaultTtlSeconds =
      deps.config?.defaultAuthorizationTtlSeconds ?? DEFAULT_AUTHORIZATION_TTL_SECONDS;
    this.maxTtlSeconds = deps.config?.maxAuthorizationTtlSeconds ?? MAX_AUTHORIZATION_TTL_SECONDS;
    this.defaultTxTimeoutSeconds =
      deps.config?.defaultTransactionTimeoutSeconds ?? DEFAULT_TX_TIMEOUT_SECONDS;
    this.maxTxTimeoutSeconds = deps.config?.maxTransactionTimeoutSeconds ?? MAX_TX_TIMEOUT_SECONDS;
    this.expectedMethod = deps.config?.expectedReleaseMethod ?? DEFAULT_RELEASE_METHOD;
  }

  /**
   * Binds buyer approval to accepted terms, the latest immutable delivery
   * revision, and verified provider role mapping.
   */
  async authorizeRelease(input: AuthorizeReleaseInput): Promise<AuthorizeReleaseResult> {
    assertNoSecretMaterial(input, 'authorizeRelease input');

    const pact = this.requirePact(input.pactId);
    const idempotencyKey = normalizeKey(input.idempotencyKey, 'authorizeRelease');

    if (!isHexDigest(input.termsDigest)) {
      fail('INVALID_REQUEST', 'A valid 32-byte hex termsDigest is required.', {
        pactId: pact.pactId,
        field: 'termsDigest',
      });
    }
    if (!isHexDigest(input.contentDigest)) {
      fail('INVALID_REQUEST', 'A valid 32-byte hex contentDigest is required.', {
        pactId: pact.pactId,
        field: 'contentDigest',
      });
    }
    if (input.evidenceDigest !== undefined && !isHexDigest(input.evidenceDigest)) {
      fail('INVALID_REQUEST', 'evidenceDigest must be a valid 32-byte hex digest.', {
        pactId: pact.pactId,
        field: 'evidenceDigest',
      });
    }
    if (!Number.isInteger(input.revision) || input.revision <= 0) {
      fail('INVALID_REQUEST', 'A positive integer revision is required.', {
        pactId: pact.pactId,
        field: 'revision',
      });
    }

    const ttlSeconds = input.ttlSeconds ?? this.defaultTtlSeconds;
    if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0 || ttlSeconds > this.maxTtlSeconds) {
      fail('INVALID_REQUEST', `ttlSeconds must be a positive integer <= ${this.maxTtlSeconds}.`, {
        pactId: pact.pactId,
        field: 'ttlSeconds',
        ttlSeconds,
      });
    }

    const requestFingerprint = digestCanonical({
      pactId: pact.pactId,
      actor: input.actor,
      termsDigest: input.termsDigest,
      revision: input.revision,
      contentDigest: input.contentDigest,
      evidenceDigest: input.evidenceDigest ?? null,
      policyId: pact.acceptedPolicyId,
      policyVersion: pact.acceptedPolicyVersion,
      escrowAddress: pact.escrowAddress,
      network: pact.network,
      asset: assetKey(pact.asset),
      amount: pact.amount,
      expectedProviderId: input.expectedProviderId ?? null,
      expectedProviderVersion: input.expectedProviderVersion ?? null,
    });

    const existingByKey = this.store.getAuthorizationByIdempotencyKey(pact.pactId, idempotencyKey);
    if (existingByKey) {
      if (existingByKey.requestFingerprint !== requestFingerprint) {
        fail(
          'IDEMPOTENCY_KEY_REUSED',
          `Idempotency key "${idempotencyKey}" was already used for a different authorization on pact ${pact.pactId}.`,
          { pactId: pact.pactId, idempotencyKey, authorizationId: existingByKey.authorizationId },
        );
      }
      await this.assertAuthorizationStillCurrent(pact, existingByKey);
      this.emit({
        type: 'release.authorization_duplicate',
        pactId: pact.pactId,
        authorizationId: existingByKey.authorizationId,
        revision: existingByKey.revision,
        observedAt: this.deps.clock.nowSeconds(),
      });
      return { authorization: existingByKey, duplicate: true };
    }

    if (input.actor !== pact.buyer) {
      fail(
        'BUYER_ROLE_REQUIRED',
        `Only the buyer of pact ${pact.pactId} may authorize fund release.`,
        { pactId: pact.pactId, actor: input.actor },
      );
    }

    this.validatePactPartiesAndEscrow(pact);
    const policy = resolveAcceptedPolicy(pact, this.deps.policies);
    assertSupportedNetwork(pact, policy);
    assertSupportedAsset(pact, policy);

    // Check dispute/freeze and mutual cancellation before approving.
    this.assertNotDisputedOrFrozen(pact, input.revision);
    this.assertNotCancelled(pact.pactId);
    assertFundedAndOpen(pact);

    this.assertTermsAcceptedAndMatched(pact, input.termsDigest);
    this.assertFundingReceiptIfPresent(pact);

    const latest = this.deps.delivery.latestRevision(pact.pactId);
    if (!latest) {
      fail('APPROVAL_REQUIRED', `Pact ${pact.pactId} has no delivery revision to authorize.`, {
        pactId: pact.pactId,
        approvalState: 'no_delivery',
      });
    }

    if (input.revision !== latest.revision) {
      this.invalidateOpenAuthorizations(pact.pactId, 'delivery_changed');
      fail(
        'STALE_REVISION',
        `Pact ${pact.pactId} latest revision is ${latest.revision}; cannot authorize revision ${input.revision}.`,
        {
          pactId: pact.pactId,
          requestedRevision: input.revision,
          latestRevision: latest.revision,
        },
      );
    }

    if (input.contentDigest !== latest.contentDigest) {
      fail(
        'DIGEST_MISMATCH',
        `Content digest does not match latest revision ${latest.revision} of pact ${pact.pactId}.`,
        {
          pactId: pact.pactId,
          revision: latest.revision,
          expectedContentDigest: latest.contentDigest,
          receivedContentDigest: input.contentDigest,
        },
      );
    }

    if (input.evidenceDigest !== undefined && input.evidenceDigest !== latest.evidenceDigest) {
      fail(
        'DIGEST_MISMATCH',
        `Evidence digest does not match latest revision ${latest.revision} of pact ${pact.pactId}.`,
        {
          pactId: pact.pactId,
          revision: latest.revision,
          expectedEvidenceDigest: latest.evidenceDigest,
          receivedEvidenceDigest: input.evidenceDigest,
        },
      );
    }

    const approvalState = this.deps.delivery.getSettlementApprovalState(pact.pactId);
    if (approvalState.status === 'approval_stale') {
      this.invalidateOpenAuthorizations(pact.pactId, 'delivery_changed');
      fail(
        'STALE_REVISION',
        `Pact ${pact.pactId} has a stale delivery approval (approved ${approvalState.approval.revision}, latest ${approvalState.revision.revision}).`,
        {
          pactId: pact.pactId,
          approvedRevision: approvalState.approval.revision,
          latestRevision: approvalState.revision.revision,
        },
      );
    }

    if (approvalState.status === 'awaiting_approval') {
      if (this.deps.delivery.approveDelivery) {
        this.deps.delivery.approveDelivery({
          pactId: pact.pactId,
          actor: input.actor,
          revision: latest.revision,
          contentDigest: latest.contentDigest,
        });
      } else {
        fail(
          'APPROVAL_REQUIRED',
          `Pact ${pact.pactId} revision ${latest.revision} has not been approved by the buyer.`,
          { pactId: pact.pactId, revision: latest.revision },
        );
      }
    } else if (approvalState.status === 'approved') {
      if (
        approvalState.approval.buyer !== pact.buyer ||
        approvalState.approval.revision !== latest.revision ||
        approvalState.approval.contentDigest !== latest.contentDigest
      ) {
        fail(
          'APPROVAL_INVALIDATED',
          `Existing delivery approval on pact ${pact.pactId} does not match current buyer/revision.`,
          { pactId: pact.pactId, revision: latest.revision },
        );
      }
    }

    const escrowState = await this.fetchValidatedProviderEscrow(pact, {
      expectedProviderId: input.expectedProviderId,
      expectedProviderVersion: input.expectedProviderVersion,
    });

    // Supersede any older still-open authorizations on this pact.
    this.invalidateOpenAuthorizations(pact.pactId, 'superseded');

    const now = this.deps.clock.nowSeconds();
    const expiresAt = now + ttlSeconds;
    const existingList = this.store.listAuthorizations(pact.pactId);
    const nonce = existingList.length + 1;

    const authorizationDigest = digestCanonical({
      pactId: pact.pactId,
      buyer: pact.buyer,
      seller: pact.seller,
      network: pact.network,
      escrowAddress: pact.escrowAddress,
      asset: assetKey(pact.asset),
      amount: pact.amount,
      termsDigest: pact.termsDigest,
      revision: latest.revision,
      contentDigest: latest.contentDigest,
      evidenceDigest: latest.evidenceDigest,
      policyId: policy.policyId,
      policyVersion: policy.version,
      providerRoles: escrowState.roles,
      nonce,
    });
    const authorizationId = `relauth-${authorizationDigest.slice(0, 24)}`;

    const authorization: ReleaseAuthorization = Object.freeze({
      authorizationId,
      authorizationDigest,
      pactId: pact.pactId,
      buyer: pact.buyer,
      seller: pact.seller,
      network: pact.network,
      escrowAddress: pact.escrowAddress,
      asset: Object.freeze({ ...pact.asset }),
      amount: pact.amount,
      termsDigest: pact.termsDigest,
      revision: latest.revision,
      contentDigest: latest.contentDigest,
      evidenceDigest: latest.evidenceDigest,
      policyId: policy.policyId,
      policyVersion: policy.version,
      providerRoles: freezeProviderRoles(escrowState.roles),
      nonce,
      idempotencyKey,
      requestFingerprint,
      issuedAt: now,
      expiresAt,
      status: 'authorized',
      invalidatedAt: null,
      invalidationReason: null,
    });

    this.store.saveAuthorization(authorization);
    this.emit({
      type: 'release.authorized',
      pactId: pact.pactId,
      authorizationId: authorization.authorizationId,
      authorizationDigest: authorization.authorizationDigest,
      revision: authorization.revision,
      contentDigest: authorization.contentDigest,
      termsDigest: authorization.termsDigest,
      issuedAt: authorization.issuedAt,
      expiresAt: authorization.expiresAt,
    });

    return { authorization, duplicate: false };
  }

  /**
   * Executes a previously authorized release after validating live state,
   * provider role mapping, transaction integrity, signer authority, sequence,
   * and bounded timeout before signing or submitting.
   */
  async executeRelease(input: ExecuteReleaseInput): Promise<ExecuteReleaseResult> {
    assertNoSecretMaterial(input, 'executeRelease input');

    const pact = this.requirePact(input.pactId);
    const idempotencyKey = normalizeKey(input.idempotencyKey, 'executeRelease');

    const timeoutSeconds = input.timeoutSeconds ?? this.defaultTxTimeoutSeconds;
    if (
      !Number.isInteger(timeoutSeconds) ||
      timeoutSeconds <= 0 ||
      timeoutSeconds > this.maxTxTimeoutSeconds
    ) {
      fail(
        'TRANSACTION_TIMEOUT',
        `timeoutSeconds must be a positive integer <= ${this.maxTxTimeoutSeconds}.`,
        { pactId: pact.pactId, timeoutSeconds, maxTimeoutSeconds: this.maxTxTimeoutSeconds },
      );
    }

    const requestFingerprint = digestCanonical({
      pactId: pact.pactId,
      actor: input.actor,
      authorizationId: input.authorizationId,
      expectedAuthorizationDigest: input.expectedAuthorizationDigest ?? null,
    });

    const existingReceipt = this.store.getReceipt(pact.pactId, idempotencyKey);
    if (existingReceipt) {
      if (existingReceipt.requestFingerprint !== requestFingerprint) {
        fail(
          'IDEMPOTENCY_KEY_REUSED',
          `Idempotency key "${idempotencyKey}" was already used for a different release on pact ${pact.pactId}.`,
          { pactId: pact.pactId, idempotencyKey },
        );
      }
      this.emit({
        type: 'release.execution_duplicate',
        pactId: pact.pactId,
        authorizationId: existingReceipt.authorizationId,
        transactionHash: existingReceipt.transactionHash,
        observedAt: this.deps.clock.nowSeconds(),
      });
      return { receipt: existingReceipt, duplicate: true, recovered: false };
    }

    if (input.actor !== pact.buyer) {
      fail(
        'BUYER_ROLE_REQUIRED',
        `Only the buyer of pact ${pact.pactId} may execute fund release.`,
        { pactId: pact.pactId, actor: input.actor },
      );
    }

    const authorization = this.store.getAuthorization(pact.pactId, input.authorizationId);
    if (!authorization) {
      fail(
        'AUTHORIZATION_NOT_FOUND',
        `Release authorization ${input.authorizationId} was not found for pact ${pact.pactId}.`,
        { pactId: pact.pactId, authorizationId: input.authorizationId },
      );
    }

    if (
      input.expectedAuthorizationDigest !== undefined &&
      input.expectedAuthorizationDigest !== authorization.authorizationDigest
    ) {
      fail(
        'DIGEST_MISMATCH',
        `Authorization digest mismatch for ${authorization.authorizationId} on pact ${pact.pactId}.`,
        {
          pactId: pact.pactId,
          authorizationId: authorization.authorizationId,
          expectedDigest: authorization.authorizationDigest,
          receivedDigest: input.expectedAuthorizationDigest,
        },
      );
    }

    // Fund conservation: never allow a second release for a pact that already released.
    const completedForPact = this.store.getCompletedReceiptByPact(pact.pactId);
    if (completedForPact) {
      fail(
        'PACT_ALREADY_SETTLED',
        `Pact ${pact.pactId} has already released funds (tx: ${completedForPact.transactionHash}).`,
        {
          pactId: pact.pactId,
          transactionHash: completedForPact.transactionHash,
        },
      );
    }

    if (authorization.status === 'released') {
      fail(
        'REPLAY_DETECTED',
        `Authorization ${authorization.authorizationId} has already been consumed.`,
        { pactId: pact.pactId, authorizationId: authorization.authorizationId },
      );
    }

    const existingReservation = this.store.getReservation(pact.pactId, idempotencyKey);
    if (existingReservation) {
      if (existingReservation.requestFingerprint !== requestFingerprint) {
        fail(
          'IDEMPOTENCY_KEY_REUSED',
          `Idempotency key "${idempotencyKey}" is reserved for a different release attempt.`,
          { pactId: pact.pactId, idempotencyKey },
        );
      }
      if (existingReservation.status !== 'failed_recoverable') {
        fail(
          'RELEASE_IN_PROGRESS',
          `Release attempt "${idempotencyKey}" for pact ${pact.pactId} is already in state ${existingReservation.status}; reconcile before retrying.`,
          {
            pactId: pact.pactId,
            idempotencyKey,
            reservationStatus: existingReservation.status,
            transactionHash: existingReservation.transactionHash,
          },
        );
      }
    }

    // Re-verify live pact, terms, delivery, dispute, policy, and provider escrow state.
    await this.assertAuthorizationStillCurrent(pact, authorization);

    const now = this.deps.clock.nowSeconds();
    const reservation: ReleaseReservation = Object.freeze({
      pactId: pact.pactId,
      idempotencyKey,
      authorizationId: authorization.authorizationId,
      requestFingerprint,
      amount: pact.amount,
      status: 'pending_preparation',
      sequence: null,
      transactionHash: null,
      createdAt: now,
      updatedAt: now,
    });

    if (!this.store.reserveExecution(reservation)) {
      fail(
        'RELEASE_IN_PROGRESS',
        `Another release execution is already in progress for pact ${pact.pactId}.`,
        { pactId: pact.pactId, idempotencyKey },
      );
    }

    let preparedTx: PreparedReleaseTransaction;
    let signedTx: SignedReleaseTransaction;

    try {
      const minTime = now;
      const maxTime = now + timeoutSeconds;

      try {
        preparedTx = await this.deps.provider.prepareRelease({
          authorization,
          idempotencyKey,
          minTime,
          maxTime,
          expectedSequence: input.expectedSequence,
        });
      } catch (error) {
        if (isSettlementError(error)) throw error;
        fail(
          'PROVIDER_OUTAGE',
          `Provider failed while preparing release transaction for pact ${pact.pactId}.`,
          { pactId: pact.pactId, authorizationId: authorization.authorizationId, stage: 'prepare' },
        );
      }

      await this.validatePreparedReleaseTransaction(
        pact,
        authorization,
        preparedTx,
        input.expectedSequence,
      );

      signedTx = await this.deps.signer.signRelease(preparedTx, authorization);
      this.validateSignedReleaseTransaction(pact, preparedTx, signedTx);
    } catch (error) {
      // Nothing was signed-and-submitted to the network yet, so releasing the
      // pre-submission reservation keeps retry safe without risking double spend.
      this.store.releaseReservation(pact.pactId, idempotencyKey);
      throw error;
    }

    // Crossed submission threshold: keep reservation until confirmed or explicitly reconciled.
    const pendingSubmission: ReleaseReservation = Object.freeze({
      ...reservation,
      status: 'pending_submission',
      sequence: preparedTx.sequence,
      updatedAt: this.deps.clock.nowSeconds(),
    });
    this.store.updateReservation(pendingSubmission);

    let submission: ProviderReleaseSubmission;
    try {
      submission = await this.deps.provider.submitRelease({
        authorization,
        preparedTx,
        signedTx,
        idempotencyKey,
      });
    } catch (error) {
      if (isSettlementError(error)) {
        throw error;
      }
      this.emit({
        type: 'release.submission_ambiguous',
        pactId: pact.pactId,
        authorizationId: authorization.authorizationId,
        idempotencyKey,
        transactionHash: null,
        observedAt: this.deps.clock.nowSeconds(),
      });
      fail(
        'PROVIDER_OUTAGE',
        `Provider submission failed or timed out for pact ${pact.pactId}; reconcile before retrying.`,
        {
          pactId: pact.pactId,
          authorizationId: authorization.authorizationId,
          idempotencyKey,
          recoverable: true,
        },
      );
    }

    assertNoSecretMaterial(submission, 'provider release submission');
    if (!isHexDigest(submission.transactionHash)) {
      this.quarantineContradiction(
        pact.pactId,
        authorization.authorizationId,
        pendingSubmission,
        'invalid_transaction_hash',
      );
      fail(
        'CONTRADICTORY_PROVIDER_STATE',
        `Provider returned a malformed transaction hash for pact ${pact.pactId}.`,
        { pactId: pact.pactId, idempotencyKey },
      );
    }

    const withHash: ReleaseReservation = Object.freeze({
      ...pendingSubmission,
      transactionHash: submission.transactionHash,
      updatedAt: this.deps.clock.nowSeconds(),
    });
    this.store.updateReservation(withHash);

    if (submission.events && submission.events.length > 0) {
      this.validateProviderEvents(
        pact,
        authorization,
        submission.transactionHash,
        submission.events,
        withHash,
      );
    }

    let postEscrow: ProviderEscrowState;
    try {
      postEscrow = await this.deps.provider.getEscrowState(pact.escrowAddress, pact.asset);
    } catch (error) {
      if (isSettlementError(error)) throw error;
      this.emit({
        type: 'release.submission_ambiguous',
        pactId: pact.pactId,
        authorizationId: authorization.authorizationId,
        idempotencyKey,
        transactionHash: submission.transactionHash,
        observedAt: this.deps.clock.nowSeconds(),
      });
      fail(
        'PROVIDER_OUTAGE',
        `Provider failed while verifying post-release escrow balance for pact ${pact.pactId}; reconcile before retrying.`,
        {
          pactId: pact.pactId,
          authorizationId: authorization.authorizationId,
          idempotencyKey,
          transactionHash: submission.transactionHash,
          recoverable: true,
        },
      );
    }

    this.assertPostReleaseConservation(pact, authorization, postEscrow, withHash);

    const receipt = this.finalizeReleaseSuccess(
      pact,
      authorization,
      idempotencyKey,
      requestFingerprint,
      preparedTx.sequence,
      submission.transactionHash,
      submission.ledger ?? null,
    );

    return { receipt, duplicate: false, recovered: false };
  }

  /**
   * Reconciles an ambiguous or interrupted release attempt against the provider
   * and escrow state, verifying event consistency and fund conservation.
   */
  async reconcileRelease(input: ReconcileReleaseInput): Promise<ReconcileReleaseResult> {
    assertNoSecretMaterial(input, 'reconcileRelease input');

    const pact = this.requirePact(input.pactId);
    const idempotencyKey = normalizeKey(input.idempotencyKey, 'reconcileRelease');

    const existingReceipt = this.store.getReceipt(pact.pactId, idempotencyKey);
    if (existingReceipt) {
      return { status: 'confirmed', receipt: existingReceipt, recovered: false };
    }

    const reservation = this.store.getReservation(pact.pactId, idempotencyKey);
    if (!reservation) {
      fail(
        'AUTHORIZATION_NOT_FOUND',
        `No release reservation found for pact ${pact.pactId} and key "${idempotencyKey}".`,
        { pactId: pact.pactId, idempotencyKey },
      );
    }

    const authorization = this.store.getAuthorization(pact.pactId, reservation.authorizationId);
    if (!authorization) {
      fail(
        'AUTHORIZATION_NOT_FOUND',
        `Release authorization ${reservation.authorizationId} was not found for pact ${pact.pactId}.`,
        { pactId: pact.pactId, authorizationId: reservation.authorizationId },
      );
    }

    let subStatus: ProviderSubmissionStatus;
    let escrowState: ProviderEscrowState;
    try {
      subStatus = await this.deps.provider.getSubmissionStatus({
        pactId: pact.pactId,
        escrowAddress: pact.escrowAddress,
        idempotencyKey,
        transactionHash: reservation.transactionHash ?? undefined,
      });
      escrowState = await this.deps.provider.getEscrowState(pact.escrowAddress, pact.asset);
    } catch (error) {
      if (isSettlementError(error)) throw error;
      fail(
        'PROVIDER_OUTAGE',
        `Provider unavailable while reconciling release "${idempotencyKey}" for pact ${pact.pactId}.`,
        {
          pactId: pact.pactId,
          idempotencyKey,
          authorizationId: authorization.authorizationId,
          recoverable: true,
        },
      );
    }

    assertNoSecretMaterial(subStatus, 'provider submission status');
    assertNoSecretMaterial(escrowState, 'provider escrow state');

    if (subStatus.status === 'pending') {
      if (
        escrowState.status === 'released' ||
        escrowState.status === 'refunded' ||
        escrowState.status === 'disputed'
      ) {
        this.quarantineContradiction(
          pact.pactId,
          authorization.authorizationId,
          reservation,
          `pending_submission_contradicts_escrow_${escrowState.status}`,
        );
        fail(
          'CONTRADICTORY_PROVIDER_STATE',
          `Provider reports pending submission while escrow is already "${escrowState.status}".`,
          { pactId: pact.pactId, idempotencyKey, escrowStatus: escrowState.status },
        );
      }
      return { status: 'pending', receipt: null, recovered: false };
    }

    if (
      subStatus.status === 'failed' ||
      subStatus.status === 'expired' ||
      subStatus.status === 'not_found'
    ) {
      const hasReleasedEvent = subStatus.events?.some((e) => e.type === 'released') ?? false;
      if (
        hasReleasedEvent ||
        escrowState.status === 'released' ||
        escrowState.balance !== pact.amount
      ) {
        this.quarantineContradiction(
          pact.pactId,
          authorization.authorizationId,
          reservation,
          `failed_status_contradicts_escrow_${escrowState.status}`,
        );
        fail(
          'CONTRADICTORY_PROVIDER_STATE',
          `Provider reports "${subStatus.status}" for pact ${pact.pactId}, but escrow state/balance indicates funds moved.`,
          {
            pactId: pact.pactId,
            idempotencyKey,
            submissionStatus: subStatus.status,
            escrowStatus: escrowState.status,
            observedBalance: escrowState.balance.toString(10),
          },
        );
      }

      const resetReservation: ReleaseReservation = Object.freeze({
        ...reservation,
        status: 'failed_recoverable',
        updatedAt: this.deps.clock.nowSeconds(),
      });
      this.store.updateReservation(resetReservation);
      this.emit({
        type: 'release.recovery_reset',
        pactId: pact.pactId,
        authorizationId: authorization.authorizationId,
        idempotencyKey,
        status: subStatus.status,
        observedAt: resetReservation.updatedAt,
      });
      return { status: 'failed_recoverable', receipt: null, recovered: false };
    }

    // subStatus.status === 'confirmed'
    const txHash = subStatus.transactionHash ?? reservation.transactionHash;
    if (!txHash || !isHexDigest(txHash)) {
      this.quarantineContradiction(
        pact.pactId,
        authorization.authorizationId,
        reservation,
        'confirmed_without_valid_tx_hash',
      );
      fail(
        'CONTRADICTORY_PROVIDER_STATE',
        `Provider confirmed release for pact ${pact.pactId} without a valid transaction hash.`,
        { pactId: pact.pactId, idempotencyKey },
      );
    }

    if (subStatus.events && subStatus.events.length > 0) {
      this.validateProviderEvents(pact, authorization, txHash, subStatus.events, reservation);
    }

    this.assertPostReleaseConservation(pact, authorization, escrowState, reservation);

    const sequence = reservation.sequence ?? 0n;
    const receipt = this.finalizeReleaseSuccess(
      pact,
      authorization,
      idempotencyKey,
      reservation.requestFingerprint,
      sequence,
      txHash,
      subStatus.ledger ?? null,
    );

    this.emit({
      type: 'release.recovered',
      pactId: pact.pactId,
      authorizationId: authorization.authorizationId,
      idempotencyKey,
      transactionHash: txHash,
      recoveredAt: receipt.releasedAt,
    });

    return { status: 'confirmed', receipt, recovered: true };
  }

  /** Explicitly invalidates open authorizations when a pact is disputed or modified. */
  invalidateAuthorizations(
    pactId: string,
    reason: AuthorizationInvalidationReason,
  ): readonly ReleaseAuthorization[] {
    return this.invalidateOpenAuthorizations(pactId, reason);
  }

  getAuthorization(pactId: string, authorizationId: string): ReleaseAuthorization | undefined {
    return this.store.getAuthorization(pactId, authorizationId);
  }

  getAuthorizations(pactId: string): readonly ReleaseAuthorization[] {
    return this.store.listAuthorizations(pactId);
  }

  getReleaseReceipt(pactId: string, idempotencyKey: string): ReleaseReceipt | undefined {
    return this.store.getReceipt(pactId, idempotencyKey);
  }

  getReleaseState(pactId: string): ReleaseStateSummary {
    const all = this.store.listAuthorizations(pactId);
    const active = [...all].reverse().find((entry) => entry.status === 'authorized') ?? null;
    const completedReceipt = this.store.getCompletedReceiptByPact(pactId) ?? null;
    const reservation = this.store.getReservation(pactId);
    const hasActiveReservation =
      reservation !== undefined &&
      (reservation.status === 'reserved' || reservation.status === 'pending_submission');
    return Object.freeze({
      pactId,
      activeAuthorization: active,
      completedReceipt,
      authorizationCount: all.length,
      hasActiveAuthorization: active !== null,
      hasActiveReservation,
      hasConfirmedRelease: completedReceipt !== null,
    });
  }

  private async assertAuthorizationStillCurrent(
    pact: PactSnapshot,
    authorization: ReleaseAuthorization,
  ): Promise<void> {
    if (authorization.status === 'invalidated') {
      fail(
        'APPROVAL_INVALIDATED',
        `Release authorization ${authorization.authorizationId} was invalidated (${authorization.invalidationReason ?? 'unknown'}).`,
        {
          pactId: pact.pactId,
          authorizationId: authorization.authorizationId,
          invalidationReason: authorization.invalidationReason,
        },
      );
    }
    if (authorization.status === 'expired') {
      fail(
        'AUTHORIZATION_EXPIRED',
        `Release authorization ${authorization.authorizationId} has expired.`,
        {
          pactId: pact.pactId,
          authorizationId: authorization.authorizationId,
          expiresAt: authorization.expiresAt,
        },
      );
    }

    const now = this.deps.clock.nowSeconds();
    if (now > authorization.expiresAt) {
      const expired: ReleaseAuthorization = Object.freeze({
        ...authorization,
        status: 'expired',
      });
      this.store.updateAuthorization(expired);
      this.emit({
        type: 'release.authorization_expired',
        pactId: pact.pactId,
        authorizationId: authorization.authorizationId,
        observedAt: now,
      });
      fail(
        'AUTHORIZATION_EXPIRED',
        `Release authorization ${authorization.authorizationId} expired at ${authorization.expiresAt}.`,
        {
          pactId: pact.pactId,
          authorizationId: authorization.authorizationId,
          expiresAt: authorization.expiresAt,
          observedAt: now,
        },
      );
    }

    this.validatePactPartiesAndEscrow(pact);
    const policy = resolveAcceptedPolicy(pact, this.deps.policies);
    assertSupportedNetwork(pact, policy);
    assertSupportedAsset(pact, policy);

    if (
      policy.policyId !== authorization.policyId ||
      policy.version !== authorization.policyVersion
    ) {
      this.invalidateSingle(authorization, 'terms_changed');
      fail(
        'POLICY_MISMATCH',
        `Accepted policy changed since authorization ${authorization.authorizationId} was issued.`,
        { pactId: pact.pactId, authorizationId: authorization.authorizationId },
      );
    }

    if (pact.lifecycle === 'frozen') {
      this.invalidateSingle(authorization, 'dispute_opened');
      fail(
        'PACT_FROZEN',
        `Pact ${pact.pactId} is frozen due to an active dispute; old approval cannot be consumed.`,
        { pactId: pact.pactId, authorizationId: authorization.authorizationId },
      );
    }

    const cancellation = this.deps.cancellations?.getCancellationState(pact.pactId);
    if (
      cancellation &&
      (cancellation.status === 'consented' ||
        cancellation.status === 'reserved' ||
        cancellation.status === 'refunded')
    ) {
      this.invalidateSingle(authorization, 'terms_changed');
      fail(
        cancellation.status === 'refunded' ? 'PACT_ALREADY_SETTLED' : 'CANCELLATION_IN_PROGRESS',
        `Pact ${pact.pactId} has an active or completed mutual cancellation (${cancellation.status}); release is blocked.`,
        { pactId: pact.pactId, authorizationId: authorization.authorizationId, cancellationStatus: cancellation.status },
      );
    }

    const dispute = this.deps.disputes?.getDisputeState(pact.pactId);
    if (dispute) {
      if (
        dispute.status === 'open' ||
        dispute.status === 'disputed' ||
        dispute.status === 'frozen'
      ) {
        this.invalidateSingle(authorization, 'dispute_opened');
        fail(
          'DELIVERY_DISPUTED',
          `Pact ${pact.pactId} has an active dispute (${dispute.status}); old approval cannot be consumed.`,
          {
            pactId: pact.pactId,
            authorizationId: authorization.authorizationId,
            disputeStatus: dispute.status,
          },
        );
      }
      if (
        dispute.status === 'resolved' &&
        dispute.disputedRevision === authorization.revision &&
        dispute.requiresReapproval !== false
      ) {
        this.invalidateSingle(authorization, 'dispute_opened');
        fail(
          'DELIVERY_DISPUTED',
          `Revision ${authorization.revision} of pact ${pact.pactId} was disputed and requires fresh approval.`,
          {
            pactId: pact.pactId,
            authorizationId: authorization.authorizationId,
            disputedRevision: dispute.disputedRevision,
          },
        );
      }
    }

    assertFundedAndOpen(pact);

    if (pact.termsDigest !== authorization.termsDigest) {
      this.invalidateSingle(authorization, 'terms_changed');
      fail(
        'TERMS_MISMATCH',
        `Pact ${pact.pactId} terms changed since authorization ${authorization.authorizationId} was issued.`,
        {
          pactId: pact.pactId,
          authorizationId: authorization.authorizationId,
          expectedTermsDigest: authorization.termsDigest,
          currentTermsDigest: pact.termsDigest,
        },
      );
    }
    this.assertTermsAcceptedAndMatched(pact, authorization.termsDigest);
    this.assertFundingReceiptIfPresent(pact);

    const latest = this.deps.delivery.latestRevision(pact.pactId);
    if (
      !latest ||
      latest.revision !== authorization.revision ||
      latest.contentDigest !== authorization.contentDigest ||
      latest.evidenceDigest !== authorization.evidenceDigest
    ) {
      this.invalidateSingle(authorization, 'delivery_changed');
      fail(
        'STALE_REVISION',
        `Delivery changed for pact ${pact.pactId}; authorization for revision ${authorization.revision} cannot be consumed.`,
        {
          pactId: pact.pactId,
          authorizationId: authorization.authorizationId,
          authorizedRevision: authorization.revision,
          latestRevision: latest?.revision ?? null,
        },
      );
    }

    const approvalState = this.deps.delivery.getSettlementApprovalState(pact.pactId);
    if (
      approvalState.status !== 'approved' ||
      approvalState.revision.revision !== authorization.revision
    ) {
      this.invalidateSingle(authorization, 'delivery_changed');
      fail(
        'STALE_REVISION',
        `Delivery approval state (${approvalState.status}) no longer matches authorization ${authorization.authorizationId}.`,
        {
          pactId: pact.pactId,
          authorizationId: authorization.authorizationId,
          approvalState: approvalState.status,
        },
      );
    }

    const escrowState = await this.fetchValidatedProviderEscrow(pact);
    if (
      escrowState.roles.providerId !== authorization.providerRoles.providerId ||
      escrowState.roles.providerVersion !== authorization.providerRoles.providerVersion ||
      escrowState.roles.releaseAuthority !== authorization.providerRoles.releaseAuthority ||
      escrowState.roles.sellerAddress !== authorization.providerRoles.sellerAddress
    ) {
      fail(
        'PROVIDER_ROLE_MISMATCH',
        `Provider role mapping drifted since authorization ${authorization.authorizationId} was issued.`,
        {
          pactId: pact.pactId,
          authorizationId: authorization.authorizationId,
          providerId: escrowState.roles.providerId,
        },
      );
    }
  }

  private async fetchValidatedProviderEscrow(
    pact: PactSnapshot,
    options: { expectedProviderId?: string; expectedProviderVersion?: string } = {},
  ): Promise<ProviderEscrowState> {
    let escrowState: ProviderEscrowState;
    try {
      escrowState = await this.deps.provider.getEscrowState(pact.escrowAddress, pact.asset);
    } catch (error) {
      if (isSettlementError(error)) throw error;
      fail(
        'PROVIDER_OUTAGE',
        `Provider unavailable while reading escrow state for pact ${pact.pactId}.`,
        { pactId: pact.pactId, escrowAddress: pact.escrowAddress, stage: 'getEscrowState' },
      );
    }

    assertNoSecretMaterial(escrowState, 'provider escrow state');

    if (escrowState.escrowAddress !== pact.escrowAddress) {
      fail(
        'CONTRACT_MISMATCH',
        `Provider returned escrow ${escrowState.escrowAddress}, expected ${pact.escrowAddress}.`,
        {
          pactId: pact.pactId,
          expectedEscrow: pact.escrowAddress,
          observedEscrow: escrowState.escrowAddress,
        },
      );
    }
    if (escrowState.network !== pact.network) {
      fail(
        'NETWORK_MISMATCH',
        `Provider escrow network ${escrowState.network} does not match pact network ${pact.network}.`,
        {
          pactId: pact.pactId,
          expectedNetwork: pact.network,
          observedNetwork: escrowState.network,
        },
      );
    }
    if (!assetsEqual(escrowState.asset, pact.asset)) {
      fail('ASSET_MISMATCH', `Provider escrow asset does not match pact ${pact.pactId} asset.`, {
        pactId: pact.pactId,
        expectedAsset: assetKey(pact.asset),
        observedAsset: safeAssetKey(escrowState.asset),
      });
    }
    if (escrowState.termsDigest !== undefined && escrowState.termsDigest !== pact.termsDigest) {
      fail('TERMS_MISMATCH', `Provider escrow terms digest disagrees with pact ${pact.pactId}.`, {
        pactId: pact.pactId,
        expectedTermsDigest: pact.termsDigest,
        observedTermsDigest: escrowState.termsDigest,
      });
    }

    validateProviderRoleMapping(pact, escrowState.roles);

    if (
      options.expectedProviderId !== undefined &&
      escrowState.roles.providerId !== options.expectedProviderId
    ) {
      fail(
        'PROVIDER_ROLE_MISMATCH',
        `Expected provider ${options.expectedProviderId}, got ${escrowState.roles.providerId}.`,
        {
          pactId: pact.pactId,
          expectedProviderId: options.expectedProviderId,
          observedProviderId: escrowState.roles.providerId,
        },
      );
    }
    if (
      options.expectedProviderVersion !== undefined &&
      escrowState.roles.providerVersion !== options.expectedProviderVersion
    ) {
      fail(
        'PROVIDER_ROLE_MISMATCH',
        `Expected provider version ${options.expectedProviderVersion}, got ${escrowState.roles.providerVersion}.`,
        {
          pactId: pact.pactId,
          expectedProviderVersion: options.expectedProviderVersion,
          observedProviderVersion: escrowState.roles.providerVersion,
        },
      );
    }

    if (escrowState.status === 'disputed') {
      fail(
        'DELIVERY_DISPUTED',
        `Provider escrow for pact ${pact.pactId} is disputed; release is blocked.`,
        { pactId: pact.pactId, escrowStatus: escrowState.status },
      );
    }
    if (
      escrowState.status === 'released' ||
      escrowState.status === 'refunded' ||
      escrowState.status === 'cancelled'
    ) {
      fail(
        'PACT_ALREADY_SETTLED',
        `Provider escrow for pact ${pact.pactId} is already in terminal state "${escrowState.status}".`,
        { pactId: pact.pactId, escrowStatus: escrowState.status },
      );
    }
    if (escrowState.status !== 'funded') {
      fail(
        'PACT_NOT_FUNDED',
        `Provider escrow for pact ${pact.pactId} is not funded (status: ${escrowState.status}).`,
        { pactId: pact.pactId, escrowStatus: escrowState.status },
      );
    }
    if (escrowState.balance <= 0n) {
      fail('PACT_NOT_FUNDED', `Provider escrow balance for pact ${pact.pactId} is empty.`, {
        pactId: pact.pactId,
        observedBalance: escrowState.balance.toString(10),
      });
    }
    if (escrowState.balance < pact.amount) {
      fail(
        'PARTIAL_FUNDING',
        `Provider escrow for pact ${pact.pactId} is partially funded (${escrowState.balance.toString(10)} < ${pact.amount.toString(10)}).`,
        {
          pactId: pact.pactId,
          expectedAmount: pact.amount.toString(10),
          observedBalance: escrowState.balance.toString(10),
        },
      );
    }
    if (escrowState.balance !== pact.amount) {
      fail(
        'AMOUNT_MISMATCH',
        `Provider escrow balance (${escrowState.balance.toString(10)}) does not equal agreed amount (${pact.amount.toString(10)}).`,
        {
          pactId: pact.pactId,
          expectedAmount: pact.amount.toString(10),
          observedBalance: escrowState.balance.toString(10),
        },
      );
    }

    return escrowState;
  }

  private async validatePreparedReleaseTransaction(
    pact: PactSnapshot,
    authorization: ReleaseAuthorization,
    tx: PreparedReleaseTransaction,
    expectedSequence?: bigint,
  ): Promise<void> {
    assertNoSecretMaterial(tx, 'prepared release transaction');

    if (!tx || typeof tx !== 'object') {
      fail('MALFORMED_TRANSACTION', 'Prepared transaction payload is missing.', {
        pactId: pact.pactId,
      });
    }
    if (tx.pactId !== pact.pactId) {
      fail('MALFORMED_TRANSACTION', 'Prepared transaction pactId mismatch.', {
        pactId: pact.pactId,
        observedPactId: tx.pactId,
      });
    }

    const expectedPassphrase = expectedNetworkPassphrase(
      pact.network,
      this.deps.config?.customNetworkPassphrase,
    );
    if (tx.network !== pact.network || tx.networkPassphrase !== expectedPassphrase) {
      fail(
        'NETWORK_MISMATCH',
        `Prepared transaction network/passphrase disagrees with pact ${pact.pactId}.`,
        {
          pactId: pact.pactId,
          expectedNetwork: pact.network,
          observedNetwork: tx.network,
        },
      );
    }

    if (!isValidEscrowAddress(tx.contractAddress) || tx.contractAddress !== pact.escrowAddress) {
      fail(
        'CONTRACT_MISMATCH',
        `Prepared transaction contract ${tx.contractAddress} does not match bound escrow ${pact.escrowAddress}.`,
        {
          pactId: pact.pactId,
          expectedContract: pact.escrowAddress,
          observedContract: tx.contractAddress,
        },
      );
    }

    if (typeof tx.method !== 'string' || tx.method !== this.expectedMethod) {
      fail(
        'MALFORMED_TRANSACTION',
        `Prepared transaction method "${String(tx.method)}" does not match expected "${this.expectedMethod}".`,
        {
          pactId: pact.pactId,
          expectedMethod: this.expectedMethod,
          observedMethod: String(tx.method),
        },
      );
    }

    if (!isValidAssetRef(tx.asset) || !assetsEqual(tx.asset, pact.asset)) {
      fail(
        'ASSET_MISMATCH',
        `Prepared transaction asset/issuer does not match pact ${pact.pactId}.`,
        {
          pactId: pact.pactId,
          expectedAsset: assetKey(pact.asset),
          observedAsset: safeAssetKey(tx.asset),
        },
      );
    }

    if (typeof tx.amount !== 'bigint' || tx.amount <= 0n || tx.amount !== pact.amount) {
      fail(
        'AMOUNT_MISMATCH',
        `Prepared transaction amount does not equal pact ${pact.pactId} agreed amount.`,
        {
          pactId: pact.pactId,
          expectedAmount: pact.amount.toString(10),
          observedAmount:
            typeof tx.amount === 'bigint' ? tx.amount.toString(10) : String(tx.amount),
        },
      );
    }

    if (
      !isValidAccountAddress(tx.sourceAccount) ||
      tx.sourceAccount !== pact.buyer ||
      tx.sourceAccount !== authorization.providerRoles.releaseAuthority
    ) {
      fail(
        'SIGNER_AUTHORITY_INVALID',
        `Prepared transaction source account does not match buyer release authority for pact ${pact.pactId}.`,
        { pactId: pact.pactId },
      );
    }

    if (
      !isValidAccountAddress(tx.payeeAddress) ||
      tx.payeeAddress !== pact.seller ||
      tx.payeeAddress !== authorization.providerRoles.sellerAddress
    ) {
      fail(
        'PROVIDER_ROLE_MISMATCH',
        `Prepared transaction payee does not match seller for pact ${pact.pactId}.`,
        { pactId: pact.pactId },
      );
    }

    if (!Array.isArray(tx.requiredSigners) || tx.requiredSigners.length === 0) {
      fail(
        'SIGNER_AUTHORITY_INVALID',
        `Prepared transaction for pact ${pact.pactId} has no required signers.`,
        { pactId: pact.pactId },
      );
    }
    for (const signer of tx.requiredSigners) {
      if (!isValidAccountAddress(signer)) {
        fail(
          'SIGNER_AUTHORITY_INVALID',
          `Prepared transaction lists an invalid signer address for pact ${pact.pactId}.`,
          { pactId: pact.pactId },
        );
      }
    }
    if (!tx.requiredSigners.includes(pact.buyer) || tx.requiredSigners.includes(pact.seller)) {
      fail(
        'SIGNER_AUTHORITY_INVALID',
        `Prepared transaction required signers violate buyer-only release authority on pact ${pact.pactId}.`,
        { pactId: pact.pactId },
      );
    }

    if (typeof tx.sequence !== 'bigint' || tx.sequence <= 0n) {
      fail(
        'SEQUENCE_MISMATCH',
        `Prepared transaction has invalid sequence number for pact ${pact.pactId}.`,
        { pactId: pact.pactId },
      );
    }
    if (expectedSequence !== undefined && tx.sequence !== expectedSequence) {
      fail(
        'SEQUENCE_MISMATCH',
        `Prepared transaction sequence ${tx.sequence.toString(10)} does not match expected ${expectedSequence.toString(10)}.`,
        {
          pactId: pact.pactId,
          expectedSequence: expectedSequence.toString(10),
          observedSequence: tx.sequence.toString(10),
        },
      );
    }
    if (this.store.isSequenceConsumed(tx.sourceAccount, tx.sequence)) {
      fail(
        'REPLAY_DETECTED',
        `Transaction sequence ${tx.sequence.toString(10)} was already consumed for buyer on pact ${pact.pactId}.`,
        { pactId: pact.pactId, sequence: tx.sequence.toString(10) },
      );
    }

    const now = this.deps.clock.nowSeconds();
    if (
      !Number.isInteger(tx.minTime) ||
      !Number.isInteger(tx.maxTime) ||
      tx.minTime < 0 ||
      tx.maxTime <= 0 ||
      tx.maxTime < tx.minTime
    ) {
      fail(
        'TRANSACTION_TIMEOUT',
        `Prepared transaction has invalid or unbounded timebounds for pact ${pact.pactId}.`,
        { pactId: pact.pactId, minTime: tx.minTime, maxTime: tx.maxTime },
      );
    }
    if (now < tx.minTime || now > tx.maxTime) {
      fail(
        'TRANSACTION_TIMEOUT',
        `Prepared transaction is outside its valid timebounds window for pact ${pact.pactId}.`,
        { pactId: pact.pactId, now, minTime: tx.minTime, maxTime: tx.maxTime },
      );
    }
    if (tx.maxTime - now > this.maxTxTimeoutSeconds) {
      fail(
        'TRANSACTION_TIMEOUT',
        `Prepared transaction timeout exceeds maximum allowed window (${this.maxTxTimeoutSeconds}s).`,
        {
          pactId: pact.pactId,
          maxTime: tx.maxTime,
          now,
          maxAllowedSeconds: this.maxTxTimeoutSeconds,
        },
      );
    }

    if (
      tx.termsDigest !== authorization.termsDigest ||
      tx.revision !== authorization.revision ||
      tx.contentDigest !== authorization.contentDigest
    ) {
      fail(
        'MALFORMED_TRANSACTION',
        `Prepared transaction metadata does not match bound approval for pact ${pact.pactId}.`,
        { pactId: pact.pactId, authorizationId: authorization.authorizationId },
      );
    }

    const expectedPayloadDigest = computePreparedReleasePayloadDigest({
      pactId: tx.pactId,
      network: tx.network,
      networkPassphrase: tx.networkPassphrase,
      contractAddress: tx.contractAddress,
      method: tx.method,
      asset: tx.asset,
      amount: tx.amount,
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
    if (!isHexDigest(tx.payloadDigest) || tx.payloadDigest !== expectedPayloadDigest) {
      fail(
        'MALFORMED_TRANSACTION',
        `Prepared transaction payloadDigest failed integrity verification for pact ${pact.pactId}.`,
        {
          pactId: pact.pactId,
          expectedPayloadDigest,
          observedPayloadDigest: String(tx.payloadDigest),
        },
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
          `Prepared transaction envelopeXdr is not valid base64 XDR for pact ${pact.pactId}.`,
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

  private validateSignedReleaseTransaction(
    pact: PactSnapshot,
    preparedTx: PreparedReleaseTransaction,
    signed: SignedReleaseTransaction,
  ): void {
    assertNoSecretMaterial(signed, 'signed release transaction');

    if (!signed || typeof signed !== 'object') {
      fail('MALFORMED_TRANSACTION', 'Signer returned an empty signature response.', {
        pactId: pact.pactId,
      });
    }
    if (signed.signerPublicKey !== pact.buyer) {
      fail(
        'SIGNER_AUTHORITY_INVALID',
        `Signed transaction public key does not match buyer for pact ${pact.pactId}.`,
        { pactId: pact.pactId, signerPublicKey: signed.signerPublicKey },
      );
    }
    if (typeof signed.signedPayload !== 'string' || signed.signedPayload.trim().length === 0) {
      fail('MALFORMED_TRANSACTION', 'Signed transaction payload is empty.', {
        pactId: pact.pactId,
      });
    }
    if (signed.payloadDigest !== undefined && signed.payloadDigest !== preparedTx.payloadDigest) {
      fail(
        'MALFORMED_TRANSACTION',
        'Signed payload digest does not match prepared release transaction.',
        { pactId: pact.pactId },
      );
    }
  }

  private validateProviderEvents(
    pact: PactSnapshot,
    authorization: ReleaseAuthorization,
    expectedTxHash: string,
    events: readonly ProviderReleaseEvent[],
    reservation: ReleaseReservation,
  ): void {
    let releasedCount = 0;
    for (const event of events) {
      if (event.type !== 'released') {
        this.quarantineContradiction(
          pact.pactId,
          authorization.authorizationId,
          reservation,
          `contradictory_event_${event.type}`,
        );
        fail(
          'CONTRADICTORY_PROVIDER_STATE',
          `Contradictory "${event.type}" event observed during release of pact ${pact.pactId}.`,
          { pactId: pact.pactId, eventType: event.type, transactionHash: expectedTxHash },
        );
      }

      releasedCount += 1;
      if (
        event.escrowAddress !== pact.escrowAddress ||
        !assetsEqual(event.asset, pact.asset) ||
        event.amount !== pact.amount ||
        (event.payeeAddress !== undefined && event.payeeAddress !== pact.seller) ||
        (event.revision !== undefined && event.revision !== authorization.revision) ||
        (event.contentDigest !== undefined &&
          event.contentDigest !== authorization.contentDigest) ||
        (event.termsDigest !== undefined && event.termsDigest !== authorization.termsDigest) ||
        event.transactionHash !== expectedTxHash
      ) {
        this.quarantineContradiction(
          pact.pactId,
          authorization.authorizationId,
          reservation,
          'release_event_payload_mismatch',
        );
        fail(
          'CONTRADICTORY_PROVIDER_STATE',
          `Provider release event attributes contradict bound authorization for pact ${pact.pactId}.`,
          { pactId: pact.pactId, transactionHash: expectedTxHash },
        );
      }
    }

    if (releasedCount > 1) {
      this.quarantineContradiction(
        pact.pactId,
        authorization.authorizationId,
        reservation,
        'duplicate_released_events',
      );
      fail(
        'CONTRADICTORY_PROVIDER_STATE',
        `Multiple release events observed for single release of pact ${pact.pactId}.`,
        { pactId: pact.pactId, releasedCount, transactionHash: expectedTxHash },
      );
    }
  }

  private assertPostReleaseConservation(
    pact: PactSnapshot,
    authorization: ReleaseAuthorization,
    postEscrow: ProviderEscrowState,
    reservation: ReleaseReservation,
  ): void {
    assertNoSecretMaterial(postEscrow, 'post-release escrow state');

    if (
      postEscrow.escrowAddress !== pact.escrowAddress ||
      postEscrow.network !== pact.network ||
      !assetsEqual(postEscrow.asset, pact.asset)
    ) {
      this.quarantineContradiction(
        pact.pactId,
        authorization.authorizationId,
        reservation,
        'post_release_escrow_identity_mismatch',
      );
      fail(
        'CONTRADICTORY_PROVIDER_STATE',
        `Post-release escrow identity disagrees with pact ${pact.pactId}.`,
        { pactId: pact.pactId },
      );
    }

    if (postEscrow.status !== 'released') {
      this.quarantineContradiction(
        pact.pactId,
        authorization.authorizationId,
        reservation,
        `post_release_status_${postEscrow.status}`,
      );
      fail(
        'CONTRADICTORY_PROVIDER_STATE',
        `Escrow status after release is "${postEscrow.status}" instead of "released" for pact ${pact.pactId}.`,
        { pactId: pact.pactId, escrowStatus: postEscrow.status },
      );
    }

    if (postEscrow.balance !== 0n) {
      this.quarantineContradiction(
        pact.pactId,
        authorization.authorizationId,
        reservation,
        'fund_conservation_violation',
      );
      fail(
        'FUND_CONSERVATION_VIOLATION',
        `Fund conservation check failed for pact ${pact.pactId}: expected remaining escrow balance 0, observed ${postEscrow.balance.toString(10)}.`,
        {
          pactId: pact.pactId,
          expectedRemainingBalance: '0',
          observedRemainingBalance: postEscrow.balance.toString(10),
        },
      );
    }
  }

  private finalizeReleaseSuccess(
    pact: PactSnapshot,
    authorization: ReleaseAuthorization,
    idempotencyKey: string,
    requestFingerprint: string,
    sequence: bigint,
    transactionHash: string,
    ledger: number | null,
  ): ReleaseReceipt {
    const releasedAt = this.deps.clock.nowSeconds();
    const updatedAuth: ReleaseAuthorization = Object.freeze({
      ...authorization,
      status: 'released',
    });
    this.store.updateAuthorization(updatedAuth);
    if (sequence > 0n) {
      this.store.markSequenceConsumed(authorization.buyer, sequence);
    }

    const receipt: ReleaseReceipt = Object.freeze({
      pactId: pact.pactId,
      authorizationId: authorization.authorizationId,
      authorizationDigest: authorization.authorizationDigest,
      idempotencyKey,
      requestFingerprint,
      buyer: authorization.buyer,
      seller: authorization.seller,
      escrowAddress: authorization.escrowAddress,
      network: authorization.network,
      asset: authorization.asset,
      amount: authorization.amount,
      termsDigest: authorization.termsDigest,
      revision: authorization.revision,
      contentDigest: authorization.contentDigest,
      evidenceDigest: authorization.evidenceDigest,
      sequence,
      transactionHash,
      ledger,
      releasedAt,
    });
    this.store.completeReceipt(receipt);

    this.emit({
      type: 'release.confirmed',
      pactId: pact.pactId,
      authorizationId: authorization.authorizationId,
      revision: authorization.revision,
      contentDigest: authorization.contentDigest,
      termsDigest: authorization.termsDigest,
      amount: authorization.amount.toString(10),
      transactionHash,
      releasedAt,
    });

    return receipt;
  }

  private quarantineContradiction(
    pactId: string,
    authorizationId: string,
    reservation: ReleaseReservation,
    reason: string,
  ): void {
    const now = this.deps.clock.nowSeconds();
    this.store.updateReservation(
      Object.freeze({
        ...reservation,
        status: 'contradiction',
        updatedAt: now,
      }),
    );
    this.emit({
      type: 'release.contradiction_detected',
      pactId,
      authorizationId,
      idempotencyKey: reservation.idempotencyKey,
      reason,
      observedAt: now,
    });
  }

  private invalidateOpenAuthorizations(
    pactId: string,
    reason: AuthorizationInvalidationReason,
  ): readonly ReleaseAuthorization[] {
    const invalidated: ReleaseAuthorization[] = [];
    for (const entry of this.store.listAuthorizations(pactId)) {
      if (entry.status === 'authorized') {
        invalidated.push(this.invalidateSingle(entry, reason));
      }
    }
    return Object.freeze(invalidated);
  }

  private invalidateSingle(
    authorization: ReleaseAuthorization,
    reason: AuthorizationInvalidationReason,
  ): ReleaseAuthorization {
    const observedAt = this.deps.clock.nowSeconds();
    const updated: ReleaseAuthorization = Object.freeze({
      ...authorization,
      status: 'invalidated',
      invalidatedAt: observedAt,
      invalidationReason: reason,
    });
    this.store.updateAuthorization(updated);
    this.emit({
      type: 'release.authorization_invalidated',
      pactId: authorization.pactId,
      authorizationId: authorization.authorizationId,
      reason,
      revision: authorization.revision,
      observedAt,
    });
    return updated;
  }

  private validatePactPartiesAndEscrow(pact: PactSnapshot): void {
    if (!isValidAccountAddress(pact.buyer)) {
      fail('BUYER_ROLE_REQUIRED', `Pact ${pact.pactId} has an invalid buyer address.`, {
        pactId: pact.pactId,
      });
    }
    if (!isValidAccountAddress(pact.seller)) {
      fail('SELLER_ROLE_REQUIRED', `Pact ${pact.pactId} has an invalid seller address.`, {
        pactId: pact.pactId,
      });
    }
    if (pact.buyer === pact.seller) {
      fail(
        'PROVIDER_ROLE_MISMATCH',
        `Pact ${pact.pactId} buyer and seller cannot be the same address.`,
        { pactId: pact.pactId },
      );
    }
    if (!pact.escrowAddress || !isValidEscrowAddress(pact.escrowAddress)) {
      fail('ESCROW_NOT_BOUND', `Pact ${pact.pactId} has no valid bound escrow address.`, {
        pactId: pact.pactId,
      });
    }
    if (pact.amount <= 0n) {
      fail('AMOUNT_MISMATCH', `Pact ${pact.pactId} requires a positive settlement amount.`, {
        pactId: pact.pactId,
        amount: pact.amount.toString(10),
      });
    }
  }

  private assertNotDisputedOrFrozen(pact: PactSnapshot, revision: number): void {
    if (pact.lifecycle === 'frozen') {
      this.invalidateOpenAuthorizations(pact.pactId, 'dispute_opened');
      fail(
        'PACT_FROZEN',
        `Pact ${pact.pactId} is frozen while a dispute is open; release authorization is blocked.`,
        { pactId: pact.pactId, lifecycle: pact.lifecycle },
      );
    }
    const dispute = this.deps.disputes?.getDisputeState(pact.pactId);
    if (!dispute) return;
    if (dispute.status === 'open' || dispute.status === 'disputed' || dispute.status === 'frozen') {
      this.invalidateOpenAuthorizations(pact.pactId, 'dispute_opened');
      fail(
        'DELIVERY_DISPUTED',
        `Pact ${pact.pactId} has an active dispute (${dispute.status}); release authorization is blocked.`,
        { pactId: pact.pactId, disputeStatus: dispute.status },
      );
    }
    if (
      dispute.status === 'resolved' &&
      dispute.disputedRevision === revision &&
      dispute.requiresReapproval !== false
    ) {
      this.invalidateOpenAuthorizations(pact.pactId, 'dispute_opened');
      fail(
        'DELIVERY_DISPUTED',
        `Revision ${revision} of pact ${pact.pactId} was disputed and cannot reuse old approval.`,
        { pactId: pact.pactId, disputedRevision: dispute.disputedRevision },
      );
    }
  }

  private assertNotCancelled(pactId: string): void {
    const cancellation = this.deps.cancellations?.getCancellationState(pactId);
    if (
      cancellation &&
      (cancellation.status === 'consented' ||
        cancellation.status === 'reserved' ||
        cancellation.status === 'refunded')
    ) {
      this.invalidateOpenAuthorizations(pactId, 'terms_changed');
      fail(
        cancellation.status === 'refunded' ? 'PACT_ALREADY_SETTLED' : 'CANCELLATION_IN_PROGRESS',
        `Pact ${pactId} has an active or completed mutual cancellation (${cancellation.status}); release authorization is blocked.`,
        { pactId, cancellationStatus: cancellation.status },
      );
    }
  }

  private assertTermsAcceptedAndMatched(pact: PactSnapshot, inputTermsDigest: string): void {
    if (!isHexDigest(pact.termsDigest) || inputTermsDigest !== pact.termsDigest) {
      fail(
        'TERMS_MISMATCH',
        `Supplied termsDigest does not match pact ${pact.pactId} canonical terms digest.`,
        {
          pactId: pact.pactId,
          expectedTermsDigest: pact.termsDigest,
          receivedTermsDigest: inputTermsDigest,
        },
      );
    }

    const terms = this.deps.acceptedTerms.get(pact.pactId);
    if (
      !terms ||
      terms.pactId !== pact.pactId ||
      terms.digest !== pact.termsDigest ||
      !terms.buyerAccepted ||
      !terms.sellerAccepted
    ) {
      fail(
        'TERMS_NOT_ACCEPTED',
        `Both parties must have accepted the current terms before releasing pact ${pact.pactId}.`,
        { pactId: pact.pactId },
      );
    }
  }

  private assertFundingReceiptIfPresent(pact: PactSnapshot): void {
    const receipt = this.deps.fundingReceipts?.getCompletedByPact?.(pact.pactId);
    if (!receipt) {
      return;
    }
    if (receipt.amount < pact.amount) {
      fail(
        'PARTIAL_FUNDING',
        `Funding receipt for pact ${pact.pactId} is partial (${receipt.amount.toString(10)} < ${pact.amount.toString(10)}).`,
        {
          pactId: pact.pactId,
          expectedAmount: pact.amount.toString(10),
          fundedAmount: receipt.amount.toString(10),
        },
      );
    }
    if (receipt.amount !== pact.amount) {
      fail(
        'AMOUNT_MISMATCH',
        `Funding receipt amount does not match pact ${pact.pactId} agreed amount.`,
        {
          pactId: pact.pactId,
          expectedAmount: pact.amount.toString(10),
          fundedAmount: receipt.amount.toString(10),
        },
      );
    }
  }

  private requirePact(pactId: string): PactSnapshot {
    const pact = this.deps.pacts.get(pactId);
    if (!pact) {
      fail('PACT_NOT_FOUND', `Pact ${pactId} was not found.`, { pactId });
    }
    return pact;
  }

  private emit(event: ReleaseEvent): void {
    this.deps.onEvent?.(event);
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

function freezeProviderRoles(roles: ProviderRoleMapping): ProviderRoleMapping {
  return Object.freeze({
    ...roles,
    ...(roles.roleMap ? { roleMap: Object.freeze({ ...roles.roleMap }) } : {}),
  });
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

function assetsEqual(a: AssetRef, b: AssetRef): boolean {
  const aIssuer = a.issuer ?? null;
  const bIssuer = b.issuer ?? null;
  return a.code === b.code && aIssuer === bIssuer;
}

function safeAssetKey(asset: AssetRef): string {
  try {
    return assetKey(asset);
  } catch {
    return `${String(asset?.code ?? 'unknown')}:${String(asset?.issuer ?? 'invalid')}`;
  }
}
