import { Pool } from 'pg';
import {
  LEGACY_SCORE_MODELS,
  computeDeterministicReputation,
  labelLegacyScore,
} from '@pactum/domain';
import { Reputation, ReputationRepository } from './types';

type ReputationRow = {
  address: string;
  trust_score: number;
  total_commitments: number;
  fulfilled_commitments: number;
  late_commitments: number;
  breached_commitments: number;
  fulfillment_rate: string | number;
  time: Date | string;
};

export class PostgresReputationRepository implements ReputationRepository {
  constructor(private readonly pool: Pool) {}

  async findByAddress(address: string): Promise<Reputation | null> {
    const result = await this.pool.query<ReputationRow>(
      `SELECT address, avg_score as trust_score, total_count as total_commitments, 
              fulfilled_count as fulfilled_commitments, late_count as late_commitments, 
              breached_count as breached_commitments, fulfillment_rate_pct as fulfillment_rate,
              bucket as time
       FROM reputation_snapshots_daily
       JOIN mv_trust_score_trends_cagg USING (address, bucket)
       WHERE address = $1
       ORDER BY bucket DESC
       LIMIT 1`,
      [address],
    );
    const row = result.rows[0];
    if (!row) return null;

    const fulfilled = Math.max(0, Math.trunc(Number(row.fulfilled_commitments)));
    const late = Math.max(0, Math.trunc(Number(row.late_commitments)));
    const breached = Math.max(0, Math.trunc(Number(row.breached_commitments)));
    const deterministic = computeDeterministicReputation({
      fulfilled,
      late,
      breached,
    });
    const rawTrustScore = Number(row.trust_score);

    return {
      address: row.address,
      policyVersion: deterministic.policyVersion,
      sampleSize: deterministic.sampleSize,
      trustScore: rawTrustScore,
      legacyScore: labelLegacyScore(
        LEGACY_SCORE_MODELS.CONTRACT_TIME_DECAY,
        rawTrustScore,
        deterministic.sampleSize,
      ),
      totalCommitments: deterministic.counts.total,
      fulfilledCommitments: deterministic.counts.fulfilled,
      lateCommitments: deterministic.counts.late,
      breachedCommitments: deterministic.counts.breached,
      fulfillmentRate: deterministic.ratesPercent.onTimePercent,
      ratesBasisPoints: deterministic.ratesBasisPoints,
      updatedAt: row.time instanceof Date ? row.time.toISOString() : String(row.time),
    };
  }
}
