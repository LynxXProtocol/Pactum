import { useEffect } from 'react';

import type { Commitment, Reputation } from '@/lib/api';
import { syncStore } from '@/lib/crdt/store';
import { queryClient } from '@/lib/queryClient';
import { commitmentKeys, reputationKeys } from '@/lib/queryKeys';
import {
  experimentalFeatureDisabledMessage,
  isExperimentalFeatureEnabled,
} from '@/lib/experimentalFeatures';
import { filterCommitmentsForQuery, isFullCommitmentListKey } from './syncCacheBridgeQueries';

/**
 * Bridges the Yjs CRDT cache with the React Query cache.
 *
 * - Hydrates the React Query cache from the persisted CRDT document on boot
 *   so the UI renders cached state immediately (offline-first).
 * - Mirrors every CRDT change (including those arriving from other tabs via
 *   the BroadcastChannel provider) into the React Query cache in real time.
 * - Writes freshly fetched network state back into the CRDT document through
 *   the canonical merge, preserving pending offline edits.
 * - Refetches canonical state when the device comes back online so the cache
 *   reconciles with the backend.
 *
 * Because the bridge now mounts through a lazy chunk (Issue #401), it can
 * start after the shell's first queries have already completed or after
 * hydration has run. Two catch-up paths close that gap:
 *
 * - Reconciliation: once the persisted document is ready, any already
 *   successful canonical query is merged into the store before hydration,
 *   so a result fetched before the bridge mounted is still durable for
 *   offline recovery instead of being lost with the tab.
 * - Read-on-demand: a commitment-list query key first created after
 *   hydration (e.g. a status filter selected for the first time while the
 *   backend is unreachable) is seeded from the persisted document,
 *   respecting its filter, instead of failing with no cards.
 *
 * Mount once at the application root. Pass the connected wallet address to
 * additionally open a WebRTC peer-sync mesh (one wallet popup to attest the
 * session key); omit it to keep offline-first behavior without peer sync.
 */
export function useSyncCache(address?: string | null): void {
  // Experimental entrypoint (Issue #401): fail closed when not explicitly
  // enabled. The payment shell only loads this module (and the CRDT store
  // behind it) through a lazy chunk when the flag is on; this guard keeps
  // direct callers from starting the bridge by accident.
  const enabled = isExperimentalFeatureEnabled('crdtBridge');

  useEffect(() => {
    if (!enabled) {
      console.info(`[crdt-bridge] ${experimentalFeatureDisabledMessage('crdtBridge')}`);
      return;
    }
    if (!address) return;
    syncStore.connectPeerSync(address);
    return () => syncStore.disconnectPeerSync();
  }, [address, enabled]);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let suppressQueryEcho = false;
    let storeReady = false;

    /**
     * Seed one commitment-list query from the persisted document, filtered
     * to that query's key. Seeded data is marked stale (`updatedAt: 0`) so
     * an online query still refetches canonical state; if that fetch
     * fails, React Query retains the seeded data and the cards stay up.
     */
    const seedQueryFromStore = (
      queryKey: readonly unknown[],
      commitments: readonly Commitment[],
      stale = true,
    ): void => {
      if (commitments.length === 0) return;
      const filtered = filterCommitmentsForQuery(commitments, queryKey);
      if (filtered === null) return;
      suppressQueryEcho = true;
      try {
        queryClient.setQueryData(queryKey, filtered, stale ? { updatedAt: 0 } : undefined);
      } finally {
        suppressQueryEcho = false;
      }
    };

    const hydrateFromStore = (): void => {
      const commitments = syncStore.readCommitments();
      if (commitments.length === 0) return;
      for (const query of queryClient.getQueryCache().findAll({ queryKey: commitmentKeys.all })) {
        // Queries that already hold a successful canonical result were
        // reconciled into the store above; don't overwrite them with the
        // persisted slice or mark them stale.
        if (query.state.data === undefined) {
          seedQueryFromStore(query.queryKey, commitments);
        }
      }
    };

    const writeQueryToStore = (data: unknown, queryKey: readonly unknown[]): void => {
      if (isFullCommitmentListKey(queryKey) && Array.isArray(data)) {
        syncStore.mergeCanonical({ commitments: data as Commitment[] });
      } else if (
        queryKey[0] === 'reputation' &&
        typeof queryKey[1] === 'string' &&
        data !== null &&
        typeof data === 'object'
      ) {
        syncStore.mergeCanonical({ reputations: [data as Reputation] });
      }
    };

    const unsubCommitments = syncStore.observeCommitments((commitments) => {
      // Mirror live CRDT changes (including cross-tab) into every existing
      // list query, filtered per key; these are current data, not stale
      // offline seeds.
      for (const query of queryClient.getQueryCache().findAll({ queryKey: commitmentKeys.all })) {
        seedQueryFromStore(query.queryKey, commitments, false);
      }
    });

    const unsubReputation = syncStore.observeReputation((reputations) => {
      suppressQueryEcho = true;
      try {
        for (const reputation of reputations) {
          queryClient.setQueriesData(
            { queryKey: reputationKeys.detail(reputation.address) },
            reputation,
          );
        }
      } finally {
        suppressQueryEcho = false;
      }
    });

    const unsubQueryCache = queryClient.getQueryCache().subscribe((event) => {
      if (suppressQueryEcho) return;
      const query = event.query;
      if (event.type === 'added') {
        // Read-on-demand: a list key first requested after hydration (new
        // status filter while offline) gets the persisted slice for its
        // filter. Keys added before the store is ready are covered by
        // hydration once it resolves.
        if (storeReady && query.state.data === undefined) {
          seedQueryFromStore(query.queryKey, syncStore.readCommitments());
        }
        return;
      }
      if (event.type !== 'updated') return;
      if (query.state.status === 'success' && query.state.data !== undefined) {
        writeQueryToStore(query.state.data, query.queryKey);
      }
    });

    const handleOnline = (): void => {
      syncStore.setOnline();
      void queryClient.refetchQueries({ queryKey: commitmentKeys.all });
      void queryClient.refetchQueries({ queryKey: reputationKeys.all });
    };

    const handleOffline = (): void => {
      syncStore.setOffline();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    void syncStore.ready.then(() => {
      if (disposed) return;
      storeReady = true;
      // Reconcile canonical results that completed before this lazy bridge
      // mounted (the subscription above only sees later updates), then
      // hydrate from the merged document. With no successful canonical
      // result this is exactly the persisted-only fallback.
      for (const query of queryClient.getQueryCache().getAll()) {
        if (query.state.status === 'success' && query.state.data !== undefined) {
          writeQueryToStore(query.state.data, query.queryKey);
        }
      }
      hydrateFromStore();
    });

    return () => {
      disposed = true;
      unsubCommitments();
      unsubReputation();
      unsubQueryCache();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [enabled]);
}
