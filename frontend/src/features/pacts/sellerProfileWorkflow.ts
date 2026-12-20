import { normalizeSellerAddress } from './sellerProfileApi';
import {
  SellerProfileError,
  type SellerProfileErrorCode,
  type SellerProfileLoadResult,
} from './sellerProfileTypes';

/**
 * Pure state machine for the seller profile lookup (PACT-123 / #455).
 *
 * Explicit phases:
 *   - `wallet_disconnected`: no lookup address and no connected wallet address.
 *   - `loading`: first load or an address change; includes a live region.
 *   - `error`: the profile could not be loaded; retryable failures expose Retry.
 *   - `ready`: an allowlisted snapshot is available. Refresh failures stay in
 *     `ready` with `refreshError` set so the last good counts remain visible.
 */

export interface SellerProfileErrorInfo {
  message: string;
  code: SellerProfileErrorCode | 'UNKNOWN';
  retryable: boolean;
}

export type SellerProfileViewState =
  | { phase: 'wallet_disconnected' }
  | { phase: 'loading'; address: string }
  | { phase: 'error'; address: string; error: SellerProfileErrorInfo }
  | {
      phase: 'ready';
      address: string;
      data: SellerProfileLoadResult;
      refreshing: boolean;
      refreshError: SellerProfileErrorInfo | null;
    };

export type SellerProfileAction =
  | { type: 'WALLET_DISCONNECTED' }
  | { type: 'LOAD_STARTED'; address: string }
  | { type: 'LOAD_SUCCEEDED'; address: string; data: SellerProfileLoadResult }
  | { type: 'LOAD_FAILED'; address: string; error: unknown }
  | { type: 'DISMISS_REFRESH_ERROR' };

export function initialSellerProfileState(address: string | null): SellerProfileViewState {
  const normalized = normalizeSellerAddress(address ?? '');
  if (!normalized) return { phase: 'wallet_disconnected' };
  return { phase: 'loading', address: normalized };
}

export function toSellerProfileErrorInfo(error: unknown): SellerProfileErrorInfo {
  if (error instanceof SellerProfileError) {
    return { message: error.message, code: error.code, retryable: error.retryable };
  }
  if (error instanceof Error) {
    return {
      message: error.message || 'Something went wrong while loading the seller profile.',
      code: 'UNKNOWN',
      retryable: true,
    };
  }
  return {
    message: 'Something went wrong while loading the seller profile.',
    code: 'UNKNOWN',
    retryable: true,
  };
}

function sameAddress(left: string, right: string): boolean {
  return normalizeSellerAddress(left) === normalizeSellerAddress(right);
}

export function sellerProfileReducer(
  state: SellerProfileViewState,
  action: SellerProfileAction,
): SellerProfileViewState {
  switch (action.type) {
    case 'WALLET_DISCONNECTED':
      return { phase: 'wallet_disconnected' };

    case 'LOAD_STARTED': {
      const address = normalizeSellerAddress(action.address);
      if (!address) return { phase: 'wallet_disconnected' };
      if (state.phase === 'ready' && sameAddress(state.address, address)) {
        return { ...state, refreshing: true, refreshError: null };
      }
      return { phase: 'loading', address };
    }

    case 'LOAD_SUCCEEDED': {
      const address = normalizeSellerAddress(action.address);
      if (
        (state.phase === 'loading' || state.phase === 'ready') &&
        sameAddress(state.address, address)
      ) {
        return {
          phase: 'ready',
          address: state.address,
          data: action.data,
          refreshing: false,
          refreshError: null,
        };
      }
      return state;
    }

    case 'LOAD_FAILED': {
      const address = normalizeSellerAddress(action.address);
      const error = toSellerProfileErrorInfo(action.error);
      if (state.phase === 'loading' && sameAddress(state.address, address)) {
        return { phase: 'error', address: state.address, error };
      }
      if (state.phase === 'ready' && sameAddress(state.address, address)) {
        return { ...state, refreshing: false, refreshError: error };
      }
      return state;
    }

    case 'DISMISS_REFRESH_ERROR':
      return state.phase === 'ready' && state.refreshError
        ? { ...state, refreshError: null }
        : state;

    default:
      return state;
  }
}
