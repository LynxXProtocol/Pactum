import { useCallback, useEffect, useReducer, useRef } from 'react';
import { reportError } from '../../lib/errorReporting';
import { classifyAppError, toSupportDiagnostic, type AppErrorDescriptor } from './appErrors';
import {
  canSubmitMoneyAction,
  moneyActionReducer,
  reconcileMoneyAction,
  type MoneyActionState,
  type TransactionLookup,
} from './moneyAction';

export interface UseMoneyActionOptions {
  /** Short, non-private label, e.g. "Raise dispute". */
  operation: string;
  /**
   * Reads a transaction by hash. The host passes the Soroban RPC lookup; this
   * feature never imports chain modules itself. Without one, an unknown
   * outcome is settled by the user checking the agreement.
   */
  lookupTransaction?: (hash: string) => Promise<TransactionLookup>;
  /** Current time in Unix seconds. */
  now?: () => number;
  /** Sends a classified failure to the error reporters. */
  report?: (descriptor: AppErrorDescriptor, error: unknown) => void;
}

export interface MoneyAction {
  state: MoneyActionState<AppErrorDescriptor>;
  /** False while a submission runs or its outcome is unknown. */
  canSubmit: boolean;
  /** True when an unknown outcome can be looked up by transaction hash. */
  canLookUp: boolean;
  /**
   * Runs `action` once. Returns true on success; false when it failed or was
   * refused. `operationLabel` overrides the hook's label for this run.
   */
  run: (action: () => Promise<unknown>, operationLabel?: string) => Promise<boolean>;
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

/**
 * State and guards for one money action (PACT-111). It never repeats the
 * action by itself, refuses a second submission while one runs or its outcome
 * is unknown, and only offers trying again once the outcome is settled.
 */
export function useMoneyAction({
  operation,
  lookupTransaction,
  now = () => Math.floor(Date.now() / 1000),
  report = defaultReport,
}: UseMoneyActionOptions): MoneyAction {
  const [state, dispatch] = useReducer(moneyActionReducer<AppErrorDescriptor>, {
    phase: 'idle',
  } as MoneyActionState<AppErrorDescriptor>);
  // Mirrors `state` synchronously, so two clicks in one frame cannot both submit.
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const busyRef = useRef(false);

  const run = useCallback(
    async (action: () => Promise<unknown>, operationLabel?: string): Promise<boolean> => {
      if (busyRef.current || !canSubmitMoneyAction(stateRef.current)) return false;
      busyRef.current = true;
      dispatch({ type: 'SUBMIT' });
      try {
        await action();
        dispatch({ type: 'SUCCEEDED' });
        return true;
      } catch (error) {
        const descriptor = classifyAppError(error, {
          kind: 'money-action',
          operation: operationLabel ?? operation,
        });
        report(descriptor, error);
        dispatch({ type: 'FAILED', descriptor, uncertain: descriptor.recovery === 'reconcile' });
        return false;
      } finally {
        busyRef.current = false;
      }
    },
    [operation, report],
  );

  const settledDescriptor = (descriptor: AppErrorDescriptor, failedOnChain: boolean) => ({
    ...descriptor,
    recovery: 'retry-action' as const,
    title: failedOnChain ? 'Transaction failed on-chain' : 'Transaction did not go through',
    message: failedOnChain
      ? 'The network included the transaction and it failed. The action was not applied; only the network fee was charged.'
      : 'The transaction was never included and can no longer be. No funds moved.',
    nextStep: 'You can try again.',
  });

  const reconcile = useCallback(async () => {
    const current = stateRef.current;
    if (
      current.phase !== 'uncertain' ||
      current.descriptor.txHash === null ||
      lookupTransaction === undefined
    ) {
      return;
    }
    const { descriptor } = current;
    dispatch({ type: 'RECONCILE' });
    const outcome = await reconcileMoneyAction(
      { txHash: descriptor.txHash as string, validUntil: descriptor.validUntil },
      lookupTransaction,
      now(),
    );
    dispatch({
      type: 'RECONCILED',
      outcome,
      retryDescriptor: settledDescriptor(descriptor, outcome.status === 'failed'),
    });
  }, [lookupTransaction, now]);

  const acknowledgeNotApplied = useCallback(() => {
    const current = stateRef.current;
    // Only when the transaction cannot be looked up: no hash, no lookup, or
    // the node no longer holds the ledgers it could have landed in.
    if (
      current.phase !== 'uncertain' ||
      (current.descriptor.txHash !== null &&
        lookupTransaction !== undefined &&
        current.lastCheck !== 'unverifiable')
    ) {
      return;
    }
    dispatch({ type: 'RECONCILE' });
    dispatch({
      type: 'RECONCILED',
      outcome: { status: 'expired' },
      retryDescriptor: {
        ...settledDescriptor(current.descriptor, false),
        message: 'You confirmed the action is not on the agreement.',
      },
    });
  }, [lookupTransaction]);

  const dismiss = useCallback(() => dispatch({ type: 'DISMISS' }), []);

  return {
    state,
    canSubmit: canSubmitMoneyAction(state),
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
