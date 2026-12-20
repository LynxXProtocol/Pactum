import { useCallback, useEffect, useReducer, useRef } from 'react';
import { buildBuyerIntent, intentMatchesOffer } from './intent';
import {
  buyerJourneyReducer,
  createInitialState,
  DEFAULT_MAX_STALENESS_MS,
  type BuyerJourneyState,
} from './machine';
import { parseSharedOffer } from './offer';
import {
  BuyerFundingError,
  type BuyerFundingGateway,
  type BuyerIntentAction,
  type FundingNetwork,
  type SharedPactOffer,
  type ShareLink,
} from './types';

export interface UseBuyerFundingJourneyOptions {
  readonly link: ShareLink;
  readonly walletAddress: string | null;
  readonly walletNetwork: FundingNetwork | null;
  readonly gateway: BuyerFundingGateway;
  readonly now?: () => number;
  readonly maxStalenessMs?: number;
  /** Delay between funding-status checks while a payment is unconfirmed. */
  readonly statusPollMs?: number;
  readonly tickMs?: number;
}

export interface BuyerFundingJourney {
  readonly state: BuyerJourneyState;
  readonly refresh: () => Promise<void>;
  readonly reviewAccept: () => Promise<void>;
  readonly reviewFund: () => Promise<void>;
  readonly cancelReview: () => void;
  readonly confirm: () => Promise<void>;
  readonly checkFundingStatus: () => Promise<void>;
  readonly dismissNotice: () => void;
}

type Loaded =
  | { readonly kind: 'ok'; readonly offer: SharedPactOffer | null }
  | { readonly kind: 'error'; readonly code: BuyerFundingError['code']; readonly message: string };

async function loadOffer(
  gateway: BuyerFundingGateway,
  pactId: string,
  nowMs: number,
  signal?: AbortSignal,
): Promise<Loaded> {
  let raw: unknown;
  try {
    raw = await gateway.fetchOffer(pactId, signal);
  } catch {
    return {
      kind: 'error',
      code: 'SERVICE_UNAVAILABLE',
      message:
        "Couldn't load this agreement. Check your connection and try again. Nothing was signed.",
    };
  }
  if (raw === null) return { kind: 'ok', offer: null };
  try {
    return { kind: 'ok', offer: parseSharedOffer(raw, nowMs) };
  } catch (error) {
    if (error instanceof BuyerFundingError)
      return { kind: 'error', code: error.code, message: error.message };
    return {
      kind: 'error',
      code: 'INVALID_OFFER',
      message: 'The agreement data could not be read.',
    };
  }
}

/**
 * Orchestrates the buyer journey: load → review terms → accept → fund → confirmed,
 * with recovery for rejected, stale, changed and ambiguous outcomes.
 */
