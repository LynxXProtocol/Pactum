import { useQuery } from '@tanstack/react-query';

import type { CommitmentFilters } from '@/lib/api';
import { fetchCommitments } from '@/lib/api';
import { listCommitments } from '@/lib/localIndexer/db';
import { commitmentKeys } from '@/lib/queryKeys';
import { useIndexerMode } from '@/context/IndexerModeContext';

/**
 * Commitment list for the payment shell.
 *
 * Deliberately has no static dependency on the experimental CRDT sync
 * bridge (`lib/crdt`, Issue #401): importing its store here instantiated
 * Yjs + IndexedDB + BroadcastChannel on every startup. When the bridge is
 * explicitly enabled (`VITE_EXPERIMENTAL_CRDT_BRIDGE=true`), it hydrates
 * this query's cache itself via `useSyncCache`; when disabled (production
 * default), the query simply starts in its normal loading state and fills
 * from the backend / Local Indexer.
 */
export function useCommitments(filters: CommitmentFilters = {}) {
  const { mode } = useIndexerMode();
  const isLocal = mode === 'local';

  return useQuery({
    queryKey: isLocal ? commitmentKeys.localList(filters) : commitmentKeys.list(filters),
    queryFn: () => (isLocal ? listCommitments(filters) : fetchCommitments(filters)),
  });
}
