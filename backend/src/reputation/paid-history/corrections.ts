import crypto from 'node:crypto';
import { Pool } from 'pg';
import { evaluatePaidHistory } from './policy';
import {
  OriginalSettlementReference,
  PaidHistoryProjectorStore,
  ProjectedFactRecord,
  projectSettlementOutcome,
} from './projector';
import {
  LegacyOutcome,
  PaidHistorySummary,
  PaidPactCategory,
  PaidPactEvidence,
  PaidPactRecord,
} from './types';

export type CorrectionAction = 'reclassify' | 'exclude' | 'restore';

export interface ReviewerProvenance {
  reviewerAddress: string;
  role: 'reviewer' | 'arbiter';
  verifiedAt: string;
  ticketRef?: string;
  challengeId?: string;
}

export interface CorrectedFactFields {
  category?: PaidPactCategory;
  dueAt?: string;
  finalizedAt?: string;
  paidAmountMinor?: number;
  refundAmountMinor?: number;
  evidence?: PaidPactEvidence;
  legacyOutcome?: LegacyOutcome;
}

export interface PaidHistoryCorrection {
  correctionId: string;
  subject: string;
  pactId: string;
  version: number;
  action: CorrectionAction;
  reason: string;
  provenance: ReviewerProvenance;
  originalSettlementRef: OriginalSettlementReference;
  correctedFields?: CorrectedFactFields;
  idempotencyKey?: string;
  createdAt: string;
}

export interface AppendCorrectionInput {
  subject: string;
  pactId: string;
  expectedVersion: number;
  action: CorrectionAction;
  reason: string;
  reviewerAddress: string;
  reviewerRole?: 'reviewer' | 'arbiter';
  ticketRef?: string;
  challengeId?: string;
  correctedFields?: CorrectedFactFields;
  idempotencyKey?: string;
  nowMs?: number;
}

export interface AppliedCorrectionSummary {
  correctionId: string;
  version: number;
  action: CorrectionAction;
  reason: string;
  reviewerAddress: string;
  createdAt: string;
}

export interface RebuiltPaidHistoryFact {
  pactId: string;
  subject: string;
  excluded: boolean;
  effectiveRecord: PaidPactRecord;
  originalSettlementRef: OriginalSettlementReference;
  appliedCorrections: AppliedCorrectionSummary[];
}

export interface RebuiltPaidHistoryResult {
  summary: PaidHistorySummary;
  facts: RebuiltPaidHistoryFact[];
  correctionsCount: number;
}

export class CorrectionError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CorrectionError';
  }
}

export class CorrectionValidationError extends CorrectionError {
  constructor(code = 'BAD_REQUEST', message = 'Invalid correction request') {
    super(400, code, message);
    this.name = 'CorrectionValidationError';
  }
}

export class CorrectionForbiddenError extends CorrectionError {
  constructor(code = 'FORBIDDEN', message = 'Reviewer authorization required') {
    super(403, code, message);
    this.name = 'CorrectionForbiddenError';
  }
}

export class CorrectionNotFoundError extends CorrectionError {
  constructor(code = 'NOT_FOUND', message = 'Projected paid-history fact not found') {
    super(404, code, message);
    this.name = 'CorrectionNotFoundError';
  }
}

export class CorrectionConflictError extends CorrectionError {
  constructor(code = 'CONFLICT', message = 'Correction version or idempotency conflict') {
    super(409, code, message);
    this.name = 'CorrectionConflictError';
  }
}

function normalizeParty(value: string): string {
  return value.trim().toUpperCase();
}

function canonicalCorrectionPayload(input: AppendCorrectionInput): string {
  return JSON.stringify({
    subject: normalizeParty(input.subject),
    pactId: input.pactId.trim(),
    expectedVersion: input.expectedVersion,
    action: input.action,
    reason: input.reason.trim(),
    reviewerAddress: normalizeParty(input.reviewerAddress),
    correctedFields: input.correctedFields ?? null,
  });
}

function applyFieldsToRecord(
  base: PaidPactRecord,
  fields: CorrectedFactFields | undefined,
): PaidPactRecord {
  if (!fields) return structuredClone(base);
  const nextCategory = fields.category ?? base.category;
  return {
    ...base,
    category: nextCategory,
    dueAt: fields.dueAt ?? base.dueAt,
    finalizedAt: fields.finalizedAt ?? base.finalizedAt,
    paidAmountMinor: fields.paidAmountMinor ?? base.paidAmountMinor,
    refundAmountMinor: fields.refundAmountMinor ?? base.refundAmountMinor,
    evidence: fields.evidence ? { ...fields.evidence } : { ...base.evidence },
    ...(nextCategory === 'legacy'
      ? { legacyOutcome: fields.legacyOutcome ?? base.legacyOutcome }
      : {}),
  };
}

