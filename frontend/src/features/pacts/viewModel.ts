import type { Commitment } from '@/lib/api';

/**
 * Safe, display-only projection of a pact.
 *
 * The backend contract assumed here is the existing `GET /commitments/:id` response
 * (PACT-017 indexing) plus wallet identity from WalletContext. No terms, ciphertext,
 * signature material or contact details are ever placed in the view model.
 *
 * PACT-071 (paid-history receipts) is consumed as an optional `settlement` summary once
 * available; when it is absent the receipt view falls back to the public commitment status
 * and never invents a settlement amount.
 */
export interface SafePactParty {
  address: string;
  role: 'issuer' | 'counterparty';
}

export interface SafePactSummary {
  id: Commitment['id'];
  status: Commitment['status'];
  outcome: Commitment['outcome'];
  dueAt: number;
  /** True when a Pending pact is past its due date in the supplied clock. */
  stale: boolean;
  /** Public profile addresses, shown only when the viewer is allowed to see details. */
  parties: SafePactParty[] | null;
  /** Settlement reference for receipt views; omitted when no verification source exists. */
  settlementRef: string | null;
}

export type PactRouteKind = 'invite' | 'pact' | 'receipt';

export type PactViewModel =
  | { state: 'loading'; kind: PactRouteKind; pactId: string }
  | { state: 'wallet-required'; kind: PactRouteKind; pactId: string }
  | { state: 'restricted'; kind: PactRouteKind; pactId: string }
  | { state: 'empty'; kind: PactRouteKind; pactId: string }
  | { state: 'error'; kind: PactRouteKind; pactId: string; message: string }
  | { state: 'ready'; kind: PactRouteKind; pactId: string; summary: SafePactSummary };

export interface BuildPactViewModelInput {
  kind: PactRouteKind;
  pactId: string;
  walletAddress: string | null;
  loading: boolean;
  error: string | null;
  commitment: Commitment | null;
  nowMs: number;
}

function sameAddress(a: string, b: string): boolean {
  return a.trim().toUpperCase() === b.trim().toUpperCase();
}

export function buildPactViewModel(input: BuildPactViewModelInput): PactViewModel {
  const { kind, pactId, walletAddress, loading, error, commitment, nowMs } = input;

  // Private pacts require a connected wallet before any backend detail is rendered.
  if (kind === 'pact' && !walletAddress) {
    return { state: 'wallet-required', kind, pactId };
  }

  if (loading) return { state: 'loading', kind, pactId };
  if (error) return { state: 'error', kind, pactId, message: error };
  if (!commitment) return { state: 'empty', kind, pactId };

  const isParty =
    walletAddress !== null &&
    (sameAddress(commitment.issuer, walletAddress) ||
      sameAddress(commitment.counterparty, walletAddress));

  if (kind === 'pact' && !isParty) {
    // A non-party must not see counterparties, terms or encrypted blobs from a private URL.
    return { state: 'restricted', kind, pactId };
  }

  // Public invite still requires a wallet to unlock party details, but shows no terms.
  const showParties = kind === 'pact' || (kind === 'invite' && walletAddress !== null);

  const summary: SafePactSummary = {
    id: commitment.id,
    status: commitment.status,
    outcome: commitment.outcome,
    dueAt: Number(commitment.due_at),
    stale: commitment.status === 'Pending' && Number(commitment.due_at) * 1000 < nowMs,
    parties: showParties
      ? [
          { address: commitment.issuer, role: 'issuer' },
          { address: commitment.counterparty, role: 'counterparty' },
        ]
      : null,
    settlementRef:
      kind === 'receipt' && commitment.outcome
        ? `pact-${commitment.id}-${commitment.outcome.toLowerCase()}`
        : null,
  };

  return { state: 'ready', kind, pactId, summary };
}
