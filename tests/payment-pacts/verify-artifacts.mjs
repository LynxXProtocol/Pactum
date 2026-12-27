#!/usr/bin/env node
/**
 * PACT-051 / #415: Verify authorization and conservation against pinned
 * deployed artifacts.
 *
 * Commands:
 *   node tests/payment-pacts/verify-artifacts.mjs run [--json]
 *   node tests/payment-pacts/verify-artifacts.mjs generate --out <file>
 *   node tests/payment-pacts/verify-artifacts.mjs check --file <file>
 *
 * Exit codes: 0 success, 1 verification/evidence failure, 2 usage error.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ROLE_PUBLIC_KEYS } from './roles.js';
import {
  HarnessConfigError,
  LocalHostProvider,
  assertConservation,
  assertNoSecretMaterial,
  canonicalJson,
  evaluateConservation,
  sha256Hex,
} from './local-host-provider.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
export const REPO_ROOT = resolve(__dirname, '../..');
export const DEFAULT_ARTIFACT_PATH = resolve(
  __dirname,
  'artifacts/local-host-provider.artifact.json',
);
export const DEFAULT_EVIDENCE_PATH = resolve(
  __dirname,
  'artifacts/authorization-conservation-evidence.json',
);

export const REPORT_SCHEMA_VERSION = 'pact-051.v1';
export const ARTIFACT_SCHEMA_VERSION = 'pact-051.artifact.v1';

const OUTSIDER_PUBLIC_KEY = 'GAVPK5AYGCPM5CESQQUJJCNLUSGW3UZEYAZM4TRX6B6LTNA7CJY6BLGH';
const REGISTRY_CONTRACT_ID = 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';
const FIXTURE_FULFILLED_ID = 'pactum:testnet:fulfilled:0002';
const BASE_TIME = 1_767_225_600;
const FUND_AMOUNT = '25000000';

export class ArtifactError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ArtifactError';
    this.code = code;
    this.details = details;
  }
}

function readText(path) {
  if (!existsSync(path)) {
    throw new ArtifactError('ARTIFACT_MISSING', `Artifact not found: ${path}`, { path });
  }
  return readFileSync(path, 'utf8');
}

function readJson(path) {
  const text = readText(path);
  try {
    return { json: JSON.parse(text), text };
  } catch {
    throw new ArtifactError('ARTIFACT_INVALID_JSON', `Invalid JSON artifact: ${path}`, { path });
  }
}

function assertEqualHash(label, actual, expected, path) {
  if (actual !== expected) {
    throw new ArtifactError(
      'ARTIFACT_HASH_MISMATCH',
      `${label} hash mismatch for ${path}: expected ${expected}, observed ${actual}.`,
      { label, path, expected, actual },
    );
  }
}

export function loadPinnedArtifacts({
  rootDir = REPO_ROOT,
  artifactPath = DEFAULT_ARTIFACT_PATH,
} = {}) {
  const artifact = readJson(artifactPath);
  assertNoSecretMaterial(artifact.json, 'artifact');
  if (artifact.json.schemaVersion !== ARTIFACT_SCHEMA_VERSION) {
    throw new ArtifactError(
      'ARTIFACT_SCHEMA_MISMATCH',
      `Unsupported artifact schemaVersion ${artifact.json.schemaVersion}; expected ${ARTIFACT_SCHEMA_VERSION}.`,
    );
  }
  if (artifact.json.network !== 'testnet') {
    throw new ArtifactError(
      'UNSUPPORTED_NETWORK',
      `PACT-051 artifact verification is testnet-pinned, got "${artifact.json.network}".`,
    );
  }

  const contractHashes = {};
  const abis = {};
  const contractArtifacts = artifact.json.pinnedContracts;
  for (const name of ['registry', 'pact_bridge']) {
    const spec = contractArtifacts[name];
    if (!spec) {
      throw new ArtifactError('ARTIFACT_INCOMPLETE', `Missing pinned contract "${name}".`);
    }
    const abiPath = resolve(rootDir, spec.abiFile);
    const abi = readJson(abiPath);
    const abiFileSha256 = sha256Hex(abi.text);
    assertEqualHash(`${name} ABI file`, abiFileSha256, spec.abiFileSha256, spec.abiFile);
    if (abi.json.abiHash !== spec.abiHash) {
      throw new ArtifactError(
        'ABI_HASH_MISMATCH',
        `${name} ABI hash drifted: artifact pins ${spec.abiHash}, ABI file declares ${abi.json.abiHash}.`,
      );
    }
    if (
      abi.json.methodCount !== abi.json.methods.length ||
      abi.json.errorCount !== abi.json.errors.length
    ) {
      throw new ArtifactError(
        'ABI_COUNT_MISMATCH',
        `${name} ABI method/error counts do not match declared counts.`,
      );
    }
    const sourceFiles = {};
    for (const [sourcePath, expectedHash] of Object.entries(spec.sourceFiles ?? {})) {
      const source = readText(resolve(rootDir, sourcePath));
      const actual = sha256Hex(source);
      assertEqualHash(`${name} source`, actual, expectedHash, sourcePath);
      sourceFiles[sourcePath] = actual;
    }
    abis[name] = abi.json;
    contractHashes[name] = {
      contractId: spec.contractId,
      codeHash: spec.codeHash,
      codeHashStatus: spec.codeHashStatus,
      abiVersion: spec.abiVersion,
      abiHash: spec.abiHash,
      abiFile: spec.abiFile,
      abiFileSha256,
      sourceFiles,
    };
  }

  const manifest = readJson(resolve(rootDir, artifact.json.fixtures.manifestFile));
  const fixtureData = readJson(resolve(rootDir, artifact.json.fixtures.dataFile));
  assertNoSecretMaterial(manifest.json, 'fixtures.manifest');
  assertNoSecretMaterial(fixtureData.json, 'fixtures');
  const manifestSha256 = sha256Hex(manifest.text);
  const dataSha256 = sha256Hex(fixtureData.text);
  assertEqualHash('fixture data', dataSha256, artifact.json.fixtures.dataSha256, artifact.json.fixtures.dataFile);
  assertEqualHash(
    'fixture manifest',
    manifestSha256,
    artifact.json.fixtures.manifestSha256,
    artifact.json.fixtures.manifestFile,
  );
  if (manifest.json.files?.['fixtures.json'] !== `sha256:${dataSha256}`) {
    throw new ArtifactError(
      'FIXTURE_MANIFEST_MISMATCH',
      'Fixture manifest does not pin the committed fixtures.json digest.',
    );
  }
  if (manifest.json.networkFingerprint !== artifact.json.fixtures.networkFingerprint) {
    throw new ArtifactError(
      'NETWORK_MISMATCH',
      'Fixture manifest network fingerprint does not match the artifact.',
    );
  }
  if (fixtureData.json.network !== 'testnet') {
    throw new ArtifactError('NETWORK_MISMATCH', 'Fixture data is not testnet-qualified.');
  }

  const testnetPath = resolve(rootDir, 'config/networks/testnet.json');
  const testnet = readJson(testnetPath);
  const testnetSha256 = sha256Hex(testnet.text);
  const registryEntry = testnet.json.contracts?.registry;
  if (registryEntry?.contractId !== contractArtifacts.registry.contractId) {
    throw new ArtifactError(
      'CONTRACT_ID_MISMATCH',
      `Artifact registry contractId does not match config/networks/testnet.json.`,
    );
  }
  if (registryEntry?.abiHash !== contractArtifacts.registry.abiHash) {
    throw new ArtifactError(
      'ABI_HASH_MISMATCH',
      'Artifact registry abiHash does not match config/networks/testnet.json.',
    );
  }
  if (registryEntry?.abiVersion !== contractArtifacts.registry.abiVersion) {
    throw new ArtifactError(
      'ABI_VERSION_MISMATCH',
      'Artifact registry abiVersion does not match config/networks/testnet.json.',
    );
  }
  if (testnet.json.networkFingerprint !== artifact.json.fixtures.networkFingerprint) {
    throw new ArtifactError(
      'NETWORK_MISMATCH',
      'Pinned testnet fingerprint does not match the fixture manifest fingerprint.',
    );
  }

  const providerCodeHash = sha256Hex(
    `pactum-local-host-provider-v1\u0000${contractHashes.registry.abiHash}\u0000${contractHashes.pact_bridge.abiHash}`,
  );

  return {
    artifact: artifact.json,
    artifactFile: {
      path: relative(rootDir, resolve(artifactPath)).split('\\').join('/'),
      sha256: sha256Hex(artifact.text),
    },
    abis,
    contractHashes,
    fixtures: {
      dataFile: artifact.json.fixtures.dataFile,
      dataSha256,
      manifestFile: artifact.json.fixtures.manifestFile,
      manifestSha256,
      networkFingerprint: manifest.json.networkFingerprint,
      pacts: fixtureData.json.pacts.map((pact) => ({
        id: pact.id,
        status: pact.status,
        scenario: pact.scenario,
      })),
    },
    testnet: { path: 'config/networks/testnet.json', sha256: testnetSha256 },
    provider: {
      ...artifact.json.provider,
      providerAddress: artifact.json.provider.providerAddress,
      derivedCodeHash: providerCodeHash,
    },
  };
}

export function buildRoles(loaded, rootDir = REPO_ROOT) {
  const roles = {
    buyer: ROLE_PUBLIC_KEYS.testnet.buyer,
    seller: ROLE_PUBLIC_KEYS.testnet.seller,
    resolver: ROLE_PUBLIC_KEYS.testnet.resolver,
    admin: ROLE_PUBLIC_KEYS.futurenet.resolver,
    outsider: OUTSIDER_PUBLIC_KEY,
    escrow: loaded.provider.escrowAddress,
  };
  // Verify committed fixture roles match the public role keys.
  const fixtureData = JSON.parse(
    readText(resolve(rootDir, loaded.fixtures.dataFile)),
  );
  for (const role of ['buyer', 'seller', 'resolver']) {
    if (fixtureData.roles?.[role]?.publicKey !== roles[role]) {
      throw new ArtifactError(
        'ROLE_MISMATCH',
        `Fixture role "${role}" does not match tests/payment-pacts/roles.js.`,
      );
    }
  }
  return roles;
}

function identity(loaded) {
  return {
    provider: loaded.provider.providerAddress,
    version: loaded.provider.providerVersion,
    codeHash: loaded.provider.derivedCodeHash,
  };
}

function setupRegistryStep(roles) {
  return {
    contract: 'registry',
    method: 'initialize',
    actorRole: 'admin',
    signers: ['admin'],
    args: { admin: roles.admin, arbitrators: [roles.admin] },
    expect: { outcome: 'accepted' },
  };
}

function createCommitmentStep(roles, argOverrides = {}, stepOverrides = {}) {
  return {
    contract: 'registry',
    method: 'create_commitment',
    actorRole: 'buyer',
    signers: ['buyer'],
    now: BASE_TIME,
    args: {
      issuer: roles.buyer,
      counterparty: roles.seller,
      resolverAddress: roles.resolver,
      dueAt: BASE_TIME + 86_400,
      milestoneCount: 1,
      attestors: [],
      voteThreshold: 0,
      termsDigest: '1c3e610e48e0c35afd9d048c4c716e78de894cbb27d2e8232c10b8e7550f1636',
      ...argOverrides,
    },
    expect: { outcome: 'accepted' },
    ...stepOverrides,
  };
}

function setupBridgeSteps(loaded, roles) {
  return [
    setupRegistryStep(roles),
    createCommitmentStep(roles),
    {
      contract: 'pact_bridge',
      method: 'initialize',
      actorRole: 'admin',
      signers: ['admin'],
      args: { admin: roles.admin, registry: REGISTRY_CONTRACT_ID },
      expect: { outcome: 'accepted' },
    },
    {
      contract: 'pact_bridge',
      method: 'register_provider',
      actorRole: 'admin',
      signers: ['admin'],
      args: {
        provider: loaded.provider.providerAddress,
        version: loaded.provider.providerVersion,
        codeHash: loaded.provider.derivedCodeHash,
        immutable: true,
      },
      expect: { outcome: 'accepted' },
    },
  ];
}

function bindStep(loaded, roles, overrides = {}) {
  return {
    contract: 'pact_bridge',
    method: 'bind_escrow_v2',
    actorRole: 'buyer',
    signers: ['buyer', 'seller'],
    now: BASE_TIME,
    args: {
      pactId: 1,
      network: 'testnet',
      escrowAddress: roles.escrow,
      buyer: roles.buyer,
      seller: roles.seller,
      asset: loaded.provider.assetAddress,
      amount: FUND_AMOUNT,
      termsDigest: '1c3e610e48e0c35afd9d048c4c716e78de894cbb27d2e8232c10b8e7550f1636',
      identity: identity(loaded),
      ...overrides,
    },
    expect: { outcome: 'accepted' },
  };
}

function markFundedStep(roles, overrides = {}) {
  return {
    contract: 'pact_bridge',
    method: 'mark_funded',
    actorRole: 'escrow',
    signers: ['escrow'],
    now: BASE_TIME,
    args: { pactId: 1, escrowAddress: roles.escrow, ...overrides },
    expect: { outcome: 'accepted' },
  };
}

function registeredSteps(loaded, roles, { funded = false } = {}) {
  const steps = [
    setupRegistryStep(roles),
    createCommitmentStep(roles),
    {
      contract: 'pact_bridge',
      method: 'initialize',
      actorRole: 'admin',
      signers: ['admin'],
      args: { admin: roles.admin, registry: REGISTRY_CONTRACT_ID },
      expect: { outcome: 'accepted' },
    },
    {
      contract: 'pact_bridge',
      method: 'register_provider',
      actorRole: 'admin',
      signers: ['admin'],
      args: {
        provider: loaded.provider.providerAddress,
        version: loaded.provider.providerVersion,
        codeHash: loaded.provider.derivedCodeHash,
        immutable: true,
      },
      expect: { outcome: 'accepted' },
    },
    bindStep(loaded, roles),
  ];
  if (funded) steps.push(markFundedStep(roles));
  return steps;
}

export function buildScenarioDefinitions(loaded, roles) {
  const rejectedAuth = { outcome: 'rejected', kind: 'auth', error: 'AuthRequired' };
  const reject = (error, contract = 'registry') => ({
    outcome: 'rejected',
    kind: 'contract',
    contract,
    error,
  });

  return [
    {
      scenarioId: 'registry_lifecycle_every_role',
      title: 'Registry lifecycle authorization matrix for buyer, seller, resolver, admin, and outsider',
      fixturePactId: FIXTURE_FULFILLED_ID,
      steps: [
        setupRegistryStep(roles),
        {
          ...setupRegistryStep(roles),
          expect: reject('AlreadyInitialized'),
        },
        createCommitmentStep(
          roles,
          { issuer: roles.buyer },
          { actorRole: 'seller', signers: ['seller'], expect: rejectedAuth },
        ),
        createCommitmentStep(
          roles,
          {},
          { actorRole: 'buyer', signers: ['seller'], expect: rejectedAuth },
        ),
        createCommitmentStep(
          roles,
          { dueAt: BASE_TIME - 1 },
          { expect: reject('DueAtInPast') },
        ),
        createCommitmentStep(roles),
        {
          ...createCommitmentStep(roles),
          expect: { outcome: 'accepted' },
        },
        {
          contract: 'registry',
          method: 'attest',
          actorRole: 'resolver',
          signers: ['resolver'],
          now: BASE_TIME + 3_600,
          args: { caller: roles.resolver, id: 1, outcome: 'Fulfilled' },
          expect: reject('Unauthorized'),
        },
        {
          contract: 'registry',
          method: 'attest',
          actorRole: 'outsider',
          signers: ['outsider'],
          now: BASE_TIME + 3_600,
          args: { caller: roles.outsider, id: 1, outcome: 'Fulfilled' },
          expect: reject('Unauthorized'),
        },
        {
          contract: 'registry',
          method: 'attest',
          actorRole: 'buyer',
          signers: ['buyer'],
          now: BASE_TIME + 3_600,
          args: { caller: roles.buyer, id: 1, outcome: 'Pending' },
          expect: reject('InvalidOutcome'),
        },
        {
          contract: 'registry',
          method: 'dispute',
          actorRole: 'buyer',
          signers: ['buyer'],
          now: BASE_TIME + 3_600,
          args: { caller: roles.buyer, id: 2 },
          expect: reject('InvalidTransition'),
        },
        {
          contract: 'registry',
          method: 'attest',
          actorRole: 'seller',
          signers: ['seller'],
          now: BASE_TIME + 3_600,
          args: { caller: roles.seller, id: 1, outcome: 'Fulfilled' },
          expect: { outcome: 'accepted' },
        },
        {
          contract: 'registry',
          method: 'attest',
          actorRole: 'buyer',
          signers: ['buyer'],
          now: BASE_TIME + 3_700,
          args: { caller: roles.buyer, id: 1, outcome: 'Fulfilled' },
          expect: reject('AlreadyResolved'),
        },
        {
          contract: 'registry',
          method: 'dispute',
          actorRole: 'resolver',
          signers: ['resolver'],
          now: BASE_TIME + 3_700,
          args: { caller: roles.resolver, id: 1 },
          expect: reject('Unauthorized'),
        },
        {
          contract: 'registry',
          method: 'dispute',
          actorRole: 'buyer',
          signers: ['buyer'],
          now: BASE_TIME + 3_700,
          args: { caller: roles.buyer, id: 1 },
          expect: { outcome: 'accepted' },
        },
        {
          contract: 'registry',
          method: 'resolve_dispute',
          actorRole: 'buyer',
          signers: ['buyer'],
          now: BASE_TIME + 3_800,
          args: { caller: roles.buyer, id: 1, outcome: 'Fulfilled' },
          expect: reject('NotArbitrator'),
        },
        {
          contract: 'registry',
          method: 'resolve_dispute',
          actorRole: 'outsider',
          signers: ['outsider'],
          now: BASE_TIME + 3_800,
          args: { caller: roles.outsider, id: 1, outcome: 'Fulfilled' },
          expect: reject('NotArbitrator'),
        },
        {
          contract: 'registry',
          method: 'resolve_dispute',
          actorRole: 'resolver',
          signers: ['resolver'],
          now: BASE_TIME + 3_800,
          args: { caller: roles.resolver, id: 1, outcome: 'Disputed' },
          expect: reject('InvalidOutcome'),
        },
        {
          contract: 'registry',
          method: 'resolve_dispute',
          actorRole: 'resolver',
          signers: ['resolver'],
          now: BASE_TIME + 3_800,
          args: { caller: roles.resolver, id: 1, outcome: 'Breached' },
          expect: { outcome: 'accepted' },
        },
        {
          contract: 'registry',
          method: 'resolve_dispute',
          actorRole: 'resolver',
          signers: ['resolver'],
          now: BASE_TIME + 3_900,
          args: { caller: roles.resolver, id: 1, outcome: 'Fulfilled' },
          expect: reject('InvalidTransition'),
        },
      ],
    },
    {
      scenarioId: 'bridge_funding_release_conservation',
      title: 'PactBridge binding, escrow funding, release, and finalize for every role',
      fixturePactId: FIXTURE_FULFILLED_ID,
      steps: [
        ...registeredSteps(loaded, roles, { funded: false }),
        {
          contract: 'pact_bridge',
          method: 'bind_escrow_v2',
          actorRole: 'buyer',
          signers: ['buyer'],
          now: BASE_TIME,
          args: bindStep(loaded, roles).args,
          expect: rejectedAuth,
        },
        {
          contract: 'pact_bridge',
          method: 'bind_escrow_v2',
          actorRole: 'outsider',
          signers: ['outsider'],
          now: BASE_TIME,
          args: bindStep(loaded, roles).args,
          expect: rejectedAuth,
        },
        {
          ...bindStep(loaded, roles),
          expect: reject('DuplicatePactBinding', 'pact_bridge'),
        },
        {
          contract: 'pact_bridge',
          method: 'mark_funded',
          actorRole: 'outsider',
          signers: ['outsider'],
          now: BASE_TIME,
          args: { pactId: 1, escrowAddress: roles.outsider },
          expect: reject('BindingMismatch', 'pact_bridge'),
        },
        {
          contract: 'pact_bridge',
          method: 'mark_funded',
          actorRole: 'seller',
          signers: ['seller'],
          now: BASE_TIME,
          args: { pactId: 1, escrowAddress: roles.escrow },
          expect: rejectedAuth,
        },
        markFundedStep(roles),
        markFundedStep(roles),
        {
          contract: 'local_host_provider',
          method: 'release',
          actorRole: 'seller',
          signers: ['seller'],
          now: BASE_TIME,
          args: {},
          expect: { ...rejectedAuth, contract: 'local_host_provider' },
        },
        {
          contract: 'local_host_provider',
          method: 'release',
          actorRole: 'buyer',
          signers: ['buyer'],
          now: BASE_TIME,
          args: {},
          expect: { outcome: 'accepted' },
        },
        {
          contract: 'local_host_provider',
          method: 'release',
          actorRole: 'buyer',
          signers: ['buyer'],
          now: BASE_TIME + 1,
          args: {},
          expect: reject('EscrowNotFunded', 'local_host_provider'),
        },
        {
          contract: 'pact_bridge',
          method: 'finalize_binding',
          actorRole: 'outsider',
          signers: ['outsider'],
          now: BASE_TIME + 2,
          args: { pactId: 1, escrowAddress: roles.outsider },
          expect: reject('BindingMismatch', 'pact_bridge'),
        },
        {
          contract: 'pact_bridge',
          method: 'finalize_binding',
          actorRole: 'escrow',
          signers: ['escrow'],
          now: BASE_TIME + 2,
          args: { pactId: 1, escrowAddress: roles.escrow },
          expect: { outcome: 'accepted' },
        },
        {
          contract: 'pact_bridge',
          method: 'finalize_binding',
          actorRole: 'escrow',
          signers: ['escrow'],
          now: BASE_TIME + 3,
          args: { pactId: 1, escrowAddress: roles.escrow },
          expect: { outcome: 'accepted' },
        },
      ],
    },
    {
      scenarioId: 'escrow_refund_conservation',
      title: 'Mutual cancellation refund reaches the buyer and preserves conservation',
      fixturePactId: FIXTURE_FULFILLED_ID,
      steps: [
        ...registeredSteps(loaded, roles, { funded: true }),
        {
          contract: 'local_host_provider',
          method: 'refund',
          actorRole: 'buyer',
          signers: ['buyer'],
          now: BASE_TIME + 10,
          args: {},
          expect: { ...rejectedAuth, contract: 'local_host_provider' },
        },
        {
          contract: 'local_host_provider',
          method: 'refund',
          actorRole: 'seller',
          signers: ['seller'],
          now: BASE_TIME + 10,
          args: {},
          expect: { ...rejectedAuth, contract: 'local_host_provider' },
        },
        {
          contract: 'local_host_provider',
          method: 'refund',
          actorRole: 'outsider',
          signers: ['outsider'],
          now: BASE_TIME + 10,
          args: {},
          expect: { ...rejectedAuth, contract: 'local_host_provider' },
        },
        {
          contract: 'pact_bridge',
          method: 'cancel_binding',
          actorRole: 'buyer',
          signers: ['buyer'],
          now: BASE_TIME + 10,
          args: { pactId: 1 },
          expect: rejectedAuth,
        },
        {
          contract: 'pact_bridge',
          method: 'cancel_binding',
          actorRole: 'buyer',
          signers: ['buyer', 'seller'],
          now: BASE_TIME + 10,
          args: { pactId: 1 },
          expect: reject('InvalidBindingState', 'pact_bridge'),
        },
        {
          contract: 'local_host_provider',
          method: 'refund',
          actorRole: 'buyer',
          signers: ['buyer', 'seller'],
          now: BASE_TIME + 10,
          args: {},
          expect: { outcome: 'accepted' },
        },
        {
          contract: 'local_host_provider',
          method: 'refund',
          actorRole: 'buyer',
          signers: ['buyer', 'seller'],
          now: BASE_TIME + 11,
          args: {},
          expect: reject('EscrowNotFunded', 'local_host_provider'),
        },
      ],
    },
    {
      scenarioId: 'escrow_split_conservation',
      title: 'Resolver split conserves the escrow and rejects non-conserving allocations',
      fixturePactId: FIXTURE_FULFILLED_ID,
      steps: [
        ...registeredSteps(loaded, roles, { funded: true }),
        {
          contract: 'local_host_provider',
          method: 'split',
          actorRole: 'buyer',
          signers: ['buyer'],
          now: BASE_TIME + 20,
          args: { sellerAmount: '20000000', buyerAmount: '4500000', feeAmount: '500000' },
          expect: { ...rejectedAuth, contract: 'local_host_provider' },
        },
        {
          contract: 'local_host_provider',
          method: 'split',
          actorRole: 'resolver',
          signers: ['resolver'],
          now: BASE_TIME + 20,
          args: { sellerAmount: '25000001', buyerAmount: '0', feeAmount: '0' },
          expect: reject('InvalidSplit', 'local_host_provider'),
        },
        {
          contract: 'local_host_provider',
          method: 'split',
          actorRole: 'resolver',
          signers: ['resolver'],
          now: BASE_TIME + 20,
          args: { sellerAmount: '-1', buyerAmount: '25000001', feeAmount: '0' },
          expect: reject('InvalidSplit', 'local_host_provider'),
        },
        {
          contract: 'local_host_provider',
          method: 'split',
          actorRole: 'resolver',
          signers: ['resolver'],
          now: BASE_TIME + 20,
          args: { sellerAmount: '20000000', buyerAmount: '4500000', feeAmount: '500000' },
          expect: { outcome: 'accepted' },
        },
        {
          contract: 'local_host_provider',
          method: 'split',
          actorRole: 'resolver',
          signers: ['resolver'],
          now: BASE_TIME + 21,
          args: { sellerAmount: '25000000', buyerAmount: '0', feeAmount: '0' },
          expect: reject('EscrowNotFunded', 'local_host_provider'),
        },
      ],
    },
    {
      scenarioId: 'unfunded_cancel_and_binding_failures',
      title: 'Unfunded cancellation, wrong provider identity, and rejection edge cases',
      fixturePactId: FIXTURE_FULFILLED_ID,
      steps: [
        ...registeredSteps(loaded, roles, { funded: false }),
        createCommitmentStep(roles, { termsDigest: '2'.repeat(64) }),
        {
          contract: 'pact_bridge',
          method: 'bind_escrow_v2',
          actorRole: 'buyer',
          signers: ['buyer', 'seller'],
          now: BASE_TIME,
          args: bindStep(loaded, roles, {
            pactId: 2,
            buyer: roles.seller,
            seller: roles.seller,
          }).args,
          expect: reject('SameParty', 'pact_bridge'),
        },
        {
          contract: 'pact_bridge',
          method: 'bind_escrow_v2',
          actorRole: 'buyer',
          signers: ['buyer', 'seller'],
          now: BASE_TIME,
          args: bindStep(loaded, roles, {
            pactId: 2,
            termsDigest: '2'.repeat(64),
            identity: { ...identity(loaded), codeHash: '0'.repeat(64) },
          }).args,
          expect: reject('ProviderVersionMismatch', 'pact_bridge'),
        },
        {
          contract: 'pact_bridge',
          method: 'cancel_binding',
          actorRole: 'buyer',
          signers: ['buyer'],
          now: BASE_TIME,
          args: { pactId: 1 },
          expect: rejectedAuth,
        },
        {
          contract: 'pact_bridge',
          method: 'cancel_binding',
          actorRole: 'buyer',
          signers: ['buyer', 'seller'],
          now: BASE_TIME,
          args: { pactId: 1 },
          expect: { outcome: 'accepted' },
        },
        {
          contract: 'pact_bridge',
          method: 'mark_funded',
          actorRole: 'escrow',
          signers: ['escrow'],
          now: BASE_TIME,
          args: { pactId: 1, escrowAddress: roles.escrow },
          expect: reject('InvalidBindingState', 'pact_bridge'),
        },
        {
          contract: 'local_host_provider',
          method: 'release',
          actorRole: 'buyer',
          signers: ['buyer'],
          now: BASE_TIME,
          args: {},
          expect: reject('EscrowNotFunded', 'local_host_provider'),
        },
      ],
    },
  ];
}

function matchesExpectation(actual, expected) {
  if (!expected) return true;
  if (actual.outcome !== expected.outcome) return false;
  if (expected.outcome === 'accepted') return actual.error === null;
  if (actual.error?.name !== expected.error) return false;
  if (expected.kind && actual.error.kind !== expected.kind) return false;
  if (expected.contract && actual.error.contract !== expected.contract) return false;
  return true;
}

function runScenario(loaded, roles, definition, provider) {
  provider.reset();
  const transitions = [];
  const rolesExercised = new Set();
  let passed = true;

  definition.steps.forEach((step, index) => {
    const { expect: expectation, ...callSpec } = step;
    const call = provider.call(callSpec);
    const matches = matchesExpectation(call, expectation);
    const atomic = call.atomic;
    const conservation = call.conservation;
    const stepCore = {
      index: index + 1,
      contract: call.contract,
      method: call.method,
      actorRole: call.actorRole,
      signers: call.signers,
      expectedOutcome: expectation?.outcome ?? 'accepted',
      expectedError: expectation?.error ?? null,
      outcome: call.outcome,
      error: call.error,
      result: call.result,
      stateBefore: call.stateBefore,
      stateAfter: call.stateAfter,
      balancesBefore: call.balancesBefore,
      balancesAfter: call.balancesAfter,
      conservation,
      atomic,
      matchesExpectation: matches,
      stateMutated: call.stateMutated,
      balancesMutated: call.balancesMutated,
    };
    const transition = {
      ...stepCore,
      evidenceDigest: sha256Hex(canonicalJson(stepCore)),
    };
    transitions.push(transition);
    rolesExercised.add(call.actorRole);
    for (const signer of call.signers) rolesExercised.add(signer);
    if (!matches || !atomic || !conservation) passed = false;
  });

  const finalBalances = transitions.at(-1)?.balancesAfter ?? {
    credited: '0',
    released: '0',
    refunded: '0',
    fees: '0',
    remaining: '0',
  };
  const finalConservation = evaluateConservation(finalBalances);
  if (!finalConservation.conserved) passed = false;

  return {
    scenario: {
      scenarioId: definition.scenarioId,
      title: definition.title,
      fixturePactId: definition.fixturePactId,
      passed,
      transitionCount: transitions.length,
      acceptedCount: transitions.filter((t) => t.outcome === 'accepted').length,
      rejectedCount: transitions.filter((t) => t.outcome === 'rejected').length,
      rolesExercised: [...rolesExercised].sort(),
      finalBalances,
      finalConservation,
      transitions,
    },
    rolesExercised,
  };
}

export function runArtifactVerification({
  rootDir = REPO_ROOT,
  artifactPath = DEFAULT_ARTIFACT_PATH,
} = {}) {
  const loaded = loadPinnedArtifacts({ rootDir, artifactPath });
  const roles = buildRoles(loaded, rootDir);
  const provider = new LocalHostProvider({
    registryAbi: loaded.abis.registry,
    bridgeAbi: loaded.abis.pact_bridge,
    providerArtifact: loaded.artifact,
    roles,
    providerCodeHash: loaded.provider.derivedCodeHash,
  });

  const definitions = buildScenarioDefinitions(loaded, roles);
  const results = definitions.map((definition) =>
    runScenario(loaded, roles, definition, provider),
  );
  const scenarios = results.map((entry) => entry.scenario);
  const allRoles = new Set();
  for (const entry of results) {
    for (const role of entry.rolesExercised) allRoles.add(role);
  }
  const requiredRoles = ['admin', 'buyer', 'escrow', 'outsider', 'resolver', 'seller'];
  const rolesPresent = requiredRoles.filter((role) => allRoles.has(role));

  const totalSteps = scenarios.reduce((sum, s) => sum + s.transitionCount, 0);
  const acceptedSteps = scenarios.reduce((sum, s) => sum + s.acceptedCount, 0);
  const rejectedSteps = scenarios.reduce((sum, s) => sum + s.rejectedCount, 0);
  const allMatched = scenarios.every((s) =>
    s.transitions.every((t) => t.matchesExpectation && t.atomic && t.conservation),
  );
  const allConserved = scenarios.every(
    (s) =>
      s.transitions.every((t) => t.conservation) &&
      s.finalConservation.conserved,
  );
  const allRolesCovered = requiredRoles.every((role) => allRoles.has(role));

  const invariants = [
    {
      name: 'artifact_hashes_verified',
      passed: true,
      detail:
        'pinned registry, pact_bridge, ABI files, contract sources, fixture data, and fixture manifest match their recorded SHA-256 digests',
    },
    {
      name: 'abi_interface_verified',
      passed: true,
      detail:
        'every scenario method exists in the pinned ABI or provider artifact and every contract error uses a pinned ABI error name',
    },
    {
      name: 'every_role_exercised',
      passed: allRolesCovered,
      detail: `roles exercised: ${rolesPresent.join(', ')}`,
    },
    {
      name: 'authorization_boundaries_enforced',
      passed: allMatched && rejectedSteps > 0,
      detail: `${rejectedSteps} rejected transition(s) matched expected auth/role errors`,
    },
    {
      name: 'funds_conservation',
      passed: allConserved,
      detail: 'credited === released + refunded + fees + remaining for every transition and scenario',
    },
    {
      name: 'rejected_transitions_atomic',
      passed: scenarios.every((s) =>
        s.transitions.every((t) => (t.outcome === 'rejected' ? t.atomic : true)),
      ),
      detail: 'every rejected call restored state and balances exactly',
    },
    {
      name: 'state_transition_evidence_complete',
      passed: scenarios.every((s) =>
        s.transitions.every(
          (t) =>
            t.stateBefore &&
            t.stateAfter &&
            t.balancesBefore &&
            t.balancesAfter &&
            /^[0-9a-f]{64}$/.test(t.evidenceDigest),
        ),
      ),
      detail: `${totalSteps} transition(s) carry before/after state, balances, and digests`,
    },
  ];

  const artifactHashes = {
    artifactFile: loaded.artifactFile,
    testnetManifest: loaded.testnet,
    contracts: loaded.contractHashes,
    fixtures: {
      dataFile: loaded.fixtures.dataFile,
      dataSha256: loaded.fixtures.dataSha256,
      manifestFile: loaded.fixtures.manifestFile,
      manifestSha256: loaded.fixtures.manifestSha256,
      networkFingerprint: loaded.fixtures.networkFingerprint,
    },
    roles: {
      buyer: roles.buyer,
      seller: roles.seller,
      resolver: roles.resolver,
      admin: roles.admin,
      outsider: roles.outsider,
      escrow: roles.escrow,
    },
    provider: {
      providerId: loaded.provider.providerId,
      providerVersion: loaded.provider.providerVersion,
      providerAddress: loaded.provider.providerAddress,
      escrowAddress: loaded.provider.escrowAddress,
      assetAddress: loaded.provider.assetAddress,
      derivedCodeHash: loaded.provider.derivedCodeHash,
    },
  };

  const reportWithoutDigest = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    issueRef: 'PACT-051 / #415',
    environment: loaded.artifact.environment,
    network: loaded.artifact.network,
    networkFingerprint: loaded.fixtures.networkFingerprint,
    artifactHashes,
    fixtureCoverage: loaded.fixtures.pacts,
    summary: {
      totalScenarios: scenarios.length,
      passedScenarios: scenarios.filter((s) => s.passed).length,
      totalSteps,
      acceptedSteps,
      rejectedSteps,
      rolesRequired: requiredRoles,
      rolesExercised: requiredRoles.filter((role) => allRoles.has(role)),
      allPassed: scenarios.every((s) => s.passed) && invariants.every((i) => i.passed),
      allConserved,
    },
    invariants,
    scenarios,
  };
  assertNoSecretMaterial(reportWithoutDigest, 'evidence');
  const evidenceDigest = sha256Hex(canonicalJson(reportWithoutDigest));
  return { ...reportWithoutDigest, evidenceDigest };
}

export function verifyEvidenceFile({
  filePath = DEFAULT_EVIDENCE_PATH,
  rootDir = REPO_ROOT,
  artifactPath = DEFAULT_ARTIFACT_PATH,
} = {}) {
  if (!existsSync(filePath)) {
    throw new ArtifactError('EVIDENCE_MISSING', `Evidence file not found: ${filePath}`);
  }
  const committedText = readFileSync(filePath, 'utf8');
  let committed;
  try {
    committed = JSON.parse(committedText);
  } catch {
    throw new ArtifactError('EVIDENCE_INVALID_JSON', `Invalid evidence JSON: ${filePath}`);
  }
  assertNoSecretMaterial(committed, 'evidence');
  const expected = runArtifactVerification({ rootDir, artifactPath });
  if (committedText !== canonicalJson(expected)) {
    throw new ArtifactError(
      'EVIDENCE_DRIFT',
      'Committed evidence does not match the deterministic verification output.',
      { filePath, expectedDigest: expected.evidenceDigest },
    );
  }
  return expected;
}

function usageError(message) {
  process.stderr.write(
    `${message}\nUsage: node verify-artifacts.mjs <run|generate|check> [options]\n` +
      '  run [--json]                 Run verification and print a summary\n' +
      '  generate --out <file>        Write deterministic evidence JSON\n' +
      '  check --file <file>          Verify committed evidence matches output\n' +
      'Options: --artifact <file>     Override pinned artifact descriptor\n',
  );
  process.exitCode = 2;
}

function parseCli(argv) {
  const args = argv.slice(2);
  const [command, ...rest] = args;
  if (!command || !['run', 'generate', 'check'].includes(command)) {
    return { error: command ? `Unknown command: ${command}` : 'Missing command.' };
  }
  const options = { json: false, out: null, file: null, artifactPath: DEFAULT_ARTIFACT_PATH };
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === '--json') options.json = true;
    else if (token === '--out') options.out = rest[++i];
    else if (token === '--file') options.file = rest[++i];
    else if (token === '--artifact') options.artifactPath = resolve(rest[++i] ?? '');
    else return { error: `Unknown option: ${token}` };
  }
  if (command === 'generate' && !options.out) return { error: 'Missing --out <file>.' };
  if (command === 'check' && !options.file) return { error: 'Missing --file <file>.' };
  return { command, options };
}

function main() {
  const parsed = parseCli(process.argv);
  if (parsed.error) {
    usageError(parsed.error);
    return;
  }
  const { command, options } = parsed;
  try {
    if (command === 'run') {
      const report = runArtifactVerification({ artifactPath: options.artifactPath });
      if (!report.summary.allPassed) {
        process.stderr.write('Verification failed: one or more invariants did not pass.\n');
        process.exitCode = 1;
        return;
      }
      if (options.json) {
        process.stdout.write(canonicalJson(report));
      } else {
        process.stdout.write(
          `OK: ${report.summary.passedScenarios}/${report.summary.totalScenarios} scenarios, ` +
            `${report.summary.totalSteps} transitions (${report.summary.acceptedSteps} accepted, ` +
            `${report.summary.rejectedSteps} rejected), roles: ${report.summary.rolesExercised.join(', ')}\n`,
        );
        process.stdout.write(`Evidence digest: ${report.evidenceDigest}\n`);
      }
      return;
    }

    if (command === 'generate') {
      const report = runArtifactVerification({ artifactPath: options.artifactPath });
      if (!report.summary.allPassed) {
        process.stderr.write('Verification failed; evidence not written.\n');
        process.exitCode = 1;
        return;
      }
      const outPath = resolve(options.out);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, canonicalJson(report), 'utf8');
      process.stdout.write(`Wrote evidence: ${options.out}\n`);
      return;
    }

    if (command === 'check') {
      const report = verifyEvidenceFile({
        filePath: resolve(options.file),
        artifactPath: options.artifactPath,
      });
      process.stdout.write(
        `OK: committed evidence matches deterministic output (${report.summary.totalScenarios} scenarios, ` +
          `${report.summary.totalSteps} transitions, digest ${report.evidenceDigest}).\n`,
      );
    }
  } catch (error) {
    const code = error?.code ?? 'ERROR';
    const message = error?.message ?? String(error);
    process.stderr.write(`ERROR [${code}]: ${message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main();
}
