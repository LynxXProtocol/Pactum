import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  MAX_COUNTED_PACTS_PER_COUNTERPARTY,
  MIN_DISTINCT_COUNTERPARTIES,
  MIN_QUALIFYING_COMPLETED_PACTS,
  PAID_HISTORY_POLICY_VERSION,
  evaluatePaidHistory,
  toPublicPaidHistory,
  type PaidPactRecord,
} from './index';
import {
  CANCELLATIONS_FIXTURE,
  COUNTERPARTY_B,
  COUNTERPARTY_C,
  ELIGIBLE_PAID_FIXTURE,
  SELF_DEALING_FIXTURE,
  SPLIT_RESOLUTION_FIXTURE,
  SUBJECT,
  WORKED_EXAMPLES,
} from './fixtures';

const DUE = '2026-01-10T00:00:00.000Z';
const ON_TIME = '2026-01-09T00:00:00.000Z';
const LATE = '2026-01-11T00:00:00.000Z';

function paidRecord(overrides: Partial<PaidPactRecord> = {}): PaidPactRecord {
  return {
    pactId: 'pact-default',
    subject: SUBJECT,
    counterparty: COUNTERPARTY_B,
    category: 'paid',
    dueAt: DUE,
    finalizedAt: ON_TIME,
    paidAmountMinor: 5_000,
    refundAmountMinor: 0,
    evidence: { kind: 'settlement_receipt', verified: true, reference: 'tx-default' },
    ...overrides,
  };
}

function collectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      keys.add(key);
      collectKeys(item, keys);
    }
  }
  return keys;
}

