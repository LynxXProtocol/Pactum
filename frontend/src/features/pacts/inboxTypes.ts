/**
 * Role-aware Payment Pacts Home Inbox contract types (PACT-099 / issue #440).
 *
 * Security boundary: inbox summaries deliberately omit private agreement terms,
 * evidence payloads, wallet seeds, and auth tokens. Only public operational
 * metadata required to route a buyer or seller to their next action is modeled.
 */

export type InboxRole = 'buyer' | 'seller';

export type InboxPactStatus =
  | 'draft'
  | 'awaiting_acceptance'
  | 'awaiting_funding'
  | 'funded'
  | 'delivered'
  | 'revision_requested'
  | 'approved'
  | 'disputed'
  | 'released'
  | 'refunded'
  | 'cancelled';

export type InboxFreshnessState = 'fresh' | 'reconciling' | 'stale' | 'unavailable';

export type InboxActionUrgency = 'action_required' | 'waiting_on_counterparty' | 'terminal';

export type InboxStatusFilter = 'action_required' | 'all' | InboxPactStatus;

export interface InboxNextAction {
  /** Machine-readable action identifier for routing */
  kind:
    | 'accept_terms'
    | 'fund_escrow'
    | 'submit_delivery'
    | 'submit_revision'
    | 'review_delivery'
    | 'execute_release'
    | 'respond_dispute'
    | 'wait_counterparty'
    | 'view_receipt';
  /** Short button/pill label shown in the inbox row */
  label: string;
  /** Whether the active role must act next, is waiting, or the pact is terminal */
  urgency: InboxActionUrgency;
  /** Accessible explanation of the next step */
  description: string;
}

export interface InboxAgreementItem {
  pactId: string;
  /** Public human-readable title (never private agreement terms) */
  title: string;
  role: InboxRole;
  status: InboxPactStatus;
  counterpartyAddress: string;
  /** Exact amount in stroops serialized as decimal string */
  amountStroops: string;
  assetCode: string;
  /** ISO-8601 timestamp used for deterministic descending sort */
  updatedAt: string;
  /** Optional ISO-8601 delivery or review deadline */
  dueAt?: string | null;
  freshness: InboxFreshnessState;
  lastSyncedAt?: string | null;
  snapshotLedger?: number | null;
  staleReason?: string | null;
}

export interface InboxPageRequest {
  walletAddress: string;
  role: InboxRole;
  cursor?: string | null;
  pageSize?: number;
  statusFilter?: InboxStatusFilter;
  snapshotId?: string | null;
  signal?: AbortSignal;
}

export interface InboxPageResponse {
  items: InboxAgreementItem[];
  nextCursor: string | null;
  totalCount: number;
  actionRequiredCount: number;
  snapshotId: string;
  freshness: InboxFreshnessState;
  syncedAt: string;
  staleReason?: string | null;
}

export interface InboxDataSource {
  fetchPage(request: InboxPageRequest): Promise<InboxPageResponse>;
}

export type InboxErrorCode =
  | 'NETWORK'
  | 'TIMEOUT'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'STALE_CURSOR'
  | 'SERVER'
  | 'ABORTED';

export class InboxApiError extends Error {
  readonly code: InboxErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    code: InboxErrorCode,
    message: string,
    options: { status?: number; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'InboxApiError';
    this.code = code;
    this.status = options.status;
    this.retryable =
      options.retryable ?? (code === 'NETWORK' || code === 'TIMEOUT' || code === 'SERVER');
  }
}
