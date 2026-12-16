import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join, resolve } from 'node:path';

import { ROLE_NAMES, ROLE_PUBLIC_KEYS } from './roles.js';

export const SCHEMA_VERSION = 1;
export const GENERATOR = Object.freeze({
  name: 'pactum-payment-pacts-fixtures',
  version: '1.0.0',
});
export const DATA_FILENAME = 'fixtures.json';
export const MANIFEST_FILENAME = 'fixtures.manifest.json';
export const SUPPORTED_NETWORKS = Object.freeze(['testnet', 'futurenet']);
export const SUPPORTED_STATUSES = Object.freeze([
  'Pending',
  'Fulfilled',
  'Late',
  'Breached',
  'Disputed',
]);

const NETWORK_PASSPHRASES = Object.freeze({
  testnet: 'Test SDF Network ; September 2015',
  futurenet: 'Test SDF Future Network ; October 2022',
});

const BASE_TIME = 1_767_225_600;
const ONE_DAY = 86_400;
const DISPUTE_WINDOW_SECONDS = 604_800;

export class FixtureError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'FixtureError';
    this.code = code;
    this.details = details;
  }
}

export function assertSupportedNetwork(network) {
  if (!Object.prototype.hasOwnProperty.call(NETWORK_PASSPHRASES, network)) {
    throw new FixtureError(
      'UNSUPPORTED_NETWORK',
      `Unsupported fixture network "${network}". Supported networks: ${SUPPORTED_NETWORKS.join(', ')}.`,
    );
  }
  return network;
}

export function networkPassphrase(network) {
  assertSupportedNetwork(network);
  return NETWORK_PASSPHRASES[network];
}

export function networkFingerprint(network) {
  return createHash('sha256').update(networkPassphrase(network)).digest('hex');
}

export function fixtureId(network, status, index) {
  assertSupportedNetwork(network);
  if (!SUPPORTED_STATUSES.includes(status)) {
    throw new FixtureError(
      'UNSUPPORTED_STATUS',
      `Unsupported fixture status "${status}". Supported statuses: ${SUPPORTED_STATUSES.join(', ')}.`,
    );
  }
  if (!Number.isInteger(index) || index < 1 || index > 9999) {
    throw new FixtureError(
      'INVALID_INDEX',
      `Fixture index must be an integer from 1 to 9999, received ${index}.`,
    );
  }
  return `pactum:${network}:${status.toLowerCase()}:${String(index).padStart(4, '0')}`;
}

function termsDigest(network, label) {
  return createHash('sha256').update(`pactum-fixture-terms-v1\0${network}\0${label}`).digest('hex');
}

function event(at, type, actor, extra = {}) {
  return { at, type, actor, ...extra };
}

function makePact(fields) {
  return {
    id: fields.id,
    network: fields.network,
    status: fields.status,
    scenario: fields.scenario,
    buyer: fields.buyer,
    seller: fields.seller,
    resolver: fields.resolver,
    asset: { code: 'XLM', issuer: null },
    amount: fields.amount,
    termsDigest: fields.termsDigest,
    termsLabel: fields.termsLabel,
    createdAt: fields.createdAt,
    dueAt: fields.dueAt,
    attestedAt: fields.attestedAt ?? null,
    disputedAt: fields.disputedAt ?? null,
    disputeWindowEndsAt: fields.disputeWindowEndsAt ?? null,
    resolvedAt: fields.resolvedAt ?? null,
    resolution: fields.resolution ?? null,
    snapshotAt: fields.snapshotAt,
    counters: {
      milestoneCount: 1,
      milestonesAttested: fields.attestedAt ? 1 : 0,
      lateMilestones: fields.status === 'Late' ? 1 : 0,
      voteThreshold: 0,
    },
    oracle: null,
    schemaId: null,
    attestors: [],
    history: fields.history,
  };
}

