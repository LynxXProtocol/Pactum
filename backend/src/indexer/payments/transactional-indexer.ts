import { Pool, PoolClient } from 'pg';
import { InMemoryIndexerStore, PostgresIndexerStore } from '../store';
import { IndexerStore, LedgerCheckpoint, LedgerSnapshot } from '../types';
import { decodeCanonicalPaymentEvent, isPaymentProjectionCandidate } from './decoder';
import {
  InMemoryPaymentProjectionStore,
  PostgresPaymentProjectionStore,
} from './store';
import { CanonicalPaymentEvent } from './types';

export interface LedgerPaymentProjectionResult {
  readonly appliedCount: number;
  readonly duplicateCount: number;
  readonly events: CanonicalPaymentEvent[];
}

/**
 * Decodes all payment-projection candidate events in a finalized ledger.
 * Fails closed if any candidate event is malformed, unconfirmed, or has an
 * unsupported version.
 */
export async function decodeLedgerPaymentEvents(
  ledger: LedgerSnapshot,
): Promise<CanonicalPaymentEvent[]> {
  const decoded: CanonicalPaymentEvent[] = [];
  for (const event of ledger.events) {
    if (await isPaymentProjectionCandidate(event)) {
      decoded.push(
        await decodeCanonicalPaymentEvent(event, {
          ledgerSequence: ledger.sequence,
          ledgerHash: ledger.hash,
          confirmed: true,
        }),
      );
    }
  }
  return decoded;
}

/**
 * In-memory `IndexerStore` wrapper that atomically projects payment events
 * and advances the checkpoint under a single serialized lock, rolling back
 * both on any projection or checkpoint failure.
 */
export class TransactionalInMemoryPaymentIndexerStore implements IndexerStore {
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly indexerStore: InMemoryIndexerStore,
    private readonly projectionStore: InMemoryPaymentProjectionStore,
    private readonly options: {
      beforeCommit?: (ledger: LedgerSnapshot, events: CanonicalPaymentEvent[]) => Promise<void>;
    } = {},
  ) {}

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  getCheckpoint(): Promise<LedgerCheckpoint | null> {
    return this.indexerStore.getCheckpoint();
  }

  getLedger(sequence: number): Promise<LedgerSnapshot | null> {
    return this.indexerStore.getLedger(sequence);
  }

  appendLedger(ledger: LedgerSnapshot): Promise<void> {
    return this.runSerialized(async () => {
      const events = await decodeLedgerPaymentEvents(ledger);
      const prevCheckpoint = await this.indexerStore.getCheckpoint();
      const projectionSnap = this.projectionStore.snapshot();

      try {
        for (const event of events) {
          await this.projectionStore.applyEventUnsafe(event);
        }
        if (this.options.beforeCommit) {
          await this.options.beforeCommit(ledger, events);
        }
        await this.indexerStore.appendLedger(ledger);
      } catch (error) {
        this.projectionStore.restore(projectionSnap);
        const currentCheckpoint = await this.indexerStore.getCheckpoint();
        if (currentCheckpoint?.sequence !== prevCheckpoint?.sequence) {
          await this.indexerStore.rollbackTo(prevCheckpoint?.sequence ?? 0);
        }
        throw error;
      }
    });
  }

  rollbackTo(sequence: number): Promise<void> {
    return this.runSerialized(() => this.indexerStore.rollbackTo(sequence));
  }
}

const INDEXER_ADVISORY_LOCK_KEY = 1_347_378_541;

function quoteIdentifier(identifier: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`Invalid PostgreSQL schema identifier: ${identifier}`);
  }
  return `"${identifier}"`;
}

/**
 * PostgreSQL `IndexerStore` that projects confirmed escrow/registry events and
 * advances `indexed_ledgers` + `indexer_checkpoint` inside a single ACID
 * transaction protected by `pg_advisory_xact_lock` and `FOR UPDATE`.
 */
