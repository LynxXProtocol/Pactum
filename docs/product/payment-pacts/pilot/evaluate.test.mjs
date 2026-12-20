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

test('reports dropout reasons and prioritizes blockers by affected sessions', () => {
  const r = evaluate(fixture);
  assert.equal(r.roles.seller.dropoutReasons.confusion, 1);
  assert.deepEqual(r.prioritizedFindings, [{
    severity: 'blocker', task: 'payment', code: 'held_funds_unclear', affectedSessions: 1,
  }]);
});

test('observed sessions without assessment coverage remain insufficient', () => {
  const incomplete = structuredClone(fixture);
  incomplete.source = 'observed';
  assert.equal(evaluate(incomplete).status, 'insufficient_evidence');
  incomplete.sessions[1].tasks.dispute = true;
  incomplete.sessions[1].comprehension.fees = false;
  incomplete.sessions[1].comprehension.disputes = false;
  assert.equal(evaluate(incomplete).status, 'observations_recorded');
});

test('counts each session once when a finding is repeated', () => {
  const repeated = structuredClone(fixture);
  repeated.sessions[1].findings.push({ ...repeated.sessions[1].findings[0] });
  assert.equal(evaluate(repeated).prioritizedFindings[0].affectedSessions, 1);
});

test('rejects unexpected fields at every level to protect study privacy', () => {
  const mutations = [
    data => { data.contactEmail = 'synthetic@example.test'; },
    data => { data.sessions[0].walletAddress = 'synthetic'; },
    data => { data.sessions[0].tasks.notes = 'synthetic'; },
    data => { data.sessions[0].comprehension.raw = 'synthetic'; },
    data => { data.sessions[1].findings[0].quote = 'synthetic'; },
  ];
  for (const mutate of mutations) {
    const data = structuredClone(fixture);
    mutate(data);
    assert.throws(() => evaluate(data));
  }
});
