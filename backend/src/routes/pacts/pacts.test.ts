import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Pool } from 'pg';
import { Keypair } from '@stellar/stellar-sdk';
import {
  InMemoryPactStore,
  PactConflictError,
  PactForbiddenError,
  PactGoneError,
  PostgresPactStore,
  PactValidationError,
  PactTerms,
  PactVersionRecord,
  PACT_TERMS_HASH_VERSION,
  canonicalizePactTerms,
  comparePactVersions,
  computeLegacyTermsHash,
  computeTermsHash,
  verifyTermsHash,
} from './index';

const BASE_TERMS: PactTerms = {
  title: 'Website redesign milestone 1',
  description: 'Deliver responsive landing page and design tokens',
  amountMinor: 50_000,
  currency: 'USDC',
  dueAt: '2026-12-31T00:00:00.000Z',
};

describe('Versioned draft and invitation APIs (#496)', () => {
  test('rejects stale concurrent draft edits and freezes accepted versions', async () => {
    const store = new InMemoryPactStore();
    const seller = Keypair.random().publicKey();
    const buyer = Keypair.random().publicKey();

    const draft = await store.createDraft({ seller, terms: BASE_TERMS });
    assert.equal(draft.status, 'draft');
    assert.equal(draft.currentVersion, 1);

    // Edit at version 1 -> advances to version 2
    const v2 = await store.updateDraft({
      pactId: draft.id,
      actorAddresses: [seller],
      expectedVersion: 1,
      terms: { ...BASE_TERMS, amountMinor: 55_000 },
    });
    assert.equal(v2.currentVersion, 2);

    // Stale concurrent edit claiming version 1 must be rejected with 409 STALE_VERSION
    await assert.rejects(
      () =>
        store.updateDraft({
          pactId: draft.id,
          actorAddresses: [seller],
          expectedVersion: 1,
          terms: { ...BASE_TERMS, amountMinor: 60_000 },
        }),
      (err: unknown) => err instanceof PactConflictError && err.code === 'STALE_VERSION',
    );

    // Create invitation on v2, then accept -> freezes pact
    const { token } = await store.createInvitation({
      pactId: draft.id,
      actorAddresses: [seller],
      createdBy: seller,
      expiresInSeconds: 3600,
    });
    assert.ok(token.length >= 40);

    const accepted = await store.acceptInvitation({
      rawToken: token,
      buyerAddress: buyer,
      actorAddresses: [buyer],
    });
    assert.equal(accepted.status, 'accepted');
    assert.equal(accepted.acceptedVersion, 2);
    assert.equal(accepted.buyer, buyer);

    // Subsequent edits after acceptance must fail with PACT_FROZEN
    await assert.rejects(
      () =>
        store.updateDraft({
          pactId: draft.id,
          actorAddresses: [seller],
          expectedVersion: 2,
          terms: { ...BASE_TERMS, amountMinor: 70_000 },
        }),
      (err: unknown) => err instanceof PactConflictError && err.code === 'PACT_FROZEN',
    );
  });

  test('keeps accepted parties and resolver immutable', async () => {
    const store = new InMemoryPactStore();
    const seller = Keypair.random().publicKey();
    const buyer = Keypair.random().publicKey();
    const resolver = Keypair.random().publicKey();
    const replacement = Keypair.random().publicKey();
    const draft = await store.createDraft({ seller, terms: BASE_TERMS, resolver });
    const { token } = await store.createInvitation({
      pactId: draft.id,
      actorAddresses: [seller],
      createdBy: seller,
      expiresInSeconds: 3600,
    });
    const accepted = await store.acceptInvitation({
      rawToken: token,
      buyerAddress: buyer,
      actorAddresses: [buyer],
    });

    for (const targetRole of ['buyer', 'seller', 'resolver'] as const) {
      await assert.rejects(
        () =>
          store.updateRole({
            pactId: draft.id,
            targetRole,
            newAddress: replacement,
            actorAddresses: [seller, buyer, resolver],
          }),
        (err: unknown) => err instanceof PactConflictError && err.code === 'PACT_FROZEN',
      );
    }

    assert.deepEqual(await store.getPact(draft.id), accepted);
  });

  test('guards Postgres role updates atomically against concurrent acceptance', async () => {
    const seller = Keypair.random().publicKey();
    const buyer = Keypair.random().publicKey();
    const replacement = Keypair.random().publicKey();
    const draftRow = {
      id: 'pact-fixture',
      seller,
      buyer: null,
      resolver: null,
      status: 'draft',
      current_version: 1,
      accepted_version: null,
      terms_hash: 'draft-hash',
      terms: BASE_TERMS,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      accepted_at: null,
    };
    const acceptedRow = {
      ...draftRow,
      buyer,
      status: 'accepted',
      accepted_version: 1,
      terms_hash: 'accepted-hash',
      accepted_at: '2026-01-02T00:00:00.000Z',
    };
    const statements: string[] = [];
    let pactReads = 0;
    const pool = {
      async query(sql: string) {
        statements.push(sql);
        if (sql.startsWith('UPDATE pacts')) return { rows: [] };
        pactReads += 1;
        return { rows: [pactReads === 1 ? draftRow : acceptedRow] };
      },
    } as unknown as Pool;
    const store = new PostgresPactStore(pool);

    await assert.rejects(
      () =>
        store.updateRole({
          pactId: 'pact-fixture',
          targetRole: 'seller',
          newAddress: replacement,
          actorAddresses: [seller],
        }),
      (err: unknown) => err instanceof PactConflictError && err.code === 'PACT_FROZEN',
    );
    assert.match(statements.find((sql) => sql.startsWith('UPDATE pacts')) ?? '', /status = 'draft'/);
  });

  test('rejects accepting a pact when the buyer is also its designated resolver', async () => {
    const store = new InMemoryPactStore();
    const seller = Keypair.random().publicKey();
    const buyerAndResolver = Keypair.random().publicKey();
    const draft = await store.createDraft({
      seller,
      terms: BASE_TERMS,
      resolver: buyerAndResolver,
    });
    const { token } = await store.createInvitation({
      pactId: draft.id,
      actorAddresses: [seller],
      createdBy: seller,
      expiresInSeconds: 3600,
    });

    await assert.rejects(
      () =>
        store.acceptInvitation({
          rawToken: token,
          buyerAddress: buyerAndResolver,
          actorAddresses: [buyerAndResolver],
        }),
      (err: unknown) => err instanceof PactValidationError && err.code === 'INVALID_RESOLVER',
    );
  });

  test('enforces invitation revocation, expiry, intendedBuyer, and idempotent acceptance', async () => {
    let nowMs = 1_700_000_000_000;
    const store = new InMemoryPactStore();
    const seller = Keypair.random().publicKey();
    const buyer = Keypair.random().publicKey();
    const otherBuyer = Keypair.random().publicKey();

    const draft = await store.createDraft({ seller, terms: BASE_TERMS, nowMs });

    // 1. Revocable invitation
    const inv1 = await store.createInvitation({
      pactId: draft.id,
      actorAddresses: [seller],
      createdBy: seller,
      expiresInSeconds: 3600,
      nowMs,
    });
    await store.revokeInvitation({
      pactId: draft.id,
      invitationId: inv1.invitation.id,
      actorAddresses: [seller],
      nowMs,
    });
    await assert.rejects(
      () =>
        store.inspectInvitation({
          rawToken: inv1.token,
          actorAddresses: [buyer],
          nowMs,
        }),
      PactGoneError,
    );

    // 2. Expiring invitation
    const inv2 = await store.createInvitation({
      pactId: draft.id,
      actorAddresses: [seller],
      createdBy: seller,
      expiresInSeconds: 60,
      intendedBuyer: buyer,
      nowMs,
    });

    // Wrong buyer rejected
    await assert.rejects(
      () =>
        store.inspectInvitation({
          rawToken: inv2.token,
          actorAddresses: [otherBuyer],
          nowMs,
        }),
      PactForbiddenError,
    );

    // Expired after 61s
    await assert.rejects(
      () =>
        store.acceptInvitation({
          rawToken: inv2.token,
          buyerAddress: buyer,
          actorAddresses: [buyer],
          nowMs: nowMs + 61_000,
        }),
      PactGoneError,
    );

    // 3. Stale invitation invalidated by newer draft version
    const inv3 = await store.createInvitation({
      pactId: draft.id,
      actorAddresses: [seller],
      createdBy: seller,
      expiresInSeconds: 3600,
      nowMs,
    });
    await store.updateDraft({
      pactId: draft.id,
      actorAddresses: [seller],
      expectedVersion: 1,
      terms: { ...BASE_TERMS, title: 'Updated title v2' },
      nowMs: nowMs + 1000,
    });
    await assert.rejects(
      () =>
        store.acceptInvitation({
          rawToken: inv3.token,
          buyerAddress: buyer,
          actorAddresses: [buyer],
          nowMs: nowMs + 2000,
        }),
      (err: unknown) => err instanceof PactConflictError && err.code === 'STALE_VERSION',
    );

    // 4. Current invitation acceptance is idempotent for same buyer, conflict for another
    const inv4 = await store.createInvitation({
      pactId: draft.id,
      actorAddresses: [seller],
      createdBy: seller,
      expiresInSeconds: 3600,
      nowMs: nowMs + 2000,
    });
    const firstAccept = await store.acceptInvitation({
      rawToken: inv4.token,
      buyerAddress: buyer,
      actorAddresses: [buyer],
      nowMs: nowMs + 3000,
    });
    const retryAccept = await store.acceptInvitation({
      rawToken: inv4.token,
      buyerAddress: buyer,
      actorAddresses: [buyer],
      nowMs: nowMs + 4000,
    });
    assert.deepEqual(retryAccept, firstAccept);

    await assert.rejects(
      () =>
        store.acceptInvitation({
          rawToken: inv4.token,
          buyerAddress: otherBuyer,
          actorAddresses: [otherBuyer],
          nowMs: nowMs + 5000,
        }),
      PactConflictError,
    );
  });
});

