import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactReceiptPath } from './receiptPath';

test('redacts receipt capabilities in both API mounts and strips query strings', () => {
  for (const prefix of ['/pacts/public-receipts', '/api/pacts/public-receipts']) {
    assert.equal(redactReceiptPath(prefix + '/secret?x=secret'), prefix + '/:token');
    assert.equal(redactReceiptPath(prefix + '?token=secret'), prefix);
    assert.equal(redactReceiptPath(prefix + '/malformed'), prefix + '/:token');
    assert.equal(redactReceiptPath(prefix + '/secret/extra?x=secret'), prefix + '/:token');
    assert.equal(redactReceiptPath(prefix + '/secret/'), prefix + '/:token');
  }
  assert.equal(redactReceiptPath('/health'), '/health');
});
