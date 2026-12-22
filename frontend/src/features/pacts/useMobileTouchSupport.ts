import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_WALLET_RETURN_STALE_MS,
  beginMobileWalletHandoff,
  completeMobileWalletReconcile,
  computeViewportMetrics,
  createInitialWalletReturnState,
  resolveMobileWalletReturn,
  type MobileViewportMetrics,
  type WalletReturnSnapshot,
} from './mobileTouchSupport';

function readWindowViewport(): MobileViewportMetrics {
  if (typeof window === 'undefined') {
    return computeViewportMetrics({ layoutWidth: 1024, layoutHeight: 768 });
  }
  const vv = window.visualViewport;
  return computeViewportMetrics({
    layoutWidth: window.innerWidth,
    layoutHeight: window.innerHeight,
    visualHeight: vv?.height ?? window.innerHeight,
    offsetTop: vv?.offsetTop ?? 0,
  });
}

/**
 * Tracks mobile viewport dimensions and virtual keyboard inset using
 * `window.visualViewport` with safe SSR fallback.
 */
export function useMobileViewport(): MobileViewportMetrics {
  const [metrics, setMetrics] = useState<MobileViewportMetrics>(readWindowViewport);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const update = () => {
      setMetrics(readWindowViewport());
    };

    update();
    window.addEventListener('resize', update);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);

    return () => {
      window.removeEventListener('resize', update);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
    };
  }, []);

  return metrics;
}

export interface UseMobileWalletReturnOptions {
  /** Non-null name of an active wallet-signing or unconfirmed-funding action. */
  readonly activePendingAction: string | null;
  /** Whether a wallet address is currently connected. */
  readonly walletConnected: boolean;
  /**
   * Callback invoked to reconcile agreement/funding state upon returning from a mobile wallet.
   * Return `false` (or reject) to indicate reconciliation failed so the banner surfaces a retryable error.
   */
  readonly onReturnReconcile: () => Promise<boolean | void> | boolean | void;
  /** Injectable clock for deterministic tests. */
  readonly now?: () => number;
  /** Threshold after which returning requires an explicit manual refresh. */
  readonly staleAfterMs?: number;
}

export interface UseMobileWalletReturnResult {
  readonly walletReturn: WalletReturnSnapshot;
  readonly dismissWalletReturn: () => void;
}

/**
 * Detects mobile app-switch return (`visibilitychange`, `pageshow`, `focus`)
 * during pending wallet actions and triggers automatic reconciliation so users
 * do not land on a stale or stuck spinner after returning from a mobile wallet.
 */
export function useMobileWalletReturn({
  activePendingAction,
  walletConnected,
  onReturnReconcile,
  now = () => Date.now(),
  staleAfterMs = DEFAULT_WALLET_RETURN_STALE_MS,
}: UseMobileWalletReturnOptions): UseMobileWalletReturnResult {
  const [walletReturn, setWalletReturn] = useState<WalletReturnSnapshot>(
    createInitialWalletReturnState,
  );
  const snapshotRef = useRef<WalletReturnSnapshot>(walletReturn);
  snapshotRef.current = walletReturn;

  const mountedRef = useRef(true);
  const reconcilingRef = useRef(false);
  const reconcileSeqRef = useRef(0);
  const activePendingActionRef = useRef(activePendingAction);
  activePendingActionRef.current = activePendingAction;
  const reconcileFnRef = useRef(onReturnReconcile);
  reconcileFnRef.current = onReturnReconcile;
  const nowRef = useRef(now);
  nowRef.current = now;
  const walletConnectedRef = useRef(walletConnected);
  walletConnectedRef.current = walletConnected;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (activePendingAction) {
      reconcileSeqRef.current += 1;
      reconcilingRef.current = false;
      setWalletReturn((prev) => beginMobileWalletHandoff(prev, activePendingAction, nowRef.current()));
      return;
    }
    if (reconcilingRef.current) {
      // Allow an in-flight return reconciliation (e.g. refresh() entering 'loading'
      // before settling or failing) to report its outcome without being cancelled.
      return;
    }
    reconcileSeqRef.current += 1;
    setWalletReturn((prev) =>
      prev.status === 'awaiting_return' || prev.status === 'returned_reconciling'
        ? createInitialWalletReturnState()
        : prev,
    );
  }, [activePendingAction]);

  const dismissWalletReturn = useCallback(() => {
    reconcileSeqRef.current += 1;
    reconcilingRef.current = false;
    setWalletReturn(createInitialWalletReturnState());
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;

    const handleReturn = () => {
      if (document.visibilityState === 'hidden') return;
      if (reconcilingRef.current) return;
      const current = snapshotRef.current;
      if (current.status !== 'awaiting_return') return;

      const next = resolveMobileWalletReturn(current, {
        nowMs: nowRef.current(),
        walletConnected: walletConnectedRef.current,
        staleAfterMs,
      });
      snapshotRef.current = next;
      setWalletReturn(next);

      if (next.status === 'returned_reconciling') {
        const reconcileId = ++reconcileSeqRef.current;
        reconcilingRef.current = true;
        Promise.resolve()
          .then(() => reconcileFnRef.current())
          .then((outcome) => {
            if (!mountedRef.current) return;
            const succeeded = outcome !== false;
            setWalletReturn((prev) => {
              if (
                reconcileSeqRef.current !== reconcileId ||
                prev.status !== 'returned_reconciling'
              ) {
                return prev;
              }
              if (!succeeded) {
                return completeMobileWalletReconcile(prev, 'failed');
              }
              const completed = completeMobileWalletReconcile(prev, 'synced');
              const stillPending = activePendingActionRef.current;
              return stillPending
                ? beginMobileWalletHandoff(completed, stillPending, nowRef.current())
                : completed;
            });
          })
          .catch(() => {
            if (!mountedRef.current) return;
            setWalletReturn((prev) =>
              reconcileSeqRef.current === reconcileId && prev.status === 'returned_reconciling'
                ? completeMobileWalletReconcile(prev, 'failed')
                : prev,
            );
          })
          .finally(() => {
            if (reconcileSeqRef.current === reconcileId) {
              reconcilingRef.current = false;
            }
          });
      }
    };

    document.addEventListener('visibilitychange', handleReturn);
    window.addEventListener('pageshow', handleReturn);
    window.addEventListener('focus', handleReturn);

    return () => {
      document.removeEventListener('visibilitychange', handleReturn);
      window.removeEventListener('pageshow', handleReturn);
      window.removeEventListener('focus', handleReturn);
    };
  }, [staleAfterMs]);

  return { walletReturn, dismissWalletReturn };
}
