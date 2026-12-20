import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { publicReceiptEvidence } from './publicReceipts';
import type { RebuiltPaidHistoryFact } from '../../reputation/paid-history';

const fact: RebuiltPaidHistoryFact = {
  pactId: 'synthetic-1',
  subject: 'G' + 'A'.repeat(55),
  excluded: false,
  effectiveRecord: {
    pactId: 'synthetic-1', subject: 'G' + 'A'.repeat(55), counterparty: 'G' + 'B'.repeat(55),
    category: 'paid', dueAt: '2026-01-01T00:00:00Z', finalizedAt: '2025-12-31T00:00:00Z',
    paidAmountMinor: 100, refundAmountMinor: 0,
    evidence: { kind: 'settlement_receipt', verified: true, reference: 'private-reference' },
  },
  originalSettlementRef: {
    evidenceKind: 'settlement_receipt', originalCategory: 'paid', originalRecordHash: 'a'.repeat(64),
    network: 'testnet', contractId: 'C' + 'A'.repeat(55), txHash: 'b'.repeat(64),
  },
  appliedCorrections: [],
};

test('public receipt exposes only explicitly allowed evidence', () => {
  assert.deepEqual(publicReceiptEvidence(fact), {
    version: 'pact-public-receipt.v1', network: 'testnet', contractId: 'C' + 'A'.repeat(55),
    outcome: 'paid', transactionHash: 'b'.repeat(64),
  });
});

test('missing, excluded, corrected, unverified and incomplete evidence fail closed', () => {
  assert.equal(publicReceiptEvidence(undefined), null);
  assert.equal(publicReceiptEvidence({ ...fact, excluded: true }), null);
  assert.equal(publicReceiptEvidence({ ...fact, effectiveRecord: {
    ...fact.effectiveRecord, evidence: { kind: 'settlement_receipt', verified: false },
  } }), null);
  assert.equal(publicReceiptEvidence({ ...fact, originalSettlementRef: {
    ...fact.originalSettlementRef, txHash: 'not-a-hash',
  } }), null);
  assert.equal(publicReceiptEvidence({ ...fact, originalSettlementRef: {
    ...fact.originalSettlementRef, network: undefined,
  } }), null);
  assert.equal(publicReceiptEvidence({ ...fact, appliedCorrections: [{
    correctionId: 'synthetic', version: 1, action: 'exclude', reason: 'test',
    reviewerAddress: 'reviewer', createdAt: '2026-01-01T00:00:00Z',
  }] }), null);
});
