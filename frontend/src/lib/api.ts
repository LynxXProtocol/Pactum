import { publicEnv } from './publicEnv';
import { formatOnChainId, type OnChainId, type PactPaymentLifecycleV1 } from '@pactum/domain';
export type { PactPaymentLifecycleV1, PactPaymentState } from '@pactum/domain';

export type CommitmentStatus = 'Pending' | 'Fulfilled' | 'Late' | 'Breached' | 'Disputed';

// ── Versioned pact contract v1 (PACT-009) ───────────────────────────────────
// Additive only: the legacy `Commitment` types and functions below remain
// unchanged for existing callers. New code consumes `PactDtoV1`, where IDs,
// timestamps and amounts are canonical decimal strings so u64/i128 values
// never lose precision. Keep in sync with packages/domain/src/dto.ts.

export const PACT_CONTRACT_VERSION = 'pact-009.v1' as const;
export const PACT_API_VERSION = 'v1' as const;

export type PactLifecycleState =
  'pending' | 'active' | 'fulfilled' | 'late' | 'breached' | 'disputed' | 'refunded' | 'cancelled';

export type PactOutcome = 'fulfilled' | 'late' | 'breached';

export interface PactDtoV1 {
  contract_version: typeof PACT_CONTRACT_VERSION;
  id: string;
  issuer: string;
  counterparty: string;
  terms_hash: string;
  due_at: string;
  status: PactLifecycleState;
  outcome: PactOutcome | null;
  created_at: string | null;
  attested_at: string | null;
  encrypted: boolean;
  amount_minor: string | null;
  asset: string | null;
  /** Additive PACT-015 snapshot; null state means no authoritative source is attached. */
  payment_lifecycle?: PactPaymentLifecycleV1;
}

export interface PactListResponseV1 {
  contract_version: typeof PACT_CONTRACT_VERSION;
  api_version: typeof PACT_API_VERSION;
  items: PactDtoV1[];
  next_cursor: string | null;
  limit: number;
  has_more: boolean;
  filter: Record<string, string>;
}

export interface PactErrorEnvelopeV1 {
  contract_version: typeof PACT_CONTRACT_VERSION;
  api_version: typeof PACT_API_VERSION;
  error: {
    code: string;
    message: string;
    status: number;
    retryable: boolean;
    details: Record<string, string | number | boolean | null>;
    request_id?: string;
  };
}

const LIFECYCLE_BY_LEGACY_STATUS: Record<CommitmentStatus, PactLifecycleState> = {
  Pending: 'pending',
  Fulfilled: 'fulfilled',
  Late: 'late',
  Breached: 'breached',
  Disputed: 'disputed',
};

/**
 * Converts a legacy numeric `Commitment` into the versioned `pact-009.v1` DTO.
 * Fails closed when the id or timestamp is not a safe non-negative integer.
 */
export function toPactDtoV1(commitment: Commitment): PactDtoV1 {
  formatOnChainId(commitment.id);
  if (!Number.isSafeInteger(commitment.due_at) || commitment.due_at < 0) {
    throw new Error('Commitment due_at cannot be represented exactly as a string timestamp');
  }
  const createdAt = commitment.created_at === undefined ? null : String(commitment.created_at);
  return {
    contract_version: PACT_CONTRACT_VERSION,
    id: String(commitment.id),
    issuer: commitment.issuer,
    counterparty: commitment.counterparty,
    terms_hash: commitment.terms_hash,
    due_at: String(commitment.due_at),
    status: LIFECYCLE_BY_LEGACY_STATUS[commitment.status],
    outcome:
      commitment.outcome === null || commitment.outcome === undefined
        ? null
        : LIFECYCLE_BY_LEGACY_STATUS[commitment.outcome] === 'fulfilled' ||
            LIFECYCLE_BY_LEGACY_STATUS[commitment.outcome] === 'late' ||
            LIFECYCLE_BY_LEGACY_STATUS[commitment.outcome] === 'breached'
          ? (LIFECYCLE_BY_LEGACY_STATUS[commitment.outcome] as PactOutcome)
          : null,
    created_at: createdAt,
    attested_at:
      commitment.attested_at === null || commitment.attested_at === undefined
        ? null
        : String(commitment.attested_at),
    encrypted: commitment.encrypted === true,
    amount_minor: null,
    asset: null,
    // Work lifecycle and reputation are not payment state.
    payment_lifecycle: { version: 'pact-015.v1', state: null },
  };
}

/** Discriminated union of event kinds emitted by a pact. */
export type PactEventKind =
  'created' | 'attested' | 'disputed' | 'resolved' | 'payment' | 'notification';

export interface Reputation {
  address: string;
  fulfilled: number;
  late: number;
  breached: number;
  total: number;
}

