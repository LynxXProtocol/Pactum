import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import {
  InMemoryPactStore,
  PactConflictError,
  PactForbiddenError,
  PactGoneError,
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
