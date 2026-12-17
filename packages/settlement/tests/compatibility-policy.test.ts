/**
 * Issue #367 — freeze the Payment Pacts public API compatibility policy.
 *
 * The policy is documented in docs/payment-pacts/ and mirrored in deterministic
 * fixtures. This test keeps the fixtures honest against the exported settlement
 * error type, so a new error code or a changed HTTP status cannot drift from
 * the published contract without failing here.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { SettlementError, type SettlementErrorCode } from '../src/errors.js';

type CompatibilityContract = {
  policyVersion: string;
  effectiveDate: string;
  apiVersion: string;
  policyVersions: { paidHistory: string };
  deprecation: { minimumNoticeDays: number; stages: string[]; headers: Record<string, string> };
  rateLimitStatus: number;
  endpoints: Array<{
    id: string;
    method: string;
    path: string;
    aliases: string[];
    version: string;
    legacyRead: boolean;
    source: string;
    successStatuses: number[];
    errorStatuses: number[];
  }>;
  statusMappings: {
    fundingStates: Record<string, Record<string, unknown>>;
    workStates: Record<string, Record<string, unknown>>;
    escalationEligibilities: Record<string, Record<string, unknown>>;
    legacyCommitmentStatuses: Record<string, { discriminant: number; legacyDbStatus: string }>;
    paidHistoryCategories: Record<string, { evidenceKind: string; qualifying: boolean }>;
    settlementErrorStatuses: Record<string, number>;
  };
};

type ApiExamples = {
  legacyCommitmentResponse: Record<string, unknown>;
  legacyReputationResponse: Record<string, unknown>;
  versionedPaymentPactResponse: Record<string, unknown>;
  releasedPaymentPactResponse: Record<string, unknown>;
  emptyPaidHistorySummary: {
    policyVersion: string;
    eligible: boolean;
    reasonCodes: string[];
    diagnostics: { inputRecords: number };
  };
  settlementErrorResponse: { code: string; status: number };
  deprecatedLegacyAliasHeaders: Record<string, string>;
};

const contract = JSON.parse(
  readFileSync(
    new URL('../../../docs/payment-pacts/fixtures/compatibility-contract.json', import.meta.url),
    'utf8',
  ),
) as CompatibilityContract;

const examples = JSON.parse(
  readFileSync(new URL('../../../docs/payment-pacts/fixtures/api-examples.json', import.meta.url), 'utf8'),
) as ApiExamples;

const FROZEN_ERROR_CODES: readonly SettlementErrorCode[] = [
  'PACT_NOT_FOUND',
  'POLICY_NOT_FOUND',
  'POLICY_MISMATCH',
  'SELLER_ROLE_REQUIRED',
  'BUYER_ROLE_REQUIRED',
  'PACT_NOT_FUNDED',
  'PACT_ALREADY_SETTLED',
  'PACT_FROZEN',
  'INSUFFICIENT_FUNDS',
  'DELIVERY_EMPTY',
  'DIGEST_MISMATCH',
  'IDEMPOTENCY_KEY_REUSED',
  'REVISION_CONFLICT',
  'REVISION_LIMIT_EXCEEDED',
  'REVISION_NOT_FOUND',
  'STALE_REVISION',
  'APPROVAL_REQUIRED',
  'INVALID_REQUEST',
  'CANONICAL_DUE_TIME_MISMATCH',
  'DEADLINE_NOT_ELAPSED',
  'DELIVERY_ALREADY_SUBMITTED',
  'UNSUPPORTED_NETWORK',
  'UNSUPPORTED_ASSET',
  'NO_SUPPORTED_REMEDY',
  'ESCALATION_NOT_AVAILABLE',
];

describe('Payment Pacts public API compatibility policy', () => {
  it('pins the policy versions and minimum deprecation notice window', () => {
    expect(contract.policyVersion).toBe('payment-pacts.api.v1');
    expect(contract.apiVersion).toBe('v1');
    expect(contract.policyVersions.paidHistory).toBe('pact-005.v1');
    expect(contract.deprecation.minimumNoticeDays).toBeGreaterThanOrEqual(180);
    expect(contract.deprecation.stages).toEqual(['announced', 'deprecated', 'sunset']);
  });

  it('matches every published settlement error status to the exported error type', () => {
    const publishedCodes = Object.keys(contract.statusMappings.settlementErrorStatuses).sort();
    expect(publishedCodes).toEqual([...FROZEN_ERROR_CODES].sort());

    for (const code of FROZEN_ERROR_CODES) {
      const error = new SettlementError(code, 'compatibility fixture');
      expect(contract.statusMappings.settlementErrorStatuses[code]).toBe(error.status);
    }
  });

  it('covers every payment, work, and escalation state without collapsing vocabulary', () => {
    expect(Object.keys(contract.statusMappings.fundingStates)).toEqual([
      'draft',
      'awaiting_funding',
      'funding_pending',
      'funded',
      'released',
      'refunded',
      'cancelled',
    ]);
    expect(Object.keys(contract.statusMappings.workStates)).toEqual([
      'no_delivery',
      'awaiting_approval',
      'approved',
      'approval_stale',
    ]);
    expect(Object.keys(contract.statusMappings.escalationEligibilities)).toEqual([
      'not_due',
      'eligible',
      'delivered',
      'not_funded',
      'settled',
      'frozen',
      'invalid_due_time',
    ]);

    for (const state of Object.keys(contract.statusMappings.fundingStates)) {
      expect(contract.statusMappings.fundingStates[state]!.paymentStatus).toBe(state);
    }
    expect(contract.statusMappings.workStates.approved!.canSettle).toBe(true);
    expect(contract.statusMappings.workStates.approval_stale!.canSettle).toBe(false);
    expect(contract.statusMappings.escalationEligibilities.eligible!.canOpenEscalation).toBe(true);
  });

  it('pins legacy commitment status discriminants to the SDK enum values', () => {
    expect(contract.statusMappings.legacyCommitmentStatuses).toEqual({
      Pending: { discriminant: 0, legacyDbStatus: 'pending' },
      Fulfilled: { discriminant: 1, legacyDbStatus: 'completed' },
      Late: { discriminant: 2, legacyDbStatus: 'completed' },
      Breached: { discriminant: 3, legacyDbStatus: 'completed' },
      Disputed: { discriminant: 4, legacyDbStatus: 'disputed' },
    });
  });

  it('keeps paid-history categories and evidence kinds aligned with pact-005.v1', () => {
    expect(contract.statusMappings.paidHistoryCategories).toEqual({
      paid: { evidenceKind: 'settlement_receipt', qualifying: true },
      late: { evidenceKind: 'settlement_receipt', qualifying: true },
      split_resolved: { evidenceKind: 'split_resolution', qualifying: true },
      refunded: { evidenceKind: 'refund_receipt', qualifying: false },
      disputed: { evidenceKind: 'dispute_record', qualifying: false },
      cancelled: { evidenceKind: 'cancellation_record', qualifying: false },
      legacy: { evidenceKind: 'legacy_attestation', qualifying: false },
    });
  });

  it('lists unique endpoints with source references and explicit status codes', () => {
    expect(contract.endpoints.length).toBeGreaterThan(0);
    const ids = new Set<string>();
    const routes = new Set<string>();

    for (const endpoint of contract.endpoints) {
      expect(ids.has(endpoint.id)).toBe(false);
      ids.add(endpoint.id);
      const routeKey = `${endpoint.method} ${endpoint.path}`;
      expect(routes.has(routeKey)).toBe(false);
      routes.add(routeKey);
      expect(endpoint.source).toMatch(/^backend\/src\/.+:\d+$/u);
      expect(endpoint.successStatuses.length).toBeGreaterThan(0);
      expect(endpoint.errorStatuses.length).toBeGreaterThan(0);
      expect(endpoint.aliases).not.toContain(endpoint.path);
    }

    const legacyReputation = contract.endpoints.find((entry) => entry.id === 'reputation.legacy.read');
    expect(legacyReputation?.legacyRead).toBe(true);
    expect(legacyReputation?.aliases).toContain('/api/reputation/:address');
  });

  it('provides legacy, versioned, empty, error, and deprecation examples', () => {
    expect(examples.legacyCommitmentResponse.status).toBe('Late');
    expect(examples.legacyReputationResponse).toHaveProperty('trustScore');

    const versioned = examples.versionedPaymentPactResponse;
    expect(versioned.apiVersion).toBe('v1');
    expect(versioned.policyVersion).toBe('pact-005.v1');
    expect(typeof versioned.pactId).toBe('string');
    expect(typeof versioned.amount).toBe('string');
    expect(typeof versioned.dueAt).toBe('string');
    expect(typeof versioned.deliveryRevision).toBe('string');

    expect(examples.emptyPaidHistorySummary.eligible).toBe(false);
    expect(examples.emptyPaidHistorySummary.policyVersion).toBe('pact-005.v1');
    expect(examples.emptyPaidHistorySummary.reasonCodes).toEqual([
      'insufficient_qualifying_history',
      'insufficient_distinct_counterparties',
    ]);
    expect(examples.emptyPaidHistorySummary.diagnostics.inputRecords).toBe(0);

    const errorExample = examples.settlementErrorResponse;
    expect(new SettlementError(errorExample.code as SettlementErrorCode, 'fixture').status).toBe(
      errorExample.status,
    );

    const notice = contract.deprecation.minimumNoticeDays * 24 * 60 * 60 * 1000;
    const sunset = Date.parse(examples.deprecatedLegacyAliasHeaders.Sunset!);
    expect(Number.isFinite(sunset)).toBe(true);
    expect(sunset - Date.parse(`${contract.effectiveDate}T00:00:00Z`)).toBe(notice);
  });
});
