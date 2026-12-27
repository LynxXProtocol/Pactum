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
 * explicitly enabled (`NEXT_PUBLIC_EXPERIMENTAL_CRDT_BRIDGE=true`), it hydrates
 * this query's cache itself via `useSyncCache`; when disabled (production
 * default), the query simply starts in its normal loading state and fills
 * from the backend / Local Indexer.
 */
export function useCommitments(filters: CommitmentFilters = {}) {
  const { mode } = useIndexerMode();
  const { address, authToken, networkPassphrase, sessionEpoch, getAuthHeaders } = useWallet();
  const scoped = { ...filters, address: address ?? undefined };
  const query = useQuery({
    queryKey: [...(mode === 'local' ? commitmentKeys.localList(scoped) : commitmentKeys.list(scoped)),
      address, networkPassphrase, sessionEpoch, Boolean(authToken)],
    enabled: Boolean(address && (mode === 'local' || authToken)),
    queryFn: async ({ signal }) => {
      if (!address) throw new Error('Connect a wallet.');
      const rows = mode === 'local' ? await listCommitments(scoped)
        : await fetchCommitments(scoped, signal, getAuthHeaders());
      return rows.filter(row => row.issuer === address || row.counterparty === address);
    },
  });
  return { ...query, data: address && (mode === 'local' || authToken) ? query.data : undefined };
}
