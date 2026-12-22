import {
  evaluateFreshness,
  isReadOnlyFreshness,
  type PactDataFreshness,
  type PactDataOrigin,
  type PactRecord,
} from './freshness';
import {
  evaluateLiveAction,
  type LiveActionDecision,
  type PactLiveAction,
} from './liveRevalidation';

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
 *
 * Offline and cached data are always marked read-only. The view model also exposes explicit
 * decisions for signing and reporting settlement so cached information can never authorize
 * those actions (see `liveRevalidation.ts`).
 */
export interface SafePactParty {
  address: string;
  role: 'issuer' | 'counterparty';
}

export interface SafePactSummary {
  id: PactRecord['id'];
  status: PactRecord['status'];
  outcome: PactRecord['outcome'];
  dueAt: number;
  /** True when a Pending pact is past its due date in the supplied clock. */
  stale: boolean;
  /** Public profile addresses, shown only when the viewer is allowed to see details. */
  parties: SafePactParty[] | null;
  /** Settlement reference for receipt views; omitted when no verification source exists. */
  settlementRef: string | null;
}

export type PactRouteKind = 'invite' | 'pact' | 'receipt';

export type PactLiveActions = Record<PactLiveAction, LiveActionDecision>;

export type PactViewModel =
  | { state: 'loading'; kind: PactRouteKind; pactId: string }
  | { state: 'wallet-required'; kind: PactRouteKind; pactId: string }
  | { state: 'restricted'; kind: PactRouteKind; pactId: string }
  | { state: 'empty'; kind: PactRouteKind; pactId: string }
  | { state: 'offline'; kind: PactRouteKind; pactId: string }
  | { state: 'error'; kind: PactRouteKind; pactId: string; message: string }
  | {
      state: 'ready';
      kind: PactRouteKind;
      pactId: string;
      summary: SafePactSummary;
      /** How current the displayed data is. Anything other than `live` is read-only. */
      dataFreshness: PactDataFreshness;
      readOnly: boolean;
      cachedAt: number | null;
      revalidatedAt: number | null;
      /** Safe, non-private notice such as a failed live refresh while showing a cached copy. */
      notice: string | null;
      liveActions: PactLiveActions;
    };

export interface BuildPactViewModelInput {
  kind: PactRouteKind;
  pactId: string;
  walletAddress: string | null;
  loading: boolean;
  error: string | null;
  commitment: PactRecord | null;
  nowMs: number;
  /** Defaults to true so existing callers keep their current behavior. */
  online?: boolean;
  /** Defaults to `live` when a commitment is present. */
  origin?: PactDataOrigin | null;
  cachedAt?: number | null;
  revalidatedAt?: number | null;
  ttlMs?: number;
}

function sameAddress(a: string, b: string): boolean {
  return a.trim().toUpperCase() === b.trim().toUpperCase();
}

export function buildPactViewModel(input: BuildPactViewModelInput): PactViewModel {
  const { kind, pactId, walletAddress, loading, error, commitment, nowMs } = input;
  const online = input.online ?? true;

  // Private pacts require a connected wallet before any backend detail is rendered.
  if (kind === 'pact' && !walletAddress) {
    return { state: 'wallet-required', kind, pactId };
  }

  if (loading) return { state: 'loading', kind, pactId };

  if (!commitment) {
    if (!online) return { state: 'offline', kind, pactId };
    if (error) return { state: 'error', kind, pactId, message: error };
    return { state: 'empty', kind, pactId };
  }

  const origin: PactDataOrigin = input.origin ?? 'live';
  const fallbackAt = origin === 'live' ? nowMs : null;
  const cachedAt = input.cachedAt ?? fallbackAt;
  const revalidatedAt = input.revalidatedAt ?? (origin === 'live' ? nowMs : null);

  // A legacy error with no cached origin keeps the explicit error state. When the hook has a
  // cached copy, the error becomes a non-private notice and the copy stays read-only.
  if (error && origin !== 'cache') {
    return { state: 'error', kind, pactId, message: error };
  }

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
    dueAt: commitment.due_at,
    stale: commitment.status === 'Pending' && commitment.due_at * 1000 < nowMs,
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

  const dataFreshness = evaluateFreshness({
    origin,
    cachedAt,
    nowMs,
    online,
    ttlMs: input.ttlMs,
  });

  const revalidatedPactId = commitment ? String(commitment.id) : null;
  const actionContext = {
    online,
    origin,
    revalidatedAt,
    nowMs,
    pactId,
    revalidatedPactId,
  };

  return {
    state: 'ready',
    kind,
    pactId,
    summary,
    dataFreshness,
    readOnly: isReadOnlyFreshness(dataFreshness),
    cachedAt,
    revalidatedAt,
    notice: error && origin === 'cache' ? error : null,
    liveActions: {
      sign: evaluateLiveAction({ ...actionContext, action: 'sign' }),
      'report-settlement': evaluateLiveAction({
        ...actionContext,
        action: 'report-settlement',
      }),
    },
  };
}
