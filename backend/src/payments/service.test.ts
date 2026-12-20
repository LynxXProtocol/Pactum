import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import {
  FixedClock,
  sha256Hex,
  toBytes,
  type PactSnapshot,
  type SettlementPolicy,
} from '@pactum/settlement';
import { correlationIdMiddleware } from '../middleware/correlationId';
import { errorHandler } from '../middleware/errorHandler';
import { InMemoryPactStore, InMemoryPolicyStore, PaymentPactService } from './service';
import { createPaymentsRouter } from '../routes/payments';

const BUYER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const SELLER = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB665';
const ESCROW = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const POLICY_ID = 'policy-test-v1';

async function startTestApp() {
  const clock = new FixedClock(1_700_000_000);
  const policy: SettlementPolicy = {
    policyId: POLICY_ID,
    version: 1,
    revisionLimit: 5,
    deadlineGraceSeconds: 3600,
    supportedNetworks: ['testnet'],
    supportedAssets: ['native'],
    remedies: ['refund', 'dispute'],
  };
  const pact: PactSnapshot = {
    pactId: 'pact-int-001',
    network: 'testnet',
    asset: { code: 'XLM', issuer: null },
    amount: 100_000_000n,
    escrowAddress: ESCROW,
    buyer: BUYER,
    seller: SELLER,
    termsDigest: sha256Hex(toBytes('public-terms-digest')),
    dueAt: 1_700_010_000,
    fundingState: 'funded',
    lifecycle: 'active',
    acceptedPolicyId: POLICY_ID,
    acceptedPolicyVersion: 1,
  };

  const service = new PaymentPactService({
    pacts: new InMemoryPactStore([pact]),
    policies: new InMemoryPolicyStore([policy]),
    clock,
  });

  const app = express();
  app.use(correlationIdMiddleware);
  app.use(express.json());
  app.use('/api/v1/pacts', createPaymentsRouter(service));
  app.use(errorHandler);

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    clock,
    service,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

describe('PaymentPactService HTTP Integration (PACT-021)', () => {
  it('enforces authorization, idempotency, concurrency, malformed input, and recovery path', async () => {
    const ctx = await startTestApp();
    try {
      const deliveriesUrl = `${ctx.baseUrl}/api/v1/pacts/pact-int-001/deliveries`;

      // 1. Authorization: missing X-Actor-Address -> 401 UNAUTHORIZED
      const unauth = await fetch(deliveriesUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': 'k-unauth',
          'X-Correlation-Id': 'corr-unauth',
        },
        body: JSON.stringify({ expectedRevision: 1, content: 'v1', evidence: 'e1' }),
      });
      assert.equal(unauth.status, 401);
      const unauthBody = (await unauth.json()) as any;
      assert.equal(unauthBody.error.code, 'UNAUTHORIZED');
      assert.equal(unauthBody.error.correlationId, 'corr-unauth');

      // 2. Authorization: buyer calling seller endpoint -> 403 SELLER_ROLE_REQUIRED
      const wrongRole = await fetch(deliveriesUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Actor-Address': BUYER,
          'Idempotency-Key': 'k-wrong-role',
        },
        body: JSON.stringify({ expectedRevision: 1, content: 'v1', evidence: 'e1' }),
      });
      assert.equal(wrongRole.status, 403);
      assert.equal(((await wrongRole.json()) as any).error.code, 'SELLER_ROLE_REQUIRED');

      // 3. Malformed input: invalid JSON -> 400 INVALID_JSON
      const badJson = await fetch(deliveriesUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Actor-Address': SELLER,
          'Idempotency-Key': 'k-bad-json',
        },
        body: '{not-valid-json',
      });
      assert.equal(badJson.status, 400);
      assert.equal(((await badJson.json()) as any).error.code, 'INVALID_JSON');

      // 4. Seller submits revision 1 -> 201 Created
      const submit1 = await fetch(deliveriesUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Actor-Address': SELLER,
          'Idempotency-Key': 'k-rev1',
          'X-Correlation-Id': 'corr-rev1',
        },
        body: JSON.stringify({ expectedRevision: 1, content: 'deliverable-v1', evidence: 'ev-1' }),
      });
      assert.equal(submit1.status, 201);
      const submit1Body = (await submit1.json()) as any;
      assert.equal(submit1Body.duplicate, false);
      assert.equal(submit1Body.revision.revision, 1);
      assert.equal(submit1Body.correlationId, 'corr-rev1');

      // 5. Idempotent replay -> 200 OK duplicate=true
      const replay1 = await fetch(deliveriesUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Actor-Address': SELLER,
          'Idempotency-Key': 'k-rev1',
        },
        body: JSON.stringify({ expectedRevision: 1, content: 'deliverable-v1', evidence: 'ev-1' }),
      });
      assert.equal(replay1.status, 200);
      assert.equal(((await replay1.json()) as any).duplicate, true);

      // 6. Idempotency key reuse with different payload -> 409 IDEMPOTENCY_KEY_REUSED
      const keyReuse = await fetch(deliveriesUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Actor-Address': SELLER,
          'Idempotency-Key': 'k-rev1',
        },
        body: JSON.stringify({ expectedRevision: 1, content: 'tampered', evidence: 'ev-1' }),
      });
      assert.equal(keyReuse.status, 409);
      assert.equal(((await keyReuse.json()) as any).error.code, 'IDEMPOTENCY_KEY_REUSED');

      // 7. Concurrency: stale expectedRevision -> 409 REVISION_CONFLICT
      const stale = await fetch(deliveriesUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Actor-Address': SELLER,
          'Idempotency-Key': 'k-stale',
        },
        body: JSON.stringify({ expectedRevision: 1, content: 'deliverable-v2', evidence: 'ev-2' }),
      });
      assert.equal(stale.status, 409);
      const staleBody = (await stale.json()) as any;
      assert.equal(staleBody.error.code, 'REVISION_CONFLICT');
      assert.equal(staleBody.error.details.nextRevision, 2);

      // 8. Recovery path: seller submits revision 2, buyer approves revision 2
      const submit2 = await fetch(deliveriesUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Actor-Address': SELLER,
          'Idempotency-Key': 'k-rev2',
        },
        body: JSON.stringify({ expectedRevision: 2, content: 'deliverable-v2', evidence: 'ev-2' }),
      });
      assert.equal(submit2.status, 201);
      const rev2Digest = ((await submit2.json()) as any).revision.contentDigest;

      // Buyer tries to approve stale revision 1 -> 409 STALE_REVISION
      const staleApprove = await fetch(
        `${ctx.baseUrl}/api/v1/pacts/pact-int-001/deliveries/1/approve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Actor-Address': BUYER },
          body: JSON.stringify({ contentDigest: submit1Body.revision.contentDigest }),
        },
      );
      assert.equal(staleApprove.status, 409);
      assert.equal(((await staleApprove.json()) as any).error.code, 'STALE_REVISION');

      // Buyer approves latest revision 2 -> 200 OK
      const approve2 = await fetch(
        `${ctx.baseUrl}/api/v1/pacts/pact-int-001/deliveries/2/approve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Actor-Address': BUYER },
          body: JSON.stringify({ contentDigest: rev2Digest }),
        },
      );
      assert.equal(approve2.status, 200);
      assert.equal(((await approve2.json()) as any).approval.revision, 2);
      assert.equal(
        ctx.service.ledger.getSettlementApprovalState('pact-int-001').status,
        'approved',
      );
    } finally {
      await ctx.close();
    }
  });

  it('enforces deadline escalation eligibility and recovery when grace window elapses', async () => {
    const ctx = await startTestApp();
    try {
      const escUrl = `${ctx.baseUrl}/api/v1/pacts/pact-int-001/escalation`;

      // Before dueAt + grace -> 409 DEADLINE_NOT_ELAPSED
      const tooEarly = await fetch(escUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Actor-Address': BUYER },
        body: JSON.stringify({ remedy: 'refund' }),
      });
      assert.equal(tooEarly.status, 409);
      assert.equal(((await tooEarly.json()) as any).error.code, 'DEADLINE_NOT_ELAPSED');

      // Advance clock past dueAt (1_700_010_000) + grace (3600)
      ctx.clock.set(1_700_013_601);

      const openRes = await fetch(escUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Actor-Address': BUYER },
        body: JSON.stringify({ remedy: 'refund' }),
      });
      assert.equal(openRes.status, 201);
      assert.equal(((await openRes.json()) as any).escalation.status, 'open');

      const withdrawRes = await fetch(`${escUrl}/withdraw`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Actor-Address': BUYER },
        body: JSON.stringify({}),
      });
      assert.equal(withdrawRes.status, 200);
      assert.equal(((await withdrawRes.json()) as any).escalation.status, 'withdrawn');
    } finally {
      await ctx.close();
    }
  });
});
