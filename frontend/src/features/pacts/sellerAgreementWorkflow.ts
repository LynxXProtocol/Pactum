/**
 * Pure workflow reducer & state transitions for the Seller Agreement Creation & Sharing Journey
 * (PACT-094 / #502).
 *
 * Explicitly models every required operational state:
 * - wallet_disconnected / wrong_network / auth_required / account_changed
 * - empty / editing / previewing_intent / submitting
 * - loading / ready / stale / rejected (with safe retry preserving unsaved form edits)
 */
import type {
  IssuedShareInvitation,
  SellerAgreementFormValues,
  SellerApiErrorCode,
  SellerCanonicalIntent,
  SellerFieldErrors,
  SellerFieldKey,
  SellerInvitationSummary,
  SellerPactRecord,
  SellerPactVersionRecord,
  ValidatedSellerTerms,
} from './sellerAgreementTypes';
import { createDefaultSellerFormValues } from './sellerAgreementValidation';

export type SellerJourneyStatus =
  | 'wallet_disconnected'
  | 'wrong_network'
  | 'auth_required'
  | 'account_changed'
  | 'empty'
  | 'loading'
  | 'editing'
  | 'previewing_intent'
  | 'submitting'
  | 'ready'
  | 'stale'
  | 'rejected';

export interface SellerPendingConfirmation {
  readonly intent: SellerCanonicalIntent;
  readonly validated: ValidatedSellerTerms;
  /** Session epoch & signer captured when preview opened so mid-dialog wallet changes fail closed. */
  readonly capturedEpoch: number;
  readonly capturedAddress: string;
  readonly targetInvitationId: string | null;
}

export interface SellerRetryRequest {
  readonly label: string;
  readonly intent: SellerCanonicalIntent;
  readonly validated: ValidatedSellerTerms;
  readonly targetInvitationId: string | null;
}

export interface SellerWorkflowState {
  readonly status: SellerJourneyStatus;
  readonly walletAddress: string | null;
  readonly supportedNetwork: boolean;
  readonly hasAuthToken: boolean;
  readonly sessionEpoch: number;
  readonly form: SellerAgreementFormValues;
  readonly fieldErrors: SellerFieldErrors;
  readonly dirty: boolean;
  readonly draft: SellerPactRecord | null;
  readonly versions: readonly SellerPactVersionRecord[];
  readonly invitations: readonly SellerInvitationSummary[];
  /** Raw token is kept in memory only for newly generated links during the active tab session. */
  readonly revealedTokens: Readonly<Record<string, string>>;
  readonly lastCreatedInvitation: IssuedShareInvitation | null;
  readonly copiedInvitationId: string | null;
  readonly previewDigest: string | null;
  readonly pendingConfirmation: SellerPendingConfirmation | null;
  readonly lastFailedRequest: SellerRetryRequest | null;
  readonly errorCode: SellerApiErrorCode | null;
  readonly errorMessage: string | null;
  readonly retryable: boolean;
  readonly statusMessage: string | null;
}

export type SellerWorkflowAction =
  | {
      type: 'WALLET_SYNC';
      walletAddress: string | null;
      supportedNetwork: boolean;
      hasAuthToken: boolean;
      sessionEpoch: number;
      requireAuthToken?: boolean;
    }
  | { type: 'UPDATE_FIELD'; field: SellerFieldKey; value: string | number }
  | { type: 'SET_FIELD_ERRORS'; errors: SellerFieldErrors; message?: string }
  | { type: 'SET_PREVIEW_DIGEST'; digest: string | null }
  | { type: 'OPEN_CONFIRMATION'; pending: SellerPendingConfirmation }
  | { type: 'CANCEL_CONFIRMATION' }
  | { type: 'START_LOADING'; message?: string }
  | { type: 'START_SUBMIT' }
  | {
      type: 'DRAFT_SAVED';
      pact: SellerPactRecord;
      versions: readonly SellerPactVersionRecord[];
      invitations: readonly SellerInvitationSummary[];
      message: string;
    }
  | {
      type: 'LOADED_PACT';
      pact: SellerPactRecord;
      versions: readonly SellerPactVersionRecord[];
      invitations: readonly SellerInvitationSummary[];
      resetForm: SellerAgreementFormValues;
      preserveDirty?: boolean;
      message?: string;
    }
  | {
      type: 'INVITATION_ISSUED';
      issued: IssuedShareInvitation;
      invitations: readonly SellerInvitationSummary[];
      message: string;
    }
  | {
      type: 'INVITATION_REVOKED';
      revoked: SellerInvitationSummary;
      invitations: readonly SellerInvitationSummary[];
      message: string;
    }
  | {
      type: 'MARK_COPIED';
      invitationId: string | null;
    }
  | {
      type: 'REQUEST_FAILED';
      code: SellerApiErrorCode;
      message: string;
      retryable: boolean;
      failedRequest?: SellerRetryRequest | null;
    }
  | { type: 'RESET_NEW_DRAFT'; nowMs?: number }
  | { type: 'DISMISS_STATUS' };

