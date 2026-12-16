export type CommitmentStatus = 'Pending' | 'Fulfilled' | 'Late' | 'Breached' | 'Disputed';

export interface Reputation {
  address: string;
  fulfilled: number;
  late: number;
  breached: number;
  total: number;
}

export interface Commitment {
  id: number;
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
const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';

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

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, options);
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
): Promise<Commitment[]> {
  const params = new URLSearchParams();

  if (filters.status) params.set('status', filters.status);
  if (filters.address) params.set('address', filters.address);
  if (filters.page) params.set('page', filters.page.toString());
  if (filters.limit) params.set('limit', filters.limit.toString());

  const query = params.toString();
  const res = await request<Commitment[] | CommitmentsResponse>(
    `/commitments${query ? `?${query}` : ''}`,
    { signal },
  );
  if (Array.isArray(res)) {
    return res;
  }
  return res?.items ?? [];
}

/**
 * Fetches a single commitment by its on-chain id. Returns `null` if no commitment with that
 * id has been indexed (a 404 from the backend), rather than throwing -- callers treat "not
 * found" as a normal, expected outcome of a user-entered id, not an error state.
 */
export async function fetchCommitmentById(id: number): Promise<Commitment | null> {
  const res = await fetch(`${API_BASE_URL}/commitments/${encodeURIComponent(String(id))}`);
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
}): Promise<{ id: number; status: string }> {
  return request<{ id: number; status: string }>('/commitments', {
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
