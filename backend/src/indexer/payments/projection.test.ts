import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuthenticatedSubject } from '../../auth/types';
import { FinalityIndexer } from '../listener';
import { InMemoryIndexerStore } from '../store';
import { LedgerEvent, LedgerSnapshot, LedgerSource } from '../types';
import {
  InMemoryPaymentProjectionStore,
  PaymentEventConflictError,
  PaymentEventDecodeError,
  PaymentProjectionAuthError,
  PaymentProjectionService,
  PaymentTransitionError,
  TransactionalInMemoryPaymentIndexerStore,
  createProjectedPaymentStatusLookup,
  decodeCanonicalPaymentEvent,
  decodeProviderEscrowEvent,
  decodeRegistrySettlementEvent,
  EscrowReconciler,
  type PactParticipantLookup,
} from './index';

const BUYER = 'GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR';
const SELLER = 'GCATS5YOVB6ROX2WUNKGNQ2MP3GMXDMKSG2O4N5CLX3A6W4PZGZZI55U';
const RESOLVER = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const OUTSIDER = 'GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37';
const ESCROW_CONTRACT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';

function makeSubject(primaryAddress: string, linkedAddresses: string[] = []): AuthenticatedSubject {
  return {
    primaryAddress,
    linkedAddresses,
    sessionId: 'session-1',
    issuedAt: 1_700_000_000,
    expiresAt: 1_700_003_600,
  };
}

async function encodeStlmtV1Xdr(params: {
  topicSymbol?: string;
  topicPactId?: bigint;
  topicOpId?: bigint;
  version?: number;
  pactId?: bigint;
  operationId?: bigint;
  kind?: number;
  amount?: bigint;
}): Promise<LedgerEvent> {
  const { nativeToScVal, xdr } = await import('@stellar/stellar-sdk');
  const topicSymbol = params.topicSymbol ?? 'stlmtv1';
  const pactId = params.pactId ?? 101n;
  const opId = params.operationId ?? 1n;

  const valueVec = xdr.ScVal.scvVec([
    nativeToScVal(params.version ?? 1, { type: 'u32' }),
    nativeToScVal(pactId, { type: 'u64' }),
    nativeToScVal(opId, { type: 'u64' }),
    nativeToScVal(params.kind ?? 4, { type: 'u32' }),
    nativeToScVal(params.amount ?? 25_000_000n, { type: 'i128' }),
    nativeToScVal(0, { type: 'u32' }),
    nativeToScVal(0, { type: 'u32' }),
  ]).toXDR('base64');

  return {
    id: `reg-${pactId}-${opId}`,
    type: 'contract',
    payload: {
      topic: [
        nativeToScVal(topicSymbol, { type: 'symbol' }).toXDR('base64'),
        nativeToScVal(params.topicPactId ?? pactId, { type: 'u64' }).toXDR('base64'),
        nativeToScVal(params.topicOpId ?? opId, { type: 'u64' }).toXDR('base64'),
      ],
      value: valueVec,
    },
  };
}

function providerLedgerEvent(overrides: Record<string, unknown> = {}): LedgerEvent {
  return {
    id: String(overrides.eventId ?? 'prov-evt-1'),
    type: 'escrow_provider',
    payload: {
      source: 'provider',
      schemaVersion: 'escrow.v1',
      providerId: 'trustless-work',
      eventId: 'prov-evt-1',
      pactId: '101',
      operationId: 'op-1',
      kind: 'funded',
      confirmed: true,
      amountStroops: '25000000',
      assetCode: 'XLM',
      escrowAddress: ESCROW_CONTRACT,
      buyer: BUYER,
      seller: SELLER,
      txHash: 'a'.repeat(64),
      ...overrides,
    },
  };
}

class InMemoryLedgerSource implements LedgerSource {
  private readonly ledgers = new Map<number, LedgerSnapshot>();
  private latest = 0;

  setLedgers(items: LedgerSnapshot[]): void {
    this.ledgers.clear();
    for (const item of items) {
      this.ledgers.set(item.sequence, item);
      if (item.sequence > this.latest) this.latest = item.sequence;
    }
  }

  async getLatestLedger(): Promise<{ sequence: number }> {
    return { sequence: this.latest };
  }