export interface Commitment {
  id: OnChainId;
  issuer: string;
  counterparty: string;
  terms_hash: string;
  due_at: number;
  status: CommitmentStatus;
  outcome: CommitmentStatus | null;
  created_at?: number;
  attested_at?: number | null;
  /** True when the terms are stored as AES-GCM ciphertext on the backend. */
  encrypted?: boolean;
  /** Optional payment snapshot; older API responses do not include it. */
  payment_lifecycle?: PactPaymentLifecycleV1;
}

/**
 * A single event in a pact's lifecycle timeline.
 *
 * - `work`         – issuer / counterparty state changes (created, attested, disputed, resolved)
 * - `money`        – on-chain payment or fund-movement (payment)
 * - `notification` – off-chain informational signal (notification)
 */
export interface PactEvent {
  id: string;
  pact_id: number;
  kind: PactEventKind;
  /** ISO-8601 timestamp */
  timestamp: string;
  /** Human-readable description; must not contain private terms */
  label: string;
  /** Optional ledger sequence or transaction hash */
  ledger_ref?: string | null;
  /** Whether this event has been finalised on-chain */
  is_on_chain: boolean;
  /** Actor address responsible for this event (redacted to first+last 4 chars before display) */
  actor?: string | null;
}

export interface CommitmentFilters {
  status?: CommitmentStatus;
  address?: string;
  page?: number;
  limit?: number;
}

export interface CommitmentsResponse {
  items: Commitment[];
  total?: number;
  page?: number;
  limit?: number;
}

export interface ScoreData {
  score: number;
  fulfilledCount: number;
  lateCount: number;
  breachedCount: number;
  epoch: number;
  sourceLedgerSeq: number;
}

export interface PactumStateProof {
  version: string;
  networkPassphrase: string;
  ledgerSeq: number;
  ledgerHeaderHash: string;
  stateRootHash: string;
  contractId: string;
  stellarAddress: string;
  scoreData: ScoreData;
  leafHash: string;
  merkleProof: Array<{ sibling: string; isRight: boolean }>;
  headerProof: {
    previousLedgerHash: string;
    txSetResultHash: string;
    bucketListHash: string;
    ledgerVersion: number;
  };
}

interface StateProofResponse {
  success: true;
  proof: PactumStateProof;
}

// Matches the backend's actual default port (docker-compose.yml PORT: 3000,
// host-mapped ${BACKEND_PORT:-3000}:3000) -- 4000 was stale and pointed at
// nothing, which silently dropped every commitments-list fetch.
const API_BASE_URL = publicEnv.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000';

export interface ApiErrorDetail {
  code: string;
  message: string;
  status: number;
  correlationId?: string;
  details?: Record<string, unknown>;
}

export class ApiRequestError extends Error {
  readonly code: string;
  readonly status: number;
  readonly correlationId?: string;
  readonly details?: Record<string, unknown>;

  constructor(detail: ApiErrorDetail) {
    super(detail.message);
    this.name = 'ApiRequestError';
    this.code = detail.code;
    this.status = detail.status;
    this.correlationId = detail.correlationId;
    this.details = detail.details;
  }
}

function getStoredAuthToken(): string | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem('pactum_auth_session');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { token?: unknown };
    return typeof parsed?.token === 'string' && parsed.token.length > 0 ? parsed.token : null;
  } catch {
    return null;
  }
}

function withAuthHeaders(init?: RequestInit): RequestInit {
  const token = getStoredAuthToken();
  if (!token) return init ?? {};
  const headers = new Headers(init?.headers);
  if (!headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return { ...init, headers };
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, withAuthHeaders(options));
  const headerCorrelationId = res.headers.get('X-Correlation-Id') ?? undefined;

  if (!res.ok) {
    let parsed: Record<string, unknown> | undefined;
    try {
      parsed = (await res.json()) as Record<string, unknown>;
    } catch {
      // Ignore non-JSON error bodies
    }

    const nested =
      parsed && typeof parsed.error === 'object' && parsed.error !== null
        ? (parsed.error as Record<string, unknown>)
        : undefined;

    if (nested && typeof nested.code === 'string' && typeof nested.message === 'string') {
      throw new ApiRequestError({
        code: nested.code,
        message: nested.message,
        status: typeof nested.status === 'number' ? nested.status : res.status,
        correlationId:
          typeof nested.correlationId === 'string' ? nested.correlationId : headerCorrelationId,
        details:
          typeof nested.details === 'object' && nested.details !== null
            ? (nested.details as Record<string, unknown>)
            : undefined,
      });
    }

    const legacyMessage =
      parsed && typeof parsed.message === 'string'
        ? parsed.message
        : parsed && typeof parsed.error === 'string'
          ? parsed.error
          : `Request failed: ${res.status} ${res.statusText}`;

    throw new ApiRequestError({
      code: 'REQUEST_FAILED',
      message: legacyMessage,
      status: res.status,
      correlationId: headerCorrelationId,
    });
  }

  return res.json() as Promise<T>;
}

