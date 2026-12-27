/**
 * Deterministic, fail-closed state machine for the Approval & Payment-Release Journey (#503).
 *
 * Complexity:
 * - Every transition runs in O(1) time and O(1) space.
 * - Diagnostic event history is capped at `MAX_DIAGNOSTIC_EVENTS` (bounded O(1) memory).
 */
import type {
  ApprovalPactView,
  CanonicalReleaseIntent,
  DiagnosticEvent,
  Network,
  PayoutPreview,
  ReleaseConfirmation,
  ReleaseGatewayErrorCode,
  ReleaseGatewayResult,
} from './approvalTypes';

export const DEFAULT_MAX_STALENESS_MS = 60_000;
export const MAX_DIAGNOSTIC_EVENTS = 50;

export type JourneyStatus =
  | 'loading'
  | 'empty'
  | 'wallet_disconnected'
  | 'unauthorized'
  | 'ready'
  | 'stale'
  | 'reviewing_intent'
  | 'signing'
  | 'confirmed'
  | 'disputed'
  | 'changed'
  | 'failed';

export interface JourneyState {
  readonly status: JourneyStatus;
  readonly pactId: string;
  readonly view: ApprovalPactView | null;
  readonly preview: PayoutPreview | null;
  readonly intent: CanonicalReleaseIntent | null;
  readonly connectedAddress: string | null;
  readonly connectedNetwork: Network;
  readonly confirmation: ReleaseConfirmation | null;
  readonly errorCode: ReleaseGatewayErrorCode | null;
  readonly errorMessage: string | null;
  readonly retryable: boolean;
  readonly observedRevision: number | null;
  readonly observedContentDigest: string | null;
  readonly attemptCount: number;
  readonly diagnostics: readonly DiagnosticEvent[];
}

export type JourneyAction =
  | { readonly type: 'LOAD_START'; readonly pactId: string }
  | {
      readonly type: 'LOAD_SUCCESS';
      readonly view: ApprovalPactView | null;
      readonly preview: PayoutPreview | null;
      readonly nowMs: number;
      readonly maxStalenessMs?: number;
    }
  | { readonly type: 'LOAD_ERROR'; readonly message: string; readonly nowMs: number }
  | { readonly type: 'MARK_STALE'; readonly nowMs: number }
  | {
      readonly type: 'WALLET_UPDATED';
      readonly address: string | null;
      readonly network: Network;
      readonly nowMs: number;
      readonly maxStalenessMs?: number;
    }
  | { readonly type: 'OPEN_INTENT_REVIEW'; readonly intent: CanonicalReleaseIntent; readonly nowMs: number }
  | { readonly type: 'CANCEL_INTENT_REVIEW' }
  | { readonly type: 'SIGN_START'; readonly nowMs: number }
  | { readonly type: 'RELEASE_RESULT'; readonly result: ReleaseGatewayResult; readonly nowMs: number }
  | { readonly type: 'RETRY_RELEASE'; readonly nowMs: number };

function appendDiagnostic(
  list: readonly DiagnosticEvent[],
  event: DiagnosticEvent,
): readonly DiagnosticEvent[] {
  if (list.length >= MAX_DIAGNOSTIC_EVENTS) {
    return [...list.slice(list.length - MAX_DIAGNOSTIC_EVENTS + 1), event];
  }
  return [...list, event];
}

export function createInitialJourneyState(
  pactId: string,
  connectedAddress: string | null,
  connectedNetwork: Network,
): JourneyState {
  return {
    status: 'loading',
    pactId,
    view: null,
    preview: null,
    intent: null,
    connectedAddress,
    connectedNetwork,
    confirmation: null,
    errorCode: null,
    errorMessage: null,
    retryable: false,
    observedRevision: null,
    observedContentDigest: null,
    attemptCount: 0,
    diagnostics: [],
  };
}

/**
 * Evaluates the authoritative resting status for a loaded view given the current
 * wallet, network, lifecycle, funding state, and staleness window.
 */
