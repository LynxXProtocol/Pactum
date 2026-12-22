import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

const migration = readFileSync(
  join(__dirname, 'migrations', '022_payment_domain_relational_schema.sql'),
  'utf8',
);

describe('Payment-domain relational schema contract (PACT-069)', () => {
  it('uses exact numeric amounts, versioned ownership, scoped idempotency, and append-only references', () => {
    assert.match(migration, /amount_base_units\s+NUMERIC NOT NULL CHECK/);
    assert.match(migration, /amount_base_units = trunc\(amount_base_units\)/);
    assert.match(migration, /PRIMARY KEY \(pact_id, version, party_role\)/);
    assert.match(migration, /UNIQUE \(pact_id, operation, idempotency_key\)/);
    assert.match(migration, /payment_audit_references_append_only/);
    assert.match(migration, /pact_delivery_revisions_payment_pact_fk/);
    assert.doesNotMatch(migration, /CREATE TABLE IF NOT EXISTS (?:commitment_index|reputation)/);
  });
});

const connectionString = process.env.PACTUM_PAYMENT_SCHEMA_TEST_DATABASE_URL;

describe(
  'Payment-domain relational schema PostgreSQL integration (PACT-069)',
  { skip: !connectionString },
  () => {
    const schema = `payment_schema_${randomUUID().replace(/-/g, '')}`;
    let adminPool: Pool | undefined;
    let pool: Pool | undefined;

    before(async () => {
      adminPool = new Pool({ connectionString });
      await adminPool.query(`CREATE SCHEMA "${schema}"`);
      pool = new Pool({
        connectionString,
        options: `-c search_path=${schema}`,
      });

      await pool.query(`
        CREATE TABLE payment_pacts (
          pact_id VARCHAR(128) PRIMARY KEY,
          agreement_state VARCHAR(16) NOT NULL,
          funding_state VARCHAR(24) NOT NULL,
          lifecycle VARCHAR(16) NOT NULL,
          buyer VARCHAR(64),
          seller VARCHAR(64),
          resolver VARCHAR(64),
          terms_digest CHAR(64) NOT NULL,
          amount_base_units NUMERIC(39, 0) NOT NULL,
          asset_code VARCHAR(16) NOT NULL,
          asset_issuer VARCHAR(64),
          network VARCHAR(32) NOT NULL,
          due_at TIMESTAMPTZ NOT NULL,
          escrow_address VARCHAR(128),
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL
        );
        CREATE TABLE payment_events (
          event_id BIGSERIAL PRIMARY KEY,
          pact_id VARCHAR(128) NOT NULL
        );
        CREATE TABLE pact_delivery_revisions (
          pact_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          PRIMARY KEY (pact_id, revision)
        );
        INSERT INTO payment_pacts (
          pact_id, agreement_state, funding_state, lifecycle, buyer, seller,
          terms_digest, amount_base_units, asset_code, network, due_at,
          escrow_address, created_at, updated_at
        ) VALUES (
          'payment-contract-1', 'accepted', 'awaiting_funding', 'active',
          'G-BUYER-1', 'G-SELLER-1',
          '${'a'.repeat(64)}', '90071992547409931234567890', 'USDC', 'testnet',
          '2026-12-31T00:00:00Z', 'C-ESCROW-1', NOW(), NOW()
        );
      `);
      await pool.query(migration);
    });

    const getPool = (): Pool => {
      if (!pool) throw new Error('Test PostgreSQL pool has not been initialized');
      return pool;
    };

    after(async () => {
      if (pool) await pool.end();
      if (adminPool) {
        await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        await adminPool.end();
      }
    });

    it('backfills exact agreement, party, accepted-version, and escrow data', async () => {
      const version = await getPool().query(
        `SELECT amount_base_units::text AS amount, accepted_at
         FROM payment_pact_versions WHERE pact_id = $1 AND version = 1`,
        ['payment-contract-1'],
      );
      assert.equal(version.rows[0].amount, '90071992547409931234567890');
      assert.equal(version.rows[0].accepted_at, null);

      const aggregate = await getPool().query(
        `SELECT accepted_version, accepted_at
         FROM payment_pacts WHERE pact_id = $1`,
        ['payment-contract-1'],
      );
      assert.equal(aggregate.rows[0].accepted_version, 1);
      assert.equal(aggregate.rows[0].accepted_at, null);

      const parties = await getPool().query(
        `SELECT party_role, party_address FROM payment_pact_parties
         WHERE pact_id = $1 ORDER BY party_role`,
        ['payment-contract-1'],
      );
      assert.deepEqual(parties.rows, [
        { party_role: 'buyer', party_address: 'G-BUYER-1' },
        { party_role: 'seller', party_address: 'G-SELLER-1' },
      ]);

      const binding = await getPool().query(
        `SELECT count(*)::text AS count FROM payment_escrow_bindings WHERE pact_id = $1`,
        ['payment-contract-1'],
      );
      assert.equal(binding.rows[0].count, '0');
    });

    it('rejects fractional amounts and attempts by non-parties', async () => {
      await assert.rejects(
        getPool().query(
          `INSERT INTO payment_attempts (
             attempt_id, pact_id, version, actor_role, actor_address, operation,
             attempt_number, idempotency_key, request_fingerprint, amount_base_units, network
           ) VALUES ($1, $2, 1, 'buyer', 'G-BUYER-1', 'fund', 99, 'fractional',
                     $3, '1.5', 'testnet')`,
          ['attempt-fractional', 'payment-contract-1', 'b'.repeat(64)],
        ),
        (error: unknown) =>
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === '23514',
      );

      await assert.rejects(
        getPool().query(
          `INSERT INTO payment_attempts (
             attempt_id, pact_id, version, actor_role, actor_address, operation,
             attempt_number, idempotency_key, request_fingerprint, amount_base_units, network
           ) VALUES ($1, $2, 1, 'buyer', 'G-OUTSIDER', 'fund', 100, 'outsider',
                     $3, 10, 'testnet')`,
          ['attempt-outsider', 'payment-contract-1', 'c'.repeat(64)],
        ),
        (error: unknown) =>
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === '23503',
      );
    });

    it('reserves an idempotency scope once under concurrency and recovers the attempt', async () => {
      const fingerprint = 'd'.repeat(64);
      const insert = () =>
        getPool().query(
          `INSERT INTO payment_attempts (
             attempt_id, pact_id, version, actor_role, actor_address, operation,
             attempt_number, idempotency_key, request_fingerprint, amount_base_units, network
           ) VALUES ($1, $2, 1, 'buyer', 'G-BUYER-1', 'fund', 1, 'fund-key-1',
                     $3, '90071992547409931234567890', 'testnet')
           ON CONFLICT (pact_id, operation, idempotency_key) DO NOTHING
           RETURNING attempt_id`,
          [`attempt-${randomUUID()}`, 'payment-contract-1', fingerprint],
        );

      const results = await Promise.all(Array.from({ length: 8 }, insert));
      assert.equal(results.reduce((total, result) => total + (result.rowCount ?? 0), 0), 1);

      const recovered = await getPool().query(
        `SELECT attempt_id, request_fingerprint, amount_base_units::text AS amount
         FROM payment_attempts
         WHERE pact_id = $1 AND operation = 'fund' AND idempotency_key = $2`,
        ['payment-contract-1', 'fund-key-1'],
      );
      assert.equal(recovered.rows.length, 1);
      assert.equal(recovered.rows[0].request_fingerprint, fingerprint);
      assert.equal(recovered.rows[0].amount, '90071992547409931234567890');
    });

    it('enforces legal state transitions and retains typed audit references', async () => {
      const attempt = await getPool().query(
        `SELECT attempt_id FROM payment_attempts
         WHERE pact_id = $1 AND idempotency_key = 'fund-key-1'`,
        ['payment-contract-1'],
      );
      const attemptId = attempt.rows[0].attempt_id as string;
      await getPool().query(
        `UPDATE payment_attempts
         SET status = 'submitted', submitted_at = NOW()
         WHERE pact_id = $1 AND attempt_id = $2`,
        ['payment-contract-1', attemptId],
      );
      await getPool().query(
        `UPDATE payment_attempts
         SET status = 'confirmed', transaction_hash = $3, completed_at = NOW()
         WHERE pact_id = $1 AND attempt_id = $2`,
        ['payment-contract-1', attemptId, 'chain-tx-1'],
      );

      await assert.rejects(
        getPool().query(
          `UPDATE payment_attempts SET status = 'failed'
           WHERE pact_id = $1 AND attempt_id = $2`,
          ['payment-contract-1', attemptId],
        ),
        /Terminal payment attempts cannot be modified/,
      );

      const event = await getPool().query(
        `INSERT INTO payment_events (pact_id) VALUES ($1) RETURNING event_id`,
        ['payment-contract-1'],
      );
      await getPool().query(
        `INSERT INTO payment_escrow_bindings (
           binding_id, pact_id, version, terms_digest, network, escrow_address,
           binding_reference, provider_version, bound_at
         ) VALUES ('binding-1', $1, 1, $2, 'testnet', 'C-ESCROW-1',
                   'payment-contract-1', 'provider-v1', NOW())`,
        ['payment-contract-1', 'a'.repeat(64)],
      );
      await getPool().query(
        `INSERT INTO pact_delivery_revisions (pact_id, revision)
         VALUES ('payment-contract-1', 1)`,
      );
      await getPool().query(
        `INSERT INTO payment_audit_references (
           audit_reference_id, pact_id, source_kind, event_id,
           reference_kind, reference_id
         ) VALUES ('audit-event-1', $1, 'event', $2, 'ledger_event', 'tx:event:1')`,
        ['payment-contract-1', event.rows[0].event_id],
      );
      await getPool().query(
        `INSERT INTO payment_audit_references (
           audit_reference_id, pact_id, source_kind, delivery_revision,
           reference_kind, reference_id
         ) VALUES ('audit-delivery-1', $1, 'delivery_revision', 1,
                   'delivery_revision', 'payment-contract-1:1')`,
        ['payment-contract-1'],
      );

      await assert.rejects(
        getPool().query(
          `INSERT INTO payment_audit_references (
             audit_reference_id, pact_id, source_kind, reference_kind, reference_id
           ) VALUES ('audit-malformed-1', $1, 'delivery_revision',
                     'delivery_revision', 'missing-revision')`,
          ['payment-contract-1'],
        ),
        (error: unknown) =>
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === '23514',
      );
    });
  },
);
