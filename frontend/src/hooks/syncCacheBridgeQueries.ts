import type { Commitment, CommitmentFilters } from '@/lib/api';

/**
 * Pure query-key helpers for the experimental CRDT sync bridge
 * (`useSyncCache`, Issue #401). Kept separate from the hook so the
 * filtering/reconciliation rules are unit-testable without instantiating
 * the Yjs store or the shared query client.
 */

/**
 * The filters of a backend commitment-list query key
 * (`['commitments', filters]`), or `null` when the key is not a commitment
 * list at all. Local-indexer keys (`commitments-local`) deliberately do
 * not match: they are not backend-canonical state and the bridge must
 * never seed or overwrite them.
 */
export function commitmentListFilters(
  queryKey: readonly unknown[],
): CommitmentFilters | null {
  if (queryKey.length !== 2 || queryKey[0] !== 'commitments') return null;
  const filters = queryKey[1];
  if (filters === null || typeof filters !== 'object' || Array.isArray(filters)) return null;
  return filters as CommitmentFilters;
}

/**
 * True when the query key targets the unfiltered commitment list, which is
 * the only shape that represents the full canonical state for the merge.
 * Filtered list queries are derived views and must never overwrite the cache.
 */
export function isFullCommitmentListKey(queryKey: readonly unknown[]): boolean {
  const filters = commitmentListFilters(queryKey);
  return filters !== null && JSON.stringify(filters) === '{}';
}

/**
 * The slice of the persisted commitments that belongs in the query
 * identified by `queryKey`, respecting its status/address filters, or
 * `null` when the key is not a commitment list. This is the read-on-demand
 * fallback for a list key first requested after the bridge hydrated (e.g.
 * a status filter selected for the first time while offline): the bridge
 * seeds that key from the CRDT document instead of leaving it to fail
 * against an unreachable backend with no cards.
 */
export function filterCommitmentsForQuery(
  commitments: readonly Commitment[],
  queryKey: readonly unknown[],
): Commitment[] | null {
  const filters = commitmentListFilters(queryKey);
  if (filters === null) return null;
  return commitments.filter((commitment) => {
    if (filters.status && commitment.status !== filters.status) return false;
    if (
      filters.address &&
      commitment.issuer !== filters.address &&
      commitment.counterparty !== filters.address
    ) {
      return false;
    }
    return true;
  });
}
