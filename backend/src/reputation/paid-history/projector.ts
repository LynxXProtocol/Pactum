import crypto from 'node:crypto';
import { Pool } from 'pg';
import {
  PaidHistoryRejectionReason,
  PaidPactCategory,
  PaidPactEvidence,
  PaidPactEvidenceKind,
  PaidPactRecord,
  LegacyOutcome,
} from './types';

export type SettlementOutcomeType =
  | 'paid'
  | 'refunded'
  | 'split_resolved'
  | 'disputed'
  | 'cancelled'
  | 'legacy';

export interface SettlementOutcomeInput {
  pactId: string;
  subject: string;
  counterparty: string;
  settlementType: SettlementOutcomeType;
  dueAt: string;
  finalizedAt: string;
  paidAmountMinor: number;
  refundAmountMinor: number;
  evidence: PaidPactEvidence;
  legacyOutcome?: LegacyOutcome;
  ledgerSequence?: number;
  txHash?: string;
  /** Network and contract from the trusted settlement adapter, never client input. */
  network?: 'testnet' | 'mainnet' | 'futurenet';
  contractId?: string;
}

export interface OriginalSettlementReference {
  evidenceKind: PaidPactEvidenceKind;
  evidenceReference?: string;
  ledgerSequence?: number;
  txHash?: string;
  network?: SettlementOutcomeInput['network'];
  contractId?: string;
  originalCategory: PaidPactCategory;
  originalRecordHash: string;
}

export interface ProjectedFactRecord {
  pactId: string;
  subject: string;
  record: PaidPactRecord;
  originalRecordHash: string;
  originalSettlementRef: OriginalSettlementReference;
  projectedAt: string;
}

export type ProjectionResult =
  | { ok: true; record: PaidPactRecord; originalRecordHash: string }
  | { ok: false; reason: PaidHistoryRejectionReason };

export type IngestOutcomeResult =
  | { status: 'projected'; fact: ProjectedFactRecord }
  | { status: 'duplicate_ignored'; fact: ProjectedFactRecord }
  | { status: 'excluded'; reason: PaidHistoryRejectionReason };

const CATEGORY_EVIDENCE: Record<PaidPactCategory, PaidPactEvidenceKind> = {
  paid: 'settlement_receipt',
  late: 'settlement_receipt',
  split_resolved: 'split_resolution',
  refunded: 'refund_receipt',
  disputed: 'dispute_record',
  cancelled: 'cancellation_record',
  legacy: 'legacy_attestation',
};

function normalizeParty(value: string): string {
  return value.trim().toUpperCase();
}