export class TransactionalPostgresPaymentIndexerStore implements IndexerStore {
  private readonly baseStore: PostgresIndexerStore;
  private readonly indexedLedgersTable: string;
  private readonly checkpointTable: string;

  constructor(
    private readonly pool: Pool,
    private readonly projectionStore: PostgresPaymentProjectionStore,
    options: { schema?: string } = {},
  ) {
    this.baseStore = new PostgresIndexerStore(pool, options);
    const schema = quoteIdentifier(options.schema ?? 'public');
    this.indexedLedgersTable = `${schema}."indexed_ledgers"`;
    this.checkpointTable = `${schema}."indexer_checkpoint"`;
  }

  getCheckpoint(): Promise<LedgerCheckpoint | null> {
    return this.baseStore.getCheckpoint();
  }

  getLedger(sequence: number): Promise<LedgerSnapshot | null> {
    return this.baseStore.getLedger(sequence);
  }

  rollbackTo(sequence: number): Promise<void> {
    return this.baseStore.rollbackTo(sequence);
  }

  async appendLedger(ledger: LedgerSnapshot): Promise<void> {
    const events = await decodeLedgerPaymentEvents(ledger);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.appendLedgerInClient(client, ledger, events);
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Surface the primary failure.
      }
      throw error;
    } finally {
      client.release();
    }
  }

  private async appendLedgerInClient(
    client: PoolClient,
    ledger: LedgerSnapshot,
    events: CanonicalPaymentEvent[],
  ): Promise<void> {
    await client.query('SELECT pg_advisory_xact_lock($1)', [INDEXER_ADVISORY_LOCK_KEY]);

    const checkpointRes = await client.query<{ sequence: string; ledger_hash: string }>(
      `SELECT sequence, ledger_hash
       FROM ${this.checkpointTable}
       WHERE singleton = TRUE
       FOR UPDATE`,
    );
    const checkpoint = checkpointRes.rows[0];

    const existing = await client.query<{ ledger_hash: string }>(
      `SELECT ledger_hash FROM ${this.indexedLedgersTable}
       WHERE sequence = $1
       FOR UPDATE`,
      [ledger.sequence],
    );
    if (existing.rows[0] && existing.rows[0].ledger_hash !== ledger.hash) {
      throw new Error(`Ledger ${ledger.sequence} already contains a different hash`);
    }

    if (checkpoint) {
      const checkpointSequence = Number(checkpoint.sequence);
      if (ledger.sequence === checkpointSequence) {
        if (checkpoint.ledger_hash !== ledger.hash) {
          throw new Error(`Checkpoint ${ledger.sequence} already contains a different hash`);
        }
        return;
      }
      if (ledger.sequence !== checkpointSequence + 1) {
        throw new Error(
          `Cannot append ledger ${ledger.sequence} after checkpoint ${checkpointSequence}`,
        );
      }
      if (ledger.previousHash !== checkpoint.ledger_hash) {
        throw new Error(
          `Ledger ${ledger.sequence} links to ${ledger.previousHash}, expected ${checkpoint.ledger_hash}`,
        );
      }
    }

    for (const event of events) {
      await this.projectionStore.applyEventInClient(client, event);
    }

    if (!existing.rows[0]) {
      await client.query(
        `INSERT INTO ${this.indexedLedgersTable}
           (sequence, ledger_hash, previous_hash, closed_at, events)
         VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [
          ledger.sequence,
          ledger.hash,
          ledger.previousHash,
          ledger.closedAt,
          JSON.stringify(ledger.events),
        ],
      );
    }

    await client.query(
      `INSERT INTO ${this.checkpointTable} (singleton, sequence, ledger_hash)
       VALUES (TRUE, $1, $2)
       ON CONFLICT (singleton) DO UPDATE
       SET sequence = EXCLUDED.sequence, ledger_hash = EXCLUDED.ledger_hash`,
      [ledger.sequence, ledger.hash],
    );
  }
}