describe('Immutable terms hashing and version comparison (#429)', () => {
  test('canonicalizes supported terms and separates hash domains/versions', () => {
    const metadataA: PactTerms = {
      ...BASE_TERMS,
      metadata: { z: 'last', a: 'first' },
    };
    const metadataB: PactTerms = {
      ...BASE_TERMS,
      dueAt: '2026-12-31T00:00:00Z',
      metadata: { a: 'first', z: 'last' },
    };

    assert.deepEqual(canonicalizePactTerms(metadataA), canonicalizePactTerms(metadataB));
    assert.equal(computeTermsHash(metadataA), computeTermsHash(metadataB));
    assert.equal(
      computeTermsHash(BASE_TERMS),
      computeTermsHash({ ...BASE_TERMS, metadata: {} }),
    );
    assert.notEqual(computeTermsHash(BASE_TERMS), computeLegacyTermsHash(BASE_TERMS));
    assert.notEqual(
      computeTermsHash(BASE_TERMS),
      computeTermsHash(BASE_TERMS, { version: 'pact-terms.v2' }),
    );
    assert.notEqual(
      computeTermsHash(BASE_TERMS),
      computeTermsHash(BASE_TERMS, { domain: 'pactum.payment-pact.other' }),
    );

    const hash = computeTermsHash(BASE_TERMS);
    assert.equal(
      verifyTermsHash(BASE_TERMS, hash, { version: PACT_TERMS_HASH_VERSION }),
      true,
    );
    assert.equal(verifyTermsHash(BASE_TERMS, hash, { version: 'pact-terms.v999' }), false);
    assert.equal(verifyTermsHash({ ...BASE_TERMS, amountMinor: 50_001 }, hash), false);

    const legacyHash = computeLegacyTermsHash(BASE_TERMS);
    assert.equal(computeLegacyTermsHash(BASE_TERMS), legacyHash);
    assert.equal(verifyTermsHash(BASE_TERMS, legacyHash), true);
    assert.equal(verifyTermsHash(BASE_TERMS, legacyHash, { allowLegacy: false }), false);
  });

  test('rejects unsupported or malformed terms before hashing', () => {
    assert.throws(
      () => canonicalizePactTerms({ ...BASE_TERMS, amountMinor: 10.5 }),
      PactValidationError,
    );
    assert.throws(
      () => canonicalizePactTerms({ ...BASE_TERMS, unknownField: 'not supported' }),
      PactValidationError,
    );
  });

  test('compares material and party changes deterministically', () => {
    const seller = Keypair.random().publicKey();
    const buyer = Keypair.random().publicKey();
    const parties = { seller, buyer: null, resolver: null };
    const from: PactVersionRecord = {
      pactId: 'pact-compare-fixture',
      version: 1,
      terms: BASE_TERMS,
      termsHash: computeTermsHash(BASE_TERMS),
      termsHashVersion: PACT_TERMS_HASH_VERSION,
      parties,
      createdBy: seller,
      createdAt: '2026-01-01T00:00:00.000Z',
      frozen: false,
    };
    const toTerms: PactTerms = {
      ...BASE_TERMS,
      title: 'Website redesign milestone 2',
      amountMinor: 55_000,
    };
    const to: PactVersionRecord = {
      ...from,
      version: 2,
      terms: toTerms,
      termsHash: computeTermsHash(toTerms),
      parties: { ...parties, buyer },
    };

    const comparison = comparePactVersions(from, to);
    assert.equal(comparison.materialChange, true);
    assert.equal(comparison.termsHashEqual, false);
    assert.equal(comparison.storedTermsHashEqual, false);
    assert.equal(
      comparison.changes.some(
        (change) => change.field === 'amountMinor' && change.kind === 'amount' && change.material,
      ),
      true,
    );
    assert.equal(
      comparison.changes.some((change) => change.field === 'title' && !change.material),
      true,
    );
    assert.deepEqual(
      comparison.partyChanges.map((change) => change.role),
      ['buyer'],
    );
  });

  test('authorizes and validates version comparison at the store boundary', async () => {
    const store = new InMemoryPactStore();
    const seller = Keypair.random().publicKey();
    const outsider = Keypair.random().publicKey();
    const draft = await store.createDraft({ seller, terms: BASE_TERMS });
    await store.updateDraft({
      pactId: draft.id,
      actorAddresses: [seller],
      expectedVersion: 1,
      terms: { ...BASE_TERMS, dueAt: '2027-01-15T00:00:00.000Z' },
    });

    const comparison = await store.compareVersions({
      pactId: draft.id,
      fromVersion: 1,
      toVersion: 2,
      actorAddresses: [seller],
    });
    assert.equal(comparison.materialChange, true);
    assert.equal(
      comparison.changes.some((change) => change.field === 'dueAt' && change.kind === 'deadline'),
      true,
    );

    await assert.rejects(
      () =>
        store.compareVersions({
          pactId: draft.id,
          fromVersion: 1,
          toVersion: 2,
          actorAddresses: [outsider],
        }),
      (error: unknown) => error instanceof PactForbiddenError && error.code === 'PACT_ACCESS_DENIED',
    );
    await assert.rejects(
      () =>
        store.compareVersions({
          pactId: draft.id,
          fromVersion: 0,
          toVersion: 2,
          actorAddresses: [seller],
        }),
      (error: unknown) => error instanceof PactValidationError && error.code === 'INVALID_VERSION',
    );
  });

  test('rejects an invitation pinned to parties that changed in the draft', async () => {
    const store = new InMemoryPactStore();
    const seller = Keypair.random().publicKey();
    const buyer = Keypair.random().publicKey();
    const replacementSeller = Keypair.random().publicKey();
    const draft = await store.createDraft({ seller, terms: BASE_TERMS });
    const { token } = await store.createInvitation({
      pactId: draft.id,
      actorAddresses: [seller],
      createdBy: seller,
      expiresInSeconds: 3600,
    });

    await store.updateRole({
      pactId: draft.id,
      targetRole: 'seller',
      newAddress: replacementSeller,
      actorAddresses: [seller],
    });

    await assert.rejects(
      () =>
        store.acceptInvitation({
          rawToken: token,
          buyerAddress: buyer,
          actorAddresses: [buyer],
        }),
      (error: unknown) => error instanceof PactConflictError && error.code === 'PARTIES_CHANGED',
    );
  });
});

