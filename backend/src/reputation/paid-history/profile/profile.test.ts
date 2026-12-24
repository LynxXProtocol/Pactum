import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCreateProfilePayload,
  buildLinkChallengePayload,
  buildRevokeLinkPayload,
  buildUpdateProfilePayload,
  ProfileOwnershipService,
} from './profileStore';
import { evaluateLinkedProfileHistory } from './profileHistory';
import { ProfileError } from './types';
import {
  createFixtureVerifier,
  makePaidRecord,
  TestClock,
  WALLET_ALICE_PRIMARY,
  WALLET_ALICE_SECONDARY,
  WALLET_ATTACKER,
  WALLET_BOB_PRIMARY,
  WALLET_COUNTERPARTY_1,
  WALLET_COUNTERPARTY_2,
} from './fixtures';

function setup() {
  const clock = new TestClock(1_760_000_000);
  const { verifier, sign } = createFixtureVerifier();
  const service = new ProfileOwnershipService({ verifier, clock });
  return { clock, sign, service };
}

function createAliceProfile(ctx: ReturnType<typeof setup>) {
  const now = ctx.clock.nowSeconds();
  const payload = buildCreateProfilePayload(WALLET_ALICE_PRIMARY, 'alice_dev', 'n-create-1');
  return ctx.service.createProfile({
    primaryWallet: WALLET_ALICE_PRIMARY,
    handle: 'alice_dev',
    displayName: 'Alice',
    proof: ctx.sign(WALLET_ALICE_PRIMARY, payload, 'n-create-1', now, now + 300),
  });
}

