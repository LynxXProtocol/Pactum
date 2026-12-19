import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchCommitmentById } from '@/lib/api';
import {
  clearCachedPact,
  readCachedPact,
  toSafePactRecord,
  writeCachedPact,
  type PactDataOrigin,
  type PactRecord,
} from './freshness';

export interface PactCommitmentState {
  loading: boolean;
  /** True while a live refresh is running over existing cached/live data. */
  revalidating: boolean;
  error: string | null;
  commitment: PactRecord | null;
  origin: PactDataOrigin | null;
  cachedAt: number | null;
  revalidatedAt: number | null;
  online: boolean;
  /** Fetch live data now and replace the cached copy on success. Never trusts cache. */
  revalidate: () => Promise<boolean>;
}

interface InternalState {
  loading: boolean;
  revalidating: boolean;
  error: string | null;
  commitment: PactRecord | null;
  origin: PactDataOrigin | null;
  cachedAt: number | null;
  revalidatedAt: number | null;
}

const EMPTY_STATE: InternalState = {
  loading: false,
  revalidating: false,
  error: null,
  commitment: null,
  origin: null,
  cachedAt: null,
  revalidatedAt: null,
};

function isOnlineNow(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : 'Could not load this pact.';
}

/**
 * Fetches the public commitment record for a deep link and keeps a safe read-only copy in
 * local storage. Private terms live behind a separate encrypted-terms endpoint that is never
 * called by the routing layer.
 *
 * Cached data is shown immediately with `origin: 'cache'`. Only a successful live fetch sets
 * `origin: 'live'` and `revalidatedAt`. A failed refresh demotes the data back to cache so it
 * cannot authorize signing or settlement reporting.
 */
export function usePactCommitment(pactId: string, enabled: boolean): PactCommitmentState {
  const [online, setOnline] = useState<boolean>(isOnlineNow);
  const [state, setState] = useState<InternalState>(() => ({
    ...EMPTY_STATE,
    loading: enabled && isOnlineNow(),
  }));
  const requestSeq = useRef(0);

  useEffect(() => {
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    const seq = ++requestSeq.current;
    const controller = new AbortController();

    if (!enabled) {
      setState(EMPTY_STATE);
      return () => controller.abort();
    }

    const cached = readCachedPact(pactId);
    const onlineNow = online;

    if (!cached && !onlineNow) {
      setState({
        ...EMPTY_STATE,
        loading: false,
        commitment: null,
        origin: null,
      });
      return () => controller.abort();
    }

    setState({
      ...EMPTY_STATE,
      loading: onlineNow && !cached,
      revalidating: onlineNow && Boolean(cached),
      commitment: cached?.record ?? null,
      origin: cached ? 'cache' : null,
      cachedAt: cached?.cachedAt ?? null,
      revalidatedAt: null,
    });

    if (!onlineNow) {
      return () => controller.abort();
    }

    fetchCommitmentById(Number(pactId), controller.signal)
      .then((commitment) => {
        if (seq !== requestSeq.current) return;
        if (!commitment) {
          clearCachedPact(pactId);
          setState(EMPTY_STATE);
          return;
        }
        const fetchedAt = Date.now();
        const safe = toSafePactRecord(commitment);
        writeCachedPact(pactId, safe, fetchedAt);
        setState({
          loading: false,
          revalidating: false,
          error: null,
          commitment: safe,
          origin: 'live',
          cachedAt: fetchedAt,
          revalidatedAt: fetchedAt,
        });
      })
      .catch((err: unknown) => {
        if (seq !== requestSeq.current) return;
        if (controller.signal.aborted) return;
        setState((prev) => ({
          ...prev,
          loading: false,
          revalidating: false,
          error: errorMessage(err),
          origin: prev.commitment ? 'cache' : null,
          revalidatedAt: null,
        }));
      });

    return () => controller.abort();
  }, [pactId, enabled, online]);

  const revalidate = useCallback(async (): Promise<boolean> => {
    if (!enabled) return false;
    if (!isOnlineNow()) {
      setOnline(false);
      setState((prev) => ({
        ...prev,
        loading: false,
        revalidating: false,
        error: 'You are offline. Live revalidation needs a network connection.',
        origin: prev.commitment ? 'cache' : null,
        revalidatedAt: null,
      }));
      return false;
    }

    const seq = ++requestSeq.current;
    setOnline(true);
    setState((prev) => ({ ...prev, revalidating: true, error: null }));

    try {
      const commitment = await fetchCommitmentById(Number(pactId));
      if (seq !== requestSeq.current) return false;
      if (!commitment) {
        clearCachedPact(pactId);
        setState(EMPTY_STATE);
        return false;
      }
      const fetchedAt = Date.now();
      const safe = toSafePactRecord(commitment);
      writeCachedPact(pactId, safe, fetchedAt);
      setState({
        loading: false,
        revalidating: false,
        error: null,
        commitment: safe,
        origin: 'live',
        cachedAt: fetchedAt,
        revalidatedAt: fetchedAt,
      });
      return true;
    } catch (err: unknown) {
      if (seq !== requestSeq.current) return false;
      setState((prev) => ({
        ...prev,
        loading: false,
        revalidating: false,
        error: errorMessage(err),
        origin: prev.commitment ? 'cache' : null,
        revalidatedAt: null,
      }));
      return false;
    }
  }, [pactId, enabled]);

  return { ...state, online, revalidate };
}
