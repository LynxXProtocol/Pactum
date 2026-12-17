import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import {
  AuthConflictError,
  AuthForbiddenError,
  AuthService,
  AuthUnauthorizedError,
  InMemoryAuthStore,
  assertPactAccess,
} from './index';

function signMessage(keypair: Keypair, message: string): string {
  return keypair.sign(Buffer.from(message, 'utf8')).toString('base64');
}

describe('Authenticated object-level authorization (#495)', () => {
  test('issues single-use challenge, verifies Stellar signature, and rejects replay', async () => {
    let nowMs = 1_700_000_000_000;
    const auth = new AuthService({
      store: new InMemoryAuthStore(),
      sessionSecret: 'test-secret-at-least-16-chars',
      now: () => nowMs,
    });

    const seller = Keypair.random();
    const challenge = await auth.issueChallenge({
      address: seller.publicKey(),
      purpose: 'auth_session',
    });

    const sig = signMessage(seller, challenge.message);
    const session = await auth.verifyChallengeAndCreateSession({
      challengeId: challenge.challengeId,
      address: seller.publicKey(),
      signature: sig,
    });

    assert.equal(session.subject.primaryAddress, seller.publicKey());
    const authenticated = await auth.authenticateToken(session.token);
    assert.equal(authenticated.primaryAddress, seller.publicKey());

    // Replay of same challenge must fail
    await assert.rejects(
      () =>
        auth.verifyChallengeAndCreateSession({
          challengeId: challenge.challengeId,
          address: seller.publicKey(),
          signature: sig,
        }),
      AuthUnauthorizedError,
    );

    // Revoking session invalidates token immediately
    await auth.revokeSession(authenticated);
    await assert.rejects(() => auth.authenticateToken(session.token), AuthUnauthorizedError);
  });

  test('rejects expired challenges and tampered tokens', async () => {
    let nowMs = 1_700_000_000_000;
    const auth = new AuthService({
      store: new InMemoryAuthStore(),
      sessionSecret: 'test-secret-at-least-16-chars',
      challengeTtlSeconds: 60,
      now: () => nowMs,
    });

    const kp = Keypair.random();
    const challenge = await auth.issueChallenge({ address: kp.publicKey() });
    const sig = signMessage(kp, challenge.message);

    nowMs += 61_000;
    await assert.rejects(
      () =>
        auth.verifyChallengeAndCreateSession({
          challengeId: challenge.challengeId,
          address: kp.publicKey(),
          signature: sig,
        }),
      AuthUnauthorizedError,
    );

    await assert.rejects(() => auth.authenticateToken('tampered.token.value'), AuthUnauthorizedError);
  });

  test('binds account linking to verified control and enforces object-level pact access', async () => {
    const auth = new AuthService({
      store: new InMemoryAuthStore(),
      sessionSecret: 'test-secret-at-least-16-chars',
    });

    const primary = Keypair.random();
    const secondary = Keypair.random();
    const unrelated = Keypair.random();
    const buyer = Keypair.random();

    const c1 = await auth.issueChallenge({ address: primary.publicKey() });
    const { token } = await auth.verifyChallengeAndCreateSession({
      challengeId: c1.challengeId,
      address: primary.publicKey(),
      signature: signMessage(primary, c1.message),
    });
    const subject = await auth.authenticateToken(token);

    // Link secondary with verified control
    const linkChallenge = await auth.issueChallenge({
      address: secondary.publicKey(),
      purpose: 'account_link',
      context: primary.publicKey(),
    });
    await auth.linkAccount(subject, {
      targetAddress: secondary.publicKey(),
      challengeId: linkChallenge.challengeId,
      signature: signMessage(secondary, linkChallenge.message),
    });

    // Refreshed token subject includes linked address
    const refreshed = await auth.authenticateToken(token);
    assert.deepEqual(refreshed.linkedAddresses, [secondary.publicKey()]);

    // Linked secondary can access pact owned by secondary
    const role = assertPactAccess(refreshed, {
      seller: secondary.publicKey(),
      buyer: buyer.publicKey(),
    });
    assert.equal(role, 'seller');

    // Unrelated wallet is denied
    const cUnrelated = await auth.issueChallenge({ address: unrelated.publicKey() });
    const unrelatedSession = await auth.verifyChallengeAndCreateSession({
      challengeId: cUnrelated.challengeId,
      address: unrelated.publicKey(),
      signature: signMessage(unrelated, cUnrelated.message),
    });
    assert.throws(
      () =>
        assertPactAccess(unrelatedSession.subject, {
          seller: primary.publicKey(),
          buyer: buyer.publicKey(),
        }),
      AuthForbiddenError,
    );

    // Another primary cannot steal an already-linked secondary address
    const linkChallenge2 = await auth.issueChallenge({
      address: secondary.publicKey(),
      purpose: 'account_link',
      context: unrelated.publicKey(),
    });
    await assert.rejects(
      () =>
        auth.linkAccount(unrelatedSession.subject, {
          targetAddress: secondary.publicKey(),
          challengeId: linkChallenge2.challengeId,
          signature: signMessage(secondary, linkChallenge2.message),
        }),
      AuthConflictError,
    );
  });

  test('binds role changes to current holder and verified control of new address', async () => {
    const auth = new AuthService({
      store: new InMemoryAuthStore(),
      sessionSecret: 'test-secret-at-least-16-chars',
    });

    const seller = Keypair.random();
    const buyer = Keypair.random();
    const resolver = Keypair.random();
    const attacker = Keypair.random();

    const cSeller = await auth.issueChallenge({ address: seller.publicKey() });
    const sellerSession = await auth.verifyChallengeAndCreateSession({
      challengeId: cSeller.challengeId,
      address: seller.publicKey(),
      signature: signMessage(seller, cSeller.message),
    });

    const cAttacker = await auth.issueChallenge({ address: attacker.publicKey() });
    const attackerSession = await auth.verifyChallengeAndCreateSession({
      challengeId: cAttacker.challengeId,
      address: attacker.publicKey(),
      signature: signMessage(attacker, cAttacker.message),
    });

    const roleChallenge = await auth.issueChallenge({
      address: resolver.publicKey(),
      purpose: 'role_change',
      context: 'pact-1:resolver',
    });
    const roleSig = signMessage(resolver, roleChallenge.message);

    // Attacker cannot assign resolver
    await assert.rejects(
      () =>
        auth.authorizeRoleChange(
          attackerSession.subject,
          { seller: seller.publicKey(), buyer: buyer.publicKey(), resolver: null },
          {
            pactId: 'pact-1',
            targetRole: 'resolver',
            newAddress: resolver.publicKey(),
            challengeId: roleChallenge.challengeId,
            signature: roleSig,
          },
        ),
      AuthForbiddenError,
    );

    // Seller can assign resolver with resolver's signed proof
    const res = await auth.authorizeRoleChange(
      sellerSession.subject,
      { seller: seller.publicKey(), buyer: buyer.publicKey(), resolver: null },
      {
        pactId: 'pact-1',
        targetRole: 'resolver',
        newAddress: resolver.publicKey(),
        challengeId: roleChallenge.challengeId,
        signature: roleSig,
      },
    );
    assert.equal(res.newAddress, resolver.publicKey());
    assert.equal(res.verifiedBy, 'signed_challenge');
  });
});
