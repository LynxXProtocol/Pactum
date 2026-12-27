import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, test } from 'node:test';
import express from 'express';
import type { Pool } from 'pg';
import { Keypair } from '@stellar/stellar-sdk';
import { AuthService, InMemoryAuthStore } from '../../auth';
import {
  InMemoryPactDisputeStore,
  InMemoryPactStore,
  PactConflictError,
  PactDisputeService,
  PactError,
  PactForbiddenError,
  PactRecord,
  PactTerms,
  PactValidationError,
  PostgresPactDisputeStore,
  createPactsRouter,
} from './index';

const BASE_TERMS: PactTerms = {
  title: 'Private Milestone Delivery Pact',
  description: 'Confidential scope terms that must never leak to outsiders',
  amountMinor: 100_000,
  currency: 'USDC',
  dueAt: '2026-12-31T00:00:00.000Z',
};

const VALID_TEXT_BASE64 = Buffer.from(
  'Signed delivery receipt and hash confirmation',
  'utf8',
).toString('base64');
const VALID_PDF_BASE64 = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'ascii').toString(
  'base64',
);
const SPOOFED_PDF_BASE64 = Buffer.from('MZ\x90\x00not-a-pdf-payload', 'binary').toString('base64');

async function createAcceptedPact(
  store: InMemoryPactStore,
  options: { withResolver?: boolean } = {},
) {
  const sellerKp = Keypair.random();
  const buyerKp = Keypair.random();
  const resolverKp = Keypair.random();
  const outsiderKp = Keypair.random();
  const feeKp = Keypair.random();

  const draft = await store.createDraft({
    seller: sellerKp.publicKey(),
    terms: BASE_TERMS,
    resolver: options.withResolver === false ? null : resolverKp.publicKey(),
  });
  const { token } = await store.createInvitation({
    pactId: draft.id,
    actorAddresses: [sellerKp.publicKey()],
    createdBy: sellerKp.publicKey(),
    expiresInSeconds: 3600,
  });
  const accepted = await store.acceptInvitation({
    rawToken: token,
    buyerAddress: buyerKp.publicKey(),
    actorAddresses: [buyerKp.publicKey()],
  });

  return {
    pact: accepted,
    seller: sellerKp.publicKey(),
    buyer: buyerKp.publicKey(),
    resolver: resolverKp.publicKey(),
    outsider: outsiderKp.publicKey(),
    feeRecipient: feeKp.publicKey(),
    sellerKp,
    buyerKp,
    resolverKp,
    outsiderKp,
  };
}

async function issueBearerToken(authService: AuthService, keypair: Keypair): Promise<string> {
  const challenge = await authService.issueChallenge({
    address: keypair.publicKey(),
    purpose: 'auth_session',
  });
  const signature = keypair.sign(Buffer.from(challenge.message, 'utf8')).toString('base64');
  const session = await authService.verifyChallengeAndCreateSession({
    challengeId: challenge.challengeId,
    address: keypair.publicKey(),
    signature,
  });
  return session.token;
}

