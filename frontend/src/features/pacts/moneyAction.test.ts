import { describe, expect, it, vi } from 'vitest';
import {
  canSubmitMoneyAction,
  moneyActionInfo,
  moneyActionReducer,
  reconcileMoneyAction,
  tagMoneyActionError,
  type MoneyActionState,
} from './moneyAction';

const HASH = 'c'.repeat(64);
type D = { id: string };
const failure: D = { id: 'failure' };
const retry: D = { id: 'retry' };

describe('tagMoneyActionError', () => {
  it('returns the same error, so class and message checks keep working', () => {
    class SimulationError extends Error {}
    const error = new SimulationError('boom');
    const tagged = tagMoneyActionError(error, { stage: 'sign', txHash: null, validUntil: null });
    expect(tagged).toBe(error);
    expect(tagged).toBeInstanceOf(SimulationError);
    expect(moneyActionInfo(error)).toEqual({ stage: 'sign', txHash: null, validUntil: null });
  });

  it('keeps the first stage recorded', () => {
    const error = new Error('boom');
    tagMoneyActionError(error, { stage: 'confirm', txHash: HASH, validUntil: 10 });
    tagMoneyActionError(error, { stage: 'prepare', txHash: null, validUntil: null });
    expect(moneyActionInfo(error)?.stage).toBe('confirm');
  });

  it('wraps a thrown non-object', () => {
    const tagged = tagMoneyActionError('nope', { stage: 'submit', txHash: HASH, validUntil: null });
    expect(tagged).toBeInstanceOf(Error);
    expect(moneyActionInfo(tagged)?.txHash).toBe(HASH);
    expect(moneyActionInfo('nope')).toBeNull();
    expect(moneyActionInfo(new Error('untagged'))).toBeNull();
  });
});