function evaluateRestingStatus(
  view: ApprovalPactView | null,
  connectedAddress: string | null,
  connectedNetwork: Network,
  nowMs: number,
  maxStalenessMs: number,
): { status: JourneyStatus; errorMessage: string | null; errorCode: ReleaseGatewayErrorCode | null } {
  if (!view || !view.latestRevision || view.approvalState.status === 'no_delivery') {
    return { status: 'empty', errorMessage: null, errorCode: null };
  }

  if (view.pact.lifecycle === 'frozen') {
    return {
      status: 'disputed',
      errorMessage: 'This pact is currently frozen due to an active dispute. Payout release is blocked.',
      errorCode: 'PACT_DISPUTED',
    };
  }

  if (view.pact.fundingState === 'released') {
    return {
      status: 'confirmed',
      errorMessage: null,
      errorCode: null,
    };
  }

  if (view.pact.fundingState !== 'funded') {
    return {
      status: 'failed',
      errorMessage: `Pact escrow is in "${view.pact.fundingState}" state and cannot be released.`,
      errorCode: 'UNAUTHORIZED',
    };
  }

  if (!connectedAddress) {
    return { status: 'wallet_disconnected', errorMessage: null, errorCode: null };
  }

  if (connectedAddress !== view.pact.buyer) {
    return {
      status: 'unauthorized',
      errorMessage: 'Only the designated buyer address can approve this revision and release payment.',
      errorCode: 'UNAUTHORIZED',
    };
  }

  if (connectedNetwork !== view.pact.network) {
    return {
      status: 'unauthorized',
      errorMessage: `Network mismatch: wallet is on ${connectedNetwork}, but pact requires ${view.pact.network}.`,
      errorCode: 'NETWORK_MISMATCH',
    };
  }

  if (nowMs - view.fetchedAtMs > maxStalenessMs) {
    return {
      status: 'stale',
      errorMessage: 'Pact data is stale. Refresh before reviewing or authorizing payment.',
      errorCode: 'STALE_SNAPSHOT',
    };
  }

  return { status: 'ready', errorMessage: null, errorCode: null };
}

