export type CommitmentStatus = 'Pending' | 'Fulfilled' | 'Late' | 'Breached'

/** Discriminated union of event kinds emitted by a pact. */
export type PactEventKind =
  | 'created'
  | 'attested'
  | 'disputed'
  | 'resolved'
  | 'payment'
  | 'notification'

export interface Reputation {
  address: string
  fulfilled: number
  late: number
  breached: number
  total: number
}

export interface Commitment {
  id: number
  issuer: string
  counterparty: string
  terms_hash: string
  due_at: number
  status: CommitmentStatus
  outcome: CommitmentStatus | null
}

/**
 * A single event in a pact's lifecycle timeline.
 *
 * - `work`         – issuer / counterparty state changes (created, attested, disputed, resolved)
 * - `money`        – on-chain payment or fund-movement (payment)
 * - `notification` – off-chain informational signal (notification)
 */
export interface PactEvent {
  id: string
  pact_id: number
  kind: PactEventKind
  /** ISO-8601 timestamp */
  timestamp: string
  /** Human-readable description; must not contain private terms */
  label: string
  /** Optional ledger sequence or transaction hash */
  ledger_ref?: string | null
  /** Whether this event has been finalised on-chain */
  is_on_chain: boolean
  /** Actor address responsible for this event (redacted to first+last 4 chars before display) */
  actor?: string | null
}

export interface CommitmentFilters {
  status?: CommitmentStatus
  address?: string
  page?: number
  limit?: number
}

const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:4000'

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, options)

  if (!res.ok) {
    throw new Error(`Request failed: ${res.status} ${res.statusText}`)
  }

  return res.json() as Promise<T>
}

export function fetchReputation(address: string, signal?: AbortSignal): Promise<Reputation> {
  return request<Reputation>(`/reputation/${encodeURIComponent(address)}`, { signal })
}

export function fetchCommitments(filters: CommitmentFilters = {}, signal?: AbortSignal): Promise<Commitment[]> {
  const params = new URLSearchParams()

  if (filters.status) params.set('status', filters.status)
  if (filters.address) params.set('address', filters.address)
  if (filters.page) params.set('page', filters.page.toString())
  if (filters.limit) params.set('limit', filters.limit.toString())

  const query = params.toString()
  return request<Commitment[]>(`/commitments${query ? `?${query}` : ''}`, { signal })
}

export function fetchCommitment(id: number, signal?: AbortSignal): Promise<Commitment> {
  return request<Commitment>(`/commitments/${encodeURIComponent(id)}`, { signal })
}

export function fetchPactEvents(pactId: number, signal?: AbortSignal): Promise<PactEvent[]> {
  return request<PactEvent[]>(`/commitments/${encodeURIComponent(pactId)}/events`, { signal })
}