export function validateReclassifiedRecord(record: PaidPactRecord): void {
  const settlementType = record.category === 'late' ? 'paid' : record.category;
  const check = projectSettlementOutcome({
    pactId: record.pactId,
    subject: record.subject,
    counterparty: record.counterparty,
    settlementType,
    dueAt: record.dueAt,
    finalizedAt: record.finalizedAt,
    paidAmountMinor: record.paidAmountMinor,
    refundAmountMinor: record.refundAmountMinor,
    evidence: record.evidence,
    legacyOutcome: record.legacyOutcome,
  });
  if (!check.ok) {
    throw new CorrectionValidationError(
      'INVALID_CORRECTED_RECORD',
      `Corrected fields fail paid-history policy validation: ${check.reason}`,
    );
  }
}

export interface PaidHistoryCorrectionStore {
  appendCorrection(
    correction: PaidHistoryCorrection,
    expectedVersion: number,
  ): Promise<PaidHistoryCorrection>;
  findByIdempotencyKey(
    subject: string,
    pactId: string,
    idempotencyKey: string,
  ): Promise<PaidHistoryCorrection | null>;
  listCorrections(subject: string, pactId?: string): Promise<PaidHistoryCorrection[]>;
}

export class InMemoryPaidHistoryCorrectionStore implements PaidHistoryCorrectionStore {
  private readonly corrections: PaidHistoryCorrection[] = [];

  async appendCorrection(
    correction: PaidHistoryCorrection,
    expectedVersion: number,
  ): Promise<PaidHistoryCorrection> {
    const existingForPact = this.corrections.filter(
      (c) => c.subject === correction.subject && c.pactId === correction.pactId,
    );
    const currentVersion = existingForPact.reduce((max, c) => Math.max(max, c.version), 0);
    if (currentVersion !== expectedVersion) {
      throw new CorrectionConflictError(
        'CORRECTION_VERSION_CONFLICT',
        `Expected correction version ${expectedVersion}, but current version is ${currentVersion}`,
      );
    }

    if (correction.idempotencyKey) {
      const dup = existingForPact.find((c) => c.idempotencyKey === correction.idempotencyKey);
      if (dup) {
        return structuredClone(dup);
      }
    }

    const stored: PaidHistoryCorrection = {
      ...structuredClone(correction),
      version: currentVersion + 1,
    };
    this.corrections.push(stored);
    return structuredClone(stored);
  }

  async findByIdempotencyKey(
    subject: string,
    pactId: string,
    idempotencyKey: string,
  ): Promise<PaidHistoryCorrection | null> {
    const norm = normalizeParty(subject);
    const found = this.corrections.find(
      (c) =>
        c.subject === norm &&
        c.pactId === pactId.trim() &&
        c.idempotencyKey === idempotencyKey,
    );
    return found ? structuredClone(found) : null;
  }

  async listCorrections(subject: string, pactId?: string): Promise<PaidHistoryCorrection[]> {
    const norm = normalizeParty(subject);
    return this.corrections
      .filter((c) => c.subject === norm && (pactId === undefined || c.pactId === pactId.trim()))
      .sort((a, b) =>
        a.pactId < b.pactId
          ? -1
          : a.pactId > b.pactId
            ? 1
            : a.version - b.version,
      )
      .map((c) => structuredClone(c));
  }
}

export class PostgresPaidHistoryCorrectionStore implements PaidHistoryCorrectionStore {
  constructor(private readonly pool: Pool) {}

