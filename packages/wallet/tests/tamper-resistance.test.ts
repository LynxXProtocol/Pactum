/**
 * Tamper resistance at the enforcement boundary: the store re-derives every
 * challenge from untrusted input, so a modified challenge, a corrupted signature,
 * or a signature reused for the wrong proof role is rejected.
 */
import { describe, expect, it } from 'vitest';
import { fromBase64, toBase64 } from '../src/index';
import { bootstrapAccount, createHarness, expectAuthorityCode, newAccount } from './helpers';

async function preparedEnrollment(): Promise<{
  harness: ReturnType<typeof createHarness>;
  account: string;
  primaryId: string;
  challenge: Awaited<ReturnType<ReturnType<typeof createHarness>['store']['prepareEnrollment']>>;
  possession: Awaited<ReturnType<ReturnType<typeof createHarness>['provider']['assert']>>;
  authorization: Awaited<ReturnType<ReturnType<typeof createHarness>['provider']['assert']>>;
}> {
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
  return { harness, account, primaryId, challenge, possession, authorization };
}

describe('tamper resistance at the enforcement boundary', () => {
  it('rejects a challenge whose new credential was swapped after issuance', async () => {
    const { harness, challenge, possession, authorization } = await preparedEnrollment();

    const tampered = {
      ...challenge,
      newCredential: { ...challenge.newCredential, publicKey: newAccount() },
    };

    await expectAuthorityCode(
      harness.store.submitEnrollment(tampered, { possession, authorization }),
      'CHALLENGE_MISMATCH',
    );
  });

  it('rejects a corrupted signature even when the challenge is genuine', async () => {
    const { harness, challenge, possession, authorization } = await preparedEnrollment();

    const corrupted = { ...possession, signature: toBase64(new Uint8Array(64)) };

    await expectAuthorityCode(
      harness.store.submitEnrollment(challenge, { possession: corrupted, authorization }),
      'ASSERTION_INVALID',
    );
  });

  it('prevents cross-role signature reuse (possession proof cannot satisfy authorization)', async () => {
    const { harness, challenge, possession } = await preparedEnrollment();

    await expectAuthorityCode(
      harness.store.submitEnrollment(challenge, {
        possession,
        authorization: { ...possession },
      }),
      'CHALLENGE_MISMATCH',
    );
  });

  it('binds the protected action to its exact payload', async () => {
    const harness = createHarness();
    const { account, credentialId } = await bootstrapAccount(harness);

    const challenge = await harness.store.prepareProtectedAction({
      account,
      operationId: 'act-1',
      nonce: 2,
      action: 'commitment.create',
      payload: { amount: '100' },
    });
    const proof = await harness.provider.assert({
      credentialId,
      challenge: fromBase64(challenge.challenge),
    });

    // An attacker swaps the payload hash the grant would commit to.
    const tampered = { ...challenge, payloadHash: 'deadbeef' };

    await expectAuthorityCode(
      harness.store.submitProtectedAction(tampered, proof),
      'CHALLENGE_MISMATCH',
    );
  });
});
