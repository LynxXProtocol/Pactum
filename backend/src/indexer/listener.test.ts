import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { Pool } from 'pg';
import { FinalityIndexer, LedgerLinkageError, NoCommonAncestorError } from './listener';
import { SorobanLedgerSource } from './rpc-source';
import { InMemoryIndexerStore, PostgresIndexerStore } from './store';
import { LedgerSnapshot, LedgerSource } from './types';

class SimulatedLedgerSource implements LedgerSource {
  private chain = new Map<number, LedgerSnapshot>();

  private latestSequence = 0;

  replaceChain(ledgers: LedgerSnapshot[]): void {
    this.chain = new Map(ledgers.map((ledger) => [ledger.sequence, ledger]));
    this.latestSequence = Math.max(...ledgers.map((ledger) => ledger.sequence));
  }

  async getLatestLedger(): Promise<{ sequence: number }> {
    return { sequence: this.latestSequence };
  }

  async getLedger(sequence: number): Promise<LedgerSnapshot | null> {
    return this.chain.get(sequence) ?? null;
  }
}

function makeChain(prefix: string, length: number, forkFrom?: LedgerSnapshot[]): LedgerSnapshot[] {
  const ledgers = forkFrom ? [...forkFrom] : [];
  for (let sequence = ledgers.length + 1; sequence <= length; sequence += 1) {
    const previousHash = sequence === 1 ? null : ledgers[sequence - 2].hash;
    ledgers.push({
      sequence,
      hash: `${prefix}-${sequence}`,
      previousHash,
      closedAt: new Date(sequence * 1000).toISOString(),
      events: [{ id: `${prefix}-event-${sequence}`, type: 'commitment', payload: { sequence } }],
    });
  }
  return ledgers;
}

test('keeps the newest ledgers out of the active store until finality depth is reached', async () => {
  const source = new SimulatedLedgerSource();
  source.replaceChain(makeChain('main', 6));
  const store = new InMemoryIndexerStore();
  const indexer = new FinalityIndexer({ source, store, finalityDepth: 2 });

  const result = await indexer.sync();

  assert.equal(result.finalizedSequence, 4);
  assert.equal(result.committed, 4);
  assert.deepEqual(await store.getCheckpoint(), { sequence: 4, hash: 'main-4' });
  assert.equal(await store.getLedger(5), null);
});

test('does not commit before the chain reaches the configured finality depth', async () => {
  const source = new SimulatedLedgerSource();
  source.replaceChain(makeChain('main', 2));
  const store = new InMemoryIndexerStore();
  const indexer = new FinalityIndexer({ source, store, finalityDepth: 2 });

  const result = await indexer.sync();

  assert.equal(result.finalizedSequence, 0);
  assert.equal(result.committed, 0);
  assert.equal(result.checkpoint, null);
});

test('limits each sync to the configured maximum batch size', async () => {
  const source = new SimulatedLedgerSource();
  source.replaceChain(makeChain('main', 8));
  const store = new InMemoryIndexerStore();
  const indexer = new FinalityIndexer({
    source,
    store,
    finalityDepth: 1,
    maxBatchSize: 3,
  });

  const result = await indexer.sync();

  assert.equal(result.committed, 3);
  assert.deepEqual(result.checkpoint, { sequence: 3, hash: 'main-3' });
  assert.equal(await store.getLedger(4), null);
});

test('awaits the cache projector immediately after each finalized commit', async () => {
  const source = new SimulatedLedgerSource();
  source.replaceChain(makeChain('main', 2));
  const store = new InMemoryIndexerStore();
  const projected: number[] = [];
  const indexer = new FinalityIndexer({
    source,
    store,
    finalityDepth: 0,
    async onLedgerCommitted(ledger) {
      assert.deepEqual(await store.getCheckpoint(), {
        sequence: ledger.sequence,
        hash: ledger.hash,
      });
      projected.push(ledger.sequence);
    },
  });

  await indexer.sync();
  assert.deepEqual(projected, [1, 2]);
});

test('rolls back to the last common ledger and replays the canonical fork', async () => {
  const source = new SimulatedLedgerSource();
  const mainChain = makeChain('main', 6);
  source.replaceChain(mainChain);
  const store = new InMemoryIndexerStore();
  const indexer = new FinalityIndexer({ source, store, finalityDepth: 1 });

  await indexer.sync();

  const fork = makeChain('fork', 6, mainChain.slice(0, 2));
  source.replaceChain(fork);
  const result = await indexer.sync();

  assert.equal(result.rolledBackFrom, 5);
  assert.equal(result.committed, 3);
  assert.equal((await store.getLedger(2))?.hash, 'main-2');
  assert.deepEqual(await store.getLedger(3), {
    sequence: 3,
    hash: 'fork-3',
    previousHash: 'main-2',
    closedAt: new Date(3000).toISOString(),
    events: [{ id: 'fork-event-3', type: 'commitment', payload: { sequence: 3 } }],
  });
  assert.deepEqual(await store.getCheckpoint(), { sequence: 5, hash: 'fork-5' });
});

