import { DeliveryApiError, type DeliveryConfirmationReceipt, type DeliverySubmission, type UploadableFile } from './types';

/**
 * Pure state machine for the seller proof-of-delivery workflow (PACT-100).
 * Keeping transitions pure makes every explicit state (wallet disconnected,
 * loading, empty, error, stale, upload progress, confirmation) testable
 * without a browser.
 */

export interface SelectedFile {
  name: string;
  type: string;
  size: number;
}

export interface UploadState {
  status: 'idle' | 'selected' | 'uploading' | 'error';
  file?: SelectedFile;
  progress?: number;
  message?: string;
  retryable?: boolean;
}

export interface ConfirmState {
  status: 'idle' | 'dialog' | 'confirming' | 'confirmed' | 'error';
  revisionId?: string;
  receipt?: DeliveryConfirmationReceipt;
  message?: string;
  retryable?: boolean;
}

export type DeliveryViewState =
  | { phase: 'wallet_disconnected'; pactId: string }
  | { phase: 'loading'; pactId: string; sellerAddress: string }
  | { phase: 'error'; pactId: string; sellerAddress: string; message: string; code: string; retryable: boolean }
  | {
      phase: 'ready';
      pactId: string;
      sellerAddress: string;
      submission: DeliverySubmission | null;
      selectedRevisionId: string | null;
      upload: UploadState;
      confirm: ConfirmState;
      refreshing: boolean;
      refreshError: string | null;
      notice: string | null;
    };

export type DeliveryAction =
  | { type: 'WALLET_DISCONNECTED' }
  | { type: 'LOAD_STARTED'; sellerAddress?: string }
  | { type: 'LOAD_SUCCEEDED'; submission: DeliverySubmission | null }
  | { type: 'LOAD_FAILED'; error: unknown }
  | { type: 'FILE_SELECTED'; file: SelectedFile }
  | { type: 'FILE_INVALID'; message: string }
  | { type: 'UPLOAD_STARTED'; file: SelectedFile }
  | { type: 'UPLOAD_PROGRESS'; percent: number }
  | { type: 'UPLOAD_SUCCEEDED'; submission: DeliverySubmission }
  | { type: 'UPLOAD_FAILED'; error: unknown }
  | { type: 'REVISION_SELECTED'; revisionId: string }
  | { type: 'CONFIRM_OPENED'; revisionId: string }
  | { type: 'CONFIRM_CANCELLED' }
  | { type: 'CONFIRM_STARTED'; revisionId: string }
  | { type: 'CONFIRM_SUCCEEDED'; submission: DeliverySubmission }
  | { type: 'CONFIRM_FAILED'; error: unknown }
  | { type: 'DISMISS_NOTICE' };

export function initialState(pactId: string, sellerAddress: string | null): DeliveryViewState {
  if (!sellerAddress) return { phase: 'wallet_disconnected', pactId };
  return { phase: 'loading', pactId, sellerAddress };
}

function errorInfo(error: unknown): { message: string; code: string; retryable: boolean } {
  if (error instanceof DeliveryApiError) {
    return { message: error.message, code: error.code, retryable: error.retryable };
  }
  if (error instanceof Error) {
    return { message: error.message || 'Something went wrong.', code: 'UNKNOWN', retryable: true };
  }
  return { message: 'Something went wrong.', code: 'UNKNOWN', retryable: true };
}

export function selectSubmissionRevision(
  submission: DeliverySubmission | null,
): string | null {
  if (!submission) return null;
  if (submission.currentRevisionId) return submission.currentRevisionId;
  return submission.revisions.length > 0
    ? submission.revisions[submission.revisions.length - 1].id
    : null;
}

export function isDraftRevision(submission: DeliverySubmission | null, revisionId: string | null): boolean {
  if (!submission || !revisionId) return false;
  const revision = submission.revisions.find((r) => r.id === revisionId);
  return revision?.status === 'draft';
}

