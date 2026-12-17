/**
 * PACT-057 acceptance criterion: prove that revoked credentials cannot authorize
 * subsequent protected actions. Each test drives a full revoke and then attacks
 * the enforcement boundary from a different angle.
 */
import { describe, expect, it } from 'vitest';
import { activeCredentials, fromBase64 } from '../src/index';
import { bootstrapAccount, createHarness, expectAuthorityCode } from './helpers';

async function accountWithRevokedPrimary(): Promise<{
  harness: ReturnType<typeof createHarness>;
  account: string;
  primaryId: string;
  backupId: string;
}> {
  const harness = createHarness();
  const { account, credentialId: primaryId } = await bootstrapAccount(harness);
  const enrollResult = await harness.store.enroll({
    account,
    operationId: 'op-2',
    nonce: 2,
    label: 'Phone',
    seed: 'phone',
    authorizerCredentialId: primaryId,
  });
  const backupId = activeCredentials(enrollResult.authority).find((c) => c.id !== primaryId)!.id;
  await harness.store.revoke({
    account,
    operationId: 'op-3',
    nonce: 3,
    credentialId: primaryId,
    authorizerCredentialId: backupId,
  });
  return { harness, account, primaryId, backupId };
}

describe('revoked credentials cannot authorize any subsequent protected action', () => {
  it('rejects a protected action signed by a revoked credential, even with a valid signature', async () => {
    const { harness, account, primaryId } = await accountWithRevokedPrimary();

    // The authenticator still physically holds the key, so the signature is valid.
    expect(harness.provider.getKeypair(primaryId)).toBeDefined();

    await expectAuthorityCode(
      harness.store.authorizeProtectedAction(
        {
          account,
          operationId: 'act-1',
          nonce: 4,
          action: 'commitment.create',
          payload: { amount: '100' },
        },
        primaryId,
      ),
      'REVOKED_CREDENTIAL',
    );
  });

  it('rejects a revoked credential presented directly at the enforcement boundary', async () => {
    const { harness, account, primaryId } = await accountWithRevokedPrimary();

    const challenge = await harness.store.prepareProtectedAction({
      account,
      operationId: 'act-2',
      nonce: 4,
      action: 'commitment.create',
      payload: { amount: '100' },
    });
    const proof = await harness.provider.assert({
      credentialId: primaryId,
      challenge: fromBase64(challenge.challenge),
    });

    await expectAuthorityCode(
      harness.store.submitProtectedAction(challenge, proof),
      'REVOKED_CREDENTIAL',
    );
  });

  it('rejects a revoked credential used as the authorizer of a new enrollment', async () => {
    const { harness, account, primaryId } = await accountWithRevokedPrimary();

    await expectAuthorityCode(
      harness.store.enroll({
        account,
        operationId: 'op-4',
        nonce: 4,
        label: 'Tablet',
        seed: 'tablet',
        authorizerCredentialId: primaryId,
      }),
      'REVOKED_CREDENTIAL',
    );
  });

  it('rejects a revoked credential used to authorize a further revocation', async () => {
    const { harness, account, primaryId, backupId } = await accountWithRevokedPrimary();

    await expectAuthorityCode(
      harness.store.revoke({
        account,
        operationId: 'op-5',
        nonce: 4,
        credentialId: backupId,
        authorizerCredentialId: primaryId,
      }),
      'REVOKED_CREDENTIAL',
    );
  });

  it('stops a revoked credential from authorizing a recovery', async () => {
    const { harness, account, primaryId, backupId } = await accountWithRevokedPrimary();

    await expectAuthorityCode(
      harness.store.recover({
        account,
        operationId: 'op-6',
        nonce: 4,
        lostCredentialIds: [backupId],
        label: 'Replacement',
        survivorCredentialId: primaryId,
        seed: 'replacement',
      }),
      'REVOKED_CREDENTIAL',
    );
  });

  it('still allows the surviving active credential to authorize a protected action', async () => {
    const { harness, account, backupId } = await accountWithRevokedPrimary();

    const grant = await harness.store.authorizeProtectedAction(
      {
        account,
        operationId: 'act-3',
        nonce: 4,
        action: 'commitment.create',
        payload: { amount: '100' },
      },
      backupId,
    );

    expect(grant.granted).toBe(true);
    expect(grant.credentialId).toBe(backupId);
    expect(grant.authorityVersion).toBe(3);
  });

  it('refuses to revoke the last active credential (anti-stranding invariant)', async () => {
    const harness = createHarness();
    const { account, credentialId } = await bootstrapAccount(harness);

    await expectAuthorityCode(
      harness.store.revoke({
        account,
        operationId: 'op-last',
        nonce: 2,
        credentialId,
        authorizerCredentialId: credentialId,
      }),
      'LAST_CREDENTIAL',
    );
  });
});
