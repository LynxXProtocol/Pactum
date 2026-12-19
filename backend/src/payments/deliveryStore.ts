import type { Pool, PoolClient } from 'pg';
import type { DeliveryApproval, DeliveryRevision } from '@pactum/settlement';

/**
 * Durable delivery history (PACT-079 / #430).
 *
 * The store only persists what `DeliveryLedger` decided. Uniqueness on
 * (pact, revision), (pact, idempotency key) and (pact, approved revision) is
 * the cross-process concurrency guard: a writer that decided on a stale view
 * gets `'conflict'` instead of overwriting, reloads, and lets the ledger decide
 * again. Records hold ids, digests, sizes and timestamps only.
 */

/** Uploaded evidence (PACT-075) linked to a delivery revision. Metadata only. */
export interface DeliveryEvidenceRef {
  readonly evidenceId: string;
  readonly version: number;
  readonly sha256: string;
  readonly contentType: string;
  readonly sizeBytes: number;
}

export interface StoredDeliveryRevision extends DeliveryRevision {
  /** Evidence linked to this revision, sorted by `evidenceId`. Empty for legacy inline evidence. */
  readonly evidence: readonly DeliveryEvidenceRef[];
}

export interface StoredDeliveryHistory {
  readonly pactId: string;
  /** Oldest first. */
  readonly revisions: readonly StoredDeliveryRevision[];
  /** Oldest first. */
  readonly approvals: readonly DeliveryApproval[];
}

export type AppendOutcome = 'inserted' | 'conflict';

export interface DeliveryRevisionStore {
  loadHistory(pactId: string): Promise<StoredDeliveryHistory>;
  /** Appends the next revision. `'conflict'` when the number or key is already taken. */
  appendRevision(revision: StoredDeliveryRevision): Promise<AppendOutcome>;
  /**
   * Appends an approval for the latest revision. `'conflict'` when that revision
   * is already approved or a newer revision exists.
   */
  appendApproval(approval: DeliveryApproval): Promise<AppendOutcome>;
}

function freezeRevision(revision: StoredDeliveryRevision): StoredDeliveryRevision {
  return Object.freeze({
    ...revision,
    evidence: Object.freeze(revision.evidence.map((ref) => Object.freeze({ ...ref }))),
  });
}

export class InMemoryDeliveryRevisionStore implements DeliveryRevisionStore {
  private readonly revisions = new Map<string, StoredDeliveryRevision[]>();
  private readonly approvals = new Map<string, DeliveryApproval[]>();

  async loadHistory(pactId: string): Promise<StoredDeliveryHistory> {
    return {
      pactId,
      revisions: [...(this.revisions.get(pactId) ?? [])],
      approvals: [...(this.approvals.get(pactId) ?? [])],
    };
  }

  async appendRevision(revision: StoredDeliveryRevision): Promise<AppendOutcome> {
    // Check-and-insert runs without an await, so it is atomic in this process.
    const existing = this.revisions.get(revision.pactId) ?? [];
    if (
      revision.revision !== existing.length + 1 ||
      existing.some((entry) => entry.idempotencyKey === revision.idempotencyKey)
    ) {
      return 'conflict';
    }
    this.revisions.set(revision.pactId, [...existing, freezeRevision(revision)]);
    return 'inserted';
  }

  async appendApproval(approval: DeliveryApproval): Promise<AppendOutcome> {
    const revisions = this.revisions.get(approval.pactId) ?? [];
    const existing = this.approvals.get(approval.pactId) ?? [];
    if (
      revisions.length !== approval.revision ||
      existing.some((entry) => entry.revision === approval.revision)
    ) {
      return 'conflict';
    }
    this.approvals.set(approval.pactId, [...existing, Object.freeze({ ...approval })]);
    return 'inserted';
  }
}

type Queryable = Pick<Pool, 'query' | 'connect'>;

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

function isWriteConflict(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === UNIQUE_VIOLATION || code === FOREIGN_KEY_VIOLATION;
}

interface RevisionRow {
  pact_id: string;
  revision: number;
  seller: string;
  content_digest: string;
  evidence_digest: string;
  previous_revision: number | null;
  previous_content_digest: string | null;
  idempotency_key: string;
  submitted_at: string | number;
}

interface EvidenceRow {
  revision: number;
  evidence_id: string;
  evidence_version: number;
  sha256: string;
  content_type: string;
  size_bytes: string | number;
}

interface ApprovalRow {
  pact_id: string;
  revision: number;
  content_digest: string;
  buyer: string;
  approved_at: string | number;
}

