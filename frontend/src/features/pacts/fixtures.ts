import type { DeliverySubmission, UploadRevisionInput } from './types';
import type { DeliveryTransport } from './deliveryApi';
import { DeliveryApiError } from './types';

/** Deterministic fixtures for tests, stories and local walkthroughs. */
export const FIXTURE_PACT_ID = 'pact-fixture-1';
export const FIXTURE_SELLER =
  'GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR';
export const FIXTURE_BUYER =
  'GCATS5YOVB6ROX2WUNKGNQ2MP3GMXDMKSG2O4N5CLX3A6W4PZGZZI55U';

export function createFixtureSubmission(options: {
  pactId?: string;
  sellerAddress?: string;
  status?: DeliverySubmission['status'];
  withHistory?: boolean;
} = {}): DeliverySubmission {
  const pactId = options.pactId ?? FIXTURE_PACT_ID;
  const sellerAddress = options.sellerAddress ?? FIXTURE_SELLER;
  const status = options.status ?? 'draft';
  const withHistory = options.withHistory ?? true;
  const baseRevisions: DeliverySubmission['revisions'] = [
    {
      id: 'rev_fixture_0001',
      number: 1,
      createdAt: '2026-12-01T10:00:00.000Z',
      createdBy: sellerAddress,
      note: 'Initial delivery note and signed handover.',
      evidence: {
        evidenceId: 'evd_fixture_0001',
        fileName: 'handover-signed.pdf',
        contentType: 'application/pdf',
        sizeBytes: 482_100,
        sha256: 'a'.repeat(64),
      },
      status: status === 'draft' ? 'draft' : 'submitted',
    },
  ];
  if (withHistory) {
    baseRevisions.unshift({
      id: 'rev_fixture_0000',
      number: 1,
      createdAt: '2026-11-30T09:00:00.000Z',
      createdBy: sellerAddress,
      note: 'Earlier draft replaced after counterparty feedback.',
      evidence: {
        evidenceId: 'evd_fixture_0000',
        fileName: 'draft-delivery.pdf',
        contentType: 'application/pdf',
        sizeBytes: 290_000,
      },
      status: 'superseded',
    });
    // Renumber cleanly so numbers are monotonic.
    baseRevisions[0].number = 1;
    baseRevisions[1].number = 2;
    baseRevisions[1].id = 'rev_fixture_0002';
    baseRevisions[1].evidence.evidenceId = 'evd_fixture_0002';
  }
  const current = baseRevisions[baseRevisions.length - 1];
  return {
    id: 'sub_fixture_0001',
    pactId,
    sellerAddress,
    status,
    revisions: baseRevisions,
    currentRevisionId: current?.id ?? null,
    submittedAt: status === 'submitted' ? '2026-12-02T12:00:00.000Z' : null,
    confirmationReceipt:
      status === 'submitted'
        ? {
            receiptId: 'rcpt_fixture_0001',
            revisionId: current?.id ?? '',
            confirmedAt: '2026-12-02T12:00:00.000Z',
            confirmedBy: sellerAddress,
          }
        : null,
    updatedAt: '2026-12-02T12:00:00.000Z',
    stale: false,
  };
}

export function createEmptyFixtureSubmission(): DeliverySubmission | null {
  return null;
}

/**
 * In-memory transport with deterministic ids. Used by tests and a local
 * walkthrough; it enforces the same private-evidence contract as the HTTP
 * transport (no public links).
 */
export function createFixtureTransport(
  seed: DeliverySubmission | null = createFixtureSubmission(),
  options: { failNextUpload?: boolean; failNextConfirm?: boolean; staleNextLoad?: boolean } = {},
): DeliveryTransport & {
  getSubmission(): DeliverySubmission | null;
  setSubmission(next: DeliverySubmission | null): void;
} {
  let submission = seed ? structuredClone(seed) : null;
  const flags = { ...options };
  let revisionSeq = 10;
  let receiptSeq = 1;

  return {
    getSubmission: () => (submission ? structuredClone(submission) : null),
    setSubmission: (next) => {
      submission = next ? structuredClone(next) : null;
    },
    async fetchSubmission(pactId) {
      if (flags.staleNextLoad) {
        flags.staleNextLoad = false;
        if (submission) {
          submission = { ...submission, stale: true };
        }
      }
      if (!submission || submission.pactId !== pactId) return null;
      return structuredClone(submission);
    },
    async uploadRevision(input: UploadRevisionInput, onProgress) {
      if (flags.failNextUpload) {
        flags.failNextUpload = false;
        throw new DeliveryApiError('NETWORK', 'Upload failed. Check your connection and retry.', {
          retryable: true,
        });
      }
      onProgress(35);
      onProgress(100);
      revisionSeq += 1;
      const number = (submission?.revisions.length ?? 0) + 1;
      const revision = {
        id: `rev_fixture_${String(revisionSeq).padStart(4, '0')}`,
        number,
        createdAt: '2026-12-03T10:00:00.000Z',
        createdBy: input.sellerAddress,
        note: input.note,
        evidence: {
          evidenceId: `evd_fixture_${String(revisionSeq).padStart(4, '0')}`,
          fileName: input.file.name,
          contentType: input.file.type,
          sizeBytes: input.file.size,
        },
        status: 'draft' as const,
      };
      const revisions = (submission?.revisions ?? []).map((r) =>
        r.status === 'draft' ? { ...r, status: 'superseded' as const } : r,
      );
      revisions.push(revision);
      submission = {
        id: submission?.id ?? 'sub_fixture_0001',
        pactId: input.pactId,
        sellerAddress: input.sellerAddress,
        status: 'draft',
        revisions,
        currentRevisionId: revision.id,
        submittedAt: null,
        confirmationReceipt: null,
        updatedAt: revision.createdAt,
        stale: false,
      };
      return structuredClone(submission);
    },
    async confirmSubmission(input) {
      if (!submission || submission.pactId !== input.pactId) {
        throw new DeliveryApiError('NOT_FOUND', 'Proof of delivery was not found.');
      }
      const target = submission.revisions.find((r) => r.id === input.revisionId);
      if (!target) {
        throw new DeliveryApiError('NOT_FOUND', 'Revision was not found.');
      }
      if (target.status !== 'draft') {
        throw new DeliveryApiError('CONFLICT', 'Only a draft revision can be confirmed.', {
          retryable: true,
        });
      }
      if (flags.failNextConfirm) {
        flags.failNextConfirm = false;
        throw new DeliveryApiError('SERVER', 'The server could not confirm the submission.', {
          retryable: true,
        });
      }
      const revisions = submission.revisions.map((r) => ({
        ...r,
        status:
          r.id === target.id ? ('submitted' as const) : r.status === 'draft' ? ('superseded' as const) : r.status,
      }));
      submission = {
        ...submission,
        status: 'submitted',
        revisions,
        currentRevisionId: target.id,
        submittedAt: '2026-12-03T12:00:00.000Z',
        confirmationReceipt: {
          receiptId: `rcpt_fixture_${String(receiptSeq++).padStart(4, '0')}`,
          revisionId: target.id,
          confirmedAt: '2026-12-03T12:00:00.000Z',
          confirmedBy: input.sellerAddress,
        },
        updatedAt: '2026-12-03T12:00:00.000Z',
      };
      return structuredClone(submission);
    },
    async openPrivateEvidence(input) {
      return new Blob([`fixture evidence ${input.evidenceId}`], { type: 'text/plain' });
    },
  };
}