  async getLedger(sequence: number): Promise<LedgerSnapshot | null> {
    return this.ledgers.get(sequence) ?? null;
  }
}

// ─── 1. Event Decoding ───────────────────────────────────────────────────────

test('decodes a valid approved provider escrow.v1 event', async () => {
  const event = providerLedgerEvent({ kind: 'funded' });
  const decoded = await decodeCanonicalPaymentEvent(event, { ledgerSequence: 10 });

  assert.equal(decoded.source, 'provider');
  assert.equal(decoded.schemaVersion, 'escrow.v1');
  assert.equal(decoded.pactId, '101');
  assert.equal(decoded.operationId, 'op-1');
  assert.equal(decoded.kind, 'funded');
  assert.equal(decoded.amountStroops, '25000000');
  assert.equal(decoded.confirmed, true);
  assert.equal(decoded.eventIdentity, 'provider:trustless-work:escrow.v1:101:op-1:prov-evt-1');
});

test('decodes a valid approved Soroban XDR stlmtv1 registry event', async () => {
  const raw = await encodeStlmtV1Xdr({
    pactId: 101n,
    operationId: 9n,
    kind: 4, // Confirmed
    amount: 25_000_000n,
  });

  const decoded = await decodeRegistrySettlementEvent(raw, { ledgerSequence: 12 });
  assert.equal(decoded.source, 'registry');
  assert.equal(decoded.schemaVersion, 'stlmtv1');
  assert.equal(decoded.pactId, '101');
  assert.equal(decoded.operationId, '9');
  assert.equal(decoded.kind, 'confirmed');
  assert.equal(decoded.amountStroops, '25000000');
  assert.equal(decoded.eventIdentity, 'registry:stlmtv1:101:9:confirmed');
});

test('rejects unsupported event versions for both provider and registry events', async () => {
  assert.throws(
    () =>
      decodeProviderEscrowEvent(
        {
          schemaVersion: 'escrow.v2',
          providerId: 'trustless-work',
          eventId: 'e1',
          pactId: '101',
          operationId: 'op-1',
          kind: 'funded',
          confirmed: true,
          amountStroops: '100',
        },
        { ledgerSequence: 1 },
      ),
    (err: unknown) => err instanceof PaymentEventDecodeError && err.code === 'UNSUPPORTED_EVENT_VERSION',
  );

  const unsupportedRegistry = await encodeStlmtV1Xdr({ topicSymbol: 'stlmtv2' });
  await assert.rejects(
    decodeRegistrySettlementEvent(unsupportedRegistry, { ledgerSequence: 1 }),
    (err: unknown) => err instanceof PaymentEventDecodeError && err.code === 'UNSUPPORTED_EVENT_VERSION',
  );
});

test('rejects unconfirmed events, missing required fields, malformed payloads, and invalid identities/pacts', async () => {
  assert.throws(
    () =>
      decodeProviderEscrowEvent(
        {
          schemaVersion: 'escrow.v1',
          providerId: 'trustless-work',
          eventId: 'e1',
          pactId: '101',
          operationId: 'op-1',
          kind: 'funded',
          confirmed: false,
          amountStroops: '100',
        },
        { ledgerSequence: 1 },
      ),
    (err: unknown) => err instanceof PaymentEventDecodeError && err.code === 'UNCONFIRMED_EVENT',
  );

  assert.throws(
    () =>
      decodeProviderEscrowEvent(
        {
          schemaVersion: 'escrow.v1',
          providerId: 'trustless-work',
          eventId: 'e1',
          pactId: '101',
          operationId: 'op-1',
          kind: 'funded',
          confirmed: true,
          amountStroops: '-50',
        },
        { ledgerSequence: 1 },
      ),
    (err: unknown) => err instanceof PaymentEventDecodeError && err.code === 'MALFORMED_EVENT_PAYLOAD',
  );

  assert.throws(
    () =>
      decodeProviderEscrowEvent(
        {
          schemaVersion: 'escrow.v1',
          providerId: 'trustless-work',
          eventId: 'bad id with spaces',
          pactId: '101',
          operationId: 'op-1',
          kind: 'funded',
          confirmed: true,
          amountStroops: '100',
        },
        { ledgerSequence: 1 },
      ),
    (err: unknown) => err instanceof PaymentEventDecodeError && err.code === 'INVALID_EVENT_IDENTITY',
  );

  assert.throws(
    () =>
      decodeProviderEscrowEvent(
        {
          schemaVersion: 'escrow.v1',
          providerId: 'trustless-work',
          eventId: 'e1',
          pactId: 'INVALID PACT!',
          operationId: 'op-1',
          kind: 'funded',
          confirmed: true,
          amountStroops: '100',
        },
        { ledgerSequence: 1 },
      ),
    (err: unknown) => err instanceof PaymentEventDecodeError && err.code === 'INVALID_PACT_REFERENCE',
  );

  const mismatchedTopicPact = await encodeStlmtV1Xdr({ topicPactId: 101n, pactId: 202n });
  await assert.rejects(
    decodeRegistrySettlementEvent(mismatchedTopicPact, { ledgerSequence: 1 }),
    (err: unknown) => err instanceof PaymentEventDecodeError && err.code === 'INVALID_PACT_REFERENCE',
  );
});

