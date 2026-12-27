import { ReceiptExportError, type ReceiptExportFormat } from './receiptExport';
import { ReceiptApiError, type PaymentReceipt } from './receiptTypes';

/**
 * Pure state machine for the private receipt and export workflow (PACT-102).
 * Explicit states: wallet disconnected, loading, empty, error, ready, stale
 * and export (idle, exporting, exported, error).
 */

export interface ReceiptExportState {
  status: 'idle' | 'exporting' | 'exported' | 'error';
  format?: ReceiptExportFormat;
  fileName?: string;
  message?: string;
  retryable?: boolean;
}

export type ReceiptViewState =
  | { phase: 'wallet_disconnected'; pactId: string }
  | { phase: 'loading'; pactId: string; viewerAddress: string }
  | {
      phase: 'error';
      pactId: string;
      viewerAddress: string;
      message: string;
      code: string;
      retryable: boolean;
    }
  | {
      phase: 'ready';
      pactId: string;
      viewerAddress: string;
      receipt: PaymentReceipt | null;
      refreshing: boolean;
      refreshError: string | null;
      export: ReceiptExportState;
      notice: string | null;
    };

export type ReceiptAction =
  | { type: 'WALLET_DISCONNECTED' }
  | { type: 'LOAD_STARTED'; viewerAddress?: string }
  | { type: 'LOAD_SUCCEEDED'; receipt: PaymentReceipt | null }
  | { type: 'LOAD_FAILED'; error: unknown }
  | { type: 'EXPORT_STARTED'; format: ReceiptExportFormat }
  | { type: 'EXPORT_SUCCEEDED'; format: ReceiptExportFormat; fileName: string }
  | { type: 'EXPORT_FAILED'; format: ReceiptExportFormat; error: unknown }
  | { type: 'EXPORT_CLEARED' }
  | { type: 'DISMISS_NOTICE' };

export function initialState(
  pactId: string,
  viewerAddress: string | null,
): ReceiptViewState {
  if (!viewerAddress) return { phase: 'wallet_disconnected', pactId };
  return { phase: 'loading', pactId, viewerAddress };
}

function errorInfo(error: unknown): { message: string; code: string; retryable: boolean } {
  if (error instanceof ReceiptApiError) {
    return { message: error.message, code: error.code, retryable: error.retryable };
  }
  if (error instanceof ReceiptExportError) {
    return { message: error.message, code: error.code, retryable: error.retryable };
  }
  if (error instanceof Error) {
    return {
      message: error.message || 'Something went wrong.',
      code: 'UNKNOWN',
      retryable: true,
    };
  }
  return { message: 'Something went wrong.', code: 'UNKNOWN', retryable: true };
}

export function receiptReducer(
  state: ReceiptViewState,
  action: ReceiptAction,
): ReceiptViewState {
  switch (action.type) {
    case 'WALLET_DISCONNECTED':
      return { phase: 'wallet_disconnected', pactId: state.pactId };
    case 'LOAD_STARTED': {
      if (state.phase === 'ready' && state.receipt) {
        return { ...state, refreshing: true, refreshError: null };
      }
      if (state.phase === 'loading' || state.phase === 'error' || state.phase === 'ready') {
        return { phase: 'loading', pactId: state.pactId, viewerAddress: state.viewerAddress };
      }
      if (state.phase === 'wallet_disconnected' && action.viewerAddress) {
        return { phase: 'loading', pactId: state.pactId, viewerAddress: action.viewerAddress };
      }
      return state;
    }
    case 'LOAD_SUCCEEDED': {
      if (state.phase !== 'loading' && state.phase !== 'ready') return state;
      if (state.phase === 'ready') {
        const sameReceipt = state.receipt?.receiptId === action.receipt?.receiptId;
        return {
          ...state,
          receipt: action.receipt,
          refreshing: false,
          refreshError: null,
          export: sameReceipt ? state.export : { status: 'idle' },
        };
      }
      return {
        phase: 'ready',
        pactId: state.pactId,
        viewerAddress: state.viewerAddress,
        receipt: action.receipt,
        refreshing: false,
        refreshError: null,
        export: { status: 'idle' },
        notice: null,
      };
    }
    case 'LOAD_FAILED': {
      if (state.phase !== 'loading' && state.phase !== 'ready') return state;
      const info = errorInfo(action.error);
      if (state.phase === 'ready' && state.receipt) {
        return { ...state, refreshing: false, refreshError: info.message };
      }
      return {
        phase: 'error',
        pactId: state.pactId,
        viewerAddress: state.viewerAddress,
        ...info,
      };
    }
    case 'EXPORT_STARTED':
      if (state.phase !== 'ready' || !state.receipt) return state;
      return {
        ...state,
        export: { status: 'exporting', format: action.format },
        notice: null,
      };
    case 'EXPORT_SUCCEEDED':
      if (state.phase !== 'ready' || !state.receipt) return state;
      return {
        ...state,
        export: { status: 'exported', format: action.format, fileName: action.fileName },
        notice: `Exported ${action.fileName}. The file contains no private evidence or private terms.`,
      };
    case 'EXPORT_FAILED': {
      if (state.phase !== 'ready' || !state.receipt) return state;
      const info = errorInfo(action.error);
      return {
        ...state,
        export: {
          status: 'error',
          format: action.format,
          message: info.message,
          retryable: info.retryable,
        },
      };
    }
    case 'EXPORT_CLEARED':
      if (state.phase !== 'ready') return state;
      return { ...state, export: { status: 'idle' } };
    case 'DISMISS_NOTICE':
      return state.phase === 'ready' ? { ...state, notice: null } : state;
    default:
      return state;
  }
}