describe('Approval and cancellation command APIs (#431)', () => {
  test('builds buyer approval intent bound to accepted terms and revision', async () => {
    const store = new InMemoryPactStore();
    const seller = Keypair.random().publicKey();
    const buyer = Keypair.random().publicKey();
    const draft = await store.createDraft({ seller, terms: BASE_TERMS });
    const { token } = await store.createInvitation({
      pactId: draft.id,
      actorAddresses: [seller],
      createdBy: seller,
      expiresInSeconds: 3600,
    });
    const accepted = await store.acceptInvitation({ rawToken: token, buyerAddress: buyer, actorAddresses: [buyer] });

    const result = await store.buildApproveReleaseIntent({
      pactId: accepted.id,
      actorAddress: buyer,
      actorAddresses: [buyer],
      expectedVersion: accepted.acceptedVersion!,
      revision: 1,
      contentDigest: 'a'.repeat(64),
      evidenceDigest: null,
      idempotencyKey: 'approve-1',
    });

    assert.equal(result.duplicate, false);
    assert.equal(result.intent.action, 'approve_release');
    assert.equal(result.intent.role, 'buyer');
    assert.equal(result.intent.actor, buyer);
    assert.equal(result.intent.acceptedVersion, accepted.acceptedVersion);
    assert.equal(result.intent.termsHash, accepted.termsHash);
    assert.deepEqual(result.intent.requiresSignaturesFrom, ['buyer']);
    assert.equal(result.intent.payload.domain, 'pactum.pact.command.v1');

    const replay = await store.buildApproveReleaseIntent({
      pactId: accepted.id,
      actorAddress: buyer,
      actorAddresses: [buyer],
      expectedVersion: accepted.acceptedVersion!,
      revision: 1,
      contentDigest: 'a'.repeat(64),
      evidenceDigest: null,
      idempotencyKey: 'approve-1',
    });
    assert.equal(replay.duplicate, true);

    await assert.rejects(
      () =>
        store.buildApproveReleaseIntent({
          pactId: accepted.id,
          actorAddress: seller,
          actorAddresses: [seller],
          expectedVersion: accepted.acceptedVersion!,
          revision: 1,
          contentDigest: 'a'.repeat(64),
          idempotencyKey: 'approve-2',
        }),
      (error: unknown) => error instanceof PactForbiddenError,
    );
  });

  test('records cancellation consent and returns execute intent only after both parties consent to same state', async () => {
    const store = new InMemoryPactStore();
    const seller = Keypair.random().publicKey();
    const buyer = Keypair.random().publicKey();
    const draft = await store.createDraft({ seller, terms: BASE_TERMS });
    const { token } = await store.createInvitation({
      pactId: draft.id,
      actorAddresses: [seller],
      createdBy: seller,
      expiresInSeconds: 3600,
    });
    const accepted = await store.acceptInvitation({ rawToken: token, buyerAddress: buyer, actorAddresses: [buyer] });
    const reasonDigest = 'b'.repeat(64);

    const buyerConsent = await store.recordCancelConsent({
      pactId: accepted.id,
      actorAddress: buyer,
      actorAddresses: [buyer],
      expectedVersion: accepted.acceptedVersion!,
      reasonDigest,
      idempotencyKey: 'consent-buyer-1',
    });
    assert.equal(buyerConsent.intent.action, 'consent_cancel');
    assert.equal(buyerConsent.intent.role, 'buyer');
    assert.equal(buyerConsent.mutualReady, false);
    assert.equal(buyerConsent.intent.status, 'ready_for_signature');

    await assert.rejects(
      () =>
        store.executeMutualCancellation({
          pactId: accepted.id,
          actorAddress: buyer,
          actorAddresses: [buyer],
          expectedVersion: accepted.acceptedVersion!,
          reasonDigest,
          idempotencyKey: 'exec-1',
        }),
      (error: unknown) => error instanceof PactConflictError && (error as PactConflictError).code === 'MUTUAL_CONSENT_REQUIRED',
    );

    const sellerConsent = await store.recordCancelConsent({
      pactId: accepted.id,
      actorAddress: seller,
      actorAddresses: [seller],
      expectedVersion: accepted.acceptedVersion!,
      reasonDigest,
      idempotencyKey: 'consent-seller-1',
    });
    assert.equal(sellerConsent.mutualReady, true);

    const exec = await store.executeMutualCancellation({
      pactId: accepted.id,
      actorAddress: seller,
      actorAddresses: [seller],
      expectedVersion: accepted.acceptedVersion!,
      reasonDigest,
      idempotencyKey: 'exec-1',
    });
    assert.equal(exec.intent.action, 'execute_cancel');
    assert.equal(exec.mutualReady, true);
    assert.equal(exec.intent.termsHash, accepted.termsHash);
    assert.deepEqual(exec.intent.requiresSignaturesFrom, ['buyer', 'seller']);
    assert.equal(exec.intent.payload.reasonDigest, reasonDigest);
  });

  test('rejects stale or tampered cancellation commands', async () => {
    const store = new InMemoryPactStore();
    const seller = Keypair.random().publicKey();
    const buyer = Keypair.random().publicKey();
    const outsider = Keypair.random().publicKey();
    const draft = await store.createDraft({ seller, terms: BASE_TERMS });
    const { token } = await store.createInvitation({
      pactId: draft.id,
      actorAddresses: [seller],
      createdBy: seller,
      expiresInSeconds: 3600,
    });
    const accepted = await store.acceptInvitation({ rawToken: token, buyerAddress: buyer, actorAddresses: [buyer] });
    const reasonDigest = 'c'.repeat(64);

    await assert.rejects(
      () =>
        store.recordCancelConsent({
          pactId: accepted.id,
          actorAddress: outsider,
          actorAddresses: [outsider],
          expectedVersion: accepted.acceptedVersion!,
          reasonDigest,
          idempotencyKey: 'x',
        }),
      (error: unknown) => error instanceof PactForbiddenError,
    );

    await assert.rejects(
      () =>
        store.recordCancelConsent({
          pactId: accepted.id,
          actorAddress: buyer,
          actorAddresses: [buyer],
          expectedVersion: 999,
          reasonDigest,
          idempotencyKey: 'x2',
        }),
      (error: unknown) => error instanceof PactConflictError && (error as PactConflictError).code === 'STALE_VERSION',
    );

    await assert.rejects(
      () =>
        store.recordCancelConsent({
          pactId: accepted.id,
          actorAddress: buyer,
          actorAddresses: [buyer],
          expectedVersion: accepted.acceptedVersion!,
          reasonDigest: 'not-a-digest',
          idempotencyKey: 'x3',
        }),
      (error: unknown) => error instanceof PactValidationError,
    );
  });
});