export function buildFixtures(network = 'testnet') {
  assertSupportedNetwork(network);
  const keys = ROLE_PUBLIC_KEYS[network];
  const created = BASE_TIME;
  const due = BASE_TIME + ONE_DAY;
  const fulfilledAt = BASE_TIME + 3_600;
  const disputedAt = fulfilledAt + 600;
  const lateAt = due + 3_600;
  const resolvedAt = disputedAt + 3_600;

  const pacts = [
    makePact({
      id: fixtureId(network, 'Pending', 1),
      network,
      status: 'Pending',
      scenario: 'created',
      buyer: keys.buyer,
      seller: keys.seller,
      resolver: keys.resolver,
      amount: '10000000',
      termsDigest: termsDigest(network, 'pending delivery'),
      termsLabel: 'synthetic pending delivery',
      createdAt: created,
      dueAt: due,
      snapshotAt: created + 12 * 3_600,
      history: [event(created, 'created', keys.buyer)],
    }),
    makePact({
      id: fixtureId(network, 'Fulfilled', 2),
      network,
      status: 'Fulfilled',
      scenario: 'attested',
      buyer: keys.buyer,
      seller: keys.seller,
      resolver: keys.resolver,
      amount: '25000000',
      termsDigest: termsDigest(network, 'fulfilled delivery'),
      termsLabel: 'synthetic fulfilled delivery',
      createdAt: created,
      dueAt: due,
      attestedAt: fulfilledAt,
      snapshotAt: fulfilledAt + 600,
      history: [
        event(created, 'created', keys.buyer),
        event(fulfilledAt, 'attested', keys.buyer, { outcome: 'Fulfilled' }),
      ],
    }),
    makePact({
      id: fixtureId(network, 'Late', 3),
      network,
      status: 'Late',
      scenario: 'attested-late',
      buyer: keys.buyer,
      seller: keys.seller,
      resolver: keys.resolver,
      amount: '50000000',
      termsDigest: termsDigest(network, 'late delivery'),
      termsLabel: 'synthetic late delivery',
      createdAt: created,
      dueAt: due,
      attestedAt: lateAt,
      snapshotAt: lateAt + 600,
      history: [
        event(created, 'created', keys.buyer),
        event(lateAt, 'attested', keys.buyer, { outcome: 'Late' }),
      ],
    }),
    makePact({
      id: fixtureId(network, 'Breached', 4),
      network,
      status: 'Breached',
      scenario: 'attested-breached',
      buyer: keys.buyer,
      seller: keys.seller,
      resolver: keys.resolver,
      amount: '75000000',
      termsDigest: termsDigest(network, 'breached delivery'),
      termsLabel: 'synthetic breached delivery',
      createdAt: created,
      dueAt: due,
      attestedAt: lateAt,
      snapshotAt: lateAt + 600,
      history: [
        event(created, 'created', keys.buyer),
        event(lateAt, 'attested', keys.seller, { outcome: 'Breached' }),
      ],
    }),
    makePact({
      id: fixtureId(network, 'Disputed', 5),
      network,
      status: 'Disputed',
      scenario: 'disputed',
      buyer: keys.buyer,
      seller: keys.seller,
      resolver: keys.resolver,
      amount: '100000000',
      termsDigest: termsDigest(network, 'disputed fulfillment'),
      termsLabel: 'synthetic disputed fulfillment',
      createdAt: created,
      dueAt: due,
      attestedAt: fulfilledAt,
      disputedAt,
      disputeWindowEndsAt: disputedAt + DISPUTE_WINDOW_SECONDS,
      snapshotAt: disputedAt + 600,
      history: [
        event(created, 'created', keys.buyer),
        event(fulfilledAt, 'attested', keys.buyer, { outcome: 'Fulfilled' }),
        event(disputedAt, 'disputed', keys.seller),
      ],
    }),
    makePact({
      id: fixtureId(network, 'Breached', 6),
      network,
      status: 'Breached',
      scenario: 'resolved_dispute',
      buyer: keys.buyer,
      seller: keys.seller,
      resolver: keys.resolver,
      amount: '125000000',
      termsDigest: termsDigest(network, 'resolved dispute after fulfillment'),
      termsLabel: 'synthetic resolved dispute after fulfillment',
      createdAt: created,
      dueAt: due,
      attestedAt: fulfilledAt,
      disputedAt,
      disputeWindowEndsAt: disputedAt + DISPUTE_WINDOW_SECONDS,
      resolvedAt,
      resolution: { by: keys.resolver, outcome: 'Breached', at: resolvedAt },
      snapshotAt: resolvedAt + 600,
      history: [
        event(created, 'created', keys.buyer),
        event(fulfilledAt, 'attested', keys.buyer, { outcome: 'Fulfilled' }),
        event(disputedAt, 'disputed', keys.seller),
        event(resolvedAt, 'resolved', keys.resolver, { outcome: 'Breached' }),
      ],
    }),
  ];

  return {
    schemaVersion: SCHEMA_VERSION,
    generator: GENERATOR,
    network,
    networkPassphrase: NETWORK_PASSPHRASES[network],
    networkFingerprint: networkFingerprint(network),
    roles: {
      buyer: { publicKey: keys.buyer },
      seller: { publicKey: keys.seller },
      resolver: { publicKey: keys.resolver },
    },
    pacts,
  };
}

