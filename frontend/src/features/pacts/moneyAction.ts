/**
 * Money-action reconciliation (PACT-111 / #453).
 *
 * A money action is a signed Soroban transaction that can move funds or
 * change an agreement. When one fails, what the user may do next depends on
 * how far it got:
 *
 * - `prepare`, `sign`: it never left the browser. Signing again is safe.
 * - `rejected`: the RPC node refused it outright. Nothing was applied.
 * - `submit`, `confirm`: it may be on the network. The outcome is unknown
 *   until its hash is looked up, so a new transaction must not be offered.
 *
 * The stage is attached to the thrown error without wrapping it, so callers
 * that match on the error's class or message keep working.
 */

/** How far a money action got before it failed. */
export type MoneyActionStage = 'prepare' | 'sign' | 'rejected' | 'submit' | 'confirm';

export interface MoneyActionInfo {
  stage: MoneyActionStage;
  /** Hash of the signed transaction, known from the `submit` stage on. */
  txHash: string | null;
  /** Unix seconds after which the transaction can no longer be included, or null. */
  validUntil: number | null;
}

const stages = new WeakMap<object, MoneyActionInfo>();

/**
 * Records how far a money action got and returns the same error, so it can
 * be rethrown unchanged: `throw tagMoneyActionError(error, info)`. A thrown
 * value that is not an object is wrapped in an `Error` first.
 */
export function tagMoneyActionError(error: unknown, info: MoneyActionInfo): unknown {
  const target =
    typeof error === 'object' && error !== null
      ? error
      : new Error(String(error ?? 'Unknown error'));
  // The first tag wins: it is the stage where the failure happened.
  if (!stages.has(target)) stages.set(target, info);
  return target;
}

/** The stage recorded for `error`, or null when none was. */
export function moneyActionInfo(error: unknown): MoneyActionInfo | null {
  return typeof error === 'object' && error !== null ? (stages.get(error) ?? null) : null;
}

/** The parts of an RPC `getTransaction` response reconciliation reads. */
export interface TransactionLookup {
  status: 'SUCCESS' | 'FAILED' | 'NOT_FOUND' | string;
  /** Close time (Unix seconds) of the newest ledger the node has seen. */
  latestLedgerCloseTime?: number;
  /** Close time (Unix seconds) of the oldest ledger the node still holds. */
  oldestLedgerCloseTime?: number;
}

/**
 * How far the browser clock may run ahead of the ledger when the node gives
 * no ledger time. Expiry is only assumed this long after `maxTime`.
 */
export const CLOCK_SKEW_MARGIN_SECONDS = 300;

export type ReconcileOutcome =
  /** The transaction was applied. Do not send it again. */
  | { status: 'confirmed' }
  /** It was included and failed. Nothing moved; the user may try again. */
  | { status: 'failed' }
  /** It was never included and can no longer be. The user may try again. */
  | { status: 'expired' }
  /**
   * NOT_FOUND, but the node no longer holds the ledgers in which it could
   * have landed. Only the agreement's own state can settle it.
   */
  | { status: 'unverifiable' }
  /** Not seen yet, and it could still be included. Check again later. */
  | { status: 'pending' }
  /** The status could not be read. Check again later. */
  | { status: 'unreachable'; error: unknown };

/**
 * Looks up an unconfirmed transaction and says whether another attempt is
 * safe. `NOT_FOUND` only counts as expired once the ledger, not the browser,
 * has passed `validUntil`: the node's `latestLedgerCloseTime` decides, and
 * without it the browser clock must be {@link CLOCK_SKEW_MARGIN_SECONDS}
 * past. A transaction without an expiry stays pending, never safe to repeat.
 */
export async function reconcileMoneyAction(
  target: { txHash: string; validUntil: number | null },
  getTransaction: (hash: string) => Promise<TransactionLookup>,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<ReconcileOutcome> {
  let lookup: TransactionLookup;
  try {
    lookup = await getTransaction(target.txHash);
  } catch (error) {
    return { status: 'unreachable', error };
  }
  if (lookup.status === 'SUCCESS') return { status: 'confirmed' };
  if (lookup.status === 'FAILED') return { status: 'failed' };
  const validUntil = target.validUntil;
  if (validUntil === null || validUntil <= 0) return { status: 'pending' };
  const ledgerNow =
    typeof lookup.latestLedgerCloseTime === 'number'
      ? lookup.latestLedgerCloseTime
      : nowSeconds - CLOCK_SKEW_MARGIN_SECONDS;
  if (ledgerNow <= validUntil) return { status: 'pending' };
  // Expired by ledger time, but NOT_FOUND only means "never included" if the
  // node still holds the ledgers up to the expiry.
  if (
    typeof lookup.oldestLedgerCloseTime === 'number' &&
    lookup.oldestLedgerCloseTime > validUntil
  ) {
    return { status: 'unverifiable' };
  }
  return { status: 'expired' };
}

/** UI state of one money action. */
export type MoneyActionState<D> =
  | { phase: 'idle' }
  | { phase: 'submitting' }
  | { phase: 'succeeded'; reconciled: boolean }
  /** Failed; `descriptor.recovery` says whether trying again is offered. */
  | { phase: 'failed'; descriptor: D }
  /** The outcome is unknown. Every new submission is blocked. */
  | { phase: 'uncertain'; descriptor: D; lastCheck: ReconcileOutcome['status'] | null }
  | { phase: 'reconciling'; descriptor: D };

export type MoneyActionEvent<D> =
  | { type: 'SUBMIT' }
  | { type: 'SUCCEEDED' }
  | { type: 'FAILED'; descriptor: D; uncertain: boolean }
  | { type: 'RECONCILE' }
  | { type: 'RECONCILED'; outcome: ReconcileOutcome; retryDescriptor: D }
  | { type: 'DISMISS' };

/**
 * Transitions for one money action. It refuses a new submission while one is
 * in flight or its outcome is unknown, and a dismissal that would hide an
 * unknown outcome.
 */
export function moneyActionReducer<D>(
  state: MoneyActionState<D>,
  event: MoneyActionEvent<D>,
): MoneyActionState<D> {
  switch (event.type) {
    case 'SUBMIT':
      return canSubmitMoneyAction(state) ? { phase: 'submitting' } : state;
    case 'SUCCEEDED':
      return state.phase === 'submitting' ? { phase: 'succeeded', reconciled: false } : state;
    case 'FAILED':
      if (state.phase !== 'submitting') return state;
      return event.uncertain
        ? { phase: 'uncertain', descriptor: event.descriptor, lastCheck: null }
        : { phase: 'failed', descriptor: event.descriptor };
    case 'RECONCILE':
      return state.phase === 'uncertain'
        ? { phase: 'reconciling', descriptor: state.descriptor }
        : state;
    case 'RECONCILED': {
      if (state.phase !== 'reconciling') return state;
      switch (event.outcome.status) {
        case 'confirmed':
          return { phase: 'succeeded', reconciled: true };
        case 'failed':
        case 'expired':
          return { phase: 'failed', descriptor: event.retryDescriptor };
        case 'pending':
        case 'unreachable':
        case 'unverifiable':
          return {
            phase: 'uncertain',
            descriptor: state.descriptor,
            lastCheck: event.outcome.status,
          };
      }
      return state;
    }
    case 'DISMISS':
      return state.phase === 'failed' || state.phase === 'succeeded' ? { phase: 'idle' } : state;
  }
}

/** True when a new transaction may be signed. */
export function canSubmitMoneyAction<D>(state: MoneyActionState<D>): boolean {
  return state.phase === 'idle' || state.phase === 'failed' || state.phase === 'succeeded';
}