describe('Profile Ownership & Account Linking — Attack & Invariant Tests (#509)', () => {
  it('ATTACK: stolen session without cryptographic wallet signature cannot create, update, link, or revoke', () => {
    const ctx = setup();
    assert.throws(
      () =>
        ctx.service.createProfile({
          primaryWallet: WALLET_ALICE_PRIMARY,
          handle: 'alice_dev',
          displayName: 'Alice',
          proof: null,
        }),
      (err: unknown) => err instanceof ProfileError && err.code === 'STOLEN_SESSION_REJECTED',
    );

    const alice = createAliceProfile(ctx);
    assert.throws(
      () =>
        ctx.service.updateProfile({
          profileId: alice.profileId,
          displayName: 'Hacked Alice',
          proof: null,
        }),
      (err: unknown) => err instanceof ProfileError && err.code === 'STOLEN_SESSION_REJECTED',
    );

    // Attacker signing with their own key for Alice's profile
    const now = ctx.clock.nowSeconds();
    const forgedPayload = buildUpdateProfilePayload(
      alice.profileId,
      WALLET_ALICE_PRIMARY,
      'Hacked',
      'n-att-1',
    );
    assert.throws(
      () =>
        ctx.service.updateProfile({
          profileId: alice.profileId,
          displayName: 'Hacked',
          proof: ctx.sign(WALLET_ATTACKER, forgedPayload, 'n-att-1', now, now + 300),
        }),
      (err: unknown) => err instanceof ProfileError && err.code === 'UNAUTHORIZED_SIGNER',
    );
  });

  it('ATTACK: one-sided linking never activates a link until BOTH wallets sign the challenge', () => {
    const ctx = setup();
    const alice = createAliceProfile(ctx);
    const now = ctx.clock.nowSeconds();
    const expiresAt = now + 300;
    const linkPayload = buildLinkChallengePayload(
      alice.profileId,
      WALLET_ALICE_PRIMARY,
      WALLET_ALICE_SECONDARY,
      'n-link-1',
      expiresAt,
    );

    // Phase 1: Primary signs
    const challenge = ctx.service.initiateLink({
      profileId: alice.profileId,
      targetWallet: WALLET_ALICE_SECONDARY,
      primaryProof: ctx.sign(WALLET_ALICE_PRIMARY, linkPayload, 'n-link-1', now, expiresAt),
    });
    assert.equal(challenge.status, 'pending_target');
    // Secondary wallet is NOT yet active
    assert.deepEqual(ctx.service.getActiveWallets(alice.profileId), [WALLET_ALICE_PRIMARY]);

    // Missing target proof fails closed
    assert.throws(
      () => ctx.service.completeLink({ challengeId: challenge.challengeId, targetProof: null }),
      (err: unknown) => err instanceof ProfileError && err.code === 'ONE_SIDED_LINK_INCOMPLETE',
    );

    // Primary trying to sign Phase 2 on behalf of target fails closed
    assert.throws(
      () =>
        ctx.service.completeLink({
          challengeId: challenge.challengeId,
          targetProof: ctx.sign(WALLET_ALICE_PRIMARY, linkPayload, 'n-link-2', now, expiresAt),
        }),
      (err: unknown) => err instanceof ProfileError && err.code === 'UNAUTHORIZED_SIGNER',
    );

    // Phase 2: Target signs the exact same challenge payload -> link activates
    const completed = ctx.service.completeLink({
      challengeId: challenge.challengeId,
      targetProof: ctx.sign(WALLET_ALICE_SECONDARY, linkPayload, 'n-link-1', now, expiresAt),
    });
    assert.equal(completed.idempotentReplay, false);
    assert.deepEqual(ctx.service.getActiveWallets(alice.profileId), [
      WALLET_ALICE_PRIMARY,
      WALLET_ALICE_SECONDARY,
    ]);

    // Idempotent replay of completed challenge
    const replay = ctx.service.completeLink({
      challengeId: challenge.challengeId,
      targetProof: null,
    });
    assert.equal(replay.idempotentReplay, true);
  });

  it('ATTACK: prevents duplicate profiles for the same wallet and duplicate handles', () => {
    const ctx = setup();
    createAliceProfile(ctx);
    const now = ctx.clock.nowSeconds();

    // Same wallet attempting a second profile
    const p2 = buildCreateProfilePayload(WALLET_ALICE_PRIMARY, 'alice_alt', 'n-dup-1');
    assert.throws(
      () =>
        ctx.service.createProfile({
          primaryWallet: WALLET_ALICE_PRIMARY,
          handle: 'alice_alt',
          displayName: 'Alice Alt',
          proof: ctx.sign(WALLET_ALICE_PRIMARY, p2, 'n-dup-1', now, now + 300),
        }),
      (err: unknown) => err instanceof ProfileError && err.code === 'DUPLICATE_PROFILE',
    );

    // Different wallet attempting to steal Alice's handle
    const p3 = buildCreateProfilePayload(WALLET_BOB_PRIMARY, 'alice_dev', 'n-dup-2');
    assert.throws(
      () =>
        ctx.service.createProfile({
          primaryWallet: WALLET_BOB_PRIMARY,
          handle: 'alice_dev',
          displayName: 'Bob',
          proof: ctx.sign(WALLET_BOB_PRIMARY, p3, 'n-dup-2', now, now + 300),
        }),
      (err: unknown) => err instanceof ProfileError && err.code === 'HANDLE_TAKEN',
    );
  });

  it('ATTACK: rejects nonce replay and expired link challenges', () => {
    const ctx = setup();
    const alice = createAliceProfile(ctx);
    const now = ctx.clock.nowSeconds();

    // Replaying creation nonce on update
    const updPayload = buildUpdateProfilePayload(
      alice.profileId,
      WALLET_ALICE_PRIMARY,
      'Alice 2',
      'n-create-1',
    );
    assert.throws(
      () =>
        ctx.service.updateProfile({
          profileId: alice.profileId,
          displayName: 'Alice 2',
          proof: ctx.sign(WALLET_ALICE_PRIMARY, updPayload, 'n-create-1', now, now + 300),
        }),
      (err: unknown) => err instanceof ProfileError && err.code === 'NONCE_REPLAYED',
    );

    // Expired challenge
    const expiresAt = now + 60;
    const linkPayload = buildLinkChallengePayload(
      alice.profileId,
      WALLET_ALICE_PRIMARY,
      WALLET_ALICE_SECONDARY,
      'n-exp-1',
      expiresAt,
    );
    const challenge = ctx.service.initiateLink({
      profileId: alice.profileId,
      targetWallet: WALLET_ALICE_SECONDARY,
      primaryProof: ctx.sign(WALLET_ALICE_PRIMARY, linkPayload, 'n-exp-1', now, expiresAt),
    });

    ctx.clock.advance(61);
    assert.throws(
      () =>
        ctx.service.completeLink({
          challengeId: challenge.challengeId,
          targetProof: ctx.sign(WALLET_ALICE_SECONDARY, linkPayload, 'n-exp-1', now, expiresAt),
        }),
      (err: unknown) => err instanceof ProfileError && err.code === 'CHALLENGE_EXPIRED',
    );
  });

  it('prevents history duplication across linked wallets, blocks cross-wallet self-dealing, and handles explicit revocation', () => {
    const ctx = setup();
    const alice = createAliceProfile(ctx);
    const now = ctx.clock.nowSeconds();
    const expiresAt = now + 300;
    const linkPayload = buildLinkChallengePayload(
      alice.profileId,
      WALLET_ALICE_PRIMARY,
      WALLET_ALICE_SECONDARY,
      'n-link-hist',
      expiresAt,
    );
    const ch = ctx.service.initiateLink({
      profileId: alice.profileId,
      targetWallet: WALLET_ALICE_SECONDARY,
      primaryProof: ctx.sign(WALLET_ALICE_PRIMARY, linkPayload, 'n-link-hist', now, expiresAt),
    });
    ctx.service.completeLink({
      challengeId: ch.challengeId,
      targetProof: ctx.sign(WALLET_ALICE_SECONDARY, linkPayload, 'n-link-hist', now, expiresAt),
    });

    const records = [
      // Duplicate pact-1 appearing under BOTH primary and secondary wallets -> must count ONCE
      makePaidRecord({
        pactId: 'pact-1',
        subject: WALLET_ALICE_PRIMARY,
        counterparty: WALLET_COUNTERPARTY_1,
      }),
      makePaidRecord({
        pactId: 'pact-1',
        subject: WALLET_ALICE_SECONDARY,
        counterparty: WALLET_COUNTERPARTY_1,
      }),
      // Legitimate pact-2 on primary
      makePaidRecord({
        pactId: 'pact-2',
        subject: WALLET_ALICE_PRIMARY,
        counterparty: WALLET_COUNTERPARTY_2,
      }),
      // Legitimate pact-3 on secondary
      makePaidRecord({
        pactId: 'pact-3',
        subject: WALLET_ALICE_SECONDARY,
        counterparty: WALLET_COUNTERPARTY_2,
      }),
      // Cross-wallet self-dealing between Alice's own linked wallets -> must be rejected
      makePaidRecord({
        pactId: 'pact-wash',
        subject: WALLET_ALICE_PRIMARY,
        counterparty: WALLET_ALICE_SECONDARY,
      }),
    ];

    const linkedEval = evaluateLinkedProfileHistory({
      profileId: alice.profileId,
      activeWallets: ctx.service.getActiveWallets(alice.profileId),
      records,
    });

    assert.equal(linkedEval.activeWalletCount, 2);
    assert.equal(linkedEval.deduplicatedCrossWalletRecords, 1);
    assert.equal(linkedEval.crossWalletSelfDealingRejected, 1);
    assert.equal(linkedEval.summary.qualifying.total, 3);
    assert.equal(linkedEval.summary.eligible, true);

    // Explicit revocation by the linked wallet itself
    const revPayload = buildRevokeLinkPayload(
      alice.profileId,
      WALLET_ALICE_SECONDARY,
      WALLET_ALICE_SECONDARY,
      'n-rev-1',
    );
    const rev = ctx.service.revokeLink({
      profileId: alice.profileId,
      targetWallet: WALLET_ALICE_SECONDARY,
      proof: ctx.sign(WALLET_ALICE_SECONDARY, revPayload, 'n-rev-1', now, now + 300),
    });
    assert.equal(rev.alreadyRevoked, false);
    assert.deepEqual(ctx.service.getActiveWallets(alice.profileId), [WALLET_ALICE_PRIMARY]);

    // After revocation, secondary wallet's records are immediately excluded
    const afterRevEval = evaluateLinkedProfileHistory({
      profileId: alice.profileId,
      activeWallets: ctx.service.getActiveWallets(alice.profileId),
      records,
    });
    assert.equal(afterRevEval.activeWalletCount, 1);
    assert.equal(afterRevEval.excludedRevokedOrUnlinkedRecords, 2);
    // Only pact-1 and pact-2 remain (+ pact-wash is no longer same-profile self-dealing, so 3 total or 2 if filtered)
    assert.equal(afterRevEval.summary.categories.paid, 3);
  });
});
