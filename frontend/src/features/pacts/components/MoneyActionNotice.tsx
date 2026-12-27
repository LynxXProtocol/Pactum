import type { MoneyAction } from '../useMoneyAction';
import { AppErrorNotice } from './AppErrorNotice';

export interface MoneyActionNoticeProps {
  action: MoneyAction;
  /** Runs the action again. Offered only once trying again is safe. */
  onRetry?: () => void;
}

/** The failure notice for one {@link MoneyAction}, or nothing while it is fine. */
export function MoneyActionNotice({ action, onRetry }: MoneyActionNoticeProps) {
  const { state } = action;
  if (state.phase === 'succeeded' && state.reconciled) {
    // The outcome was unknown and the status check found it applied. Say so,
    // or the user may submit it again.
    return (
      <div className="inline-alert info" role="status">
        <div>
          <strong>Confirmed: the transaction went through.</strong> It was applied on-chain, so
          there is nothing to submit again.{' '}
          <button type="button" className="btn btn-secondary btn-sm" onClick={action.dismiss}>
            Dismiss
          </button>
        </div>
      </div>
    );
  }
  if (state.phase === 'failed') {
    return (
      <AppErrorNotice
        descriptor={state.descriptor}
        onRetry={state.descriptor.recovery === 'none' ? undefined : onRetry}
        onDismiss={action.dismiss}
      />
    );
  }
  if (state.phase === 'uncertain' || state.phase === 'reconciling') {
    return (
      <AppErrorNotice
        descriptor={state.descriptor}
        onReconcile={action.canLookUp ? () => void action.reconcile() : undefined}
        reconciling={state.phase === 'reconciling'}
        lastCheck={
          state.phase === 'uncertain' &&
          (state.lastCheck === 'pending' ||
            state.lastCheck === 'unreachable' ||
            state.lastCheck === 'unverifiable')
            ? state.lastCheck
            : null
        }
        onAcknowledgeNotApplied={action.acknowledgeNotApplied}
      />
    );
  }
  return null;
}

export default MoneyActionNotice;
