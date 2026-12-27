import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as publicEntry from './index.mjs';
import {
  ASSET_ENVIRONMENTS,
  DEFAULT_MANIFESTS_DIR,
  DEPLOYABLE_CONTRACTS,
  ManifestError,
  REPO_ROOT,
  SUPPORTED_ENVIRONMENTS,
  extractComposeServiceContractId,
  generateAbiManifests,
  isValidAccountId,
  isValidContractId,
  isValidIsoDateOrTimestamp,
  networkFingerprint,
  resolveAsset,
  resolveContractDeployment,
  scanForSecrets,
  validateAssetManifests,
  validateClientDrift,
  validateManifests,
} from './validate.mjs';

const VALIDATE_SCRIPT = fileURLToPath(new URL('./validate.mjs', import.meta.url));
const TESTNET_REGISTRY_ID = 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';
const ALT_VALID_CONTRACT_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const BAD_CHECKSUM_CONTRACT_ID = `${TESTNET_REGISTRY_ID.slice(0, -1)}${TESTNET_REGISTRY_ID.endsWith('E') ? 'F' : 'E'}`;
const SYNTHETIC_CODE_HASH =
  'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const SYNTHETIC_MAINNET_CONTRACT_ID = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';

function completeApprovedReview() {
  return {
    status: 'approved',
    signedOff: true,
    reviewedBy: 'pactum-release-reviewers',
    reviewedAt: '2026-12-18T00:00:00Z',
    evidence: 'https://example.invalid/artifacts/pact-051/review-001',
    notes: 'Synthetic test sign-off fixture.',
  };
}

function copyManifestsToTemp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pactum-manifests-test-'));
  fs.cpSync(DEFAULT_MANIFESTS_DIR, dir, { recursive: true });
  return dir;
}

