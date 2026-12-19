export type CommitmentStatus = 'Pending' | 'Fulfilled' | 'Late' | 'Breached'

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

export interface CommitmentFilters {
  status?: CommitmentStatus
  address?: string
}

export type FeeSponsorshipStatus = 'pending' | 'success' | 'failed'

export interface FeeSponsorshipResult {
  innerHash: string
  transactionHash: string | null
  status: FeeSponsorshipStatus
}

const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:4000'

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, init)

  if (!res.ok) {
    const body = await res.json().catch(() => null) as { error?: unknown; code?: unknown } | null
    const message = typeof body?.error === 'string'
      ? `${body.error}${typeof body.code === 'string' ? ` (${body.code})` : ''}`
      : `Request failed: ${res.status} ${res.statusText}`
    throw new Error(message)
  }

  return res.json() as Promise<T>
}

export function fetchReputation(address: string): Promise<Reputation> {
  return request<Reputation>(`/reputation/${encodeURIComponent(address)}`)
}

export function fetchCommitments(filters: CommitmentFilters = {}): Promise<Commitment[]> {
  const params = new URLSearchParams()

  if (filters.status) params.set('status', filters.status)
  if (filters.address) params.set('address', filters.address)

  const query = params.toString()
  return request<Commitment[]>(`/commitments${query ? `?${query}` : ''}`)
}

export function submitSponsoredTransaction(transactionXdr: string): Promise<FeeSponsorshipResult> {
  return request<FeeSponsorshipResult>('/api/sponsorship', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transactionXdr }),
  })
}

export function fetchSponsorshipStatus(innerHash: string): Promise<FeeSponsorshipResult> {
  return request<FeeSponsorshipResult>(`/api/sponsorship/${encodeURIComponent(innerHash)}`)
}