export function computePaidRecordHash(record: PaidPactRecord): string {
  const canonical = JSON.stringify([
    record.pactId,
    normalizeParty(record.subject),
    normalizeParty(record.counterparty),
    record.category,
    Date.parse(record.dueAt),
    Date.parse(record.finalizedAt),
    record.paidAmountMinor,
    record.refundAmountMinor,
    record.evidence.kind,
    record.evidence.verified,
    record.evidence.reference ?? null,
    record.legacyOutcome ?? null,
  ]);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Projects a raw verified settlement outcome into a canonical `PaidPactRecord`,
 * maintaining strict separation between paid/late, refunded, split_resolved,
 * disputed, cancelled, and legacy categories while excluding nonqualifying records.
 */
export function projectSettlementOutcome(input: SettlementOutcomeInput): ProjectionResult {
  if (
    !input ||
    typeof input.pactId !== 'string' ||
    input.pactId.trim().length === 0 ||
    typeof input.subject !== 'string' ||
    input.subject.trim().length === 0 ||
    typeof input.counterparty !== 'string' ||
    input.counterparty.trim().length === 0 ||
    !Number.isSafeInteger(input.paidAmountMinor) ||
    input.paidAmountMinor < 0 ||
    !Number.isSafeInteger(input.refundAmountMinor) ||
    input.refundAmountMinor < 0
  ) {
    return { ok: false, reason: 'invalid_record' };
  }

  const dueAtMs = Date.parse(input.dueAt);
  const finalizedAtMs = Date.parse(input.finalizedAt);
  if (!Number.isFinite(dueAtMs) || !Number.isFinite(finalizedAtMs)) {
    return { ok: false, reason: 'invalid_record' };
  }

  if (!input.evidence || typeof input.evidence !== 'object') {
    return { ok: false, reason: 'invalid_record' };
  }

  if (!input.evidence.verified) {
    return { ok: false, reason: 'unverified_evidence' };
  }

  const subject = normalizeParty(input.subject);
  const counterparty = normalizeParty(input.counterparty);
  if (subject === counterparty) {
    return { ok: false, reason: 'self_dealing' };
  }

  const category: PaidPactCategory =
    input.settlementType === 'paid'
      ? finalizedAtMs <= dueAtMs
        ? 'paid'
        : 'late'
      : input.settlementType;

  if (input.evidence.kind !== CATEGORY_EVIDENCE[category]) {
    return { ok: false, reason: 'evidence_kind_mismatch' };
  }

  if (category === 'legacy') {
    if (
      input.legacyOutcome !== 'fulfilled' &&
      input.legacyOutcome !== 'late' &&
      input.legacyOutcome !== 'breached'
    ) {
      return { ok: false, reason: 'invalid_record' };
    }
  } else if (input.legacyOutcome !== undefined) {
    return { ok: false, reason: 'invalid_record' };
  }

  const paid = input.paidAmountMinor;
  const refund = input.refundAmountMinor;
  const termsValid = (() => {
    switch (category) {
      case 'paid':
        return paid > 0 && refund === 0 && finalizedAtMs <= dueAtMs;
      case 'late':
        return paid > 0 && refund === 0 && finalizedAtMs > dueAtMs;
      case 'split_resolved':
        return paid > 0 && refund > 0;
      case 'refunded':
        return paid > 0 && refund === paid;
      case 'disputed':
        return true;
      case 'cancelled':
      case 'legacy':
        return paid === 0 && refund === 0;
    }
  })();

  if (!termsValid) {
    return { ok: false, reason: 'category_terms_mismatch' };
  }

  const record: PaidPactRecord = {
    pactId: input.pactId.trim(),
    subject,
    counterparty,
    category,
    dueAt: new Date(dueAtMs).toISOString(),
    finalizedAt: new Date(finalizedAtMs).toISOString(),
    paidAmountMinor: paid,
    refundAmountMinor: refund,
    evidence: {
      kind: input.evidence.kind,
      verified: true,
      ...(input.evidence.reference ? { reference: input.evidence.reference } : {}),
    },
    ...(input.legacyOutcome ? { legacyOutcome: input.legacyOutcome } : {}),
  };

  return {
    ok: true,
    record,
    originalRecordHash: computePaidRecordHash(record),
  };
}

export interface PaidHistoryProjectorStore {
  ingestOutcome(input: SettlementOutcomeInput, nowMs?: number): Promise<IngestOutcomeResult>;
  getFact(subject: string, pactId: string): Promise<ProjectedFactRecord | null>;
  getFactsForSubject(subject: string): Promise<ProjectedFactRecord[]>;
}

export class InMemoryPaidHistoryProjectorStore implements PaidHistoryProjectorStore {
  private readonly facts = new Map<string, ProjectedFactRecord>();

  private key(subject: string, pactId: string): string {
    return `${normalizeParty(subject)}::${pactId.trim()}`;
  }

  async ingestOutcome(input: SettlementOutcomeInput, nowMs?: number): Promise<IngestOutcomeResult> {
    const projected = projectSettlementOutcome(input);
    if (!projected.ok) {
      return { status: 'excluded', reason: projected.reason };
    }

    const k = this.key(projected.record.subject, projected.record.pactId);
    const existing = this.facts.get(k);
    if (existing) {
      if (existing.originalRecordHash === projected.originalRecordHash) {
        return { status: 'duplicate_ignored', fact: structuredClone(existing) };
      }
      return { status: 'excluded', reason: 'duplicate_conflict' };
    }

    const fact: ProjectedFactRecord = {
      pactId: projected.record.pactId,
      subject: projected.record.subject,
      record: structuredClone(projected.record),
      originalRecordHash: projected.originalRecordHash,
      originalSettlementRef: {
        evidenceKind: projected.record.evidence.kind,
        ...(projected.record.evidence.reference
          ? { evidenceReference: projected.record.evidence.reference }
          : {}),
        ...(input.ledgerSequence !== undefined ? { ledgerSequence: input.ledgerSequence } : {}),
        ...(input.txHash ? { txHash: input.txHash } : {}),
        ...(input.network ? { network: input.network } : {}),
        ...(input.contractId ? { contractId: input.contractId } : {}),
        originalCategory: projected.record.category,
        originalRecordHash: projected.originalRecordHash,
      },
      projectedAt: new Date(nowMs ?? Date.now()).toISOString(),
    };

    this.facts.set(k, fact);
    return { status: 'projected', fact: structuredClone(fact) };
  }

  async getFact(subject: string, pactId: string): Promise<ProjectedFactRecord | null> {
    const found = this.facts.get(this.key(subject, pactId));
    return found ? structuredClone(found) : null;
  }

  async getFactsForSubject(subject: string): Promise<ProjectedFactRecord[]> {
    const normalized = normalizeParty(subject);
    const out: ProjectedFactRecord[] = [];
    for (const fact of this.facts.values()) {
      if (fact.subject === normalized) {
        out.push(structuredClone(fact));
      }
    }
    return out.sort((a, b) => (a.pactId < b.pactId ? -1 : a.pactId > b.pactId ? 1 : 0));
  }
}

export class PostgresPaidHistoryProjectorStore implements PaidHistoryProjectorStore {
  constructor(private readonly pool: Pool) {}

  private mapRow(row: any): ProjectedFactRecord {
    const record: PaidPactRecord =
      typeof row.record === 'string' ? JSON.parse(row.record) : row.record;
    const originalSettlementRef: OriginalSettlementReference =
      typeof row.original_settlement_ref === 'string'
        ? JSON.parse(row.original_settlement_ref)
        : row.original_settlement_ref;

    return {
      pactId: row.pact_id,
      subject: row.subject,
      record,
      originalRecordHash: row.original_record_hash,
      originalSettlementRef,
      projectedAt: new Date(row.projected_at).toISOString(),
    };
  }

  async ingestOutcome(input: SettlementOutcomeInput, nowMs?: number): Promise<IngestOutcomeResult> {
    const projected = projectSettlementOutcome(input);
    if (!projected.ok) {
      return { status: 'excluded', reason: projected.reason };
    }

    const projectedAt = new Date(nowMs ?? Date.now()).toISOString();
    const originalSettlementRef: OriginalSettlementReference = {
      evidenceKind: projected.record.evidence.kind,
      ...(projected.record.evidence.reference
        ? { evidenceReference: projected.record.evidence.reference }
        : {}),
      ...(input.ledgerSequence !== undefined ? { ledgerSequence: input.ledgerSequence } : {}),
      ...(input.txHash ? { txHash: input.txHash } : {}),
      ...(input.network ? { network: input.network } : {}),
      ...(input.contractId ? { contractId: input.contractId } : {}),
      originalCategory: projected.record.category,
      originalRecordHash: projected.originalRecordHash,
    };

    const insertRes = await this.pool.query(
      `INSERT INTO paid_history_facts
         (subject, pact_id, record, original_record_hash, original_settlement_ref, projected_at)
       VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6)
       ON CONFLICT (subject, pact_id) DO NOTHING
       RETURNING *`,
      [
        projected.record.subject,
        projected.record.pactId,
        JSON.stringify(projected.record),
        projected.originalRecordHash,
        JSON.stringify(originalSettlementRef),
        projectedAt,
      ],
    );

    if (insertRes.rows[0]) {
      return { status: 'projected', fact: this.mapRow(insertRes.rows[0]) };
    }

    const existing = await this.getFact(projected.record.subject, projected.record.pactId);
    if (existing && existing.originalRecordHash === projected.originalRecordHash) {
      return { status: 'duplicate_ignored', fact: existing };
    }
    return { status: 'excluded', reason: 'duplicate_conflict' };
  }

  async getFact(subject: string, pactId: string): Promise<ProjectedFactRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM paid_history_facts WHERE subject = $1 AND pact_id = $2 LIMIT 1`,
      [normalizeParty(subject), pactId.trim()],
    );
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  async getFactsForSubject(subject: string): Promise<ProjectedFactRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM paid_history_facts WHERE subject = $1 ORDER BY pact_id ASC`,
      [normalizeParty(subject)],
    );
    return res.rows.map((r) => this.mapRow(r));
  }
}
