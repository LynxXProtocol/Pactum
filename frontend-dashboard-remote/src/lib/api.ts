import { publicEnv } from '../../../frontend/src/lib/publicEnv';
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
  /** True when the terms are stored as AES-GCM ciphertext on the backend. */
  encrypted?: boolean;
}

export interface CommitmentFilters {
  status?: CommitmentStatus;
  address?: string;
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

const API_BASE_URL = publicEnv.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000';

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, options);

  if (!res.ok) {
    throw new Error(`Request failed: ${res.status} ${res.statusText}`);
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
  token?: string,
): Promise<Commitment[]> {
  if (!token || !filters.address) throw new Error('Sign in to view commitment history.');
  const limit = Math.max(1, Math.min(filters.limit ?? 50, 100));
  const params = new URLSearchParams({ limit: String(limit) });
  const matches: Commitment[] = [];
  const seen = new Set<string>();
  const offset = Math.max(0, (filters.page ?? 1) - 1) * limit;
  do {
    const response = await request<Commitment[] | { items: Commitment[]; next_cursor?: string | null }>(
      `/commitments?${params}`,
      { signal, headers: { Authorization: `Bearer ${token}` } },
    );
    const rows = Array.isArray(response) ? response : response.items;
    matches.push(...rows.filter(row =>
      (row.issuer === filters.address || row.counterparty === filters.address) &&
      (!filters.status || row.status === filters.status),
    ));
    const cursor = Array.isArray(response) ? null : response.next_cursor;
    if (!cursor || seen.has(cursor) || matches.length >= offset + limit) break;
    seen.add(cursor);
    params.set('cursor', cursor);
  } while (true);
  return matches.slice(offset, offset + limit);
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

// ── Export API ───────────────────────────────────────────────────────────────

export type ExportFormat = 'csv' | 'pdf';

/**
 * Triggers a file download for a commitment-history export.
 *
 * Fetches `GET /commitments/export/:address?format=csv|pdf`, converts the
 * response to a Blob, and programmatically clicks a temporary anchor so the
 * browser saves the file. No library dependency — works in all modern browsers.
 *
 * @param address - Stellar public key to export history for.
 * @param format  - 'csv' or 'pdf' (defaults to 'csv').
 * @param signal  - Optional AbortSignal to cancel the request.
 */
export async function exportCommitments(
  address: string,
  format: ExportFormat = 'csv',
  signal?: AbortSignal,
  token?: string,
): Promise<void> {
  if (!token) throw new Error('Sign in to export your history.');
  const url = `${API_BASE_URL}/commitments/export/${encodeURIComponent(address)}?format=${format}`;

  const res = await fetch(url, { signal, headers: { Authorization: `Bearer ${token}` } });

  if (!res.ok) {
    throw new Error(`Export failed: ${res.status} ${res.statusText}`);
  }

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);

  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = `pactum-history-${address}.${format}`;
  anchor.style.display = 'none';

  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);

  // Revoke the object URL after a short delay to let the download start
  setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
}