describe('PACT-005 paid-history policy', () => {
  test('pins the policy version and eligibility thresholds', () => {
    assert.equal(PAID_HISTORY_POLICY_VERSION, 'pact-005.v1');
    assert.equal(MIN_QUALIFYING_COMPLETED_PACTS, 3);
    assert.equal(MIN_DISTINCT_COUNTERPARTIES, 2);
    assert.equal(MAX_COUNTED_PACTS_PER_COUNTERPARTY, 2);
  });

  for (const fixture of WORKED_EXAMPLES) {
    test(`worked example: ${fixture.name}`, () => {
      assert.deepEqual(evaluatePaidHistory(fixture.subject, fixture.records), fixture.expected);
    });

    test(`worked example is order-independent: ${fixture.name}`, () => {
      const reversed = [...fixture.records].reverse();
      const rotated = [...fixture.records.slice(2), ...fixture.records.slice(0, 2)];
      assert.deepEqual(evaluatePaidHistory(fixture.subject, reversed), fixture.expected);
      assert.deepEqual(evaluatePaidHistory(fixture.subject, rotated), fixture.expected);
    });

    test(`worked example public summary leaks no private values: ${fixture.name}`, () => {
      const result = evaluatePaidHistory(fixture.subject, fixture.records);
      const serialized = JSON.stringify(result);
      for (const privateValue of fixture.privateValues) {
        assert.equal(
          serialized.includes(privateValue),
          false,
          `public summary leaked private value ${privateValue}`,
        );
      }
    });
  }

  test('public summary contains only allowlisted keys and allowlisted derived fields', () => {
    const summary = evaluatePaidHistory(SUBJECT, ELIGIBLE_PAID_FIXTURE.records);
    const keys = collectKeys(summary);
    const forbidden = [
      'records',
      'pactId',
      'counterparty',
      'dueAt',
      'finalizedAt',
      'paidAmountMinor',
      'refundAmountMinor',
      'evidence',
      'reference',
      'legacyOutcome',
      'qualityClaim',
      'rating',
    ];
    for (const key of forbidden) {
      assert.equal(keys.has(key), false, `public summary exposed forbidden key ${key}`);
    }
  });

  test('quality claims on a paid record do not change the result', () => {
    const base = evaluatePaidHistory(SUBJECT, ELIGIBLE_PAID_FIXTURE.records);
    const withQuality = ELIGIBLE_PAID_FIXTURE.records.map((record, index) => {
      if (index !== 0) return record;
      return {
        ...record,
        rating: 1,
        qualityClaim: 'poor',
        review: 'subjective text',
      } as PaidPactRecord;
    });
    const result = evaluatePaidHistory(SUBJECT, withQuality);
    assert.deepEqual(result, base);
    assert.equal(JSON.stringify(result).includes('subjective text'), false);
  });

  test('self-dealing records are rejected even when the only issue is identity', () => {
    const self = paidRecord({ pactId: 'pact-self', counterparty: SUBJECT });
    const result = evaluatePaidHistory(SUBJECT, [self]);
    assert.equal(result.eligible, false);
    assert.deepEqual(result.categories, {
      paid: 0,
      late: 0,
      splitResolved: 0,
      refunded: 0,
      disputed: 0,
      cancelled: 0,
      legacy: 0,
    });
    assert.deepEqual(result.diagnostics.rejectionReasons, { self_dealing: 1 });
    assert.equal(result.diagnostics.rejectedRecords, 1);
  });

  test('three paid pacts with one counterparty are capped and fail both thresholds', () => {
    const records = [1, 2, 3].map((n) =>
      paidRecord({
        pactId: `pact-b-${n}`,
        counterparty: COUNTERPARTY_B,
        finalizedAt: `2026-01-0${n}T00:00:00.000Z`,
      }),
    );
    const result = evaluatePaidHistory(SUBJECT, records);
    assert.equal(result.eligible, false);
    assert.deepEqual(result.reasonCodes, [
      'insufficient_qualifying_history',
      'insufficient_distinct_counterparties',
    ]);
    assert.equal(result.qualifying.total, 2);
    assert.equal(result.qualifying.distinctCounterparties, 1);
    assert.equal(result.qualifying.repeatedCounterpartyExcluded, 1);
  });

  test('late completions count toward eligibility but stay in their own category', () => {
    const records = [
      paidRecord({
        pactId: 'pact-late-b',
        counterparty: COUNTERPARTY_B,
        category: 'late',
        finalizedAt: LATE,
        evidence: { kind: 'settlement_receipt', verified: true, reference: 'tx-late-b' },
      }),
      paidRecord({ pactId: 'pact-paid-c', counterparty: COUNTERPARTY_C }),
      paidRecord({ pactId: 'pact-paid-d', counterparty: `G${'D'.repeat(55)}` }),
    ];
    const result = evaluatePaidHistory(SUBJECT, records);
    assert.equal(result.eligible, true);
    assert.equal(result.categories.paid, 2);
    assert.equal(result.categories.late, 1);
    assert.equal(result.qualifying.total, 3);
    assert.equal(result.qualifying.paidOnTime, 2);
    assert.equal(result.qualifying.late, 1);
    assert.equal(result.qualifying.splitResolved, 0);
  });

  test('rejects unverified evidence, wrong evidence kinds, subject mismatches, and bad terms', () => {
    const unverified = paidRecord({
      pactId: 'pact-unverified',
      evidence: { kind: 'settlement_receipt', verified: false },
    });
    const wrongKind = paidRecord({
      pactId: 'pact-wrong-kind',
      evidence: { kind: 'refund_receipt', verified: true },
    });
    const otherSubject = paidRecord({ pactId: 'pact-other', subject: COUNTERPARTY_C });
    const paidAfterDue = paidRecord({ pactId: 'pact-paid-late-date', finalizedAt: LATE });
    const partialRefund = paidRecord({
      pactId: 'pact-partial-refund',
      category: 'refunded',
      paidAmountMinor: 5_000,
      refundAmountMinor: 4_000,
      evidence: { kind: 'refund_receipt', verified: true },
    });
    const invalid = paidRecord({ pactId: 'pact-invalid-amount', paidAmountMinor: 1.5 });

    const result = evaluatePaidHistory(SUBJECT, [
      unverified,
      wrongKind,
      otherSubject,
      paidAfterDue,
      partialRefund,
      invalid,
    ]);

    assert.equal(result.eligible, false);
    assert.equal(result.diagnostics.inputRecords, 6);
    assert.equal(result.diagnostics.acceptedRecords, 0);
    assert.equal(result.diagnostics.rejectedRecords, 6);
    assert.deepEqual(result.diagnostics.rejectionReasons, {
      invalid_record: 1,
      subject_mismatch: 1,
      unverified_evidence: 1,
      evidence_kind_mismatch: 1,
      category_terms_mismatch: 2,
    });
  });

  test('counts an identical duplicate pact once and ignores quality-only differences', () => {
    const original = paidRecord({ pactId: 'pact-dup' });
    const duplicate = { ...original, rating: 5, qualityClaim: 'great' } as PaidPactRecord;
    const result = evaluatePaidHistory(SUBJECT, [original, duplicate]);
    assert.equal(result.diagnostics.inputRecords, 2);
    assert.equal(result.diagnostics.acceptedRecords, 1);
    assert.equal(result.diagnostics.rejectedRecords, 0);
    assert.equal(result.diagnostics.duplicateRecordsIgnored, 1);
    assert.equal(result.categories.paid, 1);
  });

  test('rejects every copy of a conflicting pact ID deterministically', () => {
    const first = paidRecord({ pactId: 'pact-conflict' });
    const second = paidRecord({
      pactId: 'pact-conflict',
      evidence: { kind: 'settlement_receipt', verified: true, reference: 'tx-different' },
    });

    const forward = evaluatePaidHistory(SUBJECT, [first, second]);
    const backward = evaluatePaidHistory(SUBJECT, [second, first]);
    assert.deepEqual(forward, backward);
    assert.equal(forward.diagnostics.acceptedRecords, 0);
    assert.equal(forward.diagnostics.rejectedRecords, 2);
    assert.deepEqual(forward.diagnostics.rejectionReasons, { duplicate_conflict: 2 });
    assert.equal(forward.categories.paid, 0);
  });

  test('normalizes party addresses to upper case', () => {
    const records = ELIGIBLE_PAID_FIXTURE.records.map((record) => ({
      ...record,
      subject: record.subject.toLowerCase(),
      counterparty: record.counterparty.toLowerCase(),
    }));
    assert.deepEqual(
      evaluatePaidHistory(SUBJECT.toLowerCase(), records),
      ELIGIBLE_PAID_FIXTURE.expected,
    );
  });

  test('toPublicPaidHistory strips fields added outside the public contract', () => {
    const summary = evaluatePaidHistory(SUBJECT, ELIGIBLE_PAID_FIXTURE.records);
    const extended = {
      ...summary,
      counterparty: COUNTERPARTY_C,
      notes: 'private agreement text',
      diagnostics: { ...summary.diagnostics, privateError: 'secret' },
    } as unknown as typeof summary;

    const publicSummary = toPublicPaidHistory(extended);
    assert.equal('counterparty' in publicSummary, false);
    assert.equal('notes' in publicSummary, false);
    assert.equal('privateError' in publicSummary.diagnostics, false);
    assert.deepEqual(publicSummary, summary);
  });

  test('cancellations and split fixtures demonstrate the two non-standard closures', () => {
    assert.equal(CANCELLATIONS_FIXTURE.expected.categories.cancelled, 3);
    assert.equal(CANCELLATIONS_FIXTURE.expected.eligible, false);
    assert.equal(SPLIT_RESOLUTION_FIXTURE.expected.categories.splitResolved, 3);
    assert.equal(SPLIT_RESOLUTION_FIXTURE.expected.eligible, true);
    assert.equal(SELF_DEALING_FIXTURE.expected.diagnostics.rejectionReasons.self_dealing, 4);
  });

  test('rejects caller misuse explicitly', () => {
    assert.throws(() => evaluatePaidHistory('   ', []), /non-empty subject/);
    assert.throws(
      () => evaluatePaidHistory(SUBJECT, null as unknown as PaidPactRecord[]),
      /array of records/,
    );
  });
});
