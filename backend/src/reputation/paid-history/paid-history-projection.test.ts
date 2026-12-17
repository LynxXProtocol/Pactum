/**
 * PACT-119 tests for the abuse-resistant eligibility projection.
 *
 * Covers the three in-scope deliverables that are new on top of the PACT-005 policy:
 * - the uncertainty envelope (reasons + level instead of a universal trust rating);
 * - the deterministic, idempotent, replay-safe projection and store;
 * - the collusion fixtures proving cheap history cannot inflate eligible counts.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  MAX_COUNTED_PACTS_PER_COUNTERPARTY,
  MIN_DISTINCT_COUNTERPARTIES,
  MIN_QUALIFYING_COMPLETED_PACTS,
  PAID_HISTORY_UNCERTAINTY_FACTOR_ORDER,
  PaidHistoryProjectionError,
  PaidHistoryProjector,
  InMemoryPaidHistoryProjectionStore,
  InMemoryPaidPactRecordRepository,
  computePaidHistoryUncertainty,
  evaluatePaidHistory,
  projectPaidHistory,
  type PaidHistoryProjection,
  type PaidHistoryProjectionStore,
  type PaidHistoryWriteOutcome,
  type PaidPactRecord,
  type PaidPactRecordRepository,
  type StoredPaidHistoryProjection,
} from './index';
import { SUBJECT } from './fixtures';
import {
  COLLUSION_FIXTURES,
  COLLUSION_SUBJECT,
  buildClosedRing,
} from './collusion.fixtures';

const DUE = '2026-01-10T00:00:00.000Z';
const ON_TIME = '2026-01-09T00:00:00.000Z';

const clockA = (): Date => new Date('2026-02-01T00:00:00.000Z');
const clockB = (): Date => new Date('2026-03-15T12:30:00.000Z');

const cp = (letter: string): string => `G${letter.repeat(55)}`;

function paid(pactId: string, counterparty: string, finalizedAt = ON_TIME): PaidPactRecord {
  return {
    pactId,
    subject: SUBJECT,
    counterparty,
    category: 'paid',
    dueAt: DUE,
    finalizedAt,
    paidAmountMinor: 1_000,
    refundAmountMinor: 0,
    evidence: { kind: 'settlement_receipt', verified: true, reference: `tx-${pactId}` },
  };
}

/** Four qualifying pacts across four distinct counterparties: eligible with margin. */
const MARGIN_RECORDS: PaidPactRecord[] = [cp('B'), cp('C'), cp('D'), cp('E')].map((address, i) =>
  paid(`margin-${i}`, address),
);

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

class CountingRepository implements PaidPactRecordRepository {
  reads = 0;

  constructor(
    private readonly records: readonly PaidPactRecord[],
    private readonly delayMs = 0,
  ) {}

  async listFinalRecords(): Promise<readonly PaidPactRecord[]> {
    this.reads += 1;
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    return this.records;
  }
}

class FailingRepository implements PaidPactRecordRepository {
  async listFinalRecords(): Promise<readonly PaidPactRecord[]> {
    throw new Error('settlement reader unavailable');
  }
}

class FlakyStore implements PaidHistoryProjectionStore {
  failing = true;
  private readonly inner = new InMemoryPaidHistoryProjectionStore();

  async save(projection: PaidHistoryProjection): Promise<PaidHistoryWriteOutcome> {
    if (this.failing) throw new Error('projection store unavailable');
    return this.inner.save(projection);
  }

  async get(subject: string): Promise<StoredPaidHistoryProjection | null> {
    return this.inner.get(subject);
  }
}

