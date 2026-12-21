/**
 * Buyer acceptance & funding state machine (PACT-093). Pure and deterministic:
 * every transition is a function of (state, action); time is passed in.
 *
 * Invariants (each has a test in machine.test.ts):
 *  1. Terms are never offered for consent unless the offer's digest equals the
 *     digest pinned in the shared link.
 *  2. `accept_terms` / `fund` are only offered when `evaluatePactAction`
 *     (`@pactum/domain`, PACT-002) allows them for the buyer, the connected account
 *     is the buyer, the wallet network matches, and the snapshot is fresh.
 *  3. "Funded" is shown only after a receipt for exactly the agreed amount and this
 *     buyer's idempotency key is observed. A sent transaction is `funding_submitted`.
 *  4. While a funding attempt is outstanding (sent, or outcome unknown) no new
 *     funding attempt can start; only reconciliation (`STATUS_RESULT`) clears it.
 *     Retries reuse the deterministic idempotency key.
 *  5. Diagnostics never contain addresses, amounts, terms or signing material.
 */
import {
  evaluatePactAction,
  type PactMoneyRuleDenial,
} from '../../../../../packages/domain/src/payment-rules';
import type {
  AcceptResult,
  BuyerErrorCode,
  BuyerIntent,
  FundResult,
  FundingNetwork,
  FundingReceipt,
  FundingStatus,
  SharedPactOffer,
  ShareLink,
} from './types';

export const DEFAULT_MAX_STALENESS_MS = 60_000;
export const MAX_DIAGNOSTIC_EVENTS = 50;

export type BuyerJourneyStatus =
  | 'loading'
  | 'not_found'
  | 'load_failed'
  | 'invalid_offer'
  | 'link_mismatch'
  | 'closed'
  | 'wallet_disconnected'
  | 'wrong_account'
  | 'wrong_network'
  | 'stale'
  | 'review_terms'
  | 'confirm_accept'
  | 'accepting'
  | 'awaiting_counterparty'
  | 'ready_to_fund'
  | 'confirm_fund'
  | 'funding_signing'
  | 'funding_submitted'
  | 'funding_unknown'
  | 'funded'
  | 'terms_changed'
  | 'failed';

export interface JourneyNotice {
  readonly tone: 'info' | 'warning' | 'error';
  readonly code?: BuyerErrorCode;
  readonly message: string;
}

export interface OutstandingFunding {
  readonly idempotencyKey: string;
  readonly intent: BuyerIntent;
  readonly transactionHash: string | null;
}

export type DiagnosticType =
  | 'offer_loaded'
  | 'offer_load_failed'
  | 'link_mismatch'
  | 'wallet_changed'
  | 'stale_detected'
  | 'intent_prepared'
  | 'intent_cancelled'
  | 'presign_mismatch'
  | 'accept_started'
  | 'accept_result'
  | 'fund_started'
  | 'fund_result'
  | 'fund_ambiguous'
  | 'status_checked';

/** Safe to log: no addresses, amounts, terms or keys. */
export interface DiagnosticEvent {
  readonly atMs: number;
  readonly type: DiagnosticType;
  readonly pactId: string;
  readonly status?: BuyerJourneyStatus;
  readonly code?: string;
  readonly intentDigest?: string;
  readonly offerRevision?: number;
}

export interface BuyerJourneyState {
  readonly status: BuyerJourneyStatus;
  readonly link: ShareLink;
  readonly offer: SharedPactOffer | null;
  readonly intent: BuyerIntent | null;
  readonly outstandingFunding: OutstandingFunding | null;
  readonly receipt: FundingReceipt | null;
  readonly walletAddress: string | null;
  readonly walletNetwork: FundingNetwork | null;
  readonly maxStalenessMs: number;
  readonly notice: JourneyNotice | null;
  readonly blockReason: BuyerErrorCode | null;
  readonly acceptAttempt: number;
  readonly diagnostics: readonly DiagnosticEvent[];
}

