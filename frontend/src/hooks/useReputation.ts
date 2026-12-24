import { useQuery } from '@tanstack/react-query';

import { fetchReputation } from '@/lib/api';
import { reputationKeys } from '@/lib/queryKeys';

/**
 * Reputation lookup for the payment shell.
 *
 * Deliberately has no static dependency on the experimental CRDT sync
 * bridge (`lib/crdt`, Issue #401): importing its store here instantiated
 * Yjs + IndexedDB + BroadcastChannel on every startup. When the bridge is
 * explicitly enabled (`NEXT_PUBLIC_EXPERIMENTAL_CRDT_BRIDGE=true`), it mirrors
 * cached reputations into this query's cache itself via `useSyncCache`;
 * when disabled (production default), the query starts in its normal
 * loading state and fills from the backend.
 */
export function useReputation(address?: string) {
  return useQuery({
    queryKey: reputationKeys.detail(address ?? ''),
    queryFn: () => fetchReputation(address ?? ''),
    enabled: !!address,
  });
}