/** PostgreSQL store for migration `014_delivery_revisions.sql`. */
export class PostgresDeliveryRevisionStore implements DeliveryRevisionStore {
  constructor(private readonly pool: Queryable) {}

  async loadHistory(pactId: string): Promise<StoredDeliveryHistory> {
    const [revisions, evidence, approvals] = await Promise.all([
      this.pool.query<RevisionRow>(
        `SELECT pact_id, revision, seller, content_digest, evidence_digest, previous_revision,
                previous_content_digest, idempotency_key, submitted_at
           FROM pact_delivery_revisions WHERE pact_id = $1 ORDER BY revision`,
        [pactId],
      ),
      this.pool.query<EvidenceRow>(
        `SELECT revision, evidence_id, evidence_version, sha256, content_type, size_bytes
           FROM pact_delivery_revision_evidence WHERE pact_id = $1 ORDER BY revision, evidence_id`,
        [pactId],
      ),
      this.pool.query<ApprovalRow>(
        `SELECT pact_id, revision, content_digest, buyer, approved_at
           FROM pact_delivery_approvals WHERE pact_id = $1 ORDER BY revision`,
        [pactId],
      ),
    ]);

    const evidenceByRevision = new Map<number, DeliveryEvidenceRef[]>();
    for (const row of evidence.rows) {
      const list = evidenceByRevision.get(row.revision) ?? [];
      list.push({
        evidenceId: row.evidence_id,
        version: row.evidence_version,
        sha256: row.sha256,
        contentType: row.content_type,
        sizeBytes: Number(row.size_bytes),
      });
      evidenceByRevision.set(row.revision, list);
    }

    return {
      pactId,
      revisions: revisions.rows.map((row) =>
        freezeRevision({
          pactId: row.pact_id,
          revision: row.revision,
          seller: row.seller,
          contentDigest: row.content_digest,
          evidenceDigest: row.evidence_digest,
          previousRevision: row.previous_revision,
          previousContentDigest: row.previous_content_digest,
          idempotencyKey: row.idempotency_key,
          submittedAt: Number(row.submitted_at),
          evidence: evidenceByRevision.get(row.revision) ?? [],
        }),
      ),
      approvals: approvals.rows.map((row) =>
        Object.freeze({
          pactId: row.pact_id,
          revision: row.revision,
          contentDigest: row.content_digest,
          buyer: row.buyer,
          approvedAt: Number(row.approved_at),
        }),
      ),
    };
  }

  async appendRevision(revision: StoredDeliveryRevision): Promise<AppendOutcome> {
    return this.inTransaction(async (client) => {
      await client.query(
        `INSERT INTO pact_delivery_revisions
           (pact_id, revision, seller, content_digest, evidence_digest, previous_revision,
            previous_content_digest, idempotency_key, submitted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          revision.pactId,
          revision.revision,
          revision.seller,
          revision.contentDigest,
          revision.evidenceDigest,
          revision.previousRevision,
          revision.previousContentDigest,
          revision.idempotencyKey,
          revision.submittedAt,
        ],
      );
      for (const ref of revision.evidence) {
        await client.query(
          `INSERT INTO pact_delivery_revision_evidence
             (pact_id, revision, evidence_id, evidence_version, sha256, content_type, size_bytes)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            revision.pactId,
            revision.revision,
            ref.evidenceId,
            ref.version,
            ref.sha256,
            ref.contentType,
            ref.sizeBytes,
          ],
        );
      }
    });
  }

  async appendApproval(approval: DeliveryApproval): Promise<AppendOutcome> {
    return this.inTransaction(async (client) => {
      // Only the latest revision may be approved. A revision committed after
      // this check turns the approval stale, which the ledger reports.
      const inserted = await client.query(
        `INSERT INTO pact_delivery_approvals (pact_id, revision, content_digest, buyer, approved_at)
         SELECT $1, $2, $3, $4, $5
          WHERE NOT EXISTS (
            SELECT 1 FROM pact_delivery_revisions WHERE pact_id = $1 AND revision > $2
          )`,
        [
          approval.pactId,
          approval.revision,
          approval.contentDigest,
          approval.buyer,
          approval.approvedAt,
        ],
      );
      if (inserted.rowCount !== 1) {
        throw Object.assign(new Error('newer revision exists'), { code: UNIQUE_VIOLATION });
      }
    });
  }

  private async inTransaction(work: (client: PoolClient) => Promise<void>): Promise<AppendOutcome> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await work(client);
      await client.query('COMMIT');
      return 'inserted';
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (isWriteConflict(error)) return 'conflict';
      throw error;
    } finally {
      client.release();
    }
  }
}