export type BuyerJourneyAction =
  | { readonly type: 'LOAD_START' }
  | {
      readonly type: 'LOAD_SUCCESS';
      readonly offer: SharedPactOffer | null;
      readonly nowMs: number;
    }
  | {
      readonly type: 'LOAD_FAILED';
      readonly code: BuyerErrorCode;
      readonly message: string;
      readonly nowMs: number;
    }
  | {
      readonly type: 'WALLET_CHANGED';
      readonly address: string | null;
      readonly network: FundingNetwork | null;
      readonly nowMs: number;
    }
  | { readonly type: 'TICK'; readonly nowMs: number }
  | { readonly type: 'OPEN_CONFIRM'; readonly intent: BuyerIntent; readonly nowMs: number }
  | { readonly type: 'CANCEL_CONFIRM'; readonly nowMs: number }
  | {
      readonly type: 'PRESIGN_MISMATCH';
      readonly offer: SharedPactOffer | null;
      readonly nowMs: number;
    }
  | { readonly type: 'SUBMIT_START'; readonly nowMs: number }
  | {
      readonly type: 'ACCEPT_RESULT';
      readonly attempt: number;
      readonly result: AcceptResult;
      readonly nowMs: number;
    }
  | {
      readonly type: 'FUND_RESULT';
      readonly idempotencyKey: string;
      /** `null` = the call threw: outcome unknown. */
      readonly result: FundResult | null;
      readonly nowMs: number;
    }
  | {
      readonly type: 'STATUS_RESULT';
      readonly idempotencyKey: string;
      /** `null` = the status check itself failed. */
      readonly status: FundingStatus | null;
      readonly nowMs: number;
    }
  | { readonly type: 'DISMISS_NOTICE' };

export function createInitialState(
  link: ShareLink,
  walletAddress: string | null,
  walletNetwork: FundingNetwork | null,
  maxStalenessMs = DEFAULT_MAX_STALENESS_MS,
): BuyerJourneyState {
  return {
    status: 'loading',
    link,
    offer: null,
    intent: null,
    outstandingFunding: null,
    receipt: null,
    walletAddress,
    walletNetwork,
    maxStalenessMs,
    notice: null,
    blockReason: null,
    acceptAttempt: 0,
    diagnostics: [],
  };
}

function diag(
  state: BuyerJourneyState,
  event: Omit<DiagnosticEvent, 'pactId'>,
): readonly DiagnosticEvent[] {
  const next = [...state.diagnostics, { ...event, pactId: state.link.pactId }];
  return next.length > MAX_DIAGNOSTIC_EVENTS
    ? next.slice(next.length - MAX_DIAGNOSTIC_EVENTS)
    : next;
}

const DENIAL_TO_CODE: Partial<Record<PactMoneyRuleDenial, BuyerErrorCode>> = {
  ACTOR_NOT_AUTHORIZED: 'BUYER_ROLE_REQUIRED',
  AGREEMENT_NOT_DRAFT: 'AGREEMENT_NOT_DRAFT',
  TERMS_NOT_ACCEPTED: 'TERMS_NOT_ACCEPTED',
  FUNDING_NOT_PENDING: 'FUNDING_STATE_CONFLICT',
  PACT_FROZEN: 'PACT_CLOSED',
  PACT_CLOSED: 'PACT_CLOSED',
};

interface Resting {
  status: BuyerJourneyStatus;
  blockReason: BuyerErrorCode | null;
}

/** True when the receipt proves exactly this buyer's deposit of exactly the agreed amount. */
export function receiptMatches(
  receipt: FundingReceipt,
  offer: SharedPactOffer,
  idempotencyKey?: string,
): boolean {
  return (
    receipt.pactId === offer.pactId &&
    receipt.amountMinor === offer.amountMinor &&
    (idempotencyKey === undefined || receipt.idempotencyKey === idempotencyKey)
  );
}

