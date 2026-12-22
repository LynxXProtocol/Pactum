/**
 * Framework-free mobile & touch interaction state helpers for Payment Pacts (PACT-107 / #449).
 *
 * Handles:
 * - Visual viewport / virtual keyboard inset calculation on phones
 * - Mobile wallet deep-link departure & return reconciliation (with explicit disconnected/stale/error states)
 * - Mobile file-input re-selection reset (iOS Safari / Android Chrome same-filename bug)
 * - Privacy-safe diagnostic event redaction (never carries terms, addresses, or signing material)
 */

export const MOBILE_MIN_TOUCH_TARGET_PX = 44;
export const MOBILE_NARROW_BREAKPOINT_PX = 480;
export const MOBILE_KEYBOARD_THRESHOLD_PX = 100;
export const DEFAULT_WALLET_RETURN_STALE_MS = 5 * 60 * 1000;

export type WalletReturnStatus =
  | 'idle'
  | 'awaiting_return'
  | 'returned_reconciling'
  | 'returned_stale'
  | 'returned_disconnected'
  | 'failed';

export interface WalletReturnSnapshot {
  readonly status: WalletReturnStatus;
  readonly pendingAction: string | null;
  readonly departedAtMs: number | null;
  readonly returnedAtMs: number | null;
  readonly attemptCount: number;
  readonly message: string | null;
}

export interface MobileViewportMetrics {
  readonly layoutWidth: number;
  readonly layoutHeight: number;
  readonly visualHeight: number;
  readonly offsetTop: number;
  readonly keyboardInsetPx: number;
  readonly keyboardOpen: boolean;
  readonly isNarrowScreen: boolean;
}

export interface SafeMobileDiagnosticEvent {
  readonly kind: 'wallet_handoff' | 'wallet_return' | 'wallet_reconcile' | 'viewport_change';
  readonly status: WalletReturnStatus;
  readonly pendingAction: string | null;
  readonly attemptCount: number;
  readonly keyboardOpen: boolean;
  readonly isNarrowScreen: boolean;
  readonly atMs: number;
}

export function createInitialWalletReturnState(): WalletReturnSnapshot {
  return {
    status: 'idle',
    pendingAction: null,
    departedAtMs: null,
    returnedAtMs: null,
    attemptCount: 0,
    message: null,
  };
}

/**
 * Computes safe viewport & virtual-keyboard metrics. Clamps negative insets
 * caused by iOS rubber-band overscroll to zero.
 */
export function computeViewportMetrics(input: {
  layoutWidth: number;
  layoutHeight: number;
  visualHeight?: number | null;
  offsetTop?: number | null;
}): MobileViewportMetrics {
  const layoutWidth = Number.isFinite(input.layoutWidth) && input.layoutWidth > 0 ? input.layoutWidth : 1024;
  const layoutHeight = Number.isFinite(input.layoutHeight) && input.layoutHeight > 0 ? input.layoutHeight : 768;
  const visualHeight =
    input.visualHeight !== undefined &&
    input.visualHeight !== null &&
    Number.isFinite(input.visualHeight) &&
    input.visualHeight > 0
      ? input.visualHeight
      : layoutHeight;
  const offsetTop =
    input.offsetTop !== undefined &&
    input.offsetTop !== null &&
    Number.isFinite(input.offsetTop) &&
    input.offsetTop > 0
      ? input.offsetTop
      : 0;

  const rawInset = Math.round(layoutHeight - visualHeight - offsetTop);
  const keyboardInsetPx = rawInset > 0 ? rawInset : 0;

  return {
    layoutWidth,
    layoutHeight,
    visualHeight,
    offsetTop,
    keyboardInsetPx,
    keyboardOpen: keyboardInsetPx >= MOBILE_KEYBOARD_THRESHOLD_PX,
    isNarrowScreen: layoutWidth <= MOBILE_NARROW_BREAKPOINT_PX,
  };
}

/**
 * Records that the user initiated a wallet signing/funding action that may
 * background the browser tab on mobile devices.
 */
