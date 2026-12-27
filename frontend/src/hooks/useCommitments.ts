import { useQuery } from '@tanstack/react-query';

import type { CommitmentFilters } from '@/lib/api';
import { fetchCommitments } from '@/lib/api';
import { listCommitments } from '@/lib/localIndexer/db';
import { commitmentKeys } from '@/lib/queryKeys';
import { useIndexerMode } from '@/context/IndexerModeContext';
import { useWallet } from '@/context/WalletContext';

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
  const { address, storageSession } = useWallet();
  const isLocal = mode === 'local';
  const scopedFilters = { ...filters, address: address ?? undefined };

  const query = useQuery({
    queryKey: isLocal
      ? commitmentKeys.localList(scopedFilters)
      : commitmentKeys.list(scopedFilters),
    enabled: Boolean(address && storageSession),
    queryFn: ({ signal }) => {
      if (!address || !storageSession) throw new Error('Sign in to view your commitments.');
      return isLocal ? listCommitments(scopedFilters) : fetchCommitments(scopedFilters, signal);
    },
  });
  return { ...query, data: address && storageSession ? query.data : undefined };
}
