import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SellerDeliveryView } from './SellerDeliveryPanel';
import { deliveryReducer, initialState } from './deliveryWorkflow';
import { createFixtureSubmission, FIXTURE_PACT_ID, FIXTURE_SELLER } from './fixtures';

function render(state: Parameters<typeof SellerDeliveryView>[0]['state'], extra = {}) {
  return renderToStaticMarkup(<SellerDeliveryView state={state} {...extra} />);
}

describe('SellerDeliveryView deterministic states (PACT-100)', () => {
  it('shows a wallet-disconnected message without any upload controls', () => {
    const html = render(
      deliveryReducer(initialState(FIXTURE_PACT_ID, null), { type: 'WALLET_DISCONNECTED' }),
    );
    expect(html).toContain('Connect the seller wallet');
    expect(html).not.toContain('delivery-evidence-file');
  });

  it('shows loading and retryable error states accessibly', () => {
    const loading = render(initialState(FIXTURE_PACT_ID, FIXTURE_SELLER));
    expect(loading).toContain('aria-busy="true"');
    expect(loading).toContain('Loading proof of delivery');

    const error = render({
      phase: 'error',
      pactId: FIXTURE_PACT_ID,
      sellerAddress: FIXTURE_SELLER,
      message: 'Server unavailable',
      code: 'SERVER',
      retryable: true,
    });
    expect(error).toContain('role="alert"');
    expect(error).toContain('Retry');
    expect(error).toContain('Error code: SERVER');
  });

  it('shows the empty state and upload form', () => {
    const state = deliveryReducer(
      deliveryReducer(initialState(FIXTURE_PACT_ID, FIXTURE_SELLER), { type: 'LOAD_STARTED' }),
      { type: 'LOAD_SUCCEEDED', submission: null },
    );
    const html = render(state);
    expect(html).toContain('No proof of delivery yet');
    expect(html).toContain('id="delivery-evidence-file"');
    expect(html).toContain('never exposed through a public link');
  });

  it('renders upload progress with a labelled progressbar', () => {
    let state = deliveryReducer(initialState(FIXTURE_PACT_ID, FIXTURE_SELLER), {
      type: 'LOAD_STARTED',
    });
    state = deliveryReducer(state, { type: 'LOAD_SUCCEEDED', submission: null });
    const file = { name: 'proof.pdf', type: 'application/pdf', size: 2048 };
    state = deliveryReducer(state, { type: 'FILE_SELECTED', file });
    state = deliveryReducer(state, { type: 'UPLOAD_STARTED', file });
    state = deliveryReducer(state, { type: 'UPLOAD_PROGRESS', percent: 42 });
    const html = render(state);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="42"');
    expect(html).toContain('Uploading revision… 42%');
    expect(html).toContain('proof.pdf');
  });

  it('shows revision history, stale warning and private evidence labels', () => {
    const submission = { ...createFixtureSubmission(), stale: true };
    const state = deliveryReducer(initialState(FIXTURE_PACT_ID, FIXTURE_SELLER), {
      type: 'LOAD_STARTED',
    });
    const ready = deliveryReducer(state, { type: 'LOAD_SUCCEEDED', submission });
    const html = render(ready);
    expect(html).toContain('may be stale');
    expect(html).toContain('Revision #1');
    expect(html).toContain('Revision #2');
    expect(html).toContain('superseded');
    expect(html).toContain('draft');
    expect(html).toContain('Private evidence — authenticated access only');
    // No public evidence anchors are rendered.
    expect(html).not.toContain('href="http');
    expect(html).not.toContain('publicUrl');
    expect(html).toContain('Review and confirm submission');
  });

  it('renders the explicit confirmation dialog and submitted receipt', () => {
    const submission = createFixtureSubmission();
    let state = deliveryReducer(initialState(FIXTURE_PACT_ID, FIXTURE_SELLER), {
      type: 'LOAD_STARTED',
    });
    state = deliveryReducer(state, { type: 'LOAD_SUCCEEDED', submission });
    let html = render(state, { onConfirm: () => undefined });
    expect(html).not.toContain('role="dialog"');

    const draft = submission.revisions[submission.revisions.length - 1];
    state = deliveryReducer(state, { type: 'CONFIRM_OPENED', revisionId: draft.id });
    html = render(state, { onConfirm: () => undefined });
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('Confirm proof of delivery submission');
    expect(html).toContain('cannot be edited');
    expect(html).toContain('Confirm and submit');

    const submitted = createFixtureSubmission({ status: 'submitted' });
    state = deliveryReducer(state, { type: 'CONFIRM_SUCCEEDED', submission: submitted });
    html = render(state);
    expect(html).toContain('Submission confirmed');
    expect(html).toContain('rcpt_fixture_0001');
  });

  it('spreads revision cards into a responsive grid and wraps buttons', () => {
    const submission = createFixtureSubmission();
    const state = deliveryReducer(initialState(FIXTURE_PACT_ID, FIXTURE_SELLER), {
      type: 'LOAD_SUCCEEDED',
      submission,
    });
    const html = render(state);
    expect(html).toContain('minmax(min(240px, 100%), 1fr)');
    expect(html).toContain('flex-wrap:wrap');
  });
});
