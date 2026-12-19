import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createBackupManifest,
  verifyAndRestoreBackup,
  rebuildPaymentProjectionFromEvents,
  reconcileUnsettledFunds,
} from './recovery.mjs';

describe('Backup & Recovery of Payment Projections (#513 / PACT-135)', () => {
  it('creates tamper-evident manifest, restores into clean env, and fails closed on tampering or missing keys', () => {
    const dbSnapshotJson = JSON.stringify({ pacts: [{ id: 'p_1', status: 'funded' }] });
    const evidenceBlobs = [{ blobId: 'ev_1', encryptionKeyId: 'kms-key-v1', ciphertext: 'enc:abc123' }];
    const keyDeps = [{ keyId: 'kms-key-v1', provider: 'aws-kms', version: '1' }];

    const manifest = createBackupManifest({
      backupId: 'bkp_test_001',
      environment: 'testnet',
      dbSnapshotJson,
      encryptedEvidenceBlobs: evidenceBlobs,
      keyDependencies: keyDeps,
    });

    const restored = verifyAndRestoreBackup({
      manifest,
      dbSnapshotJson,
      encryptedEvidenceBlobs: evidenceBlobs,
      availableKeyIds: ['kms-key-v1'],
    });
    assert.equal(restored.restored, true);
    assert.equal(restored.verifiedEvidenceCount, 1);

    // Tampered DB snapshot rejected
    assert.throws(
      () =>
        verifyAndRestoreBackup({
          manifest,
          dbSnapshotJson: JSON.stringify({ pacts: [] }),
          encryptedEvidenceBlobs: evidenceBlobs,
          availableKeyIds: ['kms-key-v1'],
        }),
      /Database snapshot checksum mismatch/,
    );

    // Missing KMS key dependency rejected
    assert.throws(
      () =>
        verifyAndRestoreBackup({
          manifest,
          dbSnapshotJson,
          encryptedEvidenceBlobs: evidenceBlobs,
          availableKeyIds: [],
        }),
      /Missing required key dependency/,
    );
  });

  it('rebuilds projections idempotently from approved chain events and reconciles unsettled funds', () => {
    const events = [
      { eventId: 'e1', ledger: 100, pactId: 'p_1', asset: 'USDC', type: 'pact.funded', amount: '1000000', approvedSource: true },
      { eventId: 'e2', ledger: 105, pactId: 'p_1', asset: 'USDC', type: 'pact.settled', amount: '400000', approvedSource: true },
      // Duplicate replay of e2 must be idempotent
      { eventId: 'e2', ledger: 105, pactId: 'p_1', asset: 'USDC', type: 'pact.settled', amount: '400000', approvedSource: true },
    ];

    const projections = rebuildPaymentProjectionFromEvents(events);
    const p1 = projections.get('p_1');
    assert.equal(p1.fundedAmount, 1000000n);
    assert.equal(p1.settledAmount, 400000n);

    const cleanRecon = reconcileUnsettledFunds(projections, [{ pactId: 'p_1', unsettledAmount: '600000' }]);
    assert.equal(cleanRecon.clean, true);
    assert.equal(cleanRecon.matched.length, 1);

    const mismatchRecon = reconcileUnsettledFunds(projections, [{ pactId: 'p_1', unsettledAmount: '700000' }]);
    assert.equal(mismatchRecon.clean, false);
    assert.equal(mismatchRecon.discrepancies[0].delta, '100000');

    // Unapproved event source rejected
    assert.throws(
      () =>
        rebuildPaymentProjectionFromEvents([
          { eventId: 'e_bad', ledger: 110, pactId: 'p_2', asset: 'USDC', type: 'pact.funded', amount: '500', approvedSource: false },
        ]),
      /unapproved source/,
    );
  });
});

