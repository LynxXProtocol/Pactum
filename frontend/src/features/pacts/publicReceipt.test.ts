import { describe, test } from 'vitest';
import assert from 'node:assert/strict';
import { parsePublicReceipt, isReceiptToken, receiptExplorerLink } from './publicReceipt';

const CONTRACT_ID = 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';
const receipt = { version: 'pact-public-receipt.v1', network: 'testnet', contractId: CONTRACT_ID,
  outcome: 'paid', transactionHash: 'a'.repeat(64) } as const;

describe('public receipt evidence', () => {
  test('allowlists public evidence and generates a network-specific explorer URL', () => {
    assert.deepEqual(parsePublicReceipt({ ...receipt, privateTerms: 'hidden' }), receipt);
    const link = receiptExplorerLink(receipt, 'tx');
    assert.equal(link.state, 'ready');
    assert.equal(link.state === 'ready' && link.url, 'https://stellar.expert/explorer/testnet/tx/' + receipt.transactionHash);
    const contractLink = receiptExplorerLink(receipt, 'contract');
    assert.equal(contractLink.state === 'ready' && contractLink.url,
      'https://stellar.expert/explorer/testnet/contract/' + receipt.contractId);
  });

  test('uses the mainnet explorer slug for mainnet receipts', () => {
    const mainnet = { ...receipt, network: 'mainnet' } as const;
    const link = receiptExplorerLink(mainnet, 'tx');
    assert.equal(link.state === 'ready' && link.url,
      'https://stellar.expert/explorer/public/tx/' + receipt.transactionHash);
  });

  test('rejects unsupported evidence and malformed tokens', () => {
    for (const change of [{ version: 'old' }, { network: 'unknown' }, { contractId: '../bad' },
      { contractId: 'C' + 'A'.repeat(55) }, { outcome: 'refunded' }, { transactionHash: 'bad' },
      { transactionHash: 'z'.repeat(64) }]) assert.equal(parsePublicReceipt({ ...receipt, ...change }), null);
    assert.equal(isReceiptToken('bad'), false);
    assert.equal(isReceiptToken('A'.repeat(43)), true);
  });
});
