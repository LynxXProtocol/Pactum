import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WALLET_RETURN_STALE_MS,
  MOBILE_MIN_TOUCH_TARGET_PX,
  beginMobileWalletHandoff,
  completeMobileWalletReconcile,
  computeViewportMetrics,
  createInitialWalletReturnState,
  normalizeMobileFileSelection,
  resolveMobileWalletReturn,
  toSafeMobileDiagnostic,
} from './mobileTouchSupport';

describe('mobileTouchSupport (PACT-107 / #449)', () => {
  it('computes viewport metrics and detects narrow screens and virtual keyboard open state', () => {
    const phoneKeyboardClosed = computeViewportMetrics({
      layoutWidth: 390,
      layoutHeight: 844,
      visualHeight: 844,
      offsetTop: 0,
    });
    expect(phoneKeyboardClosed.isNarrowScreen).toBe(true);
    expect(phoneKeyboardClosed.keyboardOpen).toBe(false);
    expect(phoneKeyboardClosed.keyboardInsetPx).toBe(0);

    const phoneKeyboardOpen = computeViewportMetrics({
      layoutWidth: 390,
      layoutHeight: 844,
      visualHeight: 520,
      offsetTop: 12,
    });
    expect(phoneKeyboardOpen.isNarrowScreen).toBe(true);
    expect(phoneKeyboardOpen.keyboardOpen).toBe(true);
    expect(phoneKeyboardOpen.keyboardInsetPx).toBe(312);

    // iOS rubber-band overscroll never produces negative keyboard insets
    const overscroll = computeViewportMetrics({
      layoutWidth: 375,
      layoutHeight: 667,
      visualHeight: 700,
      offsetTop: -10,
    });
    expect(overscroll.keyboardInsetPx).toBe(0);
    expect(overscroll.keyboardOpen).toBe(false);
    expect(MOBILE_MIN_TOUCH_TARGET_PX).toBe(44);
  });

  it('tracks wallet handoff -> return reconciling -> synced and handles failed reconciliation', () => {
    const start = createInitialWalletReturnState();
    const awaiting = beginMobileWalletHandoff(start, 'funding_signing', 1_000);
    expect(awaiting.status).toBe('awaiting_return');
    expect(awaiting.departedAtMs).toBe(1_000);

    const reconciling = resolveMobileWalletReturn(awaiting, {
      nowMs: 12_000,
      walletConnected: true,
    });
    expect(reconciling.status).toBe('returned_reconciling');
    expect(reconciling.attemptCount).toBe(1);
    expect(reconciling.message).toContain('Checking latest agreement');

    const failed = completeMobileWalletReconcile(reconciling, 'failed');
    expect(failed.status).toBe('failed');
    expect(failed.message).toContain('Could not verify status');

    const synced = completeMobileWalletReconcile(reconciling, 'synced');
    expect(synced.status).toBe('idle');
    expect(synced.pendingAction).toBeNull();
    expect(synced.message).toBeNull();
  });

  it('surfaces explicit disconnected and stale states upon mobile wallet return', () => {
    const awaiting = beginMobileWalletHandoff(
      createInitialWalletReturnState(),
      'accepting',
      10_000,
    );

    const disconnected = resolveMobileWalletReturn(awaiting, {
      nowMs: 15_000,
      walletConnected: false,
    });
    expect(disconnected.status).toBe('returned_disconnected');
    expect(disconnected.message).toContain('Reconnect your wallet');

    const stale = resolveMobileWalletReturn(awaiting, {
      nowMs: 10_000 + DEFAULT_WALLET_RETURN_STALE_MS + 1,
      walletConnected: true,
    });
    expect(stale.status).toBe('returned_stale');
    expect(stale.message).toContain('Refresh agreement state');
  });

  it('clears file input value so mobile browsers allow re-selecting the same filename', () => {
    const file = { name: 'receipt.pdf', size: 1024 } as unknown as File;
    const fakeInput = {
      files: [file] as unknown as FileList,
      value: 'C:\\fakepath\\receipt.pdf',
    };

    const chosen = normalizeMobileFileSelection(fakeInput);
    expect(chosen).toBe(file);
    expect(fakeInput.value).toBe('');

    const cancelledInput = {
      files: [] as unknown as FileList,
      value: 'C:\\fakepath\\old.pdf',
    };
    expect(normalizeMobileFileSelection(cancelledInput)).toBeNull();
    expect(cancelledInput.value).toBe('');
  });

  it('emits privacy-safe mobile diagnostics without addresses, terms, or signing material', () => {
    const snapshot = beginMobileWalletHandoff(
      createInitialWalletReturnState(),
      'funding_submitted',
      50_000,
    );
    const diag = toSafeMobileDiagnostic(
      'wallet_handoff',
      snapshot,
      { keyboardOpen: true, isNarrowScreen: true },
      50_000,
    );
    expect(diag).toEqual({
      kind: 'wallet_handoff',
      status: 'awaiting_return',
      pendingAction: 'funding_submitted',
      attemptCount: 0,
      keyboardOpen: true,
      isNarrowScreen: true,
      atMs: 50_000,
    });
    expect(Object.keys(diag)).not.toContain('address');
    expect(Object.keys(diag)).not.toContain('terms');
    expect(Object.keys(diag)).not.toContain('signature');
  });
});
