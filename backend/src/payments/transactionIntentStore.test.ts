import { describe, it, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import {
  TransactionIntentStore,
  IntentStoreError,
  type IntentSecurityBoundary,
} from './transactionIntentStore';

const connectionString = process.env.PACTUM_INTENT_TEST_DATABASE_URL;
describe('transaction intent storage integration', { skip: !connectionString }, () => {
  const pool = new Pool({ connectionString });
  const scope = { actor: 'buyer', pactId: 'pact-1', action: 'release' };
  const security: IntentSecurityBoundary = {
    async authorize(principal, requested) {
      if (principal !== requested.actor) throw new Error('unauthorized');
    },
    async verifyUnsigned(_scope, envelope) {
      if (!['YWJj', 'ZGVm'].includes(envelope)) throw new Error('invalid unsigned transaction');
    },
    async verifyOutcome(_scope, _envelope, outcome) {
      if (outcome.ledger !== 25) throw new Error('unverified chain outcome');
    },
  };
  const store = new TransactionIntentStore(pool, security);
  before(async () => {
    await pool.query(readFileSync('backend/src/db/migrations/012_transaction_intents.sql', 'utf8'));
    await pool.query(
      'TRUNCATE pact_transaction_outcomes, pact_transaction_intents RESTART IDENTITY',
    );
  });
  after(async () => {
    await pool.end();
  });
  it('reserves once under concurrency and survives a new store instance', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, () => store.reserve('buyer', scope, 'key-1', 'YWJj')),
    );
    assert.equal(results.filter((result) => !result.duplicate).length, 1);
    assert.equal(new Set(results.map((result) => result.intent.id)).size, 1);
    assert.equal(
      (await new TransactionIntentStore(pool, security).get('buyer', scope, 'key-1'))
        .unsignedEnvelope,
      'YWJj',
    );
    await assert.rejects(
      store.reserve('buyer', scope, 'key-1', 'ZGVm'),
      (e: unknown) => e instanceof IntentStoreError && e.code === 'KEY_REUSED',
    );
  });
  it('enforces actor scope and keeps action namespaces separate', async () => {
    await assert.rejects(store.get('intruder', scope, 'key-1'), /unauthorized/);
    await assert.rejects(
      store.get('buyer', { ...scope, action: 'refund' }, 'key-1'),
      (e: unknown) => e instanceof IntentStoreError && e.code === 'NOT_FOUND',
    );
    const other = await store.reserve('buyer', { ...scope, action: 'refund' }, 'key-1', 'YWJj');
    assert.equal(other.duplicate, false);
  });
  it('stores only verified canonical outcomes and rejects conflicting replay', async () => {
    const outcome = { transactionHash: 'a'.repeat(64), ledger: 25, outcome: 'confirmed' as const };
    await assert.rejects(
      store.recordOutcome('buyer', scope, 'key-1', { ...outcome, ledger: 1 }),
      /unverified/,
    );
    assert.equal((await store.get('buyer', scope, 'key-1')).outcome, null);
    const results = await Promise.all([
      store.recordOutcome('buyer', scope, 'key-1', outcome),
      store.recordOutcome('buyer', scope, 'key-1', outcome),
    ]);
    assert.deepEqual(results[0].outcome, outcome);
    await assert.rejects(
      store.recordOutcome('buyer', scope, 'key-1', { ...outcome, transactionHash: 'b'.repeat(64) }),
      (e: unknown) => e instanceof IntentStoreError && e.code === 'OUTCOME_CONFLICT',
    );
    await assert.rejects(
      store.recordOutcome('buyer', { ...scope, action: 'refund' }, 'key-1', outcome),
      (e: unknown) => e instanceof IntentStoreError && e.code === 'OUTCOME_CONFLICT',
    );
  });
  it('rejects unverified unsigned data and malformed input', async () => {
    await assert.rejects(store.reserve('buyer', scope, 'bad-key', 'aGVsbG8='), /invalid unsigned/);
    await assert.rejects(
      store.reserve('buyer', scope, '', 'YWJj'),
      (e: unknown) => e instanceof IntentStoreError && e.code === 'INVALID_INPUT',
    );
    await assert.rejects(
      store.reserve('buyer', { ...scope, actor: 'S' + 'A'.repeat(55) }, 'key', 'YWJj'),
      (e: unknown) => e instanceof IntentStoreError && e.code === 'INVALID_INPUT',
    );
  });
});
