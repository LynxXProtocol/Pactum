/**
 * PACT-079 / issue #430: delivery and revision API commands.
 *
 * HTTP-level tests for evidence linking, seller/funded/active enforcement,
 * retained revision references, stale-revision conflicts, idempotency,
 * concurrency, durable recovery and bearer authentication. All data is
 * synthetic.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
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
import { EvidenceService, InMemoryEvidenceStore } from '../evidence/evidenceService';
import { createPaymentsRouter, type PaymentsRouterAuth } from '../routes/payments';
import { AuthUnauthorizedError, type AuthenticatedSubject } from '../auth/types';
import { InMemoryPactStore, InMemoryPolicyStore, PaymentPactService } from './service';
import {
  InMemoryDeliveryRevisionStore,
  type DeliveryRevisionStore,
  type StoredDeliveryRevision,
} from './deliveryStore';
import { buildEvidenceManifest, type EvidenceMetadataReader } from './evidenceReferences';

const BUYER = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const SELLER = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB665';
const SELLER_LINKED = 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const OUTSIDER = 'GDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD';
const ESCROW = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const POLICY_ID = 'policy-pact-079-v1';
const PACT_ID = 'pact-079-funded';
const OTHER_PACT_ID = 'pact-079-other';
const PRIVATE_CONTENT = 'synthetic-private-deliverable-body';

const policy: SettlementPolicy = {
  policyId: POLICY_ID,
  version: 1,
  revisionLimit: 5,
  deadlineGraceSeconds: 3600,
  supportedNetworks: ['testnet'],
  supportedAssets: ['native'],
  remedies: ['refund', 'dispute'],
};

function makePact(overrides: Partial<PactSnapshot> = {}): PactSnapshot {
  return {
    pactId: PACT_ID,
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
    ...overrides,
  };
}

const SESSIONS: Record<string, AuthenticatedSubject> = {
  'seller-token': {
    primaryAddress: SELLER_LINKED,
    linkedAddresses: [SELLER],
    sessionId: 's-seller',
    issuedAt: 0,
    expiresAt: 4_000_000_000,
  },
  'buyer-token': {
    primaryAddress: BUYER,
    linkedAddresses: [],
    sessionId: 's-buyer',
    issuedAt: 0,
    expiresAt: 4_000_000_000,
  },
  'outsider-token': {
    primaryAddress: OUTSIDER,
    linkedAddresses: [],
    sessionId: 's-outsider',
    issuedAt: 0,
    expiresAt: 4_000_000_000,
  },
};

const stubAuth: PaymentsRouterAuth = {
  async authenticateToken(token) {
    const subject = SESSIONS[token];
    if (!subject) throw new AuthUnauthorizedError('INVALID_TOKEN', 'Unknown session');
    return subject;
  },
};

interface HarnessOptions {
  pacts?: PactSnapshot[];
  deliveries?: DeliveryRevisionStore;
  evidence?: EvidenceMetadataReader | null;
  auth?: boolean;
}

async function startApp(options: HarnessOptions = {}) {
  const clock = new FixedClock(1_700_000_000);
  const pactStore = new InMemoryPactStore(
    options.pacts ?? [makePact(), makePact({ pactId: OTHER_PACT_ID })],
  );
  const evidenceStore = new InMemoryEvidenceStore();
  const evidenceService = new EvidenceService({
    store: evidenceStore,
    masterKey: randomBytes(32),
    directory: {
      async getPactAccess(pactId) {
        const pact = pactStore.get(pactId);
        return pact
          ? { pactId, buyerId: pact.buyer, sellerId: pact.seller, disputeActive: false }
          : null;
      },
    },
  });
  const deliveries = options.deliveries ?? new InMemoryDeliveryRevisionStore();
  const evidence = options.evidence === null ? undefined : (options.evidence ?? evidenceStore);
  const service = new PaymentPactService({
    pacts: pactStore,
    policies: new InMemoryPolicyStore([policy]),
    clock,
    deliveries,
    evidence,
  });

  const app = express();
  app.use(correlationIdMiddleware);
  app.use(express.json());
  app.use('/api/v1/pacts', createPaymentsRouter(service, options.auth ? { auth: stubAuth } : {}));
  app.use(errorHandler);

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}/api/v1/pacts`;

  async function upload(principalId: string, pactId = PACT_ID, text = 'proof screenshot text') {
    const result = await evidenceService.upload(
      { id: principalId, role: principalId === BUYER ? 'buyer' : 'seller' },
      { pactId, contentType: 'text/plain', bytes: Buffer.from(text, 'utf8') },
    );
    return result.evidenceId;
  }

  async function call(
    method: 'GET' | 'POST',
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ): Promise<{ status: number; body: any; text: string }> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, text };
  }

  function submit(
    headers: Record<string, string>,
    body: Record<string, unknown>,
    pactId = PACT_ID,
  ) {
    return call('POST', `/${pactId}/deliveries`, headers, body);
  }

  return {
    clock,
    service,
    deliveries,
    pactStore,
    upload,
    call,
    submit,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

type App = Awaited<ReturnType<typeof startApp>>;

async function withApp(options: HarnessOptions, run: (app: App) => Promise<void>): Promise<void> {
  const app = await startApp(options);
  try {
    await run(app);
  } finally {
    await app.close();
  }
}

const seller = (key: string) => ({ 'X-Actor-Address': SELLER, 'Idempotency-Key': key });

describe('Delivery revision commands (PACT-079)', () => {
  it('links uploaded evidence to the revision and binds it into the evidence digest', async () => {
    await withApp({}, async (app) => {
      const first = await app.upload(SELLER, PACT_ID, 'first proof');
      const second = await app.upload(SELLER, PACT_ID, 'second proof');

      const res = await app.submit(seller('rev-1'), {
        expectedRevision: 1,
        content: PRIVATE_CONTENT,
        evidenceIds: [second, first],
      });

      assert.equal(res.status, 201);
      const revision = res.body.revision as StoredDeliveryRevision;
      assert.equal(revision.revision, 1);
      assert.equal(revision.previousRevision, null);
      assert.deepEqual(
        revision.evidence.map((ref) => ref.evidenceId),
        [first, second].sort(),
      );
      for (const ref of revision.evidence) {
        assert.equal(ref.contentType, 'text/plain');
        assert.match(ref.sha256, /^[0-9a-f]{64}$/);
        assert.equal(ref.version > 0, true);
      }
      assert.equal(
        revision.evidenceDigest,
        sha256Hex(toBytes(buildEvidenceManifest(PACT_ID, revision.evidence))),
      );
      // Only metadata comes back: no artifact body, ciphertext or keys.
      assert.equal(res.text.includes(PRIVATE_CONTENT), false);
      assert.equal(/ciphertext|wrappedDataKey|authTag/.test(res.text), false);
    });
  });

  it('treats the same evidence set in another order as an idempotent replay', async () => {
    await withApp({}, async (app) => {
      const a = await app.upload(SELLER, PACT_ID, 'a');
      const b = await app.upload(SELLER, PACT_ID, 'b');
      const body = { expectedRevision: 1, content: 'deliverable-v1' };

      const created = await app.submit(seller('rev-1'), { ...body, evidenceIds: [a, b] });
      const replay = await app.submit(seller('rev-1'), { ...body, evidenceIds: [b, a] });
      assert.equal(created.status, 201);
      assert.equal(replay.status, 200);
      assert.equal(replay.body.duplicate, true);
      assert.deepEqual(replay.body.revision, created.body.revision);

      const reused = await app.submit(seller('rev-1'), { ...body, evidenceIds: [a] });
      assert.equal(reused.status, 409);
      assert.equal(reused.body.error.code, 'IDEMPOTENCY_KEY_REUSED');
    });
  });

  it('rejects evidence that is missing, on another pact or uploaded by the buyer', async () => {
    await withApp({}, async (app) => {
      const otherPact = await app.upload(SELLER, OTHER_PACT_ID, 'other pact');
      const buyerUpload = await app.upload(BUYER, PACT_ID, 'buyer upload');
      const body = { expectedRevision: 1, content: 'deliverable-v1' };

      for (const [ids, reason] of [
        [['00000000-0000-4000-8000-000000000000'], 'not_found'],
        [[otherPact], 'not_found'],
        [[buyerUpload], 'not_uploaded_by_seller'],
      ] as const) {
        const res = await app.submit(seller(`bad-${reason}-${ids[0]}`), {
          ...body,
          evidenceIds: ids,
        });
        assert.equal(res.status, 422);
        assert.equal(res.body.error.code, 'EVIDENCE_REFERENCE_INVALID');
        assert.equal(res.body.error.details.reason, reason);
        assert.equal(res.body.error.details.evidenceId, ids[0]);
      }
      assert.equal((await app.deliveries.loadHistory(PACT_ID)).revisions.length, 0);
    });
  });

  it('fails closed on malformed evidence input', async () => {
    await withApp({}, async (app) => {
      const id = await app.upload(SELLER);
      const cases: Array<[Record<string, unknown>, number, string]> = [
        [{ expectedRevision: 1, content: 'x' }, 400, 'VALIDATION_ERROR'],
        [
          { expectedRevision: 1, content: 'x', evidence: 'e', evidenceIds: [id] },
          400,
          'VALIDATION_ERROR',
        ],
        [{ expectedRevision: 1, content: 'x', evidenceIds: [] }, 400, 'VALIDATION_ERROR'],
        [{ expectedRevision: 1, content: 'x', evidenceIds: [id, id] }, 400, 'VALIDATION_ERROR'],
        [
          { expectedRevision: 1, content: 'x', evidenceIds: ['../etc/passwd'] },
          400,
          'VALIDATION_ERROR',
        ],
        [
          { expectedRevision: 1, content: 'x', evidenceIds: 'not-an-array' },
          400,
          'VALIDATION_ERROR',
        ],
        [{ expectedRevision: 0, content: 'x', evidenceIds: [id] }, 400, 'VALIDATION_ERROR'],
      ];
      for (const [body, status, code] of cases) {
        const res = await app.submit(seller(`malformed-${JSON.stringify(body).length}`), body);
        assert.equal(res.status, status, JSON.stringify(body));
        assert.equal(res.body.error.code, code);
      }
    });
  });

  it('returns 503 instead of guessing when no evidence store is configured', async () => {
    await withApp({ evidence: null }, async (app) => {
      const res = await app.submit(seller('rev-1'), {
        expectedRevision: 1,
        content: 'x',
        evidenceIds: ['3f1c6d2e-0000-4000-8000-000000000001'],
      });
      assert.equal(res.status, 503);
      assert.equal(res.body.error.code, 'SERVICE_UNAVAILABLE');
    });
  });

  it('checks the seller role before looking up any evidence id', async () => {
    const lookups: string[] = [];
    const spy: EvidenceMetadataReader = {
      async getById(id) {
        lookups.push(id);
        return null;
      },
    };
    await withApp({ evidence: spy }, async (app) => {
      const res = await app.submit(
        { 'X-Actor-Address': BUYER, 'Idempotency-Key': 'buyer-try' },
        { expectedRevision: 1, content: 'x', evidenceIds: ['probe-id'] },
      );
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, 'SELLER_ROLE_REQUIRED');
      assert.deepEqual(lookups, []);
    });
  });

  it('requires a funded, active pact', async () => {
    const cases: Array<[Partial<PactSnapshot>, string]> = [
      [{ fundingState: 'awaiting_funding' }, 'PACT_NOT_FUNDED'],
      [{ fundingState: 'funding_pending' }, 'PACT_NOT_FUNDED'],
      [{ fundingState: 'released' }, 'PACT_ALREADY_SETTLED'],
      [{ fundingState: 'refunded' }, 'PACT_ALREADY_SETTLED'],
      [{ lifecycle: 'frozen' }, 'PACT_FROZEN'],
    ];
    for (const [overrides, code] of cases) {
      await withApp({ pacts: [makePact(overrides)] }, async (app) => {
        const id = await app.upload(SELLER);
        const res = await app.submit(seller('rev-1'), {
          expectedRevision: 1,
          content: 'x',
          evidenceIds: [id],
        });
        assert.equal(res.status, 409, code);
        assert.equal(res.body.error.code, code);
        assert.equal((await app.deliveries.loadHistory(PACT_ID)).revisions.length, 0);
      });
    }
  });

  it('retains prior revision references and lists them for the parties only', async () => {
    await withApp({}, async (app) => {
      const a = await app.upload(SELLER, PACT_ID, 'a');
      const b = await app.upload(SELLER, PACT_ID, 'b');

      const r1 = await app.submit(seller('rev-1'), {
        expectedRevision: 1,
        content: 'deliverable-v1',
        evidenceIds: [a],
      });
      const r2 = await app.submit(seller('rev-2'), {
        expectedRevision: 2,
        content: 'deliverable-v2',
        evidenceIds: [a, b],
      });
      assert.equal(r2.status, 201);
      assert.equal(r2.body.revision.previousRevision, 1);
      assert.equal(r2.body.revision.previousContentDigest, r1.body.revision.contentDigest);

      const approve = await app.call(
        'POST',
        `/${PACT_ID}/deliveries/2/approve`,
        { 'X-Actor-Address': BUYER },
        { contentDigest: r2.body.revision.contentDigest },
      );
      assert.equal(approve.status, 200);

      const list = await app.call('GET', `/${PACT_ID}/deliveries`, { 'X-Actor-Address': BUYER });
      assert.equal(list.status, 200);
      assert.equal(list.body.pactId, PACT_ID);
      assert.deepEqual(list.body.approvalState, {
        status: 'approved',
        latestRevision: 2,
        approvedRevision: 2,
      });
      assert.deepEqual(
        list.body.revisions.map((r: StoredDeliveryRevision) => [
          r.revision,
          r.previousRevision,
          r.evidence.map((ref) => ref.evidenceId),
        ]),
        [
          [1, null, [a]],
          [2, 1, [a, b].sort()],
        ],
      );
      assert.equal(list.body.approvals.length, 1);

      const outsider = await app.call('GET', `/${PACT_ID}/deliveries`, {
        'X-Actor-Address': OUTSIDER,
      });
      assert.equal(outsider.status, 403);
      assert.equal(outsider.body.error.code, 'FORBIDDEN');

      const missing = await app.call('GET', '/pact-unknown/deliveries', {
        'X-Actor-Address': SELLER,
      });
      assert.equal(missing.status, 404);
      assert.equal(missing.body.error.code, 'PACT_NOT_FOUND');
    });
  });

  it('rejects a stale revision command with a clear conflict', async () => {
    await withApp({}, async (app) => {
      const id = await app.upload(SELLER);
      await app.submit(seller('rev-1'), { expectedRevision: 1, content: 'v1', evidenceIds: [id] });

      const stale = await app.submit(seller('rev-1b'), {
        expectedRevision: 1,
        content: 'v1-from-a-stale-tab',
        evidenceIds: [id],
      });
      assert.equal(stale.status, 409);
      assert.equal(stale.body.error.code, 'REVISION_CONFLICT');
      assert.equal(stale.body.error.details.currentRevision, 1);
      assert.equal(stale.body.error.details.nextRevision, 2);
      assert.equal(typeof stale.body.error.correlationId, 'string');
      assert.equal(stale.text.includes('v1-from-a-stale-tab'), false);

      const ahead = await app.submit(seller('rev-9'), {
        expectedRevision: 9,
        content: 'v9',
        evidenceIds: [id],
      });
      assert.equal(ahead.status, 409);
      assert.equal(ahead.body.error.code, 'REVISION_CONFLICT');
    });
  });

  it('lets exactly one of several concurrent submissions for the same revision win', async () => {
    await withApp({}, async (app) => {
      const id = await app.upload(SELLER);
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          app.submit(seller(`race-${i}`), {
            expectedRevision: 1,
            content: `candidate-${i}`,
            evidenceIds: [id],
          }),
        ),
      );
      const statuses = results.map((r) => r.status).sort();
      assert.deepEqual(statuses, [201, 409, 409, 409, 409, 409]);
      for (const loser of results.filter((r) => r.status === 409)) {
        assert.equal(loser.body.error.code, 'REVISION_CONFLICT');
      }
      assert.equal((await app.deliveries.loadHistory(PACT_ID)).revisions.length, 1);
    });
  });

  it('answers concurrent retries of one command with one revision and replays', async () => {
    await withApp({}, async (app) => {
      const id = await app.upload(SELLER);
      const body = { expectedRevision: 1, content: 'same', evidenceIds: [id] };
      const results = await Promise.all(
        Array.from({ length: 4 }, () => app.submit(seller('same-key'), body)),
      );
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 200, 201]);
      const revisions = new Set(results.map((r) => JSON.stringify(r.body.revision)));
      assert.equal(revisions.size, 1);
    });
  });

  it('reloads and decides again when another process wins the write', async () => {
    const inner = new InMemoryDeliveryRevisionStore();
    let injected = false;
    const racing: DeliveryRevisionStore = {
      loadHistory: (pactId) => inner.loadHistory(pactId),
      appendApproval: (approval) => inner.appendApproval(approval),
      async appendRevision(revision) {
        if (!injected) {
          injected = true;
          // Another process stores revision 1 between our read and our write.
          await inner.appendRevision({
            ...revision,
            contentDigest: sha256Hex(toBytes('other process')),
            idempotencyKey: 'other-process',
          });
        }
        return inner.appendRevision(revision);
      },
    };
    await withApp({ deliveries: racing }, async (app) => {
      const id = await app.upload(SELLER);
      const res = await app.submit(seller('ours'), {
        expectedRevision: 1,
        content: 'ours',
        evidenceIds: [id],
      });
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'REVISION_CONFLICT');
      const history = await inner.loadHistory(PACT_ID);
      assert.deepEqual(
        history.revisions.map((r) => r.idempotencyKey),
        ['other-process'],
      );
    });
  });

  it('recovers durable history after a restart', async () => {
    const store = new InMemoryDeliveryRevisionStore();
    let firstDigest = '';
    await withApp({ deliveries: store }, async (app) => {
      const r1 = await app.submit(seller('rev-1'), {
        expectedRevision: 1,
        content: 'v1',
        evidence: 'legacy inline evidence',
      });
      assert.equal(r1.status, 201);
      assert.deepEqual(r1.body.revision.evidence, []);
      firstDigest = r1.body.revision.contentDigest;
    });

    // A new process: fresh service and ledger, same durable store.
    await withApp({ deliveries: store }, async (app) => {
      const replay = await app.submit(seller('rev-1'), {
        expectedRevision: 1,
        content: 'v1',
        evidence: 'legacy inline evidence',
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.body.duplicate, true);

      const stale = await app.submit(seller('rev-1-again'), {
        expectedRevision: 1,
        content: 'v1 again',
        evidence: 'x',
      });
      assert.equal(stale.body.error.code, 'REVISION_CONFLICT');

      const r2 = await app.submit(seller('rev-2'), {
        expectedRevision: 2,
        content: 'v2',
        evidence: 'legacy inline evidence v2',
      });
      assert.equal(r2.status, 201);
      assert.equal(r2.body.revision.previousRevision, 1);
      assert.equal(r2.body.revision.previousContentDigest, firstDigest);
    });
  });

  it('returns 500 without details when stored history is corrupt', async () => {
    const corrupt: DeliveryRevisionStore = {
      async loadHistory(pactId) {
        return {
          pactId,
          revisions: [
            {
              pactId,
              revision: 2,
              seller: SELLER,
              contentDigest: 'a'.repeat(64),
              evidenceDigest: 'b'.repeat(64),
              submittedAt: 1,
              previousRevision: 1,
              previousContentDigest: 'c'.repeat(64),
              idempotencyKey: 'k',
              evidence: [],
            },
          ],
          approvals: [],
        };
      },
      appendRevision: async () => 'conflict',
      appendApproval: async () => 'conflict',
    };
    await withApp({ deliveries: corrupt }, async (app) => {
      const res = await app.call('GET', `/${PACT_ID}/deliveries`, { 'X-Actor-Address': SELLER });
      assert.equal(res.status, 500);
      assert.equal(res.body.error.code, 'INTERNAL_ERROR');
      assert.equal(res.body.error.details, undefined);
    });
  });

  it('approval stays bound to the latest stored revision', async () => {
    await withApp({}, async (app) => {
      const r1 = await app.submit(seller('rev-1'), {
        expectedRevision: 1,
        content: 'v1',
        evidence: 'e1',
      });
      const approve = (revision: number, digest: string) =>
        app.call(
          'POST',
          `/${PACT_ID}/deliveries/${revision}/approve`,
          { 'X-Actor-Address': BUYER },
          { contentDigest: digest },
        );
      const [first, second] = await Promise.all([
        approve(1, r1.body.revision.contentDigest),
        approve(1, r1.body.revision.contentDigest),
      ]);
      assert.deepEqual([first.body.duplicate, second.body.duplicate].sort(), [false, true]);

      await app.submit(seller('rev-2'), { expectedRevision: 2, content: 'v2', evidence: 'e2' });
      const stale = await approve(1, r1.body.revision.contentDigest);
      assert.equal(stale.status, 409);
      assert.equal(stale.body.error.code, 'STALE_REVISION');
      const state = await app.service.getSettlementApprovalState(PACT_ID);
      assert.equal(state.status, 'approval_stale');
    });
  });
});

describe('Delivery routes with bearer authentication (PACT-079)', () => {
  it('requires a valid session and binds X-Actor-Address to it', async () => {
    await withApp({ auth: true }, async (app) => {
      const id = await app.upload(SELLER);
      const body = { expectedRevision: 1, content: 'v1', evidenceIds: [id] };

      const noToken = await app.submit({ 'X-Actor-Address': SELLER, 'Idempotency-Key': 'k' }, body);
      assert.equal(noToken.status, 401);
      assert.equal(noToken.body.error.code, 'UNAUTHORIZED');

      const badToken = await app.submit(
        { Authorization: 'Bearer forged', 'Idempotency-Key': 'k' },
        body,
      );
      assert.equal(badToken.status, 401);

      // A header alone can no longer impersonate the seller.
      const spoofed = await app.submit(
        {
          Authorization: 'Bearer outsider-token',
          'X-Actor-Address': SELLER,
          'Idempotency-Key': 'k',
        },
        body,
      );
      assert.equal(spoofed.status, 403);
      assert.equal(spoofed.body.error.code, 'FORBIDDEN');

      const outsider = await app.submit(
        { Authorization: 'Bearer outsider-token', 'Idempotency-Key': 'k' },
        body,
      );
      assert.equal(outsider.status, 403);
      assert.equal(outsider.body.error.code, 'SELLER_ROLE_REQUIRED');

      // The seller's session controls the seller address as a linked account.
      const ok = await app.submit(
        { Authorization: 'Bearer seller-token', 'Idempotency-Key': 'k' },
        body,
      );
      assert.equal(ok.status, 201);
      assert.equal(ok.body.revision.seller, SELLER);

      const buyerList = await app.call('GET', `/${PACT_ID}/deliveries`, {
        Authorization: 'Bearer buyer-token',
      });
      assert.equal(buyerList.status, 200);
      assert.equal(buyerList.body.revisions.length, 1);

      const outsiderList = await app.call('GET', `/${PACT_ID}/deliveries`, {
        Authorization: 'Bearer outsider-token',
      });
      assert.equal(outsiderList.status, 403);

      const approve = await app.call(
        'POST',
        `/${PACT_ID}/deliveries/1/approve`,
        { Authorization: 'Bearer buyer-token' },
        { contentDigest: ok.body.revision.contentDigest },
      );
      assert.equal(approve.status, 200);
      assert.equal(approve.body.approval.buyer, BUYER);
    });
  });
});
