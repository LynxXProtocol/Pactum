import type { PactFundingState } from '@pactum/domain';

/**
 * Approved versioned event schema identifiers:
 * - Registry (`stlmtv1`): PACT-044 (`contracts/registry/src/events.rs`, SETTLEMENT_LIFECYCLE_VERSION = 1)
 * - Provider (`escrow.v1`): PACT-029 (`packages/settlement/src/provider.ts`)
 */
export const REGISTRY_EVENT_TOPIC = 'stlmtv1' as const;
export const REGISTRY_EVENT_VERSION = 1 as const;
export const REGISTRY_EVENT_SCHEMA_VERSION = 'stlmtv1' as const;
export const PROVIDER_EVENT_SCHEMA_VERSION = 'escrow.v1' as const;

export const REGISTRY_SETTLEMENT_KINDS = [
  'created',
  'attested',
  'disputed',
  'resolved',
  'confirmed',
  'failed',
  'milestone_attested',
] as const;

export type RegistrySettlementKind = (typeof REGISTRY_SETTLEMENT_KINDS)[number];

export const PROVIDER_ESCROW_EVENT_KINDS = [
  'deployed',
  'funding_pending',
  'funded',
  'approved',
  'released',
  'refunded',
  'disputed',
  'cancelled',
] as const;

export type ProviderEscrowEventKind = (typeof PROVIDER_ESCROW_EVENT_KINDS)[number];

export type PaymentEventSource = 'registry' | 'provider';

export interface PaymentEventAsset {
  readonly code: string;
  readonly issuer: string | null;
}

export interface DecodedPaymentEventBase {
  readonly eventIdentity: string;
  readonly payloadDigest: string;
  readonly source: PaymentEventSource;
  readonly schemaVersion: string;
  readonly pactId: string;
  readonly operationId: string;
  readonly confirmed: true;
  readonly ledgerSequence: number;
  readonly ledgerHash?: string;
  readonly txHash?: string;
  readonly amountStroops: string;
  readonly asset?: PaymentEventAsset;
  readonly network?: string;
}

export interface DecodedRegistryPaymentEvent extends DecodedPaymentEventBase {
  readonly source: 'registry';
  readonly schemaVersion: typeof REGISTRY_EVENT_SCHEMA_VERSION;
  readonly kind: RegistrySettlementKind;
}

export interface DecodedProviderPaymentEvent extends DecodedPaymentEventBase {
  readonly source: 'provider';
  readonly schemaVersion: typeof PROVIDER_EVENT_SCHEMA_VERSION;
  readonly providerId: string;
  readonly providerEventId: string;
  readonly kind: ProviderEscrowEventKind;
  readonly escrowAddress?: string;
  readonly buyer?: string;
  readonly seller?: string;
}

export type CanonicalPaymentEvent = DecodedRegistryPaymentEvent | DecodedProviderPaymentEvent;

export interface PaymentProjectionRecord {
  readonly pactId: string;
  readonly paymentState: PactFundingState;
  readonly escrowStatus: string;
  readonly amountStroops: string;
  readonly assetCode: string | null;
  readonly assetIssuer: string | null;
  readonly escrowAddress: string | null;
  readonly buyer: string | null;
  readonly seller: string | null;
  readonly lastEventIdentity: string;
  readonly lastEventLedger: number;
  readonly lastOperationId: string;
  readonly updatedAt: string;
}

export type PaymentEventDecodeErrorCode =
  | 'UNSUPPORTED_EVENT_VERSION'
  | 'MALFORMED_EVENT_PAYLOAD'
  | 'UNCONFIRMED_EVENT'
  | 'INVALID_EVENT_IDENTITY'
  | 'INVALID_PACT_REFERENCE';

export class PaymentEventDecodeError extends Error {
  constructor(
    public readonly code: PaymentEventDecodeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PaymentEventDecodeError';
  }
}

export class PaymentEventConflictError extends Error {
  public readonly code = 'CONFLICTING_EVENT_PAYLOAD' as const;

  constructor(message: string) {
    super(message);
    this.name = 'PaymentEventConflictError';
  }
}

export class PaymentTransitionError extends Error {
  public readonly code = 'INVALID_STATE_TRANSITION' as const;

  constructor(message: string) {
    super(message);
    this.name = 'PaymentTransitionError';
  }
}

export type PaymentProjectionAuthErrorCode = 'UNAUTHORIZED' | 'FORBIDDEN' | 'PACT_NOT_FOUND';

export class PaymentProjectionAuthError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: PaymentProjectionAuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PaymentProjectionAuthError';
  }
}
