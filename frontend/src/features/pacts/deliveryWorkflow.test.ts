import { describe, it, expect } from 'vitest';
import {
  deliveryReducer,
  initialState,
  isDraftRevision,
  toSelectedFile,
} from './deliveryWorkflow';
import { createFixtureSubmission, createFixtureTransport, FIXTURE_PACT_ID, FIXTURE_SELLER } from './fixtures';
import { DeliveryApiError } from './types';

describe('delivery workflow reducer', () => {
  it('models wallet-disconnected, loading, empty and error states explicitly', () => {
    expect(initialState('1', null)).toEqual({ phase: 'wallet_disconnected', pactId: '1' });
    expect(initialState('1', FIXTURE_SELLER)).toEqual({
      phase: 'loading',
      pactId: '1',
      sellerAddress: FIXTURE_SELLER,
    });

    let state = initialState('1', FIXTURE_SELLER);
    state = deliveryReducer(state, { type: 'LOAD_SUCCEEDED', submission: null });
    expect(state.phase).toBe('ready');
    if (state.phase === 'ready') {
      expect(state.submission).toBeNull();
      expect(state.selectedRevisionId).toBeNull();
    }

    state = initialState('1', FIXTURE_SELLER);
    state = deliveryReducer(state, {
      type: 'LOAD_FAILED',
      error: new DeliveryApiError('SERVER', 'Temporary outage', { retryable: true }),
    });
    expect(state).toMatchObject({
      phase: 'error',
      message: 'Temporary outage',
      code: 'SERVER',
      retryable: true,
    });
  });

  it('keeps the previous submission visible when refresh fails and reports stale snapshots', () => {
    const submission = createFixtureSubmission({ status: 'submitted' });
    let state = deliveryReducer(initialState('1', FIXTURE_SELLER), {
      type: 'LOAD_SUCCEEDED',
      submission,
    });
    state = deliveryReducer(state, { type: 'LOAD_STARTED' });
    expect(state.phase === 'ready' && state.refreshing).toBe(true);
    state = deliveryReducer(state, {
      type: 'LOAD_FAILED',
      error: new DeliveryApiError('NETWORK', 'Offline'),
    });
    expect(state.phase).toBe('ready');
    if (state.phase === 'ready') {
      expect(state.refreshError).toBe('Offline');
      expect(state.submission).not.toBeNull();
    }
    state = deliveryReducer(state, {
      type: 'LOAD_SUCCEEDED',
      submission: { ...submission, stale: true },
    });
    expect(state.phase === 'ready' && state.submission?.stale).toBe(true);
  });

  it('tracks upload progress, failure recovery and revision history selection', () => {
    const submission = createFixtureSubmission();
    let state = deliveryReducer(initialState('1', FIXTURE_SELLER), {
      type: 'LOAD_SUCCEEDED',
      submission,
    });
    const file = toSelectedFile({ name: 'proof.pdf', type: 'application/pdf', size: 100 });
    state = deliveryReducer(state, { type: 'FILE_SELECTED', file });
    state = deliveryReducer(state, { type: 'UPLOAD_STARTED', file });
    state = deliveryReducer(state, { type: 'UPLOAD_PROGRESS', percent: 150 });
    if (state.phase === 'ready') {
      expect(state.upload).toMatchObject({ status: 'uploading', progress: 100 });
    }
    state = deliveryReducer(state, {
      type: 'UPLOAD_FAILED',
      error: new DeliveryApiError('NETWORK', 'Upload failed.', { retryable: true }),
    });
    if (state.phase === 'ready') {
      expect(state.upload).toMatchObject({
        status: 'error',
        message: 'Upload failed.',
        retryable: true,
      });
      expect(state.upload.file?.name).toBe('proof.pdf');
    }

    const updated = createFixtureSubmission();
    updated.revisions.push({
      id: 'rev_new',
      number: 3,
      createdAt: '2026-12-04T00:00:00.000Z',
      createdBy: FIXTURE_SELLER,
      note: 'new',
      evidence: {
        evidenceId: 'evd_fixture_9999',
        fileName: 'proof.pdf',
        contentType: 'application/pdf',
        sizeBytes: 100,
      },
      status: 'draft',
    });
    updated.currentRevisionId = 'rev_new';
    state = deliveryReducer(state, { type: 'UPLOAD_SUCCEEDED', submission: updated });
    if (state.phase === 'ready') {
      expect(state.selectedRevisionId).toBe('rev_new');
      expect(state.notice).toContain('Revision 3');
      expect(isDraftRevision(state.submission, state.selectedRevisionId)).toBe(true);
    }
    state = deliveryReducer(state, { type: 'REVISION_SELECTED', revisionId: 'rev_fixture_0000' });
    if (state.phase === 'ready') {
      expect(state.selectedRevisionId).toBe('rev_fixture_0000');
      expect(isDraftRevision(state.submission, state.selectedRevisionId)).toBe(false);
    }
    state = deliveryReducer(state, { type: 'REVISION_SELECTED', revisionId: 'missing' });
    if (state.phase === 'ready') {
      expect(state.selectedRevisionId).toBe('rev_fixture_0000');
    }
  });

  it('requires explicit confirmation for a draft and reports confirmation outcomes', () => {
    const submission = createFixtureSubmission();
    let state = deliveryReducer(initialState('1', FIXTURE_SELLER), {
      type: 'LOAD_SUCCEEDED',
      submission,
    });
    const draft = submission.revisions[submission.revisions.length - 1];
    state = deliveryReducer(state, { type: 'CONFIRM_OPENED', revisionId: 'rev_fixture_0000' });
    expect(state.phase === 'ready' && state.confirm.status).toBe('idle');
    state = deliveryReducer(state, { type: 'CONFIRM_OPENED', revisionId: draft.id });
    expect(state.phase === 'ready' && state.confirm.status).toBe('dialog');
    state = deliveryReducer(state, { type: 'CONFIRM_CANCELLED' });
    expect(state.phase === 'ready' && state.confirm.status).toBe('idle');

    state = deliveryReducer(state, { type: 'CONFIRM_OPENED', revisionId: draft.id });
    state = deliveryReducer(state, { type: 'CONFIRM_STARTED', revisionId: draft.id });
    state = deliveryReducer(state, {
      type: 'CONFIRM_FAILED',
      error: new DeliveryApiError('SERVER', 'Try again', { retryable: true }),
    });
    if (state.phase === 'ready') {
      expect(state.confirm).toMatchObject({
        status: 'error',
        revisionId: draft.id,
        retryable: true,
      });
      expect(state.submission?.status).toBe('draft');
    }

    const submitted = createFixtureSubmission({ status: 'submitted' });
    state = deliveryReducer(state, { type: 'CONFIRM_SUCCEEDED', submission: submitted });
    if (state.phase === 'ready') {
      expect(state.confirm.status).toBe('confirmed');
      expect(state.confirm.receipt?.receiptId).toBe('rcpt_fixture_0001');
      expect(state.submission?.status).toBe('submitted');
    }
  });
});