export function fetchReputation(address: string, signal?: AbortSignal): Promise<Reputation> {
  return request<Reputation>(`/reputation/${encodeURIComponent(address)}`, { signal });
}

export async function fetchReputationProof(
  address: string,
  signal?: AbortSignal,
): Promise<PactumStateProof> {
  const response = await request<StateProofResponse>(
    `/api/v1/proofs/trust-score/${encodeURIComponent(address)}`,
    { signal },
  );

  if (!response.success || !response.proof) {
    throw new Error('State proof response is missing its proof payload');
  }

  return response.proof;
}

export async function fetchCommitments(
  filters: CommitmentFilters = {},
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<Commitment[]> {
  const params = new URLSearchParams({ limit: '100' });
  const items: Commitment[] = [];
  const seen = new Set<string>();
  do {
    const res = await request<Commitment[] | (CommitmentsResponse & { next_cursor?: string | null })>(
      `/commitments?${params}`, { signal, headers },
    );
    const page = Array.isArray(res) ? res : res.items ?? [];
    items.push(...page.filter(row =>
      (!filters.address || row.issuer === filters.address || row.counterparty === filters.address) &&
      (!filters.status || row.status === filters.status),
    ));
    const cursor = Array.isArray(res) ? null : res.next_cursor;
    if (!cursor || seen.has(cursor)) break;
    seen.add(cursor);
    params.set('cursor', cursor);
  } while (true);
  return items;
}

/**
 * Fetches a single commitment by its on-chain id. Returns `null` if no commitment with that
 * id has been indexed (a 404 from the backend), rather than throwing -- callers treat "not
 * found" as a normal, expected outcome of a user-entered id, not an error state.
 */
export async function fetchCommitmentById(
  id: OnChainId | bigint | number,
): Promise<Commitment | null> {
  const canonicalId = formatOnChainId(id);
  const res = await fetch(
    `${API_BASE_URL}/commitments/${encodeURIComponent(canonicalId)}`,
    withAuthHeaders(),
  );
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`Request failed: ${res.status} ${res.statusText}`);
  }
  return res.json() as Promise<Commitment>;
}

/**
 * Creates a commitment record on the backend (optimistic, before on-chain confirmation).
 */
export function createCommitment(payload: {
  issuer: string;
  counterparty: string;
  termsHash: string;
  dueAt: number;
}): Promise<{ id: OnChainId; status: string }> {
  return request<{ id: OnChainId; status: string }>('/commitments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      issuer: payload.issuer,
      counterparty: payload.counterparty,
      terms_hash: payload.termsHash,
      due_at: payload.dueAt,
    }),
  });
}

// ── Encrypted Terms API ──────────────────────────────────────────────────────

export interface EncryptedTermsPayload {
  commitmentId: string;
  issuer: string;
  counterparty: string;
  /** base64url(IV || AES-GCM ciphertext || auth-tag) — never plaintext */
  ciphertext: string;
}

export interface EncryptedTermsResponse {
  ciphertext: string;
  issuer: string;
  counterparty: string;
  createdAt: string;
}

export function fetchCommitment(id: string | number, signal?: AbortSignal): Promise<Commitment> {
  return request<Commitment>(`/commitments/${encodeURIComponent(id)}`, { signal });
}

export function fetchPactEvents(
  pactId: string | number,
  signal?: AbortSignal,
): Promise<PactEvent[]> {
  return request<PactEvent[]>(`/commitments/${encodeURIComponent(pactId)}/events`, { signal });
}

/**
 * Stores an AES-GCM ciphertext blob on the backend for a confirmed commitment.
 * The backend never receives plaintext — only an opaque encrypted blob.
 */
export function postEncryptedTerms(payload: EncryptedTermsPayload): Promise<{ message: string }> {
  return request<{ message: string }>('/commitments/encrypted', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

/**
 * Fetches the ciphertext blob for a commitment. Decryption happens in the browser.
 *
 * @param commitmentId - The on-chain commitment ID (number as string).
 */
export function fetchEncryptedTerms(
  commitmentId: string,
  signal?: AbortSignal,
): Promise<EncryptedTermsResponse> {
  return request<EncryptedTermsResponse>(
    `/commitments/${encodeURIComponent(commitmentId)}/encrypted`,
    { signal },
  );
}

export type FeeSponsorshipStatus = 'pending' | 'success' | 'failed';

export interface FeeSponsorshipResult {
  innerHash: string;
  transactionHash: string | null;
  status: FeeSponsorshipStatus;
}

export function submitSponsoredTransaction(transactionXdr: string): Promise<FeeSponsorshipResult> {
  return request<FeeSponsorshipResult>('/api/sponsorship', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transactionXdr }),
  });
}

export function fetchSponsorshipStatus(innerHash: string): Promise<FeeSponsorshipResult> {
  return request<FeeSponsorshipResult>(`/api/sponsorship/${encodeURIComponent(innerHash)}`);
}