describe('PACT-119 uncertainty envelope', () => {
  test('no accepted history is high uncertainty and reports the missing distance', () => {
    const result = evaluatePaidHistory(SUBJECT, []);
    const uncertainty = computePaidHistoryUncertainty(result);
    assert.equal(uncertainty.level, 'high');
    assert.deepEqual(uncertainty.factors, [
      'no_verified_history',
      'ineligible',
      'identity_diversity_unverified',
    ]);
    assert.equal(uncertainty.qualifyingCompletionsNeeded, MIN_QUALIFYING_COMPLETED_PACTS);
    assert.equal(uncertainty.distinctCounterpartiesNeeded, MIN_DISTINCT_COUNTERPARTIES);
    assert.equal(uncertainty.countedExcludedByCap, 0);
  });

  test('ineligible with some accepted history is moderate and reports the distance', () => {
    const result = evaluatePaidHistory(SUBJECT, [paid('one', cp('B'))]);
    const uncertainty = computePaidHistoryUncertainty(result);
    assert.equal(uncertainty.level, 'moderate');
    assert.deepEqual(uncertainty.factors, ['ineligible', 'identity_diversity_unverified']);
    assert.equal(uncertainty.qualifyingCompletionsNeeded, MIN_QUALIFYING_COMPLETED_PACTS - 1);
    assert.equal(uncertainty.distinctCounterpartiesNeeded, MIN_DISTINCT_COUNTERPARTIES - 1);
  });

  test('eligible exactly at both thresholds is moderate, not certain', () => {
    const records = [paid('t1', cp('B')), paid('t2', cp('B')), paid('t3', cp('C'))];
    const result = evaluatePaidHistory(SUBJECT, records);
    assert.equal(result.eligible, true);
    const uncertainty = computePaidHistoryUncertainty(result);
    assert.equal(uncertainty.level, 'moderate');
    assert.deepEqual(uncertainty.factors, [
      'at_completion_threshold',
      'at_counterparty_threshold',
      'identity_diversity_unverified',
    ]);
    assert.equal(uncertainty.qualifyingCompletionsNeeded, 0);
    assert.equal(uncertainty.distinctCounterpartiesNeeded, 0);
  });

  test('eligible with margin and no shaping factors is the low floor, never "certain"', () => {
    const result = evaluatePaidHistory(SUBJECT, MARGIN_RECORDS);
    assert.equal(result.eligible, true);
    const uncertainty = computePaidHistoryUncertainty(result);
    assert.equal(uncertainty.level, 'low');
    assert.deepEqual(uncertainty.factors, ['identity_diversity_unverified']);
    assert.equal(uncertainty.qualifyingCompletionsNeeded, 0);
    assert.equal(uncertainty.distinctCounterpartiesNeeded, 0);
    assert.equal(uncertainty.countedExcludedByCap, 0);
  });

  test('per-counterparty cap exclusions are surfaced as a factor and a count', () => {
    const records = [
      paid('cap-b-1', cp('B')),
      paid('cap-b-2', cp('B')),
      paid('cap-b-3', cp('B')),
      paid('cap-c', cp('C')),
    ];
    const result = evaluatePaidHistory(SUBJECT, records);
    assert.equal(result.qualifying.repeatedCounterpartyExcluded, 1);
    const uncertainty = computePaidHistoryUncertainty(result);
    assert.equal(uncertainty.level, 'moderate');
    assert.equal(uncertainty.countedExcludedByCap, 1);
    assert.ok(uncertainty.factors.includes('counterparty_cap_applied'));
  });

  test('rejections shape uncertainty even when the subject stays eligible', () => {
    const result = evaluatePaidHistory(SUBJECT, [...MARGIN_RECORDS, paid('self', SUBJECT)]);
    assert.equal(result.eligible, true);
    assert.equal(result.diagnostics.rejectedRecords, 1);
    const uncertainty = computePaidHistoryUncertainty(result);
    assert.equal(uncertainty.level, 'moderate');
    assert.deepEqual(uncertainty.factors, [
      'rejected_records_present',
      'identity_diversity_unverified',
    ]);
  });

  test('duplicate conflicts are surfaced distinctly from generic rejections', () => {
    const conflicting: PaidPactRecord = {
      ...paid('conflict', cp('F')),
      evidence: { kind: 'settlement_receipt', verified: true, reference: 'tx-different' },
    };
    const result = evaluatePaidHistory(SUBJECT, [
      ...MARGIN_RECORDS,
      paid('conflict', cp('F')),
      conflicting,
    ]);
    assert.equal(result.eligible, true);
    const uncertainty = computePaidHistoryUncertainty(result);
    assert.equal(uncertainty.level, 'moderate');
    assert.deepEqual(uncertainty.factors, [
      'rejected_records_present',
      'duplicate_conflicts_present',
      'identity_diversity_unverified',
    ]);
  });

  test('factors are always returned in the canonical order', () => {
    const records = [
      paid('o-b-1', cp('B')),
      paid('o-b-2', cp('B')),
      paid('o-b-3', cp('B')),
      paid('o-c', cp('C')),
      paid('o-self', SUBJECT),
    ];
    const uncertainty = computePaidHistoryUncertainty(evaluatePaidHistory(SUBJECT, records));
    const expected = PAID_HISTORY_UNCERTAINTY_FACTOR_ORDER.filter((factor) =>
      uncertainty.factors.includes(factor),
    );
    assert.deepEqual(uncertainty.factors, expected);
    assert.ok(uncertainty.factors.length > 1, 'expected several factors for this case');
  });

  test('every level is one of the documented values and never asserts certainty', () => {
    const cases: PaidPactRecord[][] = [
      [],
      [paid('x', cp('B'))],
      [paid('y1', cp('B')), paid('y2', cp('B')), paid('y3', cp('C'))],
      MARGIN_RECORDS,
    ];
    for (const records of cases) {
      const uncertainty = computePaidHistoryUncertainty(evaluatePaidHistory(SUBJECT, records));
      assert.ok(['high', 'moderate', 'low'].includes(uncertainty.level));
      assert.ok(
        uncertainty.factors.includes('identity_diversity_unverified'),
        'identity diversity can never be proven, so the factor is always present',
      );
    }
  });
});

