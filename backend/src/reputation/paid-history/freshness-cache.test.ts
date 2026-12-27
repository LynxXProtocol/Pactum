import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  CacheInvalidatingPaidHistoryProjectorStore,
  InMemoryPaidHistoryCorrectionStore,
  InMemoryPaidHistoryProjectorStore,
  PAID_HISTORY_CACHE_KEY_PREFIX,
  PaidHistoryCache,
  PaidHistoryCorrectionService,
  PaidHistoryFreshnessResolver,
  PaidHistoryReadModel,
  paidHistoryFreshnessEvidence,
  toPublicPaidHistory,
  evaluatePaidHistory,
  type PaidHistoryFreshnessEvidence,
  type PaidHistoryKeyValueCache,
  type PaidHistorySummarySource,
  type PaidHistoryWatermarkSource,
} from './index';
import type { PaidPactRecord } from './types';

const DUE = '2026-01-10T00:00:00.000Z';
const ON_TIME = '2026-01-09T00:00:00.000Z';
const LATE = '2026-01-11T00:00:00.000Z';

const SUBJECT = `G${'A'.repeat(55)}`;
const CP_B = `G${'B'.repeat(55)}`;
const CP_C = `G${'C'.repeat(55)}`;
const CP_D = `G${'D'.repeat(55)}`;
const REVIEWER = `G${'R'.repeat(55)}`;

class MemoryCache implements PaidHistoryKeyValueCache {
  readonly values = new Map<string, string>();
  deletes = 0;
  failReads = false;
  failWrites = false;
  async get(key: string) {
    if (this.failReads) throw new Error('redis get unavailable');
    return this.values.get(key) ?? null;
  }
  async setex(key: string, _seconds: number, value: string) {
    if (this.failWrites) throw new Error('redis setex unavailable');
    this.values.set(key, value);
    return 'OK';
  }
  async del(key: string) {
    this.deletes += 1;
    return this.values.delete(key) ? 1 : 0;
  }
}

class FixtureWatermark implements PaidHistoryWatermarkSource {
  constructor(private sequence: number | null = 900) {}
  set(sequence: number | null) {
    this.sequence = sequence;
  }
  async getLatestIndexedLedger() {
    return this.sequence;
  }
}

class ThrowingWatermark implements PaidHistoryWatermarkSource {
  async getLatestIndexedLedger(): Promise<number | null> {
    throw new Error('checkpoint table unavailable');
  }
}

function paidRecord(
  pactId: string,
  counterparty: string,
  overrides: Partial<PaidPactRecord> = {},
): PaidPactRecord {
  return {
    pactId,
    subject: SUBJECT,
    counterparty,
    category: 'paid',
    dueAt: DUE,
    finalizedAt: ON_TIME,
    paidAmountMinor: 10_000,
    refundAmountMinor: 0,
    evidence: { kind: 'settlement_receipt', verified: true, reference: `ref-${pactId}` },
    ...overrides,
  };
}

interface Harness {
  redis: MemoryCache;
  watermark: FixtureWatermark;
  projectorStore: CacheInvalidatingPaidHistoryProjectorStore;
  service: PaidHistoryCorrectionService;
  readModel: PaidHistoryReadModel;
  rebuilds: () => number;
}

async function ingest(
  store: CacheInvalidatingPaidHistoryProjectorStore,
  record: PaidPactRecord,
  ledgerSequence?: number,
): Promise<void> {
  const result = await store.ingestOutcome({
    pactId: record.pactId,
    subject: record.subject,
    counterparty: record.counterparty,
    settlementType: record.category === 'late' ? 'paid' : record.category,
    dueAt: record.dueAt,
    finalizedAt: record.finalizedAt,
    paidAmountMinor: record.paidAmountMinor,
    refundAmountMinor: record.refundAmountMinor,
    evidence: record.evidence,
    ...(record.category === 'legacy' ? { legacyOutcome: record.legacyOutcome } : {}),
    ...(ledgerSequence !== undefined ? { ledgerSequence } : {}),
  });
  assert.equal(result.status, 'projected');
}