// ─── 2. Authorization & Privacy ──────────────────────────────────────────────

test('enforces service-boundary authorization and keeps unauthorized callers from mutating or reading state', async () => {
  const store = new InMemoryPaymentProjectionStore();
  const pacts: PactParticipantLookup = {
    async getParticipants(pactId) {
      if (pactId !== '101') return null;
      return { id: '101', seller: SELLER, buyer: BUYER, resolver: RESOLVER };
    },
  };
  const service = new PaymentProjectionService(store, pacts);

  // Unauthorized projection caller cannot mutate state.
  await assert.rejects(
    service.projectConfirmedEvent(
      null,
      providerLedgerEvent({ kind: 'funded' }),
      { ledgerSequence: 5 },
    ),
    (err: unknown) => err instanceof PaymentProjectionAuthError && err.code === 'FORBIDDEN',
  );
  assert.equal(await store.getProjection('101'), null);

  // Unknown pact cannot be projected.
  await assert.rejects(
    service.projectConfirmedEvent(
      { role: 'indexer_worker', serviceId: 'worker-1' },
      providerLedgerEvent({ pactId: '999', kind: 'funded' }),
      { ledgerSequence: 5 },
    ),
    (err: unknown) => err instanceof PaymentProjectionAuthError && err.code === 'PACT_NOT_FOUND',
  );

  // Authorized worker projects deployed -> funded state.
  await service.projectConfirmedEvent(
    { role: 'indexer_worker', serviceId: 'worker-1' },
    providerLedgerEvent({ eventId: 'prov-evt-0', operationId: 'op-0', kind: 'deployed' }),
    { ledgerSequence: 4 },
  );
  await service.projectConfirmedEvent(
    { role: 'indexer_worker', serviceId: 'worker-1' },
    providerLedgerEvent({ kind: 'funded' }),
    { ledgerSequence: 5 },
  );

  // Unauthenticated read fails.
  await assert.rejects(
    service.getPaymentStatus(null, '101'),
    (err: unknown) => err instanceof PaymentProjectionAuthError && err.code === 'UNAUTHORIZED',
  );

  // Outsider read fails.
  await assert.rejects(
    service.getPaymentStatus(makeSubject(OUTSIDER), '101'),
    (err: unknown) => err instanceof PaymentProjectionAuthError && err.code === 'FORBIDDEN',
  );

  // Invalid pact reference fails.
  await assert.rejects(
    service.getPaymentStatus(makeSubject(BUYER), 'bad pact!'),
    (err: unknown) => err instanceof PaymentEventDecodeError && err.code === 'INVALID_PACT_REFERENCE',
  );

  // Authorized buyer/seller/resolver succeeds with sanitized view (no private amounts/terms/addresses).
  const view = await service.getPaymentStatus(makeSubject(BUYER), '101');
  assert.ok(view);
  assert.equal(view.paymentState, 'funded');
  assert.equal(view.escrowStatus, 'funded');
  assert.equal('amountStroops' in view, false);
  assert.equal('buyer' in view, false);
  assert.equal('seller' in view, false);
});

// ─── 3. Idempotency & Conflict Detection ─────────────────────────────────────

