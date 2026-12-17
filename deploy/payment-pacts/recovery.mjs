/**
 * Backup, Clean-Environment Restore & Payment Projection Recovery (Issue #513 / PACT-135)
 *
 * Recovers database state, encrypted evidence artifacts, and payment projections
 * strictly from approved canonical sources — NEVER inventing chain state.
 * All monetary reconciliation uses integer smallest-units (`bigint`).
 */

import { createHash } from 'node:crypto';

export const RECOVERY_TARGETS = {
  rpoSeconds: 300, // 5-minute Recovery Point Objective
  rtoSeconds: 1800, // 30-minute Recovery Time Objective
};

function sha256Hex(data) {
  return createHash('sha256').update(data, 'utf8').digest('hex');
}

/**
 * Creates a tamper-evident backup manifest for DB dump metadata, encrypted evidence
 * blobs, and key-dependency references (never storing plaintext keys or private terms).
 */
export function createBackupManifest({
  backupId,
  environment,
  dbSnapshotJson,
  encryptedEvidenceBlobs,
  keyDependencies,
  createdAtIso = new Date().toISOString(),
}) {
  if (!backupId || !environment) {
    throw new Error('backupId and environment are required.');
  }
  for (const k of keyDependencies) {
    if ('secret' in k || 'privateKey' in k || 'rawKey' in k) {
      throw new Error('Key dependency metadata must NEVER contain plaintext key material.');
    }
  }

  const dbChecksum = sha256Hex(dbSnapshotJson);
  const evidenceEntries = encryptedEvidenceBlobs.map((blob) => ({
    blobId: blob.blobId,
    encryptionKeyId: blob.encryptionKeyId,
    ciphertextSha256: sha256Hex(blob.ciphertext),
    byteLength: Buffer.byteLength(blob.ciphertext, 'utf8'),
  }));

  const manifestCore = {
    version: '1.0.0',
    backupId,
    environment,
    createdAtIso,
    recoveryTargets: RECOVERY_TARGETS,
    database: {
      checksumSha256: dbChecksum,
      byteLength: Buffer.byteLength(dbSnapshotJson, 'utf8'),
    },
    encryptedEvidence: evidenceEntries,
    keyDependencies: keyDependencies.map((k) => ({
      keyId: k.keyId,
      provider: k.provider,
      version: k.version,
    })),
  };

  return {
    ...manifestCore,
    manifestSha256: sha256Hex(JSON.stringify(manifestCore)),
  };
}

/**
 * Verifies backup manifest integrity, artifact checksums, and key dependency availability
 * before restoring into a clean environment (fails closed on any mismatch).
 */
export function verifyAndRestoreBackup({
  manifest,
  dbSnapshotJson,
  encryptedEvidenceBlobs,
  availableKeyIds,
}) {
  const { manifestSha256, ...core } = manifest;
  if (sha256Hex(JSON.stringify(core)) !== manifestSha256) {
    throw new Error('Backup manifest integrity check failed (manifest tampered).');
  }

  if (sha256Hex(dbSnapshotJson) !== manifest.database.checksumSha256) {
    throw new Error('Database snapshot checksum mismatch; restore aborted.');
  }

  const keySet = new Set(availableKeyIds);
  for (const dep of manifest.keyDependencies) {
    if (!keySet.has(dep.keyId)) {
      throw new Error(`Missing required key dependency '${dep.keyId}' (${dep.provider}); restore aborted.`);
    }
  }

  const blobMap = new Map(encryptedEvidenceBlobs.map((b) => [b.blobId, b]));
  for (const expected of manifest.encryptedEvidence) {
    const actual = blobMap.get(expected.blobId);
    if (!actual) {
      throw new Error(`Missing encrypted evidence blob '${expected.blobId}'; restore aborted.`);
    }
    if (sha256Hex(actual.ciphertext) !== expected.ciphertextSha256) {
      throw new Error(`Checksum mismatch for encrypted evidence blob '${expected.blobId}'; restore aborted.`);
    }
  }

  return {
    restored: true,
    backupId: manifest.backupId,
    dbState: JSON.parse(dbSnapshotJson),
    verifiedEvidenceCount: manifest.encryptedEvidence.length,
  };
}

/**
 * Deterministically rebuilds payment projections solely from approved canonical chain events.
 * Replay-safe and idempotent by `eventId`; never invents unconfirmed chain state.
 */
export function rebuildPaymentProjectionFromEvents(approvedEvents) {
  const seenEventIds = new Set();
  const projections = new Map();

  const ordered = [...approvedEvents].sort((a, b) =>
    a.ledger !== b.ledger ? a.ledger - b.ledger : String(a.eventId).localeCompare(String(b.eventId)),
  );

  for (const ev of ordered) {
    if (!ev.approvedSource) {
      throw new Error(`Rejected event '${ev.eventId}' from unapproved source.`);
    }
    if (seenEventIds.has(ev.eventId)) continue;
    seenEventIds.add(ev.eventId);

    const existing = projections.get(ev.pactId) ?? {
      pactId: ev.pactId,
      asset: ev.asset,
      fundedAmount: 0n,
      settledAmount: 0n,
      refundedAmount: 0n,
      status: 'created',
      lastLedger: ev.ledger,
    };

    const amt = BigInt(ev.amount ?? '0');
    if (ev.type === 'pact.funded') {
      existing.fundedAmount += amt;
      existing.status = 'funded';
    } else if (ev.type === 'pact.settled') {
      existing.settledAmount += amt;
      existing.status = existing.settledAmount >= existing.fundedAmount ? 'settled' : 'partially_settled';
    } else if (ev.type === 'pact.refunded') {
      existing.refundedAmount += amt;
      existing.status = 'refunded';
    }

    existing.lastLedger = ev.ledger;
    projections.set(ev.pactId, existing);
  }

  return projections;
}

/**
 * Reconciles rebuilt projection unsettled funds against canonical on-chain escrow balances.
 */
export function reconcileUnsettledFunds(projections, onChainEscrowRecords) {
  const chainMap = new Map(onChainEscrowRecords.map((r) => [r.pactId, r]));
  const matched = [];
  const discrepancies = [];
  const missingInProjection = [];

  for (const [pactId, chainRec] of chainMap.entries()) {
    const proj = projections.get(pactId);
    const chainUnsettled = BigInt(chainRec.unsettledAmount);
    if (!proj) {
      missingInProjection.push({ pactId, chainUnsettled: chainUnsettled.toString() });
      continue;
    }
    const projUnsettled = proj.fundedAmount - proj.settledAmount - proj.refundedAmount;
    if (projUnsettled === chainUnsettled) {
      matched.push({ pactId, unsettled: projUnsettled.toString() });
    } else {
      discrepancies.push({
        pactId,
        projectedUnsettled: projUnsettled.toString(),
        chainUnsettled: chainUnsettled.toString(),
        delta: (chainUnsettled - projUnsettled).toString(),
      });
    }
  }

  return {
    clean: discrepancies.length === 0 && missingInProjection.length === 0,
    matched,
    discrepancies,
    missingInProjection,
  };
}