/** The authoritative resting status for an offer, wallet and clock. */
export function evaluateResting(
  offer: SharedPactOffer | null,
  link: ShareLink,
  walletAddress: string | null,
  walletNetwork: FundingNetwork | null,
  nowMs: number,
  maxStalenessMs: number,
): Resting {
  if (!offer) return { status: 'not_found', blockReason: 'PACT_NOT_FOUND' };
  if (offer.termsDigest !== link.pinnedTermsDigest || offer.pactId !== link.pactId) {
    return { status: 'link_mismatch', blockReason: 'TERMS_CHANGED' };
  }
  if (offer.fundingState === 'funded' || offer.fundingState === 'released') {
    return offer.fundingReceipt && receiptMatches(offer.fundingReceipt, offer)
      ? { status: 'funded', blockReason: null }
      : { status: 'failed', blockReason: 'CREDITED_AMOUNT_MISMATCH' };
  }
  if (offer.fundingState === 'funding_pending')
    return { status: 'funding_submitted', blockReason: null };
  if (
    offer.agreementState === 'cancelled' ||
    offer.fundingState === 'refunded' ||
    offer.fundingState === 'cancelled' ||
    offer.lifecycle !== 'active'
  ) {
    return { status: 'closed', blockReason: 'PACT_CLOSED' };
  }
  const nowSeconds = Math.floor(nowMs / 1000);
  if (offer.agreementState === 'draft' && nowSeconds > offer.acceptBy) {
    return { status: 'closed', blockReason: 'DEADLINE_PASSED' };
  }
  if (offer.agreementState === 'accepted' && nowSeconds > offer.fundBy) {
    return { status: 'closed', blockReason: 'DEADLINE_PASSED' };
  }
  if (!walletAddress) return { status: 'wallet_disconnected', blockReason: 'WALLET_REQUIRED' };
  if (walletAddress !== offer.buyer)
    return { status: 'wrong_account', blockReason: 'WRONG_ACCOUNT' };
  if (walletNetwork !== offer.network)
    return { status: 'wrong_network', blockReason: 'NETWORK_MISMATCH' };
  if (nowMs - offer.fetchedAtMs > maxStalenessMs)
    return { status: 'stale', blockReason: 'STALE_OFFER' };

  const context = {
    agreementState: offer.agreementState,
    fundingState: offer.fundingState,
    lifecycle: offer.lifecycle,
    workState: 'no_delivery' as const,
  };

  if (offer.agreementState === 'draft') {
    if (offer.buyerAccepted)
      return { status: 'awaiting_counterparty', blockReason: 'TERMS_NOT_ACCEPTED' };
    const decision = evaluatePactAction('accept_terms', 'buyer', context);
    return decision.allowed
      ? { status: 'review_terms', blockReason: null }
      : { status: 'failed', blockReason: DENIAL_TO_CODE[decision.reason] ?? 'AGREEMENT_NOT_DRAFT' };
  }

  const decision = evaluatePactAction('fund', 'buyer', context);
  if (!decision.allowed) {
    // Accepted by both, escrow not yet bound: waiting on PACT-031, not an error.
    if (decision.reason === 'FUNDING_NOT_PENDING' && offer.fundingState === 'draft') {
      return { status: 'awaiting_counterparty', blockReason: 'ESCROW_NOT_BOUND' };
    }
    return {
      status: 'failed',
      blockReason: DENIAL_TO_CODE[decision.reason] ?? 'FUNDING_STATE_CONFLICT',
    };
  }
  if (offer.escrowAddress === '')
    return { status: 'awaiting_counterparty', blockReason: 'ESCROW_NOT_BOUND' };
  return { status: 'ready_to_fund', blockReason: null };
}

function rest(
  state: BuyerJourneyState,
  nowMs: number,
  overrides: Partial<BuyerJourneyState> = {},
): BuyerJourneyState {
  const merged = { ...state, ...overrides };
  const resting = evaluateResting(
    merged.offer,
    merged.link,
    merged.walletAddress,
    merged.walletNetwork,
    nowMs,
    merged.maxStalenessMs,
  );
  return {
    ...merged,
    status: resting.status,
    blockReason: resting.blockReason,
    intent: null,
    receipt:
      resting.status === 'funded'
        ? (merged.offer?.fundingReceipt ?? merged.receipt)
        : merged.receipt,
  };
}

/** Statuses that are pure functions of offer + wallet + clock. */
const RESTING: ReadonlySet<BuyerJourneyStatus> = new Set([
  'wallet_disconnected',
  'wrong_account',
  'wrong_network',
  'stale',
  'review_terms',
  'awaiting_counterparty',
  'ready_to_fund',
  'closed',
]);