describe('Dispute evidence and resolver command APIs (PACT-081 / #432)', () => {
  test('enforces strict participant & resolver authorization and revokes resolver evidence access after resolution', async () => {
    const pactStore = new InMemoryPactStore();
    const service = new PactDisputeService({ pactStore });
    const { pact, seller, buyer, resolver, outsider, feeRecipient } =
      await createAcceptedPact(pactStore);

    // Outsider and resolver cannot open a dispute
    for (const unauthorized of [outsider, resolver]) {
      await assert.rejects(
        () =>
          service.openDispute({
            pactId: pact.id,
            actorAddress: unauthorized,
            actorAddresses: [unauthorized],
            reason: 'Unauthorized attempt',
            idempotencyKey: `open-${unauthorized}`,
          }),
        (err: unknown) => err instanceof PactForbiddenError && err.code === 'PARTICIPANT_REQUIRED',
      );
    }

    // Buyer opens dispute with fixed fee recipient
    const opened = await service.openDispute({
      pactId: pact.id,
      actorAddress: buyer,
      actorAddresses: [buyer],
      reason: 'Deliverable incomplete on milestone 1',
      feeRecipient,
      fixedFeeMinor: 5_000,
      idempotencyKey: 'open-1',
    });
    assert.equal(opened.duplicate, false);
    assert.equal(opened.data.status, 'active');

    // Resolver and outsider cannot upload evidence
    for (const unauthorized of [resolver, outsider]) {
      await assert.rejects(
        () =>
          service.submitEvidence({
            pactId: pact.id,
            actorAddress: unauthorized,
            actorAddresses: [unauthorized],
            contentType: 'text/plain',
            contentBase64: VALID_TEXT_BASE64,
            idempotencyKey: `ev-${unauthorized}`,
          }),
        (err: unknown) => err instanceof PactForbiddenError && err.code === 'PARTICIPANT_REQUIRED',
      );
    }

    // Seller and buyer submit evidence (encrypted at rest; metadata only returned)
    const sellerEv = await service.submitEvidence({
      pactId: pact.id,
      actorAddress: seller,
      actorAddresses: [seller],
      contentType: 'application/pdf',
      contentBase64: VALID_PDF_BASE64,
      idempotencyKey: 'seller-ev-1',
    });
    assert.equal(sellerEv.data.uploaderRole, 'seller');
    assert.equal(sellerEv.data.version, 1);

    const buyerEv = await service.submitEvidence({
      pactId: pact.id,
      actorAddress: buyer,
      actorAddresses: [buyer],
      contentType: 'text/plain',
      contentBase64: VALID_TEXT_BASE64,
      idempotencyKey: 'buyer-ev-1',
    });
    assert.equal(buyerEv.data.uploaderRole, 'buyer');

    // Outsider cannot read evidence, read tokens, rationales, or allocations
    await assert.rejects(
      () => service.listEvidence({ pactId: pact.id, actorAddresses: [outsider] }),
      (err: unknown) => err instanceof PactForbiddenError,
    );
    await assert.rejects(
      () =>
        service.issueEvidenceReadToken({
          pactId: pact.id,
          evidenceId: sellerEv.data.evidenceId,
          actorAddresses: [outsider],
        }),
      (err: unknown) => err instanceof PactForbiddenError,
    );
    await assert.rejects(
      () => service.listRationales({ pactId: pact.id, actorAddresses: [outsider] }),
      (err: unknown) => err instanceof PactForbiddenError,
    );

    // Active dispute: assigned resolver CAN list evidence and mint read token
    const resolverEvidence = await service.listEvidence({
      pactId: pact.id,
      actorAddresses: [resolver],
    });
    assert.equal(resolverEvidence.length, 2);
    const readToken = await service.issueEvidenceReadToken({
      pactId: pact.id,
      evidenceId: sellerEv.data.evidenceId,
      actorAddresses: [resolver],
    });
    assert.ok(readToken.token.length > 10);

    // Buyer and seller cannot append rationales or execute allocations
    for (const party of [buyer, seller, outsider]) {
      await assert.rejects(
        () =>
          service.appendRationale({
            pactId: pact.id,
            actorAddress: party,
            actorAddresses: [party],
            rationaleSummary: 'Party trying to write resolver rationale',
            idempotencyKey: `rat-${party}`,
          }),
        (err: unknown) =>
          err instanceof PactForbiddenError && err.code === 'RESOLVER_ROLE_REQUIRED',
      );

      await assert.rejects(
        () =>
          service.executeResolverAllocation({
            pactId: pact.id,
            actorAddress: party,
            actorAddresses: [party],
            sellerRecipient: seller,
            buyerRecipient: buyer,
            sellerAmountMinor: 50_000,
            buyerAmountMinor: 45_000,
            fixedFeeMinor: 5_000,
            feeRecipient,
            rationaleSummary: 'Unauthorized allocation',
            idempotencyKey: `alloc-${party}`,
          }),
        (err: unknown) =>
          err instanceof PactForbiddenError && err.code === 'RESOLVER_ROLE_REQUIRED',
      );
    }

    // Resolver records preliminary rationale, then executes split allocation
    const note = await service.appendRationale({
      pactId: pact.id,
      actorAddress: resolver,
      actorAddresses: [resolver],
      rationaleSummary: 'Reviewed PDF deliverable and buyer acceptance log.',
      idempotencyKey: 'rat-1',
    });
    assert.equal(note.data.sequence, 1);
    assert.equal(note.data.previousDigest, null);

    const allocation = await service.executeResolverAllocation({
      pactId: pact.id,
      actorAddress: resolver,
      actorAddresses: [resolver],
      sellerRecipient: seller,
      buyerRecipient: buyer,
      sellerAmountMinor: 60_000,
      buyerAmountMinor: 35_000,
      fixedFeeMinor: 5_000,
      feeRecipient,
      rationaleSummary: '60/35 split awarded for partial delivery minus fixed fee.',
      idempotencyKey: 'alloc-final-1',
    });
    assert.equal(allocation.duplicate, false);
    assert.equal(allocation.data.outcomeKind, 'split_resolved');
    assert.equal(allocation.data.totalAmountMinor, 100_000);

    // Append-only rationale chain has 2 hash-chained entries
    const rationales = await service.listRationales({
      pactId: pact.id,
      actorAddresses: [buyer],
    });
    assert.equal(rationales.length, 2);
    assert.equal(rationales[0].sequence, 1);
    assert.equal(rationales[1].sequence, 2);
    assert.equal(rationales[1].previousDigest, rationales[0].rationaleDigest);
    assert.equal(Object.isFrozen(rationales[0]), true);

    // After resolution, resolver evidence access is revoked (while buyer/seller retain read access)
    await assert.rejects(
      () => service.listEvidence({ pactId: pact.id, actorAddresses: [resolver] }),
      (err: unknown) => err instanceof PactForbiddenError && err.code === 'RESOLVER_ACCESS_REVOKED',
    );
    const buyerEvidenceAfter = await service.listEvidence({
      pactId: pact.id,
      actorAddresses: [buyer],
    });
    assert.equal(buyerEvidenceAfter.length, 2);
  });

  test('enforces idempotency, conflict detection, concurrency serialization, and recovery path', async () => {
    const pactStore = new InMemoryPactStore();
    const service = new PactDisputeService({ pactStore });
    const { pact, seller, buyer, resolver } = await createAcceptedPact(pactStore);

    await service.openDispute({
      pactId: pact.id,
      actorAddress: seller,
      actorAddresses: [seller],
      reason: 'Buyer stopped responding after delivery',
      idempotencyKey: 'open-key',
    });

    // Idempotent replay of openDispute with identical payload
    const openReplay = await service.openDispute({
      pactId: pact.id,
      actorAddress: seller,
      actorAddresses: [seller],
      reason: 'Buyer stopped responding after delivery',
      idempotencyKey: 'open-key',
    });
    assert.equal(openReplay.duplicate, true);

    // Conflicting payload on same idempotency key fails closed with 409 IDEMPOTENCY_CONFLICT
    await assert.rejects(
      () =>
        service.openDispute({
          pactId: pact.id,
          actorAddress: seller,
          actorAddresses: [seller],
          reason: 'Different mutated reason',
          idempotencyKey: 'open-key',
        }),
      (err: unknown) => err instanceof PactConflictError && err.code === 'IDEMPOTENCY_CONFLICT',
    );

    // Concurrent evidence uploads serialize cleanly with unique monotonic versions
    const [ev1, ev2] = await Promise.all([
      service.submitEvidence({
        pactId: pact.id,
        actorAddress: seller,
        actorAddresses: [seller],
        contentType: 'text/plain',
        contentBase64: VALID_TEXT_BASE64,
        idempotencyKey: 'ev-concurrent-1',
      }),
      service.submitEvidence({
        pactId: pact.id,
        actorAddress: seller,
        actorAddresses: [seller],
        contentType: 'application/pdf',
        contentBase64: VALID_PDF_BASE64,
        idempotencyKey: 'ev-concurrent-2',
      }),
    ]);
    assert.deepEqual([ev1.data.version, ev2.data.version].sort(), [1, 2]);

    // Concurrent conflicting resolver allocations: exactly ONE wins, second fails with ALREADY_RESOLVED
    const settled = await Promise.allSettled([
      service.executeResolverAllocation({
        pactId: pact.id,
        actorAddress: resolver,
        actorAddresses: [resolver],
        sellerRecipient: seller,
        buyerRecipient: buyer,
        sellerAmountMinor: 100_000,
        buyerAmountMinor: 0,
        rationaleSummary: 'Full release to seller after verified delivery',
        idempotencyKey: 'alloc-race-A',
      }),
      service.executeResolverAllocation({
        pactId: pact.id,
        actorAddress: resolver,
        actorAddresses: [resolver],
        sellerRecipient: seller,
        buyerRecipient: buyer,
        sellerAmountMinor: 0,
        buyerAmountMinor: 100_000,
        rationaleSummary: 'Full refund to buyer',
        idempotencyKey: 'alloc-race-B',
      }),
    ]);

    const fulfilled = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    const rejErr = (rejected[0] as PromiseRejectedResult).reason;
    assert.ok(rejErr instanceof PactConflictError && rejErr.code === 'ALREADY_RESOLVED');

    // Recovery path: replaying the winning idempotency key recovers the committed allocation cleanly
    const winningKey = settled[0].status === 'fulfilled' ? 'alloc-race-A' : 'alloc-race-B';
    const winningSeller = winningKey === 'alloc-race-A' ? 100_000 : 0;
    const winningBuyer = winningKey === 'alloc-race-A' ? 0 : 100_000;
    const winningSummary =
      winningKey === 'alloc-race-A'
        ? 'Full release to seller after verified delivery'
        : 'Full refund to buyer';

    const recovered = await service.executeResolverAllocation({
      pactId: pact.id,
      actorAddress: resolver,
      actorAddresses: [resolver],
      sellerRecipient: seller,
      buyerRecipient: buyer,
      sellerAmountMinor: winningSeller,
      buyerAmountMinor: winningBuyer,
      rationaleSummary: winningSummary,
      idempotencyKey: winningKey,
    });
    assert.equal(recovered.duplicate, true);
    assert.equal(
      recovered.data.allocationDigest,
      (fulfilled[0] as PromiseFulfilledResult<{ data: { allocationDigest: string } }>).value.data
        .allocationDigest,
    );
  });

  test('fails closed on malformed input, spoofed evidence magic bytes, and arbitrary recipient diversion', async () => {
    const pactStore = new InMemoryPactStore();
    const service = new PactDisputeService({ pactStore });
    const { pact, seller, buyer, resolver, outsider } = await createAcceptedPact(pactStore);

    await service.openDispute({
      pactId: pact.id,
      actorAddress: buyer,
      actorAddresses: [buyer],
      reason: 'Dispute opened for validation checks',
      idempotencyKey: 'open-val',
    });

    // Spoofed executable disguised as application/pdf -> 415 EVIDENCE_UNSUPPORTED_TYPE
    await assert.rejects(
      () =>
        service.submitEvidence({
          pactId: pact.id,
          actorAddress: buyer,
          actorAddresses: [buyer],
          contentType: 'application/pdf',
          contentBase64: SPOOFED_PDF_BASE64,
          idempotencyKey: 'ev-spoof',
        }),
      (err: unknown) =>
        err instanceof PactError &&
        err.statusCode === 415 &&
        err.code === 'EVIDENCE_UNSUPPORTED_TYPE',
    );

    // Invalid base64 -> 400 INVALID_BASE64
    await assert.rejects(
      () =>
        service.submitEvidence({
          pactId: pact.id,
          actorAddress: buyer,
          actorAddresses: [buyer],
          contentType: 'text/plain',
          contentBase64: '!!!not-base64!!!',
          idempotencyKey: 'ev-bad-b64',
        }),
      (err: unknown) => err instanceof PactValidationError && err.code === 'INVALID_BASE64',
    );

    // Arbitrary recipient diversion (outsider instead of seller) -> 400 INVALID_RECIPIENT
    await assert.rejects(
      () =>
        service.executeResolverAllocation({
          pactId: pact.id,
          actorAddress: resolver,
          actorAddresses: [resolver],
          sellerRecipient: outsider,
          buyerRecipient: buyer,
          sellerAmountMinor: 100_000,
          buyerAmountMinor: 0,
          rationaleSummary: 'Attempt to divert funds to third party',
          idempotencyKey: 'alloc-divert',
        }),
      (err: unknown) => err instanceof PactValidationError && err.code === 'INVALID_RECIPIENT',
    );

    // Allocation sum mismatch -> 400 ALLOCATION_SUM_MISMATCH
    await assert.rejects(
      () =>
        service.executeResolverAllocation({
          pactId: pact.id,
          actorAddress: resolver,
          actorAddresses: [resolver],
          sellerRecipient: seller,
          buyerRecipient: buyer,
          sellerAmountMinor: 90_000,
          buyerAmountMinor: 5_000,
          rationaleSummary: 'Does not conserve escrow balance',
          idempotencyKey: 'alloc-sum-bad',
        }),
      (err: unknown) =>
        err instanceof PactValidationError && err.code === 'ALLOCATION_SUM_MISMATCH',
    );

    // Missing Idempotency-Key -> 400 MISSING_IDEMPOTENCY_KEY
    await assert.rejects(
      () =>
        service.executeResolverAllocation({
          pactId: pact.id,
          actorAddress: resolver,
          actorAddresses: [resolver],
          sellerRecipient: seller,
          buyerRecipient: buyer,
          sellerAmountMinor: 100_000,
          buyerAmountMinor: 0,
          rationaleSummary: 'Missing key',
          idempotencyKey: '   ',
        }),
      (err: unknown) =>
        err instanceof PactValidationError && err.code === 'MISSING_IDEMPOTENCY_KEY',
    );
  });

  test('exposes authenticated HTTP endpoints via createPactsRouter without leaking private data', async () => {
    const pactStore = new InMemoryPactStore();
    const authService = new AuthService({
      store: new InMemoryAuthStore(),
      sessionSecret: 'test-secret-for-pact-dispute-http-suite-32bytes',
    });
    const audits: Array<{ outcome: string; caseCount: number; conflictCount: number }> = [];
    const disputeService = new PactDisputeService({
      pactStore,
      disputeStore: new InMemoryPactDisputeStore(),
      onAccessAudit: (entry) =>
        audits.push({
          outcome: entry.outcome,
          caseCount: entry.caseCount,
          conflictCount: entry.conflictCount,
        }),
    });
    const { pact, seller, buyer, resolver, sellerKp, buyerKp, resolverKp, outsiderKp } =
      await createAcceptedPact(pactStore);

    const app = express();
    app.use(express.json());
    app.use('/pacts', createPactsRouter(pactStore, authService, disputeService));

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const [sellerToken, buyerToken, resolverToken, outsiderToken] = await Promise.all([
        issueBearerToken(authService, sellerKp),
        issueBearerToken(authService, buyerKp),
        issueBearerToken(authService, resolverKp),
        issueBearerToken(authService, outsiderKp),
      ]);

      // Unauthenticated call -> 401
      const unauthRes = await fetch(`${baseUrl}/pacts/${pact.id}/disputes/evidence`);
      assert.equal(unauthRes.status, 401);

      // Buyer opens dispute -> 201
      const openRes = await fetch(`${baseUrl}/pacts/${pact.id}/disputes/open`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${buyerToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'http-open-1',
        },
        body: JSON.stringify({ reason: 'Quality discrepancy' }),
      });
      assert.equal(openRes.status, 201);

      // Resolver can list only its active eligible case; private terms never appear.
      const casesRes = await fetch(`${baseUrl}/pacts/disputes/cases`, {
        headers: { Authorization: `Bearer ${resolverToken}` },
      });
      assert.equal(casesRes.status, 200);
      const casesBody = (await casesRes.json()) as {
        cases: Array<{
          pactId: string;
          resolverAddress: string;
          termsHash: string;
          acceptedVersion: number;
          rationaleCount: number;
        }>;
      };
      assert.equal(casesBody.cases.length, 1);
      assert.equal(casesBody.cases[0].pactId, pact.id);
      assert.equal(casesBody.cases[0].resolverAddress, resolver);
      assert.equal(casesBody.cases[0].termsHash, pact.termsHash);
      assert.equal(casesBody.cases[0].acceptedVersion, pact.acceptedVersion);
      assert.equal(casesBody.cases[0].rationaleCount, 0);
      assert.ok(!JSON.stringify(casesBody).includes(BASE_TERMS.description));
      assert.equal(audits.at(-1)?.outcome, 'success');
      assert.equal(audits.at(-1)?.caseCount, 1);

      // Buyer and outsider are denied and the denial is audited.
      for (const token of [buyerToken, outsiderToken]) {
        const deniedRes = await fetch(`${baseUrl}/pacts/disputes/cases`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(deniedRes.status, 403);
      }
      assert.equal(audits.at(-1)?.outcome, 'denied');

      // Seller uploads evidence -> 201
      const evRes = await fetch(`${baseUrl}/pacts/${pact.id}/disputes/evidence`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sellerToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'http-ev-1',
        },
        body: JSON.stringify({
          contentType: 'text/plain',
          contentBase64: VALID_TEXT_BASE64,
        }),
      });
      assert.equal(evRes.status, 201);
      const evBody = (await evRes.json()) as {
        evidence: { evidenceId: string };
        duplicate: boolean;
      };
      assert.equal(evBody.duplicate, false);

      // Outsider denied -> 403 and response body contains zero private pact description
      const outRes = await fetch(`${baseUrl}/pacts/${pact.id}/disputes/evidence`, {
        headers: { Authorization: `Bearer ${outsiderToken}` },
      });
      assert.equal(outRes.status, 403);
      const outText = await outRes.text();
      assert.ok(!outText.includes(BASE_TERMS.description));

      // Resolver executes allocation -> 201, replay -> 200 duplicate: true
      const allocPayload = JSON.stringify({
        sellerRecipient: seller,
        buyerRecipient: buyer,
        sellerAmountMinor: 70_000,
        buyerAmountMinor: 30_000,
        rationaleSummary: '70/30 settlement based on submitted receipt evidence.',
      });

      const allocRes = await fetch(`${baseUrl}/pacts/${pact.id}/disputes/allocations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resolverToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'http-alloc-1',
        },
        body: allocPayload,
      });
      assert.equal(allocRes.status, 201);

      const allocReplayRes = await fetch(`${baseUrl}/pacts/${pact.id}/disputes/allocations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resolverToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'http-alloc-1',
        },
        body: allocPayload,
      });
      assert.equal(allocReplayRes.status, 200);
      const allocReplayBody = (await allocReplayRes.json()) as {
        allocation: { resolverAddress: string; outcomeKind: string };
        duplicate: boolean;
      };
      assert.equal(allocReplayBody.duplicate, true);
      assert.equal(allocReplayBody.allocation.resolverAddress, resolver);
      assert.equal(allocReplayBody.allocation.outcomeKind, 'split_resolved');

      // Buyer reads finalized allocation -> 200
      const getAllocRes = await fetch(`${baseUrl}/pacts/${pact.id}/disputes/allocations`, {
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      assert.equal(getAllocRes.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('excludes resolver conflict-of-interest cases and audits the conflict', async () => {
    const pactStore = new InMemoryPactStore();
    const disputeStore = new InMemoryPactDisputeStore();
    const { pact, buyer } = await createAcceptedPact(pactStore);
    const baseService = new PactDisputeService({ pactStore, disputeStore });
    await baseService.openDispute({
      pactId: pact.id,
      actorAddress: buyer,
      actorAddresses: [buyer],
      reason: 'Conflict fixture',
      idempotencyKey: 'conflict-open',
    });

    class ConflictPactStore extends InMemoryPactStore {
      override async listPactsForAddresses(): Promise<PactRecord[]> {
        return [{ ...pact, resolver: buyer }];
      }
    }

    const audits: Array<{ outcome: string; conflictCount: number }> = [];
    const service = new PactDisputeService({
      pactStore: new ConflictPactStore(),
      disputeStore,
      onAccessAudit: (entry) =>
        audits.push({ outcome: entry.outcome, conflictCount: entry.conflictCount }),
    });

    const cases = await service.listResolverCases({
      actorAddress: buyer,
      actorAddresses: [buyer],
    });
    assert.deepEqual(cases, []);
    assert.deepEqual(audits, [{ outcome: 'success', conflictCount: 1 }]);
  });

  test('maps Postgres unique-violation on duplicate allocation to 409 ALREADY_RESOLVED', async () => {
    const mockPool = {
      query: async () => {
        const err = Object.assign(new Error('duplicate key value violates unique constraint'), {
          code: '23505',
        });
        throw err;
      },
    } as unknown as Pool;

    const pgStore = new PostgresPactDisputeStore(mockPool);
    await assert.rejects(
      () =>
        pgStore.saveAllocation(
          {
            id: 'alloc-1',
            pactId: 'pact-1',
            resolverAddress: Keypair.random().publicKey(),
            sellerRecipient: Keypair.random().publicKey(),
            buyerRecipient: Keypair.random().publicKey(),
            feeRecipient: null,
            sellerAmountMinor: 100_000,
            buyerAmountMinor: 0,
            fixedFeeMinor: 0,
            totalAmountMinor: 100_000,
            outcomeKind: 'paid',
            rationaleId: 'rat-1',
            rationaleDigest: 'a'.repeat(64),
            allocationDigest: 'b'.repeat(64),
            allocatedAt: new Date().toISOString(),
          },
          'idem-1',
          'c'.repeat(64),
        ),
      (err: unknown) => err instanceof PactConflictError && err.code === 'ALREADY_RESOLVED',
    );
  });
});
