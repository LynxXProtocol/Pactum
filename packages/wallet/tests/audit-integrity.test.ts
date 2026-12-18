/**
 * The authority log is append-only and hash-chained (invariant I6). Silent edits
 * are detectable, and no private key material is ever persisted.
 */
import { describe, expect, it } from 'vitest';
import { bootstrapAccount, createHarness } from './helpers';

describe('audit log integrity', () => {
  it('produces a gap-free, correctly chained log that verifies', async () => {
    const harness = createHarness();
    const { account, credentialId: primaryId } = await bootstrapAccount(harness);
    await harness.store.enroll({
      account,
      operationId: 'op-2',
      nonce: 2,
      label: 'Phone',
      seed: 'phone',
      authorizerCredentialId: primaryId,
    });

    const authority = await harness.store.getAuthority(account);
    authority.auditLog.forEach((event, index) => expect(event.seq).toBe(index));
    expect(authority.auditLog[1]!.prevHash).toBe(authority.auditLog[0]!.hash);

    await expect(harness.store.verifyAuditChain(account)).resolves.toEqual({
      intact: true,
      length: 2,
      firstBrokenSeq: null,
    });
  });

  it('detects a tampered event payload', async () => {
    const harness = createHarness();
    const { account } = await bootstrapAccount(harness);

    const tampered = await harness.persistence.load(account);
    tampered!.auditLog[0]!.detail = 'tampered detail';
    await harness.persistence.save(account, tampered!);

    const integrity = await harness.store.verifyAuditChain(account);
    expect(integrity.intact).toBe(false);
    expect(integrity.firstBrokenSeq).toBe(0);
  });

  it('detects a rewritten hash-chain link', async () => {
    const harness = createHarness();
    const { account, credentialId: primaryId } = await bootstrapAccount(harness);
    await harness.store.enroll({
      account,
      operationId: 'op-2',
      nonce: 2,
      label: 'Phone',
      seed: 'phone',
      authorizerCredentialId: primaryId,
    });

    const tampered = await harness.persistence.load(account);
    tampered!.auditLog[1]!.prevHash = 'deadbeef';
    await harness.persistence.save(account, tampered!);

    const integrity = await harness.store.verifyAuditChain(account);
    expect(integrity.intact).toBe(false);
    expect(integrity.firstBrokenSeq).toBe(1);
  });

  it('never persists private key material', async () => {
    const harness = createHarness();
    const { account, credentialId } = await bootstrapAccount(harness);

    const secret = harness.provider.getKeypair(credentialId)!.secret();
    expect(secret.startsWith('S')).toBe(true);

    const persisted = JSON.stringify(await harness.persistence.load(account));
    expect(persisted).not.toContain(secret);
    expect(persisted).toContain(credentialId);
  });
});
