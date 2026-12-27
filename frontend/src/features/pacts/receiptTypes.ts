/**
 * Private payment receipt contract types (PACT-102 / issue #444).
 *
 * Interface assumption (dependency PACT-082):
 *   GET /api/v1/pacts/:pactId/receipt
 * returns a versioned receipt (`receipt-082.v1`). PACT-082 owns the server
 * projection; this client only validates and renders it. Deterministic
 * fixtures stand in until the endpoint is deployed.
 *
 * Interface assumption (dependency PACT-067): public explorer references are
 * transaction hashes and ledger numbers only. Evidence bytes, private terms,
 * signatures and seed material are never part of a receipt.
 */

export type ReceiptNetwork = 'testnet' | 'futurenet' | 'mainnet' | 'custom';

export type ReceiptOutcome =
  | 'awaiting_funding'
  | 'funded'
  | 'delivery_submitted'
  | 'paid'
  | 'late_paid'
  | 'split_resolved'
  | 'refunded'
  | 'cancelled'
  | 'disputed';

export interface ReceiptAsset {
  readonly code: string;
  readonly issuer: string | null;
}

/**
 * Base-unit amounts as decimal strings (no floating point).
 * - `gross`: agreed/escrowed gross amount.
 * - `fee`: accepted protocol & network fee.
 * - `net`: seller payout once settled (0 before settlement).
 * - `refund`: buyer refund for refunded, cancelled and split outcomes.
 */
export interface ReceiptAmounts {
  readonly gross: string;
  readonly fee: string;
  readonly net: string;
  readonly refund?: string;
}

/** Public explorer reference only. Never a link to private evidence. */
export interface ReceiptExplorerReference {
  readonly transactionHash: string;
  readonly ledger?: number;
}

/** PACT-100 submission confirmation metadata; contains no evidence bytes or links. */
export interface ReceiptDeliveryConfirmation {
  readonly receiptId: string;
  readonly revisionId: string;
  readonly confirmedAt: string;
  readonly confirmedBy: string;
}

export interface PaymentReceipt {
  readonly apiVersion: 'v1';
  readonly receiptVersion: 'receipt-082.v1';
  readonly receiptId: string;
  readonly pactId: string;
  readonly network: ReceiptNetwork;
  readonly issuedAt: string;
  readonly outcome: ReceiptOutcome;
  readonly asset: ReceiptAsset;
  readonly decimals: number;
  readonly amounts: ReceiptAmounts;
  readonly buyer: string;
  readonly seller: string;
  readonly explorerRef: ReceiptExplorerReference | null;
  readonly deliveryConfirmation: ReceiptDeliveryConfirmation | null;
  readonly stale?: boolean;
}

export type ReceiptErrorCode =
  | 'NETWORK'
  | 'TIMEOUT'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'STALE'
  | 'VALIDATION'
  | 'SERVER'
  | 'ABORTED';

export class ReceiptApiError extends Error {
  readonly code: ReceiptErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    code: ReceiptErrorCode,
    message: string,
    options: { status?: number; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'ReceiptApiError';
    this.code = code;
    this.status = options.status;
    this.retryable =
      options.retryable ?? (code === 'NETWORK' || code === 'TIMEOUT' || code === 'SERVER');
  }
}