describe('PACT-119 projection determinism', () => {
  test('digest is deterministic, order-independent, and independent of projectedAt', () => {
    const forward = projectPaidHistory(SUBJECT, MARGIN_RECORDS, { now: clockA });
    const reversed = projectPaidHistory(SUBJECT, [...MARGIN_RECORDS].reverse(), { now: clockA });
    const later = projectPaidHistory(SUBJECT, MARGIN_RECORDS, { now: clockB });

    assert.match(forward.digest, /^[0-9a-f]{64}$/);
    assert.equal(forward.digest, reversed.digest);
    assert.equal(forward.digest, later.digest);
    assert.notEqual(forward.projectedAt, later.projectedAt);
    assert.equal(forward.projectedAt, clockA().toISOString());
  });

  test('digest changes when the eligibility content changes', () => {
    const base = projectPaidHistory(SUBJECT, MARGIN_RECORDS);
    const fewer = projectPaidHistory(SUBJECT, MARGIN_RECORDS.slice(0, 3));
    assert.notEqual(base.digest, fewer.digest);
  });

  test('projection carries both policy and projection versions plus the envelope', () => {
    const projection = projectPaidHistory(SUBJECT, MARGIN_RECORDS, { now: clockA });
    assert.equal(projection.policyVersion, 'pact-005.v1');
    assert.equal(projection.projectionVersion, 'pact-119.v1');
    assert.equal(projection.subject, SUBJECT);
    assert.equal(projection.eligible, true);
    assert.equal(projection.uncertainty.level, 'low');
  });

  test('projection exposes no private pact data', () => {
    const projection = projectPaidHistory(SUBJECT, MARGIN_RECORDS, { now: clockA });
    const keys = collectKeys(projection);
    for (const forbidden of [
      'records',
      'pactId',
      'counterparty',
      'dueAt',
      'finalizedAt',
      'paidAmountMinor',
      'refundAmountMinor',
      'evidence',
      'reference',
      'rating',
      'qualityClaim',
    ]) {
      assert.equal(keys.has(forbidden), false, `projection exposed forbidden key ${forbidden}`);
    }

    const serialized = JSON.stringify(projection);
    for (const record of MARGIN_RECORDS) {
      assert.equal(serialized.includes(record.pactId), false);
      assert.equal(serialized.includes(record.counterparty), false);
      assert.equal(serialized.includes(record.evidence.reference as string), false);
    }
  });

  test('projection rejects caller misuse explicitly', () => {
    assert.throws(() => projectPaidHistory('   ', []), /non-empty subject/);
  });
});

