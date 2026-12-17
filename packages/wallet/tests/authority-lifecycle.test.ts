import { describe, expect, it } from 'vitest';
import { activeCredentials } from '../src/index';
import { bootstrapAccount, createHarness, newAccount } from './helpers';

describe('authority lifecycle (happy path)', () => {
  it('bootstraps an account with a single active primary credential', async () => {
    const harness = createHarness();
    const { account, credentialId } = await bootstrapAccount(harness);

    const authority = await harness.store.getAuthority(account);
    expect(authority.authorityVersion).toBe(1);
    expect(authority.lastOperationNonce).toBe(1);
    expect(authority.auditLog).toHaveLength(1);

    expect(authority.credentials).toHaveLength(1);
    const [credential] = authority.credentials;
    expect(credential!.id).toBe(credentialId);
    expect(credential!.role).toBe('primary');
    expect(credential!.status).toBe('active');
    // The bootstrap change has no authorizing credential.
    expect(authority.auditLog[0]!.actorCredentialId).toBeNull();
    expect(authority.auditLog[0]!.activeCredentials).toBe(1);
  });

  it('enrolls a second device authorized by the first', async () => {
    const harness = createHarness();
    const { account, credentialId: primaryId } = await bootstrapAccount(harness);

    const result = await harness.store.enroll({
      account,
      operationId: 'op-second-device',
      nonce: 2,
      label: 'Phone',
      seed: 'device-phone',
      authorizerCredentialId: primaryId,
    });

    expect(result.ok).toBe(true);
    expect(result.idempotentReplay).toBe(false);
    expect(result.authorityVersion).toBe(2);
    expect(result.change.actorCredentialId).toBe(primaryId);
    expect(result.change.activeCredentials).toBe(2);
    // Anchored on the (fixture) chain.
    expect(result.chainTxHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.chainError).toBeNull();

    const active = activeCredentials(result.authority);
    expect(active).toHaveLength(2);
    const backup = active.find((c) => c.id !== primaryId)!;
    expect(backup.role).toBe('backup');
    expect(backup.status).toBe('active');
  });

  it('revokes one device while another stays active', async () => {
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

    const revokeResult = await harness.store.revoke({
      account,
      operationId: 'op-3',
      nonce: 3,
      credentialId: primaryId,
      authorizerCredentialId: backupId,
    });

    expect(revokeResult.ok).toBe(true);
    expect(revokeResult.authorityVersion).toBe(3);
    expect(revokeResult.change.actorCredentialId).toBe(backupId);

    const authority = await harness.store.getAuthority(account);
    const primary = authority.credentials.find((c) => c.id === primaryId)!;
    expect(primary.status).toBe('revoked');
    expect(primary.revokedAtVersion).toBe(3);
    expect(activeCredentials(authority).map((c) => c.id)).toEqual([backupId]);
  });

  it('reports recovery readiness transitions across the lifecycle', async () => {
    const harness = createHarness();
    const account = newAccount();

    let readiness = await harness.store.getRecoveryReadiness(account);
    expect(readiness.status).toBe('uninitialized');
    expect(readiness.activeCredentials).toBe(0);

    const bootstrap = await harness.store.enroll({
      account,
      operationId: 'op-1',
      nonce: 1,
      label: 'Laptop',
      seed: 'device-1',
    });
    readiness = await harness.store.getRecoveryReadiness(account);
    expect(readiness.status).toBe('at-risk');
    expect(readiness.activeCredentials).toBe(1);

    await harness.store.enroll({
      account,
      operationId: 'op-2',
      nonce: 2,
      label: 'Phone',
      seed: 'device-2',
      authorizerCredentialId: bootstrap.authority.credentials[0]!.id,
    });
    readiness = await harness.store.getRecoveryReadiness(account);
    expect(readiness.status).toBe('protected');
    expect(readiness.activeCredentials).toBe(2);
    expect(readiness.totalCredentials).toBe(2);
  });

  it('refuses to enroll the same credential twice', async () => {
    const harness = createHarness();
    const { account, credentialId } = await bootstrapAccount(harness);
    await expect(
      harness.store.enroll({
        account,
        operationId: 'op-dup',
        nonce: 2,
        label: 'Work laptop',
        seed: 'device-bootstrap',
        authorizerCredentialId: credentialId,
      }),
    ).rejects.toMatchObject({ code: 'ALREADY_ENROLLED' });
  });

  it('rejects a malformed account address', async () => {
    const harness = createHarness();
    await expect(harness.store.getAuthority('not-a-stellar-key')).rejects.toMatchObject({
      code: 'INVALID_ACCOUNT',
    });
  });
});