export function approvalJourneyReducer(
  state: JourneyState,
  action: JourneyAction,
): JourneyState {
  switch (action.type) {
    case 'LOAD_START':
      return {
        ...state,
        status: 'loading',
        pactId: action.pactId,
        intent: null,
        errorCode: null,
        errorMessage: null,
        retryable: false,
        observedRevision: null,
        observedContentDigest: null,
      };

    case 'LOAD_SUCCESS': {
      const maxStalenessMs = action.maxStalenessMs ?? DEFAULT_MAX_STALENESS_MS;
      const evaluated = evaluateRestingStatus(
        action.view,
        state.connectedAddress,
        state.connectedNetwork,
        action.nowMs,
        maxStalenessMs,
      );

      const diag = appendDiagnostic(state.diagnostics, {
        timestampMs: action.nowMs,
        type: evaluated.status === 'stale' ? 'stale_detected' : 'view_loaded',
        pactId: state.pactId,
        revision: action.view?.latestRevision?.revision,
      });

      return {
        ...state,
        status: evaluated.status,
        view: action.view,
        preview: action.preview,
        intent: null,
        errorCode: evaluated.errorCode,
        errorMessage: evaluated.errorMessage,
        retryable: evaluated.status === 'stale',
        observedRevision: null,
        observedContentDigest: null,
        diagnostics: diag,
      };
    }

    case 'LOAD_ERROR':
      return {
        ...state,
        status: 'failed',
        intent: null,
        errorCode: 'TRANSIENT_RPC_ERROR',
        errorMessage: action.message,
        retryable: true,
        diagnostics: appendDiagnostic(state.diagnostics, {
          timestampMs: action.nowMs,
          type: 'release_failed',
          pactId: state.pactId,
          errorCode: 'TRANSIENT_RPC_ERROR',
        }),
      };

    case 'MARK_STALE':
      // Never downgrade a terminal confirmed/disputed/changed state.
      if (
        state.status === 'confirmed' ||
        state.status === 'disputed' ||
        state.status === 'changed' ||
        state.status === 'loading' ||
        state.status === 'empty'
      ) {
        return state;
      }
      return {
        ...state,
        status: 'stale',
        intent: null,
        errorCode: 'STALE_SNAPSHOT',
        errorMessage: 'Pact data is stale. Refresh before authorizing payment.',
        retryable: true,
        diagnostics: appendDiagnostic(state.diagnostics, {
          timestampMs: action.nowMs,
          type: 'stale_detected',
          pactId: state.pactId,
          revision: state.view?.latestRevision?.revision,
        }),
      };

    case 'WALLET_UPDATED': {
      const addressChanged = action.address !== state.connectedAddress;
      const networkChanged = action.network !== state.connectedNetwork;
      if (!addressChanged && !networkChanged) {
        return state;
      }

      const maxStalenessMs = action.maxStalenessMs ?? DEFAULT_MAX_STALENESS_MS;
      const diagType = addressChanged ? 'wallet_changed' : 'network_changed';
      const diagnostics = appendDiagnostic(state.diagnostics, {
        timestampMs: action.nowMs,
        type: diagType,
        pactId: state.pactId,
        revision: state.view?.latestRevision?.revision,
      });

      // Preserve terminal confirmed state, but abort any in-flight review/signing.
      if (state.status === 'confirmed') {
        return {
          ...state,
          connectedAddress: action.address,
          connectedNetwork: action.network,
          diagnostics,
        };
      }

      const evaluated = evaluateRestingStatus(
        state.view,
        action.address,
        action.network,
        action.nowMs,
        maxStalenessMs,
      );

      return {
        ...state,
        status: state.view ? evaluated.status : state.status,
        connectedAddress: action.address,
        connectedNetwork: action.network,
        intent: null,
        errorCode: evaluated.errorCode,
        errorMessage: evaluated.errorMessage,
        retryable: evaluated.status === 'stale',
        diagnostics,
      };
    }

    case 'OPEN_INTENT_REVIEW': {
      if (state.status !== 'ready') {
        return state;
      }
      return {
        ...state,
        status: 'reviewing_intent',
        intent: action.intent,
        errorCode: null,
        errorMessage: null,
        diagnostics: appendDiagnostic(state.diagnostics, {
          timestampMs: action.nowMs,
          type: 'intent_prepared',
          pactId: state.pactId,
          revision: action.intent.revision,
          intentDigest: action.intent.intentDigest,
          idempotencyKey: action.intent.idempotencyKey,
        }),
      };
    }

    case 'CANCEL_INTENT_REVIEW':
      if (state.status !== 'reviewing_intent') {
        return state;
      }
      return {
        ...state,
        status: 'ready',
        intent: null,
      };

    case 'SIGN_START': {
      // Prevent concurrent double-submission: only allowed from reviewing_intent or retryable failed state with intent.
      if (
        !state.intent ||
        (state.status !== 'reviewing_intent' && !(state.status === 'failed' && state.retryable))
      ) {
        return state;
      }
      return {
        ...state,
        status: 'signing',
        errorCode: null,
        errorMessage: null,
        attemptCount: state.attemptCount + 1,
        diagnostics: appendDiagnostic(state.diagnostics, {
          timestampMs: action.nowMs,
          type: 'release_started',
          pactId: state.pactId,
          revision: state.intent.revision,
          intentDigest: state.intent.intentDigest,
          idempotencyKey: state.intent.idempotencyKey,
        }),
      };
    }

    case 'RELEASE_RESULT': {
      if (state.status !== 'signing') {
        return state;
      }

      if (action.result.ok) {
        return {
          ...state,
          status: 'confirmed',
          confirmation: action.result.confirmation,
          errorCode: null,
          errorMessage: null,
          retryable: false,
          diagnostics: appendDiagnostic(state.diagnostics, {
            timestampMs: action.nowMs,
            type: 'release_confirmed',
            pactId: state.pactId,
            revision: action.result.confirmation.revision,
            intentDigest: state.intent?.intentDigest,
            idempotencyKey: state.intent?.idempotencyKey,
          }),
        };
      }

      const { code, message, retryable, observedRevision, observedContentDigest } = action.result;

      if (code === 'PACT_DISPUTED') {
        return {
          ...state,
          status: 'disputed',
          intent: null,
          errorCode: code,
          errorMessage: message,
          retryable: false,
          diagnostics: appendDiagnostic(state.diagnostics, {
            timestampMs: action.nowMs,
            type: 'release_disputed',
            pactId: state.pactId,
            revision: state.intent?.revision,
            errorCode: code,
          }),
        };
      }

      if (code === 'REVISION_CHANGED') {
        return {
          ...state,
          status: 'changed',
          intent: null,
          errorCode: code,
          errorMessage: message,
          retryable: false,
          observedRevision: observedRevision ?? null,
          observedContentDigest: observedContentDigest ?? null,
          diagnostics: appendDiagnostic(state.diagnostics, {
            timestampMs: action.nowMs,
            type: 'release_changed',
            pactId: state.pactId,
            revision: observedRevision ?? state.intent?.revision,
            errorCode: code,
          }),
        };
      }

      if (code === 'STALE_SNAPSHOT') {
        return {
          ...state,
          status: 'stale',
          intent: null,
          errorCode: code,
          errorMessage: message,
          retryable: true,
          diagnostics: appendDiagnostic(state.diagnostics, {
            timestampMs: action.nowMs,
            type: 'stale_detected',
            pactId: state.pactId,
            errorCode: code,
          }),
        };
      }

      return {
        ...state,
        status: 'failed',
        errorCode: code,
        errorMessage: message,
        retryable,
        // Retain intent on retryable failure so retry reuses the exact idempotencyKey.
        intent: retryable ? state.intent : null,
        diagnostics: appendDiagnostic(state.diagnostics, {
          timestampMs: action.nowMs,
          type: 'release_failed',
          pactId: state.pactId,
          revision: state.intent?.revision,
          idempotencyKey: state.intent?.idempotencyKey,
          errorCode: code,
        }),
      };
    }

    case 'RETRY_RELEASE': {
      if (state.status !== 'failed' || !state.retryable || !state.intent) {
        return state;
      }
      return {
        ...state,
        status: 'reviewing_intent',
        errorCode: null,
        errorMessage: null,
        diagnostics: appendDiagnostic(state.diagnostics, {
          timestampMs: action.nowMs,
          type: 'retry_requested',
          pactId: state.pactId,
          revision: state.intent.revision,
          idempotencyKey: state.intent.idempotencyKey,
        }),
      };
    }

    default:
      return state;
  }
}
