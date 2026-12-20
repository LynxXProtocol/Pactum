import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { Pool } from 'pg';
import { startIntegrationDatabase, stopIntegrationDatabase, IntegrationDatabase } from '../setup';
import { createCommitmentsRouter } from '../../src/routes/commitments';
import { AuthService, InMemoryAuthStore } from '../../src/auth';
import { Keypair } from '@stellar/stellar-sdk';

// We need to override the pool imported in commitmentsRouter.
// Since it's a singleton in src/db/timescale.ts, the easiest way is to mock it.
// However, since we're using real integration tests, we can just point the timescale module's pool
// to our integration pool if possible, or just mock the route handler directly.
// Actually, we can just replace the pool object in timescale.ts during tests!
import pool from '../../src/db/timescale';

describe('Commitments API Integration', () => {
  let db: IntegrationDatabase;
  let app: express.Express;
  let server: any;
  let port: number;
  let originalQuery: any;
  const issuer = Keypair.random();
  let sessionToken: string;

  before(async () => {
    db = await startIntegrationDatabase();

    // Override the pool.query used by the router with our integration DB pool
    originalQuery = pool.query;
    pool.query = db.pool.query.bind(db.pool);

    app = express();
    app.use(express.json());
    const auth = new AuthService({
      store: new InMemoryAuthStore(),
      sessionSecret: 'integration-session-secret-0123456789',
    });
    const challenge = await auth.issueChallenge({
      address: issuer.publicKey(),
      purpose: 'auth_session',
    });
    const session = await auth.verifyChallengeAndCreateSession({
      challengeId: challenge.challengeId,
      address: issuer.publicKey(),
      signature: issuer.sign(Buffer.from(challenge.message, 'utf8')).toString('base64'),
    });
    sessionToken = session.token;
    app.use('/commitments', createCommitmentsRouter(auth));

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        port = server.address().port;
        resolve();
      });
    });
  });

  after(async () => {
    pool.query = originalQuery;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await stopIntegrationDatabase(db);
  });

  it('POST /commitments should insert an optimistic commitment into commitment_outcomes', async () => {
    const payload = {
      issuer: issuer.publicKey(),
      counterparty: 'GCATS5YOVB6ROX2WUNKGNQ2MP3GMXDMKSG2O4N5CLX3A6W4PZGZZI55U',
      terms_hash: 'abc123def456',
      due_at: Math.floor(Date.now() / 1000) + 86400, // tomorrow
    };

    const unauthorized = await fetch(`http://localhost:${port}/commitments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(unauthorized.status, 401);
    const res = await fetch(`http://localhost:${port}/commitments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
      body: JSON.stringify(payload),
    });

    assert.equal(res.status, 201);
    const body = (await res.json()) as { id: string; status: string };
    assert.match(body.id, /^[0-9]+$/);
    assert.equal(body.status, 'Pending');

    // Assert a row landed in commitment_outcomes
    const { rows } = await db.pool.query(
      'SELECT * FROM commitment_outcomes WHERE commitment_id = $1',
      [body.id.toString()],
    );
    assert.equal(rows.length, 1);
    const row = rows[0];

    assert.equal(row.party_a, payload.issuer);
    assert.equal(row.party_b, payload.counterparty);
    assert.equal(row.status, 'pending');
    assert.equal(row.outcome, 'pending');
  });
});
