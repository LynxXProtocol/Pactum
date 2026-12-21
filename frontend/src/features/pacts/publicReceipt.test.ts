import { test } from 'vitest';
import assert from 'node:assert/strict';
import { parsePublicReceipt, isReceiptToken, receiptExplorerUrl } from './publicReceipt';
const receipt = { version: 'pact-public-receipt.v1', network: 'testnet', contractId: 'C' + 'A'.repeat(55),
  outcome: 'paid', transactionHash: 'a'.repeat(64) } as const;
test('allowlists public evidence and generates a network-specific explorer URL', () => {
  assert.deepEqual(parsePublicReceipt({ ...receipt, privateTerms: 'hidden' }), receipt);
  assert.equal(receiptExplorerUrl(receipt, 'tx'), 'https://stellar.expert/explorer/testnet/tx/' + receipt.transactionHash);
});
test('rejects unsupported evidence and malformed tokens', () => {
  for (const change of [{ version: 'old' }, { network: 'unknown' }, { contractId: '../bad' },
    { outcome: 'refunded' }, { transactionHash: 'bad' }]) assert.equal(parsePublicReceipt({ ...receipt, ...change }), null);
  assert.equal(isReceiptToken('bad'), false);
  assert.equal(isReceiptToken('A'.repeat(43)), true);
});
