import { Pool, PoolClient } from 'pg';
import { ProjectedEscrowRecord, ProjectionSource } from './reconciliation';
import { applyPaymentEventToProjection } from './state-machine';
import {
  CanonicalPaymentEvent,
  PaymentEventConflictError,
  PaymentProjectionRecord,
} from './types';

export interface ApplyPaymentEventResult {
  readonly applied: boolean;
  readonly duplicate: boolean;
  readonly projection: PaymentProjectionRecord;
}

export interface PaymentProjectionStore extends ProjectionSource {
  applyEvent(event: CanonicalPaymentEvent): Promise<ApplyPaymentEventResult>;
  getProjection(pactId: string): Promise<PaymentProjectionRecord | null>;
  hasEvent(eventIdentity: string): Promise<boolean>;
}

interface InMemorySnapshot {
  events: Map<string, string>;
  projections: Map<string, PaymentProjectionRecord>;
}

/**
 * Concurrency-safe in-memory store for payment projections and event identities.
 * Supports snapshot/restore for atomic rollback in unit and recovery tests.
 */
export class InMemoryPaymentProjectionStore implements PaymentProjectionStore {
  private events = new Map<string, string>();
  private projections = new Map<string, PaymentProjectionRecord>();
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly now: () => string = () => new Date().toISOString()) {}

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  snapshot(): InMemorySnapshot {
    return {
      events: new Map(this.events),
      projections: new Map(
        [...this.projections.entries()].map(([k, v]) => [k, { ...v }]),
      ),
    };
  }

  restore(snap: InMemorySnapshot): void {
    this.events = new Map(snap.events);
    this.projections = new Map(
      [...snap.projections.entries()].map(([k, v]) => [k, { ...v }]),
    );
  }

  async hasEvent(eventIdentity: string): Promise<boolean> {
    return this.events.has(eventIdentity);
  }

  async getProjection(pactId: string): Promise<PaymentProjectionRecord | null> {
    const record = this.projections.get(pactId);
    return record ? { ...record } : null;
  }

  async listProjected(): Promise<ProjectedEscrowRecord[]> {
    return [...this.projections.values()].map((record) => ({
      pactId: record.pactId,
      status: record.escrowStatus,
      amountStroops: record.amountStroops,
      buyer: record.buyer ?? '',
      seller: record.seller ?? '',
      lastEventLedger: record.lastEventLedger,
    }));
  }

  applyEvent(event: CanonicalPaymentEvent): Promise<ApplyPaymentEventResult> {
    return this.runSerialized(async () => this.applyEventUnsafe(event));
  }

  async applyEventUnsafe(event: CanonicalPaymentEvent): Promise<ApplyPaymentEventResult> {
    const existingDigest = this.events.get(event.eventIdentity);
    if (existingDigest !== undefined) {
      if (existingDigest !== event.payloadDigest) {
        throw new PaymentEventConflictError(
          `Conflicting payload for event identity ${event.eventIdentity}.`,
        );
      }
      const existingProjection = this.projections.get(event.pactId);
      if (!existingProjection) {
        throw new Error(`Missing projection for already-applied event ${event.eventIdentity}`);
      }
      return {
        applied: false,
        duplicate: true,
        projection: { ...existingProjection },
      };
    }

    const current = this.projections.get(event.pactId) ?? null;
    const next = applyPaymentEventToProjection(current, event, this.now());

    this.events.set(event.eventIdentity, event.payloadDigest);
    this.projections.set(event.pactId, next);

    return {
      applied: true,
      duplicate: false,
      projection: { ...next },
    };
  }
}

export interface PostgresPaymentProjectionStoreOptions {
  schema?: string;
}

function quoteIdentifier(identifier: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) {
    throw new Error(`Invalid PostgreSQL schema identifier: ${identifier}`);
  }
  return `"${identifier}"`;
}

interface ProjectionRow {
  pact_id: string;
  payment_state: PaymentProjectionRecord['paymentState'];
  escrow_status: string;
  amount_stroops: string;
  asset_code: string | null;
  asset_issuer: string | null;
  escrow_address: string | null;
  buyer: string | null;
  seller: string | null;
  last_event_identity: string;
  last_event_ledger: string | number;
  last_operation_id: string;
  updated_at: Date | string;
}

function rowToProjection(row: ProjectionRow): PaymentProjectionRecord {
  return {
    pactId: row.pact_id,
    paymentState: row.payment_state,
    escrowStatus: row.escrow_status,
    amountStroops: row.amount_stroops,
    assetCode: row.asset_code,
    assetIssuer: row.asset_issuer,
    escrowAddress: row.escrow_address,
    buyer: row.buyer,
    seller: row.seller,
    lastEventIdentity: row.last_event_identity,
    lastEventLedger: Number(row.last_event_ledger),
    lastOperationId: row.last_operation_id,
    updatedAt:
      row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  };
}

/**
 * PostgreSQL-backed payment projection store.
 *
 * Uniqueness is enforced at the persistence boundary (`pact_payment_events`
 * PRIMARY KEY on `event_identity`). `applyEventInClient` runs inside an
 * existing transaction so projection updates and `indexer_checkpoint`
 * advancement commit or roll back together.
 */
export class PostgresPaymentProjectionStore implements PaymentProjectionStore {
  private readonly eventsTable: string;
  private readonly projectionsTable: string;