describe('delivery workflow recovery with deterministic fixture transport', () => {
  it('uploads with progress, keeps history, fails once and continues to confirmation', async () => {
    const transport = createFixtureTransport(createFixtureSubmission(), {
      failNextUpload: true,
      failNextConfirm: true,
    });
    const progress: number[] = [];
    const input = {
      pactId: FIXTURE_PACT_ID,
      sellerAddress: FIXTURE_SELLER,
      file: {
        name: 'final.pdf',
        type: 'application/pdf',
        size: 12,
        body: new Blob(['final proof']),
      },
      note: 'Final delivery',
      idempotencyKey: 'idem-1',
    };
    await expect(transport.uploadRevision(input, (p) => progress.push(p))).rejects.toMatchObject({
      code: 'NETWORK',
      retryable: true,
    });
    const uploaded = await transport.uploadRevision(input, (p) => progress.push(p));
    expect(progress).toEqual([35, 100]);
    expect(uploaded.revisions).toHaveLength(3);
    expect(uploaded.revisions[0].status).toBe('superseded');
    expect(uploaded.revisions[2]).toMatchObject({ number: 3, status: 'draft' });

    await expect(
      transport.confirmSubmission({
        pactId: FIXTURE_PACT_ID,
        sellerAddress: FIXTURE_SELLER,
        revisionId: uploaded.currentRevisionId!,
        idempotencyKey: 'idem-2',
      }),
    ).rejects.toMatchObject({ code: 'SERVER', retryable: true });

    const confirmed = await transport.confirmSubmission({
      pactId: FIXTURE_PACT_ID,
      sellerAddress: FIXTURE_SELLER,
      revisionId: uploaded.currentRevisionId!,
      idempotencyKey: 'idem-2',
    });
    expect(confirmed.status).toBe('submitted');
    expect(confirmed.confirmationReceipt?.revisionId).toBe(uploaded.currentRevisionId);
    expect(confirmed.revisions.find((r) => r.id === uploaded.currentRevisionId)?.status).toBe(
      'submitted',
    );

    // Confirming a non-draft is rejected instead of silently double-submitting.
    await expect(
      transport.confirmSubmission({
        pactId: FIXTURE_PACT_ID,
        sellerAddress: FIXTURE_SELLER,
        revisionId: uploaded.currentRevisionId!,
        idempotencyKey: 'idem-3',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    const blob = await transport.openPrivateEvidence({
      pactId: FIXTURE_PACT_ID,
      revisionId: uploaded.currentRevisionId!,
      evidenceId: uploaded.revisions[2].evidence.evidenceId,
      sellerAddress: FIXTURE_SELLER,
    });
    expect(await blob.text()).toContain('fixture evidence');
  });

  it('returns an empty submission for a different pact', async () => {
    const transport = createFixtureTransport(createFixtureSubmission());
    await expect(transport.fetchSubmission('other-pact', FIXTURE_SELLER)).resolves.toBeNull();
  });
});