  private mapRow(row: any): PaidHistoryCorrection {
    return {
      correctionId: row.correction_id,
      subject: row.subject,
      pactId: row.pact_id,
      version: Number(row.version),
      action: row.action as CorrectionAction,
      reason: row.reason,
      provenance:
        typeof row.provenance === 'string' ? JSON.parse(row.provenance) : row.provenance,
      originalSettlementRef:
        typeof row.original_settlement_ref === 'string'
          ? JSON.parse(row.original_settlement_ref)
          : row.original_settlement_ref,
      ...(row.corrected_fields
        ? {
            correctedFields:
              typeof row.corrected_fields === 'string'
                ? JSON.parse(row.corrected_fields)
                : row.corrected_fields,
          }
        : {}),
      ...(row.idempotency_key ? { idempotencyKey: row.idempotency_key } : {}),
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  async appendCorrection(
    correction: PaidHistoryCorrection,
    expectedVersion: number,
  ): Promise<PaidHistoryCorrection> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const maxRes = await client.query<{ max_ver: number | null }>(
        `SELECT COALESCE(MAX(version), 0) AS max_ver
         FROM paid_history_corrections
         WHERE subject = $1 AND pact_id = $2`,
        [correction.subject, correction.pactId],
      );
      const currentVersion = Number(maxRes.rows[0]?.max_ver ?? 0);
      if (currentVersion !== expectedVersion) {
        throw new CorrectionConflictError(
          'CORRECTION_VERSION_CONFLICT',
          `Expected correction version ${expectedVersion}, but current version is ${currentVersion}`,
        );
      }

      const nextVersion = currentVersion + 1;
      const res = await client.query(
        `INSERT INTO paid_history_corrections
           (correction_id, subject, pact_id, version, action, reason, provenance, original_settlement_ref, corrected_fields, idempotency_key, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10, $11)
         RETURNING *`,
        [
          correction.correctionId,
          correction.subject,
          correction.pactId,
          nextVersion,
          correction.action,
          correction.reason,
          JSON.stringify(correction.provenance),
          JSON.stringify(correction.originalSettlementRef),
          correction.correctedFields ? JSON.stringify(correction.correctedFields) : null,
          correction.idempotencyKey ?? null,
          correction.createdAt,
        ],
      );
      await client.query('COMMIT');
      return this.mapRow(res.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async findByIdempotencyKey(
    subject: string,
    pactId: string,
    idempotencyKey: string,
  ): Promise<PaidHistoryCorrection | null> {
    const res = await this.pool.query(
      `SELECT * FROM paid_history_corrections
       WHERE subject = $1 AND pact_id = $2 AND idempotency_key = $3
       LIMIT 1`,
      [normalizeParty(subject), pactId.trim(), idempotencyKey],
    );
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  async listCorrections(subject: string, pactId?: string): Promise<PaidHistoryCorrection[]> {
    const params: unknown[] = [normalizeParty(subject)];
    let sql = `SELECT * FROM paid_history_corrections WHERE subject = $1`;
    if (pactId !== undefined) {
      params.push(pactId.trim());
      sql += ` AND pact_id = $2`;
    }
    sql += ` ORDER BY pact_id ASC, version ASC`;
    const res = await this.pool.query(sql, params);
    return res.rows.map((r) => this.mapRow(r));
  }
}

export interface PaidHistoryCorrectionServiceOptions {
  projectorStore: PaidHistoryProjectorStore;
  correctionStore: PaidHistoryCorrectionStore;
  authorizedReviewers?: readonly string[];
}

export class PaidHistoryCorrectionService {
  private readonly projectorStore: PaidHistoryProjectorStore;
  private readonly correctionStore: PaidHistoryCorrectionStore;
  private readonly authorizedReviewers: Set<string>;

  constructor(options: PaidHistoryCorrectionServiceOptions) {
    this.projectorStore = options.projectorStore;
    this.correctionStore = options.correctionStore;
    const envReviewers = (process.env.PAID_HISTORY_REVIEWERS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const list = options.authorizedReviewers ?? envReviewers;
    this.authorizedReviewers = new Set(list.map(normalizeParty));
  }

  isAuthorizedReviewer(addresses: readonly string[]): boolean {
    if (this.authorizedReviewers.size === 0) {
      return false;
    }
    return addresses.some((addr) => this.authorizedReviewers.has(normalizeParty(addr)));
  }

  async appendCorrection(input: AppendCorrectionInput): Promise<PaidHistoryCorrection> {
    if (!this.isAuthorizedReviewer([input.reviewerAddress])) {
      throw new CorrectionForbiddenError(
        'REVIEWER_NOT_AUTHORIZED',
        'Authenticated address is not an authorized reputation reviewer',
      );
    }

    if (!input.reason || input.reason.trim().length < 3) {
      throw new CorrectionValidationError('INVALID_REASON', 'Correction reason is required');
    }

    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
      throw new CorrectionValidationError('INVALID_VERSION', 'expectedVersion must be a non-negative integer');
    }

    const subject = normalizeParty(input.subject);
    const pactId = input.pactId.trim();
    const baseFact = await this.projectorStore.getFact(subject, pactId);
    if (!baseFact) {
      throw new CorrectionNotFoundError(
        'FACT_NOT_FOUND',
        `No projected paid-history fact found for pact ${pactId}`,
      );
    }

    if (input.idempotencyKey) {
      const existing = await this.correctionStore.findByIdempotencyKey(
        subject,
        pactId,
        input.idempotencyKey,
      );
      if (existing) {
        const existingPayload = canonicalCorrectionPayload({
          subject: existing.subject,
          pactId: existing.pactId,
          expectedVersion: existing.version - 1,
          action: existing.action,
          reason: existing.reason,
          reviewerAddress: existing.provenance.reviewerAddress,
          correctedFields: existing.correctedFields,
        });
        const incomingPayload = canonicalCorrectionPayload(input);
        if (existingPayload !== incomingPayload) {
          throw new CorrectionConflictError(
            'IDEMPOTENCY_KEY_CONFLICT',
            'Idempotency key already used with different correction parameters',
          );
        }
        return existing;
      }
    }

    if (input.action === 'reclassify') {
      if (!input.correctedFields || Object.keys(input.correctedFields).length === 0) {
        throw new CorrectionValidationError(
          'MISSING_CORRECTED_FIELDS',
          'reclassify action requires correctedFields',
        );
      }
      const existingCorrections = await this.correctionStore.listCorrections(subject, pactId);
      let currentRecord = structuredClone(baseFact.record);
      for (const c of existingCorrections) {
        if (c.action === 'reclassify') {
          currentRecord = applyFieldsToRecord(currentRecord, c.correctedFields);
        }
      }
      const candidate = applyFieldsToRecord(currentRecord, input.correctedFields);
      validateReclassifiedRecord(candidate);
    }

    const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
    const correction: PaidHistoryCorrection = {
      correctionId: crypto.randomUUID(),
      subject,
      pactId,
      version: input.expectedVersion + 1,
      action: input.action,
      reason: input.reason.trim(),
      provenance: {
        reviewerAddress: normalizeParty(input.reviewerAddress),
        role: input.reviewerRole ?? 'reviewer',
        verifiedAt: nowIso,
        ...(input.ticketRef ? { ticketRef: input.ticketRef } : {}),
        ...(input.challengeId ? { challengeId: input.challengeId } : {}),
      },
      originalSettlementRef: structuredClone(baseFact.originalSettlementRef),
      ...(input.correctedFields ? { correctedFields: structuredClone(input.correctedFields) } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      createdAt: nowIso,
    };

    return this.correctionStore.appendCorrection(correction, input.expectedVersion);
  }

  async listCorrections(subject: string, pactId?: string): Promise<PaidHistoryCorrection[]> {
    return this.correctionStore.listCorrections(subject, pactId);
  }

  /**
   * Rebuilds derived paid-history facts and summary for `subject` by replaying
   * append-only corrections over immutable base settlement facts, always retaining
   * `originalSettlementRef`.
   */
  async rebuildForSubject(subjectInput: string): Promise<RebuiltPaidHistoryResult> {
    const subject = normalizeParty(subjectInput);
    const baseFacts = await this.projectorStore.getFactsForSubject(subject);
    const corrections = await this.correctionStore.listCorrections(subject);

    const byPact = new Map<string, PaidHistoryCorrection[]>();
    for (const c of corrections) {
      const list = byPact.get(c.pactId) ?? [];
      list.push(c);
      byPact.set(c.pactId, list);
    }

    const rebuiltFacts: RebuiltPaidHistoryFact[] = [];
    const activeRecords: PaidPactRecord[] = [];

    for (const base of baseFacts) {
      const pactCorrections = (byPact.get(base.pactId) ?? []).sort((a, b) => a.version - b.version);
      let excluded = false;
      let effectiveRecord = structuredClone(base.record);
      const appliedCorrections: AppliedCorrectionSummary[] = [];

      for (const c of pactCorrections) {
        if (c.action === 'exclude') {
          excluded = true;
        } else if (c.action === 'restore') {
          excluded = false;
        } else if (c.action === 'reclassify') {
          effectiveRecord = applyFieldsToRecord(effectiveRecord, c.correctedFields);
        }
        appliedCorrections.push({
          correctionId: c.correctionId,
          version: c.version,
          action: c.action,
          reason: c.reason,
          reviewerAddress: c.provenance.reviewerAddress,
          createdAt: c.createdAt,
        });
      }

      if (!excluded) {
        activeRecords.push(effectiveRecord);
      }

      rebuiltFacts.push({
        pactId: base.pactId,
        subject: base.subject,
        excluded,
        effectiveRecord,
        originalSettlementRef: structuredClone(base.originalSettlementRef),
        appliedCorrections,
      });
    }

    const summary = evaluatePaidHistory(subject, activeRecords);
    return {
      summary,
      facts: rebuiltFacts,
      correctionsCount: corrections.length,
    };
  }
}

/**
 * Redacts private settlement references for non-reviewer audit views while
 * retaining a deterministic hash so provenance remains verifiable.
 */
export function redactCorrectionForSubject(correction: PaidHistoryCorrection): PaidHistoryCorrection {
  const { evidenceReference, ...safeRef } = correction.originalSettlementRef;
  return {
    ...correction,
    originalSettlementRef: {
      ...safeRef,
      ...(evidenceReference
        ? {
            evidenceReference: `sha256:${crypto.createHash('sha256').update(evidenceReference).digest('hex').slice(0, 16)}`,
          }
        : {}),
    },
    ...(correction.correctedFields?.evidence?.reference
      ? {
          correctedFields: {
            ...correction.correctedFields,
            evidence: {
              ...correction.correctedFields.evidence,
              reference: '[REDACTED]',
            },
          },
        }
      : {}),
  };
}
