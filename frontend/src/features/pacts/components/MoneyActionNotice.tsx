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
          (state.lastCheck === 'pending' || state.lastCheck === 'unreachable')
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
