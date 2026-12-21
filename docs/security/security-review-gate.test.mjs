import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  AuthorityBoundaryGuard,
  STELLAR_NETWORK_PASSPHRASES,
  SettlementError,
  assessThreatRecovery,
  sha256Hex,
  toBytes,
} from '../../packages/settlement/dist/index.mjs';
import {
  SECURITY_REVIEW_VERSION,
  SecurityReviewError,
  assertNoSecretMaterial,
  formatSecurityReviewMarkdown,
  verifyReviewPackage,
} from './security-review-gate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const FIXTURE_PATH = path.join(__dirname, 'fixtures', 'security-review-package.json');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function crc16Xmodem(bytes) {
  let crc = 0x0000;
  for (const byte of bytes) {
    let code = (crc >>> 8) & 0xff;
    code ^= byte & 0xff;
    code ^= code >>> 4;
    crc = (crc << 8) & 0xffff;
    crc ^= code;
    code = (code << 5) & 0xffff;
    crc ^= code;
    code = (code << 7) & 0xffff;
    crc ^= code;
  }
  return crc;
}

function encodeSyntheticStrKey(versionByte, seedByte) {
  const raw = new Uint8Array(35);
  raw[0] = versionByte;
  for (let i = 1; i < 33; i += 1) {
    raw[i] = (seedByte + i * 17) & 0xff;
  }
  const crc = crc16Xmodem(raw.subarray(0, 33));
  raw[33] = crc & 0xff;
  raw[34] = (crc >> 8) & 0xff;

  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of raw) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(value >> bits) & 0x1f];
    }
  }
  return out;
}

const BUYER_ADDR = encodeSyntheticStrKey(6 << 3, 1);
const SELLER_ADDR = encodeSyntheticStrKey(6 << 3, 2);
const RESOLVER_ADDR = encodeSyntheticStrKey(6 << 3, 3);
const ATTACKER_ADDR = encodeSyntheticStrKey(6 << 3, 4);
const ESCROW_ADDR = encodeSyntheticStrKey(2 << 3, 5);
const ALT_ESCROW_ADDR = encodeSyntheticStrKey(2 << 3, 6);
const TERMS_DIGEST = sha256Hex(toBytes('pact-terms-canonical-v1'));

function loadPackageFixture() {
  return JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
}

test('security-review fixture validates mapped artifacts and blocks launch on open blockers', () => {
  const pkg = loadPackageFixture();
  const report = verifyReviewPackage(pkg, { repoRoot: REPO_ROOT, verifyHashes: true });

  assert.equal(report.version, SECURITY_REVIEW_VERSION);
  assert.equal(report.packageValid, true);
  assert.equal(report.artifactCount, 9);
  assert.equal(report.findingCounts.total, 5);
  assert.equal(report.findingCounts.blockers, 2);
  assert.equal(report.findingCounts.rescoped, 2);
  assert.equal(report.findingCounts.cleared, 1);
  assert.equal(report.launchReady, false);
  assert.deepEqual(
    report.blockers.map((b) => b.id),
    ['SEC-2026-001', 'SEC-2026-002'],
  );

  const markdown = formatSecurityReviewMarkdown(report);
  assert.match(markdown, /Launch Gate Disposition:\*\* BLOCKED \(2 blocker finding\(s\)\)/);
  assert.match(markdown, /SEC-2026-001/);

  // Remediating the open blockers transitions the launch gate to clear.
  const remediated = structuredClone(pkg);
  for (const finding of remediated.findings) {
    if (finding.launchDisposition === 'block_launch') {
      finding.status = 'fixed';
      finding.launchDisposition = 'clear';
    }
  }
  const clearedReport = verifyReviewPackage(remediated, { repoRoot: REPO_ROOT, verifyHashes: true });
  assert.equal(clearedReport.launchReady, true);
  assert.equal(clearedReport.findingCounts.blockers, 0);
});