test('recovers when a reorganization shortens the canonical chain', async () => {
  const source = new SimulatedLedgerSource();
  const mainChain = makeChain('main', 7);
  source.replaceChain(mainChain);
  const store = new InMemoryIndexerStore();
  const indexer = new FinalityIndexer({
    source,
    store,
    finalityDepth: 1,
    maxRollbackDepth: 5,
  });

  await indexer.sync();
  source.replaceChain(makeChain('fork', 5, mainChain.slice(0, 2)));

  const result = await indexer.sync();

  assert.equal(result.rolledBackFrom, 6);
  assert.equal(result.committed, 2);
  assert.deepEqual(result.checkpoint, { sequence: 4, hash: 'fork-4' });
  assert.equal(await store.getLedger(5), null);
  assert.equal(await store.getLedger(6), null);
});

test('preserves the checkpoint when RPC retention hides every ancestor', async () => {
  const source = new SimulatedLedgerSource();
  source.replaceChain(makeChain('main', 5));
  const store = new InMemoryIndexerStore();
  const indexer = new FinalityIndexer({ source, store, finalityDepth: 0 });
  await indexer.sync();

  const unavailableSource: LedgerSource = {
    async getLatestLedger() {
      return { sequence: 8 };
    },
    async getLedger() {
      return null;
    },
  };
  const unavailableIndexer = new FinalityIndexer({
    source: unavailableSource,
    store,
    finalityDepth: 0,
  });

  await assert.rejects(
    unavailableIndexer.sync(),
    (error: unknown) => error instanceof NoCommonAncestorError,
  );
  assert.deepEqual(await store.getCheckpoint(), { sequence: 5, hash: 'main-5' });
});

test(
  'rolls back and replays the canonical fork in PostgreSQL',
  { skip: !process.env.DATABASE_URL },
  async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const schema = `indexer_test_${process.pid}_${Date.now()}`;

    try {
      const source = new SimulatedLedgerSource();
      const store = new PostgresIndexerStore(pool, { schema });
      await pool.query(`CREATE SCHEMA "${schema}"`);
      const migration = await readFile(
        path.join(process.cwd(), 'src/db/migrations/003_deterministic_indexer.sql'),
        'utf8',
      );
      const client = await pool.connect();
      try {
        await client.query(`SET search_path TO "${schema}"`);
        await client.query(migration);
      } finally {
        client.release();
      }

      const mainChain = makeChain('main', 6);
      source.replaceChain(mainChain);
      const indexer = new FinalityIndexer({ source, store, finalityDepth: 1 });

      await indexer.sync();

      const fork = makeChain('fork', 6, mainChain.slice(0, 2));
      source.replaceChain(fork);
      const result = await indexer.sync();

      assert.equal(result.rolledBackFrom, 5);
      assert.equal(result.committed, 3);
      assert.deepEqual(await store.getLedger(3), {
        sequence: 3,
        hash: 'fork-3',
        previousHash: 'main-2',
        closedAt: new Date(3000).toISOString(),
        events: [{ id: 'fork-event-3', type: 'commitment', payload: { sequence: 3 } }],
      });
      assert.deepEqual(await store.getCheckpoint(), { sequence: 5, hash: 'fork-5' });

      const rows = await pool.query<{ sequence: string; ledger_hash: string }>(
        `SELECT sequence, ledger_hash
         FROM "${schema}"."indexed_ledgers"
         ORDER BY sequence`,
      );
      assert.deepEqual(
        rows.rows.map((row) => [Number(row.sequence), row.ledger_hash]),
        [
          [1, 'main-1'],
          [2, 'main-2'],
          [3, 'fork-3'],
          [4, 'fork-4'],
          [5, 'fork-5'],
        ],
      );
      assert.equal(await store.getLedger(6), null);

      const extendedFork = makeChain('fork', 8, mainChain.slice(0, 2));
      source.replaceChain(extendedFork);
      const competingIndexer = new FinalityIndexer({
        source,
        store: new PostgresIndexerStore(pool, { schema }),
        finalityDepth: 1,
      });
      await Promise.all([indexer.sync(), competingIndexer.sync()]);
      assert.deepEqual(await store.getCheckpoint(), {
        sequence: 7,
        hash: 'fork-7',
      });
    } finally {
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await pool.end();
    }
  },
);

