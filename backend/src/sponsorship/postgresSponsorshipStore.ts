import type { Pool } from 'pg';
import {
  SponsorshipRecord,
  SponsorshipStatus,
  SponsorshipStore,
} from './feeSponsorship';

interface SponsorshipRow {
  inner_hash: string;
  account: string;
  status: SponsorshipStatus;
  fee_bump_hash: string | null;
  fee_bump_xdr: string | null;
}

function toRecord(row: SponsorshipRow): SponsorshipRecord {
  return {
    innerHash: row.inner_hash,
    account: row.account,
    status: row.status,
    feeBumpHash: row.fee_bump_hash,
    feeBumpXdr: row.fee_bump_xdr,
  };
}

export class SponsorshipQuotaExceededError extends Error {
  constructor() {
    super('Daily sponsorship quota exceeded.');
    this.name = 'SponsorshipQuotaExceededError';
  }
}

export class PostgresSponsorshipStore implements SponsorshipStore {
  constructor(private readonly pool: Pool) {}

  async getByHash(innerHash: string): Promise<SponsorshipRecord | null> {
    const result = await this.pool.query<SponsorshipRow>(
      `SELECT inner_hash, account, status, fee_bump_hash, fee_bump_xdr
       FROM fee_sponsorship_requests
       WHERE inner_hash = $1`,
      [innerHash],
    );
    return result.rows[0] ? toRecord(result.rows[0]) : null;
  }

  async reserve(
    account: string,
    innerHash: string,
    dailyQuota: number,
    now: Date,
  ): Promise<SponsorshipRecord> {
    const client = await this.pool.connect();
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const nextDay = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [account]);
      const existing = await client.query<SponsorshipRow>(
        `SELECT inner_hash, account, status, fee_bump_hash, fee_bump_xdr
         FROM fee_sponsorship_requests
         WHERE inner_hash = $1
         FOR UPDATE`,
        [innerHash],
      );
      if (existing.rows[0]) {
        await client.query('COMMIT');
        return toRecord(existing.rows[0]);
      }

      const count = await client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM fee_sponsorship_requests
         WHERE account = $1 AND created_at >= $2 AND created_at < $3`,
        [account, dayStart, nextDay],
      );
      if (Number(count.rows[0]?.count ?? '0') >= dailyQuota) {
        throw new SponsorshipQuotaExceededError();
      }

      const inserted = await client.query<SponsorshipRow>(
        `INSERT INTO fee_sponsorship_requests (inner_hash, account)
         VALUES ($1, $2)
         RETURNING inner_hash, account, status, fee_bump_hash, fee_bump_xdr`,
        [innerHash, account],
      );
      await client.query('COMMIT');
      return toRecord(inserted.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async saveFeeBump(
    innerHash: string,
    hash: string,
    envelope: string,
  ): Promise<SponsorshipRecord> {
    const result = await this.pool.query<SponsorshipRow>(
      `UPDATE fee_sponsorship_requests
       SET fee_bump_hash = COALESCE(fee_bump_hash, $2),
           fee_bump_xdr = COALESCE(fee_bump_xdr, $3),
           updated_at = NOW()
       WHERE inner_hash = $1
       RETURNING inner_hash, account, status, fee_bump_hash, fee_bump_xdr`,
      [innerHash, hash, envelope],
    );
    if (!result.rows[0]) throw new Error('Sponsorship reservation was not found.');
    if (result.rows[0].fee_bump_hash !== hash) {
      throw new Error('A different fee-bump transaction is already reserved.');
    }
    return toRecord(result.rows[0]);
  }

  async setStatus(
    innerHash: string,
    status: 'pending' | 'success' | 'failed',
  ): Promise<void> {
    const result = await this.pool.query(
      `UPDATE fee_sponsorship_requests
       SET status = $2,
           fee_bump_xdr = CASE WHEN $2 IN ('success', 'failed') THEN NULL ELSE fee_bump_xdr END,
           updated_at = NOW()
       WHERE inner_hash = $1`,
      [innerHash, status],
    );
    if (result.rowCount !== 1) throw new Error('Sponsorship reservation was not found.');
  }
}