describe('PACT-119 idempotent projection store', () => {
  test('write outcomes distinguish created, unchanged, and updated with monotonic revisions', async () => {
    const store = new InMemoryPaidHistoryProjectionStore();

    const first = projectPaidHistory(SUBJECT, MARGIN_RECORDS, { now: clockA });
    assert.equal(await store.save(first), 'created');
    assert.equal(store.revisionOf(SUBJECT), 1);

    const replay = projectPaidHistory(SUBJECT, MARGIN_RECORDS, { now: clockB });
    assert.equal(replay.digest, first.digest);
    assert.equal(await store.save(replay), 'unchanged');
    assert.equal(store.revisionOf(SUBJECT), 1, 'unchanged replay must not advance the revision');

    const changed = projectPaidHistory(SUBJECT, MARGIN_RECORDS.slice(0, 3), { now: clockB });
    assert.equal(await store.save(changed), 'updated');
    assert.equal(store.revisionOf(SUBJECT), 2);

    const stored = await store.get(SUBJECT);
    assert.equal(stored?.revision, 2);
    assert.equal(stored?.projection.digest, changed.digest);
  });

  test('projector re-projection is replay-safe: same digest, stable revision', async () => {
    const repository = new InMemoryPaidPactRecordRepository(MARGIN_RECORDS);
    const store = new InMemoryPaidHistoryProjectionStore();
    const projector = new PaidHistoryProjector(repository, store);

    const firstOutcome = await projector.project(SUBJECT);
    const secondOutcome = await projector.project(SUBJECT);

    assert.equal(firstOutcome.digest, secondOutcome.digest);
    assert.equal(store.revisionOf(SUBJECT), 1);
  });

  test('projector normalizes subject case for reads and writes', async () => {
    const repository = new InMemoryPaidPactRecordRepository(MARGIN_RECORDS);
    const store = new InMemoryPaidHistoryProjectionStore();
    const projector = new PaidHistoryProjector(repository, store);

    const projection = await projector.project(SUBJECT.toLowerCase());
    assert.equal(projection.subject, SUBJECT);
    assert.equal(store.revisionOf(SUBJECT), 1);
  });
});

describe('PACT-119 concurrency and partial failure', () => {
  test('concurrent project calls for one subject share a single repository read', async () => {
    const repository = new CountingRepository(MARGIN_RECORDS, 5);
    const store = new InMemoryPaidHistoryProjectionStore();
    const projector = new PaidHistoryProjector(repository, store);

    const results = await Promise.all(
      Array.from({ length: 5 }, () => projector.project(SUBJECT)),
    );

    assert.equal(repository.reads, 1, 'concurrent calls must dedupe to one read');
    for (const result of results) assert.equal(result.digest, results[0].digest);
    assert.equal(store.revisionOf(SUBJECT), 1);
  });

  test('repository failure is a retryable typed error and writes nothing', async () => {
    const store = new InMemoryPaidHistoryProjectionStore();
    const projector = new PaidHistoryProjector(new FailingRepository(), store);

    await assert.rejects(projector.project(SUBJECT), (error: unknown) => {
      assert.ok(error instanceof PaidHistoryProjectionError);
      assert.equal(error.code, 'repository_unavailable');
      assert.equal(error.retryable, true);
      return true;
    });
    assert.equal(await store.get(SUBJECT), null, 'no partial write on repository failure');
  });

  test('store failure is a retryable typed error and recovers cleanly on retry', async () => {
    const repository = new InMemoryPaidPactRecordRepository(MARGIN_RECORDS);
    const store = new FlakyStore();
    const projector = new PaidHistoryProjector(repository, store);

    await assert.rejects(projector.project(SUBJECT), (error: unknown) => {
      assert.ok(error instanceof PaidHistoryProjectionError);
      assert.equal(error.code, 'store_unavailable');
      assert.equal(error.retryable, true);
      return true;
    });

    store.failing = false;
    const recovered = await projector.project(SUBJECT);
    assert.match(recovered.digest, /^[0-9a-f]{64}$/);
  });

  test('getOrProject reuses stored state and projects on demand when empty', async () => {
    const repository = new CountingRepository(MARGIN_RECORDS);
    const store = new InMemoryPaidHistoryProjectionStore();
    const projector = new PaidHistoryProjector(repository, store);

    const onDemand = await projector.getOrProject(SUBJECT);
    assert.equal(onDemand.revision, 1);
    assert.equal(repository.reads, 1);

    const reused = await projector.getOrProject(SUBJECT);
    assert.equal(reused.revision, 1);
    assert.equal(repository.reads, 1, 'stored projection must not trigger another read');
  });

  test('projector rejects an empty subject through a rejected promise', async () => {
    const projector = new PaidHistoryProjector(
      new InMemoryPaidPactRecordRepository(),
      new InMemoryPaidHistoryProjectionStore(),
    );
    await assert.rejects(projector.project('   '), /non-empty subject/);
  });
});