test('findings gate fails closed on unsafe dispositions, missing metadata, duplicates, tampered hashes, and secrets', () => {
  const base = loadPackageFixture();

  // Unknown status cannot be waved through as clear.
  const unsafeClear = structuredClone(base);
  unsafeClear.findings[0].status = 'open_unknown';
  unsafeClear.findings[0].launchDisposition = 'clear';
  assert.throws(
    () => verifyReviewPackage(unsafeClear, { repoRoot: REPO_ROOT }),
    (err) => err instanceof SecurityReviewError && err.code === 'UNSAFE_DISPOSITION',
  );

  // Re-scoped finding requires explicit remediationScope.
  const missingScope = structuredClone(base);
  delete missingScope.findings[2].remediationScope;
  assert.throws(
    () => verifyReviewPackage(missingScope, { repoRoot: REPO_ROOT }),
    (err) => err instanceof SecurityReviewError && err.code === 'INVALID_REVIEW_PACKAGE',
  );

  // Duplicate finding IDs are rejected.
  const duplicate = structuredClone(base);
  duplicate.findings.push({ ...duplicate.findings[0] });
  assert.throws(
    () => verifyReviewPackage(duplicate, { repoRoot: REPO_ROOT }),
    (err) => err instanceof SecurityReviewError && err.code === 'DUPLICATE_FINDING_ID',
  );

  // Missing mapped artifact fails verification.
  const missingArtifact = structuredClone(base);
  missingArtifact.sourceArtifacts[0].path = 'contracts/does-not-exist.rs';
  assert.throws(
    () => verifyReviewPackage(missingArtifact, { repoRoot: REPO_ROOT }),
    (err) => err instanceof SecurityReviewError && err.code === 'MISSING_ARTIFACT',
  );

  // SHA-256 provenance mismatch fails when verifyHashes=true.
  const wrongHash = structuredClone(base);
  wrongHash.sourceArtifacts[0].sha256 = '0'.repeat(64);
  assert.throws(
    () => verifyReviewPackage(wrongHash, { repoRoot: REPO_ROOT, verifyHashes: true }),
    (err) => err instanceof SecurityReviewError && err.code === 'ARTIFACT_HASH_MISMATCH',
  );

  // Valid SHA-256 matches actual file contents.
  const withRealHash = structuredClone(base);
  const targetPath = path.resolve(REPO_ROOT, withRealHash.sourceArtifacts[0].path);
  withRealHash.sourceArtifacts[0].sha256 = crypto
    .createHash('sha256')
    .update(fs.readFileSync(targetPath))
    .digest('hex');
  assert.equal(
    verifyReviewPackage(withRealHash, { repoRoot: REPO_ROOT, verifyHashes: true }).packageValid,
    true,
  );

  // Secret material (private keys or Stellar S... seeds) is always rejected.
  assert.throws(
    () => assertNoSecretMaterial({ privateKey: 'not-allowed' }),
    (err) => err instanceof SecurityReviewError && err.code === 'SECRET_MATERIAL_DETECTED',
  );
  const syntheticSeed = encodeSyntheticStrKey(18 << 3, 99);
  assert.throws(
    () => assertNoSecretMaterial({ note: `leaked ${syntheticSeed}` }),
    (err) => err instanceof SecurityReviewError && err.code === 'SECRET_MATERIAL_DETECTED',
  );
});

test('security-review-gate CLI exits 0 on valid package hashes and 3 when --check-launch hits blockers', () => {
  const cliPath = path.join(__dirname, 'security-review-gate.mjs');
  const jsonOut = execFileSync(
    process.execPath,
    [cliPath, '--package', FIXTURE_PATH, '--verify-hashes', '--format', 'json'],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  const parsed = JSON.parse(jsonOut);
  assert.equal(parsed.packageValid, true);
  assert.equal(parsed.launchReady, false);

  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [cliPath, '--package', FIXTURE_PATH, '--verify-hashes', '--check-launch'],
        { cwd: REPO_ROOT, encoding: 'utf8', stdio: 'pipe' },
      ),
    (err) => err.status === 3 && /LAUNCH_GATE_BLOCKED/.test(String(err.stderr)),
  );
});