export function resolveBaseStatus(input: {
  walletAddress: string | null;
  supportedNetwork: boolean;
  hasAuthToken: boolean;
  requireAuthToken: boolean;
  draft: SellerPactRecord | null;
  dirty: boolean;
}): SellerJourneyStatus {
  if (!input.walletAddress) return 'wallet_disconnected';
  if (!input.supportedNetwork) return 'wrong_network';
  if (input.requireAuthToken && !input.hasAuthToken) return 'auth_required';
  if (!input.draft) return input.dirty ? 'editing' : 'empty';
  return input.dirty ? 'editing' : 'ready';
}

export function createInitialSellerState(input: {
  walletAddress: string | null;
  supportedNetwork: boolean;
  hasAuthToken: boolean;
  sessionEpoch: number;
  requireAuthToken?: boolean;
  nowMs?: number;
}): SellerWorkflowState {
  const requireAuthToken = input.requireAuthToken ?? true;
  const status = resolveBaseStatus({
    walletAddress: input.walletAddress,
    supportedNetwork: input.supportedNetwork,
    hasAuthToken: input.hasAuthToken,
    requireAuthToken,
    draft: null,
    dirty: false,
  });

  return {
    status,
    walletAddress: input.walletAddress,
    supportedNetwork: input.supportedNetwork,
    hasAuthToken: input.hasAuthToken,
    sessionEpoch: input.sessionEpoch,
    form: createDefaultSellerFormValues(input.nowMs),
    fieldErrors: {},
    dirty: false,
    draft: null,
    versions: [],
    invitations: [],
    revealedTokens: {},
    lastCreatedInvitation: null,
    copiedInvitationId: null,
    previewDigest: null,
    pendingConfirmation: null,
    lastFailedRequest: null,
    errorCode: null,
    errorMessage: null,
    retryable: false,
    statusMessage: null,
  };
}

