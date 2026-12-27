import { useCallback, useEffect, useId, useSyncExternalStore } from 'react';
import { reportError } from '../../lib/errorReporting';
import { classifyAppError, toSupportDiagnostic, type AppErrorDescriptor } from './appErrors';
import {
  canSubmitMoneyAction,
  reconcileMoneyAction,
  type MoneyActionState,
  type TransactionLookup,
} from './moneyAction';
import {
  anyMoneyActionUnsettled,
  dispatchMoneyAction,
  getMoneyActionContext,
  getMoneyActionState,
  registerMoneyActionOwner,
  subscribeMoneyActions,
} from './moneyActionStore';

export interface UseMoneyActionOptions {
  /** Short, non-private label, e.g. "Raise dispute". */
  operation: string;
  /**
   * Key the action's state is kept under, such as `pact:42:resolve`. Hooks
   * with the same scope share one state, and a remounted component finds it
   * again. Without one, the state is private to this component; an unknown
   * outcome still blocks every money action after it unmounts.
   */
  scope?: string;
  /**
   * False for a component that only displays an action started elsewhere. It
   * is then not counted as the place that shows it.
   */
  owner?: boolean;
  /**
   * Reads a transaction by hash. The host passes the Soroban RPC lookup; this
   * feature never imports chain modules itself. Without one, an unknown
   * outcome is settled by the user checking the agreement.
   */
  lookupTransaction?: (hash: string) => Promise<TransactionLookup>;
  /** Sends a classified failure to the error reporters. */
  report?: (descriptor: AppErrorDescriptor, error: unknown) => void;
}

export interface MoneyAction {
  state: MoneyActionState<AppErrorDescriptor>;
  /**
   * False while any money action in the app is in flight or has an unknown
   * outcome, not only this one.
   */
  canSubmit: boolean;
  /** The `context` passed to the last `run`, kept while its outcome is open. */
  context: unknown;
  /** True when an unknown outcome can be looked up by transaction hash. */
  canLookUp: boolean;
  /**
   * Runs `action` once. Returns true on success; false when it failed or was
   * refused. `operationLabel` overrides the hook's label for this run, and
   * `context` (JSON-serialisable) is kept with it, for example the
   * allocation it submits, so the result can be shown if a status check
   * later confirms it.
   */
  run: (
    action: () => Promise<unknown>,
    operationLabel?: string,
    context?: unknown,
  ) => Promise<boolean>;
  /** Looks up the unconfirmed transaction and settles the outcome if it can. */
  reconcile: () => Promise<void>;
  /**
   * For an unknown outcome with no transaction hash to look up: the user has
   * checked the agreement and the action is not there, so trying again is offered.
   */
  acknowledgeNotApplied: () => void;
  dismiss: () => void;
}

function defaultReport(descriptor: AppErrorDescriptor, error: unknown): void {
  reportError(
    new Error(
      `[${descriptor.supportReference}] ${descriptor.category} failure: ${descriptor.operation}`,
    ),
    { ...toSupportDiagnostic(descriptor, error) },
  );
}

const settledDescriptor = (descriptor: AppErrorDescriptor, failedOnChain: boolean) => ({
  ...descriptor,
  recovery: 'retry-action' as const,
  title: failedOnChain ? 'Transaction failed on-chain' : 'Transaction did not go through',
  message: failedOnChain
    ? 'The network included the transaction and it failed. The action was not applied; only the network fee was charged.'
    : 'The transaction was never included and can no longer be. No funds moved.',
  nextStep: 'You can try again.',
});

/**
 * State and guards for one money action (PACT-111). It never repeats the
 * action by itself, refuses a new submission while any money action runs or
 * has an unknown outcome, and only offers trying again once that is settled.
 * The state lives in `moneyActionStore`, so it outlives the component.
 */
