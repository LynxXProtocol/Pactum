import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkEndpoints, splitFences, validateOperationsHandbook } from './check-operations-handbook.mjs';

test('the operations handbook satisfies its repository checks', () => {
  const result = validateOperationsHandbook();
  assert.equal(result.valid, true, result.errors.join('\n'));
});

test('missing handbook and unknown endpoints fail validation', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'handbook-test-'));
  try {
    assert.equal(validateOperationsHandbook({ rootDir }).valid, false);
    assert.equal(checkEndpoints(['/missing-endpoint'], rootDir).errors.length, 1);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('fenced commands are separated from prose', () => {
  assert.deepEqual(splitFences('Intro\n```sh\nnpm test\n```'), { prose: 'Intro', fences: ['npm test'] });
});
