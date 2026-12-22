import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReceiptView } from './ReceiptPanel';
import {
  createFixtureReceipt,
  createFixtureReceiptForOutcome,
  FIXTURE_PACT_ID,
} from './receiptFixtures';
import { initialState, receiptReducer, type ReceiptViewState } from './receiptWorkflow';

const VIEWER = createFixtureReceipt().buyer;

function render(state: ReceiptViewState) {
  return renderToStaticMarkup(<ReceiptView state={state} onExport={() => undefined} />);
}

function ready(receipt: ReturnType<typeof createFixtureReceipt> | null): ReceiptViewState {
  return receiptReducer(initialState(FIXTURE_PACT_ID, VIEWER), {
    type: 'LOAD_SUCCEEDED',
    receipt,
  });
}

describe('ReceiptView deterministic states (PACT-102)', () => {
  it('shows a wallet-disconnected message without receipt data', () => {
    const html = render(
      receiptReducer(initialState(FIXTURE_PACT_ID, null), { type: 'WALLET_DISCONNECTED' }),
    );
    expect(html).toContain('Connect a wallet to view the private payment receipt');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('Export JSON');
  });

  it('shows loading and retryable error states accessibly', () => {
    const loading = render(initialState(FIXTURE_PACT_ID, VIEWER));
    expect(loading).toContain('aria-busy="true"');
    expect(loading).toContain('Loading payment receipt');

    const error = render({
      phase: 'error',
      pactId: FIXTURE_PACT_ID,
      viewerAddress: VIEWER,
      message: 'Receipt service unavailable',
      code: 'SERVER',
      retryable: true,
    });
    expect(error).toContain('role="alert"');
    expect(error).toContain('Receipt service unavailable');
    expect(error).toContain('Error code: SERVER');
    expect(error).toContain('Retry');
  });

  it('shows an explicit empty state without export controls', () => {
    const html = render(ready(null));
    expect(html).toContain('No receipt available yet');
    expect(html).toContain('Refresh');
    expect(html).not.toContain('Export JSON');
  });

  it('renders paid amounts, fees, outcome and explorer reference', () => {
    const receipt = createFixtureReceipt();
    const html = render(ready(receipt));
    expect(html).toContain('Completed — paid');
    expect(html).toContain('125 XLM');
    expect(html).toContain('0.375 XLM');
    expect(html).toContain('124.625 XLM');
    expect(html).toContain('Protocol &amp; network fee');
    expect(html).toContain('Explorer reference');
    expect(html).toContain('https://stellar.expert/explorer/testnet/tx/');
    expect(html).toContain('Ledger 1234567');
    expect(html).toContain('Export JSON');
    expect(html).toContain('Export CSV');
    expect(html).toContain('No private evidence');
    expect(html).not.toMatch(/evidenceId|fileName|publicUrl|downloadUrl/);
  });

  it('does not show a completed label for refunded, cancelled, disputed or submitted receipts', () => {
    for (const outcome of ['refunded', 'cancelled', 'disputed', 'delivery_submitted'] as const) {
      const html = render(ready(createFixtureReceiptForOutcome(outcome)));
      expect(html, outcome).not.toContain('Completed —');
      expect(html, outcome).toMatch(/not completed|not delivered|frozen/i);
    }
  });

  it('renders stale and export error states with recovery', () => {
    const stale = render(ready(createFixtureReceipt({ stale: true })));
    expect(stale).toContain('may be stale');
    expect(stale).toContain('Refresh the stale receipt before exporting');
    expect(stale).toMatch(/Export JSON<\/button>/);
    expect(stale).toContain('disabled=""');

    let state = ready(createFixtureReceipt());
    state = receiptReducer(state, { type: 'EXPORT_STARTED', format: 'json' });
    expect(render(state)).toContain('Preparing JSON export');

    state = receiptReducer(state, {
      type: 'EXPORT_FAILED',
      format: 'json',
      error: new Error('Could not start the receipt download.'),
    });
    const failed = render(state);
    expect(failed).toContain('role="alert"');
    expect(failed).toContain('Could not start the receipt download.');
    expect(failed).toContain('Try export again');
  });

  it('uses a responsive wrapping layout for narrow screens', () => {
    const html = render(ready(createFixtureReceipt()));
    expect(html).toContain('minmax(min(220px, 100%), 1fr)');
    expect(html).toContain('flex-wrap:wrap');
  });
});
