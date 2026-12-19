import { useEffect, useState } from 'react';
import { fetchCommitmentById, type Commitment } from '@/lib/api';

export interface PactCommitmentState {
  loading: boolean;
  error: string | null;
  commitment: Commitment | null;
}

/**
 * Fetches the public commitment record for a deep link. The query result is intentionally
 * minimal: private terms live behind a separate encrypted-terms endpoint that is never called
 * by the routing layer.
 */
export function usePactCommitment(pactId: string, enabled: boolean): PactCommitmentState {
  const [state, setState] = useState<PactCommitmentState>({
    loading: enabled,
    error: null,
    commitment: null,
  });

  useEffect(() => {
    if (!enabled) {
      setState({ loading: false, error: null, commitment: null });
      return;
    }

    let active = true;
    setState({ loading: true, error: null, commitment: null });

    fetchCommitmentById(Number(pactId))
      .then((commitment) => {
        if (!active) return;
        setState({ loading: false, error: null, commitment });
      })
      .catch((err: unknown) => {
        if (!active) return;
        setState({
          loading: false,
          error: err instanceof Error ? err.message : 'Could not load this pact.',
          commitment: null,
        });
      });

    return () => {
      active = false;
    };
  }, [pactId, enabled]);

  return state;
}
