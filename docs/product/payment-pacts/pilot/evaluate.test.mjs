import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { evaluate } from './evaluate.mjs';
const fixture = JSON.parse(await readFile(new URL('./fixture.synthetic.json', import.meta.url)));
test('reports synthetic observations without presenting them as real', () => {
  const r = evaluate(fixture);
  assert.equal(r.status, 'fixture_only');
  assert.equal(r.roles.buyer.completed, 1);
  assert.equal(r.roles.seller.dropouts, 1);
  assert.equal(r.roles.seller.comprehension.heldFunds.correct, 0);
  assert.equal(r.findings[0].severity, 'blocker');
});
test('requires both roles for observed evidence', () => {
  assert.equal(evaluate({ ...fixture, source: 'observed', sessions: [] }).status, 'insufficient_evidence');
});
test('rejects duplicate sessions and missing dropout reasons', () => {
  assert.throws(() => evaluate({ ...fixture, sessions: [fixture.sessions[0], fixture.sessions[0]] }));
  assert.throws(() => evaluate({ ...fixture, sessions: [{ ...fixture.sessions[1], dropoutReason: undefined }] }));
});