export function useBuyerFundingJourney({
  link,
  walletAddress,
  walletNetwork,
  gateway,
  now = Date.now,
  maxStalenessMs = DEFAULT_MAX_STALENESS_MS,
  statusPollMs = 4000,
  tickMs = 1000,
}: UseBuyerFundingJourneyOptions): BuyerFundingJourney {
  const [state, dispatch] = useReducer(buyerJourneyReducer, undefined, () =>
    createInitialState(link, walletAddress, walletNetwork, maxStalenessMs),
  );
  // Latest committed values for async callbacks; updated after render, never during it.
  const stateRef = useRef(state);
  const nowRef = useRef(now);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  useEffect(() => {
    nowRef.current = now;
  }, [now]);
  const busyRef = useRef(false);
  const loadAbortRef = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    dispatch({ type: 'LOAD_START' });
    const loaded = await loadOffer(gateway, link.pactId, nowRef.current(), controller.signal);
    if (controller.signal.aborted) return;
    if (loaded.kind === 'ok')
      dispatch({ type: 'LOAD_SUCCESS', offer: loaded.offer, nowMs: nowRef.current() });
    else
      dispatch({
        type: 'LOAD_FAILED',
        code: loaded.code,
        message: loaded.message,
        nowMs: nowRef.current(),
      });
  }, [gateway, link.pactId]);

  useEffect(() => {
    void refresh();
    return () => loadAbortRef.current?.abort();
  }, [refresh]);

  useEffect(() => {
    dispatch({
      type: 'WALLET_CHANGED',
      address: walletAddress,
      network: walletNetwork,
      nowMs: nowRef.current(),
    });
  }, [walletAddress, walletNetwork]);

  // Staleness and deadlines are re-evaluated on a clock tick: fail closed when idle.
  useEffect(() => {
    const timer = setInterval(() => dispatch({ type: 'TICK', nowMs: nowRef.current() }), tickMs);
    return () => clearInterval(timer);
  }, [tickMs]);

  const openReview = useCallback(async (action: BuyerIntentAction) => {
    const current = stateRef.current;
    const expected = action === 'ACCEPT_TERMS' ? 'review_terms' : 'ready_to_fund';
    if (current.status !== expected || !current.offer) return;
    try {
      const intent = await buildBuyerIntent(action, current.offer);
      dispatch({ type: 'OPEN_CONFIRM', intent, nowMs: nowRef.current() });
    } catch (error) {
      const code = error instanceof BuyerFundingError ? error.code : 'INVALID_OFFER';
      dispatch({
        type: 'LOAD_FAILED',
        code,
        message: error instanceof Error ? error.message : 'Cannot prepare this action.',
        nowMs: nowRef.current(),
      });
    }
  }, []);

  const reviewAccept = useCallback(() => openReview('ACCEPT_TERMS'), [openReview]);
  const reviewFund = useCallback(() => openReview('FUND_ESCROW'), [openReview]);
  const cancelReview = useCallback(
    () => dispatch({ type: 'CANCEL_CONFIRM', nowMs: nowRef.current() }),
    [],
  );
  const dismissNotice = useCallback(() => dispatch({ type: 'DISMISS_NOTICE' }), []);

  const checkFundingStatus = useCallback(async () => {
    const outstanding = stateRef.current.outstandingFunding;
    if (!outstanding) return;
    const request = { pactId: link.pactId, idempotencyKey: outstanding.idempotencyKey };
    const status = await gateway.getFundingStatus(request).catch(() => null);
    dispatch({
      type: 'STATUS_RESULT',
      idempotencyKey: outstanding.idempotencyKey,
      status,
      nowMs: nowRef.current(),
    });
  }, [gateway, link.pactId]);

  const confirm = useCallback(async () => {
    const current = stateRef.current;
    const intent = current.intent;
    if (
      busyRef.current ||
      !intent ||
      (current.status !== 'confirm_accept' && current.status !== 'confirm_fund')
    )
      return;
    if (!current.walletAddress || !current.walletNetwork) return;
    busyRef.current = true;
    try {
      // Fail closed: the intent must still describe the server's current offer.
      const fresh = await loadOffer(gateway, link.pactId, nowRef.current());
      if (fresh.kind === 'error') {
        dispatch({
          type: 'LOAD_FAILED',
          code: fresh.code,
          message: `${fresh.message}`,
          nowMs: nowRef.current(),
        });
        return;
      }
      if (!fresh.offer || !(await intentMatchesOffer(intent, fresh.offer))) {
        dispatch({ type: 'PRESIGN_MISMATCH', offer: fresh.offer, nowMs: nowRef.current() });
        return;
      }
      const latest = stateRef.current;
      if (latest.intent?.intentDigest !== intent.intentDigest) return; // cancelled or wallet changed meanwhile
      const request = {
        intent,
        signerAddress: current.walletAddress,
        network: current.walletNetwork,
      };

      if (intent.action === 'ACCEPT_TERMS') {
        const attempt = latest.acceptAttempt + 1;
        dispatch({ type: 'SUBMIT_START', nowMs: nowRef.current() });
        const result = await gateway.acceptTerms(request).catch(() => ({
          ok: false as const,
          code: 'SERVICE_UNAVAILABLE' as const,
          message:
            "Couldn't reach the service. Your acceptance may not have been recorded; refresh to check.",
        }));
        dispatch({ type: 'ACCEPT_RESULT', attempt, result, nowMs: nowRef.current() });
        if (result.ok || stateRef.current.acceptAttempt !== attempt) await refresh();
        return;
      }

      dispatch({ type: 'SUBMIT_START', nowMs: nowRef.current() });
      const result = await gateway.fundEscrow(request).catch(() => null);
      dispatch({
        type: 'FUND_RESULT',
        idempotencyKey: intent.idempotencyKey,
        result,
        nowMs: nowRef.current(),
      });
    } finally {
      busyRef.current = false;
    }
  }, [gateway, link.pactId, refresh]);

  // Unconfirmed payments are reconciled by key until they resolve.
  const pollKey = state.outstandingFunding?.idempotencyKey ?? null;
  const shouldPoll =
    pollKey !== null &&
    (state.status === 'funding_submitted' || state.status === 'funding_unknown');
  useEffect(() => {
    if (!shouldPoll) return;
    const timer = setTimeout(() => void checkFundingStatus(), statusPollMs);
    return () => clearTimeout(timer);
  }, [shouldPoll, pollKey, state.diagnostics.length, statusPollMs, checkFundingStatus]);

  return {
    state,
    refresh,
    reviewAccept,
    reviewFund,
    cancelReview,
    confirm,
    checkFundingStatus,
    dismissNotice,
  };
}