export function beginMobileWalletHandoff(
  current: WalletReturnSnapshot,
  pendingAction: string,
  nowMs: number,
): WalletReturnSnapshot {
  const trimmed = pendingAction.trim();
  if (!trimmed) return current;
  return {
    status: 'awaiting_return',
    pendingAction: trimmed,
    departedAtMs: current.status === 'awaiting_return' && current.departedAtMs !== null ? current.departedAtMs : nowMs,
    returnedAtMs: null,
    attemptCount: current.attemptCount,
    message: null,
  };
}

/**
 * Resolves the state transition when the browser tab becomes visible/focused
 * again after a mobile wallet handoff.
 */
export function resolveMobileWalletReturn(
  current: WalletReturnSnapshot,
  options: {
    nowMs: number;
    walletConnected: boolean;
    staleAfterMs?: number;
  },
): WalletReturnSnapshot {
  if (current.status !== 'awaiting_return') {
    return current;
  }

  if (!options.walletConnected) {
    return {
      ...current,
      status: 'returned_disconnected',
      returnedAtMs: options.nowMs,
      attemptCount: current.attemptCount + 1,
      message: 'Wallet disconnected while away. Reconnect your wallet before continuing.',
    };
  }

  const staleAfterMs = options.staleAfterMs ?? DEFAULT_WALLET_RETURN_STALE_MS;
  const elapsed = current.departedAtMs !== null ? options.nowMs - current.departedAtMs : 0;

  if (elapsed > staleAfterMs) {
    return {
      ...current,
      status: 'returned_stale',
      returnedAtMs: options.nowMs,
      attemptCount: current.attemptCount + 1,
      message: 'Returned from wallet after a pause. Refresh agreement state before signing again.',
    };
  }

  return {
    ...current,
    status: 'returned_reconciling',
    returnedAtMs: options.nowMs,
    attemptCount: current.attemptCount + 1,
    message: 'Returned from wallet. Checking latest agreement and payment status…',
  };
}

/**
 * Completes a post-return reconciliation attempt with explicit success or
 * retryable failure state.
 */
export function completeMobileWalletReconcile(
  current: WalletReturnSnapshot,
  outcome: 'synced' | 'failed',
): WalletReturnSnapshot {
  if (outcome === 'synced') {
    return {
      status: 'idle',
      pendingAction: null,
      departedAtMs: null,
      returnedAtMs: current.returnedAtMs,
      attemptCount: current.attemptCount,
      message: null,
    };
  }
  return {
    ...current,
    status: 'failed',
    message:
      'Could not verify status after returning from your wallet. Tap Refresh before trying again.',
  };
}

/**
 * Extracts the first chosen File and clears the native `<input type="file">`
 * value so mobile browsers (iOS Safari, Android Chrome) still fire `change`
 * when the user re-selects the exact same file after an error or cancel.
 */
export function normalizeMobileFileSelection(
  input: Pick<HTMLInputElement, 'files' | 'value'> | null,
): File | null {
  if (!input) return null;
  const selected = input.files && input.files.length > 0 ? (input.files[0] ?? null) : null;
  try {
    input.value = '';
  } catch {
    // Some test doubles define value as read-only; ignore safely.
  }
  return selected;
}

/**
 * Builds a privacy-safe diagnostic record with zero addresses, terms, or signing material.
 */
export function toSafeMobileDiagnostic(
  kind: SafeMobileDiagnosticEvent['kind'],
  snapshot: WalletReturnSnapshot,
  viewport: Pick<MobileViewportMetrics, 'keyboardOpen' | 'isNarrowScreen'>,
  atMs: number,
): SafeMobileDiagnosticEvent {
  return {
    kind,
    status: snapshot.status,
    pendingAction: snapshot.pendingAction,
    attemptCount: snapshot.attemptCount,
    keyboardOpen: viewport.keyboardOpen,
    isNarrowScreen: viewport.isNarrowScreen,
    atMs,
  };
}