test('rejects a canonical source that breaks the committed parent link', async () => {
  const source = new SimulatedLedgerSource();
  source.replaceChain(makeChain('main', 3));
  const store = new InMemoryIndexerStore();
  const indexer = new FinalityIndexer({ source, store, finalityDepth: 0 });

  await indexer.sync();
  source.replaceChain([
    ...makeChain('main', 1),
    {
      sequence: 2,
      hash: 'broken-2',
      previousHash: 'wrong-parent',
      closedAt: new Date(2000).toISOString(),
      events: [],
    },
    {
      sequence: 3,
      hash: 'broken-3',
      previousHash: 'broken-2',
      closedAt: new Date(3000).toISOString(),
      events: [],
    },
  ]);

  await assert.rejects(indexer.sync(), (error: unknown) => error instanceof LedgerLinkageError);
});

test('scopes getEvents to the deployed contract when configured', async () => {
  const CONTRACT_ID = 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';
  const eventRequests: unknown[] = [];
  const source = new SorobanLedgerSource(
    {
      async getLatestLedger() {
        return { sequence: 2 };
      },
      async getLedgers() {
        return {
          ledgers: [
            {
              sequence: 2,
              hash: 'ledger-2',
              ledgerCloseTime: '1786838402',
              previousHash: 'ledger-1',
            },
          ],
        };
      },
      async getEvents(request) {
        eventRequests.push(request);
        return { events: [], cursor: undefined };
      },
    },
    { contractId: CONTRACT_ID },
  );

  const ledger = await source.getLedger(2);
  assert.ok(ledger);
  assert.deepEqual(eventRequests, [
    {
      filters: [{ type: 'contract', contractIds: [CONTRACT_ID] }],
      startLedger: 2,
      endLedger: 3,
      limit: 100,
    },
  ]);
});

test('reads previous hash from a direct XDR ledger header', async () => {
  const source = new SorobanLedgerSource({
    async getLatestLedger() {
      return { sequence: 2 };
    },
    async getLedgers() {
      return {
        ledgers: [
          {
            sequence: 2,
            hash: 'ledger-2',
            ledgerCloseTime: '1786838402',
            headerXdr: { previousLedgerHash: () => Buffer.from('ledger-1') },
          },
        ],
      };
    },
    async getEvents() {
      return { events: [] };
    },
  });
  const ledger = await source.getLedger(2);
  assert.equal(ledger?.previousHash, Buffer.from('ledger-1').toString('hex'));
});

test('reads the parent hash from SDK 17 ledger header objects', async () => {
  const hash = Buffer.alloc(32, 0x2a);
  const source = new SorobanLedgerSource({
    async getLatestLedger() {
      return { sequence: 2 };
    },
    async getLedgers() {
      return {
        ledgers: [
          {
            sequence: 2,
            hash: 'ledger-2',
            ledgerCloseTime: '1786838402',
            headerXdr: { header: { previousLedgerHash: { toBytes: () => hash } } },
          },
        ],
      };
    },
    async getEvents() {
      return { events: [] };
    },
  });
  assert.equal((await source.getLedger(2))?.previousHash, hash.toString('hex'));
});

test('maps Soroban RPC ledger headers and events into the indexer model', async () => {
  const firstPageEvents = Array.from({ length: 100 }, (_, index) => ({
    id: `event-2-${index}`,
    type: 'contract',
    ledger: 2,
    value: { toXDR: () => `value-xdr-${index}` },
  }));
  const eventRequests: unknown[] = [];
  const source = new SorobanLedgerSource({
    async getLatestLedger() {
      return { sequence: 2 };
    },
    async getLedgers() {
      return {
        ledgers: [
          {
            sequence: 2,
            hash: 'ledger-2',
            ledgerCloseTime: '1786838402',
            headerXdr: {
              header: () => ({
                previousLedgerHash: () => Buffer.from('ledger-1'),
              }),
            },
          },
        ],
      };
    },
    async getEvents(request) {
      eventRequests.push(request);
      if ('startLedger' in request) {
        return { events: firstPageEvents, cursor: 'page-2' };
      }
      return {
        events: [
          {
            id: 'event-2-final',
            type: 'contract',
            ledger: 2,
            value: { toXDR: () => 'value-xdr-final' },
            ignored: undefined,
          },
        ],
        cursor: 'page-2-final',
      };
    },
  });

  const ledger = await source.getLedger(2);
  assert.ok(ledger);
  assert.equal(ledger.events.length, 101);
  assert.deepEqual(ledger.events[ledger.events.length - 1], {
    id: 'event-2-final',
    type: 'contract',
    payload: {
      id: 'event-2-final',
      type: 'contract',
      ledger: 2,
      value: 'value-xdr-final',
    },
  });
  assert.deepEqual(eventRequests, [
    { filters: [], startLedger: 2, endLedger: 3, limit: 100 },
    { filters: [], cursor: 'page-2', limit: 100 },
  ]);
});