function buildValidAuthorityInput(overrides = {}) {
  const nowSec = 1_750_000_000;
  return {
    pactId: 'pact-sec-520',
    action: 'authorize_release',
    actorRole: 'buyer',
    network: 'testnet',
    networkPassphrase: STELLAR_NETWORK_PASSPHRASES.testnet,
    escrowAddress: ESCROW_ADDR,
    resourceAccountId: BUYER_ADDR,
    acceptedTermsDigest: TERMS_DIGEST,
    nowSec,
    minActiveKeyVersion: 2,
    principal: {
      subject: 'user-buyer-1',
      accountId: BUYER_ADDR,
      role: 'buyer',
      scopes: ['authorize_release', 'approve_delivery'],
      issuedAtSec: nowSec - 60,
      expiresAtSec: nowSec + 300,
      jti: 'jti-unique-1',
      keyVersion: 2,
    },
    canonicalPact: {
      pactId: 'pact-sec-520',
      accepted: true,
      buyer: BUYER_ADDR,
      seller: SELLER_ADDR,
      resolver: RESOLVER_ADDR,
      escrowAddress: ESCROW_ADDR,
      termsDigest: TERMS_DIGEST,
      networkPassphrase: STELLAR_NETWORK_PASSPHRASES.testnet,
    },
    ...overrides,
  };
}

async function assertSettlementCode(promise, expectedCode) {
  await assert.rejects(
    promise,
    (err) => err instanceof SettlementError && err.code === expectedCode,
  );
}

