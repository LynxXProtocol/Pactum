/**
 * Partial-failure, outage, and convergence behaviour.
 *
 * Design guarantee under test: a locally applied authority change is persisted
 * *before* the chain anchor is attempted, so a provider/registry outage can never
 * lose a change. Failed anchors stay pending and `syncPendingChanges` converges
 * them idempotently once the registry recovers.
 */
import { describe, expect, it } from 'vitest';
import { activeCredentials } from '../src/index';
import { bootstrapAccount, createHarness, expectAuthorityCode } from './helpers';

describe('provider and chain failure modes', () => {
  it('surfaces a provider outage and succeeds on a later retry without side effects', async () => {
    const harness = createHarness();
    const { account, credentialId: primaryId } = await bootstrapAccount(harness);

    harness.provider.setUnavailable(true);
    await expectAuthorityCode(
      harness.store.enroll({
        account,
        operationId: 'op-2',
        nonce: 2,
        label: 'Phone',
        seed: 'phone',
        authorizerCredentialId: primaryId,
      }),
      'PROVIDER_UNAVAILABLE',
    );

    // Nothing was partially applied.
    let authority = await harness.store.getAuthority(account);
    expect(authority.credentials).toHaveLength(1);
    expect(authority.authorityVersion).toBe(1);

    harness.provider.setUnavailable(false);
    const retry = await harness.store.enroll({
      account,
      operationId: 'op-2',
      nonce: 2,
      label: 'Phone',
      seed: 'phone',
      authorizerCredentialId: primaryId,
    });
    expect(retry.ok).toBe(true);

    authority = await harness.store.getAuthority(account);
    expect(authority.credentials).toHaveLength(2);
  });

  it('keeps a locally applied change when the anchor fails, then converges', async () => {
    const harness = createHarness({ chainOptions: { offline: true } });
    const { account, credentialId: primaryId } = await bootstrapAccount(harness);

    const enrollResult = await harness.store.enroll({
      account,
      operationId: 'op-2',
      nonce: 2,
      label: 'Phone',
      seed: 'phone',
      authorizerCredentialId: primaryId,
    });

    expect(enrollResult.chainTxHash).toBeNull();
    expect(enrollResult.chainError).toBeTruthy();

    // The change is durable locally even though nothing was anchored.
    const authority = await harness.store.getAuthority(account);
    expect(activeCredentials(authority)).toHaveLength(2);

    // While offline, a sync makes no progress but does not lose anything.
    let sync = await harness.store.syncPendingChanges(account);
    expect(sync.anchored).toBe(0);
    expect(sync.stillPending).toBe(2);
    expect(sync.errors).toHaveLength(2);

    // Registry recovers.
    harness.chain.setOffline(false);
    sync = await harness.store.syncPendingChanges(account);
    expect(sync.anchored).toBe(2);
    expect(sync.stillPending).toBe(0);

    const converged = await harness.store.getAuthority(account);
    for (const receipt of Object.values(converged.appliedOperations)) {
      expect(receipt.chainTxHash).toMatch(/^[0-9a-f]{64}$/);
    }

    // A further sync is a no-op.
    const again = await harness.store.syncPendingChanges(account);
    expect(again.attempted).toBe(0);
  });

  it('is idempotent when anchoring is retried (no double anchor)', async () => {
    const harness = createHarness();
    const { account } = await bootstrapAccount(harness);
    expect(harness.chain.anchoredCount).toBe(1);

    await harness.store.syncPendingChanges(account);
    expect(harness.chain.anchoredCount).toBe(1);
  });

  it('reports a registry timeout distinctly from an outage', async () => {
    const harness = createHarness({ chainOptions: { timeoutFor: ['op-2'] } });
    const { account, credentialId: primaryId } = await bootstrapAccount(harness);

    const enrollResult = await harness.store.enroll({
      account,
      operationId: 'op-2',
      nonce: 2,
      label: 'Phone',
      seed: 'phone',
      authorizerCredentialId: primaryId,
    });

    expect(enrollResult.chainTxHash).toBeNull();
    expect(enrollResult.chainError).toContain('timed out');
  });

  it('works with no chain adapter at all (local-only authority)', async () => {
    const harness = createHarness({ withChain: false });
    const { account } = await bootstrapAccount(harness);

    const sync = await harness.store.syncPendingChanges(account);
    expect(sync).toEqual({ account, attempted: 0, anchored: 0, stillPending: 0, errors: [] });

    // The bootstrap change still applied locally.
    const authority = await harness.store.getAuthority(account);
    expect(authority.authorityVersion).toBe(1);
    expect(authority.appliedOperations['op-bootstrap']!.chainTxHash).toBeNull();
  });
});
