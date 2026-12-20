import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { Pool } from 'pg';
import { PostgresReceiptLinkStore, type ReceiptLink } from './publicReceipts';

const connectionString = process.env.PACTUM_RECEIPTS_TEST_DATABASE_URL;

test(
  'receipt links persist, deduplicate and revoke in PostgreSQL',
  { skip: !connectionString },
  async () => {
    const schema = 'receipt_test_' + randomBytes(8).toString('hex');
    const admin = new Pool({ connectionString });
    const pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      const migration = await readFile(
        join(__dirname, '../../db/migrations/016_public_completion_receipts.sql'),
        'utf8',
      );
      await pool.query(migration);
      const store = new PostgresReceiptLinkStore(pool);
      const link: ReceiptLink = {
        token: 'A'.repeat(43),
        owner: 'synthetic-owner',
        pactId: 'synthetic-pact',
        fingerprint: 'a'.repeat(64),
        revoked: false,
      };
      const [first, second] = await Promise.all([
        store.create(link),
        store.create({ ...link, token: 'B'.repeat(43) }),
      ]);
      assert.equal(first.token, second.token);
      assert.deepEqual(await store.get(first.token), first);
      await assert.rejects(
        store.create({ ...link, token: 'C'.repeat(43), fingerprint: 'b'.repeat(64) }),
        /evidence changed/,
      );
      assert.equal(await store.revoke(first.token, 'other-owner'), false);
      assert.equal(await store.revoke(first.token, link.owner), true);
      assert.equal((await store.get(first.token))?.revoked, true);
      const replacement = await store.create({ ...link, token: 'D'.repeat(43) });
      assert.equal(replacement.token, 'D'.repeat(43));
      assert.equal((await store.get(first.token))?.revoked, true);
    } finally {
      await pool.end();
      try {
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await admin.end();
      }
    }
  },
);
