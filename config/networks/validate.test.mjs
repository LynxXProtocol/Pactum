import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MANIFESTS_DIR,
  DEPLOYABLE_CONTRACTS,
  ManifestError,
  REPO_ROOT,
  SUPPORTED_ENVIRONMENTS,
  generateAbiManifests,
  networkFingerprint,
  resolveContractDeployment,
  scanForSecrets,
  validateClientDrift,
  validateManifests,
} from './validate.mjs';

const VALIDATE_SCRIPT = fileURLToPath(new URL('./validate.mjs', import.meta.url));
const TESTNET_REGISTRY_ID = 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';
const SYNTHETIC_CODE_HASH =
  'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const SYNTHETIC_MAINNET_CONTRACT_ID = 'CCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWH';

function copyManifestsToTemp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pactum-manifests-test-'));
  fs.cpSync(DEFAULT_MANIFESTS_DIR, dir, { recursive: true });
  return dir;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

describe('Deployment and ABI Manifests (PACT-052)', () => {
  it('validates all committed environment manifests, ABI files, and client configs', () => {
    const result = validateManifests();
    assert.equal(result.valid, true, JSON.stringify(result.issues, null, 2));
    assert.equal(result.issues.length, 0);
    assert.equal(result.checkedAbis.length, DEPLOYABLE_CONTRACTS.length);
    assert.equal(result.checkedEnvironments.length, SUPPORTED_ENVIRONMENTS.length);
    assert.ok(result.checkedClients.length >= 7);
  });

  it('matches the testnet networkFingerprint in tests/payment-pacts/fixtures/fixtures.manifest.json', () => {
    const fixtureManifestPath = path.join(
      REPO_ROOT,
      'tests',
      'payment-pacts',
      'fixtures',
      'fixtures.manifest.json',
    );
    const fixtureManifest = readJson(fixtureManifestPath);
    const testnetManifest = readJson(path.join(DEFAULT_MANIFESTS_DIR, 'testnet.json'));
    assert.equal(testnetManifest.networkFingerprint, fixtureManifest.networkFingerprint);
    assert.equal(
      testnetManifest.networkFingerprint,
      networkFingerprint(testnetManifest.networkPassphrase),
    );
  });

  it('regenerates ABI manifests byte-identically (deterministic extraction)', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pactum-abi-determinism-'));
    try {
      generateAbiManifests({ manifestsDir: tempDir });
      for (const spec of DEPLOYABLE_CONTRACTS) {
        const committed = fs.readFileSync(
          path.join(DEFAULT_MANIFESTS_DIR, 'abi', `${spec.name}.abi.json`),
          'utf8',
        );
        const generated = fs.readFileSync(
          path.join(tempDir, 'abi', `${spec.name}.abi.json`),
          'utf8',
        );
        assert.equal(generated, committed, `ABI output drifted for ${spec.name}`);
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('excludes all mainnet contract IDs until artifact review is signed off', () => {
    const mainnet = readJson(path.join(DEFAULT_MANIFESTS_DIR, 'mainnet.json'));
    for (const spec of DEPLOYABLE_CONTRACTS) {
      const entry = mainnet.contracts[spec.name];
      assert.equal(entry.contractId, null, `mainnet ${spec.name} contractId must be null`);
      assert.equal(entry.codeHash, null, `mainnet ${spec.name} codeHash must be null`);
      assert.equal(entry.artifactReview.signedOff, false);
    }

    assert.throws(
      () => resolveContractDeployment('mainnet', 'registry'),
      (err) => err instanceof ManifestError && err.code === 'CONTRACT_NOT_DEPLOYED',
    );
  });

  it('rejects unreviewed mainnet contract IDs during validation and selection', () => {
    const tempDir = copyManifestsToTemp();
    try {
      const mainnetPath = path.join(tempDir, 'mainnet.json');
      const mainnet = readJson(mainnetPath);
      mainnet.contracts.registry.contractId = SYNTHETIC_MAINNET_CONTRACT_ID;
      writeJson(mainnetPath, mainnet);

      const result = validateManifests({ manifestsDir: tempDir, skipClientDrift: true });
      assert.equal(result.valid, false);
      assert.ok(result.issues.some((i) => i.code === 'MAINNET_CONTRACT_UNREVIEWED'));

      assert.throws(
        () => resolveContractDeployment('mainnet', 'registry', { manifestsDir: tempDir }),
        (err) => err instanceof ManifestError && err.code === 'MAINNET_CONTRACT_UNREVIEWED',
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('accepts a mainnet contract ID once artifact review is completely signed off', () => {
    const tempDir = copyManifestsToTemp();
    try {
      const mainnetPath = path.join(tempDir, 'mainnet.json');
      const mainnet = readJson(mainnetPath);
      mainnet.contracts.registry.contractId = SYNTHETIC_MAINNET_CONTRACT_ID;
      mainnet.contracts.registry.codeHash = SYNTHETIC_CODE_HASH;
      mainnet.contracts.registry.artifactReview = {
        status: 'approved',
        signedOff: true,
        reviewedBy: 'pactum-release-reviewers',
        reviewedAt: '2026-12-18T00:00:00Z',
        evidence: 'https://example.invalid/artifacts/pact-051/review-001',
        notes: 'Synthetic test sign-off fixture.',
      };
      writeJson(mainnetPath, mainnet);

      const result = validateManifests({ manifestsDir: tempDir, skipClientDrift: true });
      assert.equal(result.valid, true, JSON.stringify(result.issues, null, 2));

      const selected = resolveContractDeployment('mainnet', 'registry', {
        manifestsDir: tempDir,
        requireSignedOff: true,
        expectedCodeHash: SYNTHETIC_CODE_HASH,
        expectedAbiVersion: '1.0.0',
      });
      assert.equal(selected.contractId, SYNTHETIC_MAINNET_CONTRACT_ID);
      assert.equal(selected.codeHash, SYNTHETIC_CODE_HASH);
      assert.equal(selected.artifactReview.signedOff, true);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects signed-off artifact review missing codeHash or evidence', () => {
    const tempDir = copyManifestsToTemp();
    try {
      const testnetPath = path.join(tempDir, 'testnet.json');
      const testnet = readJson(testnetPath);
      testnet.contracts.registry.artifactReview = {
        status: 'approved',
        signedOff: true,
        reviewedBy: 'reviewer',
        reviewedAt: '2026-12-18',
        evidence: null,
      };
      writeJson(testnetPath, testnet);

      const result = validateManifests({ manifestsDir: tempDir, skipClientDrift: true });
      assert.equal(result.valid, false);
      assert.ok(result.issues.some((i) => i.code === 'INCOMPLETE_ARTIFACT_REVIEW'));
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('detects ABI hash drift in environment manifests and ABI files', () => {
    const tempDir = copyManifestsToTemp();
    try {
      const abiPath = path.join(tempDir, 'abi', 'timelock.abi.json');
      const abi = readJson(abiPath);
      abi.abiHash = 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff';
      writeJson(abiPath, abi);

      const testnetPath = path.join(tempDir, 'testnet.json');
      const testnet = readJson(testnetPath);
      testnet.contracts.registry.abiHash =
        'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      writeJson(testnetPath, testnet);

      const result = validateManifests({ manifestsDir: tempDir, skipClientDrift: true });
      assert.equal(result.valid, false);
      assert.ok(result.issues.some((i) => i.code === 'ABI_DRIFT' && i.contract === 'timelock'));
      assert.ok(result.issues.some((i) => i.code === 'ABI_DRIFT' && i.contract === 'registry'));
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('detects ABI drift when a Rust contract signature or error discriminant changes', () => {
    const tempManifests = copyManifestsToTemp();
    const tempContracts = fs.mkdtempSync(path.join(os.tmpdir(), 'pactum-contracts-drift-'));
    try {
      fs.copyFileSync(
        path.join(REPO_ROOT, 'contracts', 'Cargo.toml'),
        path.join(tempContracts, 'Cargo.toml'),
      );
      for (const spec of DEPLOYABLE_CONTRACTS) {
        const srcCrate = path.join(REPO_ROOT, 'contracts', spec.dir);
        const dstCrate = path.join(tempContracts, spec.dir);
        fs.mkdirSync(path.join(dstCrate, 'src'), { recursive: true });
        fs.copyFileSync(path.join(srcCrate, 'Cargo.toml'), path.join(dstCrate, 'Cargo.toml'));
        fs.cpSync(path.join(srcCrate, 'src'), path.join(dstCrate, 'src'), { recursive: true });
      }

      // Mutate a public contract method signature in the temp copy only.
      const timelockLib = path.join(tempContracts, 'timelock', 'src', 'lib.rs');
      const original = fs.readFileSync(timelockLib, 'utf8');
      const mutated = original.replace(
        'pub fn get_delay(env: Env) -> u64',
        'pub fn get_delay(env: Env) -> u128',
      );
      assert.notEqual(mutated, original);
      fs.writeFileSync(timelockLib, mutated, 'utf8');

      const result = validateManifests({
        manifestsDir: tempManifests,
        contractsDir: tempContracts,
        abiOnly: true,
      });
      assert.equal(result.valid, false);
      assert.ok(result.issues.some((i) => i.code === 'ABI_DRIFT' && i.contract === 'timelock'));
    } finally {
      fs.rmSync(tempManifests, { recursive: true, force: true });
      fs.rmSync(tempContracts, { recursive: true, force: true });
    }
  });

  it('detects client and compose drift from pinned testnet registry contract ID', () => {
    const tempRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'pactum-client-drift-'));
    try {
      fs.writeFileSync(
        path.join(tempRepo, 'docker-compose.yml'),
        'SOROBAN_CONTRACT_ID: ${SOROBAN_CONTRACT_ID:-CDZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ}\n',
        'utf8',
      );
      fs.mkdirSync(path.join(tempRepo, 'frontend', 'src', 'lib'), { recursive: true });
      fs.writeFileSync(
        path.join(tempRepo, 'frontend', 'src', 'lib', 'soroban.ts'),
        `export const DEFAULT_CONTRACT_ID = '${TESTNET_REGISTRY_ID}';\n`,
        'utf8',
      );

      const issues = [];
      validateClientDrift(TESTNET_REGISTRY_ID, issues, tempRepo);
      assert.equal(issues.length, 1);
      assert.equal(issues[0].code, 'CLIENT_MANIFEST_DRIFT');
      assert.equal(issues[0].file, 'docker-compose.yml');
    } finally {
      fs.rmSync(tempRepo, { recursive: true, force: true });
    }
  });

  it('rejects secret keys and forbidden field names without echoing secret values', () => {
    const fakeSecret = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const issues = scanForSecrets({
      notes: `oops ${fakeSecret}`,
      privateKey: 'super-sensitive-value',
    });

    assert.ok(issues.length >= 2);
    for (const issue of issues) {
      assert.equal(issue.code, 'SECRET_MATERIAL_DETECTED');
      assert.equal(issue.message.includes(fakeSecret), false);
      assert.equal(issue.message.includes('super-sensitive-value'), false);
    }
  });

  it('resolves testnet registry deployment and enforces selection guards', () => {
    const selected = resolveContractDeployment('testnet', 'registry');
    assert.equal(selected.contractId, TESTNET_REGISTRY_ID);
    assert.equal(selected.source, 'manifest');
    assert.equal(selected.abiVersion, '1.0.0');

    assert.throws(
      () => resolveContractDeployment('testnet', 'registry', { requireSignedOff: true }),
      (err) => err instanceof ManifestError && err.code === 'ARTIFACT_REVIEW_REQUIRED',
    );
    assert.throws(
      () => resolveContractDeployment('testnet', 'registry', { expectedAbiVersion: '9.9.9' }),
      (err) => err instanceof ManifestError && err.code === 'ABI_VERSION_MISMATCH',
    );
    assert.throws(
      () => resolveContractDeployment('testnet', 'registry', { expectedCodeHash: SYNTHETIC_CODE_HASH }),
      (err) => err instanceof ManifestError && err.code === 'CODE_HASH_MISMATCH',
    );
    assert.throws(
      () => resolveContractDeployment('unknown', 'registry'),
      (err) => err instanceof ManifestError && err.code === 'UNKNOWN_ENVIRONMENT',
    );
    assert.throws(
      () => resolveContractDeployment('testnet', 'nonexistent'),
      (err) => err instanceof ManifestError && err.code === 'UNKNOWN_CONTRACT',
    );
    assert.throws(
      () => resolveContractDeployment('testnet', 'registry', { overrideContractId: 'INVALID' }),
      (err) => err instanceof ManifestError && err.code === 'INVALID_CONTRACT_ID',
    );
  });

  it('returns deterministic CLI exit codes for check, select, and usage errors', () => {
    const okCheck = spawnSync(process.execPath, [VALIDATE_SCRIPT, 'check', '--json'], {
      encoding: 'utf8',
    });
    assert.equal(okCheck.status, 0, okCheck.stderr);
    assert.equal(JSON.parse(okCheck.stdout).valid, true);

    const okSelect = spawnSync(
      process.execPath,
      [VALIDATE_SCRIPT, 'select', '--env', 'testnet', '--contract', 'registry', '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(okSelect.status, 0, okSelect.stderr);
    assert.equal(JSON.parse(okSelect.stdout).deployment.contractId, TESTNET_REGISTRY_ID);

    const failMainnet = spawnSync(
      process.execPath,
      [VALIDATE_SCRIPT, 'select', '--env', 'mainnet', '--contract', 'registry', '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(failMainnet.status, 1);
    assert.equal(JSON.parse(failMainnet.stderr).error.code, 'CONTRACT_NOT_DEPLOYED');

    const badUsage = spawnSync(process.execPath, [VALIDATE_SCRIPT, 'bogus'], {
      encoding: 'utf8',
    });
    assert.equal(badUsage.status, 2);
  });
});