test('treats a ledger outside Soroban RPC retention as unavailable', async () => {
  const source = new SorobanLedgerSource({
    async getLatestLedger() {
      return { sequence: 200 };
    },
    async getLedgers() {
      throw Object.assign(
        new Error(
          'start ledger (1) must be between the oldest ledger: 100 and the latest ledger: 200 for this rpc instance',
        ),
        { code: -32600 },
      );
    },
    async getEvents() {
      throw new Error('getEvents should not be called');
    },
  });

  assert.equal(await source.getLedger(1), null);
});

test('reports every committed ledger to the commit hook', async () => {
  const source = new SimulatedLedgerSource();
  source.replaceChain(makeChain('main', 5));
  const store = new InMemoryIndexerStore();
  const committed: number[] = [];
  const indexer = new FinalityIndexer({
    source,
    store,
    finalityDepth: 2,
    onLedgerCommitted: (ledger) => {
      committed.push(ledger.sequence);
    },
  });

  await indexer.sync();

  assert.deepEqual(committed, [1, 2, 3]);
});

test('keeps indexing when the commit hook throws', async () => {
  const source = new SimulatedLedgerSource();
  source.replaceChain(makeChain('main', 4));
  const store = new InMemoryIndexerStore();
  const indexer = new FinalityIndexer({
    source,
    store,
    finalityDepth: 1,
    onLedgerCommitted: async () => {
      throw new Error('cache is down');
    },
  });

  const result = await indexer.sync();

  assert.equal(result.committed, 3);
  assert.deepEqual(await store.getCheckpoint(), { sequence: 3, hash: 'main-3' });
});

test('bounds Soroban RPC ledger calls per sync cycle under backlog quota (PACT-140)', async () => {
  const chain = makeChain('pilot', 120);
  let getLedgerCalls = 0;
  let getLatestCalls = 0;

  const quotaTrackedSource: LedgerSource = {
    async getLatestLedger() {
      getLatestCalls += 1;
      return { sequence: 120 };
    },
    async getLedger(sequence) {
      getLedgerCalls += 1;
      return chain.find((ledger) => ledger.sequence === sequence) ?? null;
    },
  };

  const store = new InMemoryIndexerStore();
  const maxBatchSize = 25;
  const indexer = new FinalityIndexer({
    source: quotaTrackedSource,
    store,
    finalityDepth: 2,
    maxBatchSize,
  });

  const first = await indexer.sync();
  assert.equal(first.committed, maxBatchSize);
  assert.equal(getLatestCalls, 1);
  assert.equal(getLedgerCalls, maxBatchSize, 'RPC ledger calls must not exceed maxBatchSize');
  assert.deepEqual(await store.getCheckpoint(), { sequence: 25, hash: 'pilot-25' });

  // Second sync verifies the checkpoint ledger (1 call) then advances by one bounded batch.
  const second = await indexer.sync();
  assert.equal(second.committed, maxBatchSize);
  assert.equal(getLedgerCalls, maxBatchSize * 2 + 1);
  assert.deepEqual(await store.getCheckpoint(), { sequence: 50, hash: 'pilot-50' });
});

test('degrades gracefully on transient RPC quota failure without corrupting checkpoint (PACT-140)', async () => {
  const chain = makeChain('pilot', 10);
  let failOnSequence = 4;

  const flakySource: LedgerSource = {
    async getLatestLedger() {
      return { sequence: 10 };
    },
    async getLedger(sequence) {
      if (sequence === failOnSequence) {
        throw new Error('HTTP 429 Too Many Requests: RPC quota exceeded');
      }
      return chain.find((ledger) => ledger.sequence === sequence) ?? null;
    },
  };

  const store = new InMemoryIndexerStore();
  const indexer = new FinalityIndexer({
    source: flakySource,
    store,
    finalityDepth: 1,
    maxBatchSize: 10,
  });

  await assert.rejects(() => indexer.sync(), /429 Too Many Requests/);
  // Ledgers 1..3 were committed atomically before sequence 4 failed; checkpoint remains consistent.
  assert.deepEqual(await store.getCheckpoint(), { sequence: 3, hash: 'pilot-3' });

  // Once RPC quota recovers, sync resumes from sequence 4 without duplicate or skipped ledgers.
  failOnSequence = -1;
  const recovered = await indexer.sync();
  assert.equal(recovered.committed, 6);
  assert.deepEqual(await store.getCheckpoint(), { sequence: 9, hash: 'pilot-9' });
});
