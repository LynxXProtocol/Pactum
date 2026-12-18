/**
 * PACT-079 / issue #430: PostgreSQL delivery history store.
 *
 * Needs a disposable database because it truncates the delivery tables:
 *   PACTUM_DELIVERY_TEST_DATABASE_URL=postgres://... node --test <compiled file>
 * Applies migration 014 itself. Skipped when the variable is unset.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import {
  FixedClock,
  sha256Hex,
  toBytes,
  type DeliveryApproval,
  type PactSnapshot,
} from '@pactum/settlement';
import { PostgresDeliveryRevisionStore, type StoredDeliveryRevision } from './deliveryStore';
import { InMemoryPactStore, InMemoryPolicyStore, PaymentPactService } from './service';

const connectionString = process.env.PACTUM_DELIVERY_TEST_DATABASE_URL;
const SELLER = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB665';
const BUYER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const PACT = 'pact-079-pg';

function migrationSql(): string {
  const candidates = [
    path.resolve(__dirname, '../../../src/db/migrations/014_delivery_revisions.sql'),
    path.resolve(__dirname, '../db/migrations/014_delivery_revisions.sql'),
  ];
  const found = candidates.find((file) => fs.existsSync(file));
  if (!found) throw new Error('migration 014_delivery_revisions.sql not found');
  return fs.readFileSync(found, 'utf8');
}

function revision(n: number, previous: StoredDeliveryRevision | null, key = `key-${n}`) {
  return {
    pactId: PACT,
    revision: n,
    seller: SELLER,
    contentDigest: sha256Hex(toBytes(`content-${n}-${key}`)),
    evidenceDigest: sha256Hex(toBytes(`evidence-${n}`)),
    submittedAt: 1_700_000_000 + n,
    previousRevision: previous?.revision ?? null,
    previousContentDigest: previous?.contentDigest ?? null,
    idempotencyKey: key,
    evidence: [
      {
        evidenceId: `ev-b-${n}`,
        version: 2,
        sha256: sha256Hex(toBytes(`b-${n}`)),
        contentType: 'image/png',
        sizeBytes: 2048,
      },
      {
        evidenceId: `ev-a-${n}`,
        version: 1,
        sha256: sha256Hex(toBytes(`a-${n}`)),
        contentType: 'application/pdf',
        sizeBytes: 1024,
      },
    ],
  } satisfies StoredDeliveryRevision;
}

describe('PostgresDeliveryRevisionStore', { skip: !connectionString }, () => {
  let pool: Pool;
  let store: PostgresDeliveryRevisionStore;

  before(async () => {
    pool = new Pool({ connectionString });
    await pool.query(migrationSql());
    // Applying the migration twice must be harmless.
    await pool.query(migrationSql());
    store = new PostgresDeliveryRevisionStore(pool);
  });

  beforeEach(async () => {
    // TRUNCATE does not fire the row-level append-only triggers.
    await pool.query(
      'TRUNCATE pact_delivery_approvals, pact_delivery_revision_evidence, pact_delivery_revisions',
    );
  });

  after(async () => {
    await pool?.end();
  });

  it('round-trips revisions, evidence links and approvals in order', async () => {
    const r1 = revision(1, null);
    const r2 = revision(2, r1);
    assert.equal(await store.appendRevision(r1), 'inserted');
    assert.equal(await store.appendRevision(r2), 'inserted');
    const approval: DeliveryApproval = {
      pactId: PACT,
      revision: 2,
      contentDigest: r2.contentDigest,
      buyer: BUYER,
      approvedAt: 1_700_000_100,
    };
    assert.equal(await store.appendApproval(approval), 'inserted');

    const history = await store.loadHistory(PACT);
    assert.deepEqual(
      history.revisions.map((r) => ({ ...r, evidence: [...r.evidence] })),
      [r1, r2].map((r) => ({
        ...r,
        evidence: [...r.evidence].sort((a, b) => a.evidenceId.localeCompare(b.evidenceId)),
      })),
    );
    assert.deepEqual(history.approvals, [approval]);
    assert.deepEqual(await store.loadHistory('pact-unknown'), {
      pactId: 'pact-unknown',
      revisions: [],
      approvals: [],
    });
  });

  it('reports conflicts for a taken revision, a reused key or a missing predecessor', async () => {
    const r1 = revision(1, null);
    assert.equal(await store.appendRevision(r1), 'inserted');
    assert.equal(await store.appendRevision(revision(1, null, 'other-key')), 'conflict');
    const r2 = revision(2, r1);
    assert.equal(await store.appendRevision({ ...r2, idempotencyKey: 'key-1' }), 'conflict');
    const orphan = { ...revision(3, r2), previousRevision: 2 };
    assert.equal(await store.appendRevision(orphan), 'conflict');
    // A failed append leaves no partial evidence rows behind.
    const links = await pool.query(
      'SELECT count(*)::int AS n FROM pact_delivery_revision_evidence',
    );
    assert.equal(links.rows[0].n, 2);
  });

  it('rejects malformed rows with the schema checks', async () => {
    await assert.rejects(store.appendRevision({ ...revision(1, null), contentDigest: 'XYZ' }));
    await assert.rejects(
      store.appendRevision({ ...revision(2, revision(1, null)), previousRevision: null }),
    );
  });

  it('lets exactly one concurrent writer store a revision number', async () => {
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, (_, i) => store.appendRevision(revision(1, null, `race-${i}`))),
    );
    assert.equal(outcomes.filter((o) => o === 'inserted').length, 1);
    assert.equal(outcomes.filter((o) => o === 'conflict').length, 7);
  });

  it('only approves the latest revision, once', async () => {
    const r1 = revision(1, null);
    await store.appendRevision(r1);
    const approve1: DeliveryApproval = {
      pactId: PACT,
      revision: 1,
      contentDigest: r1.contentDigest,
      buyer: BUYER,
      approvedAt: 1,
    };
    assert.equal(await store.appendApproval(approve1), 'inserted');
    assert.equal(await store.appendApproval(approve1), 'conflict');
    await store.appendRevision(revision(2, r1));
    const stale = { ...approve1, revision: 1 };
    await pool.query('TRUNCATE pact_delivery_approvals');
    assert.equal(await store.appendApproval(stale), 'conflict');
  });

  it('keeps history append-only', async () => {
    await store.appendRevision(revision(1, null));
    await assert.rejects(
      pool.query("UPDATE pact_delivery_revisions SET seller = 'x' WHERE pact_id = $1", [PACT]),
      /append-only/,
    );
    await assert.rejects(
      pool.query('DELETE FROM pact_delivery_revision_evidence WHERE pact_id = $1', [PACT]),
      /append-only/,
    );
  });

  it('serves the delivery commands across a service restart', async () => {
    const pact: PactSnapshot = {
      pactId: PACT,
      network: 'testnet',
      asset: { code: 'XLM', issuer: null },
      amount: 1n,
      escrowAddress: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      buyer: BUYER,
      seller: SELLER,
      termsDigest: sha256Hex(toBytes('terms')),
      dueAt: 1_700_010_000,
      fundingState: 'funded',
      lifecycle: 'active',
      acceptedPolicyId: 'p',
      acceptedPolicyVersion: 1,
    };
    const make = () =>
      new PaymentPactService({
        pacts: new InMemoryPactStore([pact]),
        policies: new InMemoryPolicyStore([
          {
            policyId: 'p',
            version: 1,
            revisionLimit: 3,
            deadlineGraceSeconds: 60,
            supportedNetworks: ['testnet'],
            supportedAssets: ['native'],
            remedies: ['refund'],
          },
        ]),
        clock: new FixedClock(1_700_000_000),
        deliveries: new PostgresDeliveryRevisionStore(pool),
      });

    const first = await make().submitDelivery({
      pactId: PACT,
      actor: SELLER,
      expectedRevision: 1,
      content: 'v1',
      evidence: 'e1',
      idempotencyKey: 'pg-1',
    });
    assert.equal(first.duplicate, false);

    const restarted = make();
    const replay = await restarted.submitDelivery({
      pactId: PACT,
      actor: SELLER,
      expectedRevision: 1,
      content: 'v1',
      evidence: 'e1',
      idempotencyKey: 'pg-1',
    });
    assert.equal(replay.duplicate, true);
    const second = await restarted.submitDelivery({
      pactId: PACT,
      actor: SELLER,
      expectedRevision: 2,
      content: 'v2',
      evidence: 'e2',
      idempotencyKey: 'pg-2',
    });
    assert.equal(second.revision.previousContentDigest, first.revision.contentDigest);
    await restarted.approveDelivery({
      pactId: PACT,
      actor: BUYER,
      revision: 2,
      contentDigest: second.revision.contentDigest,
    });
    assert.equal((await make().getSettlementApprovalState(PACT)).status, 'approved');
  });
});