test('enforces idempotent reprocessing and rejects conflicting payloads with the same event identity', async () => {
  const store = new InMemoryPaymentProjectionStore();
  const deployed = await decodeCanonicalPaymentEvent(
    providerLedgerEvent({ eventId: 'prov-evt-0', operationId: 'op-0', kind: 'deployed' }),
    { ledgerSequence: 9 },
  );
  await store.applyEvent(deployed);

  const funded = await decodeCanonicalPaymentEvent(providerLedgerEvent({ kind: 'funded' }), {
    ledgerSequence: 10,
  });

  const first = await store.applyEvent(funded);
  assert.equal(first.applied, true);
  assert.equal(first.duplicate, false);
  assert.equal(first.projection.paymentState, 'funded');

  // Reprocessing same event is a safe no-op.
  const replay = await store.applyEvent(funded);
  assert.equal(replay.applied, false);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.projection.paymentState, 'funded');

  // Concurrent workers receiving the same event apply it once.
  const released = await decodeCanonicalPaymentEvent(
    providerLedgerEvent({ eventId: 'prov-evt-2', operationId: 'op-2', kind: 'released' }),
    { ledgerSequence: 11 },
  );
  const [w1, w2] = await Promise.all([store.applyEvent(released), store.applyEvent(released)]);
  assert.equal([w1.applied, w2.applied].filter(Boolean).length, 1);
  assert.equal((await store.getProjection('101'))?.paymentState, 'released');

  // Conflicting payload with same identity is rejected.
  const conflicting = await decodeCanonicalPaymentEvent(
    providerLedgerEvent({
      eventId: 'prov-evt-2',
      operationId: 'op-2',
      kind: 'released',
      amountStroops: '99999999',
    }),
    { ledgerSequence: 11 },
  );
  await assert.rejects(
    store.applyEvent(conflicting),
    (err: unknown) => err instanceof PaymentEventConflictError,
  );
});

// ─── 4. Transactional Projection + Checkpoint & Concurrency ──────────────────

test('commits projection and checkpoint together and rolls back both on failure', async () => {
  const source = new InMemoryLedgerSource();
  const baseStore = new InMemoryIndexerStore();
  const projectionStore = new InMemoryPaymentProjectionStore();

  // Case A: Projection failure (invalid transition released -> funded) rolls back checkpoint.
  const txStore = new TransactionalInMemoryPaymentIndexerStore(baseStore, projectionStore);
  const indexer = new FinalityIndexer({ source, store: txStore, finalityDepth: 0 });

  source.setLedgers([
    {
      sequence: 1,
      hash: 'h1',
      previousHash: null,
      closedAt: new Date(1000).toISOString(),
      events: [
        providerLedgerEvent({ eventId: 'e0', operationId: 'op-0', kind: 'deployed' }),
        providerLedgerEvent({ eventId: 'e1', operationId: 'op-1', kind: 'funded' }),
      ],
    },
    {
      sequence: 2,
      hash: 'h2',
      previousHash: 'h1',
      closedAt: new Date(2000).toISOString(),
      events: [providerLedgerEvent({ eventId: 'e2', operationId: 'op-2', kind: 'released' })],
    },
    {
      sequence: 3,
      hash: 'h3',
      previousHash: 'h2',
      closedAt: new Date(3000).toISOString(),
      events: [providerLedgerEvent({ eventId: 'e3', operationId: 'op-3', kind: 'funded' })],
    },
  ]);

  await assert.rejects(indexer.sync(), (err: unknown) => err instanceof PaymentTransitionError);
  assert.deepEqual(await txStore.getCheckpoint(), { sequence: 2, hash: 'h2' });
  assert.equal((await projectionStore.getProjection('101'))?.paymentState, 'released');
  assert.equal(await projectionStore.hasEvent('provider:trustless-work:escrow.v1:101:op-3:e3'), false);

  // Case B: Checkpoint failure rolls back projection.
  const failingBase = new InMemoryIndexerStore();
  const failingProj = new InMemoryPaymentProjectionStore();
  const failingTx = new TransactionalInMemoryPaymentIndexerStore(failingBase, failingProj, {
    async beforeCommit() {
      throw new Error('simulated checkpoint write failure');
    },
  });

  await assert.rejects(
    failingTx.appendLedger({
      sequence: 1,
      hash: 'h1',
      previousHash: null,
      closedAt: new Date(1000).toISOString(),
      events: [providerLedgerEvent({ eventId: 'e1', operationId: 'op-1', kind: 'deployed' })],
    }),
    /simulated checkpoint write failure/,
  );
  assert.equal(await failingTx.getCheckpoint(), null);
  assert.equal(await failingProj.getProjection('101'), null);
});