function harness(): Harness {
  const redis = new MemoryCache();
  const watermark = new FixtureWatermark();
  const cache = new PaidHistoryCache(redis, { ttlSeconds: 60 });
  const inner = new InMemoryPaidHistoryProjectorStore();
  const projectorStore = new CacheInvalidatingPaidHistoryProjectorStore(inner, cache);
  const service = new PaidHistoryCorrectionService({
    projectorStore,
    correctionStore: new InMemoryPaidHistoryCorrectionStore(),
    authorizedReviewers: [REVIEWER],
  });
  let rebuildCount = 0;
  const source: PaidHistorySummarySource = {
    async rebuildForSubject(subject: string) {
      rebuildCount += 1;
      return service.rebuildForSubject(subject);
    },
  };
  const readModel = new PaidHistoryReadModel(
    cache,
    source,
    new PaidHistoryFreshnessResolver(watermark),
  );
  return {
    redis,
    watermark,
    projectorStore,
    service,
    readModel,
    rebuilds: () => rebuildCount,
  };
}

describe('Reputation freshness and cache reconciliation (#458)', () => {
  test('serves the second paid-history read from the versioned cache without rebuilding', async () => {
    const h = harness();
    await ingest(h.projectorStore, paidRecord('p-1', CP_B), 100);
    await ingest(h.projectorStore, paidRecord('p-2', CP_C), 200);
    await ingest(h.projectorStore, paidRecord('p-3', CP_D), 300);

    const first = await h.readModel.read(SUBJECT);
    assert.equal(first.cacheHit, false);
    assert.equal(first.summary.eligible, true);
    assert.equal(first.summary.categories.paid, 3);
    assert.equal(first.freshness.status, 'fresh');
    assert.deepEqual(first.freshness.reasons, []);
    assert.equal(first.freshness.indexedLedgerSequence, 900);

    const second = await h.readModel.read(SUBJECT);
    assert.equal(second.cacheHit, true);
    assert.deepEqual(second.summary, first.summary);
    assert.equal(h.rebuilds(), 1);

    const key = PaidHistoryCache.key(SUBJECT);
    assert.equal(
      key,
      `${PAID_HISTORY_CACHE_KEY_PREFIX}${first.summary.policyVersion}:${SUBJECT}`,
    );
    assert.ok(h.redis.values.has(key));
  });

  test('invalidates after a newly projected final fact so superseded counts are not served', async () => {
    const h = harness();
    await ingest(h.projectorStore, paidRecord('p-1', CP_B), 100);
    await ingest(h.projectorStore, paidRecord('p-2', CP_C), 200);
    await ingest(h.projectorStore, paidRecord('p-3', CP_D), 300);
    await h.readModel.read(SUBJECT);
    assert.equal(h.rebuilds(), 1);

    await ingest(h.projectorStore, paidRecord('p-4', CP_B), 400);
    const after = await h.readModel.read(SUBJECT);
    assert.equal(after.cacheHit, false);
    assert.equal(after.summary.categories.paid, 4);
    assert.equal(h.rebuilds(), 2);

    // Duplicate and excluded replays never invalidate the cache entry.
    const deletesBefore = h.redis.deletes;
    await h.projectorStore.ingestOutcome({
      pactId: 'p-1',
      subject: SUBJECT,
      counterparty: CP_B,
      settlementType: 'paid',
      dueAt: DUE,
      finalizedAt: ON_TIME,
      paidAmountMinor: 10_000,
      refundAmountMinor: 0,
      evidence: { kind: 'settlement_receipt', verified: true, reference: 'ref-p-1' },
      ledgerSequence: 100,
    });
    await h.projectorStore.ingestOutcome({
      pactId: 'p-bad',
      subject: SUBJECT,
      counterparty: SUBJECT,
      settlementType: 'paid',
      dueAt: DUE,
      finalizedAt: ON_TIME,
      paidAmountMinor: 1,
      refundAmountMinor: 0,
      evidence: { kind: 'settlement_receipt', verified: true },
    });
    assert.equal(h.redis.deletes, deletesBefore);
  });

  test('reconciles after an appended correction and keeps the corrected counts across replay', async () => {
    const h = harness();
    await ingest(h.projectorStore, paidRecord('p-1', CP_B, { finalizedAt: LATE }), 100);
    await ingest(h.projectorStore, paidRecord('p-2', CP_C), 200);
    await ingest(h.projectorStore, paidRecord('p-3', CP_D), 300);

    const before = await h.readModel.read(SUBJECT);
    assert.equal(before.summary.categories.late, 1);
    assert.equal(before.summary.categories.paid, 2);

    const correctionInput = {
      subject: SUBJECT,
      pactId: 'p-1',
      expectedVersion: 0,
      action: 'reclassify' as const,
      reason: 'Timezone offset misclassified the on-time payment',
      reviewerAddress: REVIEWER,
      idempotencyKey: 'idem-fresh-1',
      correctedFields: { category: 'paid' as const, dueAt: '2026-01-12T00:00:00.000Z' },
    };
    await h.service.appendCorrection(correctionInput);

    const refreshed = await h.readModel.refresh(SUBJECT);
    assert.equal(refreshed.cacheHit, false);
    assert.equal(refreshed.summary.categories.paid, 3);
    assert.equal(refreshed.summary.categories.late, 0);
    assert.equal(refreshed.summary.eligible, true);

    const cached = await h.readModel.read(SUBJECT);
    assert.equal(cached.cacheHit, true);
    assert.deepEqual(cached.summary.categories, refreshed.summary.categories);

    // Idempotent replay of the same correction never republishes pre-correction counts.
    await h.service.appendCorrection(correctionInput);
    const replayed = await h.readModel.refresh(SUBJECT);
    assert.deepEqual(replayed.summary.categories, refreshed.summary.categories);
    const served = await h.readModel.read(SUBJECT);
    assert.deepEqual(served.summary.categories, refreshed.summary.categories);
  });

  test('treats foreign-version, mismatched-subject, and corrupt-digest entries as misses', async () => {
    const h = harness();
    await ingest(h.projectorStore, paidRecord('p-1', CP_B), 100);
    await ingest(h.projectorStore, paidRecord('p-2', CP_C), 200);
    await ingest(h.projectorStore, paidRecord('p-3', CP_D), 300);
    const current = await h.readModel.read(SUBJECT);
    assert.equal(h.rebuilds(), 1);

    const superseded = evaluatePaidHistory(SUBJECT, [
      paidRecord('p-1', CP_B),
      paidRecord('p-2', CP_C),
    ]);
    const key = PaidHistoryCache.key(SUBJECT);
    const evidence: PaidHistoryFreshnessEvidence = {
      activeFacts: 2,
      unattributedFacts: 0,
      maxFactLedgerSequence: 200,
    };

    // Old policy version: never served under the current versioned key contract.
    h.redis.values.set(key, JSON.stringify({
      policyVersion: 'pact-005.v0',
      subject: SUBJECT,
      digest: PaidHistoryCache.digest(superseded),
      summary: superseded,
      evidence,
    }));
    let read = await h.readModel.read(SUBJECT);
    assert.equal(read.cacheHit, false);
    assert.equal(read.summary.categories.paid, 3);

    // Right version but a subject mismatch inside the payload.
    h.redis.values.set(key, JSON.stringify({
      policyVersion: current.summary.policyVersion,
      subject: CP_B,
      digest: PaidHistoryCache.digest(superseded),
      summary: superseded,
      evidence,
    }));
    read = await h.readModel.read(SUBJECT);
    assert.equal(read.cacheHit, false);
    assert.equal(read.summary.categories.paid, 3);

    // Right version and subject but a digest that does not cover the payload.
    const tamperedSummary = {
      ...superseded,
      qualifying: { ...superseded.qualifying, total: 99 },
    };
    h.redis.values.set(key, JSON.stringify({
      policyVersion: current.summary.policyVersion,
      subject: SUBJECT,
      digest: PaidHistoryCache.digest(superseded),
      summary: tamperedSummary,
      evidence,
    }));
    read = await h.readModel.read(SUBJECT);
    assert.equal(read.cacheHit, false);
    assert.equal(read.summary.categories.paid, 3);
    assert.equal(read.summary.qualifying.total, 3);
    assert.equal(h.rebuilds(), 4);
  });

  test('keeps serving current counts when Redis reads or writes fail', async () => {
    const h = harness();
    await ingest(h.projectorStore, paidRecord('p-1', CP_B), 100);
    await ingest(h.projectorStore, paidRecord('p-2', CP_C), 200);
    await ingest(h.projectorStore, paidRecord('p-3', CP_D), 300);
    await h.readModel.read(SUBJECT);

    const superseded = evaluatePaidHistory(SUBJECT, [
      paidRecord('p-1', CP_B),
      paidRecord('p-2', CP_C),
    ]);
    h.redis.values.set(PaidHistoryCache.key(SUBJECT), JSON.stringify({
      policyVersion: superseded.policyVersion,
      subject: SUBJECT,
      digest: PaidHistoryCache.digest(superseded),
      summary: superseded,
      evidence: {
        activeFacts: 2,
        unattributedFacts: 0,
        maxFactLedgerSequence: 200,
      },
    }));
    assert.ok(superseded.categories.paid < 3);

    h.redis.failReads = true;
    let read = await h.readModel.read(SUBJECT);
    assert.equal(read.cacheHit, false);
    assert.equal(read.summary.categories.paid, 3);

    h.redis.failReads = false;
    h.redis.failWrites = true;
    h.redis.values.delete(PaidHistoryCache.key(SUBJECT));
    read = await h.readModel.read(SUBJECT);
    assert.equal(read.cacheHit, false);
    assert.equal(read.summary.categories.paid, 3);
    assert.equal(read.freshness.status, 'fresh');
  });

  test('exposes stale status whenever the indexer cannot establish freshness', async () => {
    const resolver = new PaidHistoryFreshnessResolver(new FixtureWatermark(900));

    const unavailable = await new PaidHistoryFreshnessResolver(
      new FixtureWatermark(null),
    ).resolve({ activeFacts: 3, unattributedFacts: 0, maxFactLedgerSequence: 300 });
    assert.equal(unavailable.status, 'stale');
    assert.deepEqual(unavailable.reasons, ['indexer_watermark_unavailable']);
    assert.equal(unavailable.indexedLedgerSequence, null);

    const failed = await new PaidHistoryFreshnessResolver(
      new ThrowingWatermark(),
    ).resolve({ activeFacts: 3, unattributedFacts: 0, maxFactLedgerSequence: 300 });
    assert.equal(failed.status, 'stale');
    assert.deepEqual(failed.reasons, ['indexer_watermark_read_failed']);
    assert.equal(failed.indexedLedgerSequence, null);

    const unattributed = await resolver.resolve({
      activeFacts: 3,
      unattributedFacts: 1,
      maxFactLedgerSequence: 300,
    });
    assert.equal(unattributed.status, 'stale');
    assert.deepEqual(unattributed.reasons, ['fact_ledger_unknown']);
    assert.equal(unattributed.indexedLedgerSequence, 900);

    const behind = await resolver.resolve({
      activeFacts: 3,
      unattributedFacts: 0,
      maxFactLedgerSequence: 1000,
    });
    assert.equal(behind.status, 'stale');
    assert.deepEqual(behind.reasons, ['settlement_projection_behind']);

    // The read path degrades to a stale claim rather than failing or hiding it.
    const h = harness();
    await ingest(h.projectorStore, paidRecord('p-1', CP_B));
    await ingest(h.projectorStore, paidRecord('p-2', CP_C));
    await ingest(h.projectorStore, paidRecord('p-3', CP_D));
    h.watermark.set(null);
    const read = await h.readModel.read(SUBJECT);
    assert.equal(read.summary.categories.paid, 3);
    assert.equal(read.freshness.status, 'stale');
    assert.ok(read.freshness.reasons.includes('indexer_watermark_unavailable'));
  });

  test('derives ledger evidence only from active, ledger-attributed facts', async () => {
    const h = harness();
    await ingest(h.projectorStore, paidRecord('p-1', CP_B, { finalizedAt: LATE }), 100);
    await ingest(h.projectorStore, paidRecord('p-2', CP_C));
    await ingest(h.projectorStore, paidRecord('p-3', CP_D), 500);

    await h.service.appendCorrection({
      subject: SUBJECT,
      pactId: 'p-3',
      expectedVersion: 0,
      action: 'exclude',
      reason: 'Escrow evidence invalidated by audit',
      reviewerAddress: REVIEWER,
    });

    const rebuilt = await h.service.rebuildForSubject(SUBJECT);
    const evidence = paidHistoryFreshnessEvidence(rebuilt.facts);
    assert.equal(evidence.activeFacts, 2);
    assert.equal(evidence.unattributedFacts, 1);
    assert.equal(evidence.maxFactLedgerSequence, 100);

    await h.readModel.read(SUBJECT);
    const cachedPayload = JSON.parse(h.redis.values.get(PaidHistoryCache.key(SUBJECT))!);
    assert.equal(cachedPayload.evidence.unattributedFacts, 1);
    const served = await h.readModel.read(SUBJECT);
    assert.equal(served.cacheHit, true);
    assert.equal(served.freshness.status, 'stale');
    assert.ok(served.freshness.reasons.includes('fact_ledger_unknown'));
    // Public summaries never leak settlement references into cached payloads.
    assert.equal(JSON.stringify(cachedPayload).includes('ref-p-1'), false);
    assert.equal('counterparty' in toPublicPaidHistory(served.summary), false);
  });
});