describe('reconcileMoneyAction', () => {
  // Built to expire at 1000, sent when the node's latest ledger was 500.
  const target = { txHash: HASH, validUntil: 1_000, submittedLedger: 500 };
  const notFound = (latestLedgerCloseTime?: number, oldestLedger?: number) => async () => ({
    status: 'NOT_FOUND',
    latestLedgerCloseTime,
    oldestLedger,
  });

  it('confirms an applied transaction', async () => {
    const lookup = vi.fn(async () => ({ status: 'SUCCESS' }));
    await expect(reconcileMoneyAction(target, lookup)).resolves.toEqual({ status: 'confirmed' });
    expect(lookup).toHaveBeenCalledWith(HASH);
  });

  it('reports a transaction that failed on-chain', async () => {
    await expect(reconcileMoneyAction(target, async () => ({ status: 'FAILED' }))).resolves.toEqual(
      { status: 'failed' },
    );
  });

  it('keeps an unseen transaction pending until the ledger passes its expiry', async () => {
    await expect(reconcileMoneyAction(target, notFound(1_000, 400))).resolves.toEqual({
      status: 'pending',
    });
    await expect(reconcileMoneyAction(target, notFound(1_001, 400))).resolves.toEqual({
      status: 'expired',
    });
  });

  it('never uses the browser clock: no ledger time means it cannot be settled', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(9_999_999_000));
    try {
      await expect(reconcileMoneyAction(target, notFound(undefined, 400))).resolves.toEqual({
        status: 'unverifiable',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('requires history from the ledger it was sent in, not just from its expiry', async () => {
    // The node dropped ledgers 500-509, in which the transaction could have
    // landed, though it still holds ledgers from before the expiry.
    await expect(reconcileMoneyAction(target, notFound(1_100, 510))).resolves.toEqual({
      status: 'unverifiable',
    });
    await expect(reconcileMoneyAction(target, notFound(1_100, 500))).resolves.toEqual({
      status: 'expired',
    });
  });

  it('cannot settle NOT_FOUND without knowing when it was sent or what the node holds', async () => {
    await expect(
      reconcileMoneyAction({ ...target, submittedLedger: null }, notFound(1_100, 1)),
    ).resolves.toEqual({ status: 'unverifiable' });
    await expect(reconcileMoneyAction(target, notFound(1_100))).resolves.toEqual({
      status: 'unverifiable',
    });
  });

  it('never calls a transaction without an expiry expired', async () => {
    const lookup = notFound(9_999_999_999, 1);
    await expect(reconcileMoneyAction({ ...target, validUntil: null }, lookup)).resolves.toEqual({
      status: 'pending',
    });
    await expect(reconcileMoneyAction({ ...target, validUntil: 0 }, lookup)).resolves.toEqual({
      status: 'pending',
    });
  });

  it('reports an unreachable lookup instead of guessing', async () => {
    const error = new Error('Failed to fetch');
    await expect(
      reconcileMoneyAction(target, async () => {
        throw error;
      }),
    ).resolves.toEqual({ status: 'unreachable', error });
  });
});

describe('moneyActionReducer', () => {
  const idle: MoneyActionState<D> = { phase: 'idle' };
  const submitting = moneyActionReducer(idle, { type: 'SUBMIT' });
  const uncertain = moneyActionReducer(submitting, {
    type: 'FAILED',
    descriptor: failure,
    uncertain: true,
  });

  it('refuses a second submission while one runs or its outcome is unknown', () => {
    expect(submitting).toEqual({ phase: 'submitting' });
    expect(moneyActionReducer(submitting, { type: 'SUBMIT' })).toBe(submitting);
    expect(uncertain).toEqual({ phase: 'uncertain', descriptor: failure, lastCheck: null });
    expect(canSubmitMoneyAction(uncertain)).toBe(false);
    expect(moneyActionReducer(uncertain, { type: 'SUBMIT' })).toBe(uncertain);
  });

  it('cannot dismiss an unknown outcome', () => {
    expect(moneyActionReducer(uncertain, { type: 'DISMISS' })).toBe(uncertain);
  });

  it('settles a confirmed outcome as success, without another submission', () => {
    const reconciling = moneyActionReducer(uncertain, { type: 'RECONCILE' });
    expect(canSubmitMoneyAction(reconciling)).toBe(false);
    expect(
      moneyActionReducer(reconciling, {
        type: 'RECONCILED',
        outcome: { status: 'confirmed' },
        retryDescriptor: retry,
      }),
    ).toEqual({ phase: 'succeeded', reconciled: true });
  });

  it('re-opens submission only once the transaction failed or expired', () => {
    const reconciling = moneyActionReducer(uncertain, { type: 'RECONCILE' });
    for (const status of ['failed', 'expired'] as const) {
      const next = moneyActionReducer(reconciling, {
        type: 'RECONCILED',
        outcome: { status },
        retryDescriptor: retry,
      });
      expect(next).toEqual({ phase: 'failed', descriptor: retry });
      expect(canSubmitMoneyAction(next)).toBe(true);
    }
    for (const outcome of [
      { status: 'pending' as const },
      { status: 'unreachable' as const, error: new Error('x') },
    ]) {
      const next = moneyActionReducer(reconciling, {
        type: 'RECONCILED',
        outcome,
        retryDescriptor: retry,
      });
      expect(next).toEqual({ phase: 'uncertain', descriptor: failure, lastCheck: outcome.status });
      expect(canSubmitMoneyAction(next)).toBe(false);
    }
  });

  it('allows trying again after a failure that sent nothing', () => {
    const failed = moneyActionReducer(submitting, {
      type: 'FAILED',
      descriptor: failure,
      uncertain: false,
    });
    expect(canSubmitMoneyAction(failed)).toBe(true);
    expect(moneyActionReducer(failed, { type: 'DISMISS' })).toEqual({ phase: 'idle' });
    expect(moneyActionReducer(failed, { type: 'SUBMIT' })).toEqual({ phase: 'submitting' });
  });

  it('ignores events that do not fit the current phase', () => {
    expect(moneyActionReducer(idle, { type: 'SUCCEEDED' })).toBe(idle);
    expect(moneyActionReducer(idle, { type: 'RECONCILE' })).toBe(idle);
    expect(moneyActionReducer(idle, { type: 'FAILED', descriptor: failure, uncertain: true })).toBe(
      idle,
    );
    expect(
      moneyActionReducer(uncertain, {
        type: 'RECONCILED',
        outcome: { status: 'confirmed' },
        retryDescriptor: retry,
      }),
    ).toBe(uncertain);
  });
});
