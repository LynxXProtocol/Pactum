import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import { Keypair } from '@stellar/stellar-sdk';
import {
  AuthConflictError,
  AuthForbiddenError,
  AuthService,
  AuthUnauthorizedError,
  AuthValidationError,
  InMemoryAuthStore,
  assertPactAccess,
  verifyStellarSignature,
  type ContractAuthVerifier,
} from './index';

function signMessage(keypair: Keypair, message: string): string {
  return keypair.sign(Buffer.from(message, 'utf8')).toString('base64');
}

describe('Authenticated object-level authorization (#495)', () => {
  test('verifies Albedo signatures bound to the account and challenge', async () => {
    const auth = new AuthService({ sessionSecret: 'test-secret-at-least-16-chars' });
    const wallet = Keypair.random();
    const challenge = await auth.issueChallenge({ address: wallet.publicKey() });
    const digest = createHash('sha256').update(`${wallet.publicKey()}:${challenge.message}`).digest();
    const signature = wallet.sign(digest).toString('base64');
    assert.equal(verifyStellarSignature(wallet.publicKey(), challenge.message + '!', signature), false);
    assert.equal(verifyStellarSignature(Keypair.random().publicKey(), challenge.message, signature), false);
    const session = await auth.verifyChallengeAndCreateSession({
      address: wallet.publicKey(), challengeId: challenge.challengeId, signature,
    });
    assert.equal((await auth.authenticateToken(session.token)).primaryAddress, wallet.publicKey());
  });

  test('accepts a SEP-53 wallet signature for a single-use challenge', async () => {
    const auth = new AuthService({ sessionSecret: 'test-secret-at-least-16-chars' });
    const wallet = Keypair.random();
    const challenge = await auth.issueChallenge({
      address: wallet.publicKey(),
      purpose: 'auth_session',
    });
    const session = await auth.verifyChallengeAndCreateSession({
      challengeId: challenge.challengeId,
      address: wallet.publicKey(),
      signature: wallet.signMessage(challenge.message).toString('base64'),
    });
    assert.equal((await auth.authenticateToken(session.token)).primaryAddress, wallet.publicKey());
  });

  test('issues single-use challenge, verifies Stellar signature, and rejects replay', async () => {
    const nowMs = 1_700_000_000_000;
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

    await assert.rejects(
      () => auth.authenticateToken('tampered.token.value'),
      AuthUnauthorizedError,
    );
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

  test('requires account-link challenges to bind the authenticated primary address', async () => {
    const auth = new AuthService({ sessionSecret: 'test-secret-at-least-16-chars' });
    const primary = Keypair.random();
    const target = Keypair.random();
    const primaryChallenge = await auth.issueChallenge({ address: primary.publicKey() });
    const { subject } = await auth.verifyChallengeAndCreateSession({
      challengeId: primaryChallenge.challengeId,
      address: primary.publicKey(),
      signature: signMessage(primary, primaryChallenge.message),
    });
    const linkChallenge = await auth.issueChallenge({
      address: target.publicKey(),
      purpose: 'account_link',
    });

    await assert.rejects(
      () => auth.linkAccount(subject, {
        targetAddress: target.publicKey(),
        challengeId: linkChallenge.challengeId,
        signature: signMessage(target, linkChallenge.message),
      }),
      (error: unknown) => error instanceof AuthForbiddenError && error.code === 'LINK_CONTEXT_MISMATCH',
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

  test('requires role-change challenges to bind the pact and target role', async () => {
    const auth = new AuthService({ sessionSecret: 'test-secret-at-least-16-chars' });
    const seller = Keypair.random();
    const resolver = Keypair.random();
    const sellerChallenge = await auth.issueChallenge({ address: seller.publicKey() });
    const { subject } = await auth.verifyChallengeAndCreateSession({
      challengeId: sellerChallenge.challengeId,
      address: seller.publicKey(),
      signature: signMessage(seller, sellerChallenge.message),
    });
    const roleChallenge = await auth.issueChallenge({
      address: resolver.publicKey(),
      purpose: 'role_change',
    });

    await assert.rejects(
      () => auth.authorizeRoleChange(subject, { seller: seller.publicKey(), resolver: null }, {
        pactId: 'pact-1',
        targetRole: 'resolver',
        newAddress: resolver.publicKey(),
        challengeId: roleChallenge.challengeId,
        signature: signMessage(resolver, roleChallenge.message),
      }),
      (error: unknown) => error instanceof AuthForbiddenError && error.code === 'ROLE_CONTEXT_MISMATCH',
    );
  });
});

describe('Contract-account (C-account) session verification (#491)', () => {
  const CONTRACT_ACCOUNT = 'CCLVGFF5QV2GSBGS77YBK7XZFDNMUWYKPRJCX7RXFW3PTHVKU477DKLT';

  test('never treats C-accounts as Ed25519 keys', () => {
    assert.equal(
      verifyStellarSignature(CONTRACT_ACCOUNT, 'hello', Buffer.alloc(64).toString('base64')),
      false,
    );
  });

  test('verifies C-account challenge with bound domain/network/nonce and creates session', async () => {
    const observed: { input?: Parameters<ContractAuthVerifier['verifyContractAuth']>[0] } = {};
    const verifier: ContractAuthVerifier = {
      async verifyContractAuth(input) {
        observed.input = input;
        return {
          verified: true,
          standard: input.standard,
          cpuInstructions: 450_000,
          memoryBytes: 32_768,
        };
      },
    };

    const auth = new AuthService({
      store: new InMemoryAuthStore(),
      sessionSecret: 'test-session-secret-0123456789',
      domain: 'app.pactum.test',
      networkPassphrase: 'Test SDF Network ; September 2015',
      contractAuthVerifier: verifier,
    });

    const challenge = await auth.issueChallenge({
      address: CONTRACT_ACCOUNT,
      authStandard: 'soroban_check_auth',
    });

    assert.equal(challenge.accountType, 'c_account');
    assert.equal(challenge.authStandard, 'soroban_check_auth');
    assert.equal(challenge.domain, 'app.pactum.test');
    assert.equal(challenge.networkPassphrase, 'Test SDF Network ; September 2015');
    assert.ok(challenge.challengeDigest);
    assert.ok(challenge.message.includes('Domain: app.pactum.test'));

    const session = await auth.verifyChallengeAndCreateSession({
      challengeId: challenge.challengeId,
      address: CONTRACT_ACCOUNT,
      signature: 'soroban-auth-entry-payload-v1',
      domain: 'app.pactum.test',
      networkPassphrase: 'Test SDF Network ; September 2015',
      authStandard: 'soroban_check_auth',
    });

    assert.equal(session.subject.primaryAddress, CONTRACT_ACCOUNT);
    assert.ok(observed.input);
    assert.equal(observed.input.nonce, challenge.nonce);
    assert.equal(observed.input.challengeDigest, challenge.challengeDigest);

    const authenticated = await auth.authenticateToken(session.token);
    assert.equal(authenticated.primaryAddress, CONTRACT_ACCOUNT);
  });

  test('rejects domain/network mismatch, oversized payloads, and CPU budget overruns', async () => {
    const auth = new AuthService({
      store: new InMemoryAuthStore(),
      sessionSecret: 'test-session-secret-0123456789',
      domain: 'app.pactum.test',
      networkPassphrase: 'Test SDF Network ; September 2015',
      contractAuthResourceLimits: {
        maxSignatureBytes: 128,
        maxCpuInstructions: 500_000,
        maxMemoryBytes: 65_536,
        verificationTimeoutMs: 200,
      },
      contractAuthVerifier: {
        async verifyContractAuth(input) {
          if (input.signature === 'exceed-cpu') {
            return { verified: true, standard: input.standard, cpuInstructions: 999_999 };
          }
          return { verified: true, standard: input.standard, cpuInstructions: 100_000 };
        },
      },
    });

    const c1 = await auth.issueChallenge({ address: CONTRACT_ACCOUNT });
    await assert.rejects(
      () =>
        auth.verifyChallengeAndCreateSession({
          challengeId: c1.challengeId,
          address: CONTRACT_ACCOUNT,
          signature: 'valid-sig',
          domain: 'evil.example.com',
        }),
      (err: unknown) => err instanceof AuthUnauthorizedError && err.code === 'DOMAIN_MISMATCH',
    );

    const c2 = await auth.issueChallenge({ address: CONTRACT_ACCOUNT });
    await assert.rejects(
      () =>
        auth.verifyChallengeAndCreateSession({
          challengeId: c2.challengeId,
          address: CONTRACT_ACCOUNT,
          signature: 'x'.repeat(200),
        }),
      (err: unknown) =>
        err instanceof AuthValidationError && err.code === 'SIGNATURE_SIZE_OUT_OF_BOUNDS',
    );

    const c3 = await auth.issueChallenge({ address: CONTRACT_ACCOUNT });
    await assert.rejects(
      () =>
        auth.verifyChallengeAndCreateSession({
          challengeId: c3.challengeId,
          address: CONTRACT_ACCOUNT,
          signature: 'exceed-cpu',
        }),
      (err: unknown) =>
        err instanceof AuthUnauthorizedError && err.code === 'CONTRACT_AUTH_RESOURCE_EXCEEDED',
    );
  });

  test('fails closed when contractAuthVerifier is not configured', async () => {
    const auth = new AuthService({
      store: new InMemoryAuthStore(),
      sessionSecret: 'test-session-secret-0123456789',
    });

    const challenge = await auth.issueChallenge({ address: CONTRACT_ACCOUNT });
    await assert.rejects(
      () =>
        auth.verifyChallengeAndCreateSession({
          challengeId: challenge.challengeId,
          address: CONTRACT_ACCOUNT,
          signature: 'some-auth-entry',
        }),
      (err: unknown) =>
        err instanceof AuthUnauthorizedError && err.code === 'CONTRACT_AUTH_NOT_CONFIGURED',
    );
  });

  test('rejects a verifier result for a different contract-auth standard', async () => {
    const auth = new AuthService({
      sessionSecret: 'test-session-secret-0123456789',
      contractAuthVerifier: {
        async verifyContractAuth() {
          return { verified: true, standard: 'sep43_auth_entry' };
        },
      },
    });
    const challenge = await auth.issueChallenge({
      address: CONTRACT_ACCOUNT,
      authStandard: 'soroban_check_auth',
    });

    await assert.rejects(
      () => auth.verifyChallengeAndCreateSession({
        challengeId: challenge.challengeId,
        address: CONTRACT_ACCOUNT,
        signature: 'contract-auth-proof',
      }),
      (error: unknown) =>
        error instanceof AuthUnauthorizedError && error.code === 'INVALID_CONTRACT_SIGNATURE',
    );
  });
});
