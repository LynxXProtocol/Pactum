import { publicEnv } from '../../../frontend/src/lib/publicEnv';
const API_BASE_URL = publicEnv.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000';

export interface PactTerms {
  title: string;
  description: string;
  amountMinor: number;
  currency: string;
  dueAt: string;
}

export interface PactRecord {
  id: string;
  seller: string;
  buyer: string | null;
  status: 'draft' | 'accepted' | 'frozen' | 'cancelled';
  currentVersion: number;
  acceptedVersion: number | null;
  terms: PactTerms;
}

export interface InvitationPreview {
  invitationId: string;
  pactId: string;
  version: number;
  seller: string;
  intendedBuyer: string | null;
  terms: PactTerms;
  expiresAt: string;
}

export class PactRequestError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = 'PactRequestError';
    this.code = code;
    this.status = status;
  }
}

async function request<T>(path: string, token: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
  });

  if (!response.ok) {
    let body: { error?: string; message?: string } = {};
    try {
      body = (await response.json()) as typeof body;
    } catch {
      // Keep the response failure safe and diagnosable without exposing its body.
    }
    throw new PactRequestError(
      body.message ?? `Payment Pact request failed (${response.status}).`,
      body.error ?? 'REQUEST_FAILED',
      response.status,
    );
  }

  return (await response.json()) as T;
}

export function listPacts(token: string, signal?: AbortSignal): Promise<{ items: PactRecord[] }> {
  return request('/api/pacts', token, { signal });
}

export function getPact(token: string, pactId: string): Promise<PactRecord> {
  return request(`/api/pacts/${encodeURIComponent(pactId)}`, token);
}

export function createDraft(token: string, terms: PactTerms): Promise<PactRecord> {
  return request('/api/pacts', token, { method: 'POST', body: JSON.stringify({ terms }) });
}

export function createInvitation(
  token: string,
  pactId: string,
  intendedBuyer: string,
): Promise<{ token: string; invitation: { version: number; expiresAt: string } }> {
  return request(`/api/pacts/${encodeURIComponent(pactId)}/invitations`, token, {
    method: 'POST',
    body: JSON.stringify({ intendedBuyer }),
  });
}

export function previewInvitation(
  token: string,
  invitationToken: string,
): Promise<InvitationPreview> {
  return request(`/api/pacts/invitations/${encodeURIComponent(invitationToken)}`, token);
}

export function acceptInvitation(
  token: string,
  invitationToken: string,
  expectedVersion: number,
): Promise<PactRecord> {
  return request(`/api/pacts/invitations/${encodeURIComponent(invitationToken)}/accept`, token, {
    method: 'POST',
    body: JSON.stringify({ expectedVersion }),
  });
}
