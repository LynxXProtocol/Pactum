import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { hexToBytes } from './index.ts';

test('decodes a prefixed 32-byte hash', () => {
  assert.deepEqual(hexToBytes('0x' + 'aF'.repeat(32)), new Uint8Array(32).fill(175));
});

test('rejects hashes of incorrect length and non-hex digits', () => {
  assert.throws(() => hexToBytes('aa'), /length/);
  assert.throws(() => hexToBytes('zz'.repeat(32)), /hexadecimal/);
});
