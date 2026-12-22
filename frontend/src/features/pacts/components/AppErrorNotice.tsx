import { useEffect, useState } from 'react';
import type { AppErrorDescriptor } from '../appErrors';

export interface AppErrorNoticeProps {
  descriptor: AppErrorDescriptor;
  /** Repeats a failed read, or lets the user sign a money action again. */
  onRetry?: () => void;
  /** Looks up an unconfirmed transaction. Shown instead of retry when the outcome is unknown. */
  onReconcile?: () => void;
  /** True while the status lookup runs. */
  reconciling?: boolean;
  /** Result of the last status lookup that did not settle the outcome. */
  lastCheck?: 'pending' | 'unreachable' | 'unverifiable' | null;
  /**
   * Unknown outcome with no hash to look up: the user confirms the action is
   * not on the agreement, which re-enables trying again.
   */
  onAcknowledgeNotApplied?: () => void;
  onDismiss?: () => void;
}

const RETRY_LABEL: Partial<Record<AppErrorDescriptor['recovery'], string>> = {
  'retry-read': 'Try again',
  'retry-action': 'Try again',
  'reconnect-wallet': 'Try again',
};

/**
 * Shows one classified failure: what happened, what to do next, and a support
 * reference to quote. When a transaction's outcome is unknown it offers only
 * a status check, never a second submission.
 */
export function AppErrorNotice({
  descriptor,
  onRetry,
  onReconcile,
  reconciling = false,
  lastCheck = null,
  onAcknowledgeNotApplied,
  onDismiss,
}: AppErrorNoticeProps) {
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const reconcile = descriptor.recovery === 'reconcile';
  // Settled by the user when Pactum cannot look the transaction up itself.
  const manualCheck =
    reconcile && (!descriptor.txHash || !onReconcile || lastCheck === 'unverifiable');

  useEffect(() => {
    if (copied === 'idle') return;
    const timer = setTimeout(() => setCopied('idle'), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const retryLabel = RETRY_LABEL[descriptor.recovery];

  const copyReference = async () => {
    try {
      await navigator.clipboard.writeText(descriptor.supportReference);
      setCopied('copied');
    } catch {
      setCopied('failed');
    }
  };

  return (
    <div
      className="inline-alert warning"
      role="alert"
      data-recovery={descriptor.recovery}
      data-category={descriptor.category}
      style={{ flexWrap: 'wrap', overflowWrap: 'anywhere' }}
    >
      <div style={{ minWidth: 0, flex: '1 1 16rem' }}>
        <strong>{descriptor.title}</strong>
        <p style={{ margin: '4px 0 0' }}>{descriptor.message}</p>
        <p style={{ margin: '4px 0 0' }}>{descriptor.nextStep}</p>
        {reconcile && lastCheck === 'pending' && (
          <p style={{ margin: '4px 0 0' }} role="status">
            Not confirmed yet. It can still complete, so check again shortly.
          </p>
        )}
        {reconcile && lastCheck === 'unreachable' && (
          <p style={{ margin: '4px 0 0' }} role="status">
            The status could not be checked. Try the check again in a moment.
          </p>
        )}
        {manualCheck && (
          <p style={{ margin: '4px 0 0' }}>
            Pactum cannot confirm this transaction from here. Open the agreement and check whether
            this action appears in its activity before you try again.
          </p>
        )}
        {descriptor.txHash && (
          <p style={{ margin: '4px 0 0' }}>
            Transaction: <code>{descriptor.txHash}</code>
          </p>
        )}
        <p style={{ margin: '4px 0 0' }}>
          Support reference: <code>{descriptor.supportReference}</code>{' '}
          <button type="button" className="btn btn-secondary btn-sm" onClick={copyReference}>
            {copied === 'copied' ? 'Copied' : 'Copy reference'}
          </button>
          {copied === 'failed' && (
            <span role="status"> Copy failed. Select the reference to copy it.</span>
          )}
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px' }}>
          {manualCheck && onAcknowledgeNotApplied && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onAcknowledgeNotApplied}
            >
              I checked: it is not on the agreement
            </button>
          )}
          {reconcile && !manualCheck && onReconcile && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onReconcile}
              disabled={reconciling}
              aria-busy={reconciling}
            >
              {reconciling ? 'Checking status…' : 'Check transaction status'}
            </button>
          )}
          {!reconcile && retryLabel && onRetry && (
            <button type="button" className="btn btn-primary btn-sm" onClick={onRetry}>
              {retryLabel}
            </button>
          )}
          {!reconcile && onDismiss && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss}>
              Dismiss
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default AppErrorNotice;