export function sellerWorkflowReducer(
  state: SellerWorkflowState,
  action: SellerWorkflowAction,
): SellerWorkflowState {
  switch (action.type) {
    case 'WALLET_SYNC': {
      const accountChanged =
        state.walletAddress !== null &&
        action.walletAddress !== null &&
        state.walletAddress !== action.walletAddress;

      const requireAuthToken = action.requireAuthToken ?? true;
      const base = resolveBaseStatus({
        walletAddress: action.walletAddress,
        supportedNetwork: action.supportedNetwork,
        hasAuthToken: action.hasAuthToken,
        requireAuthToken,
        draft: accountChanged ? null : state.draft,
        dirty: state.dirty,
      });

      if (accountChanged) {
        return {
          ...state,
          status: 'account_changed',
          walletAddress: action.walletAddress,
          supportedNetwork: action.supportedNetwork,
          hasAuthToken: action.hasAuthToken,
          sessionEpoch: action.sessionEpoch,
          draft: null,
          versions: [],
          invitations: [],
          revealedTokens: {},
          lastCreatedInvitation: null,
          pendingConfirmation: null,
          lastFailedRequest: null,
          errorCode: 'ACCOUNT_CHANGED',
          errorMessage:
            'Connected account changed. Previous seller session data was cleared; confirm your terms again before creating or sharing.',
          retryable: false,
          statusMessage: null,
        };
      }

      const disconnectedOrWrongNet =
        !action.walletAddress || !action.supportedNetwork || (requireAuthToken && !action.hasAuthToken);

      return {
        ...state,
        status: disconnectedOrWrongNet
          ? base
          : state.status === 'wallet_disconnected' ||
              state.status === 'wrong_network' ||
              state.status === 'auth_required' ||
              state.status === 'account_changed'
            ? base
            : state.status,
        walletAddress: action.walletAddress,
        supportedNetwork: action.supportedNetwork,
        hasAuthToken: action.hasAuthToken,
        sessionEpoch: action.sessionEpoch,
        pendingConfirmation: disconnectedOrWrongNet ? null : state.pendingConfirmation,
        errorCode: disconnectedOrWrongNet ? state.errorCode : null,
        errorMessage: disconnectedOrWrongNet ? state.errorMessage : null,
      };
    }

    case 'UPDATE_FIELD': {
      const nextErrors = { ...state.fieldErrors };
      delete nextErrors[action.field];
      delete nextErrors.form;
      const nextForm: SellerAgreementFormValues = {
        ...state.form,
        [action.field]: action.value,
      };
      const baseStatus =
        !state.walletAddress || !state.supportedNetwork
          ? state.status
          : 'editing';
      return {
        ...state,
        status: state.status === 'stale' ? 'stale' : baseStatus,
        form: nextForm,
        fieldErrors: nextErrors,
        dirty: true,
        errorCode: null,
        errorMessage: null,
      };
    }

    case 'SET_FIELD_ERRORS': {
      return {
        ...state,
        fieldErrors: action.errors,
        errorCode: 'VALIDATION',
        errorMessage: action.message ?? 'Fix the highlighted fields before continuing.',
        retryable: false,
      };
    }

    case 'SET_PREVIEW_DIGEST':
      return {
        ...state,
        previewDigest: action.digest,
      };

    case 'OPEN_CONFIRMATION':
      return {
        ...state,
        status: 'previewing_intent',
        pendingConfirmation: action.pending,
        fieldErrors: {},
        errorCode: null,
        errorMessage: null,
        retryable: false,
      };

    case 'CANCEL_CONFIRMATION':
      return {
        ...state,
        status: state.draft ? (state.dirty ? 'editing' : 'ready') : state.dirty ? 'editing' : 'empty',
        pendingConfirmation: null,
      };

    case 'START_LOADING':
      return {
        ...state,
        status: 'loading',
        errorCode: null,
        errorMessage: null,
        retryable: false,
        statusMessage: action.message ?? 'Loading seller agreement draft…',
      };

    case 'START_SUBMIT':
      return {
        ...state,
        status: 'submitting',
        errorCode: null,
        errorMessage: null,
        retryable: false,
        statusMessage: 'Submitting agreement update…',
      };

    case 'DRAFT_SAVED':
      return {
        ...state,
        status: 'ready',
        draft: action.pact,
        versions: action.versions,
        invitations: action.invitations,
        dirty: false,
        fieldErrors: {},
        pendingConfirmation: null,
        lastFailedRequest: null,
        errorCode: null,
        errorMessage: null,
        retryable: false,
        statusMessage: action.message,
      };

    case 'LOADED_PACT': {
      const dirty = Boolean(action.preserveDirty);
      return {
        ...state,
        status: dirty ? 'editing' : 'ready',
        draft: action.pact,
        versions: action.versions,
        invitations: action.invitations,
        form: action.resetForm,
        dirty,
        fieldErrors: {},
        pendingConfirmation: null,
        lastFailedRequest: null,
        errorCode: null,
        errorMessage: null,
        retryable: false,
        statusMessage: action.message ?? `Loaded agreement v${action.pact.currentVersion}.`,
      };
    }

    case 'INVITATION_ISSUED': {
      const nextTokens = {
        ...state.revealedTokens,
        [action.issued.invitation.id]: action.issued.token,
      };
      return {
        ...state,
        status: 'ready',
        invitations: action.invitations,
        revealedTokens: nextTokens,
        lastCreatedInvitation: action.issued,
        copiedInvitationId: null,
        pendingConfirmation: null,
        lastFailedRequest: null,
        errorCode: null,
        errorMessage: null,
        retryable: false,
        statusMessage: action.message,
      };
    }

    case 'INVITATION_REVOKED': {
      const nextTokens = { ...state.revealedTokens };
      delete nextTokens[action.revoked.id];
      const clearedLast =
        state.lastCreatedInvitation?.invitation.id === action.revoked.id
          ? null
          : state.lastCreatedInvitation;
      return {
        ...state,
        status: 'ready',
        invitations: action.invitations,
        revealedTokens: nextTokens,
        lastCreatedInvitation: clearedLast,
        pendingConfirmation: null,
        lastFailedRequest: null,
        errorCode: null,
        errorMessage: null,
        retryable: false,
        statusMessage: action.message,
      };
    }

    case 'MARK_COPIED':
      return {
        ...state,
        copiedInvitationId: action.invitationId,
      };

    case 'REQUEST_FAILED': {
      const nextStatus: SellerJourneyStatus =
        action.code === 'STALE_VERSION' || action.code === 'PARTIES_CHANGED'
          ? 'stale'
          : action.code === 'WALLET_REQUIRED'
            ? 'wallet_disconnected'
            : action.code === 'WRONG_NETWORK'
              ? 'wrong_network'
              : action.code === 'AUTH_REQUIRED'
                ? 'auth_required'
                : action.code === 'ACCOUNT_CHANGED'
                  ? 'account_changed'
                  : 'rejected';

      return {
        ...state,
        status: nextStatus,
        pendingConfirmation: null,
        lastFailedRequest: action.failedRequest ?? state.lastFailedRequest,
        errorCode: action.code,
        errorMessage: action.message,
        retryable: action.retryable,
        statusMessage: null,
      };
    }

    case 'RESET_NEW_DRAFT':
      return createInitialSellerState({
        walletAddress: state.walletAddress,
        supportedNetwork: state.supportedNetwork,
        hasAuthToken: state.hasAuthToken,
        sessionEpoch: state.sessionEpoch,
        nowMs: action.nowMs,
      });

    case 'DISMISS_STATUS':
      return {
        ...state,
        statusMessage: null,
        errorCode: null,
        errorMessage: null,
      };
  }
}