export function buildManifest(network, dataJson) {
  assertSupportedNetwork(network);
  const fixtures = buildFixtures(network);
  return {
    schemaVersion: SCHEMA_VERSION,
    generator: GENERATOR,
    network,
    networkFingerprint: networkFingerprint(network),
    fixtureCount: fixtures.pacts.length,
    statuses: Array.from(new Set(fixtures.pacts.map((pact) => pact.status))),
    files: { [DATA_FILENAME]: hashSha256(dataJson) },
  };
}

function canonicalJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function hashSha256(value) {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

export function buildFixtureBundle(network = 'testnet') {
  assertSupportedNetwork(network);
  const data = canonicalJson(buildFixtures(network));
  const manifest = canonicalJson(buildManifest(network, data));
  return { data, manifest };
}

export function fixturePaths(outDir) {
  const root = resolve(outDir);
  return {
    root,
    dataPath: join(root, DATA_FILENAME),
    manifestPath: join(root, MANIFEST_FILENAME),
  };
}

async function inspectRoot(root) {
  try {
    const stat = await fs.stat(root);
    if (!stat.isDirectory()) {
      throw new FixtureError(
        'OUT_DIR_NOT_DIRECTORY',
        `Fixture output path is not a directory: ${root}`,
      );
    }
    return { exists: true, entries: await fs.readdir(root) };
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false, entries: [] };
    throw error;
  }
}

async function readTextOrUndefined(path) {
  try {
    return await fs.readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function parseJson(text, path) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new FixtureError('INVALID_JSON', `Invalid JSON in ${path}: ${error.message}`, { path });
  }
}

function assertManifestUsable(manifest, network) {
  if (manifest?.schemaVersion !== SCHEMA_VERSION) {
    throw new FixtureError(
      'SCHEMA_MISMATCH',
      `Unsupported fixture manifest schemaVersion ${manifest?.schemaVersion}; expected ${SCHEMA_VERSION}.`,
    );
  }
  if (
    manifest.generator?.name !== GENERATOR.name ||
    manifest.generator?.version !== GENERATOR.version
  ) {
    throw new FixtureError(
      'GENERATOR_MISMATCH',
      `Fixture manifest was generated by ${
        manifest.generator?.name ?? 'unknown'
      } ${manifest.generator?.version ?? 'unknown'}; expected ${GENERATOR.name} ${GENERATOR.version}.`,
    );
  }
  if (manifest.network !== network) {
    throw new FixtureError(
      'NETWORK_MISMATCH',
      `Fixture manifest is for network "${manifest.network}", not "${network}".`,
    );
  }
  if (manifest.networkFingerprint !== networkFingerprint(network)) {
    throw new FixtureError(
      'NETWORK_MISMATCH',
      `Fixture network fingerprint does not match the ${network} passphrase.`,
    );
  }
  if (
    !manifest.files ||
    typeof manifest.files !== 'object' ||
    typeof manifest.files[DATA_FILENAME] !== 'string'
  ) {
    throw new FixtureError(
      'INVALID_MANIFEST',
      `Fixture manifest is missing a valid "${DATA_FILENAME}" entry.`,
    );
  }
}

export async function verifyFixtures({ network, outDir }) {
  assertSupportedNetwork(network);
  const { dataPath, manifestPath } = fixturePaths(outDir);
  const expected = buildFixtureBundle(network);
  const expectedManifest = JSON.parse(expected.manifest);

  const manifestText = await readTextOrUndefined(manifestPath);
  if (manifestText === undefined) {
    throw new FixtureError('MANIFEST_MISSING', `Missing fixture manifest: ${manifestPath}`, {
      path: manifestPath,
    });
  }

  const manifest = parseJson(manifestText, manifestPath);
  assertManifestUsable(manifest, network);

  if (manifestText !== expected.manifest) {
    throw new FixtureError(
      'MANIFEST_DRIFT',
      `${MANIFEST_FILENAME} does not match the canonical manifest for ${network}.`,
      { path: manifestPath },
    );
  }

  const dataText = await readTextOrUndefined(dataPath);
  if (dataText === undefined) {
    throw new FixtureError('DATA_MISSING', `Missing fixture data: ${dataPath}`, {
      path: dataPath,
    });
  }
  if (dataText !== expected.data) {
    throw new FixtureError(
      'DATA_DRIFT',
      `${DATA_FILENAME} does not match the canonical fixtures for ${network}.`,
      { path: dataPath },
    );
  }

  return {
    ok: true,
    network,
    networkFingerprint: networkFingerprint(network),
    fixtureCount: expectedManifest.fixtureCount,
    statuses: expectedManifest.statuses,
    written: [DATA_FILENAME, MANIFEST_FILENAME],
    preserved: [],
  };
}

