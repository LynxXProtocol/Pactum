import { describe, expect, it } from 'vitest';
import { ReceiptExportError } from './receiptExport';
import { ReceiptApiError } from './receiptTypes';
import { createFixtureReceipt } from './receiptFixtures';
import {
  initialState,
  receiptReducer,
  type ReceiptAction,
  type ReceiptViewState,
} from './receiptWorkflow';

const PACT_ID = 'pact-fixture-1';
const VIEWER = createFixtureReceipt().buyer;

function apply(state: ReceiptViewState, ...actions: ReceiptAction[]): ReceiptViewState {
  return actions.reduce(receiptReducer, state);
}

describe('receipt workflow reducer (PACT-102)', () => {
  it('models wallet-disconnected, loading, empty and error states explicitly', () => {
    expect(initialState(PACT_ID, null)).toEqual({ phase: 'wallet_disconnected', pactId: PACT_ID });
    expect(initialState(PACT_ID, VIEWER)).toEqual({
      phase: 'loading',
      pactId: PACT_ID,
      viewerAddress: VIEWER,
    });

    const empty = apply(initialState(PACT_ID, VIEWER), {
      type: 'LOAD_SUCCEEDED',
      receipt: null,
    });
    expect(empty.phase).toBe('ready');
    if (empty.phase === 'ready') expect(empty.receipt).toBeNull();

    const failed = apply(initialState(PACT_ID, VIEWER), {
      type: 'LOAD_FAILED',
      error: new ReceiptApiError('NETWORK', 'Receipt service unavailable', { retryable: true }),
    });
    expect(failed).toMatchObject({
      phase: 'error',
      code: 'NETWORK',
      message: 'Receipt service unavailable',
      retryable: true,
    });

    expect(apply(failed, { type: 'WALLET_DISCONNECTED' })).toEqual({
      phase: 'wallet_disconnected',
      pactId: PACT_ID,
    });
  });

  it('keeps the previous receipt visible when a refresh fails and surfaces stale snapshots', () => {
    const receipt = createFixtureReceipt();
    let state = apply(
      initialState(PACT_ID, VIEWER),
      { type: 'LOAD_SUCCEEDED', receipt },
      { type: 'LOAD_STARTED' },
    );
    expect(state.phase === 'ready' && state.refreshing).toBe(true);

    state = apply(state, {
      type: 'LOAD_FAILED',
      error: new ReceiptApiError('SERVER', 'Temporary outage', { retryable: true }),
    });
    if (state.phase === 'ready') {
      expect(state.refreshing).toBe(false);
      expect(state.refreshError).toBe('Temporary outage');
      expect(state.receipt?.receiptId).toBe(receipt.receiptId);
    }

    state = apply(state, {
      type: 'LOAD_SUCCEEDED',
      receipt: { ...receipt, stale: true },
    });
    if (state.phase === 'ready') {
      expect(state.receipt?.stale).toBe(true);
      expect(state.refreshError).toBeNull();
    }
  });

  it('tracks export success and failure with retryable errors and clears notices', () => {
    const receipt = createFixtureReceipt();
    let state = apply(initialState(PACT_ID, VIEWER), { type: 'LOAD_SUCCEEDED', receipt });

    state = apply(state, { type: 'EXPORT_STARTED', format: 'json' });
    if (state.phase === 'ready') {
      expect(state.export).toEqual({ status: 'exporting', format: 'json' });
    }

    state = apply(state, { type: 'EXPORT_FAILED', format: 'json', error: new ReceiptExportError('EXPORT_FAILED', 'Download blocked') });
    if (state.phase === 'ready') {
      expect(state.export).toMatchObject({
        status: 'error',
        format: 'json',
        message: 'Download blocked',
        retryable: true,
      });
    }

    state = apply(
      state,
      { type: 'EXPORT_STARTED', format: 'csv' },
      { type: 'EXPORT_SUCCEEDED', format: 'csv', fileName: 'receipt-fixture.csv' },
    );
    if (state.phase === 'ready') {
      expect(state.export).toMatchObject({ status: 'exported', format: 'csv', fileName: 'receipt-fixture.csv' });
      expect(state.notice).toContain('receipt-fixture.csv');
      expect(state.notice).toContain('no private evidence');
    }

    state = apply(state, { type: 'DISMISS_NOTICE' });
    if (state.phase === 'ready') expect(state.notice).toBeNull();

    state = apply(state, { type: 'EXPORT_CLEARED' });
    if (state.phase === 'ready') expect(state.export).toEqual({ status: 'idle' });
  });

  it('ignores export actions when the wallet is disconnected or no receipt exists', () => {
    const disconnected = initialState(PACT_ID, null);
    expect(apply(disconnected, { type: 'EXPORT_STARTED', format: 'json' })).toEqual(disconnected);

    const empty = apply(initialState(PACT_ID, VIEWER), { type: 'LOAD_SUCCEEDED', receipt: null });
    expect(apply(empty, { type: 'EXPORT_STARTED', format: 'json' })).toEqual(empty);
  });
});
