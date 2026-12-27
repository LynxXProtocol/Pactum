import { useSyncCache } from '../hooks/useSyncCache';

/**
 * Lazily loaded entrypoint for the experimental CRDT sync bridge
 * (Issue #401).
 *
 * `App.tsx` only renders this component when
 * `NEXT_PUBLIC_EXPERIMENTAL_CRDT_BRIDGE=true`, and loads it via `React.lazy`, so
 * the Yjs document, IndexedDB persistence, BroadcastChannel provider, and
 * WebRTC peer sync behind `useSyncCache` stay out of the payment shell's
 * startup graph in production-default builds. Renders nothing: the bridge
 * is a background cache sync, and its absence must not change the shell's
 * loading, empty, or wallet-disconnected states.
 */
export default function ExperimentalSyncCache({ address }: { address: string | null }) {
  useSyncCache(address);
  return null;
}