test('handles concurrent events affecting the same pact without losing transitions', async () => {
  const store = new InMemoryPaymentProjectionStore();
  const deploy = await decodeCanonicalPaymentEvent(
    providerLedgerEvent({ eventId: 'e1', operationId: 'op-1', kind: 'deployed' }),
    { ledgerSequence: 1 },
  );
  const fund = await decodeCanonicalPaymentEvent(
    providerLedgerEvent({ eventId: 'e2', operationId: 'op-2', kind: 'funded' }),
    { ledgerSequence: 2 },
  );
  const release = await decodeCanonicalPaymentEvent(
    providerLedgerEvent({ eventId: 'e3', operationId: 'op-3', kind: 'released' }),
    { ledgerSequence: 3 },
  );

  await Promise.all([
    store.applyEvent(deploy),
    store.applyEvent(fund),
    store.applyEvent(release),
  ]);

  const finalProjection = await store.getProjection('101');
  assert.equal(finalProjection?.paymentState, 'released');
  assert.equal(finalProjection?.lastEventLedger, 3);
});

// ─── 5. Recovery & Replay + Reconciliation / Inbox Compatibility ─────────────

test('recovers from an interrupted attempt and replays from last valid checkpoint without duplication', async () => {
  const source = new InMemoryLedgerSource();
  const baseStore = new InMemoryIndexerStore();
  const projectionStore = new InMemoryPaymentProjectionStore();

  let failOnce = true;
  const txStore = new TransactionalInMemoryPaymentIndexerStore(baseStore, projectionStore, {
    async beforeCommit(ledger) {
      if (ledger.sequence === 2 && failOnce) {
        failOnce = false;
        throw new Error('interrupted mid-sync');
      }
    },
  });

  const l1: LedgerSnapshot = {
    sequence: 1,
    hash: 'h1',
    previousHash: null,
    closedAt: new Date(1000).toISOString(),
    events: [
      providerLedgerEvent({ eventId: 'e0', operationId: 'op-0', kind: 'deployed' }),
      providerLedgerEvent({ eventId: 'e1', operationId: 'op-1', kind: 'funded' }),
    ],
  };
  const l2: LedgerSnapshot = {
    sequence: 2,
    hash: 'h2',
    previousHash: 'h1',
    closedAt: new Date(2000).toISOString(),
    events: [await encodeStlmtV1Xdr({ pactId: 101n, operationId: 2n, kind: 4, amount: 25_000_000n })],
  };
  source.setLedgers([l1, l2]);

  const indexer = new FinalityIndexer({ source, store: txStore, finalityDepth: 0 });
  await assert.rejects(indexer.sync(), /interrupted mid-sync/);
  assert.deepEqual(await txStore.getCheckpoint(), { sequence: 1, hash: 'h1' });
  assert.equal((await projectionStore.getProjection('101'))?.paymentState, 'funded');

  // Restart / retry sync resumes from checkpoint 1 and completes ledger 2.
  const recovered = await indexer.sync();
  assert.equal(recovered.committed, 1);
  assert.deepEqual(recovered.checkpoint, { sequence: 2, hash: 'h2' });
  assert.equal((await projectionStore.getProjection('101'))?.paymentState, 'released');

  // Replaying ledger 1 and 2 events directly is idempotent.
  const lookup = createProjectedPaymentStatusLookup(projectionStore);
  assert.equal(await lookup.getPaymentState('101', 'awaiting_funding'), 'released');

  // Compatible with PACT-074 reconciliation ProjectionSource.
  const reconciler = new EscrowReconciler({
    canonical: {
      async listPacts() {
        return [
          {
            pactId: '101',
            status: 'released',
            amountStroops: '25000000',
            buyer: BUYER,
            seller: SELLER,
            updatedAtLedger: 2,
          },
        ];
      },
    },
    projection: projectionStore,
    store: {
      async upsert() {},
      async list() {
        return [];
      },
    },
  });
  const report = await reconciler.reconcile();
  assert.equal(report.clean, true);
});
