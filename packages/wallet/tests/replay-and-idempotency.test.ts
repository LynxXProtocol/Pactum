/**
 * Replay safety and idempotency:
 *   - duplicate operationId is served from the receipt cache (no new mutation),
 *   - a consumed nonce is a hard REPLAY_DETECTED,
 *   - a challenge minted against an older authority version is STALE_CHALLENGE,
 *   - concurrent identical submissions collapse to exactly one applied change.
 */
import { describe, expect, it } from 'vitest';
import { activeCredentials, fromBase64 } from '../src/index';
import { bootstrapAccount, createHarness, expectAuthorityCode, newAccount } from './helpers';

describe('replay safety and idempotency', () => {
  it('serves a duplicate orchestrator submission from the idempotency cache', async () => {
    const harness = createHarness();
    const { account } = await bootstrapAccount(harness);

    const again = await harness.store.enroll({
      account,
      operationId: 'op-bootstrap',
      nonce: 1,
      label: 'Work laptop',
      seed: 'device-bootstrap',
    });

    expect(again.idempotentReplay).toBe(true);
    expect(again.authorityVersion).toBe(1);

    const authority = await harness.store.getAuthority(account);
    expect(authority.credentials).toHaveLength(1);
    expect(authority.auditLog).toHaveLength(1);
  });

  it('applies a duplicate phase-2 submission exactly once', async () => {
    const harness = createHarness();
    const { account, credentialId: primaryId } = await bootstrapAccount(harness);

    const enrolled = await harness.provider.enroll({
      account,
      label: 'Phone',
      role: 'backup',
      seed: 'phone',
    });
    const challenge = await harness.store.prepareEnrollment({
      account,
      operationId: 'op-2',
      nonce: 2,
      label: 'Phone',
      role: 'backup',
      newCredential: { credentialId: enrolled.credentialId, publicKey: enrolled.publicKey },
    });
    const possession = await harness.provider.assert({
      credentialId: enrolled.credentialId,
      challenge: fromBase64(challenge.possessionChallenge),
    });
    const authorization = await harness.provider.assert({
      credentialId: primaryId,
      challenge: fromBase64(challenge.authorizationChallenge as string),
    });

    const first = await harness.store.submitEnrollment(challenge, { possession, authorization });
    expect(first.idempotentReplay).toBe(false);
    expect(first.authorityVersion).toBe(2);

    const second = await harness.store.submitEnrollment(challenge, { possession, authorization });
    expect(second.idempotentReplay).toBe(true);
    expect(second.authorityVersion).toBe(2);

    const authority = await harness.store.getAuthority(account);
    expect(activeCredentials(authority)).toHaveLength(2);
    expect(authority.auditLog).toHaveLength(2);
  });

  it('rejects a nonce that was already consumed (REPLAY_DETECTED)', async () => {
    const harness = createHarness();
    const { account } = await bootstrapAccount(harness); // nonce 1 consumed

    const stale = await harness.store.prepareEnrollment({
      account,
      operationId: 'op-replay',
      nonce: 1,
      label: 'Phone',
      role: 'backup',
      newCredential: { credentialId: 'cred-replay', publicKey: newAccount() },
    });

    await expectAuthorityCode(
      harness.store.submitEnrollment(stale, {
        possession: {
          credentialId: 'cred-replay',
          challenge: stale.possessionChallenge,
          signature: 'AA==',
        },
      }),
      'REPLAY_DETECTED',
    );
  });

  it('rejects a challenge issued before a concurrent change (STALE_CHALLENGE)', async () => {
    const harness = createHarness();
    const { account, credentialId: primaryId } = await bootstrapAccount(harness);

    const stale = await harness.store.prepareEnrollment({
      account,
      operationId: 'op-stale',
      nonce: 2,
      label: 'Tablet',
      role: 'backup',
      newCredential: { credentialId: 'cred-stale', publicKey: newAccount() },
    });

    const concurrent = await harness.store.enroll({
      account,
      operationId: 'op-2',
      nonce: 3,
      label: 'Phone',
      seed: 'phone',
      authorizerCredentialId: primaryId,
    });
    expect(concurrent.authorityVersion).toBe(2);

    await expectAuthorityCode(
      harness.store.submitEnrollment(stale, {
        possession: {
          credentialId: 'cred-stale',
          challenge: stale.possessionChallenge,
          signature: 'AA==',
        },
      }),
      'STALE_CHALLENGE',
    );
  });

  it('collapses concurrent identical submissions to a single applied change', async () => {
    const harness = createHarness();
    const { account, credentialId: primaryId } = await bootstrapAccount(harness);
    const request = {
      account,
      operationId: 'op-2',
      nonce: 2,
      label: 'Phone',
      seed: 'phone',
      authorizerCredentialId: primaryId,
    };

    const [a, b] = await Promise.all([
      harness.store.enroll(request),
      harness.store.enroll(request),
    ]);

    const replays = [a.idempotentReplay, b.idempotentReplay].filter(Boolean);
    expect(replays).toHaveLength(1);
    const authority = await harness.store.getAuthority(account);
    expect(activeCredentials(authority)).toHaveLength(2);
    expect(authority.auditLog).toHaveLength(2);
    expect(authority.authorityVersion).toBe(2);
  });
});
