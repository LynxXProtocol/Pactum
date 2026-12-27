import { publicEnv } from './publicEnv';
import { QueryClient } from '@tanstack/react-query';
import { invalidatePrivateQueries as invalidatePrivateQueriesOnClient } from '../../../packages/wallet/src/index.ts';
import { OptimisticConflictEngine } from './optimisticEngine';
import { readRetryDelay, shouldRetryRead } from '../features/pacts/appErrors';

// This module is exposed to remotes over Module Federation (see vite.config.ts `exposes`) so the
// host and every remote import the same evaluated module — and therefore the same QueryClient
// instance and cache — instead of each remote instantiating its own, independently-caching
// client. A remote importing `queryClient` from a relative path of its own instead of from
// `host/queryClient` would silently defeat this. See docs/module-federation.md.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 5 * 60_000,
      // PACT-111: reads are safe to repeat, so transient failures (RPC,
      // unavailable) retry with backoff. Validation, contract, wallet and
      // other 4xx failures would fail the same way and are not retried.
      retry: shouldRetryRead,
      retryDelay: readRetryDelay,
      refetchOnWindowFocus: false,
    },
    mutations: {
      // A mutation may move funds. It is never repeated automatically; see
      // features/pacts/moneyAction.ts for how an unknown outcome is settled.
      retry: false,
    },
  },
});

/**
 * Cancels and removes account/network-scoped queries on the shared host
 * `queryClient` singleton so remotes and host never expose another account's
 * cached data after a wallet switch or disconnect (PACT-064).
 */
export function invalidatePrivateQueries(): Promise<void> {
  return invalidatePrivateQueriesOnClient(queryClient);
}

/** Reconciles optimistic mutations against incoming Soroban chain events, per query key. */
export const conflictEngine = new OptimisticConflictEngine(queryClient);

// NEXT_PUBLIC_E2E_DIAGNOSTICS, not DEV: see the identical note in context/WalletContext.tsx. Off by
// default in every real deployment.
if (publicEnv.NEXT_PUBLIC_E2E_DIAGNOSTICS === 'true') {
  // Referential-identity marker for e2e verification that remotes truly share this one
  // QueryClient instance, not just a functionally-similar copy. See WalletContext.tsx for the
  // same pattern applied to the shared wallet context.
  const w = window as unknown as Record<string, unknown>;
  w.__PACTUM_QUERY_CLIENT_PROVIDER_ID__ ??= crypto.randomUUID();
  w.__PACTUM_QUERY_CLIENT__ = queryClient;
}