const PRE_DEPOSIT_REJECTIONS: ReadonlySet<BuyerErrorCode> = new Set([
  'WALLET_REJECTED',
  'INSUFFICIENT_FUNDS',
  'TERMS_NOT_ACCEPTED',
  'TERMS_CHANGED',
  'FUNDING_STATE_CONFLICT',
  'STALE_OFFER',
  'NETWORK_MISMATCH',
  'BUYER_ROLE_REQUIRED',
  'WRONG_ACCOUNT',
  'ESCROW_NOT_BOUND',
  'UNSUPPORTED_ASSET',
  'UNSUPPORTED_NETWORK',
  'DEADLINE_PASSED',
  'PACT_CLOSED',
]);

/** Funding outcomes where money may have moved: keep the latch, block re-funding. */
const POST_DEPOSIT_FAILURES: ReadonlySet<BuyerErrorCode> = new Set([
  'ESCROW_BALANCE_CONFLICT',
  'CREDITED_AMOUNT_MISMATCH',
]);

function applyReceipt(
  state: BuyerJourneyState,
  receipt: FundingReceipt,
  nowMs: number,
  diagType: DiagnosticType,
): BuyerJourneyState {
  const outstanding = state.outstandingFunding!;
  const matches = state.offer
    ? receiptMatches(receipt, state.offer, outstanding.idempotencyKey) &&
      receipt.amountMinor.toString() === outstanding.intent.amountMinor
    : false;
  if (!matches) {
    return {
      ...state,
      status: 'failed',
      blockReason: 'CREDITED_AMOUNT_MISMATCH',
      notice: {
        tone: 'error',
        code: 'CREDITED_AMOUNT_MISMATCH',
        message:
          'The escrow reported a deposit that does not match the agreed amount. Do not pay again; contact support with the diagnostic reference.',
      },
      diagnostics: diag(state, { atMs: nowMs, type: diagType, code: 'CREDITED_AMOUNT_MISMATCH' }),
    };
  }
  return {
    ...state,
    status: 'funded',
    blockReason: null,
    intent: null,
    outstandingFunding: null,
    receipt,
    notice: null,
    diagnostics: diag(state, { atMs: nowMs, type: diagType, code: 'CONFIRMED' }),
  };
}

