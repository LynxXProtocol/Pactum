import { test } from 'vitest';
import assert from 'node:assert/strict';
import { PaidHistoryClient, PaidHistoryError, parsePaidHistoryProfile, parsePublicCompletionReceipt } from '../src/paidHistory';
import { describePaidHistoryType, describeReceiptHistoryType, getPublicReceiptExplorerLinks } from '../src/payments/receipt.js';

const subject = 'G' + 'A'.repeat(55);
const profile = {
  policyVersion: 'pact-005.v1', subject, eligible: false, reasonCodes: ['insufficient_qualifying_history'],
  requirements: { minimumQualifyingCompletedPacts: 3, minimumDistinctCounterparties: 2, maxCountedPactsPerCounterparty: 2 },
  categories: { paid: 0, late: 0, splitResolved: 0, refunded: 0, disputed: 0, cancelled: 0, legacy: 0 },
  qualifying: { total: 0, paidOnTime: 0, late: 0, splitResolved: 0, distinctCounterparties: 0, repeatedCounterpartyExcluded: 0 },
  diagnostics: { inputRecords: 0, acceptedRecords: 0, rejectedRecords: 0, duplicateRecordsIgnored: 0, rejectionReasons: {} },
};
test('reads empty history and strips unrecognized fields', async () => {
  let url;
  const client = new PaidHistoryClient('https://example.test', async input => {
    url = input; return Response.json({ ...profile, privateTerms: 'secret', freshness: { status: 'stale', reason: 'indexer_lag', privateTerms: 'secret' } });
  });
  const result = await client.getPaidHistory(subject);
  assert.equal(url, 'https://example.test/reputation/' + subject + '/paid-history');
  assert.equal(result.qualifying.total, 0);
  assert.equal('privateTerms' in result, false);
  assert.deepEqual(result.freshness, { status: 'stale', reason: 'indexer_lag' });
});
test('rejects stale versions, mismatched subjects, and private responses', async () => {
  for (const payload of [{ ...profile, policyVersion: 'old' }, { ...profile, subject: 'other' }]) {
    const client = new PaidHistoryClient('https://example.test', async () => Response.json(payload));
    await assert.rejects(client.getPaidHistory(subject), e => e instanceof PaidHistoryError && e.code === 'INVALID_RESPONSE');
  }
  const client = new PaidHistoryClient('https://example.test', async () => new Response('', { status: 403 }));
  await assert.rejects(client.getPaidHistory(subject), e => e.code === 'PRIVATE');
});
test('public receipts reject malformed or unsupported evidence', () => {
  assert.throws(() => parsePublicCompletionReceipt({ version: 'pact-public-receipt.v1', transactionHash: 'bad' }));
  const receipt = { version: 'pact-public-receipt.v1', network: 'testnet', contractId: 'C' + 'A'.repeat(55),
    outcome: 'paid', transactionHash: 'a'.repeat(64) };
  assert.deepEqual(parsePublicCompletionReceipt({ ...receipt, terms: 'private' }), receipt);
});

test('builds verifiable receipt explorer links and distinguishes history/receipt types', () => {
  const receipt = { version: 'pact-public-receipt.v1', network: 'testnet', contractId: 'C' + 'A'.repeat(55),
    outcome: 'paid', transactionHash: 'a'.repeat(64) };
  assert.deepEqual(getPublicReceiptExplorerLinks(receipt), {
    transaction: `https://stellar.expert/explorer/testnet/tx/${receipt.transactionHash}`,
    contract: `https://stellar.expert/explorer/testnet/contract/${receipt.contractId}`,
  });
  assert.equal(describePaidHistoryType(), 'paid-history');
  assert.equal(describeReceiptHistoryType(receipt), 'pact-public-receipt.v1:paid');
});
