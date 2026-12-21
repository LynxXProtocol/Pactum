import { useCallback, useEffect, useReducer, useRef } from 'react';
import { buildCanonicalReleaseIntent, derivePayoutPreview } from './canonicalIntent';
import {
  approvalJourneyReducer,
  createInitialJourneyState,
  DEFAULT_MAX_STALENESS_MS,
  type JourneyState,
} from './stateMachine';
import type {
  Network,
  PactApprovalDataSource,
  PayoutReleaseGateway,
} from './approvalTypes';

export interface UseApprovalReleaseJourneyOptions {
  readonly pactId: string;
  readonly connectedAddress: string | null;
  readonly connectedNetwork: Network;
  readonly dataSource: PactApprovalDataSource;
  readonly gateway: PayoutReleaseGateway;
  readonly maxStalenessMs?: number;
}

export interface UseApprovalReleaseJourneyReturn {
  readonly state: JourneyState;
  readonly refresh: () => Promise<void>;
  readonly openIntentReview: () => Promise<void>;
  readonly cancelIntentReview: () => void;
  readonly confirmAndRelease: () => Promise<void>;
  readonly retryRelease: () => void;
}

/**
 * Orchestrates the Approval & Payment-Release Journey (#503):
 * - Fetches the latest revision & pact snapshot via `dataSource`.
 * - Watches wallet account/network changes and aborts in-flight review/signing.
 * - Enforces fail-closed staleness timeout.
 * - Prepares a canonical intent before signing and executes via `gateway`.
 */
export function useApprovalReleaseJourney({
  pactId,
  connectedAddress,
  connectedNetwork,
  dataSource,
  gateway,
  maxStalenessMs = DEFAULT_MAX_STALENESS_MS,
}: UseApprovalReleaseJourneyOptions): UseApprovalReleaseJourneyReturn {
  const [state, dispatch] = useReducer(
    approvalJourneyReducer,
    undefined,
    () => createInitialJourneyState(pactId, connectedAddress, connectedNetwork),
  );

  const abortRef = useRef<AbortController | null>(null);
  const signingRef = useRef<boolean>(false);

  const refresh = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    dispatch({ type: 'LOAD_START', pactId });
    try {
      const view = await dataSource.fetchApprovalView(pactId, controller.signal);
      if (controller.signal.aborted) return;

      const nowMs = Date.now();
      const preview = view ? derivePayoutPreview(view, Math.floor(nowMs / 1000)) : null;
      dispatch({ type: 'LOAD_SUCCESS', view, preview, nowMs, maxStalenessMs });
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : 'Unable to load pact approval data.';
      dispatch({ type: 'LOAD_ERROR', message, nowMs: Date.now() });
    }
  }, [dataSource, maxStalenessMs, pactId]);

  // Initial load and reload when pactId changes
  useEffect(() => {
    void refresh();
    return () => {
      abortRef.current?.abort();
    };
  }, [refresh]);

  // Sync wallet address / network changes into the state machine
  useEffect(() => {
    dispatch({
      type: 'WALLET_UPDATED',
      address: connectedAddress,
      network: connectedNetwork,
      nowMs: Date.now(),
      maxStalenessMs,
    });
  }, [connectedAddress, connectedNetwork, maxStalenessMs]);

  // Fail-closed staleness timer
  useEffect(() => {
    if (!state.view || state.status === 'stale' || state.status === 'confirmed') {
      return;
    }
    const elapsed = Date.now() - state.view.fetchedAtMs;
    const remaining = Math.max(0, maxStalenessMs - elapsed);
    const timer = window.setTimeout(() => {
      dispatch({ type: 'MARK_STALE', nowMs: Date.now() });
    }, remaining);

    return () => window.clearTimeout(timer);
  }, [state.view, state.status, maxStalenessMs]);

  const openIntentReview = useCallback(async () => {
    if (state.status !== 'ready' || !state.view?.latestRevision || !state.preview) {
      return;
    }
    const intent = await buildCanonicalReleaseIntent(
      state.view.pact,
      state.view.latestRevision,
      state.preview,
    );
    dispatch({ type: 'OPEN_INTENT_REVIEW', intent, nowMs: Date.now() });
  }, [state.preview, state.status, state.view]);

  const cancelIntentReview = useCallback(() => {
    dispatch({ type: 'CANCEL_INTENT_REVIEW' });
  }, []);

  const confirmAndRelease = useCallback(async () => {
    if (signingRef.current || !state.intent || !connectedAddress) {
      return;
    }
    signingRef.current = true;
    dispatch({ type: 'SIGN_START', nowMs: Date.now() });

    try {
      const result = await gateway.executeRelease({
        intent: state.intent,
        signerAddress: connectedAddress,
        connectedNetwork,
      });
      dispatch({ type: 'RELEASE_RESULT', result, nowMs: Date.now() });
    } catch (err: unknown) {
      dispatch({
        type: 'RELEASE_RESULT',
        nowMs: Date.now(),
        result: {
          ok: false,
          code: 'UNKNOWN_ERROR',
          message: err instanceof Error ? err.message : 'Unexpected release error.',
          retryable: true,
        },
      });
    } finally {
      signingRef.current = false;
    }
  }, [connectedAddress, connectedNetwork, gateway, state.intent]);

  const retryRelease = useCallback(() => {
    dispatch({ type: 'RETRY_RELEASE', nowMs: Date.now() });
  }, []);

  return {
    state,
    refresh,
    openIntentReview,
    cancelIntentReview,
    confirmAndRelease,
    retryRelease,
  };
}
