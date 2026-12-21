/**
 * Recovery: a lost device is revoked and a replacement credential is enrolled,
 * authorized by a surviving device. The recovery threshold is enforced from both
 * the active set and the surviving set.
 */
import { describe, expect, it } from 'vitest';
import { activeCredentials } from '../src/index';
import { bootstrapAccount, createHarness, expectAuthorityCode } from './helpers';

describe('account recovery', () => {
  it('revokes lost credentials and enrolls a replacement authorized by a survivor', async () => {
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

    // The primary device is gone.
    harness.provider.markLost(primaryId);

    const result = await harness.store.recover({
      account,
      operationId: 'op-recover',
      nonce: 3,
      lostCredentialIds: [primaryId],
      label: 'Recovery device',
      survivorCredentialId: backupId,
      seed: 'recovery',
    });

    expect(result.ok).toBe(true);
    expect(result.change.actorCredentialId).toBe(backupId);

    const authority = await harness.store.getAuthority(account);
    const primary = authority.credentials.find((c) => c.id === primaryId)!;
    expect(primary.status).toBe('revoked');

    const replacement = authority.credentials.find(
      (c) => c.role === 'primary' && c.status === 'active',
    )!;
    expect(replacement.id).not.toBe(primaryId);
    expect(replacement.label).toBe('Recovery device');

    expect(activeCredentials(authority).map((c) => c.id).sort()).toEqual(
      [backupId, replacement.id].sort(),
    );

    // The account is still protected after recovery.
    const readiness = await harness.store.getRecoveryReadiness(account);
    expect(readiness.status).toBe('protected');
  });

  it('refuses a recovery with no surviving threshold of credentials', async () => {
    const harness = createHarness({ recoveryThreshold: 2 });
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

    await expectAuthorityCode(
      harness.store.recover({
        account,
        operationId: 'op-r',
        nonce: 3,
        lostCredentialIds: [primaryId],
        label: 'Replacement',
        survivorCredentialId: backupId,
        seed: 'replacement',
      }),
      'INSUFFICIENT_AUTHORITY',
    );
  });

  it('marks recovery protected only when one credential can be lost and the threshold survives', async () => {
    const harness = createHarness({ recoveryThreshold: 2 });
    const { account, credentialId } = await bootstrapAccount(harness);
    expect((await harness.store.getRecoveryReadiness(account)).status).toBe('at-risk');

    const second = await harness.store.enroll({
      account,
      operationId: 'op-2',
      nonce: 2,
      label: 'Second device',
      seed: 'second-device',
      authorizerCredentialId: credentialId,
    });
    expect((await harness.store.getRecoveryReadiness(account)).status).toBe('at-risk');

    await harness.store.enroll({
      account,
      operationId: 'op-3',
      nonce: 3,
      label: 'Third device',
      seed: 'third-device',
      authorizerCredentialId: second.authority.credentials.find((item) => item.id !== credentialId)!.id,
    });
    expect((await harness.store.getRecoveryReadiness(account)).status).toBe('protected');
  });

  it('refuses a recovery naming a lost credential that is not on the account', async () => {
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

    await expectAuthorityCode(
      harness.store.recover({
        account,
        operationId: 'op-r',
        nonce: 3,
        lostCredentialIds: ['not-a-real-credential'],
        label: 'Replacement',
        survivorCredentialId: backupId,
        seed: 'replacement',
      }),
      'UNKNOWN_CREDENTIAL',
    );
  });

  it('cannot recover using a device whose credential was physically lost', async () => {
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

    // Both devices are gone; there is no surviving authenticator to sign.
    harness.provider.markLost(primaryId);
    harness.provider.markLost(backupId);

    await expectAuthorityCode(
      harness.store.recover({
        account,
        operationId: 'op-r',
        nonce: 3,
        lostCredentialIds: [primaryId],
        label: 'Replacement',
        survivorCredentialId: backupId,
        seed: 'replacement',
      }),
      'PROVIDER_UNAVAILABLE',
    );
  });
});