test('AuthorityBoundaryGuard enforces least privilege, freshness, replay, account binding, concurrency, malformed input, and recovery', async () => {
  const guard = new AuthorityBoundaryGuard();

  // 1. Unauthorized actor (seller/relayer cannot authorize_release).
  const sellerAttempt = buildValidAuthorityInput({
    actorRole: 'seller',
    resourceAccountId: SELLER_ADDR,
    principal: {
      ...buildValidAuthorityInput().principal,
      accountId: SELLER_ADDR,
      role: 'seller',
      jti: 'jti-seller-unauth',
    },
  });
  await assertSettlementCode(
    guard.authorizeAndReserve(sellerAttempt, async () => 'nope'),
    'SIGNER_AUTHORITY_INVALID',
  );

  // 2. Confused deputy (valid buyer role principal attempting to act on another accountId).
  const confusedDeputy = buildValidAuthorityInput({
    principal: {
      ...buildValidAuthorityInput().principal,
      accountId: ATTACKER_ADDR,
      jti: 'jti-deputy',
    },
  });
  await assertSettlementCode(
    guard.authorizeAndReserve(confusedDeputy, async () => 'nope'),
    'SIGNER_AUTHORITY_INVALID',
  );

  // 3. Stale credential (expired and retired keyVersion).
  const expired = buildValidAuthorityInput({
    principal: {
      ...buildValidAuthorityInput().principal,
      expiresAtSec: 1_749_999_999,
      jti: 'jti-expired',
    },
  });
  await assertSettlementCode(
    guard.authorizeAndReserve(expired, async () => 'nope'),
    'AUTHORIZATION_EXPIRED',
  );
  const retiredKey = buildValidAuthorityInput({
    minActiveKeyVersion: 3,
    principal: {
      ...buildValidAuthorityInput().principal,
      keyVersion: 2,
      jti: 'jti-retired-key',
    },
  });
  await assertSettlementCode(
    guard.authorizeAndReserve(retiredKey, async () => 'nope'),
    'AUTHORIZATION_EXPIRED',
  );

  // 4. Account/contract changes after pact acceptance fail closed.
  const swappedBuyer = buildValidAuthorityInput({
    resourceAccountId: ATTACKER_ADDR,
    principal: {
      ...buildValidAuthorityInput().principal,
      accountId: ATTACKER_ADDR,
      jti: 'jti-swapped-buyer',
    },
  });
  await assertSettlementCode(
    guard.authorizeAndReserve(swappedBuyer, async () => 'nope'),
    'PACT_FROZEN',
  );
  const swappedEscrow = buildValidAuthorityInput({
    escrowAddress: ALT_ESCROW_ADDR,
    principal: {
      ...buildValidAuthorityInput().principal,
      jti: 'jti-swapped-escrow',
    },
  });
  await assertSettlementCode(
    guard.authorizeAndReserve(swappedEscrow, async () => 'nope'),
    'CONTRACT_MISMATCH',
  );

  // 5. Malformed input and embedded secret material fail closed without leaking secrets.
  await assertSettlementCode(
    guard.authorizeAndReserve(
      buildValidAuthorityInput({
        pactId: ' ',
        principal: { ...buildValidAuthorityInput().principal, jti: 'jti-malformed' },
      }),
      async () => 'nope',
    ),
    'INVALID_REQUEST',
  );
  const syntheticSeed = encodeSyntheticStrKey(18 << 3, 77);
  await assertSettlementCode(
    guard.authorizeAndReserve(
      buildValidAuthorityInput({
        metadata: { callerSecret: syntheticSeed },
        principal: { ...buildValidAuthorityInput().principal, jti: 'jti-secret' },
      }),
      async () => 'nope',
    ),
    'SECRET_MATERIAL_REJECTED',
  );

  // 6. Replay protection + concurrent (pactId, action) lock serialization.
  let resolveInFlight;
  const barrier = new Promise((resolve) => {
    resolveInFlight = resolve;
  });

  const firstCall = guard.authorizeAndReserve(
    buildValidAuthorityInput({
      principal: { ...buildValidAuthorityInput().principal, jti: 'jti-concurrent-1' },
    }),
    async () => {
      await barrier;
      return 'committed-release';
    },
  );

  // Concurrent request with distinct jti while first is still in flight is rejected.
  await assertSettlementCode(
    guard.authorizeAndReserve(
      buildValidAuthorityInput({
        principal: { ...buildValidAuthorityInput().principal, jti: 'jti-concurrent-2' },
      }),
      async () => 'race',
    ),
    'ATTEMPT_IN_FLIGHT',
  );

  resolveInFlight();
  assert.equal(await firstCall, 'committed-release');

  // Replaying the already-seen jti is rejected.
  await assertSettlementCode(
    guard.authorizeAndReserve(
      buildValidAuthorityInput({
        principal: { ...buildValidAuthorityInput().principal, jti: 'jti-concurrent-1' },
      }),
      async () => 'replay',
    ),
    'REPLAY_DETECTED',
  );

  // 7. Recovery: post-rotation keyVersion=3 succeeds cleanly and recovery plan preserves escrow principal.
  const recovered = await guard.authorizeAndReserve(
    buildValidAuthorityInput({
      minActiveKeyVersion: 3,
      principal: {
        ...buildValidAuthorityInput().principal,
        jti: 'jti-post-rotation-v3',
        keyVersion: 3,
      },
    }),
    async () => 'recovered-release',
  );
  assert.equal(recovered, 'recovered-release');

  const keyCompromiseRecovery = assessThreatRecovery({
    kind: 'key_compromise',
    compromisedRole: 'sponsor',
    pactId: 'pact-sec-520',
  });
  assert.equal(keyCompromiseRecovery.preservesEscrowPrincipal, true);
  assert.match(keyCompromiseRecovery.immediateContainment, /rotate sponsor/i);

  const upgradeVetoRecovery = assessThreatRecovery({
    kind: 'malicious_upgrade_queued',
    pactId: 'pact-sec-520',
  });
  assert.equal(upgradeVetoRecovery.preservesEscrowPrincipal, true);
  assert.match(upgradeVetoRecovery.immediateContainment, /TimelockContract/);
});