function copyContractsToTemp() {
  const tempContracts = fs.mkdtempSync(path.join(os.tmpdir(), 'pactum-contracts-drift-'));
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
  return tempContracts;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

describe('Deployment and ABI Manifests (PACT-052)', () => {
  it('exposes all documented public entry-point exports from index.mjs', () => {
    const expectedExports = [
      'ABI_SCHEMA_VERSION',
      'ASSET_ENVIRONMENTS',
      'ASSET_SCHEMA_VERSION',
      'DEPLOYABLE_CONTRACTS',
      'MANIFEST_SCHEMA_VERSION',
      'ManifestError',
      'NETWORK_PASSPHRASES',
      'SUPPORTED_ENVIRONMENTS',
      'canonicalJson',
      'extractContractAbi',
      'extractContractErrorsFromCrate',
      'extractContractMethodsFromSource',
      'extractReachableContractTypes',
      'extractComposeServiceContractId',
      'generateAbiManifests',
      'isValidAccountId',
      'isValidContractId',
      'isValidIsoDateOrTimestamp',
      'networkFingerprint',
      'resolveAsset',
      'resolveContractDeployment',
      'scanForSecrets',
      'sha256Hex',
      'validateAssetManifests',
      'validateClientDrift',
      'validateManifests',
    ];
    for (const name of expectedExports) {
      assert.ok(name in publicEntry, `Missing export "${name}" in config/networks/index.mjs`);
    }
    assert.equal(fs.existsSync(path.join(DEFAULT_MANIFESTS_DIR, 'index.d.mts')), true);
  });

  it('validates all committed environment manifests, ABI files, and client configs', () => {
    const result = validateManifests();
    assert.equal(result.valid, true, JSON.stringify(result.issues, null, 2));
    assert.equal(result.issues.length, 0);
    assert.equal(result.checkedAbis.length, DEPLOYABLE_CONTRACTS.length);
    assert.equal(result.checkedEnvironments.length, SUPPORTED_ENVIRONMENTS.length);
    assert.ok(result.checkedClients.length >= 7);
  });

  it('computes distinct networkFingerprints per environment and matches testnet fixture manifest', () => {
    const fixtureManifestPath = path.join(
      REPO_ROOT,
      'tests',
      'payment-pacts',
      'fixtures',
      'fixtures.manifest.json',
    );
    const fixtureManifest = readJson(fixtureManifestPath);
    const seen = new Set();

    for (const envName of SUPPORTED_ENVIRONMENTS) {
      const manifest = readJson(path.join(DEFAULT_MANIFESTS_DIR, `${envName}.json`));
      const expected = networkFingerprint(manifest.networkPassphrase);
      assert.equal(manifest.networkFingerprint, expected);
      assert.equal(seen.has(expected), false, `Duplicate fingerprint for ${envName}`);
      seen.add(expected);
      if (envName === 'testnet') {
        assert.equal(manifest.networkFingerprint, fixtureManifest.networkFingerprint);
      } else {
        assert.notEqual(manifest.networkFingerprint, fixtureManifest.networkFingerprint);
      }
    }
  });

  it('pins trusted explorer base URLs per environment and rejects tampered values', () => {
    const expected = {
      local: null,
      futurenet: 'https://stellar.expert/explorer/futurenet',
      testnet: 'https://stellar.expert/explorer/testnet',
      mainnet: 'https://stellar.expert/explorer/public',
    };
    for (const envName of SUPPORTED_ENVIRONMENTS) {
      const manifest = readJson(path.join(DEFAULT_MANIFESTS_DIR, `${envName}.json`));
      assert.equal(manifest.explorerBaseUrl, expected[envName]);
    }

    for (const tamper of [
      { env: 'mainnet', value: 'https://stellar.expert/explorer/testnet' },
      { env: 'testnet', value: 'http://stellar.expert/explorer/testnet' },
      { env: 'testnet', value: 'https://evil.example/explorer/testnet' },
      { env: 'local', value: 'https://stellar.expert/explorer/testnet' },
      { env: 'mainnet', value: null },
    ]) {
      const tempDir = copyManifestsToTemp();
      const manifestPath = path.join(tempDir, `${tamper.env}.json`);
      const manifest = readJson(manifestPath);
      manifest.explorerBaseUrl = tamper.value;
      writeJson(manifestPath, manifest);
      const result = validateManifests({ manifestsDir: tempDir, skipClientDrift: true });
      assert.equal(result.valid, false, `${tamper.env} ${tamper.value}`);
      assert.ok(
        result.issues.some(
          (issue) => issue.code === 'MANIFEST_INVALID' && issue.field === 'explorerBaseUrl',
        ),
      );
    }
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

  it('fails closed on pending mainnet fixtures (including explicit overrides)', () => {
    const tempDir = copyManifestsToTemp();
    try {
      const mainnetPath = path.join(tempDir, 'mainnet.json');
      const mainnet = readJson(mainnetPath);
      mainnet.contracts.registry.contractId = null;
      mainnet.contracts.registry.codeHash = null;
      mainnet.contracts.registry.artifactReview = {
        status: 'pending',
        signedOff: false,
        reviewedBy: null,
        reviewedAt: null,
        evidence: null,
        notes: 'Explicitly pending fixture.',
      };
      writeJson(mainnetPath, mainnet);

      assert.throws(
        () => resolveContractDeployment('mainnet', 'registry', { manifestsDir: tempDir }),
        (err) => err instanceof ManifestError && err.code === 'CONTRACT_NOT_DEPLOYED',
      );
      assert.throws(
        () =>
          resolveContractDeployment('mainnet', 'registry', {
            manifestsDir: tempDir,
            overrideContractId: ALT_VALID_CONTRACT_ID,
          }),
        (err) => err instanceof ManifestError && err.code === 'CONTRACT_NOT_DEPLOYED',
      );
      assert.throws(
        () =>
          resolveContractDeployment('mainnet', 'registry', {
            manifestsDir: tempDir,
            requireSignedOff: true,
          }),
        (err) => err instanceof ManifestError && err.code === 'CONTRACT_NOT_DEPLOYED',
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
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

  it('accepts signed-off mainnet pin and matching override, rejects mismatched override', () => {
    const tempDir = copyManifestsToTemp();
    try {
      const mainnetPath = path.join(tempDir, 'mainnet.json');
      const mainnet = readJson(mainnetPath);
      mainnet.contracts.registry.contractId = SYNTHETIC_MAINNET_CONTRACT_ID;
      mainnet.contracts.registry.codeHash = SYNTHETIC_CODE_HASH;
      mainnet.contracts.registry.artifactReview = completeApprovedReview();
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
      assert.equal(selected.source, 'manifest');
      assert.equal(selected.manifestVerified, true);
      assert.equal(selected.codeHash, SYNTHETIC_CODE_HASH);

      const matchingOverride = resolveContractDeployment('mainnet', 'registry', {
        manifestsDir: tempDir,
        overrideContractId: SYNTHETIC_MAINNET_CONTRACT_ID,
        requireSignedOff: true,
        expectedCodeHash: SYNTHETIC_CODE_HASH,
      });
      assert.equal(matchingOverride.contractId, SYNTHETIC_MAINNET_CONTRACT_ID);
      assert.equal(matchingOverride.source, 'manifest');
      assert.equal(matchingOverride.manifestVerified, true);

      assert.throws(
        () =>
          resolveContractDeployment('mainnet', 'registry', {
            manifestsDir: tempDir,
            overrideContractId: ALT_VALID_CONTRACT_ID,
          }),
        (err) => err instanceof ManifestError && err.code === 'OVERRIDE_MISMATCH',
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects signed-off artifact review missing each required field individually', () => {
    const cases = [
      {
        label: 'missing codeHash',
        mutate(entry) {
          entry.codeHash = null;
        },
      },
      {
        label: 'missing evidence',
        mutate(entry) {
          entry.artifactReview.evidence = null;
        },
      },
      {
        label: 'missing reviewedBy',
        mutate(entry) {
          entry.artifactReview.reviewedBy = '';
        },
      },
      {
        label: 'missing reviewedAt',
        mutate(entry) {
          entry.artifactReview.reviewedAt = null;
        },
      },
      {
        label: 'signedOff false with approved status',
        mutate(entry) {
          entry.artifactReview.signedOff = false;
        },
      },
      {
        label: 'impossible calendar date in reviewedAt',
        mutate(entry) {
          entry.artifactReview.reviewedAt = '2026-02-30';
        },
      },
      {
        label: 'invalid time component in reviewedAt',
        mutate(entry) {
          entry.artifactReview.reviewedAt = '2026-12-18T25:99:00Z';
        },
      },
    ];

    for (const tc of cases) {
      const tempDir = copyManifestsToTemp();
      try {
        const testnetPath = path.join(tempDir, 'testnet.json');
        const testnet = readJson(testnetPath);
        testnet.contracts.registry.codeHash = SYNTHETIC_CODE_HASH;
        testnet.contracts.registry.artifactReview = completeApprovedReview();
        tc.mutate(testnet.contracts.registry);
        writeJson(testnetPath, testnet);

        const result = validateManifests({ manifestsDir: tempDir, skipClientDrift: true });
        assert.equal(result.valid, false, `Expected failure for case: ${tc.label}`);
        assert.ok(
          result.issues.some((i) => i.code === 'INCOMPLETE_ARTIFACT_REVIEW'),
          `Expected INCOMPLETE_ARTIFACT_REVIEW for ${tc.label}, got ${JSON.stringify(result.issues)}`,
        );
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }

    assert.equal(isValidIsoDateOrTimestamp('2026-12-18'), true);
    assert.equal(isValidIsoDateOrTimestamp('2026-12-18T20:15:30Z'), true);
    assert.equal(isValidIsoDateOrTimestamp('2026-12-18T20:15:30.123Z'), true);
    assert.equal(isValidIsoDateOrTimestamp('2026-02-30'), false);
    assert.equal(isValidIsoDateOrTimestamp('2026-13-01'), false);
    assert.equal(isValidIsoDateOrTimestamp('2026-12-18T24:00:00Z'), false);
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

  it('detects ABI drift on both method signature and reachable contracttype changes', () => {
    const tempManifests = copyManifestsToTemp();
    const tempContracts = copyContractsToTemp();
    try {
      // 1. Method signature change in timelock
      const timelockLib = path.join(tempContracts, 'timelock', 'src', 'lib.rs');
      const originalLib = fs.readFileSync(timelockLib, 'utf8');
      const mutatedLib = originalLib.replace(
        'pub fn get_delay(env: Env) -> u64',
        'pub fn get_delay(env: Env) -> u128',
      );
      assert.notEqual(mutatedLib, originalLib);
      fs.writeFileSync(timelockLib, mutatedLib, 'utf8');

      // 2. Type-only change in pact_bridge (ProviderSpec.version: u32 -> u64)
      const bridgeTypes = path.join(tempContracts, 'pact_bridge', 'src', 'types.rs');
      const originalTypes = fs.readFileSync(bridgeTypes, 'utf8');
      const mutatedTypes = originalTypes.replace(
        /(pub struct ProviderSpec\s*\{[\s\S]*?pub version:\s*)u32/,
        '$1u64',
      );
      assert.notEqual(mutatedTypes, originalTypes);
      fs.writeFileSync(bridgeTypes, mutatedTypes, 'utf8');

      const result = validateManifests({
        manifestsDir: tempManifests,
        contractsDir: tempContracts,
        abiOnly: true,
      });
      assert.equal(result.valid, false);
      assert.ok(result.issues.some((i) => i.code === 'ABI_DRIFT' && i.contract === 'timelock'));
      assert.ok(result.issues.some((i) => i.code === 'ABI_DRIFT' && i.contract === 'pact_bridge'));
    } finally {
      fs.rmSync(tempManifests, { recursive: true, force: true });
      fs.rmSync(tempContracts, { recursive: true, force: true });
    }
  });

  it('rejects non-object JSON roots and redacts raw JSON parse errors', () => {
    const tempDir = copyManifestsToTemp();
    const secretMarker = 'SYNTHETIC_SECRET_EXCERPT_DO_NOT_ECHO';
    try {
      fs.writeFileSync(path.join(tempDir, 'testnet.json'), 'null\n', 'utf8');
      fs.writeFileSync(path.join(tempDir, 'local.json'), `{ broken: ${secretMarker} }`, 'utf8');
      fs.writeFileSync(path.join(tempDir, 'abi', 'timelock.abi.json'), '[]\n', 'utf8');

      const result = validateManifests({ manifestsDir: tempDir, skipClientDrift: true });
      assert.equal(result.valid, false);
      const serialized = JSON.stringify(result);
      assert.equal(serialized.includes(secretMarker), false);
      assert.ok(result.issues.some((i) => i.code === 'MANIFEST_INVALID' && i.environment === 'testnet'));
      assert.ok(result.issues.some((i) => i.code === 'MANIFEST_INVALID' && i.environment === 'local'));
      assert.ok(result.issues.some((i) => i.code === 'MANIFEST_INVALID' && i.contract === 'timelock'));

      assert.throws(
        () => resolveContractDeployment('local', 'registry', { manifestsDir: tempDir }),
        (err) =>
          err instanceof ManifestError &&
          err.code === 'MANIFEST_INVALID' &&
          !err.message.includes(secretMarker),
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('validates StrKey checksums on both pinned IDs and overrides', () => {
    assert.equal(isValidContractId(TESTNET_REGISTRY_ID), true);
    assert.equal(isValidContractId(ALT_VALID_CONTRACT_ID), true);
    assert.equal(isValidContractId(BAD_CHECKSUM_CONTRACT_ID), false);
    assert.equal(isValidContractId('INVALID'), false);

    const tempDir = copyManifestsToTemp();
    try {
      const testnetPath = path.join(tempDir, 'testnet.json');
      const testnet = readJson(testnetPath);
      testnet.contracts.registry.contractId = BAD_CHECKSUM_CONTRACT_ID;
      writeJson(testnetPath, testnet);

      const result = validateManifests({ manifestsDir: tempDir, skipClientDrift: true });
      assert.equal(result.valid, false);
      assert.ok(result.issues.some((i) => i.code === 'INVALID_CONTRACT_ID'));

      assert.throws(
        () => resolveContractDeployment('testnet', 'registry', { manifestsDir: tempDir }),
        (err) => err instanceof ManifestError && err.code === 'INVALID_CONTRACT_ID',
      );
      assert.throws(
        () =>
          resolveContractDeployment('testnet', 'registry', {
            overrideContractId: BAD_CHECKSUM_CONTRACT_ID,
          }),
        (err) => err instanceof ManifestError && err.code === 'INVALID_CONTRACT_ID',
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('parses and validates RPC URLs and network identity in both check and select', () => {
    const tempDir = copyManifestsToTemp();
    try {
      // Bare https:// without hostname
      const testnetPath = path.join(tempDir, 'testnet.json');
      const testnet = readJson(testnetPath);
      testnet.rpcUrl = 'https://';
      writeJson(testnetPath, testnet);

      // Bare http:// on local
      const localPath = path.join(tempDir, 'local.json');
      const local = readJson(localPath);
      local.rpcUrl = 'http://';
      writeJson(localPath, local);

      // Tampered network label in futurenet.json
      const futurenetPath = path.join(tempDir, 'futurenet.json');
      const futurenet = readJson(futurenetPath);
      futurenet.network = 'mainnet';
      writeJson(futurenetPath, futurenet);

      const result = validateManifests({ manifestsDir: tempDir, skipClientDrift: true });
      assert.equal(result.valid, false);
      assert.ok(result.issues.some((i) => i.environment === 'testnet' && i.field === 'rpcUrl'));
      assert.ok(result.issues.some((i) => i.environment === 'local' && i.field === 'rpcUrl'));
      assert.ok(result.issues.some((i) => i.environment === 'futurenet' && i.code === 'MANIFEST_NETWORK_MISMATCH'));

      assert.throws(
        () => resolveContractDeployment('testnet', 'registry', { manifestsDir: tempDir }),
        (err) => err instanceof ManifestError && err.code === 'MANIFEST_INVALID',
      );
      assert.throws(
        () => resolveContractDeployment('futurenet', 'registry', { manifestsDir: tempDir }),
        (err) => err instanceof ManifestError && err.code === 'MANIFEST_NETWORK_MISMATCH',
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('detects per-service docker-compose drift including double-quoted scalars', () => {
    const tempRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'pactum-client-drift-'));
    try {
      const compose = [
        'services:',
        '  backend:',
        '    environment:',
        `      SOROBAN_CONTRACT_ID: \${SOROBAN_CONTRACT_ID:-${TESTNET_REGISTRY_ID}}`,
        '  indexer:',
        '    environment:',
        `      SOROBAN_CONTRACT_ID: "\${SOROBAN_CONTRACT_ID:-${ALT_VALID_CONTRACT_ID}}"`,
        '',
      ].join('\n');

      assert.equal(
        extractComposeServiceContractId(compose, 'backend').defaultValue,
        TESTNET_REGISTRY_ID,
      );
      assert.equal(
        extractComposeServiceContractId(compose, 'indexer').defaultValue,
        ALT_VALID_CONTRACT_ID,
      );

      fs.writeFileSync(path.join(tempRepo, 'docker-compose.yml'), compose, 'utf8');
      const issues = [];
      validateClientDrift(TESTNET_REGISTRY_ID, issues, tempRepo);
      assert.equal(issues.length, 1);
      assert.equal(issues[0].code, 'CLIENT_MANIFEST_DRIFT');
      assert.equal(issues[0].file, 'docker-compose.yml');
      assert.match(issues[0].message, /indexer=/);
    } finally {
      fs.rmSync(tempRepo, { recursive: true, force: true });
    }
  });

  it('keeps secret-bearing values out of full serialized validation reports', () => {
    const fakeSecret = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const directIssues = scanForSecrets({
      notes: `oops ${fakeSecret}`,
      privateKey: 'super-sensitive-value',
    });
    assert.ok(directIssues.length >= 2);
    assert.equal(JSON.stringify(directIssues).includes(fakeSecret), false);
    assert.equal(JSON.stringify(directIssues).includes('super-sensitive-value'), false);

    const tempDir = copyManifestsToTemp();
    try {
      const abiPath = path.join(tempDir, 'abi', 'timelock.abi.json');
      const abi = readJson(abiPath);
      abi.abiHash = fakeSecret;
      writeJson(abiPath, abi);

      const testnetPath = path.join(tempDir, 'testnet.json');
      const testnet = readJson(testnetPath);
      testnet.contracts.registry.abiHash = fakeSecret;
      testnet.contracts.registry.artifactReview.status = fakeSecret;
      writeJson(testnetPath, testnet);

      const result = validateManifests({ manifestsDir: tempDir, skipClientDrift: true });
      assert.equal(result.valid, false);
      const serialized = JSON.stringify(result);
      assert.equal(serialized.includes(fakeSecret), false);
      assert.ok(result.issues.every((i) => i.code === 'SECRET_MATERIAL_DETECTED'));
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('binds expectations and provenance metadata to the selected address', () => {
    const selected = resolveContractDeployment('testnet', 'registry');
    assert.equal(selected.contractId, TESTNET_REGISTRY_ID);
    assert.equal(selected.source, 'manifest');
    assert.equal(selected.manifestVerified, false);

    // Differing non-mainnet override without expectations returns unverified provenance.
    const unverified = resolveContractDeployment('testnet', 'registry', {
      overrideContractId: ALT_VALID_CONTRACT_ID,
    });
    assert.equal(unverified.contractId, ALT_VALID_CONTRACT_ID);
    assert.equal(unverified.source, 'override');
    assert.equal(unverified.manifestVerified, false);
    assert.equal(unverified.codeHash, null);
    assert.equal(unverified.abiVersion, null);
    assert.equal(unverified.abiHash, null);
    assert.equal(unverified.artifactReview.status, 'unverified');
    assert.equal(unverified.artifactReview.signedOff, false);

    // Differing override cannot borrow pinned manifest verification expectations.
    assert.throws(
      () =>
        resolveContractDeployment('testnet', 'registry', {
          overrideContractId: ALT_VALID_CONTRACT_ID,
          requireSignedOff: true,
        }),
      (err) => err instanceof ManifestError && err.code === 'OVERRIDE_UNVERIFIED',
    );
    assert.throws(
      () =>
        resolveContractDeployment('testnet', 'registry', {
          overrideContractId: ALT_VALID_CONTRACT_ID,
          expectedCodeHash: SYNTHETIC_CODE_HASH,
        }),
      (err) => err instanceof ManifestError && err.code === 'OVERRIDE_UNVERIFIED',
    );
    assert.throws(
      () =>
        resolveContractDeployment('testnet', 'registry', {
          overrideContractId: ALT_VALID_CONTRACT_ID,
          expectedAbiVersion: '1.0.0',
        }),
      (err) => err instanceof ManifestError && err.code === 'OVERRIDE_UNVERIFIED',
    );

    assert.throws(
      () => resolveContractDeployment('testnet', 'registry', { requireSignedOff: true }),
      (err) => err instanceof ManifestError && err.code === 'ARTIFACT_REVIEW_REQUIRED',
    );
    assert.throws(
      () => resolveContractDeployment('testnet', 'registry', { expectedAbiVersion: '9.9.9' }),
      (err) => err instanceof ManifestError && err.code === 'ABI_VERSION_MISMATCH',
    );
    assert.throws(
      () =>
        resolveContractDeployment('testnet', 'registry', {
          expectedCodeHash: SYNTHETIC_CODE_HASH,
        }),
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
  });

  it('returns deterministic CLI exit codes and rejects unknown/inapplicable flags', () => {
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

    const misspelledFlag = spawnSync(
      process.execPath,
      [
        VALIDATE_SCRIPT,
        'select',
        '--env',
        'testnet',
        '--expected-codehash',
        SYNTHETIC_CODE_HASH,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(misspelledFlag.status, 2);
    assert.match(misspelledFlag.stderr, /USAGE_ERROR/);

    const inapplicableFlag = spawnSync(
      process.execPath,
      [VALIDATE_SCRIPT, 'check', '--env', 'testnet'],
      { encoding: 'utf8' },
    );
    assert.equal(inapplicableFlag.status, 2);

    const badUsage = spawnSync(process.execPath, [VALIDATE_SCRIPT, 'bogus'], {
      encoding: 'utf8',
    });
    assert.equal(badUsage.status, 2);
  });

  it('validates separate testnet/mainnet asset manifests and pins canonical identifiers', () => {
    const result = validateAssetManifests();
    assert.equal(result.valid, true, JSON.stringify(result.issues, null, 2));
    assert.equal(result.issues.length, 0);
    assert.deepEqual(
      result.checkedEnvironments.map((entry) => entry.environment),
      ASSET_ENVIRONMENTS,
    );
    assert.equal(result.checkedEnvironments.length, 2);
    assert.ok(result.checkedAssets.length >= 4);
    for (const entry of result.checkedAssets) {
      assert.equal(entry.reviewStatus, 'approved');
    }

    const testnetUsdc = resolveAsset(
      'testnet',
      'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    );
    assert.equal(testnetUsdc.kind, 'classic');
    assert.equal(testnetUsdc.issuer, 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
    const testnetNative = resolveAsset('testnet');
    assert.equal(testnetNative.assetId, 'native');
    assert.equal(testnetNative.code, 'XLM');

    const mainnetUsdc = resolveAsset(
      'mainnet',
      'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
    );
    assert.equal(mainnetUsdc.code, 'USDC');
    assert.equal(mainnetUsdc.kind, 'classic');
  });

  it('validates account StrKeys with CRC16 checksums and rejects malformed addresses', () => {
    assert.equal(isValidAccountId('GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'), true);
    assert.equal(isValidAccountId('GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'), true);
    assert.equal(isValidAccountId(TESTNET_REGISTRY_ID), false);
    assert.equal(isValidAccountId('GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA4'), false);
    assert.equal(isValidAccountId('S' + 'B'.repeat(55)), false);
    assert.equal(isValidAccountId(null), false);
    assert.equal(isValidAccountId(''), false);
  });

  it('fails closed on swapped, contaminated, duplicate, malformed, and unreviewed asset manifests', () => {
    const runVariant = (mutate) => {
      const tempDir = copyManifestsToTemp();
      const testnetPath = path.join(tempDir, 'assets', 'testnet.json');
      const mainnetPath = path.join(tempDir, 'assets', 'mainnet.json');
      const testnet = readJson(testnetPath);
      const mainnet = readJson(mainnetPath);
      mutate({ testnet, mainnet, testnetPath, mainnetPath });
      writeJson(testnetPath, testnet);
      writeJson(mainnetPath, mainnet);
      return validateAssetManifests({ manifestsDir: tempDir });
    };

    // Swapped network identity (testnet manifest copied over mainnet) fails.
    const swapped = runVariant(({ testnet, mainnet }) => {
      for (const key of Object.keys(mainnet)) delete mainnet[key];
      Object.assign(mainnet, testnet);
    });
    assert.equal(swapped.valid, false);
    assert.ok(swapped.issues.some((issue) => issue.code === 'ASSET_NETWORK_MISMATCH'));

    // Testnet issuer used as a production (mainnet) asset fails.
    const testnetIssuer = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    const contaminated = runVariant(({ mainnet }) => {
      const entry = structuredClone(
        mainnet.assets['USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'],
      );
      entry.assetId = `USDC:${testnetIssuer}`;
      entry.issuer = testnetIssuer;
      mainnet.assets[entry.assetId] = entry;
    });
    assert.equal(contaminated.valid, false);
    assert.ok(
      contaminated.issues.some((issue) => issue.code === 'MAINNET_TESTNET_CONTAMINATION'),
    );

    // A lookalike issuer reusing the same asset code fails.
    const duplicateCode = runVariant(({ testnet }) => {
      const lookalike = structuredClone(
        testnet.assets['USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'],
      );
      lookalike.issuer = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
      lookalike.assetId = `USDC:${lookalike.issuer}`;
      testnet.assets[lookalike.assetId] = lookalike;
    });
    assert.equal(duplicateCode.valid, false);
    assert.ok(duplicateCode.issues.some((issue) => issue.code === 'DUPLICATE_ASSET_CODE'));

    // Bad issuer checksum fails.
    const badChecksum = runVariant(({ testnet }) => {
      const entry = testnet.assets['USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'];
      const badIssuer = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA4';
      delete testnet.assets[entry.assetId];
      entry.issuer = badIssuer;
      entry.assetId = `USDC:${badIssuer}`;
      testnet.assets[entry.assetId] = entry;
    });
    assert.equal(badChecksum.valid, false);
    assert.ok(badChecksum.issues.some((issue) => issue.code === 'INVALID_ASSET_ISSUER'));

    // Unreviewed mainnet asset fails closed.
    const unreviewed = runVariant(({ mainnet }) => {
      mainnet.assets['USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'].review.status =
        'pending';
    });
    assert.equal(unreviewed.valid, false);
    assert.ok(unreviewed.issues.some((issue) => issue.code === 'MAINNET_ASSET_UNREVIEWED'));

    // Missing canonical source fails.
    const missingSource = runVariant(({ testnet }) => {
      testnet.assets['native'].canonicalSource = { kind: 'native-protocol', reference: ' ' };
    });
    assert.equal(missingSource.valid, false);
    assert.ok(missingSource.issues.some((issue) => issue.code === 'ASSET_SOURCE_INVALID'));
  });

  it('resolves assets per network and never falls back to testnet', () => {
    assert.throws(
      () => resolveAsset('mainnet', 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'),
      (err) => err instanceof ManifestError && err.code === 'ASSET_NOT_FOUND',
    );
    assert.throws(
      () => resolveAsset('testnet', 'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'),
      (err) => err instanceof ManifestError && err.code === 'ASSET_NOT_FOUND',
    );
    assert.throws(
      () => resolveAsset('futurenet', 'native'),
      (err) => err instanceof ManifestError && err.code === 'UNSUPPORTED_ASSET_ENVIRONMENT',
    );
    assert.throws(
      () => resolveAsset('mainnet', ''),
      (err) => err instanceof ManifestError && err.code === 'INVALID_ASSET_ID',
    );

    const tempDir = copyManifestsToTemp();
    const nativePath = path.join(tempDir, 'assets', 'testnet.json');
    const testnet = readJson(nativePath);
    testnet.assets.native.review.status = 'pending';
    writeJson(nativePath, testnet);
    assert.throws(
      () => resolveAsset('testnet', 'native', { manifestsDir: tempDir }),
      (err) => err instanceof ManifestError && err.code === 'ASSET_MANIFEST_INVALID',
    );
  });
});