describe('PACT-119 collusion fixtures cannot inflate eligible counts', () => {
  for (const fixture of COLLUSION_FIXTURES) {
    test(`bounded counted completions: ${fixture.name}`, () => {
      const result = evaluatePaidHistory(fixture.subject, fixture.records);
      assert.equal(result.diagnostics.inputRecords, fixture.records.length);
      assert.ok(
        result.qualifying.total <= fixture.maxCountedQualifying,
        `${fixture.name} counted ${result.qualifying.total} > bound ${fixture.maxCountedQualifying}`,
      );
      assert.equal(
        result.qualifying.distinctCounterparties,
        fixture.expectedDistinctCounterparties,
      );
      assert.equal(result.eligible, fixture.expectedEligible);
    });

    test(`projection surfaces residual uncertainty: ${fixture.name}`, () => {
      const projection = projectPaidHistory(fixture.subject, fixture.records, { now: clockA });
      assert.ok(projection.uncertainty.factors.includes('identity_diversity_unverified'));
      assert.equal(
        projection.uncertainty.countedExcludedByCap,
        projection.qualifying.repeatedCounterpartyExcluded,
      );
      assert.ok(projection.qualifying.total <= fixture.maxCountedQualifying);
    });
  }

  test('growing a closed ring scales counted completions at the cap, never beyond it', () => {
    for (const counterparties of [1, 2, 3, 5, 10]) {
      const result = evaluatePaidHistory(COLLUSION_SUBJECT, buildClosedRing(counterparties, 50));
      const bound = counterparties * MAX_COUNTED_PACTS_PER_COUNTERPARTY;
      assert.ok(
        result.qualifying.total <= bound,
        `counted ${result.qualifying.total} exceeded cap bound ${bound}`,
      );
      assert.equal(result.qualifying.total, bound);
      assert.equal(result.qualifying.distinctCounterparties, counterparties);

      const eligibleByRule =
        bound >= MIN_QUALIFYING_COMPLETED_PACTS &&
        counterparties >= MIN_DISTINCT_COUNTERPARTIES;
      assert.equal(result.eligible, eligibleByRule);
    }
  });

  test('a single-counterparty flood is bounded regardless of record count', () => {
    const small = evaluatePaidHistory(COLLUSION_SUBJECT, buildClosedRing(1, 100));
    const large = evaluatePaidHistory(COLLUSION_SUBJECT, buildClosedRing(1, 20_000));

    assert.equal(small.qualifying.total, MAX_COUNTED_PACTS_PER_COUNTERPARTY);
    assert.equal(large.qualifying.total, MAX_COUNTED_PACTS_PER_COUNTERPARTY);
    assert.equal(small.eligible, false);
    assert.equal(large.eligible, false);
    assert.equal(
      large.qualifying.repeatedCounterpartyExcluded,
      20_000 - MAX_COUNTED_PACTS_PER_COUNTERPARTY,
    );
  });
});
