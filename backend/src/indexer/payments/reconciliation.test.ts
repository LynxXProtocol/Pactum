import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ArchivedEscrowEvent,
  CanonicalEscrowRecord,
  EscrowReconciler,
  FixtureArchivalEventSource,
  FixtureCanonicalEscrowSource,
  FixtureProjectionSource,
  InMemoryDiscrepancyStore,
  ProjectedEscrowRecord,
} from './reconciliation';

const BUYER = 'GBUYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const SELLER = 'GSELLERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const FIXED_NOW = () => new Date('2026-12-17T00:00:00.000Z');

function canonical(overrides: Partial<CanonicalEscrowRecord> = {}): CanonicalEscrowRecord {
  return {
    pactId: 'pact-1',
    status: 'funded',
    amountStroops: '10000000',
    buyer: BUYER,
    seller: SELLER,
    updatedAtLedger: 100,
    ...overrides,
  };
}

function projected(overrides: Partial<ProjectedEscrowRecord> = {}): ProjectedEscrowRecord {
  return {
    pactId: 'pact-1',
    status: 'funded',
    amountStroops: '10000000',
    buyer: BUYER,
    seller: SELLER,
    lastEventLedger: 100,
    ...overrides,
  };
}

function reconciler(options: {
  canonicalPacts: CanonicalEscrowRecord[];
  projectedPacts: ProjectedEscrowRecord[];
  archival?: FixtureArchivalEventSource;
  store?: InMemoryDiscrepancyStore;
}): { reconciler: EscrowReconciler; store: InMemoryDiscrepancyStore } {
  const store = options.store ?? new InMemoryDiscrepancyStore();
  return {
    store,
    reconciler: new EscrowReconciler({
      canonical: new FixtureCanonicalEscrowSource(options.canonicalPacts),
      projection: new FixtureProjectionSource(options.projectedPacts),
      archival: options.archival,
      store,
      now: FIXED_NOW,
    }),
  };
}

test('matching projection reconciles clean with no discrepancies', async () => {
  const { reconciler: subject, store } = reconciler({
    canonicalPacts: [canonical()],
    projectedPacts: [projected()],
  });

  const report = await subject.reconcile();

  assert.equal(report.clean, true);
  assert.equal(report.checkedPacts, 1);
  assert.deepEqual(report.discrepancies, []);
  assert.deepEqual(await store.list(), []);
});

test('pact missing from projection is backfilled from the archive', async () => {
  const events: ArchivedEscrowEvent[] = [
    { pactId: 'pact-1', ledgerSequence: 90, type: 'funded', payload: { amount: '10000000' } },
    { pactId: 'pact-1', ledgerSequence: 100, type: 'released', payload: {} },
  ];
  const { reconciler: subject } = reconciler({
    canonicalPacts: [canonical({ status: 'released' })],
    projectedPacts: [],
    archival: new FixtureArchivalEventSource(new Map([['pact-1', events]])),
  });

  const report = await subject.reconcile();

  assert.equal(report.clean, true);
  assert.equal(report.discrepancies.length, 1);
  assert.equal(report.discrepancies[0].kind, 'missing_from_projection');
  assert.equal(report.discrepancies[0].status, 'backfilled');
  assert.equal(report.discrepancies[0].backfilledEventCount, 2);
  assert.deepEqual(report.backfilledEvents, events);
});

test('missing pact beyond archive retention is an explicit unverifiable gap', async () => {
  const { reconciler: subject } = reconciler({
    canonicalPacts: [canonical()],
    projectedPacts: [],
    archival: new FixtureArchivalEventSource(new Map(), new Set(['pact-1'])),
  });

  const report = await subject.reconcile();

  assert.equal(report.clean, false);
  assert.equal(report.discrepancies.length, 1);
  assert.equal(report.discrepancies[0].kind, 'unverifiable_gap');
  assert.equal(report.discrepancies[0].status, 'unverifiable');
  assert.deepEqual(report.discrepancies[0].gap, { fromLedger: 0, toLedger: 100 });
  assert.equal(report.audit[0].action, 'gap_unverifiable');
});

test('without an archival source every missing-event gap is unverifiable', async () => {
  const { reconciler: subject } = reconciler({
    canonicalPacts: [canonical()],
    projectedPacts: [],
  });

  const report = await subject.reconcile();

  assert.equal(report.clean, false);
  assert.equal(report.discrepancies[0].kind, 'unverifiable_gap');
});

test('stale projection behind canonical backfills only the missing range', async () => {
  const events: ArchivedEscrowEvent[] = [
    { pactId: 'pact-1', ledgerSequence: 95, type: 'released', payload: {} },
    { pactId: 'pact-1', ledgerSequence: 50, type: 'funded', payload: {} },
  ];
  const { reconciler: subject } = reconciler({
    canonicalPacts: [canonical({ status: 'released', updatedAtLedger: 95 })],
    projectedPacts: [projected({ status: 'funded', lastEventLedger: 90 })],
    archival: new FixtureArchivalEventSource(new Map([['pact-1', events]])),
  });

  const report = await subject.reconcile();

  assert.equal(report.clean, true);
  assert.equal(report.discrepancies[0].kind, 'field_mismatch');
  assert.deepEqual(report.discrepancies[0].fields, ['status']);
  // Only the event inside (90, 95] is recovered, not already-projected history.
  assert.deepEqual(
    report.backfilledEvents.map((event) => event.ledgerSequence),
    [95],
  );
});

test('contradictory state at the same ledger stays open and untouched', async () => {
  const { reconciler: subject } = reconciler({
    canonicalPacts: [canonical({ amountStroops: '20000000' })],
    projectedPacts: [projected({ amountStroops: '10000000' })],
    archival: new FixtureArchivalEventSource(new Map()),
  });

  const report = await subject.reconcile();

  assert.equal(report.clean, false);
  assert.equal(report.discrepancies[0].kind, 'field_mismatch');
  assert.equal(report.discrepancies[0].status, 'open');
  assert.deepEqual(report.discrepancies[0].fields, ['amountStroops']);
  assert.deepEqual(report.backfilledEvents, []);
});

test('projection absent from canonical is recorded, never auto-deleted', async () => {
  const { reconciler: subject, store } = reconciler({
    canonicalPacts: [],
    projectedPacts: [projected()],
  });

  const report = await subject.reconcile();

  assert.equal(report.clean, false);
  assert.equal(report.discrepancies[0].kind, 'missing_from_canonical');
  assert.equal(report.discrepancies[0].status, 'open');
  assert.equal((await store.list()).length, 1);
});

test('re-running reconciliation is idempotent (deterministic discrepancy ids)', async () => {
  const { reconciler: subject, store } = reconciler({
    canonicalPacts: [canonical({ status: 'released' }), canonical({ pactId: 'pact-2' })],
    projectedPacts: [projected()],
  });

  const first = await subject.reconcile();
  const second = await subject.reconcile();

  assert.deepEqual(
    first.discrepancies.map((d) => d.id),
    second.discrepancies.map((d) => d.id),
  );
  assert.equal((await store.list()).length, first.discrepancies.length);
});

test('audit entries carry no amounts or party addresses', async () => {
  const { reconciler: subject } = reconciler({
    canonicalPacts: [canonical({ amountStroops: '20000000' })],
    projectedPacts: [projected()],
  });

  const report = await subject.reconcile();
  const serialized = JSON.stringify(report.audit);

  assert.equal(serialized.includes('20000000'), false);
  assert.equal(serialized.includes(BUYER), false);
  assert.equal(serialized.includes(SELLER), false);
});