export function buyerJourneyReducer(
  state: BuyerJourneyState,
  action: BuyerJourneyAction,
): BuyerJourneyState {
  switch (action.type) {
    case 'LOAD_START':
      // Never mask an in-flight signature or an outstanding deposit behind "loading".
      if (
        state.status === 'accepting' ||
        state.status === 'funding_signing' ||
        state.outstandingFunding
      )
        return state;
      return { ...state, status: 'loading' };

    case 'LOAD_SUCCESS': {
      const offer = action.offer;
      const base: BuyerJourneyState = { ...state, offer };
      // Invariant 4: an outstanding attempt survives refreshes until the offer shows
      // the deposit or reconciliation resolves it.
      if (state.outstandingFunding) {
        if (
          offer &&
          (offer.fundingState === 'funded' || offer.fundingState === 'released') &&
          offer.fundingReceipt
        ) {
          return applyReceipt(base, offer.fundingReceipt, action.nowMs, 'offer_loaded');
        }
        const status: BuyerJourneyStatus =
          state.status === 'funding_submitted' || state.status === 'failed'
            ? state.status
            : 'funding_unknown';
        return {
          ...base,
          offer: offer ?? state.offer,
          status,
          diagnostics: diag(state, {
            atMs: action.nowMs,
            type: 'offer_loaded',
            status,
            offerRevision: offer?.offerRevision,
          }),
        };
      }
      const next = rest(base, action.nowMs);
      return {
        ...next,
        diagnostics: diag(state, {
          atMs: action.nowMs,
          type: next.status === 'link_mismatch' ? 'link_mismatch' : 'offer_loaded',
          status: next.status,
          offerRevision: offer?.offerRevision,
        }),
      };
    }

    case 'LOAD_FAILED': {
      const status: BuyerJourneyStatus =
        action.code === 'INVALID_OFFER' || action.code === 'PRIVATE_DATA_REJECTED'
          ? 'invalid_offer'
          : 'load_failed';
      // Never drop an outstanding funding latch because a refresh failed.
      if (state.outstandingFunding) {
        return {
          ...state,
          status: state.status === 'loading' ? 'funding_unknown' : state.status,
          notice: { tone: 'warning', code: action.code, message: action.message },
          diagnostics: diag(state, {
            atMs: action.nowMs,
            type: 'offer_load_failed',
            code: action.code,
          }),
        };
      }
      return {
        ...state,
        status,
        intent: null,
        blockReason: action.code,
        notice: { tone: 'error', code: action.code, message: action.message },
        diagnostics: diag(state, {
          atMs: action.nowMs,
          type: 'offer_load_failed',
          code: action.code,
        }),
      };
    }

    case 'WALLET_CHANGED': {
      if (action.address === state.walletAddress && action.network === state.walletNetwork)
        return state;
      const diagnostics = diag(state, {
        atMs: action.nowMs,
        type: 'wallet_changed',
        status: state.status,
      });
      const wallet = { walletAddress: action.address, walletNetwork: action.network, diagnostics };
      if (state.status === 'funding_signing') {
        // The wallet prompt may already have submitted. Treat as unknown, never as "nothing happened".
        return {
          ...state,
          ...wallet,
          status: 'funding_unknown',
          notice: {
            tone: 'warning',
            message:
              'Your wallet changed while a payment was being signed. Checking whether it was sent — do not pay again.',
          },
        };
      }
      if (state.outstandingFunding || state.status === 'funded' || state.status === 'failed') {
        return { ...state, ...wallet };
      }
      if (state.status === 'loading' || !state.offer) return { ...state, ...wallet };
      const aborted =
        state.status === 'confirm_accept' ||
        state.status === 'confirm_fund' ||
        state.status === 'accepting';
      const next = rest(state, action.nowMs, wallet);
      return aborted
        ? {
            ...next,
            acceptAttempt: state.acceptAttempt + (state.status === 'accepting' ? 1 : 0),
            notice: {
              tone: 'warning',
              code: 'WRONG_ACCOUNT',
              message:
                'Your wallet account or network changed. Review the terms again before signing.',
            },
          }
        : next;
    }

    case 'TICK': {
      if (!state.offer) return state;
      if (
        !RESTING.has(state.status) &&
        state.status !== 'confirm_accept' &&
        state.status !== 'confirm_fund'
      ) {
        return state;
      }
      const next = rest(state, action.nowMs);
      if (next.status === state.status && state.intent === null) return state;
      if (state.status === 'confirm_accept' || state.status === 'confirm_fund') {
        const stillOk =
          (state.status === 'confirm_accept' && next.status === 'review_terms') ||
          (state.status === 'confirm_fund' && next.status === 'ready_to_fund');
        if (stillOk) return state;
      }
      return {
        ...next,
        diagnostics:
          next.status === 'stale'
            ? diag(state, { atMs: action.nowMs, type: 'stale_detected', status: next.status })
            : state.diagnostics,
      };
    }

    case 'OPEN_CONFIRM': {
      const ok =
        (state.status === 'review_terms' && action.intent.action === 'ACCEPT_TERMS') ||
        (state.status === 'ready_to_fund' && action.intent.action === 'FUND_ESCROW');
      if (!ok || state.outstandingFunding) return state;
      return {
        ...state,
        status: action.intent.action === 'ACCEPT_TERMS' ? 'confirm_accept' : 'confirm_fund',
        intent: action.intent,
        notice: null,
        diagnostics: diag(state, {
          atMs: action.nowMs,
          type: 'intent_prepared',
          intentDigest: action.intent.intentDigest,
          offerRevision: action.intent.offerRevision,
        }),
      };
    }

    case 'CANCEL_CONFIRM':
      if (state.status !== 'confirm_accept' && state.status !== 'confirm_fund') return state;
      return {
        ...rest(state, action.nowMs),
        diagnostics: diag(state, {
          atMs: action.nowMs,
          type: 'intent_cancelled',
          intentDigest: state.intent?.intentDigest,
        }),
      };

    case 'PRESIGN_MISMATCH':
      if (state.status !== 'confirm_accept' && state.status !== 'confirm_fund') return state;
      return {
        ...state,
        offer: action.offer ?? state.offer,
        status: 'terms_changed',
        blockReason: 'TERMS_CHANGED',
        intent: null,
        notice: {
          tone: 'warning',
          code: 'TERMS_CHANGED',
          message:
            'The offer changed after you reviewed it. Nothing was signed. Review the updated offer.',
        },
        diagnostics: diag(state, {
          atMs: action.nowMs,
          type: 'presign_mismatch',
          intentDigest: state.intent?.intentDigest,
        }),
      };

    case 'SUBMIT_START': {
      // Invariant: one signature per confirmation; double clicks are no-ops.
      if (!state.intent) return state;
      if (state.status === 'confirm_accept') {
        return {
          ...state,
          status: 'accepting',
          acceptAttempt: state.acceptAttempt + 1,
          diagnostics: diag(state, {
            atMs: action.nowMs,
            type: 'accept_started',
            intentDigest: state.intent.intentDigest,
          }),
        };
      }
      if (state.status === 'confirm_fund' && !state.outstandingFunding) {
        return {
          ...state,
          status: 'funding_signing',
          outstandingFunding: {
            idempotencyKey: state.intent.idempotencyKey,
            intent: state.intent,
            transactionHash: null,
          },
          diagnostics: diag(state, {
            atMs: action.nowMs,
            type: 'fund_started',
            intentDigest: state.intent.intentDigest,
          }),
        };
      }
      return state;
    }

    case 'ACCEPT_RESULT': {
      if (state.status !== 'accepting' || action.attempt !== state.acceptAttempt) return state;
      const diagnostics = diag(state, {
        atMs: action.nowMs,
        type: 'accept_result',
        code: action.result.ok ? 'OK' : action.result.code,
        intentDigest: state.intent?.intentDigest,
      });
      if (action.result.ok) {
        return {
          ...state,
          status: 'loading',
          intent: null,
          notice: { tone: 'info', message: 'Terms accepted. Refreshing the agreement…' },
          diagnostics,
        };
      }
      const { code, message } = action.result;
      if (code === 'WALLET_REJECTED') {
        return {
          ...rest(state, action.nowMs),
          notice: {
            tone: 'warning',
            code,
            message: 'You declined the signature. Nothing was accepted.',
          },
          diagnostics,
        };
      }
      if (code === 'TERMS_CHANGED' || code === 'STALE_OFFER' || code === 'AGREEMENT_NOT_DRAFT') {
        return {
          ...state,
          status: 'terms_changed',
          blockReason: code,
          intent: null,
          notice: { tone: 'warning', code, message },
          diagnostics,
        };
      }
      return {
        ...state,
        status: 'failed',
        blockReason: code,
        intent: null,
        notice: { tone: 'error', code, message },
        diagnostics,
      };
    }

    case 'FUND_RESULT': {
      const outstanding = state.outstandingFunding;
      if (!outstanding || outstanding.idempotencyKey !== action.idempotencyKey) return state;
      if (
        state.status !== 'funding_signing' &&
        state.status !== 'funding_unknown' &&
        state.status !== 'funding_submitted'
      ) {
        return state;
      }
      const result = action.result;
      if (result === null) {
        return {
          ...state,
          status: 'funding_unknown',
          notice: {
            tone: 'warning',
            code: 'AMBIGUOUS',
            message:
              "We couldn't confirm whether your payment was sent. Don't pay again — check the payment status first.",
          },
          diagnostics: diag(state, {
            atMs: action.nowMs,
            type: 'fund_ambiguous',
            code: 'AMBIGUOUS',
            intentDigest: outstanding.intent.intentDigest,
          }),
        };
      }
      const diagnostics = diag(state, {
        atMs: action.nowMs,
        type: 'fund_result',
        code: result.kind === 'rejected' ? result.code : result.kind.toUpperCase(),
        intentDigest: outstanding.intent.intentDigest,
      });
      if (result.kind === 'confirmed')
        return applyReceipt({ ...state, diagnostics }, result.receipt, action.nowMs, 'fund_result');
      if (result.kind === 'submitted') {
        return {
          ...state,
          status: 'funding_submitted',
          outstandingFunding: { ...outstanding, transactionHash: result.transactionHash },
          notice: null,
          diagnostics,
        };
      }
      if (result.code === 'FUNDING_IN_PROGRESS' || result.code === 'AMBIGUOUS') {
        return {
          ...state,
          status: 'funding_unknown',
          notice: { tone: 'warning', code: result.code, message: result.message },
          diagnostics,
        };
      }
      if (POST_DEPOSIT_FAILURES.has(result.code)) {
        return {
          ...state,
          status: 'failed',
          blockReason: result.code,
          notice: { tone: 'error', code: result.code, message: result.message },
          diagnostics,
        };
      }
      if (PRE_DEPOSIT_REJECTIONS.has(result.code)) {
        const cleared = rest({ ...state, outstandingFunding: null, diagnostics }, action.nowMs);
        const message =
          result.code === 'WALLET_REJECTED'
            ? 'You declined the payment in your wallet. No funds moved.'
            : result.code === 'INSUFFICIENT_FUNDS'
              ? 'Your wallet does not have enough available balance. No funds moved.'
              : `${result.message} No funds moved.`;
        const needsReview =
          result.code === 'TERMS_CHANGED' ||
          result.code === 'TERMS_NOT_ACCEPTED' ||
          result.code === 'FUNDING_STATE_CONFLICT' ||
          result.code === 'STALE_OFFER';
        return {
          ...cleared,
          status: needsReview ? 'terms_changed' : cleared.status,
          blockReason: needsReview ? result.code : cleared.blockReason,
          notice: {
            tone: result.code === 'WALLET_REJECTED' ? 'warning' : 'error',
            code: result.code,
            message,
          },
        };
      }
      // Unknown server code: we cannot prove nothing moved, so keep the latch.
      return {
        ...state,
        status: 'funding_unknown',
        notice: { tone: 'warning', code: result.code, message: result.message },
        diagnostics,
      };
    }

    case 'STATUS_RESULT': {
      const outstanding = state.outstandingFunding;
      if (!outstanding || outstanding.idempotencyKey !== action.idempotencyKey) return state;
      if (state.status !== 'funding_unknown' && state.status !== 'funding_submitted') return state;
      const status = action.status;
      if (status === null) {
        return {
          ...state,
          notice: {
            tone: 'warning',
            code: 'SERVICE_UNAVAILABLE',
            message: "Couldn't check the payment status. Try again shortly — do not pay again.",
          },
          diagnostics: diag(state, {
            atMs: action.nowMs,
            type: 'status_checked',
            code: 'SERVICE_UNAVAILABLE',
          }),
        };
      }
      const diagnostics = diag(state, {
        atMs: action.nowMs,
        type: 'status_checked',
        code: status.kind.toUpperCase(),
      });
      if (status.kind === 'confirmed')
        return applyReceipt(
          { ...state, diagnostics },
          status.receipt,
          action.nowMs,
          'status_checked',
        );
      if (status.kind === 'pending') {
        return {
          ...state,
          status: 'funding_submitted',
          outstandingFunding: { ...outstanding, transactionHash: status.transactionHash },
          notice: null,
          diagnostics,
        };
      }
      if (status.kind === 'none' && state.status === 'funding_submitted') {
        // A transaction hash was reported; "none" is a lagging index, not proof nothing moved.
        return { ...state, diagnostics };
      }
      const cleared = rest({ ...state, outstandingFunding: null, diagnostics }, action.nowMs);
      return {
        ...cleared,
        notice:
          status.kind === 'none'
            ? {
                tone: 'info',
                message: 'No payment was found for this attempt. You can safely try again.',
              }
            : { tone: 'error', code: status.code, message: `${status.message} No funds moved.` },
      };
    }

    case 'DISMISS_NOTICE':
      return state.notice ? { ...state, notice: null } : state;

    default:
      return state;
  }
}
