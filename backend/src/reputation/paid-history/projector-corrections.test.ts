import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  CorrectionConflictError,
  CorrectionForbiddenError,
  InMemoryPaidHistoryCorrectionStore,
  InMemoryPaidHistoryProjectorStore,
  PaidHistoryCorrectionService,
  redactCorrectionForSubject,
} from './index';

const DUE = '2026-01-10T00:00:00.000Z';
const ON_TIME = '2026-01-09T00:00:00.000Z';
const LATE = '2026-01-11T00:00:00.000Z';
const makeAddress = (name: string) => `G${name.toUpperCase().padEnd(56, 'A')}`;

describe('Paid-history settlement projection (#506) and auditable corrections (#510)', () => {
  test('projects categories separately, applies each final outcome once, and excludes nonqualifying records', async () => {
    const { Keypair } = await import('@stellar/stellar-sdk');
    const store = new InMemoryPaidHistoryProjectorStore();
    const subject = makeAddress('subject');
    const cp1 = makeAddress('cp1');
    const cp2 = makeAddress('cp2');

    // Paid on time
    const r1 = await store.ingestOutcome({
      pactId: 'p-1',
      subject,
      counterparty: cp1,
      settlementType: 'paid',
      dueAt: DUE,
      finalizedAt: ON_TIME,
      paidAmountMinor: 10_000,
      refundAmountMinor: 0,
      evidence: { kind: 'settlement_receipt', verified: true, reference: 'tx-1' },
      txHash: 'tx-1',
    });
    assert.equal(r1.status, 'projected');
    if (r1.status === 'projected') {
      assert.equal(r1.fact.record.category, 'paid');
    }

    // Duplicate identical outcome is ignored idempotently
    const r1Dup = await store.ingestOutcome({
      pactId: 'p-1',
      subject,
      counterparty: cp1,
      settlementType: 'paid',
      dueAt: DUE,
      finalizedAt: ON_TIME,
      paidAmountMinor: 10_000,
      refundAmountMinor: 0,
      evidence: { kind: 'settlement_receipt', verified: true, reference: 'tx-1' },
      txHash: 'tx-1',
    });
    assert.equal(r1Dup.status, 'duplicate_ignored');

    // Conflicting duplicate for same pactId is rejected
    const r1Conflict = await store.ingestOutcome({
      pactId: 'p-1',
      subject,
      counterparty: cp1,
      settlementType: 'paid',
      dueAt: DUE,
      finalizedAt: ON_TIME,
      paidAmountMinor: 99_999,
      refundAmountMinor: 0,
      evidence: { kind: 'settlement_receipt', verified: true, reference: 'tx-1b' },
    });
    assert.equal(r1Conflict.status, 'excluded');
    if (r1Conflict.status === 'excluded') {
      assert.equal(r1Conflict.reason, 'duplicate_conflict');
    }

    // Refunded, split_resolved, legacy kept in separate categories
    const r2 = await store.ingestOutcome({
      pactId: 'p-2',
      subject,
      counterparty: cp2,
      settlementType: 'refunded',
      dueAt: DUE,
      finalizedAt: ON_TIME,
      paidAmountMinor: 5_000,
      refundAmountMinor: 5_000,
      evidence: { kind: 'refund_receipt', verified: true, reference: 'tx-2' },
    });
    assert.equal(r2.status, 'projected');

    const r3 = await store.ingestOutcome({
      pactId: 'p-3',
      subject,
      counterparty: cp2,
      settlementType: 'split_resolved',
      dueAt: DUE,
      finalizedAt: LATE,
      paidAmountMinor: 4_000,
      refundAmountMinor: 1_000,
      evidence: { kind: 'split_resolution', verified: true, reference: 'tx-3' },
    });
    assert.equal(r3.status, 'projected');

    const r4 = await store.ingestOutcome({
      pactId: 'p-4',
      subject,
      counterparty: cp1,
      settlementType: 'legacy',
      dueAt: DUE,
      finalizedAt: ON_TIME,
      paidAmountMinor: 0,
      refundAmountMinor: 0,
      evidence: { kind: 'legacy_attestation', verified: true, reference: 'tx-4' },
      legacyOutcome: 'fulfilled',
    });
    assert.equal(r4.status, 'projected');

    // Nonqualifying: unverified evidence & self-dealing excluded
    const unverified = await store.ingestOutcome({
      pactId: 'p-bad-1',
      subject,
      counterparty: cp1,
      settlementType: 'paid',
      dueAt: DUE,
      finalizedAt: ON_TIME,
      paidAmountMinor: 1_000,
      refundAmountMinor: 0,
      evidence: { kind: 'settlement_receipt', verified: false },
    });
    assert.equal(unverified.status, 'excluded');

    const selfDealing = await store.ingestOutcome({
      pactId: 'p-bad-2',
      subject,
      counterparty: subject,
      settlementType: 'paid',
      dueAt: DUE,
      finalizedAt: ON_TIME,
      paidAmountMinor: 1_000,
      refundAmountMinor: 0,
      evidence: { kind: 'settlement_receipt', verified: true },
    });
    assert.equal(selfDealing.status, 'excluded');

    const facts = await store.getFactsForSubject(subject);
    assert.equal(facts.length, 4);
  });

  test('appends versioned corrections with provenance and rebuilds facts while retaining original settlement refs', async () => {
    const { Keypair } = await import('@stellar/stellar-sdk');
    const projectorStore = new InMemoryPaidHistoryProjectorStore();
    const correctionStore = new InMemoryPaidHistoryCorrectionStore();
    const reviewer = makeAddress('reviewer');
    const nonReviewer = makeAddress('non-reviewer');
    const subject = makeAddress('subject');
    const cp1 = makeAddress('cp1');
    const cp2 = makeAddress('cp2');

    const service = new PaidHistoryCorrectionService({
      projectorStore,
      correctionStore,
      authorizedReviewers: [reviewer],
    });

    await projectorStore.ingestOutcome({
      pactId: 'p-1',
      subject,
      counterparty: cp1,
      settlementType: 'paid',
      dueAt: DUE,
      finalizedAt: LATE, // misprojected as late due to wrong dueAt
      paidAmountMinor: 10_000,
      refundAmountMinor: 0,
      evidence: { kind: 'settlement_receipt', verified: true, reference: 'secret-tx-ref-1' },
      ledgerSequence: 12345,
      txHash: 'soroban-tx-hash-1',
    });
    await projectorStore.ingestOutcome({
      pactId: 'p-2',
      subject,
      counterparty: cp1,
      settlementType: 'paid',
      dueAt: DUE,
      finalizedAt: ON_TIME,
      paidAmountMinor: 10_000,
      refundAmountMinor: 0,
      evidence: { kind: 'settlement_receipt', verified: true, reference: 'secret-tx-ref-2' },
    });
    await projectorStore.ingestOutcome({
      pactId: 'p-3',
      subject,
      counterparty: cp2,
      settlementType: 'paid',
      dueAt: DUE,
      finalizedAt: ON_TIME,
      paidAmountMinor: 10_000,
      refundAmountMinor: 0,
      evidence: { kind: 'settlement_receipt', verified: true, reference: 'secret-tx-ref-3' },
    });

    // Non-reviewer cannot append correction
    await assert.rejects(
      () =>
        service.appendCorrection({
          subject,
          pactId: 'p-1',
          expectedVersion: 0,
          action: 'reclassify',
          reason: 'Fix dueAt grace window',
          reviewerAddress: nonReviewer,
          correctedFields: { category: 'paid', dueAt: '2026-01-12T00:00:00.000Z' },
        }),
      CorrectionForbiddenError,
    );

    // Authorized reviewer appends v1 correction with idempotencyKey
    const c1 = await service.appendCorrection({
      subject,
      pactId: 'p-1',
      expectedVersion: 0,
      action: 'reclassify',
      reason: 'Timezone offset on dueAt caused false late classification',
      reviewerAddress: reviewer,
      ticketRef: 'AUDIT-42',
      idempotencyKey: 'idem-1',
      correctedFields: { category: 'paid', dueAt: '2026-01-12T00:00:00.000Z' },
    });
    assert.equal(c1.version, 1);
    assert.equal(c1.originalSettlementRef.originalCategory, 'late');
    assert.equal(c1.originalSettlementRef.txHash, 'soroban-tx-hash-1');

    // Idempotent retry returns the same correction
    const c1Retry = await service.appendCorrection({
      subject,
      pactId: 'p-1',
      expectedVersion: 0,
      action: 'reclassify',
      reason: 'Timezone offset on dueAt caused false late classification',
      reviewerAddress: reviewer,
      ticketRef: 'AUDIT-42',
      idempotencyKey: 'idem-1',
      correctedFields: { category: 'paid', dueAt: '2026-01-12T00:00:00.000Z' },
    });
    assert.equal(c1Retry.correctionId, c1.correctionId);

    // Stale expectedVersion 0 fails with conflict
    await assert.rejects(
      () =>
        service.appendCorrection({
          subject,
          pactId: 'p-1',
          expectedVersion: 0,
          action: 'exclude',
          reason: 'Concurrent stale edit',
          reviewerAddress: reviewer,
        }),
      CorrectionConflictError,
    );

    // Rebuild derived facts: p-1 is now 'paid' while originalSettlementRef still records 'late'
    const rebuilt = await service.rebuildForSubject(subject);
    assert.equal(rebuilt.summary.eligible, true);
    assert.equal(rebuilt.summary.categories.paid, 3);
    assert.equal(rebuilt.summary.categories.late, 0);

    const p1Fact = rebuilt.facts.find((f) => f.pactId === 'p-1')!;
    assert.equal(p1Fact.effectiveRecord.category, 'paid');
    assert.equal(p1Fact.originalSettlementRef.originalCategory, 'late');
    assert.equal(p1Fact.originalSettlementRef.ledgerSequence, 12345);
    assert.equal(p1Fact.appliedCorrections.length, 1);

    // Base fact in projector store was never mutated
    const baseFact = await projectorStore.getFact(subject, 'p-1');
    assert.equal(baseFact?.record.category, 'late');

    // Redacted audit view hides raw evidenceReference
    const redacted = redactCorrectionForSubject(c1);
    assert.ok(redacted.originalSettlementRef.evidenceReference?.startsWith('sha256:'));
    assert.notEqual(redacted.originalSettlementRef.evidenceReference, 'secret-tx-ref-1');
  });
});