  constructor(
    private readonly pool: Pool,
    options: PostgresPaymentProjectionStoreOptions = {},
  ) {
    const schema = quoteIdentifier(options.schema ?? 'public');
    this.eventsTable = `${schema}."pact_payment_events"`;
    this.projectionsTable = `${schema}."pact_payment_projections"`;
  }

  async hasEvent(eventIdentity: string): Promise<boolean> {
    const res = await this.pool.query(
      `SELECT 1 FROM ${this.eventsTable} WHERE event_identity = $1`,
      [eventIdentity],
    );
    return res.rows.length > 0;
  }

  async getProjection(pactId: string): Promise<PaymentProjectionRecord | null> {
    const res = await this.pool.query<ProjectionRow>(
      `SELECT * FROM ${this.projectionsTable} WHERE pact_id = $1`,
      [pactId],
    );
    return res.rows[0] ? rowToProjection(res.rows[0]) : null;
  }

  async listProjected(): Promise<ProjectedEscrowRecord[]> {
    const res = await this.pool.query<ProjectionRow>(
      `SELECT * FROM ${this.projectionsTable} ORDER BY pact_id ASC`,
    );
    return res.rows.map((row) => ({
      pactId: row.pact_id,
      status: row.escrow_status,
      amountStroops: row.amount_stroops,
      buyer: row.buyer ?? '',
      seller: row.seller ?? '',
      lastEventLedger: Number(row.last_event_ledger),
    }));
  }

  async applyEvent(event: CanonicalPaymentEvent): Promise<ApplyPaymentEventResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.applyEventInClient(client, event);
      await client.query('COMMIT');
      return result;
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

  async applyEventInClient(
    client: PoolClient,
    event: CanonicalPaymentEvent,
  ): Promise<ApplyPaymentEventResult> {
    const inserted = await client.query<{ event_identity: string }>(
      `INSERT INTO ${this.eventsTable} (
         event_identity, source, schema_version, pact_id, operation_id,
         event_kind, payload_digest, ledger_sequence, ledger_hash, tx_hash,
         amount_stroops, asset_code, asset_issuer
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (event_identity) DO NOTHING
       RETURNING event_identity`,
      [
        event.eventIdentity,
        event.source,
        event.schemaVersion,
        event.pactId,
        event.operationId,
        event.kind,
        event.payloadDigest,
        event.ledgerSequence,
        event.ledgerHash ?? null,
        event.txHash ?? null,
        event.amountStroops,
        event.asset?.code ?? null,
        event.asset?.issuer ?? null,
      ],
    );

    if (inserted.rows.length === 0) {
      const existingEvent = await client.query<{ payload_digest: string }>(
        `SELECT payload_digest FROM ${this.eventsTable} WHERE event_identity = $1`,
        [event.eventIdentity],
      );
      if (
        existingEvent.rows[0] &&
        existingEvent.rows[0].payload_digest !== event.payloadDigest
      ) {
        throw new PaymentEventConflictError(
          `Conflicting payload for event identity ${event.eventIdentity}.`,
        );
      }

      const existingProjection = await client.query<ProjectionRow>(
        `SELECT * FROM ${this.projectionsTable} WHERE pact_id = $1`,
        [event.pactId],
      );
      if (!existingProjection.rows[0]) {
        throw new Error(`Missing projection for already-applied event ${event.eventIdentity}`);
      }
      return {
        applied: false,
        duplicate: true,
        projection: rowToProjection(existingProjection.rows[0]),
      };
    }

    const currentRes = await client.query<ProjectionRow>(
      `SELECT * FROM ${this.projectionsTable} WHERE pact_id = $1 FOR UPDATE`,
      [event.pactId],
    );
    const current = currentRes.rows[0] ? rowToProjection(currentRes.rows[0]) : null;
    const next = applyPaymentEventToProjection(current, event);

    const upserted = await client.query<ProjectionRow>(
      `INSERT INTO ${this.projectionsTable} (
         pact_id, payment_state, escrow_status, amount_stroops,
         asset_code, asset_issuer, escrow_address, buyer, seller,
         last_event_identity, last_event_ledger, last_operation_id, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (pact_id) DO UPDATE SET
         payment_state = EXCLUDED.payment_state,
         escrow_status = EXCLUDED.escrow_status,
         amount_stroops = EXCLUDED.amount_stroops,
         asset_code = EXCLUDED.asset_code,
         asset_issuer = EXCLUDED.asset_issuer,
         escrow_address = EXCLUDED.escrow_address,
         buyer = EXCLUDED.buyer,
         seller = EXCLUDED.seller,
         last_event_identity = EXCLUDED.last_event_identity,
         last_event_ledger = EXCLUDED.last_event_ledger,
         last_operation_id = EXCLUDED.last_operation_id,
         updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [
        next.pactId,
        next.paymentState,
        next.escrowStatus,
        next.amountStroops,
        next.assetCode,
        next.assetIssuer,
        next.escrowAddress,
        next.buyer,
        next.seller,
        next.lastEventIdentity,
        next.lastEventLedger,
        next.lastOperationId,
        next.updatedAt,
      ],
    );

    return {
      applied: true,
      duplicate: false,
      projection: rowToProjection(upserted.rows[0]),
    };
  }
}