export function useMoneyAction({
  operation,
  scope,
  owner = true,
  lookupTransaction,
  report = defaultReport,
}: UseMoneyActionOptions): MoneyAction {
  const localScope = useId();
  const key = scope ?? `local:${localScope}`;
  const state = useSyncExternalStore(
    subscribeMoneyActions,
    () => getMoneyActionState(key),
    () => getMoneyActionState(key),
  );
  const blocked = useSyncExternalStore(
    subscribeMoneyActions,
    anyMoneyActionUnsettled,
    anyMoneyActionUnsettled,
  );

  useEffect(() => (owner ? registerMoneyActionOwner(key) : undefined), [key, owner]);

  const run = useCallback(
    async (
      action: () => Promise<unknown>,
      operationLabel?: string,
      context?: unknown,
    ): Promise<boolean> => {
      // Read from the store, not from render state, so two clicks in one
      // frame, or two places in the app, cannot both submit.
      if (anyMoneyActionUnsettled() || !canSubmitMoneyAction(getMoneyActionState(key))) {
        return false;
      }
      // Saved before the action starts, so a reload while it is signed or
      // sent restores it as an unknown outcome instead of unlocking it.
      dispatchMoneyAction(key, { type: 'SUBMIT' }, context ?? null, operationLabel ?? operation);
      try {
        await action();
        dispatchMoneyAction(key, { type: 'SUCCEEDED' });
        return true;
      } catch (error) {
        const descriptor = classifyAppError(error, {
          kind: 'money-action',
          operation: operationLabel ?? operation,
        });
        report(descriptor, error);
        dispatchMoneyAction(key, {
          type: 'FAILED',
          descriptor,
          uncertain: descriptor.recovery === 'reconcile',
        });
        return false;
      }
    },
    [key, operation, report],
  );

  const reconcile = useCallback(async () => {
    const current = getMoneyActionState(key);
    if (
      current.phase !== 'uncertain' ||
      current.descriptor.txHash === null ||
      lookupTransaction === undefined
    ) {
      return;
    }
    const { descriptor } = current;
    dispatchMoneyAction(key, { type: 'RECONCILE' });
    const outcome = await reconcileMoneyAction(
      {
        txHash: descriptor.txHash as string,
        validUntil: descriptor.validUntil,
        submittedLedger: descriptor.submittedLedger,
      },
      lookupTransaction,
    );
    dispatchMoneyAction(key, {
      type: 'RECONCILED',
      outcome,
      retryDescriptor: settledDescriptor(descriptor, outcome.status === 'failed'),
    });
  }, [key, lookupTransaction]);

  const acknowledgeNotApplied = useCallback(() => {
    const current = getMoneyActionState(key);
    // Only when the transaction cannot be looked up: no hash, no lookup, or
    // the node cannot show whether it was included.
    if (
      current.phase !== 'uncertain' ||
      (current.descriptor.txHash !== null &&
        lookupTransaction !== undefined &&
        current.lastCheck !== 'unverifiable')
    ) {
      return;
    }
    dispatchMoneyAction(key, { type: 'RECONCILE' });
    dispatchMoneyAction(key, {
      type: 'RECONCILED',
      outcome: { status: 'expired' },
      retryDescriptor: {
        ...settledDescriptor(current.descriptor, false),
        message: 'You confirmed the action is not on the agreement.',
      },
    });
  }, [key, lookupTransaction]);

  const dismiss = useCallback(() => {
    dispatchMoneyAction(key, { type: 'DISMISS' });
  }, [key]);

  return {
    state,
    canSubmit: !blocked && canSubmitMoneyAction(state),
    context: getMoneyActionContext(key),
    canLookUp:
      lookupTransaction !== undefined &&
      (state.phase === 'reconciling' ||
        (state.phase === 'uncertain' && state.lastCheck !== 'unverifiable')) &&
      state.descriptor.txHash !== null,
    run,
    reconcile,
    acknowledgeNotApplied,
    dismiss,
  };
}