export async function writeFixtures({ network, outDir, mode = 'write' } = {}) {
  assertSupportedNetwork(network);
  if (mode !== 'write' && mode !== 'check') {
    throw new FixtureError('INVALID_MODE', `Unknown mode "${mode}". Use "write" or "check".`);
  }
  if (mode === 'check') {
    return verifyFixtures({ network, outDir });
  }

  const { root, dataPath, manifestPath } = fixturePaths(outDir);
  const expected = buildFixtureBundle(network);
  const expectedManifest = JSON.parse(expected.manifest);
  const { entries } = await inspectRoot(root);
  const preserved = entries.filter(
    (name) =>
      name !== DATA_FILENAME &&
      name !== MANIFEST_FILENAME &&
      !name.startsWith('.fixture-tmp-') &&
      !name.startsWith('.fixture-bak-'),
  );

  const existingManifestText = await readTextOrUndefined(manifestPath);

  if (existingManifestText === undefined) {
    const unrelated = entries.filter(
      (name) =>
        name !== DATA_FILENAME &&
        name !== MANIFEST_FILENAME &&
        !name.startsWith('.fixture-tmp-') &&
        !name.startsWith('.fixture-bak-'),
    );
    if (unrelated.length > 0) {
      throw new FixtureError(
        'OUT_DIR_NOT_EMPTY',
        `Refusing to write fixtures into ${root}: it contains unrelated entries: ${unrelated.join(
          ', ',
        )}. Use a dedicated fixture directory.`,
        { paths: unrelated },
      );
    }
  } else {
    const existingManifest = parseJson(existingManifestText, manifestPath);
    assertManifestUsable(existingManifest, network);
    const existingData = await readTextOrUndefined(dataPath);
    if (existingData !== undefined) {
      const actualHash = hashSha256(existingData);
      if (existingManifest.files[DATA_FILENAME] !== actualHash) {
        throw new FixtureError(
          'MANAGED_FILE_MODIFIED',
          `${DATA_FILENAME} was modified outside the fixture writer; refusing to overwrite it. Restore the managed file or use a fresh directory.`,
          {
            path: dataPath,
            expected: existingManifest.files[DATA_FILENAME],
            actual: actualHash,
          },
        );
      }
    }
  }

  const existingData = await readTextOrUndefined(dataPath);
  const unchanged = existingManifestText === expected.manifest && existingData === expected.data;

  if (unchanged) {
    return {
      ok: true,
      network,
      networkFingerprint: networkFingerprint(network),
      fixtureCount: expectedManifest.fixtureCount,
      statuses: expectedManifest.statuses,
      changed: false,
      written: [],
      preserved,
    };
  }

  await fs.mkdir(root, { recursive: true });
  const staging = await fs.mkdtemp(join(root, '.fixture-tmp-'));
  const backup = await fs.mkdtemp(join(root, '.fixture-bak-'));
  const written = [];
  const backups = new Map();

  try {
    await fs.writeFile(join(staging, DATA_FILENAME), expected.data);
    await fs.writeFile(join(staging, MANIFEST_FILENAME), expected.manifest);

    for (const name of [DATA_FILENAME, MANIFEST_FILENAME]) {
      const existing = join(root, name);
      if ((await readTextOrUndefined(existing)) !== undefined) {
        const backupPath = join(backup, name);
        await fs.rename(existing, backupPath);
        backups.set(name, backupPath);
      }
    }

    await fs.rename(join(staging, DATA_FILENAME), dataPath);
    written.push(DATA_FILENAME);
    await fs.rename(join(staging, MANIFEST_FILENAME), manifestPath);
    written.push(MANIFEST_FILENAME);

    await fs.rm(staging, { recursive: true, force: true });
    await fs.rm(backup, { recursive: true, force: true });

    return {
      ok: true,
      network,
      networkFingerprint: networkFingerprint(network),
      fixtureCount: expectedManifest.fixtureCount,
      statuses: expectedManifest.statuses,
      changed: true,
      written,
      preserved,
    };
  } catch (error) {
    for (const name of written) {
      await fs.rm(join(root, name), { force: true });
    }
    for (const [name, backupPath] of backups) {
      await fs.rename(backupPath, join(root, name)).catch(() => undefined);
    }
    await fs.rm(staging, { recursive: true, force: true });
    await fs.rm(backup, { recursive: true, force: true });
    throw error;
  }
}
