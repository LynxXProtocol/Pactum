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
    assert.match(
      statements.find((sql) => sql.startsWith('UPDATE pacts')) ?? '',
      /status = 'draft'/,
    );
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