export function deliveryReducer(state: DeliveryViewState, action: DeliveryAction): DeliveryViewState {
  switch (action.type) {
    case 'WALLET_DISCONNECTED':
      return { phase: 'wallet_disconnected', pactId: state.pactId };
    case 'LOAD_STARTED':
      if (state.phase === 'ready' && state.submission) {
        return { ...state, refreshing: true, refreshError: null };
      }
      if (state.phase === 'loading' || state.phase === 'error' || state.phase === 'ready') {
        return { phase: 'loading', pactId: state.pactId, sellerAddress: state.sellerAddress };
      }
      if (state.phase === 'wallet_disconnected' && action.sellerAddress) {
        return { phase: 'loading', pactId: state.pactId, sellerAddress: action.sellerAddress };
      }
      return state;
    case 'LOAD_SUCCEEDED': {
      if (state.phase !== 'loading' && state.phase !== 'ready') return state;
      const selectedRevisionId = state.phase === 'ready' && state.selectedRevisionId &&
        action.submission?.revisions.some((r) => r.id === state.selectedRevisionId)
        ? state.selectedRevisionId
        : selectSubmissionRevision(action.submission);
      if (state.phase === 'ready') {
        return {
          ...state,
          submission: action.submission,
          selectedRevisionId,
          refreshing: false,
          refreshError: null,
        };
      }
      return {
        phase: 'ready',
        pactId: state.pactId,
        sellerAddress: state.sellerAddress,
        submission: action.submission,
        selectedRevisionId,
        upload: { status: 'idle' },
        confirm: { status: 'idle' },
        refreshing: false,
        refreshError: null,
        notice: null,
      };
    }
    case 'LOAD_FAILED': {
      if (state.phase !== 'loading' && state.phase !== 'ready') return state;
      const info = errorInfo(action.error);
      if (state.phase === 'ready' && state.submission) {
        return {
          ...state,
          refreshing: false,
          refreshError: info.message,
        };
      }
      return {
        phase: 'error',
        pactId: state.pactId,
        sellerAddress: state.sellerAddress,
        ...info,
      };
    }
    case 'FILE_SELECTED':
      return state.phase === 'ready'
        ? {
            ...state,
            upload: { status: 'selected', file: action.file },
            notice: null,
          }
        : state;
    case 'FILE_INVALID':
      return state.phase === 'ready'
        ? { ...state, upload: { status: 'error', message: action.message, retryable: false } }
        : state;
    case 'UPLOAD_STARTED':
      return state.phase === 'ready'
        ? {
            ...state,
            upload: { status: 'uploading', file: action.file, progress: 0 },
            notice: null,
          }
        : state;
    case 'UPLOAD_PROGRESS':
      return state.phase === 'ready' && state.upload.status === 'uploading'
        ? {
            ...state,
            upload: {
              ...state.upload,
              progress: Math.max(0, Math.min(100, Math.round(action.percent))),
            },
          }
        : state;
    case 'UPLOAD_SUCCEEDED': {
      if (state.phase !== 'ready') return state;
      const latest = action.submission.revisions[action.submission.revisions.length - 1];
      const selectedRevisionId =
        action.submission.currentRevisionId ?? latest?.id ?? state.selectedRevisionId;
      return {
        ...state,
        submission: action.submission,
        selectedRevisionId,
        upload: { status: 'idle' },
        confirm: { status: 'idle' },
        notice: `Revision ${latest?.number ?? ''} uploaded as a draft. Review it, then confirm the submission.`.trim(),
      };
    }
    case 'UPLOAD_FAILED': {
      if (state.phase !== 'ready') return state;
      const info = errorInfo(action.error);
      return {
        ...state,
        upload: {
          status: 'error',
          file: state.upload.file,
          message: info.message,
          retryable: info.retryable,
        },
      };
    }
    case 'REVISION_SELECTED':
      return state.phase === 'ready' &&
        state.submission?.revisions.some((r) => r.id === action.revisionId)
        ? { ...state, selectedRevisionId: action.revisionId }
        : state;
    case 'CONFIRM_OPENED':
      return state.phase === 'ready' && isDraftRevision(state.submission, action.revisionId)
        ? { ...state, confirm: { status: 'dialog', revisionId: action.revisionId } }
        : state;
    case 'CONFIRM_CANCELLED':
      return state.phase === 'ready' && state.confirm.status === 'dialog'
        ? { ...state, confirm: { status: 'idle' } }
        : state;
    case 'CONFIRM_STARTED':
      return state.phase === 'ready'
        ? { ...state, confirm: { status: 'confirming', revisionId: action.revisionId } }
        : state;
    case 'CONFIRM_SUCCEEDED': {
      if (state.phase !== 'ready') return state;
      return {
        ...state,
        submission: action.submission,
        selectedRevisionId: action.submission.currentRevisionId ?? state.selectedRevisionId,
        upload: { status: 'idle' },
        confirm: {
          status: 'confirmed',
          receipt: action.submission.confirmationReceipt ?? undefined,
        },
        notice: 'Submission confirmed. A receipt is saved with this proof of delivery.',
      };
    }
    case 'CONFIRM_FAILED': {
      if (state.phase !== 'ready') return state;
      const info = errorInfo(action.error);
      return {
        ...state,
        confirm: {
          status: 'error',
          revisionId: state.confirm.revisionId,
          message: info.message,
          retryable: info.retryable,
        },
      };
    }
    case 'DISMISS_NOTICE':
      return state.phase === 'ready' ? { ...state, notice: null } : state;
    default:
      return state;
  }
}

/** Builds metadata for a selected file; the upload body is attached by the caller. */
export function toSelectedFile(file: { name: string; type: string; size: number }): SelectedFile {
  return { name: file.name, type: file.type, size: file.size };
}

export function toUploadableFile(file: {
  name: string;
  type: string;
  size: number;
  body?: Blob;
}): UploadableFile {
  return {
    name: file.name,
    type: file.type,
    size: file.size,
    body: file.body ?? new Blob([], { type: file.type }),
  };
}
